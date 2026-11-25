-- ==============================================================================
-- ROLLBACK PROTEGIDO v3.2: 20261123000002_driver_settlements_fase_b_rollback.sql
-- Verifica antes de revertir que no existan datos introducidos por Fase B que
-- pudieran perderse. Conserva voided_at (Etapa 1) y registros históricos.
-- ==============================================================================

DO $$
DECLARE
  v_cnt int;
BEGIN
  SELECT count(*) INTO v_cnt FROM public.driver_settlement_items WHERE is_voided = TRUE;
  IF v_cnt > 0 THEN
    RAISE EXCEPTION 'ROLLBACK BLOQUEADO: existen % filas en driver_settlement_items con is_voided = TRUE. Exporte respaldo antes de revertir.', v_cnt;
  END IF;

  SELECT count(*) INTO v_cnt
  FROM public.driver_settlements
  WHERE payment_status IN ('pending_rendition', 'rendition_received', 'not_applicable')
     OR rendition_received_amount IS NOT NULL
     OR rendition_received_at IS NOT NULL
     OR rendition_received_by IS NOT NULL
     OR rendition_reference IS NOT NULL
     OR void_reason IS NOT NULL
     OR voided_by IS NOT NULL
     OR idempotency_key IS NOT NULL
     OR void_idempotency_key IS NOT NULL
     OR rendition_idempotency_key IS NOT NULL;
  IF v_cnt > 0 THEN
    RAISE EXCEPTION 'ROLLBACK BLOQUEADO: existen % filas en driver_settlements con datos nuevos de Fase B. Exporte respaldo antes de revertir.', v_cnt;
  END IF;

  SELECT count(*) INTO v_cnt FROM public.driver_obligation_events WHERE event_type = 'RENDITION_RECEIVED';
  IF v_cnt > 0 THEN
    RAISE EXCEPTION 'ROLLBACK BLOQUEADO: existen % eventos RENDITION_RECEIVED en driver_obligation_events. Exporte respaldo antes de revertir.', v_cnt;
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.confirm_driver_rendition_atomic(UUID, NUMERIC, VARCHAR, TEXT);
DROP FUNCTION IF EXISTS public.void_driver_settlement_atomic(UUID, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.create_driver_settlement_atomic(UUID, TIMESTAMPTZ, NUMERIC, NUMERIC, NUMERIC, TEXT, VARCHAR, TEXT);
DROP FUNCTION IF EXISTS public.create_and_pay_driver_settlement_atomic(UUID, TIMESTAMPTZ, NUMERIC, NUMERIC, NUMERIC, TEXT, TEXT);
CREATE OR REPLACE FUNCTION public.capture_driver_obligation_event()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_ts TIMESTAMPTZ := clock_timestamp();
  v_ev VARCHAR(30);
  v_eff TIMESTAMPTZ;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_ev := CASE WHEN NEW.payment_status = 'paid' THEN 'SETTLEMENT_PAID' ELSE 'SETTLEMENT_CREATED' END;
    v_eff := COALESCE(NEW.paid_at, NEW.created_at);
    INSERT INTO public.driver_obligation_events (
      settlement_id, driver_id, event_type, old_values, new_values, effective_at, recorded_at, actor_id
    ) VALUES (
      NEW.id, NEW.driver_id, v_ev, NULL, to_jsonb(NEW), v_eff, v_ts, auth.uid()
    );
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.settlement_status IS NOT DISTINCT FROM NEW.settlement_status
       AND OLD.payment_status IS NOT DISTINCT FROM NEW.payment_status
       AND OLD.final_net_balance IS NOT DISTINCT FROM NEW.final_net_balance
       AND OLD.bonus_amount IS NOT DISTINCT FROM NEW.bonus_amount
       AND OLD.discount_amount IS NOT DISTINCT FROM NEW.discount_amount THEN
      RETURN NEW;
    END IF;

    IF NEW.settlement_status = 'voided' AND OLD.settlement_status IS DISTINCT FROM 'voided' THEN
      v_ev := 'SETTLEMENT_VOIDED';
      v_eff := COALESCE(NEW.voided_at, v_ts);
    ELSIF NEW.payment_status = 'paid' AND OLD.payment_status IS DISTINCT FROM 'paid' THEN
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
$function$
;


CREATE OR REPLACE FUNCTION public.create_and_pay_driver_settlement_atomic(p_driver_id uuid, p_cutoff_at timestamp with time zone, p_driver_commission_pct numeric DEFAULT 80.00, p_bonus_amount numeric DEFAULT 0.00, p_discount_amount numeric DEFAULT 0.00, p_discount_reason text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_user_id UUID;
    v_user_role VARCHAR;
    v_settlement_id UUID;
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

    -- Lock candidate rides FOR UPDATE to prevent race conditions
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
        COALESCE(SUM(total_fare) FILTER (WHERE payment_method = 'Efectivo'), 0.00),
        COALESCE(SUM(total_fare) FILTER (WHERE payment_method = 'QR'), 0.00),
        COALESCE(SUM(total_fare) FILTER (WHERE payment_method = 'Ticket'), 0.00),
        MIN(created_at),
        MAX(created_at)
    INTO 
        v_total_rides,
        v_gross_amount,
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
    v_driver_base_share := ROUND(v_gross_amount * (p_driver_commission_pct / 100.00), 2);
    v_central_commission_amount := v_gross_amount - v_driver_base_share;
    
    -- FINANCIAL RULE: Money collected by driver = Cash + QR. Net balance = 80% share - Cash - QR.
    v_gross_net_balance := v_driver_base_share - v_cash_collected - v_qr_collected;
    v_final_net_balance := v_gross_net_balance + p_bonus_amount - p_discount_amount;

    IF v_final_net_balance > 0.009 THEN
        v_result_type := 'motojat_paga';
    ELSIF v_final_net_balance < -0.009 THEN
        v_result_type := 'motoquero_rinde';
    ELSE
        v_result_type := 'conciliado';
    END IF;

    -- Insert Driver Settlement Header as CLOSED and PAID atomically
    INSERT INTO public.driver_settlements (
        driver_id,
        cutoff_at,
        period_start,
        period_end,
        total_rides,
        gross_amount,
        central_commission_pct,
        central_commission_amount,
        driver_payout_amount,
        driver_commission_pct,
        driver_base_share,
        cash_collected,
        qr_collected,
        ticket_collected,
        bonus_amount,
        discount_amount,
        discount_reason,
        final_net_balance,
        result_type,
        settlement_status,
        payment_status,
        created_by,
        settled_by,
        paid_at,
        paid_by
    ) VALUES (
        p_driver_id,
        p_cutoff_at,
        v_min_created_at,
        v_max_created_at,
        v_total_rides,
        v_gross_amount,
        v_central_commission_pct,
        v_central_commission_amount,
        v_driver_base_share,
        p_driver_commission_pct,
        v_driver_base_share,
        v_cash_collected,
        v_qr_collected,
        v_ticket_collected,
        p_bonus_amount,
        p_discount_amount,
        p_discount_reason,
        v_final_net_balance,
        v_result_type,
        'closed',
        'paid',
        v_user_id,
        v_user_id,
        now(),
        v_user_id
    ) RETURNING id INTO v_settlement_id;

    -- Insert snapshot items
    INSERT INTO public.driver_settlement_items (
        settlement_id,
        ride_id,
        fare_amount_snapshot,
        driver_pct_snapshot,
        driver_share_snapshot,
        payment_method_snapshot,
        ticket_id,
        ride_created_at
    )
    SELECT 
        v_settlement_id,
        r.id,
        r.total_fare,
        p_driver_commission_pct,
        ROUND(r.total_fare * (p_driver_commission_pct / 100.00), 2),
        r.payment_method,
        t.id,
        r.created_at
    FROM public.rides r
    LEFT JOIN public.corporate_tickets t ON t.ride_id = r.id
    WHERE r.driver_id = p_driver_id 
      AND r.status = 'completed' 
      AND r.is_settled = FALSE 
      AND r.created_at <= p_cutoff_at;

    -- Lock rides
    UPDATE public.rides
    SET is_settled = TRUE,
        settlement_id = v_settlement_id
    WHERE driver_id = p_driver_id 
      AND status = 'completed' 
      AND is_settled = FALSE 
      AND created_at <= p_cutoff_at;

    -- Update linked corporate tickets if any
    UPDATE public.corporate_tickets
    SET status = 'settled',
        settlement_id = v_settlement_id,
        updated_at = now()
    WHERE ride_id IN (
        SELECT ride_id FROM public.driver_settlement_items WHERE settlement_id = v_settlement_id
    );

    RETURN v_settlement_id;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.create_driver_settlement_atomic(p_driver_id uuid, p_cutoff_at timestamp with time zone, p_driver_commission_pct numeric DEFAULT 80.00, p_bonus_amount numeric DEFAULT 0.00, p_discount_amount numeric DEFAULT 0.00, p_discount_reason text DEFAULT NULL::text, p_status character varying DEFAULT 'closed'::character varying)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_user_id UUID;
    v_user_role VARCHAR;
    v_settlement_id UUID;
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

    -- Lock candidate rides FOR UPDATE to prevent race conditions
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
        COALESCE(SUM(total_fare) FILTER (WHERE payment_method = 'Efectivo'), 0.00),
        COALESCE(SUM(total_fare) FILTER (WHERE payment_method = 'QR'), 0.00),
        COALESCE(SUM(total_fare) FILTER (WHERE payment_method = 'Ticket'), 0.00),
        MIN(created_at),
        MAX(created_at)
    INTO 
        v_total_rides,
        v_gross_amount,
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
    v_driver_base_share := ROUND(v_gross_amount * (p_driver_commission_pct / 100.00), 2);
    v_central_commission_amount := v_gross_amount - v_driver_base_share;
    
    -- FINANCIAL RULE: Money collected by driver = Cash + QR. Net balance = 80% share - Cash - QR.
    v_gross_net_balance := v_driver_base_share - v_cash_collected - v_qr_collected;
    v_final_net_balance := v_gross_net_balance + p_bonus_amount - p_discount_amount;

    IF v_final_net_balance > 0.009 THEN
        v_result_type := 'motojat_paga';
    ELSIF v_final_net_balance < -0.009 THEN
        v_result_type := 'motoquero_rinde';
    ELSE
        v_result_type := 'conciliado';
    END IF;

    -- Insert Driver Settlement Header
    INSERT INTO public.driver_settlements (
        driver_id,
        cutoff_at,
        period_start,
        period_end,
        total_rides,
        gross_amount,
        central_commission_pct,
        central_commission_amount,
        driver_payout_amount,
        driver_commission_pct,
        driver_base_share,
        cash_collected,
        qr_collected,
        ticket_collected,
        bonus_amount,
        discount_amount,
        discount_reason,
        final_net_balance,
        result_type,
        settlement_status,
        payment_status,
        created_by,
        settled_by
    ) VALUES (
        p_driver_id,
        p_cutoff_at,
        v_min_created_at,
        v_max_created_at,
        v_total_rides,
        v_gross_amount,
        v_central_commission_pct,
        v_central_commission_amount,
        v_driver_base_share,
        p_driver_commission_pct,
        v_driver_base_share,
        v_cash_collected,
        v_qr_collected,
        v_ticket_collected,
        p_bonus_amount,
        p_discount_amount,
        p_discount_reason,
        v_final_net_balance,
        v_result_type,
        p_status,
        'pending_payment',
        v_user_id,
        v_user_id
    ) RETURNING id INTO v_settlement_id;

    -- IF status IS 'closed', create snapshot items and lock rides immediately.
    IF p_status = 'closed' THEN
        INSERT INTO public.driver_settlement_items (
            settlement_id,
            ride_id,
            fare_amount_snapshot,
            driver_pct_snapshot,
            driver_share_snapshot,
            payment_method_snapshot,
            ticket_id,
            ride_created_at
        )
        SELECT 
            v_settlement_id,
            r.id,
            r.total_fare,
            p_driver_commission_pct,
            ROUND(r.total_fare * (p_driver_commission_pct / 100.00), 2),
            r.payment_method,
            t.id,
            r.created_at
        FROM public.rides r
        LEFT JOIN public.corporate_tickets t ON t.ride_id = r.id
        WHERE r.driver_id = p_driver_id 
          AND r.status = 'completed' 
          AND r.is_settled = FALSE 
          AND r.created_at <= p_cutoff_at;

        UPDATE public.rides
        SET is_settled = TRUE,
            settlement_id = v_settlement_id
        WHERE driver_id = p_driver_id 
          AND status = 'completed' 
          AND is_settled = FALSE 
          AND created_at <= p_cutoff_at;

        UPDATE public.corporate_tickets
        SET status = 'settled',
            settlement_id = v_settlement_id,
            updated_at = now()
        WHERE ride_id IN (
            SELECT ride_id FROM public.driver_settlement_items WHERE settlement_id = v_settlement_id
        );
    END IF;

    RETURN v_settlement_id;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.mark_settlement_as_paid_atomic(p_settlement_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_user_id UUID;
    v_user_role VARCHAR;
    v_settlement_status VARCHAR;
    v_payment_status VARCHAR;
BEGIN
    v_user_id := auth.uid();
    v_user_role := public.get_user_role();

    IF v_user_role NOT IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR') THEN
        RAISE EXCEPTION 'No tiene permisos para registrar el pago de liquidaciones.';
    END IF;

    SELECT settlement_status, payment_status
    INTO v_settlement_status, v_payment_status
    FROM public.driver_settlements
    WHERE id = p_settlement_id
    FOR UPDATE;

    IF v_settlement_status IS NULL THEN
        RAISE EXCEPTION 'La liquidación especificada no existe.';
    END IF;

    IF v_settlement_status = 'voided' THEN
        RAISE EXCEPTION 'No se puede registrar el pago de una liquidación anulada.';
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
$function$
;

CREATE OR REPLACE FUNCTION public.void_driver_settlement_atomic(p_settlement_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_user_id UUID;
    v_user_role VARCHAR;
    v_settlement_status VARCHAR;
    v_payment_status VARCHAR;
BEGIN
    v_user_id := auth.uid();
    v_user_role := public.get_user_role();

    IF v_user_role NOT IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR') THEN
        RAISE EXCEPTION 'No tiene permisos para anular liquidaciones.';
    END IF;

    SELECT settlement_status, payment_status
    INTO v_settlement_status, v_payment_status
    FROM public.driver_settlements
    WHERE id = p_settlement_id
    FOR UPDATE;

    IF v_settlement_status IS NULL THEN
        RAISE EXCEPTION 'La liquidación especificada no existe.';
    END IF;

    IF v_payment_status = 'paid' THEN
        RAISE EXCEPTION 'No se puede anular una liquidación que ya fue efectivamente pagada al motoquero.';
    END IF;

    IF v_settlement_status = 'voided' THEN
        RAISE EXCEPTION 'La liquidación ya se encuentra anulada.';
    END IF;

    UPDATE public.rides
    SET is_settled = FALSE,
        settlement_id = NULL
    WHERE settlement_id = p_settlement_id;

    UPDATE public.driver_settlements
    SET settlement_status = 'voided',
        updated_at = now()
    WHERE id = p_settlement_id;
END;
$function$
;


ALTER TABLE public.driver_settlements
  DROP CONSTRAINT IF EXISTS chk_payment_status;
ALTER TABLE public.driver_settlements
  ADD CONSTRAINT chk_payment_status
  CHECK (payment_status IN ('pending_payment', 'paid'));

ALTER TABLE public.driver_obligation_events
  DROP CONSTRAINT IF EXISTS driver_obligation_events_event_type_check;
ALTER TABLE public.driver_obligation_events
  ADD CONSTRAINT driver_obligation_events_event_type_check
  CHECK (event_type IN ('SETTLEMENT_CREATED', 'SETTLEMENT_UPDATED', 'SETTLEMENT_PAID', 'SETTLEMENT_VOIDED', 'SETTLEMENT_DELETED'));

DROP INDEX IF EXISTS public.idx_driver_settlements_rendition_idempotency_key;
DROP INDEX IF EXISTS public.idx_driver_settlements_void_idempotency_key;
DROP INDEX IF EXISTS public.idx_driver_settlements_idempotency_key;

ALTER TABLE public.driver_settlements
  DROP COLUMN IF EXISTS rendition_request_fingerprint,
  DROP COLUMN IF EXISTS rendition_idempotency_key,
  DROP COLUMN IF EXISTS rendition_received_by,
  DROP COLUMN IF EXISTS rendition_received_at,
  DROP COLUMN IF EXISTS rendition_received_amount,
  DROP COLUMN IF EXISTS rendition_reference,
  DROP COLUMN IF EXISTS void_request_fingerprint,
  DROP COLUMN IF EXISTS void_idempotency_key,
  DROP COLUMN IF EXISTS voided_by,
  DROP COLUMN IF EXISTS void_reason,
  DROP COLUMN IF EXISTS request_fingerprint,
  DROP COLUMN IF EXISTS idempotency_key;

DROP INDEX IF EXISTS public.idx_unq_active_settlement_item_ride;
ALTER TABLE public.driver_settlement_items
  DROP COLUMN IF EXISTS is_voided;
CREATE UNIQUE INDEX IF NOT EXISTS unq_settlement_item_ride
  ON public.driver_settlement_items (ride_id);
