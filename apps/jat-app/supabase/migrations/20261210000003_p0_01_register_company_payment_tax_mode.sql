-- =============================================================================
-- MIGRATION: 20261210000003_p0_01_register_company_payment_tax_mode.sql
-- P0-01: Corrige register_company_payment_atomic() para aplicar companies.tax_mode
--        (SIN_FACTURA, IVA_13, EFECTIVA_14_94) en el cálculo de deuda pendiente
--        corporativa y en la imputación FIFO de carreras Ticket.
-- Preserva:
--   - Idempotencia por p_idempotency_key + validación de payload.
--   - Exclusión estricta de carreras Efectivo/Cash y QR.
--   - Independencia total respecto a driver_settlements.
--   - Ledger bitemporal (triggers existentes sobre company_payments/allocations).
--   - Privilegios EXECUTE (REVOKE PUBLIC/anon; GRANT authenticated, service_role).
-- =============================================================================

BEGIN;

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
    v_payment_id UUID;
    v_existing_payment RECORD;
    v_credit_enabled BOOLEAN := FALSE;
    v_credit_setting VARCHAR(50);
    v_tax_mode VARCHAR(20) := 'SIN_FACTURA';
    v_tax_rate NUMERIC(6,4) := 0.0000;
    v_total_closed_debt NUMERIC(10,2) := 0.00;
    v_unsettled_charges_base NUMERIC(10,2) := 0.00;
    v_unsettled_tax_amount NUMERIC(10,2) := 0.00;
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

    -- FIFO Allocation variables
    v_remaining_to_allocate NUMERIC(10,2) := 0.00;
    v_ride_rec RECORD;
    v_unsettled_count INTEGER := 0;
    v_running_base NUMERIC(10,2) := 0.00;
    v_running_with_tax NUMERIC(10,2) := 0.00;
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

    -- 3. Lock Target Company & Resolve tax_mode (Primary Serializer)
    SELECT COALESCE(tax_mode, 'SIN_FACTURA')
    INTO v_tax_mode
    FROM public.companies
    WHERE id = p_company_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'La empresa especificada no existe.'
            USING ERRCODE = '22023';
    END IF;

    IF v_tax_mode = 'IVA_13' THEN
        v_tax_rate := 0.1300;
    ELSIF v_tax_mode = 'EFECTIVA_14_94' THEN
        v_tax_rate := 0.1494;
    ELSE
        v_tax_mode := 'SIN_FACTURA';
        v_tax_rate := 0.0000;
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

    -- 4. Calculate Current Global Debt Position (aligned with computeCompanyConsolidatedMetrics)
    -- 4a. Last closed accumulated balance (already includes tax from that settlement)
    SELECT COALESCE(final_accumulated_balance, 0.00) INTO v_total_closed_debt
    FROM public.company_settlements
    WHERE company_id = p_company_id AND settlement_status = 'closed'
    ORDER BY period_end DESC, closed_at DESC LIMIT 1;

    IF v_total_closed_debt IS NULL THEN
        v_total_closed_debt := 0.00;
    END IF;

    -- 4b. Unsettled Ticket rides charges + tax_mode surcharge
    SELECT COALESCE(SUM(total_fare), 0.00), COUNT(*)
    INTO v_unsettled_charges_base, v_unsettled_count
    FROM public.rides
    WHERE company_id = p_company_id
      AND status = 'completed'
      AND LOWER(COALESCE(payment_method, '')) = 'ticket'
      AND NOT EXISTS (
          SELECT 1 FROM public.company_settlement_items WHERE ride_id = rides.id
      );

    v_unsettled_tax_amount := ROUND(v_unsettled_charges_base * v_tax_rate, 2);
    v_unsettled_charges := ROUND(v_unsettled_charges_base + v_unsettled_tax_amount, 2);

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

    -- 10. FIFO ALLOCATION LOOP (Cumulative tax rounding: SUM(caps) === v_unsettled_charges for any N,
    --     non-negative caps, deterministic prefix as new rides arrive)
    v_remaining_to_allocate := v_applied_amount;

    IF v_remaining_to_allocate > 0 AND v_unsettled_count > 0 THEN
        FOR v_ride_rec IN
            SELECT r.id, r.total_fare, r.created_at
            FROM public.rides r
            WHERE r.company_id = p_company_id
              AND r.status = 'completed'
              AND LOWER(COALESCE(r.payment_method, '')) = 'ticket'
              AND NOT EXISTS (
                  SELECT 1 FROM public.company_settlement_items WHERE ride_id = r.id
              )
            ORDER BY r.created_at ASC, r.id ASC
        LOOP
            v_running_base := ROUND(v_running_base + v_ride_rec.total_fare, 2);
            v_target_cum_with_tax := ROUND(v_running_base + ROUND(v_running_base * v_tax_rate, 2), 2);
            v_ride_with_tax := GREATEST(0.00, ROUND(v_target_cum_with_tax - v_running_with_tax, 2));
            v_running_with_tax := ROUND(v_running_with_tax + v_ride_with_tax, 2);

            EXIT WHEN v_remaining_to_allocate <= 0;

            -- Calculate total already allocated to this ride across valid non-voided payments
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

COMMIT;
