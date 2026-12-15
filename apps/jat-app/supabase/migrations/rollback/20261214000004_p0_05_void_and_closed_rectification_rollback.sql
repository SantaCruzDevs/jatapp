-- ==============================================================================
-- ROLLBACK P0-05: Revierte exclusivamente los cambios introducidos por P0-05,
-- restaurando las definiciones exactas previas de:
--   - public.has_global_closing_capability (20261122000001)
--   - public.reopen_global_closing_atomic (20261122000001)
--   - public.register_company_payment_atomic (20261214000001 / P0-01.1)
--   - public._compute_monthly_closing_cut (20261214000002 / P0-04)
-- Preserva íntegramente P0-01, P0-01.1, P0-03 y P0-04.
-- ==============================================================================

BEGIN;

-- 1. Restaurar funciones originales reemplazadas por P0-05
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

    SELECT role INTO v_role FROM public.profiles WHERE id = v_uid;
    IF v_role IS NULL THEN
        RETURN FALSE;
    END IF;

    IF v_cap = 'REOPEN' THEN
        RETURN (v_role = 'SUPERADMIN');
    END IF;

    IF v_role = 'SUPERADMIN' THEN
        RETURN v_cap IN ('VIEW', 'PREPARE', 'VALIDATE', 'INVALIDATE', 'EXECUTE', 'DOWNLOAD', 'REOPEN');
    END IF;

    IF v_role = 'ADMIN' THEN
        RETURN v_cap IN ('VIEW', 'PREPARE', 'VALIDATE', 'INVALIDATE', 'EXECUTE', 'DOWNLOAD');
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
            WHERE up.profile_id = v_uid AND up.permission_key = 'global_closing.edit'
        ) AND EXISTS (
            SELECT 1 FROM public.user_permissions up
            WHERE up.profile_id = v_uid AND up.permission_key = ('global_closing.' || LOWER(v_cap))
        );
    END IF;

    RETURN FALSE;
END;
$$;

