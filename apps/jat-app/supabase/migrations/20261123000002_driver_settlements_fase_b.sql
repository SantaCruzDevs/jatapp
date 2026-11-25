-- ==============================================================================
-- MIGRATION: 20261123000002_driver_settlements_fase_b.sql (Diseño Consolidado v3.2)
-- FASE B: Robustecimiento del Backend de Liquidaciones de Motoqueros
--   B1: Idempotencia real (dominio compartido en creación, recepción y anulación)
--   B2: Anulación idempotente con motivo obligatorio, voided_at, voided_by
--       y liberación de rides + corporate_tickets + is_voided
--   B3: Separación total de pagos (pending_payment -> paid / SETTLEMENT_PAID),
--       rendiciones (pending_rendition -> rendition_received / RENDITION_RECEIVED)
--       y conciliados (not_applicable / sin movimiento monetario ficticio)
--   B4: Redondeo consistente por carrera (SUM(ROUND(total_fare * pct/100, 2)))
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Columnas, constraints e índices aditivos (conserva voided_at de Etapa 1)
-- ------------------------------------------------------------------------------
ALTER TABLE public.driver_settlements
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT NULL,
  ADD COLUMN IF NOT EXISTS request_fingerprint TEXT NULL,
  ADD COLUMN IF NOT EXISTS void_reason TEXT NULL,
  ADD COLUMN IF NOT EXISTS voided_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS void_idempotency_key TEXT NULL,
  ADD COLUMN IF NOT EXISTS void_request_fingerprint TEXT NULL,
  ADD COLUMN IF NOT EXISTS rendition_reference VARCHAR(120) NULL,
  ADD COLUMN IF NOT EXISTS rendition_received_amount NUMERIC(10,2) NULL,
  ADD COLUMN IF NOT EXISTS rendition_received_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS rendition_received_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS rendition_idempotency_key TEXT NULL,
  ADD COLUMN IF NOT EXISTS rendition_request_fingerprint TEXT NULL;

ALTER TABLE public.driver_settlements
  DROP CONSTRAINT IF EXISTS chk_payment_status;
ALTER TABLE public.driver_settlements
  ADD CONSTRAINT chk_payment_status
  CHECK (payment_status IN ('pending_payment', 'paid', 'pending_rendition', 'rendition_received', 'not_applicable'));

ALTER TABLE public.driver_obligation_events
  DROP CONSTRAINT IF EXISTS driver_obligation_events_event_type_check;
ALTER TABLE public.driver_obligation_events
  ADD CONSTRAINT driver_obligation_events_event_type_check
  CHECK (event_type IN ('SETTLEMENT_CREATED', 'SETTLEMENT_UPDATED', 'SETTLEMENT_PAID', 'RENDITION_RECEIVED', 'SETTLEMENT_VOIDED', 'SETTLEMENT_DELETED'));

