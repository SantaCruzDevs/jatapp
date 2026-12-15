-- ==============================================================================
-- P0-05: Anulación de pagos corporativos, rechazo de sobrepagos y corrección
-- excepcional versionada de períodos CLOSED
-- ==============================================================================

BEGIN;

-- 1. Columnas de auditoría e idempotencia de anulación en company_payments
ALTER TABLE public.company_payments
    ADD COLUMN IF NOT EXISTS voided_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS void_reason TEXT,
    ADD COLUMN IF NOT EXISTS void_idempotency_key VARCHAR(100),
    ADD COLUMN IF NOT EXISTS void_request_fingerprint VARCHAR(64),
    ADD COLUMN IF NOT EXISTS void_closing_id UUID REFERENCES public.period_closings(id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_company_payments_void_idem_key
    ON public.company_payments (void_idempotency_key)
    WHERE void_idempotency_key IS NOT NULL;

-- Permitir acción 'RECTIFIED_PAYMENT' en period_closing_audit_log si existe CHECK
DO $$
DECLARE
    v_con_name TEXT;
BEGIN
    SELECT conname INTO v_con_name
    FROM pg_constraint
    WHERE conrelid = 'public.period_closing_audit_log'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%action%';
    IF v_con_name IS NOT NULL THEN
        EXECUTE format('ALTER TABLE public.period_closing_audit_log DROP CONSTRAINT %I', v_con_name);
        ALTER TABLE public.period_closing_audit_log
            ADD CONSTRAINT chk_period_closing_audit_log_action CHECK (
                action IN (
                    'PREPARED', 'VALIDATED', 'INVALIDATED', 'EXECUTED',
                    'REOPENED', 'ANNUAL_REVIEW_FLAGGED', 'RECTIFIED_PAYMENT'
                )
            );
    END IF;
END $$;

-- 2. RBAC: añadir capacidad específica RECTIFY_CLOSED_PAYMENT (ADMIN y SUPERADMIN)
-- manteniendo REOPEN exclusivamente para SUPERADMIN
CREATE OR REPLACE FUNCTION public.has_global_closing_capability(p_capability TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_role TEXT;
    v_cap TEXT := UPPER(COALESCE(p_capability, ''));
BEGIN
    IF v_uid IS NULL THEN
        RETURN FALSE;
    END IF;

    SELECT role INTO v_role FROM public.profiles WHERE id = v_uid AND COALESCE(is_active, TRUE) = TRUE;
    IF v_role IS NULL THEN
        RETURN FALSE;
    END IF;

    IF v_cap = 'REOPEN' THEN
        RETURN (v_role = 'SUPERADMIN');
    END IF;

    IF v_role = 'SUPERADMIN' THEN
        RETURN v_cap IN ('VIEW', 'PREPARE', 'VALIDATE', 'INVALIDATE', 'EXECUTE', 'DOWNLOAD', 'REOPEN', 'RECTIFY_CLOSED_PAYMENT');
    END IF;

    IF v_role = 'ADMIN' THEN
        RETURN v_cap IN ('VIEW', 'PREPARE', 'VALIDATE', 'INVALIDATE', 'EXECUTE', 'DOWNLOAD', 'RECTIFY_CLOSED_PAYMENT');
    END IF;

    IF v_role = 'SUPERVISOR' THEN
        IF v_cap NOT IN ('VIEW', 'PREPARE', 'VALIDATE', 'INVALIDATE', 'EXECUTE', 'DOWNLOAD') THEN
            RETURN FALSE;
        END IF;

        IF v_cap IN ('VALIDATE', 'INVALIDATE') THEN
            RETURN EXISTS (
                SELECT 1 FROM public.user_permissions up
                WHERE up.profile_id = v_uid AND up.permission_key = 'global_closing.edit'
            ) AND EXISTS (
                SELECT 1 FROM public.user_permissions up
                WHERE up.profile_id = v_uid
                  AND up.permission_key IN ('global_closing.prepare', 'global_closing.execute')
            );
        END IF;

        RETURN EXISTS (
            SELECT 1 FROM public.user_permissions up
            WHERE up.profile_id = v_uid
              AND up.permission_key IN ('global_closing.prepare', 'global_closing.execute', 'global_closing.edit')
        );
    END IF;

    RETURN FALSE;
END;
$$;

REVOKE ALL ON FUNCTION public.has_global_closing_capability(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_global_closing_capability(TEXT) TO authenticated;

-- 3. Helper interno compartido de reapertura (no expuesto directamente)
CREATE OR REPLACE FUNCTION public._reopen_closing_internal(
    p_closing_id UUID,
    p_reason TEXT,
    p_actor_id UUID,
    p_metadata JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_target RECORD;
    v_annual_active RECORD;
BEGIN
    IF p_reason IS NULL OR length(trim(p_reason)) < 10 THEN
        RAISE EXCEPTION 'Motivo obligatorio insuficiente (mínimo 10 caracteres).' USING ERRCODE = '22023';
    END IF;

    SELECT id, closing_type, period_year, period_key, status, closing_code
    INTO v_target
    FROM public.period_closings
    WHERE id = p_closing_id
    FOR UPDATE;

    IF v_target.id IS NULL THEN
        RAISE EXCEPTION 'Cierre no encontrado: %', p_closing_id USING ERRCODE = 'P0002';
    END IF;

    IF v_target.status <> 'CLOSED' THEN
        RAISE EXCEPTION 'Solo se puede reabrir un cierre CLOSED (estado actual: %).', v_target.status USING ERRCODE = '22023';
    END IF;

    UPDATE public.period_closings
    SET status = 'REOPENED',
        reopened_at = clock_timestamp(),
        reopened_by = p_actor_id,
        reopen_reason = trim(p_reason)
    WHERE id = p_closing_id;

    INSERT INTO public.period_closing_audit_log (closing_id, action, actor_id, reason, metadata)
    VALUES (p_closing_id, 'REOPENED', p_actor_id, trim(p_reason), COALESCE(p_metadata, '{}'::jsonb));

    IF v_target.closing_type = 'MONTHLY' THEN
        SELECT id, closing_code INTO v_annual_active
        FROM public.period_closings
        WHERE closing_type = 'ANNUAL' AND period_year = v_target.period_year AND status = 'CLOSED';

        IF v_annual_active.id IS NOT NULL THEN
            INSERT INTO public.period_closing_audit_log (closing_id, action, actor_id, reason, metadata)
            VALUES (
                v_annual_active.id, 'ANNUAL_REVIEW_FLAGGED', p_actor_id,
                'Reapertura del cierre mensual ' || v_target.closing_code,
                jsonb_build_object('reopened_monthly_id', p_closing_id, 'reopened_monthly_code', v_target.closing_code)
            );
        END IF;
    END IF;

    RETURN jsonb_build_object(
        'closing_id', p_closing_id,
        'closing_code', v_target.closing_code,
        'status', 'REOPENED'
    );
END;
$$;

REVOKE ALL ON FUNCTION public._reopen_closing_internal(UUID, TEXT, UUID, JSONB) FROM PUBLIC, anon, authenticated, service_role;

-- Refactorizar reopen_global_closing_atomic manteniendo REOPEN exclusivo de SUPERADMIN
CREATE OR REPLACE FUNCTION public.reopen_global_closing_atomic(
    p_closing_id UUID,
    p_reason TEXT,
    p_idempotency_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_idem JSONB;
    v_target RECORD;
    v_reopen_res JSONB;
    v_out JSONB;
BEGIN
    IF NOT public.has_global_closing_capability('REOPEN') THEN
        RAISE EXCEPTION 'Permiso denegado: Solo SUPERADMIN puede reabrir un cierre oficial.' USING ERRCODE = '42501';
    END IF;

    IF p_idempotency_key IS NOT NULL THEN
        SELECT response_payload INTO v_idem
        FROM public.global_closing_idempotency_log
        WHERE operation_name = 'reopen_global_closing_atomic' AND idempotency_key = p_idempotency_key;
        IF v_idem IS NOT NULL THEN
            RETURN v_idem || jsonb_build_object('idempotent_replay', TRUE);
        END IF;
    END IF;

    SELECT id, closing_type, period_year, period_key
    INTO v_target FROM public.period_closings WHERE id = p_closing_id;

    IF v_target.id IS NULL THEN
        RAISE EXCEPTION 'Cierre no encontrado: %', p_closing_id USING ERRCODE = 'P0002';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('global_closing_annual:' || v_target.period_year::text));
    IF v_target.closing_type = 'MONTHLY' THEN
        PERFORM pg_advisory_xact_lock(hashtext('global_closing_monthly:' || v_target.period_key));
    END IF;

    v_reopen_res := public._reopen_closing_internal(p_closing_id, p_reason, v_uid, '{}'::jsonb);
    v_out := jsonb_build_object('idempotent_replay', FALSE) || v_reopen_res;

    IF p_idempotency_key IS NOT NULL THEN
        INSERT INTO public.global_closing_idempotency_log (operation_name, idempotency_key, response_payload, actor_id)
        VALUES ('reopen_global_closing_atomic', p_idempotency_key, v_out, v_uid);
    END IF;
    RETURN v_out;
END;
$$;

REVOKE ALL ON FUNCTION public.reopen_global_closing_atomic(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reopen_global_closing_atomic(UUID, TEXT, TEXT) TO authenticated;

-- 4. Actualizar register_company_payment_atomic: rechazar pagos > deuda y desactivar créditos/sobrepagos
CREATE OR REPLACE FUNCTION public.register_company_payment_atomic(
    p_company_id UUID,
    p_amount NUMERIC(10,2),
    p_payment_method VARCHAR(50),
    p_idempotency_key VARCHAR(100),
    p_reference_number VARCHAR(100) DEFAULT NULL,
    p_notes TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_user_id UUID := auth.uid();
    v_user_role TEXT;
    v_company RECORD;
    v_existing_payment_id UUID;
    v_total_closed_debt NUMERIC(12,2) := 0.00;
    v_unsettled_charges NUMERIC(12,2) := 0.00;
    v_unsettled_adjustments NUMERIC(12,2) := 0.00;
    v_total_accumulated_debt NUMERIC(12,2) := 0.00;
    v_total_confirmed_payments NUMERIC(12,2) := 0.00;
    v_current_pending_debt NUMERIC(12,2) := 0.00;
    v_applied_amount NUMERIC(10,2) := 0.00;
    v_overpayment_amount NUMERIC(10,2) := 0.00;
    v_payment_id UUID;
    v_remaining_to_allocate NUMERIC(10,2) := 0.00;
    v_ride_rec RECORD;
    v_ride_already_allocated NUMERIC(10,2) := 0.00;
    v_ride_pending NUMERIC(10,2) := 0.00;
    v_alloc_amount NUMERIC(10,2) := 0.00;
    v_regime_rec RECORD;
    v_prev_cum_gross NUMERIC(12,2);
    v_curr_cum_gross NUMERIC(12,2);
    v_ride_gross_cap NUMERIC(10,2);
    v_ride_effective_tax NUMERIC(10,2);
    v_regime_tax_rate NUMERIC(6,4);
BEGIN
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Acceso denegado: Se requiere usuario autenticado.' USING ERRCODE = '42501';
    END IF;

    SELECT role INTO v_user_role FROM public.profiles WHERE id = v_user_id AND is_active = TRUE;
    IF v_user_role IS NULL OR v_user_role NOT IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR') THEN
        RAISE EXCEPTION 'Permiso denegado: Rol % no autorizado para registrar pagos corporativos.', COALESCE(v_user_role, 'NONE') USING ERRCODE = '42501';
    END IF;

    IF p_amount IS NULL OR p_amount <= 0 THEN
        RAISE EXCEPTION 'El monto del pago debe ser estrictamente positivo.' USING ERRCODE = '22023';
    END IF;
    IF p_idempotency_key IS NULL OR trim(p_idempotency_key) = '' THEN
        RAISE EXCEPTION 'La clave de idempotencia es obligatoria.' USING ERRCODE = '22023';
    END IF;

    SELECT id, business_name, tax_mode INTO v_company
    FROM public.companies
    WHERE id = p_company_id
    FOR UPDATE;

    IF v_company.id IS NULL THEN
        RAISE EXCEPTION 'Empresa no encontrada: %', p_company_id USING ERRCODE = 'P0002';
    END IF;

    SELECT id INTO v_existing_payment_id
    FROM public.company_payments
    WHERE idempotency_key = p_idempotency_key;

    IF v_existing_payment_id IS NOT NULL THEN
        IF EXISTS (
            SELECT 1 FROM public.company_payments
            WHERE id = v_existing_payment_id
              AND company_id = p_company_id
              AND amount = p_amount
              AND payment_method = p_payment_method
        ) THEN
            RETURN v_existing_payment_id;
        ELSE
            RAISE EXCEPTION 'Conflicto de idempotencia: La clave % ya fue utilizada con otros parámetros.', p_idempotency_key USING ERRCODE = '23505';
        END IF;
    END IF;

    SELECT COALESCE(final_accumulated_balance, 0.00) INTO v_total_closed_debt
    FROM public.company_settlements
    WHERE company_id = p_company_id AND settlement_status = 'closed'
    ORDER BY period_end DESC, closed_at DESC
    LIMIT 1;
    v_total_closed_debt := COALESCE(v_total_closed_debt, 0.00);

    WITH unsettled_rides AS (
        SELECT
            r.id,
            r.total_fare,
            COALESCE(
                NULLIF(btrim(r.effective_tax_mode), ''),
                (
                    SELECT h.tax_mode
                    FROM public.company_tax_mode_history h
                    WHERE h.company_id = r.company_id
                      AND h.valid_from <= r.created_at
                      AND (h.valid_to IS NULL OR r.created_at < h.valid_to)
                    ORDER BY h.valid_from DESC, h.recorded_at DESC, h.event_sequence DESC
                    LIMIT 1
                ),
                'SIN_FACTURA'
            ) AS resolved_tax_mode
        FROM public.rides r
        WHERE r.company_id = p_company_id
          AND r.status = 'completed'
          AND LOWER(COALESCE(r.payment_method, '')) = 'ticket'
          AND NOT EXISTS (
              SELECT 1 FROM public.company_settlement_items csi
              WHERE csi.ride_id = r.id
          )
    ),
    regime_totals AS (
        SELECT
            resolved_tax_mode,
            COALESCE(SUM(total_fare), 0.00) AS base_sum
        FROM unsettled_rides
        GROUP BY resolved_tax_mode
    )
    SELECT COALESCE(SUM(
        base_sum + ROUND(base_sum * CASE
            WHEN resolved_tax_mode = 'IVA_13' THEN 0.1300
            WHEN resolved_tax_mode = 'EFECTIVA_14_94' THEN 0.1494
            ELSE 0.0000
        END, 2)
    ), 0.00)
    INTO v_unsettled_charges
    FROM regime_totals;

    SELECT COALESCE(SUM(
        CASE WHEN adjustment_type = 'charge_increase' THEN ABS(amount)
             WHEN adjustment_type = 'credit_discount' THEN -ABS(amount)
             ELSE amount END
    ), 0.00) INTO v_unsettled_adjustments
    FROM public.company_adjustments
    WHERE company_id = p_company_id
      AND adjustment_status IN ('pending', 'applied_to_next_period');

    SELECT COALESCE(SUM(applied_amount), 0.00) INTO v_total_confirmed_payments
    FROM public.company_payments
    WHERE company_id = p_company_id
      AND payment_status IN ('confirmed', 'unreconciled_overpayment');

    v_total_accumulated_debt := v_total_closed_debt + v_unsettled_charges + v_unsettled_adjustments;
    v_current_pending_debt := GREATEST(0.00, v_total_accumulated_debt - v_total_confirmed_payments);

    -- Regla 3.1 y 3.2: No permitir pagos superiores a la deuda ni sobrepagos/créditos
    IF p_amount > v_current_pending_debt THEN
        RAISE EXCEPTION 'El importe ingresado supera la deuda pendiente de la empresa. Verifique el importe del pago y el estado de cuenta antes de continuar. Deuda pendiente: Bs. %, Importe ingresado: Bs. %, Diferencia: Bs. %.',
            round(v_current_pending_debt, 2),
            round(p_amount, 2),
            round(p_amount - v_current_pending_debt, 2)
            USING ERRCODE = '22023';
    END IF;

    v_applied_amount := p_amount;
    v_overpayment_amount := 0.00;

    INSERT INTO public.company_payments (
        company_id, amount, applied_amount, overpayment_amount,
        payment_date, payment_method, reference_number, notes,
        registered_by, idempotency_key, payment_status, created_at
    ) VALUES (
        p_company_id, p_amount, v_applied_amount, v_overpayment_amount,
        now(), p_payment_method, p_reference_number, p_notes,
        v_user_id, p_idempotency_key, 'confirmed', now()
    )
    RETURNING id INTO v_payment_id;

    v_remaining_to_allocate := v_applied_amount;

    IF v_remaining_to_allocate > 0 THEN
        CREATE TEMP TABLE IF NOT EXISTS _p001_1_fifo_caps (
            ride_id UUID PRIMARY KEY,
            gross_cap NUMERIC(10,2) NOT NULL
        ) ON COMMIT DROP;
        TRUNCATE TABLE _p001_1_fifo_caps;

        FOR v_regime_rec IN
            SELECT DISTINCT
                COALESCE(
                    NULLIF(btrim(r.effective_tax_mode), ''),
                    (
                        SELECT h.tax_mode
                        FROM public.company_tax_mode_history h
                        WHERE h.company_id = r.company_id
                          AND h.valid_from <= r.created_at
                          AND (h.valid_to IS NULL OR r.created_at < h.valid_to)
                        ORDER BY h.valid_from DESC, h.recorded_at DESC, h.event_sequence DESC
                        LIMIT 1
                    ),
                    'SIN_FACTURA'
                ) AS resolved_tax_mode
            FROM public.rides r
            WHERE r.company_id = p_company_id
              AND r.status = 'completed'
              AND LOWER(COALESCE(r.payment_method, '')) = 'ticket'
              AND NOT EXISTS (
                  SELECT 1 FROM public.company_settlement_items csi
                  WHERE csi.ride_id = r.id
              )
        LOOP
            v_regime_tax_rate := CASE
                WHEN v_regime_rec.resolved_tax_mode = 'IVA_13' THEN 0.1300
                WHEN v_regime_rec.resolved_tax_mode = 'EFECTIVA_14_94' THEN 0.1494
                ELSE 0.0000
            END;

            v_prev_cum_gross := 0.00;
            v_curr_cum_gross := 0.00;

            FOR v_ride_rec IN
                SELECT r.id, r.total_fare, r.created_at
                FROM public.rides r
                WHERE r.company_id = p_company_id
                  AND r.status = 'completed'
                  AND LOWER(COALESCE(r.payment_method, '')) = 'ticket'
                  AND NOT EXISTS (
                      SELECT 1 FROM public.company_settlement_items csi
                      WHERE csi.ride_id = r.id
                  )
                  AND COALESCE(
                      NULLIF(btrim(r.effective_tax_mode), ''),
                      (
                          SELECT h.tax_mode
                          FROM public.company_tax_mode_history h
                          WHERE h.company_id = r.company_id
                            AND h.valid_from <= r.created_at
                            AND (h.valid_to IS NULL OR r.created_at < h.valid_to)
                          ORDER BY h.valid_from DESC, h.recorded_at DESC, h.event_sequence DESC
                          LIMIT 1
                      ),
                      'SIN_FACTURA'
                  ) = v_regime_rec.resolved_tax_mode
                ORDER BY r.created_at ASC, r.id ASC
            LOOP
                v_prev_cum_gross := v_curr_cum_gross + ROUND(v_curr_cum_gross * v_regime_tax_rate, 2);
                v_curr_cum_gross := v_curr_cum_gross + COALESCE(v_ride_rec.total_fare, 0.00);
                v_ride_gross_cap := ROUND((v_curr_cum_gross + ROUND(v_curr_cum_gross * v_regime_tax_rate, 2)) - v_prev_cum_gross, 2);

                INSERT INTO _p001_1_fifo_caps(ride_id, gross_cap)
                VALUES (v_ride_rec.id, v_ride_gross_cap);
            END LOOP;
        END LOOP;

        FOR v_ride_rec IN
            SELECT r.id, fc.gross_cap
            FROM public.rides r
            JOIN _p001_1_fifo_caps fc ON fc.ride_id = r.id
            ORDER BY r.created_at ASC, r.id ASC
        LOOP
            EXIT WHEN v_remaining_to_allocate <= 0;

            v_ride_effective_tax := v_ride_rec.gross_cap;

            SELECT COALESCE(SUM(cpa.amount_applied), 0.00) INTO v_ride_already_allocated
            FROM public.company_payment_allocations cpa
            JOIN public.company_payments cp ON cp.id = cpa.payment_id
            WHERE cpa.ride_id = v_ride_rec.id
              AND cp.payment_status <> 'voided';

            v_ride_pending := GREATEST(0.00, v_ride_effective_tax - v_ride_already_allocated);

            IF v_ride_pending > 0 THEN
                v_alloc_amount := LEAST(v_remaining_to_allocate, v_ride_pending);

                INSERT INTO public.company_payment_allocations (
                    payment_id, ride_id, amount_applied
                ) VALUES (
                    v_payment_id, v_ride_rec.id, v_alloc_amount
                );

                v_remaining_to_allocate := v_remaining_to_allocate - v_alloc_amount;
            END IF;
        END LOOP;
    END IF;

    RETURN v_payment_id;
END;
$$;

REVOKE ALL ON FUNCTION public.register_company_payment_atomic(UUID, NUMERIC, VARCHAR, VARCHAR, VARCHAR, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_company_payment_atomic(UUID, NUMERIC, VARCHAR, VARCHAR, VARCHAR, TEXT) TO authenticated, service_role;

-- 5. Anulación ordinaria de pagos corporativos (período abierto)
CREATE OR REPLACE FUNCTION public.void_company_payment_atomic(
    p_payment_id UUID,
    p_void_reason TEXT,
    p_idempotency_key VARCHAR(100) DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_role TEXT;
    v_idem_key VARCHAR(100) := NULLIF(btrim(COALESCE(p_idempotency_key, '')), '');
    v_reason TEXT := btrim(COALESCE(p_void_reason, ''));
    v_fingerprint VARCHAR(64);
    v_existing RECORD;
    v_company_id UUID;
    v_payment RECORD;
    v_closed_period RECORD;
    v_voided_at TIMESTAMPTZ := clock_timestamp();
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Acceso denegado: Se requiere usuario autenticado.' USING ERRCODE = '42501';
    END IF;

    SELECT role INTO v_role FROM public.profiles WHERE id = v_uid AND COALESCE(is_active, TRUE) = TRUE;
    IF v_role IS NULL OR v_role NOT IN ('SUPERADMIN', 'ADMIN') THEN
        RAISE EXCEPTION 'Permiso denegado: Rol % no autorizado para anular pagos corporativos.', COALESCE(v_role, 'NONE') USING ERRCODE = '42501';
    END IF;

    IF length(v_reason) < 3 THEN
        RAISE EXCEPTION 'El motivo de anulación es obligatorio (mínimo 3 caracteres).' USING ERRCODE = '22023';
    END IF;

    v_fingerprint := encode(
        sha256(convert_to(p_payment_id::text || '|' || v_reason || '|' || v_uid::text, 'UTF8')),
        'hex'
    );

    IF v_idem_key IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock(hashtext('void_company_payment_idem:' || v_idem_key));

        SELECT id, payment_status, voided_at, void_reason, void_request_fingerprint
        INTO v_existing
        FROM public.company_payments
        WHERE void_idempotency_key = v_idem_key;

        IF v_existing.id IS NOT NULL THEN
            IF v_existing.void_request_fingerprint = v_fingerprint THEN
                RETURN jsonb_build_object(
                    'idempotent_replay', TRUE,
                    'payment_id', v_existing.id,
                    'payment_status', v_existing.payment_status,
                    'voided_at', v_existing.voided_at,
                    'void_reason', v_existing.void_reason
                );
            ELSE
                RAISE EXCEPTION 'Conflicto de idempotencia: La clave % ya fue utilizada con otro payload.', v_idem_key USING ERRCODE = '23505';
            END IF;
        END IF;
    END IF;

    SELECT company_id INTO v_company_id FROM public.company_payments WHERE id = p_payment_id;
    IF v_company_id IS NULL THEN
        RAISE EXCEPTION 'Pago corporativo no encontrado: %', p_payment_id USING ERRCODE = 'P0002';
    END IF;

    -- Orden de locks: companies FOR UPDATE -> company_payments FOR UPDATE
    PERFORM 1 FROM public.companies WHERE id = v_company_id FOR UPDATE;
    SELECT * INTO v_payment FROM public.company_payments WHERE id = p_payment_id FOR UPDATE;

    IF v_payment.payment_status = 'voided' THEN
        RAISE EXCEPTION 'El pago % ya fue anulado anteriormente.', p_payment_id USING ERRCODE = '22023';
    END IF;

    SELECT id, period_key, closing_code INTO v_closed_period
    FROM public.period_closings
    WHERE closing_type = 'MONTHLY'
      AND status = 'CLOSED'
      AND v_payment.payment_date >= period_start
      AND v_payment.payment_date < period_end
    LIMIT 1;

    IF v_closed_period.id IS NOT NULL THEN
        RAISE EXCEPTION 'El pago pertenece al período cerrado % (%). Utilice la corrección excepcional de período cerrado.',
            v_closed_period.period_key, v_closed_period.closing_code USING ERRCODE = '22023';
    END IF;

    UPDATE public.company_payments
    SET payment_status = 'voided',
        voided_at = v_voided_at,
        voided_by = v_uid,
        void_reason = v_reason,
        void_idempotency_key = v_idem_key,
        void_request_fingerprint = v_fingerprint
    WHERE id = p_payment_id;

    RETURN jsonb_build_object(
        'idempotent_replay', FALSE,
        'payment_id', p_payment_id,
        'company_id', v_company_id,
        'payment_status', 'voided',
        'voided_at', v_voided_at,
        'void_reason', v_reason
    );
END;
$$;

REVOKE ALL ON FUNCTION public.void_company_payment_atomic(UUID, TEXT, VARCHAR) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.void_company_payment_atomic(UUID, TEXT, VARCHAR) TO authenticated, service_role;

-- 6. Corrección excepcional versionada de pago en período CLOSED
CREATE OR REPLACE FUNCTION public.correct_closed_period_payment_atomic(
    p_payment_id UUID,
    p_reason TEXT,
    p_idempotency_key VARCHAR(100) DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_idem_key VARCHAR(100) := NULLIF(btrim(COALESCE(p_idempotency_key, '')), '');
    v_reason TEXT := btrim(COALESCE(p_reason, ''));
    v_fingerprint VARCHAR(64);
    v_idem_payload JSONB;
    v_existing_pay RECORD;
    v_company_id UUID;
    v_payment RECORD;
    v_v1 RECORD;
    v_next_year INTEGER;
    v_next_month INTEGER;
    v_next_period_key VARCHAR(10);
    v_later_closed TEXT;
    v_later_val RECORD;
    v_annual_closed TEXT;
    v_annual_val RECORD;
    v_v1_snap RECORD;
    v_v2_snap RECORD;
    v_prep_res JSONB;
    v_val_res JSONB;
    v_exec_res JSONB;
    v_v2_id UUID;
    v_voided_at TIMESTAMPTZ := clock_timestamp();
    v_out JSONB;
BEGIN
    IF NOT public.has_global_closing_capability('RECTIFY_CLOSED_PAYMENT') THEN
        RAISE EXCEPTION 'Permiso denegado: Solo ADMIN o SUPERADMIN pueden ejecutar correcciones excepcionales de períodos cerrados.' USING ERRCODE = '42501';
    END IF;

    IF length(v_reason) < 10 THEN
        RAISE EXCEPTION 'Justificación obligatoria insuficiente (mínimo 10 caracteres).' USING ERRCODE = '22023';
    END IF;

    v_fingerprint := encode(
        sha256(convert_to(p_payment_id::text || '|' || v_reason || '|' || COALESCE(v_uid::text, ''), 'UTF8')),
        'hex'
    );

    IF v_idem_key IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock(hashtext('rectify_closed_payment_idem:' || v_idem_key));

        SELECT response_payload INTO v_idem_payload
        FROM public.global_closing_idempotency_log
        WHERE operation_name = 'correct_closed_period_payment_atomic' AND idempotency_key = v_idem_key;

        IF v_idem_payload IS NOT NULL THEN
            IF v_idem_payload->>'request_fingerprint' = v_fingerprint THEN
                RETURN v_idem_payload || jsonb_build_object('idempotent_replay', TRUE);
            ELSE
                RAISE EXCEPTION 'Conflicto de idempotencia: La clave % ya fue utilizada con otro payload.', v_idem_key USING ERRCODE = '23505';
            END IF;
        END IF;

        SELECT id INTO v_existing_pay FROM public.company_payments WHERE void_idempotency_key = v_idem_key;
        IF v_existing_pay.id IS NOT NULL THEN
            RAISE EXCEPTION 'Conflicto de idempotencia: La clave % ya fue utilizada.', v_idem_key USING ERRCODE = '23505';
        END IF;
    END IF;

    SELECT company_id, payment_date INTO v_payment FROM public.company_payments WHERE id = p_payment_id;
    IF v_payment.company_id IS NULL THEN
        RAISE EXCEPTION 'Pago corporativo no encontrado: %', p_payment_id USING ERRCODE = 'P0002';
    END IF;
    v_company_id := v_payment.company_id;

    SELECT id, period_year, period_month, period_key, closing_code, version_number, status
    INTO v_v1
    FROM public.period_closings
    WHERE closing_type = 'MONTHLY'
      AND status = 'CLOSED'
      AND v_payment.payment_date >= period_start
      AND v_payment.payment_date < period_end
    LIMIT 1;

    IF v_v1.id IS NULL THEN
        RAISE EXCEPTION 'El pago % no pertenece a un período mensual CLOSED. Utilice la anulación ordinaria.', p_payment_id USING ERRCODE = '22023';
    END IF;

    IF v_v1.period_month = 12 THEN
        v_next_year := v_v1.period_year + 1;
        v_next_month := 1;
    ELSE
        v_next_year := v_v1.period_year;
        v_next_month := v_v1.period_month + 1;
    END IF;
    v_next_period_key := v_next_year::text || '-' || lpad(v_next_month::text, 2, '0');

    -- Orden de locks DAG: annual advisory -> monthly advisory (V1, siguiente período calendario y posteriores DRAFT/VALIDATED en orden cronológico) -> companies -> company_payments -> period_closings
    PERFORM pg_advisory_xact_lock(hashtext('global_closing_annual:' || v_v1.period_year::text));
    PERFORM pg_advisory_xact_lock(hashtext('global_closing_monthly:' || v_v1.period_key));
    FOR v_later_val IN
        SELECT period_key, period_year, period_month
        FROM (
            SELECT v_next_period_key AS period_key, v_next_year AS period_year, v_next_month AS period_month
            UNION
            SELECT period_key, period_year, period_month
            FROM public.period_closings
            WHERE closing_type = 'MONTHLY'
              AND status IN ('DRAFT', 'VALIDATED')
              AND (period_year > v_v1.period_year OR (period_year = v_v1.period_year AND period_month > v_v1.period_month))
        ) locks_set
        ORDER BY period_year ASC, period_month ASC
    LOOP
        PERFORM pg_advisory_xact_lock(hashtext('global_closing_monthly:' || v_later_val.period_key));
    END LOOP;

    PERFORM 1 FROM public.companies WHERE id = v_company_id FOR UPDATE;
    SELECT * INTO v_payment FROM public.company_payments WHERE id = p_payment_id FOR UPDATE;

    IF v_payment.payment_status = 'voided' THEN
        RAISE EXCEPTION 'El pago % ya fue anulado anteriormente.', p_payment_id USING ERRCODE = '22023';
    END IF;

    -- Bloquear si existen meses posteriores CLOSED (Opción 1A)
    SELECT string_agg(period_key || ' (' || closing_code || ')', ', ' ORDER BY period_year, period_month)
    INTO v_later_closed
    FROM public.period_closings
    WHERE closing_type = 'MONTHLY'
      AND status = 'CLOSED'
      AND (period_year > v_v1.period_year OR (period_year = v_v1.period_year AND period_month > v_v1.period_month));

    IF v_later_closed IS NOT NULL THEN
        RAISE EXCEPTION 'No se puede rectificar el período % porque existen períodos mensuales posteriores en estado CLOSED: %.',
            v_v1.period_key, v_later_closed USING ERRCODE = '22023';
    END IF;

    -- Bloquear si existe cierre anual CLOSED del mismo año
    SELECT closing_code INTO v_annual_closed
    FROM public.period_closings
    WHERE closing_type = 'ANNUAL' AND period_year = v_v1.period_year AND status = 'CLOSED'
    LIMIT 1;

    IF v_annual_closed IS NOT NULL THEN
        RAISE EXCEPTION 'No se puede rectificar el período % porque existe un cierre anual CLOSED (%).',
            v_v1.period_key, v_annual_closed USING ERRCODE = '22023';
    END IF;

    -- Invalidar cierres VALIDATED posteriores (mensuales y anual) para no dejar snapshots candidatos obsoletos
    FOR v_later_val IN
        SELECT id, period_key
        FROM public.period_closings
        WHERE closing_type = 'MONTHLY'
          AND status = 'VALIDATED'
          AND (period_year > v_v1.period_year OR (period_year = v_v1.period_year AND period_month > v_v1.period_month))
        ORDER BY period_year ASC, period_month ASC
    LOOP
        PERFORM public.invalidate_validated_closing_atomic(
            v_later_val.id,
            'Invalidado automáticamente por rectificación excepcional en ' || v_v1.period_key,
            NULL
        );
    END LOOP;

    SELECT id INTO v_annual_val
    FROM public.period_closings
    WHERE closing_type = 'ANNUAL' AND period_year = v_v1.period_year AND status = 'VALIDATED'
    LIMIT 1;

    IF v_annual_val.id IS NOT NULL THEN
        PERFORM public.invalidate_validated_closing_atomic(
            v_annual_val.id,
            'Invalidado automáticamente por rectificación excepcional en ' || v_v1.period_key,
            NULL
        );
    END IF;

    SELECT period_corporate_payments, closing_receivables, snapshot_sha256
    INTO v_v1_snap
    FROM public.period_closing_snapshots
    WHERE closing_id = v_v1.id;

    -- Anular pago conservando montos originales y registrando trazabilidad
    UPDATE public.company_payments
    SET payment_status = 'voided',
        voided_at = v_voided_at,
        voided_by = v_uid,
        void_reason = v_reason,
        void_idempotency_key = v_idem_key,
        void_request_fingerprint = v_fingerprint,
        void_closing_id = v_v1.id
    WHERE id = p_payment_id;

    -- Reabrir V1 mediante helper interno compartido (sin otorgar REOPEN general a ADMIN)
    PERFORM public._reopen_closing_internal(
        v_v1.id,
        'Rectificación excepcional pago ' || p_payment_id::text || ': ' || v_reason,
        v_uid,
        jsonb_build_object(
            'rectification', TRUE,
            'payment_id', p_payment_id,
            'original_closing_id', v_v1.id,
            'original_closing_code', v_v1.closing_code
        )
    );

    -- Generar y cerrar V2 en el mismo período contable
    v_prep_res := public.prepare_monthly_closing_atomic(v_v1.period_year, v_v1.period_month, NULL);
    v_v2_id := (v_prep_res->>'closing_id')::uuid;
    v_val_res := public.validate_monthly_closing_atomic(v_v2_id, NULL);
    v_exec_res := public.execute_monthly_closing_atomic(v_v2_id, NULL);

    SELECT period_corporate_payments, closing_receivables, snapshot_sha256
    INTO v_v2_snap
    FROM public.period_closing_snapshots
    WHERE closing_id = v_v2_id;

    INSERT INTO public.period_closing_audit_log (closing_id, action, actor_id, reason, metadata)
    VALUES (
        v_v2_id,
        'RECTIFIED_PAYMENT',
        v_uid,
        v_reason,
        jsonb_build_object(
            'payment_id', p_payment_id,
            'original_closing_id', v_v1.id,
            'original_closing_code', v_v1.closing_code,
            'original_payments', v_v1_snap.period_corporate_payments,
            'original_closing_receivables', v_v1_snap.closing_receivables,
            'original_snapshot_sha256', v_v1_snap.snapshot_sha256,
            'corrected_closing_id', v_v2_id,
            'corrected_closing_code', v_exec_res->>'closing_code',
            'corrected_payments', v_v2_snap.period_corporate_payments,
            'corrected_closing_receivables', v_v2_snap.closing_receivables,
            'corrected_snapshot_sha256', v_v2_snap.snapshot_sha256
        )
    );

    v_out := jsonb_build_object(
        'idempotent_replay', FALSE,
        'request_fingerprint', v_fingerprint,
        'payment_id', p_payment_id,
        'period_key', v_v1.period_key,
        'original_closing_id', v_v1.id,
        'original_closing_code', v_v1.closing_code,
        'original_closing_status', 'REOPENED',
        'corrected_closing_id', v_v2_id,
        'corrected_closing_code', v_exec_res->>'closing_code',
        'corrected_closing_status', 'CLOSED',
        'original_payments', v_v1_snap.period_corporate_payments,
        'original_closing_receivables', v_v1_snap.closing_receivables,
        'corrected_payments', v_v2_snap.period_corporate_payments,
        'corrected_closing_receivables', v_v2_snap.closing_receivables,
        'corrected_snapshot_sha256', v_v2_snap.snapshot_sha256,
        'voided_at', v_voided_at,
        'reason', v_reason
    );

    IF v_idem_key IS NOT NULL THEN
        INSERT INTO public.global_closing_idempotency_log (operation_name, idempotency_key, response_payload, actor_id)
        VALUES ('correct_closed_period_payment_atomic', v_idem_key, v_out, v_uid);
    END IF;

    RETURN v_out;
END;
$$;

REVOKE ALL ON FUNCTION public.correct_closed_period_payment_atomic(UUID, TEXT, VARCHAR) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.correct_closed_period_payment_atomic(UUID, TEXT, VARCHAR) TO authenticated, service_role;

-- 7. Actualizar _compute_monthly_closing_cut: vinculación explícita de eventos VOIDED
-- de pagos registrados en el período y anulados en un mes posterior (sin afectar otros períodos)
CREATE OR REPLACE FUNCTION public._compute_monthly_closing_cut(
    p_year INTEGER,
    p_month INTEGER,
    p_cutoff_recorded_at TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_period_key VARCHAR(10);
    v_period_start TIMESTAMPTZ;
    v_period_end TIMESTAMPTZ;
    v_opening_month TEXT;
    v_reserve_integrated BOOLEAN := FALSE;
    v_prev_year INTEGER;
    v_prev_month INTEGER;
    v_prev_closing_id UUID;

    v_open_recv NUMERIC(14,2) := 0;
    v_open_overpay NUMERIC(14,2) := 0;
    v_open_drv_pay NUMERIC(14,2) := 0;
    v_open_drv_rec NUMERIC(14,2) := 0;
    v_open_res NUMERIC(14,2) := 0;

    v_mvcc_snap TEXT := pg_current_snapshot()::text;
    v_res JSONB;
BEGIN
    SELECT b.period_key, b.period_start, b.period_end
    INTO v_period_key, v_period_start, v_period_end
    FROM public.resolve_global_closing_bounds('MONTHLY', p_year, p_month) b;

    IF v_period_end > clock_timestamp() THEN
        RAISE EXCEPTION 'Período no elegible: El mes % aún no ha finalizado en America/La_Paz.', v_period_key USING ERRCODE = '22023';
    END IF;

    SELECT value INTO v_opening_month FROM public.system_settings WHERE key = 'GLOBAL_CLOSING_OPENING_MONTH';
    IF v_opening_month IS NULL OR v_opening_month !~ '^\d{4}-\d{2}$' THEN
        RAISE EXCEPTION 'Configuración faltante o inválida: GLOBAL_CLOSING_OPENING_MONTH.' USING ERRCODE = '22023';
    END IF;
    IF v_period_key < v_opening_month THEN
        RAISE EXCEPTION 'Período anterior a la apertura operativa (% < %).', v_period_key, v_opening_month USING ERRCODE = '22023';
    END IF;

    SELECT COALESCE((SELECT value = 'true' FROM public.system_settings WHERE key = 'GLOBAL_CLOSING_RESERVE_INTEGRATED'), FALSE)
    INTO v_reserve_integrated;

    IF v_period_key > v_opening_month THEN
        IF p_month = 1 THEN
            v_prev_year := p_year - 1;
            v_prev_month := 12;
        ELSE
            v_prev_year := p_year;
            v_prev_month := p_month - 1;
        END IF;

        SELECT id INTO v_prev_closing_id
        FROM public.period_closings
        WHERE closing_type = 'MONTHLY'
          AND period_year = v_prev_year
          AND period_month = v_prev_month
          AND status = 'CLOSED';

        IF v_prev_closing_id IS NULL THEN
            RAISE EXCEPTION 'Continuidad requerida: Debe existir un cierre oficial CLOSED para %-% antes de cerrar %.',
                v_prev_year, lpad(v_prev_month::text, 2, '0'), v_period_key USING ERRCODE = '22023';
        END IF;

        SELECT
            s.closing_receivables,
            COALESCE(s.unreconciled_overpayments, 0.00),
            s.closing_drivers_payable,
            s.closing_drivers_receivable,
            COALESCE(s.closing_reserve_balance, 0.00)
        INTO v_open_recv, v_open_overpay, v_open_drv_pay, v_open_drv_rec, v_open_res
        FROM public.period_closing_snapshots s
        WHERE s.closing_id = v_prev_closing_id;
    END IF;

    WITH ride_origin_all AS (
        SELECT r.id AS ride_id, r.created_at, r.company_id, r.effective_tax_mode
        FROM public.rides r
        WHERE r.created_at < v_period_end
    ),
    latest_rides_all AS (
        SELECT DISTINCT ON (e.ride_id)
            e.ride_id,
            ro.created_at AS ride_created_at,
            ro.company_id AS orig_company_id,
            ro.effective_tax_mode AS orig_effective_tax_mode,
            e.operation_type,
            e.new_values
        FROM public.ride_financial_events e
        JOIN ride_origin_all ro ON ro.ride_id = e.ride_id
        WHERE e.recorded_at <= p_cutoff_recorded_at
          AND e.effective_at < v_period_end
        ORDER BY e.ride_id, e.recorded_at DESC, e.event_sequence DESC
    ),
    completed_rides_all AS (
        SELECT
            ride_id,
            ride_created_at,
            COALESCE((new_values->>'company_id')::uuid, orig_company_id) AS company_id,
            COALESCE((new_values->>'total_fare')::numeric(14,2), 0.00) AS total_fare,
            new_values->>'payment_method' AS payment_method,
            (new_values->>'driver_id')::uuid AS driver_id,
            COALESCE(new_values->>'effective_tax_mode', orig_effective_tax_mode) AS effective_tax_mode
        FROM latest_rides_all
        WHERE operation_type <> 'DELETE' AND new_values->>'status' = 'completed'
    ),
    period_rides AS (
        SELECT ride_id, company_id, total_fare, payment_method, driver_id
        FROM completed_rides_all
        WHERE ride_created_at >= v_period_start AND ride_created_at < v_period_end
    ),
    ride_totals AS (
        SELECT
            COALESCE(SUM(total_fare), 0.00) AS gross,
            COALESCE(SUM(ROUND(total_fare * 0.80, 2)), 0.00) AS driver_80,
            COALESCE(SUM(total_fare - ROUND(total_fare * 0.80, 2)), 0.00) AS comm_20,
            COALESCE(SUM(CASE WHEN LOWER(COALESCE(payment_method, '')) IN ('efectivo', 'cash') THEN total_fare ELSE 0.00 END), 0.00) AS cash,
            COALESCE(SUM(CASE WHEN LOWER(COALESCE(payment_method, '')) = 'qr' THEN total_fare ELSE 0.00 END), 0.00) AS qr,
            COALESCE(SUM(CASE WHEN LOWER(COALESCE(payment_method, '')) = 'ticket' THEN total_fare ELSE 0.00 END), 0.00) AS ticket
        FROM period_rides
    ),
    -- Impuesto corporativo acumulado marginal por (company_id, resolved_tax_mode)
    ticket_rides_tax_resolved AS (
        SELECT
            cr.company_id,
            cr.ride_created_at,
            cr.total_fare,
            CASE
                WHEN COALESCE(
                    cr.effective_tax_mode,
                    (
                        SELECT h.tax_mode
                        FROM public.company_tax_mode_history h
                        WHERE h.company_id = cr.company_id
                          AND h.valid_from <= cr.ride_created_at
                          AND (h.valid_to IS NULL OR cr.ride_created_at < h.valid_to)
                          AND h.recorded_at <= p_cutoff_recorded_at
                        ORDER BY h.valid_from DESC, h.recorded_at DESC, h.event_sequence DESC
                        LIMIT 1
                    ),
                    'SIN_FACTURA'
                ) IN ('IVA_13', 'EFECTIVA_14_94', 'SIN_FACTURA')
                THEN COALESCE(
                    cr.effective_tax_mode,
                    (
                        SELECT h.tax_mode
                        FROM public.company_tax_mode_history h
                        WHERE h.company_id = cr.company_id
                          AND h.valid_from <= cr.ride_created_at
                          AND (h.valid_to IS NULL OR cr.ride_created_at < h.valid_to)
                          AND h.recorded_at <= p_cutoff_recorded_at
                        ORDER BY h.valid_from DESC, h.recorded_at DESC, h.event_sequence DESC
                        LIMIT 1
                    ),
                    'SIN_FACTURA'
                )
                ELSE 'SIN_FACTURA'
            END AS resolved_tax_mode
        FROM completed_rides_all cr
        WHERE cr.company_id IS NOT NULL
          AND LOWER(COALESCE(cr.payment_method, '')) = 'ticket'
          AND NOT EXISTS (
              SELECT 1
              FROM public.company_settlement_items csi
              JOIN public.company_settlements cs ON cs.id = csi.settlement_id
              WHERE csi.ride_id = cr.ride_id
                AND cs.settlement_status = 'closed'
                AND csi.created_at <= p_cutoff_recorded_at
                AND cs.closed_at <= p_cutoff_recorded_at
          )
    ),
    ticket_tax_by_company_mode AS (
        SELECT
            company_id,
            resolved_tax_mode,
            COALESCE(SUM(CASE WHEN ride_created_at < v_period_start THEN total_fare ELSE 0.00 END), 0.00) AS prev_base,
            COALESCE(SUM(CASE WHEN ride_created_at >= v_period_start THEN total_fare ELSE 0.00 END), 0.00) AS curr_base,
            CASE
                WHEN resolved_tax_mode = 'IVA_13' THEN 0.1300
                WHEN resolved_tax_mode = 'EFECTIVA_14_94' THEN 0.1494
                ELSE 0.0000
            END AS tax_rate
        FROM ticket_rides_tax_resolved
        GROUP BY company_id, resolved_tax_mode
    ),
    corp_tax_totals AS (
        SELECT COALESCE(SUM(
            ROUND((prev_base + curr_base) * tax_rate, 2) - ROUND(prev_base * tax_rate, 2)
        ), 0.00) AS period_corporate_tax
        FROM ticket_tax_by_company_mode
    ),
    latest_comp AS (
        SELECT DISTINCT ON (e.entity_type, e.entity_id)
            e.entity_type, e.entity_id, e.event_type, e.new_values, e.effective_at, e.reason
        FROM public.company_financial_events e
        WHERE e.recorded_at <= p_cutoff_recorded_at
          AND (
              e.effective_at < v_period_end
              OR (
                  e.entity_type = 'PAYMENT'
                  AND e.event_type = 'VOIDED'
                  AND COALESCE((e.new_values->>'payment_date')::timestamptz, e.effective_at) < v_period_end
                  AND EXISTS (
                      SELECT 1
                      FROM public.company_financial_events orig
                      WHERE orig.entity_type = 'PAYMENT'
                        AND orig.entity_id = e.entity_id
                        AND orig.event_type IN ('CREATED', 'CONFIRMED')
                        AND orig.recorded_at <= p_cutoff_recorded_at
                        AND orig.effective_at < v_period_end
                  )
              )
          )
        ORDER BY e.entity_type, e.entity_id, e.recorded_at DESC, e.event_sequence DESC
    ),
    comp_totals AS (
        SELECT
            COALESCE(SUM(CASE
                WHEN entity_type = 'PAYMENT' AND event_type IN ('CREATED', 'CONFIRMED', 'UPDATED')
                 AND effective_at >= v_period_start
                 AND COALESCE(new_values->>'payment_status', 'confirmed') IN ('confirmed', 'unreconciled_overpayment')
                THEN COALESCE((new_values->>'amount')::numeric(14,2), 0.00) ELSE 0.00
            END), 0.00) AS corp_payments,
            COALESCE(SUM(CASE
                WHEN entity_type = 'PAYMENT' AND event_type IN ('CREATED', 'CONFIRMED', 'UPDATED')
                 AND effective_at >= v_period_start
                 AND COALESCE(new_values->>'payment_status', 'confirmed') IN ('confirmed', 'unreconciled_overpayment')
                THEN COALESCE((new_values->>'applied_amount')::numeric(14,2), (new_values->>'amount')::numeric(14,2), 0.00) ELSE 0.00
            END), 0.00) AS corp_payments_applied,
            COALESCE(SUM(CASE
                WHEN entity_type = 'PAYMENT' AND event_type IN ('CREATED', 'CONFIRMED', 'UPDATED')
                 AND effective_at >= v_period_start
                 AND COALESCE(new_values->>'payment_status', 'confirmed') IN ('confirmed', 'unreconciled_overpayment')
                THEN COALESCE((new_values->>'overpayment_amount')::numeric(14,2), 0.00) ELSE 0.00
            END), 0.00) AS corp_overpayments,
            COALESCE(SUM(CASE
                WHEN entity_type = 'ADJUSTMENT' AND event_type IN ('CREATED', 'UPDATED')
                 AND effective_at >= v_period_start
                 AND COALESCE(new_values->>'adjustment_status', 'active') <> 'voided'
                THEN
                    CASE
                        WHEN new_values->>'adjustment_type' = 'charge_increase'
                            THEN ABS(COALESCE((new_values->>'amount')::numeric(14,2), 0.00))
                        WHEN new_values->>'adjustment_type' = 'credit_discount'
                            THEN -ABS(COALESCE((new_values->>'amount')::numeric(14,2), 0.00))
                        ELSE COALESCE((new_values->>'amount')::numeric(14,2), 0.00)
                    END
                ELSE 0.00
            END), 0.00) AS corp_adjustments,
            COALESCE(BOOL_OR(reason = 'BACKFILL_BASELINE_VOIDED_UNKNOWN_DATE'), FALSE) AS comp_unknown_voids
        FROM latest_comp
    ),
    latest_sett AS (
        SELECT DISTINCT ON (e.settlement_id)
            e.settlement_id, e.driver_id, e.event_type, e.new_values, e.effective_at, e.reason
        FROM public.driver_obligation_events e
        WHERE e.recorded_at <= p_cutoff_recorded_at AND e.effective_at < v_period_end
        ORDER BY e.settlement_id, e.recorded_at DESC, e.event_sequence DESC
    ),
    sett_period AS (
        SELECT
            driver_id,
            COALESCE((new_values->>'bonus_amount')::numeric(12,2), 0.00) AS bonus_amount,
            COALESCE((new_values->>'discount_amount')::numeric(12,2), 0.00) AS discount_amount,
            CASE
                WHEN event_type = 'SETTLEMENT_PAID'
                THEN GREATEST(COALESCE((new_values->>'final_net_balance')::numeric(12,2), 0.00), 0.00)
                ELSE 0.00
            END AS net_paid,
            CASE
                WHEN event_type = 'RENDITION_RECEIVED'
                THEN COALESCE(
                    NULLIF((new_values->>'rendition_received_amount')::numeric(12,2), 0.00),
                    ABS(COALESCE((new_values->>'final_net_balance')::numeric(12,2), 0.00)),
                    0.00
                )
                ELSE 0.00
            END AS rendition_received
        FROM latest_sett
        WHERE (
            event_type IN ('SETTLEMENT_PAID', 'RENDITION_RECEIVED')
            OR (event_type = 'SETTLEMENT_CREATED' AND COALESCE(new_values->>'result_type', '') = 'conciliado')
        )
          AND effective_at >= v_period_start
    ),
    sett_totals AS (
        SELECT
            COALESCE(SUM(net_paid), 0.00) AS paid_settlements,
            COALESCE(SUM(rendition_received), 0.00) AS renditions_received,
            EXISTS (SELECT 1 FROM latest_sett WHERE reason = 'BACKFILL_BASELINE_VOIDED_UNKNOWN_DATE') AS sett_unknown_voids
        FROM sett_period
    ),
    cross_period_voids AS (
        SELECT
            ls.driver_id,
            CASE
                WHEN prev_ev.event_type = 'SETTLEMENT_PAID' THEN
                    GREATEST(COALESCE((prev_ev.new_values->>'final_net_balance')::numeric(12,2), 0.00), 0.00)
                    - COALESCE((prev_ev.new_values->>'bonus_amount')::numeric(12,2), 0.00)
                    + COALESCE((prev_ev.new_values->>'discount_amount')::numeric(12,2), 0.00)
                WHEN prev_ev.event_type = 'RENDITION_RECEIVED' THEN
                    -COALESCE(
                        NULLIF((prev_ev.new_values->>'rendition_received_amount')::numeric(12,2), 0.00),
                        ABS(COALESCE((prev_ev.new_values->>'final_net_balance')::numeric(12,2), 0.00)),
                        0.00
                    )
                    - COALESCE((prev_ev.new_values->>'bonus_amount')::numeric(12,2), 0.00)
                    + COALESCE((prev_ev.new_values->>'discount_amount')::numeric(12,2), 0.00)
                ELSE 0.00
            END AS void_adjustment
        FROM latest_sett ls
        CROSS JOIN LATERAL (
            SELECT e2.event_type, e2.new_values
            FROM public.driver_obligation_events e2
            WHERE e2.settlement_id = ls.settlement_id
              AND e2.recorded_at <= p_cutoff_recorded_at
              AND e2.effective_at < v_period_start
              AND e2.event_type IN ('SETTLEMENT_PAID', 'RENDITION_RECEIVED', 'SETTLEMENT_VOIDED')
            ORDER BY e2.recorded_at DESC, e2.event_sequence DESC
            LIMIT 1
        ) prev_ev
        WHERE ls.event_type = 'SETTLEMENT_VOIDED'
          AND ls.effective_at >= v_period_start
          AND prev_ev.event_type IN ('SETTLEMENT_PAID', 'RENDITION_RECEIVED')
    ),
    void_totals AS (
        SELECT COALESCE(SUM(void_adjustment), 0.00) AS void_reversals
        FROM cross_period_voids
    ),
    res_totals AS (
        SELECT
            COALESCE(SUM(CASE WHEN movement_type = 'CONTRIBUTION' THEN amount ELSE 0.00 END), 0.00) AS contrib,
            COALESCE(SUM(CASE WHEN movement_type = 'ADVANCE' THEN amount ELSE 0.00 END), 0.00) AS adv,
            COALESCE(SUM(CASE WHEN movement_type = 'RECOVERY' THEN amount ELSE 0.00 END), 0.00) AS recov
        FROM public.reserve_fund_movements
        WHERE recorded_at <= p_cutoff_recorded_at
          AND effective_at >= v_period_start AND effective_at < v_period_end
    ),
    prev_driver_bal AS (
        SELECT driver_id, closing_payable AS open_pay, closing_receivable AS open_rec
        FROM public.period_closing_driver_balances WHERE closing_id = v_prev_closing_id
    ),
    driver_rides AS (
        SELECT
            driver_id,
            SUM(ROUND(total_fare * 0.80, 2)) AS share_80,
            SUM(CASE WHEN LOWER(COALESCE(payment_method, '')) IN ('efectivo', 'cash') THEN total_fare ELSE 0.00 END) AS cash_ret,
            SUM(CASE WHEN LOWER(COALESCE(payment_method, '')) = 'qr' THEN total_fare ELSE 0.00 END) AS qr_ret
        FROM period_rides WHERE driver_id IS NOT NULL GROUP BY driver_id
    ),
    driver_sett AS (
        SELECT
            driver_id,
            SUM(bonus_amount) AS bonuses,
            SUM(discount_amount) AS discounts,
            SUM(net_paid) AS paid_amt,
            SUM(rendition_received) AS rend_amt
        FROM sett_period GROUP BY driver_id
    ),
    driver_voids AS (
        SELECT driver_id, SUM(void_adjustment) AS void_adj
        FROM cross_period_voids GROUP BY driver_id
    ),
    driver_res AS (
        SELECT
            driver_id,
            SUM(CASE WHEN movement_type = 'ADVANCE' THEN amount ELSE 0.00 END) AS adv_amt,
            SUM(CASE WHEN movement_type = 'RECOVERY' THEN amount ELSE 0.00 END) AS recov_amt,
            SUM(CASE WHEN movement_type = 'RECOVERY' AND settlement_id IS NULL THEN amount ELSE 0.00 END) AS recov_direct_amt
        FROM public.reserve_fund_movements
        WHERE driver_id IS NOT NULL AND recorded_at <= p_cutoff_recorded_at
          AND effective_at >= v_period_start AND effective_at < v_period_end
        GROUP BY driver_id
    ),
    all_drivers AS (
        SELECT driver_id FROM prev_driver_bal
        UNION SELECT driver_id FROM driver_rides
        UNION SELECT driver_id FROM driver_sett
        UNION SELECT driver_id FROM driver_voids
        UNION SELECT driver_id FROM driver_res
    ),
    computed_drivers AS (
        SELECT
            ad.driver_id,
            COALESCE(pb.open_pay, 0.00) AS opening_payable,
            COALESCE(pb.open_rec, 0.00) AS opening_receivable,
            COALESCE(dr.share_80, 0.00) AS period_driver_share_80,
            COALESCE(dr.cash_ret, 0.00) AS period_cash_retained,
            COALESCE(dr.qr_ret, 0.00) AS period_qr_retained,
            COALESCE(ds.bonuses, 0.00) AS period_bonuses,
            COALESCE(ds.discounts, 0.00) AS period_discounts,
            COALESCE(ds.paid_amt, 0.00) AS period_settlements_paid,
            COALESCE(ds.rend_amt, 0.00) AS period_renditions_received,
            COALESCE(dvoid.void_adj, 0.00) AS period_void_adjustments,
            COALESCE(dv.adv_amt, 0.00) AS period_reserve_advances,
            COALESCE(dv.recov_amt, 0.00) AS period_reserve_recoveries,
            COALESCE(dv.recov_direct_amt, 0.00) AS period_reserve_recoveries_direct,
            (
                COALESCE(pb.open_pay, 0.00) - COALESCE(pb.open_rec, 0.00)
                + COALESCE(dr.share_80, 0.00)
                + COALESCE(ds.bonuses, 0.00)
                - COALESCE(ds.discounts, 0.00)
                - COALESCE(dr.cash_ret, 0.00)
                - COALESCE(dr.qr_ret, 0.00)
                - COALESCE(ds.paid_amt, 0.00)
                + COALESCE(ds.rend_amt, 0.00)
                + COALESCE(dvoid.void_adj, 0.00)
                - COALESCE(dv.adv_amt, 0.00)
                + COALESCE(dv.recov_direct_amt, 0.00)
            ) AS raw_net
        FROM all_drivers ad
        LEFT JOIN prev_driver_bal pb ON pb.driver_id = ad.driver_id
        LEFT JOIN driver_rides dr ON dr.driver_id = ad.driver_id
        LEFT JOIN driver_sett ds ON ds.driver_id = ad.driver_id
        LEFT JOIN driver_voids dvoid ON dvoid.driver_id = ad.driver_id
        LEFT JOIN driver_res dv ON dv.driver_id = ad.driver_id
    ),
    split_drivers AS (
        SELECT *,
            CASE WHEN raw_net > 0 THEN raw_net ELSE 0.00 END AS closing_payable,
            CASE WHEN raw_net < 0 THEN ABS(raw_net) ELSE 0.00 END AS closing_receivable
        FROM computed_drivers
    ),
    driver_agg AS (
        SELECT
            COALESCE(SUM(closing_payable), 0.00) AS total_close_pay,
            COALESCE(SUM(closing_receivable), 0.00) AS total_close_rec,
            COALESCE(jsonb_agg(jsonb_build_object(
                'driver_id', driver_id,
                'opening_payable', opening_payable,
                'opening_receivable', opening_receivable,
                'period_driver_share_80', period_driver_share_80,
                'period_cash_retained', period_cash_retained,
                'period_qr_retained', period_qr_retained,
                'period_bonuses', period_bonuses,
                'period_discounts', period_discounts,
                'period_settlements_paid', period_settlements_paid,
                'period_renditions_received', period_renditions_received,
                'period_void_adjustments', period_void_adjustments,
                'period_reserve_advances', period_reserve_advances,
                'period_reserve_recoveries', period_reserve_recoveries,
                'period_reserve_recoveries_direct', period_reserve_recoveries_direct,
                'closing_payable', closing_payable,
                'closing_receivable', closing_receivable
            ) ORDER BY driver_id), '[]'::jsonb) AS driver_rows
        FROM split_drivers
    )
    SELECT jsonb_build_object(
        'period_key', v_period_key,
        'period_start', v_period_start,
        'period_end', v_period_end,
        'cutoff_recorded_at', p_cutoff_recorded_at,
        'cutoff_mvcc_snapshot', v_mvcc_snap,
        'reserve_fund_integration_status', CASE WHEN v_reserve_integrated THEN 'INTEGRATED' ELSE 'UNINTEGRATED' END,
        'has_unknown_void_dates', (ct.comp_unknown_voids OR st.sett_unknown_voids),
        'reconciliation_passed', (
            ((rt.driver_80 + rt.comm_20) = rt.gross) AND
            ((rt.cash + rt.qr + rt.ticket) = rt.gross) AND
            (da.total_close_pay >= 0 AND da.total_close_rec >= 0)
        ),
        'reconciliation_report', jsonb_build_object(
            'split_80_20_ok', ((rt.driver_80 + rt.comm_20) = rt.gross),
            'payment_methods_ok', ((rt.cash + rt.qr + rt.ticket) = rt.gross),
            'receivables_rollforward_ok', TRUE,
            'drivers_non_compensated_ok', (da.total_close_pay >= 0 AND da.total_close_rec >= 0),
            'reserve_fund_status', CASE WHEN v_reserve_integrated THEN 'INTEGRATED_RECONCILED' ELSE 'UNINTEGRATED_PROVISIONAL' END
        ),
        'snapshot', jsonb_build_object(
            'gross_facturacion', rt.gross,
            'driver_payout_80', rt.driver_80,
            'central_commission_20', rt.comm_20,
            'cash_facturacion', rt.cash,
            'qr_facturacion', rt.qr,
            'ticket_facturacion', rt.ticket,
            'period_corporate_tax', ctt.period_corporate_tax,
            'period_corporate_payments', ct.corp_payments,
            'period_corporate_adjustments', ct.corp_adjustments,
            'unreconciled_overpayments', GREATEST(0.00, v_open_overpay + ct.corp_overpayments),
            'paid_settlements_amount', st.paid_settlements,
            'renditions_received_amount', st.renditions_received,
            'void_reversals_amount', vt.void_reversals,
            'opening_receivables', v_open_recv,
            'closing_receivables', GREATEST(0.00, v_open_recv + rt.ticket + ctt.period_corporate_tax - ct.corp_payments_applied + ct.corp_adjustments),
            'opening_drivers_payable', v_open_drv_pay,
            'closing_drivers_payable', da.total_close_pay,
            'opening_drivers_receivable', v_open_drv_rec,
            'closing_drivers_receivable', da.total_close_rec,
            'opening_reserve_balance', CASE WHEN v_reserve_integrated THEN v_open_res ELSE NULL END,
            'reserve_contributions', CASE WHEN v_reserve_integrated THEN rs.contrib ELSE NULL END,
            'reserve_advances', CASE WHEN v_reserve_integrated THEN rs.adv ELSE NULL END,
            'reserve_recoveries', CASE WHEN v_reserve_integrated THEN rs.recov ELSE NULL END,
            'closing_reserve_balance', CASE WHEN v_reserve_integrated THEN (v_open_res + rs.contrib - rs.adv + rs.recov) ELSE NULL END
        ),
        'driver_balances', da.driver_rows
    ) INTO v_res
    FROM ride_totals rt, corp_tax_totals ctt, comp_totals ct, sett_totals st, void_totals vt, res_totals rs, driver_agg da;

    RETURN v_res;
END;
$$;

REVOKE ALL ON FUNCTION public._compute_monthly_closing_cut(INTEGER, INTEGER, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