CREATE OR REPLACE FUNCTION public.has_reserve_fund_permission(p_permission_key TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_role TEXT;
BEGIN
    IF v_uid IS NULL OR p_permission_key NOT IN (
        'reserve_fund.view',
        'reserve_fund.contribution.create',
        'reserve_fund.advance.create',
        'reserve_fund.recovery.create'
    ) THEN
        RETURN FALSE;
    END IF;

    SELECT role INTO v_role FROM public.profiles WHERE id = v_uid;
    IF v_role IS NULL THEN
        RETURN FALSE;
    END IF;

    IF v_role IN ('SUPERADMIN', 'ADMIN') THEN
        RETURN TRUE;
    END IF;

    IF v_role = 'SUPERVISOR' THEN
        RETURN EXISTS (
            SELECT 1 FROM public.user_permissions up
            WHERE up.profile_id = v_uid
              AND up.permission_key = p_permission_key
        );
    END IF;

    RETURN FALSE;
END;
$$;

REVOKE ALL ON FUNCTION public.has_global_closing_capability(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.has_global_closing_capability(TEXT) TO authenticated;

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
    v_annual_active RECORD;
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

    IF p_reason IS NULL OR length(trim(p_reason)) < 10 THEN
        RAISE EXCEPTION 'Motivo obligatorio insuficiente (mínimo 10 caracteres).' USING ERRCODE = '22023';
    END IF;

    SELECT id, closing_type, period_year, period_key, closing_code, status
    INTO v_target FROM public.period_closings WHERE id = p_closing_id;

    IF v_target.id IS NULL THEN
        RAISE EXCEPTION 'Cierre no encontrado: %', p_closing_id USING ERRCODE = 'P0002';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('global_closing_annual:' || v_target.period_year::text));
    IF v_target.closing_type = 'MONTHLY' THEN
        PERFORM pg_advisory_xact_lock(hashtext('global_closing_monthly:' || v_target.period_key));
    END IF;

    SELECT id, closing_type, period_year, period_key, status, closing_code INTO v_target FROM public.period_closings WHERE id = p_closing_id FOR UPDATE;
    IF v_target.status <> 'CLOSED' THEN
        RAISE EXCEPTION 'Solo se puede reabrir un cierre CLOSED (estado actual: %).', v_target.status USING ERRCODE = '22023';
    END IF;

    UPDATE public.period_closings
    SET status = 'REOPENED', reopened_at = clock_timestamp(), reopened_by = v_uid, reopen_reason = trim(p_reason)
    WHERE id = p_closing_id;

    INSERT INTO public.period_closing_audit_log (closing_id, action, actor_id, reason)
    VALUES (p_closing_id, 'REOPENED', v_uid, trim(p_reason));

    IF v_target.closing_type = 'MONTHLY' THEN
        SELECT id, closing_code INTO v_annual_active
        FROM public.period_closings
        WHERE closing_type = 'ANNUAL' AND period_year = v_target.period_year AND status = 'CLOSED';

        IF v_annual_active.id IS NOT NULL THEN
            INSERT INTO public.period_closing_audit_log (closing_id, action, actor_id, reason, metadata)
            VALUES (
                v_annual_active.id, 'ANNUAL_REVIEW_FLAGGED', v_uid,
                'Reapertura del cierre mensual ' || v_target.closing_code,
                jsonb_build_object('reopened_monthly_id', p_closing_id, 'reopened_monthly_code', v_target.closing_code)
            );
        END IF;
    END IF;

    v_out := jsonb_build_object('idempotent_replay', FALSE, 'closing_id', p_closing_id, 'closing_code', v_target.closing_code, 'status', 'REOPENED');
    IF p_idempotency_key IS NOT NULL THEN
        INSERT INTO public.global_closing_idempotency_log (operation_name, idempotency_key, response_payload, actor_id)
        VALUES ('reopen_global_closing_atomic', p_idempotency_key, v_out, v_uid);
    END IF;
    RETURN v_out;
END;
$$;

REVOKE ALL ON FUNCTION public.reopen_global_closing_atomic(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reopen_global_closing_atomic(UUID, TEXT, TEXT) TO authenticated;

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
    v_user_id UUID;
    v_user_role VARCHAR(50);
    v_op_ts TIMESTAMPTZ := clock_timestamp();
    v_payment_id UUID;
    v_existing_payment RECORD;
    v_credit_enabled BOOLEAN := FALSE;
    v_credit_setting VARCHAR(50);
    v_company_tax_mode VARCHAR(20) := 'SIN_FACTURA';
    v_total_closed_debt NUMERIC(10,2) := 0.00;
    v_unsettled_charges_base NUMERIC(10,2) := 0.00;
    v_unsettled_charges NUMERIC(10,2) := 0.00;
    v_unsettled_adjustments NUMERIC(10,2) := 0.00;
    v_total_confirmed_payments NUMERIC(10,2) := 0.00;
    v_total_accumulated_debt NUMERIC(10,2) := 0.00;
    v_current_pending_debt NUMERIC(10,2) := 0.00;
    v_applied_amount NUMERIC(10,2) := 0.00;
    v_overpayment_amount NUMERIC(10,2) := 0.00;
    v_payment_status VARCHAR(50) := 'confirmed';
    v_current_credit_balance NUMERIC(10,2) := 0.00;
    v_new_credit_balance NUMERIC(10,2) := 0.00;

    -- FIFO Allocation variables (independent cumulative accumulators per tax_mode)
    v_remaining_to_allocate NUMERIC(10,2) := 0.00;
    v_ride_rec RECORD;
    v_unsettled_count INTEGER := 0;
    v_ride_mode VARCHAR(20);
    v_ride_rate NUMERIC(6,4);
    v_run_base_sin NUMERIC(10,2) := 0.00;
    v_run_tot_sin NUMERIC(10,2) := 0.00;
    v_run_base_iva13 NUMERIC(10,2) := 0.00;
    v_run_tot_iva13 NUMERIC(10,2) := 0.00;
    v_run_base_eff1494 NUMERIC(10,2) := 0.00;
    v_run_tot_eff1494 NUMERIC(10,2) := 0.00;
    v_cur_base NUMERIC(10,2) := 0.00;
    v_cur_tot NUMERIC(10,2) := 0.00;
    v_target_cum_with_tax NUMERIC(10,2) := 0.00;
    v_ride_with_tax NUMERIC(10,2) := 0.00;
    v_ride_already_allocated NUMERIC(10,2) := 0.00;
    v_ride_outstanding NUMERIC(10,2) := 0.00;
    v_alloc_amount NUMERIC(10,2) := 0.00;
BEGIN
    -- 1. Security & RBAC Verification
    v_user_id := auth.uid();
    v_user_role := public.get_user_role();

    IF v_user_role IS NULL OR v_user_role NOT IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR') THEN
        RAISE EXCEPTION 'Acceso denegado: permiso insuficiente para registrar un pago de empresa.'
            USING ERRCODE = '42501';
    END IF;

    -- 2. Amount Validation
    IF p_amount IS NULL OR p_amount <= 0.00 THEN
        RAISE EXCEPTION 'El monto del pago debe ser strictly mayor a 0.00.'
            USING ERRCODE = '22023';
    END IF;

    -- 3. Lock Target Company & Resolve Fallback tax_mode (Primary Serializer)
    SELECT COALESCE(tax_mode, 'SIN_FACTURA')
    INTO v_company_tax_mode
    FROM public.companies
    WHERE id = p_company_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'La empresa especificada no existe.'
            USING ERRCODE = '22023';
    END IF;

    IF v_company_tax_mode NOT IN ('SIN_FACTURA', 'IVA_13', 'EFECTIVA_14_94') THEN
        v_company_tax_mode := 'SIN_FACTURA';
    END IF;

    -- 3b. Idempotency Check (after company lock, before debt recalculation)
    IF p_idempotency_key IS NOT NULL THEN
        SELECT id, company_id, amount, payment_method
        INTO v_existing_payment
        FROM public.company_payments
        WHERE idempotency_key = p_idempotency_key;

        IF FOUND THEN
            IF v_existing_payment.company_id = p_company_id
               AND v_existing_payment.amount = p_amount
               AND v_existing_payment.payment_method = p_payment_method THEN
                RETURN v_existing_payment.id;
            ELSE
                RAISE EXCEPTION 'Clave de idempotencia duplicada con datos de pago diferentes.'
                    USING ERRCODE = '23505';
            END IF;
        END IF;
    END IF;

    -- 4. Calculate Current Global Debt Position
    -- 4a. Last closed accumulated balance
    SELECT COALESCE(final_accumulated_balance, 0.00) INTO v_total_closed_debt
    FROM public.company_settlements
    WHERE company_id = p_company_id AND settlement_status = 'closed'
    ORDER BY period_end DESC, closed_at DESC LIMIT 1;

    IF v_total_closed_debt IS NULL THEN
        v_total_closed_debt := 0.00;
    END IF;

    -- 4b. Unsettled Ticket rides grouped by effective_tax_mode (with bitemporal history fallback)
    WITH resolved_rides AS (
        SELECT
            r.id,
            r.total_fare,
            CASE
                WHEN COALESCE(
                    r.effective_tax_mode,
                    (
                        SELECT h.tax_mode
                        FROM public.company_tax_mode_history h
                        WHERE h.company_id = r.company_id
                          AND h.valid_from <= r.created_at
                          AND (h.valid_to IS NULL OR r.created_at < h.valid_to)
                          AND h.recorded_at <= v_op_ts
                        ORDER BY h.valid_from DESC, h.recorded_at DESC, h.event_sequence DESC
                        LIMIT 1
                    ),
                    'SIN_FACTURA'
                ) IN ('IVA_13', 'EFECTIVA_14_94', 'SIN_FACTURA')
                THEN COALESCE(
                    r.effective_tax_mode,
                    (
                        SELECT h.tax_mode
                        FROM public.company_tax_mode_history h
                        WHERE h.company_id = r.company_id
                          AND h.valid_from <= r.created_at
                          AND (h.valid_to IS NULL OR r.created_at < h.valid_to)
                          AND h.recorded_at <= v_op_ts
                        ORDER BY h.valid_from DESC, h.recorded_at DESC, h.event_sequence DESC
                        LIMIT 1
                    ),
                    'SIN_FACTURA'
                )
                ELSE 'SIN_FACTURA'
            END AS resolved_tax_mode
        FROM public.rides r
        WHERE r.company_id = p_company_id
          AND r.status = 'completed'
          AND LOWER(COALESCE(r.payment_method, '')) = 'ticket'
          AND NOT EXISTS (
              SELECT 1 FROM public.company_settlement_items WHERE ride_id = r.id
          )
    ),
    by_regime AS (
        SELECT
            resolved_tax_mode,
            COALESCE(SUM(total_fare), 0.00) AS regime_base,
            COUNT(*) AS regime_count,
            CASE
                WHEN resolved_tax_mode = 'IVA_13' THEN 0.1300
                WHEN resolved_tax_mode = 'EFECTIVA_14_94' THEN 0.1494
                ELSE 0.0000
            END AS regime_rate
        FROM resolved_rides
        GROUP BY resolved_tax_mode
    )
    SELECT
        COALESCE(SUM(regime_base), 0.00),
        COALESCE(SUM(ROUND(regime_base + ROUND(regime_base * regime_rate, 2), 2)), 0.00),
        COALESCE(SUM(regime_count), 0)
    INTO v_unsettled_charges_base, v_unsettled_charges, v_unsettled_count
    FROM by_regime;

    -- 4c. Unsettled pending adjustments
    SELECT COALESCE(SUM(
        CASE
            WHEN adjustment_type = 'charge_increase' THEN ABS(amount)
            WHEN adjustment_type = 'credit_discount' THEN -ABS(amount)
            ELSE amount
        END
    ), 0.00) INTO v_unsettled_adjustments
    FROM public.company_adjustments
    WHERE company_id = p_company_id
      AND adjustment_status IN ('pending', 'applied_to_next_period');

    -- 4d. Total confirmed applied payments to date (SUM(applied_amount))
    SELECT COALESCE(SUM(applied_amount), 0.00) INTO v_total_confirmed_payments
    FROM public.company_payments
    WHERE company_id = p_company_id
      AND payment_status IN ('confirmed', 'unreconciled_overpayment');

    v_total_accumulated_debt := v_total_closed_debt + v_unsettled_charges + v_unsettled_adjustments;
    v_current_pending_debt := GREATEST(0.00, v_total_accumulated_debt - v_total_confirmed_payments);

    -- 5. Calculate Applied and Overpayment Amounts
    v_applied_amount := LEAST(p_amount, v_current_pending_debt);
    v_overpayment_amount := GREATEST(0.00, p_amount - v_current_pending_debt);

    -- 6. Check Feature Flag COMPANY_CREDIT_ENABLED
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'system_settings') THEN
        SELECT value INTO v_credit_setting
        FROM public.system_settings
        WHERE key = 'COMPANY_CREDIT_ENABLED';

        IF v_credit_setting IS NOT NULL AND v_credit_setting = 'true' THEN
            v_credit_enabled := TRUE;
        END IF;
    END IF;

    -- 7. Determine Payment Status
    IF v_overpayment_amount > 0 THEN
        IF NOT v_credit_enabled THEN
            v_payment_status := 'unreconciled_overpayment';
        ELSE
            v_payment_status := 'confirmed';
        END IF;
    ELSE
        v_payment_status := 'confirmed';
    END IF;

    -- 8. Insert Payment Record
    INSERT INTO public.company_payments (
        company_id,
        amount,
        applied_amount,
        overpayment_amount,
        payment_date,
        payment_method,
        reference_number,
        notes,
        registered_by,
        idempotency_key,
        payment_status,
        created_at
    ) VALUES (
        p_company_id,
        p_amount,
        v_applied_amount,
        v_overpayment_amount,
        now(),
        p_payment_method,
        p_reference_number,
        p_notes,
        v_user_id,
        p_idempotency_key,
        v_payment_status,
        now()
    ) RETURNING id INTO v_payment_id;

    -- 10. FIFO ALLOCATION LOOP (Global order created_at ASC, id ASC; cumulative rounding per regime)
    v_remaining_to_allocate := v_applied_amount;

    IF v_remaining_to_allocate > 0 AND v_unsettled_count > 0 THEN
        FOR v_ride_rec IN
            SELECT
                r.id,
                r.total_fare,
                r.created_at,
                COALESCE(
                    r.effective_tax_mode,
                    (
                        SELECT h.tax_mode
                        FROM public.company_tax_mode_history h
                        WHERE h.company_id = r.company_id
                          AND h.valid_from <= r.created_at
                          AND (h.valid_to IS NULL OR r.created_at < h.valid_to)
                          AND h.recorded_at <= v_op_ts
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
                  SELECT 1 FROM public.company_settlement_items WHERE ride_id = r.id
              )
            ORDER BY r.created_at ASC, r.id ASC
        LOOP
            v_ride_mode := v_ride_rec.resolved_tax_mode;
            IF v_ride_mode = 'IVA_13' THEN
                v_ride_rate := 0.1300;
                v_run_base_iva13 := ROUND(v_run_base_iva13 + v_ride_rec.total_fare, 2);
                v_cur_base := v_run_base_iva13;
                v_cur_tot := v_run_tot_iva13;
            ELSIF v_ride_mode = 'EFECTIVA_14_94' THEN
                v_ride_rate := 0.1494;
                v_run_base_eff1494 := ROUND(v_run_base_eff1494 + v_ride_rec.total_fare, 2);
                v_cur_base := v_run_base_eff1494;
                v_cur_tot := v_run_tot_eff1494;
            ELSE
                v_ride_mode := 'SIN_FACTURA';
                v_ride_rate := 0.0000;
                v_run_base_sin := ROUND(v_run_base_sin + v_ride_rec.total_fare, 2);
                v_cur_base := v_run_base_sin;
                v_cur_tot := v_run_tot_sin;
            END IF;

            v_target_cum_with_tax := ROUND(v_cur_base + ROUND(v_cur_base * v_ride_rate, 2), 2);
            v_ride_with_tax := GREATEST(0.00, ROUND(v_target_cum_with_tax - v_cur_tot, 2));

            IF v_ride_mode = 'IVA_13' THEN
                v_run_tot_iva13 := ROUND(v_run_tot_iva13 + v_ride_with_tax, 2);
            ELSIF v_ride_mode = 'EFECTIVA_14_94' THEN
                v_run_tot_eff1494 := ROUND(v_run_tot_eff1494 + v_ride_with_tax, 2);
            ELSE
                v_run_tot_sin := ROUND(v_run_tot_sin + v_ride_with_tax, 2);
            END IF;

            EXIT WHEN v_remaining_to_allocate <= 0;

            SELECT COALESCE(SUM(cpa.amount_applied), 0.00) INTO v_ride_already_allocated
            FROM public.company_payment_allocations cpa
            JOIN public.company_payments cp ON cp.id = cpa.payment_id
            WHERE cpa.ride_id = v_ride_rec.id
              AND cp.payment_status <> 'voided';

            v_ride_outstanding := GREATEST(0.00, v_ride_with_tax - v_ride_already_allocated);

            IF v_ride_outstanding > 0 THEN
                v_alloc_amount := LEAST(v_remaining_to_allocate, v_ride_outstanding);

                INSERT INTO public.company_payment_allocations (
                    payment_id,
                    ride_id,
                    amount_applied,
                    created_at
                ) VALUES (
                    v_payment_id,
                    v_ride_rec.id,
                    v_alloc_amount,
                    now()
                );

                v_remaining_to_allocate := v_remaining_to_allocate - v_alloc_amount;
            END IF;
        END LOOP;
    END IF;

    -- 11. If Credit ON & Overpayment > 0 -> Create credit movement
    IF v_credit_enabled AND v_overpayment_amount > 0 THEN
        SELECT COALESCE(balance_after, 0.00) INTO v_current_credit_balance
        FROM public.company_credit_movements
        WHERE company_id = p_company_id
        ORDER BY created_at DESC, id DESC LIMIT 1;

        v_current_credit_balance := COALESCE(v_current_credit_balance, 0.00);
        v_new_credit_balance := v_current_credit_balance + v_overpayment_amount;

        INSERT INTO public.company_credit_movements (
            company_id,
            payment_id,
            settlement_id,
            source_credit_movement_id,
            credit_type,
            amount,
            balance_after,
            reason,
            created_by,
            created_at
        ) VALUES (
            p_company_id,
            v_payment_id,
            NULL,
            NULL,
            'generation',
            v_overpayment_amount,
            v_new_credit_balance,
            'Saldo a favor generado por sobrepago de pago ' || v_payment_id::text,
            v_user_id,
            now()
        );
    END IF;

    RETURN v_payment_id;
END;
$$;

REVOKE ALL ON FUNCTION public.register_company_payment_atomic(UUID, NUMERIC, VARCHAR, VARCHAR, VARCHAR, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_company_payment_atomic(UUID, NUMERIC, VARCHAR, VARCHAR, VARCHAR, TEXT) TO authenticated, service_role;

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
        WHERE e.recorded_at <= p_cutoff_recorded_at AND e.effective_at < v_period_end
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

REVOKE ALL ON FUNCTION public._compute_monthly_closing_cut(INTEGER, INTEGER, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;

-- 2. Eliminar nuevas RPCs introducidas por P0-05
DROP FUNCTION IF EXISTS public.correct_closed_period_payment_atomic(UUID, TEXT, VARCHAR);
DROP FUNCTION IF EXISTS public.void_company_payment_atomic(UUID, TEXT, VARCHAR);

-- 3. Eliminar helper privado introducido por P0-05 (ya sin referencias)
DROP FUNCTION IF EXISTS public._reopen_closing_internal(UUID, TEXT, UUID, JSONB);

-- 4. Eliminar índice y columnas agregadas exclusivamente por P0-05
DROP INDEX IF EXISTS public.uq_company_payments_void_idem_key;
ALTER TABLE public.company_payments
    DROP COLUMN IF EXISTS void_closing_id,
    DROP COLUMN IF EXISTS void_request_fingerprint,
    DROP COLUMN IF EXISTS void_idempotency_key,
    DROP COLUMN IF EXISTS void_reason,
    DROP COLUMN IF EXISTS voided_by;

-- 5. Restaurar constraint original de period_closing_audit_log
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
                action IN ('PREPARED', 'VALIDATED', 'INVALIDATED', 'EXECUTED', 'REOPENED', 'ANNUAL_REVIEW_FLAGGED')
            );
    END IF;
END $$;

COMMIT;