CREATE UNIQUE INDEX IF NOT EXISTS idx_driver_settlements_idempotency_key
  ON public.driver_settlements (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_driver_settlements_void_idempotency_key
  ON public.driver_settlements (void_idempotency_key)
  WHERE void_idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_driver_settlements_rendition_idempotency_key
  ON public.driver_settlements (rendition_idempotency_key)
  WHERE rendition_idempotency_key IS NOT NULL;

ALTER TABLE public.driver_settlement_items
  ADD COLUMN IF NOT EXISTS is_voided BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.driver_settlement_items
  DROP CONSTRAINT IF EXISTS unq_settlement_item_ride;
DROP INDEX IF EXISTS public.unq_settlement_item_ride;

CREATE UNIQUE INDEX IF NOT EXISTS idx_unq_active_settlement_item_ride
  ON public.driver_settlement_items (ride_id)
  WHERE is_voided = FALSE;

-- ------------------------------------------------------------------------------
-- 2. Trigger Ledger: capture_driver_obligation_event() (v3.2)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.capture_driver_obligation_event()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_ts TIMESTAMPTZ := clock_timestamp();
  v_ev VARCHAR(30);
  v_eff TIMESTAMPTZ;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.payment_status = 'paid' AND NEW.result_type = 'motojat_paga' THEN
      v_ev := 'SETTLEMENT_PAID';
      v_eff := COALESCE(NEW.paid_at, NEW.created_at);
    ELSIF NEW.payment_status = 'rendition_received' AND NEW.result_type = 'motoquero_rinde' THEN
      v_ev := 'RENDITION_RECEIVED';
      v_eff := COALESCE(NEW.rendition_received_at, NEW.created_at);
    ELSE
      v_ev := 'SETTLEMENT_CREATED';
      v_eff := NEW.created_at;
    END IF;
    INSERT INTO public.driver_obligation_events (
      settlement_id, driver_id, event_type, old_values, new_values, effective_at, recorded_at, actor_id
    ) VALUES (
      NEW.id, NEW.driver_id, v_ev, NULL, to_jsonb(NEW), v_eff, v_ts, auth.uid()
    );
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.settlement_status IS NOT DISTINCT FROM NEW.settlement_status
       AND OLD.payment_status IS NOT DISTINCT FROM NEW.payment_status
       AND OLD.result_type IS NOT DISTINCT FROM NEW.result_type
       AND OLD.total_rides IS NOT DISTINCT FROM NEW.total_rides
       AND OLD.gross_amount IS NOT DISTINCT FROM NEW.gross_amount
       AND OLD.driver_commission_pct IS NOT DISTINCT FROM NEW.driver_commission_pct
       AND OLD.driver_base_share IS NOT DISTINCT FROM NEW.driver_base_share
       AND OLD.central_commission_pct IS NOT DISTINCT FROM NEW.central_commission_pct
       AND OLD.central_commission_amount IS NOT DISTINCT FROM NEW.central_commission_amount
       AND OLD.driver_payout_amount IS NOT DISTINCT FROM NEW.driver_payout_amount
       AND OLD.cash_collected IS NOT DISTINCT FROM NEW.cash_collected
       AND OLD.qr_collected IS NOT DISTINCT FROM NEW.qr_collected
       AND OLD.ticket_collected IS NOT DISTINCT FROM NEW.ticket_collected
       AND OLD.bonus_amount IS NOT DISTINCT FROM NEW.bonus_amount
       AND OLD.discount_amount IS NOT DISTINCT FROM NEW.discount_amount
       AND OLD.final_net_balance IS NOT DISTINCT FROM NEW.final_net_balance
       AND OLD.rendition_received_amount IS NOT DISTINCT FROM NEW.rendition_received_amount
       AND OLD.voided_at IS NOT DISTINCT FROM NEW.voided_at
       AND OLD.void_reason IS NOT DISTINCT FROM NEW.void_reason
       AND OLD.paid_at IS NOT DISTINCT FROM NEW.paid_at
       AND OLD.rendition_received_at IS NOT DISTINCT FROM NEW.rendition_received_at
       AND OLD.rendition_reference IS NOT DISTINCT FROM NEW.rendition_reference THEN
      RETURN NEW;
    END IF;

    IF NEW.settlement_status = 'voided' AND OLD.settlement_status IS DISTINCT FROM 'voided' THEN
      v_ev := 'SETTLEMENT_VOIDED';
      v_eff := COALESCE(NEW.voided_at, v_ts);
    ELSIF NEW.payment_status = 'rendition_received' AND OLD.payment_status IS DISTINCT FROM 'rendition_received' AND NEW.result_type = 'motoquero_rinde' THEN
      v_ev := 'RENDITION_RECEIVED';
      v_eff := COALESCE(NEW.rendition_received_at, v_ts);
    ELSIF NEW.payment_status = 'paid' AND OLD.payment_status IS DISTINCT FROM 'paid' AND NEW.result_type = 'motojat_paga' THEN
      v_ev := 'SETTLEMENT_PAID';
      v_eff := COALESCE(NEW.paid_at, v_ts);
    ELSE
      v_ev := 'SETTLEMENT_UPDATED';
      v_eff := v_ts;
    END IF;

    INSERT INTO public.driver_obligation_events (
      settlement_id, driver_id, event_type, old_values, new_values, effective_at, recorded_at, actor_id
    ) VALUES (
      NEW.id, NEW.driver_id, v_ev, to_jsonb(OLD), to_jsonb(NEW), v_eff, v_ts, auth.uid()
    );
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    INSERT INTO public.driver_obligation_events (
      settlement_id, driver_id, event_type, old_values, new_values, effective_at, recorded_at, actor_id
    ) VALUES (
      OLD.id, OLD.driver_id, 'SETTLEMENT_DELETED', to_jsonb(OLD), NULL, v_ts, v_ts, auth.uid()
    );
    RETURN OLD;
  END IF;
  RETURN NULL;
END;
$$;

-- ------------------------------------------------------------------------------
-- 3. B1 + B3 + B4: create_driver_settlement_atomic
-- ------------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.create_driver_settlement_atomic(UUID, TIMESTAMPTZ, NUMERIC, NUMERIC, NUMERIC, TEXT, VARCHAR);

CREATE OR REPLACE FUNCTION public.create_driver_settlement_atomic(
    p_driver_id UUID,
    p_cutoff_at TIMESTAMPTZ,
    p_driver_commission_pct NUMERIC DEFAULT 80.00,
    p_bonus_amount NUMERIC DEFAULT 0.00,
    p_discount_amount NUMERIC DEFAULT 0.00,
    p_discount_reason TEXT DEFAULT NULL,
    p_status VARCHAR DEFAULT 'closed',
    p_idempotency_key TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_user_id UUID;
    v_user_role VARCHAR;
    v_settlement_id UUID;
    v_existing_id UUID;
    v_existing_fp TEXT;
    v_fingerprint TEXT;
    v_idem_key TEXT;
    v_mode TEXT;
    v_total_rides INT;
    v_gross_amount NUMERIC(10,2);
    v_cash_collected NUMERIC(10,2);
    v_qr_collected NUMERIC(10,2);
    v_ticket_collected NUMERIC(10,2);
    v_driver_base_share NUMERIC(10,2);
    v_central_commission_amount NUMERIC(10,2);
    v_central_commission_pct NUMERIC(5,2);
    v_gross_net_balance NUMERIC(10,2);
    v_final_net_balance NUMERIC(10,2);
    v_result_type VARCHAR(30);
    v_initial_payment_status VARCHAR(30);
    v_min_created_at TIMESTAMPTZ;
    v_max_created_at TIMESTAMPTZ;
BEGIN
    v_user_id := auth.uid();
    v_user_role := public.get_user_role();

    IF v_user_role NOT IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR') THEN
        RAISE EXCEPTION 'No tiene permisos para crear liquidaciones financieras (Rol actual: %).', v_user_role;
    END IF;

    IF p_driver_commission_pct < 0 OR p_driver_commission_pct > 100 THEN
        RAISE EXCEPTION 'El porcentaje del motoquero debe estar entre 0 y 100.';
    END IF;
    IF p_bonus_amount < 0 THEN
        RAISE EXCEPTION 'El bono no puede ser negativo.';
    END IF;
    IF p_discount_amount < 0 THEN
        RAISE EXCEPTION 'El descuento no puede ser negativo.';
    END IF;
    IF p_discount_amount > 0 AND (p_discount_reason IS NULL OR length(trim(p_discount_reason)) = 0) THEN
        RAISE EXCEPTION 'El motivo del descuento es obligatorio cuando se aplica un descuento.';
    END IF;
    IF p_status NOT IN ('draft', 'closed') THEN
        RAISE EXCEPTION 'El estado inicial debe ser draft o closed.';
    END IF;

    v_idem_key := NULLIF(trim(p_idempotency_key), '');
    v_mode := CASE WHEN p_status = 'draft' THEN 'create_draft' ELSE 'create_closed' END;
    v_fingerprint := encode(
        sha256(convert_to(concat_ws('|',
            v_mode,
            p_driver_id::text,
            p_cutoff_at::text,
            ROUND(p_driver_commission_pct, 2)::text,
            ROUND(p_bonus_amount, 2)::text,
            ROUND(p_discount_amount, 2)::text,
            COALESCE(trim(p_discount_reason), '')
        ), 'UTF8')),
        'hex'
    );

    -- Orden estricto de idempotencia (dominio compartido de creación)
    IF v_idem_key IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock(hashtext('driver_settlement_create_idem:' || v_idem_key));
        SELECT id, request_fingerprint
        INTO v_existing_id, v_existing_fp
        FROM public.driver_settlements
        WHERE idempotency_key = v_idem_key;

        IF v_existing_id IS NOT NULL THEN
            IF v_existing_fp IS DISTINCT FROM v_fingerprint THEN
                RAISE EXCEPTION 'La clave de idempotencia ya fue utilizada con parámetros o modo diferentes.';
            END IF;
            RETURN v_existing_id;
        END IF;
    END IF;

    PERFORM id
    FROM public.rides
    WHERE driver_id = p_driver_id
      AND status = 'completed'
      AND is_settled = FALSE
      AND created_at <= p_cutoff_at
    FOR UPDATE;

    SELECT
        COUNT(*),
        COALESCE(SUM(total_fare), 0.00),
        COALESCE(SUM(ROUND(total_fare * (p_driver_commission_pct / 100.00), 2)), 0.00),
        COALESCE(SUM(total_fare) FILTER (WHERE payment_method = 'Efectivo'), 0.00),
        COALESCE(SUM(total_fare) FILTER (WHERE payment_method = 'QR'), 0.00),
        COALESCE(SUM(total_fare) FILTER (WHERE payment_method = 'Ticket'), 0.00),
        MIN(created_at),
        MAX(created_at)
    INTO
        v_total_rides,
        v_gross_amount,
        v_driver_base_share,
        v_cash_collected,
        v_qr_collected,
        v_ticket_collected,
        v_min_created_at,
        v_max_created_at
    FROM public.rides
    WHERE driver_id = p_driver_id
      AND status = 'completed'
      AND is_settled = FALSE
      AND created_at <= p_cutoff_at;

    IF v_total_rides = 0 THEN
        RAISE EXCEPTION 'No se encontraron carreras completadas pendientes de liquidar para este conductor hasta el momento de corte.';
    END IF;

    v_central_commission_pct := 100.00 - p_driver_commission_pct;
    v_central_commission_amount := v_gross_amount - v_driver_base_share;
    v_gross_net_balance := v_driver_base_share - v_cash_collected - v_qr_collected;

    IF v_gross_net_balance < -0.009 AND p_bonus_amount > 0 THEN
        RAISE EXCEPTION 'No se pueden otorgar bonos cuando el saldo base es negativo (modo rendición).';
    END IF;

    v_final_net_balance := v_gross_net_balance + p_bonus_amount - p_discount_amount;

    IF v_final_net_balance > 0.009 THEN
        v_result_type := 'motojat_paga';
        v_initial_payment_status := 'pending_payment';
    ELSIF v_final_net_balance < -0.009 THEN
        v_result_type := 'motoquero_rinde';
        v_initial_payment_status := 'pending_rendition';
    ELSE
        v_result_type := 'conciliado';
        v_initial_payment_status := 'not_applicable';
    END IF;

    INSERT INTO public.driver_settlements (
        driver_id, cutoff_at, period_start, period_end, total_rides, gross_amount,
        central_commission_pct, central_commission_amount, driver_payout_amount,
        driver_commission_pct, driver_base_share, cash_collected, qr_collected,
        ticket_collected, bonus_amount, discount_amount, discount_reason,
        final_net_balance, result_type, settlement_status, payment_status,
        created_by, settled_by, idempotency_key, request_fingerprint
    ) VALUES (
        p_driver_id, p_cutoff_at, v_min_created_at, v_max_created_at, v_total_rides, v_gross_amount,
        v_central_commission_pct, v_central_commission_amount, v_driver_base_share,
        p_driver_commission_pct, v_driver_base_share, v_cash_collected, v_qr_collected,
        v_ticket_collected, p_bonus_amount, p_discount_amount, p_discount_reason,
        v_final_net_balance, v_result_type, p_status, v_initial_payment_status,
        v_user_id, v_user_id, v_idem_key, v_fingerprint
    ) RETURNING id INTO v_settlement_id;

    IF p_status = 'closed' THEN
        INSERT INTO public.driver_settlement_items (
            settlement_id, ride_id, fare_amount_snapshot, driver_pct_snapshot,
            driver_share_snapshot, payment_method_snapshot, ticket_id, ride_created_at, is_voided
        )
        SELECT
            v_settlement_id, r.id, r.total_fare, p_driver_commission_pct,
            ROUND(r.total_fare * (p_driver_commission_pct / 100.00), 2),
            r.payment_method, t.id, r.created_at, FALSE
        FROM public.rides r
        LEFT JOIN public.corporate_tickets t ON t.ride_id = r.id
        WHERE r.driver_id = p_driver_id
          AND r.status = 'completed'
          AND r.is_settled = FALSE
          AND r.created_at <= p_cutoff_at;

        UPDATE public.rides
        SET is_settled = TRUE, settlement_id = v_settlement_id
        WHERE driver_id = p_driver_id
          AND status = 'completed'
          AND is_settled = FALSE
          AND created_at <= p_cutoff_at;

        UPDATE public.corporate_tickets
        SET status = 'settled', settlement_id = v_settlement_id, updated_at = now()
        WHERE ride_id IN (
            SELECT ride_id FROM public.driver_settlement_items WHERE settlement_id = v_settlement_id
        );
    END IF;

    RETURN v_settlement_id;
END;
$$;

REVOKE ALL ON FUNCTION public.create_driver_settlement_atomic(UUID, TIMESTAMPTZ, NUMERIC, NUMERIC, NUMERIC, TEXT, VARCHAR, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_driver_settlement_atomic(UUID, TIMESTAMPTZ, NUMERIC, NUMERIC, NUMERIC, TEXT, VARCHAR, TEXT) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 4. B1 + B3 + B4: create_and_pay_driver_settlement_atomic (RPC protegida)
--    Mantiene exactamente sus permisos EXECUTE actuales (sin REVOKE/GRANT incidental)
--    Solo válida para motojat_paga; rechaza motoquero_rinde y conciliado.
-- ------------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.create_and_pay_driver_settlement_atomic(UUID, TIMESTAMPTZ, NUMERIC, NUMERIC, NUMERIC, TEXT);

CREATE OR REPLACE FUNCTION public.create_and_pay_driver_settlement_atomic(
    p_driver_id UUID,
    p_cutoff_at TIMESTAMPTZ,
    p_driver_commission_pct NUMERIC DEFAULT 80.00,
    p_bonus_amount NUMERIC DEFAULT 0.00,
    p_discount_amount NUMERIC DEFAULT 0.00,
    p_discount_reason TEXT DEFAULT NULL,
    p_idempotency_key TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_user_id UUID;
    v_user_role VARCHAR;
    v_settlement_id UUID;
    v_existing_id UUID;
    v_existing_fp TEXT;
    v_fingerprint TEXT;
    v_idem_key TEXT;
    v_total_rides INT;
    v_gross_amount NUMERIC(10,2);
    v_cash_collected NUMERIC(10,2);
    v_qr_collected NUMERIC(10,2);
    v_ticket_collected NUMERIC(10,2);
    v_driver_base_share NUMERIC(10,2);
    v_central_commission_amount NUMERIC(10,2);
    v_central_commission_pct NUMERIC(5,2);
    v_gross_net_balance NUMERIC(10,2);
    v_final_net_balance NUMERIC(10,2);
    v_min_created_at TIMESTAMPTZ;
    v_max_created_at TIMESTAMPTZ;
BEGIN
    v_user_id := auth.uid();
    v_user_role := public.get_user_role();

    IF v_user_role NOT IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR') THEN
        RAISE EXCEPTION 'No tiene permisos para crear y pagar liquidaciones financieras (Rol actual: %).', v_user_role;
    END IF;

    IF p_driver_commission_pct < 0 OR p_driver_commission_pct > 100 THEN
        RAISE EXCEPTION 'El porcentaje del motoquero debe estar entre 0 y 100.';
    END IF;
    IF p_bonus_amount < 0 THEN
        RAISE EXCEPTION 'El bono no puede ser negativo.';
    END IF;
    IF p_discount_amount < 0 THEN
        RAISE EXCEPTION 'El descuento no puede ser negativo.';
    END IF;
    IF p_discount_amount > 0 AND (p_discount_reason IS NULL OR length(trim(p_discount_reason)) = 0) THEN
        RAISE EXCEPTION 'El motivo del descuento es obligatorio cuando se aplica un descuento.';
    END IF;

    v_idem_key := NULLIF(trim(p_idempotency_key), '');
    v_fingerprint := encode(
        sha256(convert_to(concat_ws('|',
            'create_and_pay',
            p_driver_id::text,
            p_cutoff_at::text,
            ROUND(p_driver_commission_pct, 2)::text,
            ROUND(p_bonus_amount, 2)::text,
            ROUND(p_discount_amount, 2)::text,
            COALESCE(trim(p_discount_reason), '')
        ), 'UTF8')),
        'hex'
    );

    -- Orden estricto de idempotencia (mismo dominio que create_driver_settlement_atomic)
    IF v_idem_key IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock(hashtext('driver_settlement_create_idem:' || v_idem_key));
        SELECT id, request_fingerprint
        INTO v_existing_id, v_existing_fp
        FROM public.driver_settlements
        WHERE idempotency_key = v_idem_key;

        IF v_existing_id IS NOT NULL THEN
            IF v_existing_fp IS DISTINCT FROM v_fingerprint THEN
                RAISE EXCEPTION 'La clave de idempotencia ya fue utilizada con parámetros o modo diferentes.';
            END IF;
            RETURN v_existing_id;
        END IF;
    END IF;

    PERFORM id
    FROM public.rides
    WHERE driver_id = p_driver_id
      AND status = 'completed'
      AND is_settled = FALSE
      AND created_at <= p_cutoff_at
    FOR UPDATE;

    SELECT
        COUNT(*),
        COALESCE(SUM(total_fare), 0.00),
        COALESCE(SUM(ROUND(total_fare * (p_driver_commission_pct / 100.00), 2)), 0.00),
        COALESCE(SUM(total_fare) FILTER (WHERE payment_method = 'Efectivo'), 0.00),
        COALESCE(SUM(total_fare) FILTER (WHERE payment_method = 'QR'), 0.00),
        COALESCE(SUM(total_fare) FILTER (WHERE payment_method = 'Ticket'), 0.00),
        MIN(created_at),
        MAX(created_at)
    INTO
        v_total_rides,
        v_gross_amount,
        v_driver_base_share,
        v_cash_collected,
        v_qr_collected,
        v_ticket_collected,
        v_min_created_at,
        v_max_created_at
    FROM public.rides
    WHERE driver_id = p_driver_id
      AND status = 'completed'
      AND is_settled = FALSE
      AND created_at <= p_cutoff_at;

    IF v_total_rides = 0 THEN
        RAISE EXCEPTION 'No se encontraron carreras completadas pendientes de liquidar para este conductor hasta el momento de corte.';
    END IF;

    v_central_commission_pct := 100.00 - p_driver_commission_pct;
    v_central_commission_amount := v_gross_amount - v_driver_base_share;
    v_gross_net_balance := v_driver_base_share - v_cash_collected - v_qr_collected;

    IF v_gross_net_balance < -0.009 AND p_bonus_amount > 0 THEN
        RAISE EXCEPTION 'No se pueden otorgar bonos cuando el saldo base es negativo (modo rendición).';
    END IF;

    v_final_net_balance := v_gross_net_balance + p_bonus_amount - p_discount_amount;

    IF v_final_net_balance < -0.009 THEN
        RAISE EXCEPTION 'Esta operación corresponde a una rendición del motoquero; cree la liquidación en pending_rendition y confírmela con confirm_driver_rendition_atomic.';
    ELSIF v_final_net_balance <= 0.009 THEN
        RAISE EXCEPTION 'El saldo final es Bs. 0.00 (conciliado); utilice create_driver_settlement_atomic sin pago saliente.';
    END IF;

    INSERT INTO public.driver_settlements (
        driver_id, cutoff_at, period_start, period_end, total_rides, gross_amount,
        central_commission_pct, central_commission_amount, driver_payout_amount,
        driver_commission_pct, driver_base_share, cash_collected, qr_collected,
        ticket_collected, bonus_amount, discount_amount, discount_reason,
        final_net_balance, result_type, settlement_status, payment_status,
        created_by, settled_by, paid_at, paid_by, idempotency_key, request_fingerprint
    ) VALUES (
        p_driver_id, p_cutoff_at, v_min_created_at, v_max_created_at, v_total_rides, v_gross_amount,
        v_central_commission_pct, v_central_commission_amount, v_driver_base_share,
        p_driver_commission_pct, v_driver_base_share, v_cash_collected, v_qr_collected,
        v_ticket_collected, p_bonus_amount, p_discount_amount, p_discount_reason,
        v_final_net_balance, 'motojat_paga', 'closed', 'paid',
        v_user_id, v_user_id, now(), v_user_id, v_idem_key, v_fingerprint
    ) RETURNING id INTO v_settlement_id;

    INSERT INTO public.driver_settlement_items (
        settlement_id, ride_id, fare_amount_snapshot, driver_pct_snapshot,
        driver_share_snapshot, payment_method_snapshot, ticket_id, ride_created_at, is_voided
    )
    SELECT
        v_settlement_id, r.id, r.total_fare, p_driver_commission_pct,
        ROUND(r.total_fare * (p_driver_commission_pct / 100.00), 2),
        r.payment_method, t.id, r.created_at, FALSE
    FROM public.rides r
    LEFT JOIN public.corporate_tickets t ON t.ride_id = r.id
    WHERE r.driver_id = p_driver_id
      AND r.status = 'completed'
      AND r.is_settled = FALSE
      AND r.created_at <= p_cutoff_at;

    UPDATE public.rides
    SET is_settled = TRUE, settlement_id = v_settlement_id
    WHERE driver_id = p_driver_id
      AND status = 'completed'
      AND is_settled = FALSE
      AND created_at <= p_cutoff_at;

    UPDATE public.corporate_tickets
    SET status = 'settled', settlement_id = v_settlement_id, updated_at = now()
    WHERE ride_id IN (
        SELECT ride_id FROM public.driver_settlement_items WHERE settlement_id = v_settlement_id
    );

    RETURN v_settlement_id;
END;
$$;

REVOKE ALL ON FUNCTION public.create_and_pay_driver_settlement_atomic(UUID, TIMESTAMPTZ, NUMERIC, NUMERIC, NUMERIC, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_and_pay_driver_settlement_atomic(UUID, TIMESTAMPTZ, NUMERIC, NUMERIC, NUMERIC, TEXT, TEXT) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 5. B2: void_driver_settlement_atomic (idempotente, motivo obligatorio)
-- ------------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.void_driver_settlement_atomic(UUID);

CREATE OR REPLACE FUNCTION public.void_driver_settlement_atomic(
    p_settlement_id UUID,
    p_void_reason TEXT DEFAULT NULL,
    p_idempotency_key TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_user_id UUID;
    v_user_role VARCHAR;
    v_idem_key TEXT;
    v_fingerprint TEXT;
    v_existing_id UUID;
    v_existing_fp TEXT;
    v_settlement_status VARCHAR;
    v_payment_status VARCHAR;
BEGIN
    v_user_id := auth.uid();
    v_user_role := public.get_user_role();

    IF v_user_role NOT IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR') THEN
        RAISE EXCEPTION 'No tiene permisos para anular liquidaciones.';
    END IF;

    IF p_void_reason IS NULL OR length(trim(p_void_reason)) < 3 THEN
        RAISE EXCEPTION 'El motivo de anulación es obligatorio (mínimo 3 caracteres).';
    END IF;

    v_idem_key := NULLIF(trim(p_idempotency_key), '');
    v_fingerprint := encode(
        sha256(convert_to(concat_ws('|',
            p_settlement_id::text,
            trim(p_void_reason),
            COALESCE(v_user_id::text, '')
        ), 'UTF8')),
        'hex'
    );

    -- Orden estricto de idempotencia (antes de validar settlement_status = 'voided')
    IF v_idem_key IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock(hashtext('driver_void_idem:' || v_idem_key));
        SELECT id, void_request_fingerprint
        INTO v_existing_id, v_existing_fp
        FROM public.driver_settlements
        WHERE void_idempotency_key = v_idem_key;

        IF v_existing_id IS NOT NULL THEN
            IF v_existing_fp IS DISTINCT FROM v_fingerprint THEN
                RAISE EXCEPTION 'La clave de idempotencia de anulación ya fue utilizada con parámetros diferentes.';
            END IF;
            RETURN v_existing_id;
        END IF;
    END IF;

    SELECT settlement_status, payment_status
    INTO v_settlement_status, v_payment_status
    FROM public.driver_settlements
    WHERE id = p_settlement_id
    FOR UPDATE;

    IF v_settlement_status IS NULL THEN
        RAISE EXCEPTION 'La liquidación especificada no existe.';
    END IF;

    IF v_payment_status IN ('paid', 'rendition_received') THEN
        RAISE EXCEPTION 'No se puede anular una liquidación que ya fue efectivamente pagada o rendida (%).', v_payment_status;
    END IF;

    IF v_settlement_status = 'voided' THEN
        RAISE EXCEPTION 'La liquidación ya se encuentra anulada.';
    END IF;

    UPDATE public.driver_settlement_items
    SET is_voided = TRUE
    WHERE settlement_id = p_settlement_id;

    UPDATE public.rides
    SET is_settled = FALSE, settlement_id = NULL
    WHERE settlement_id = p_settlement_id;

    UPDATE public.corporate_tickets
    SET status = 'pending', settlement_id = NULL, updated_at = now()
    WHERE settlement_id = p_settlement_id;

    UPDATE public.driver_settlements
    SET settlement_status = 'voided',
        voided_at = COALESCE(voided_at, now()),
        void_reason = trim(p_void_reason),
        voided_by = v_user_id,
        void_idempotency_key = v_idem_key,
        void_request_fingerprint = v_fingerprint,
        updated_at = now()
    WHERE id = p_settlement_id;

    RETURN p_settlement_id;
END;
$$;

REVOKE ALL ON FUNCTION public.void_driver_settlement_atomic(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.void_driver_settlement_atomic(UUID, TEXT, TEXT) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 6. B3: mark_settlement_as_paid_atomic & confirm_driver_rendition_atomic
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mark_settlement_as_paid_atomic(
    p_settlement_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_user_id UUID;
    v_user_role VARCHAR;
    v_settlement_status VARCHAR;
    v_payment_status VARCHAR;
    v_result_type VARCHAR;
BEGIN
    v_user_id := auth.uid();
    v_user_role := public.get_user_role();

    IF v_user_role NOT IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR') THEN
        RAISE EXCEPTION 'No tiene permisos para registrar el pago de liquidaciones.';
    END IF;

    SELECT settlement_status, payment_status, result_type
    INTO v_settlement_status, v_payment_status, v_result_type
    FROM public.driver_settlements
    WHERE id = p_settlement_id
    FOR UPDATE;

    IF v_settlement_status IS NULL THEN
        RAISE EXCEPTION 'La liquidación especificada no existe.';
    END IF;

    IF v_settlement_status <> 'closed' THEN
        RAISE EXCEPTION 'Solo se puede registrar el pago de una liquidación cerrada (Estado actual: %).', v_settlement_status;
    END IF;

    IF v_result_type = 'motoquero_rinde' OR v_payment_status IN ('pending_rendition', 'rendition_received') THEN
        RAISE EXCEPTION 'Esta liquidación corresponde a una rendición del motoquero; utilice confirm_driver_rendition_atomic.';
    END IF;

    IF v_result_type = 'conciliado' OR v_payment_status = 'not_applicable' THEN
        RAISE EXCEPTION 'Una liquidación conciliada en Bs. 0.00 no requiere pago saliente.';
    END IF;

    IF v_payment_status = 'paid' THEN
        RAISE EXCEPTION 'La liquidación ya fue registrada como pagada anteriormente.';
    END IF;

    UPDATE public.driver_settlements
    SET payment_status = 'paid',
        paid_at = now(),
        paid_by = v_user_id,
        updated_at = now()
    WHERE id = p_settlement_id;
END;
$$;

REVOKE ALL ON FUNCTION public.mark_settlement_as_paid_atomic(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_settlement_as_paid_atomic(UUID) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.confirm_driver_rendition_atomic(
    p_settlement_id UUID,
    p_received_amount NUMERIC,
    p_rendition_reference VARCHAR,
    p_idempotency_key TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_user_id UUID;
    v_user_role VARCHAR;
    v_idem_key TEXT;
    v_fingerprint TEXT;
    v_existing_id UUID;
    v_existing_fp TEXT;
    v_settlement_status VARCHAR;
    v_payment_status VARCHAR;
    v_result_type VARCHAR;
    v_final_net NUMERIC(10,2);
    v_expected_amount NUMERIC(10,2);
    v_received_rounded NUMERIC(10,2);
BEGIN
    v_user_id := auth.uid();
    v_user_role := public.get_user_role();

    IF v_user_role NOT IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR') THEN
        RAISE EXCEPTION 'No tiene permisos para registrar rendiciones de motoqueros.';
    END IF;

    IF p_received_amount IS NULL OR p_received_amount <= 0 THEN
        RAISE EXCEPTION 'El importe recibido de la rendición debe ser mayor a cero.';
    END IF;
    v_received_rounded := ROUND(p_received_amount, 2);

    IF p_rendition_reference IS NULL OR length(trim(p_rendition_reference)) < 3 THEN
        RAISE EXCEPTION 'La referencia de cobro de la rendición es obligatoria (mínimo 3 caracteres).';
    END IF;

    v_idem_key := NULLIF(trim(p_idempotency_key), '');
    v_fingerprint := encode(
        sha256(convert_to(concat_ws('|',
            p_settlement_id::text,
            v_received_rounded::text,
            trim(p_rendition_reference)
        ), 'UTF8')),
        'hex'
    );

    -- Orden estricto de idempotencia (antes de validar payment_status = 'rendition_received')
    IF v_idem_key IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock(hashtext('driver_rendition_idem:' || v_idem_key));
        SELECT id, rendition_request_fingerprint
        INTO v_existing_id, v_existing_fp
        FROM public.driver_settlements
        WHERE rendition_idempotency_key = v_idem_key;

        IF v_existing_id IS NOT NULL THEN
            IF v_existing_fp IS DISTINCT FROM v_fingerprint THEN
                RAISE EXCEPTION 'La clave de idempotencia de rendición ya fue utilizada con parámetros diferentes.';
            END IF;
            RETURN v_existing_id;
        END IF;
    END IF;

    SELECT settlement_status, payment_status, result_type, final_net_balance
    INTO v_settlement_status, v_payment_status, v_result_type, v_final_net
    FROM public.driver_settlements
    WHERE id = p_settlement_id
    FOR UPDATE;

    IF v_settlement_status IS NULL THEN
        RAISE EXCEPTION 'La liquidación especificada no existe.';
    END IF;

    IF v_settlement_status <> 'closed' THEN
        RAISE EXCEPTION 'Solo se puede registrar la rendición de una liquidación cerrada (Estado actual: %).', v_settlement_status;
    END IF;

    IF v_result_type <> 'motoquero_rinde' THEN
        RAISE EXCEPTION 'Esta liquidación no corresponde a una rendición del motoquero (result_type: %).', v_result_type;
    END IF;

    IF v_payment_status = 'rendition_received' THEN
        RAISE EXCEPTION 'La rendición ya fue registrada anteriormente.';
    END IF;

    IF v_payment_status <> 'pending_rendition' THEN
        RAISE EXCEPTION 'Estado de pago incompatible para rendición (%).', v_payment_status;
    END IF;

    v_expected_amount := ROUND(ABS(v_final_net), 2);
    IF v_received_rounded <> v_expected_amount THEN
        RAISE EXCEPTION 'El importe recibido (Bs. %) debe coincidir exactamente con el saldo exigible (Bs. %). No se permiten rendiciones parciales ni excedentes.',
            v_received_rounded, v_expected_amount;
    END IF;

    UPDATE public.driver_settlements
    SET payment_status = 'rendition_received',
        rendition_received_amount = v_received_rounded,
        rendition_received_at = now(),
        rendition_received_by = v_user_id,
        rendition_reference = trim(p_rendition_reference),
        rendition_idempotency_key = v_idem_key,
        rendition_request_fingerprint = v_fingerprint,
        updated_at = now()
    WHERE id = p_settlement_id;

    RETURN p_settlement_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.confirm_driver_rendition_atomic(UUID, NUMERIC, VARCHAR, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_driver_rendition_atomic(UUID, NUMERIC, VARCHAR, TEXT) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 7. ACL explícito para confirm_draft_settlement_atomic (definida en 20260911000004)
-- ------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.confirm_draft_settlement_atomic(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_draft_settlement_atomic(UUID) TO authenticated, service_role;
