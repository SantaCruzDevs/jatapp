-- ==============================================================================
-- P0-03: Persistencia e Integridad de Cierres (Compatibilidad Anual con P0-04)
-- ==============================================================================
-- 1. Actualiza validate_annual_closing_atomic() para incorporar:
--    - period_corporate_tax (suma de los 12 meses CLOSED)
--    - unreconciled_overpayments (saldo acumulado al cierre de diciembre)
--    - continuidad secuencial entre los 12 meses (opening_receivables[m] = closing_receivables[m-1])
--    - conciliacion anual consistente con P0-04 (usando pagos aplicados = amount - delta_overpayments)
-- 2. Actualiza execute_annual_closing_atomic() para persistir period_corporate_tax
--    y unreconciled_overpayments en period_closing_snapshots sin alterar
--    inmutabilidad CLOSED ni hashes canonicos.
-- ==============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.validate_annual_closing_atomic(
    p_closing_id UUID,
    p_idempotency_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_cutoff TIMESTAMPTZ := clock_timestamp();
    v_mvcc_snap TEXT := pg_current_snapshot()::text;
    v_idem JSONB;
    v_target RECORD;
    v_m INTEGER;
    v_month_count INTEGER := 0;
    v_gross NUMERIC(14,2); v_drv_80 NUMERIC(14,2); v_comm_20 NUMERIC(14,2);
    v_cash NUMERIC(14,2); v_qr NUMERIC(14,2); v_ticket NUMERIC(14,2);
    v_corp_tax NUMERIC(14,2);
    v_corp_pay NUMERIC(14,2); v_corp_adj NUMERIC(14,2); v_paid_sett NUMERIC(14,2);
    v_rend_rec NUMERIC(14,2); v_void_rev NUMERIC(14,2);
    v_res_contrib NUMERIC(14,2); v_res_adv NUMERIC(14,2); v_res_recov NUMERIC(14,2);
    v_open_recv NUMERIC(14,2); v_close_recv NUMERIC(14,2);
    v_prev_year_overpay NUMERIC(14,2) := 0.00;
    v_close_overpay NUMERIC(14,2) := 0.00;
    v_corp_pay_applied NUMERIC(14,2) := 0.00;
    v_open_drv_pay NUMERIC(14,2); v_close_drv_pay NUMERIC(14,2);
    v_open_drv_rec NUMERIC(14,2); v_close_drv_rec NUMERIC(14,2);
    v_open_res NUMERIC(14,2); v_close_res NUMERIC(14,2);
    v_months_continuous BOOLEAN := TRUE;
    v_months_rollforward_ok BOOLEAN := TRUE;
    v_has_clamped_recv BOOLEAN := FALSE;
    v_source_keys TEXT[];
    v_has_unknown_voids BOOLEAN;
    v_all_res_int BOOLEAN;
    v_reserve_status VARCHAR(20);
    v_reconciled BOOLEAN;
    v_rec_report JSONB;
    v_cand_snap JSONB;
    v_cand_drv JSONB;
    v_sha256 VARCHAR(64);
    v_out JSONB;
BEGIN
    IF NOT public.has_global_closing_capability('VALIDATE') THEN
        RAISE EXCEPTION 'Permiso denegado para validar cierre anual.' USING ERRCODE = '42501';
    END IF;

    IF p_idempotency_key IS NOT NULL THEN
        SELECT response_payload INTO v_idem
        FROM public.global_closing_idempotency_log
        WHERE operation_name = 'validate_annual_closing_atomic' AND idempotency_key = p_idempotency_key;
        IF v_idem IS NOT NULL THEN
            RETURN v_idem || jsonb_build_object('idempotent_replay', TRUE);
        END IF;
    END IF;

    SELECT id, closing_type, period_year, period_key, closing_code, status
    INTO v_target FROM public.period_closings WHERE id = p_closing_id;

    IF v_target.id IS NULL OR v_target.closing_type <> 'ANNUAL' THEN
        RAISE EXCEPTION 'Cierre anual no encontrado: %', p_closing_id USING ERRCODE = 'P0002';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('global_closing_annual:' || v_target.period_key));
    FOR v_m IN 1..12 LOOP
        PERFORM pg_advisory_xact_lock(hashtext('global_closing_monthly:' || v_target.period_year::text || '-' || lpad(v_m::text, 2, '0')));
    END LOOP;

    SELECT id, status, closing_code, period_year, version_number INTO v_target FROM public.period_closings WHERE id = p_closing_id FOR UPDATE;
    IF v_target.status <> 'DRAFT' THEN
        RAISE EXCEPTION 'Solo un borrador DRAFT puede validarse (actual: %).', v_target.status USING ERRCODE = '22023';
    END IF;

    SELECT COUNT(*) INTO v_month_count FROM (
        SELECT id FROM public.period_closings
        WHERE closing_type = 'MONTHLY' AND period_year = v_target.period_year AND status = 'CLOSED'
        ORDER BY period_month ASC FOR UPDATE
    ) m;

    IF v_month_count <> 12 THEN
        RAISE EXCEPTION 'Validación anual fallida: Se requieren 12 meses CLOSED (actual: %/12).', v_month_count USING ERRCODE = '22023';
    END IF;

    SELECT
        COALESCE(SUM(s.gross_facturacion), 0.00), COALESCE(SUM(s.driver_payout_80), 0.00), COALESCE(SUM(s.central_commission_20), 0.00),
        COALESCE(SUM(s.cash_facturacion), 0.00), COALESCE(SUM(s.qr_facturacion), 0.00), COALESCE(SUM(s.ticket_facturacion), 0.00),
        COALESCE(SUM(s.period_corporate_tax), 0.00),
        COALESCE(SUM(s.period_corporate_payments), 0.00), COALESCE(SUM(s.period_corporate_adjustments), 0.00),
        COALESCE(SUM(s.paid_settlements_amount), 0.00),
        COALESCE(SUM(s.renditions_received_amount), 0.00),
        COALESCE(SUM(s.void_reversals_amount), 0.00),
        SUM(s.reserve_contributions), SUM(s.reserve_advances), SUM(s.reserve_recoveries),
        BOOL_OR(pc.has_unknown_void_dates),
        BOOL_AND(s.reserve_fund_integration_status = 'INTEGRATED'),
        ARRAY_AGG(pc.period_key || ':V' || pc.version_number::text ORDER BY pc.period_month ASC)
    INTO v_gross, v_drv_80, v_comm_20, v_cash, v_qr, v_ticket, v_corp_tax, v_corp_pay, v_corp_adj, v_paid_sett,
         v_rend_rec, v_void_rev,
         v_res_contrib, v_res_adv, v_res_recov, v_has_unknown_voids, v_all_res_int, v_source_keys
    FROM public.period_closings pc JOIN public.period_closing_snapshots s ON s.closing_id = pc.id
    WHERE pc.closing_type = 'MONTHLY' AND pc.period_year = v_target.period_year AND pc.status = 'CLOSED';

    SELECT COALESCE(s.unreconciled_overpayments, 0.00)
    INTO v_prev_year_overpay
    FROM public.period_closings pc JOIN public.period_closing_snapshots s ON s.closing_id = pc.id
    WHERE pc.closing_type = 'MONTHLY' AND pc.period_year = (v_target.period_year - 1) AND pc.period_month = 12 AND pc.status = 'CLOSED'
    LIMIT 1;
    v_prev_year_overpay := COALESCE(v_prev_year_overpay, 0.00);

    SELECT
        COALESCE(BOOL_AND(
            CASE WHEN prev_close_recv IS NULL THEN TRUE ELSE opening_receivables = prev_close_recv END
        ), TRUE),
        COALESCE(BOOL_AND(closing_receivables = GREATEST(0.00, raw_closing_recv)), TRUE),
        COALESCE(BOOL_OR(raw_closing_recv < 0.00), FALSE)
    INTO v_months_continuous, v_months_rollforward_ok, v_has_clamped_recv
    FROM (
        SELECT
            s.opening_receivables,
            s.closing_receivables,
            LAG(s.closing_receivables) OVER (ORDER BY pc.period_month ASC) AS prev_close_recv,
            (
                s.opening_receivables
                + s.ticket_facturacion
                + COALESCE(s.period_corporate_tax, 0.00)
                - (s.period_corporate_payments - GREATEST(0.00,
                    COALESCE(s.unreconciled_overpayments, 0.00)
                    - COALESCE(LAG(s.unreconciled_overpayments) OVER (ORDER BY pc.period_month ASC), v_prev_year_overpay)
                ))
                + s.period_corporate_adjustments
            ) AS raw_closing_recv
        FROM public.period_closings pc
        JOIN public.period_closing_snapshots s ON s.closing_id = pc.id
        WHERE pc.closing_type = 'MONTHLY' AND pc.period_year = v_target.period_year AND pc.status = 'CLOSED'
    ) chain;

    v_reserve_status := CASE WHEN COALESCE(v_all_res_int, FALSE) THEN 'INTEGRATED' ELSE 'UNINTEGRATED' END;

    SELECT s.opening_receivables, s.opening_drivers_payable, s.opening_drivers_receivable, s.opening_reserve_balance
    INTO v_open_recv, v_open_drv_pay, v_open_drv_rec, v_open_res
    FROM public.period_closings pc JOIN public.period_closing_snapshots s ON s.closing_id = pc.id
    WHERE pc.closing_type = 'MONTHLY' AND pc.period_year = v_target.period_year AND pc.period_month = 1 AND pc.status = 'CLOSED';

    SELECT s.closing_receivables, COALESCE(s.unreconciled_overpayments, 0.00), s.closing_drivers_payable, s.closing_drivers_receivable, s.closing_reserve_balance
    INTO v_close_recv, v_close_overpay, v_close_drv_pay, v_close_drv_rec, v_close_res
    FROM public.period_closings pc JOIN public.period_closing_snapshots s ON s.closing_id = pc.id
    WHERE pc.closing_type = 'MONTHLY' AND pc.period_year = v_target.period_year AND pc.period_month = 12 AND pc.status = 'CLOSED';

    v_corp_pay_applied := v_corp_pay - GREATEST(0.00, v_close_overpay - v_prev_year_overpay);

    v_reconciled := ((v_drv_80 + v_comm_20) = v_gross)
                    AND ((v_cash + v_qr + v_ticket) = v_gross)
                    AND v_months_continuous
                    AND v_months_rollforward_ok
                    AND (v_close_recv >= 0.00)
                    AND (v_close_overpay >= 0.00)
                    AND (v_has_clamped_recv OR ((v_open_recv + v_ticket + v_corp_tax - v_corp_pay_applied + v_corp_adj) = v_close_recv));

    IF NOT v_reconciled THEN
        RAISE EXCEPTION 'Conciliación anual fallida para %.', v_target.period_year USING ERRCODE = '22000';
    END IF;

    v_rec_report := jsonb_build_object(
        'split_80_20_ok', TRUE,
        'payment_methods_ok', TRUE,
        'annual_receivables_rollforward_ok', TRUE,
        'months_continuity_ok', v_months_continuous,
        'months_rollforward_ok', v_months_rollforward_ok,
        'has_clamped_receivables', v_has_clamped_recv,
        'unreconciled_overpayments_non_negative_ok', (v_close_overpay >= 0.00),
        'reserve_fund_status', v_reserve_status,
        'source_month_version_keys', v_source_keys
    );

    v_cand_snap := jsonb_build_object(
        'gross_facturacion', v_gross, 'driver_payout_80', v_drv_80, 'central_commission_20', v_comm_20,
        'cash_facturacion', v_cash, 'qr_facturacion', v_qr, 'ticket_facturacion', v_ticket,
        'period_corporate_tax', v_corp_tax,
        'period_corporate_payments', v_corp_pay, 'period_corporate_adjustments', v_corp_adj,
        'unreconciled_overpayments', v_close_overpay,
        'paid_settlements_amount', v_paid_sett,
        'renditions_received_amount', v_rend_rec,
        'void_reversals_amount', v_void_rev,
        'opening_receivables', v_open_recv, 'closing_receivables', v_close_recv,
        'opening_drivers_payable', v_open_drv_pay, 'closing_drivers_payable', v_close_drv_pay,
        'opening_drivers_receivable', v_open_drv_rec, 'closing_drivers_receivable', v_close_drv_rec,
        'opening_reserve_balance', v_open_res, 'reserve_contributions', v_res_contrib,
        'reserve_advances', v_res_adv, 'reserve_recoveries', v_res_recov, 'closing_reserve_balance', v_close_res
    );

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'driver_id', d.driver_id,
        'opening_payable', op_pay, 'opening_receivable', op_rec,
        'period_driver_share_80', sh80, 'period_cash_retained', cash_r, 'period_qr_retained', qr_r,
        'period_bonuses', bon, 'period_discounts', disc, 'period_settlements_paid', paid_s,
        'period_renditions_received', rend_s, 'period_void_adjustments', void_s,
        'period_reserve_advances', r_adv, 'period_reserve_recoveries', r_rec,
        'period_reserve_recoveries_direct', r_recd,
        'closing_payable', cl_pay, 'closing_receivable', cl_rec
    ) ORDER BY d.driver_id), '[]'::jsonb)
    INTO v_cand_drv
    FROM (
        SELECT
            db.driver_id,
            COALESCE(MAX(CASE WHEN pc.period_month = 1 THEN db.opening_payable END), 0.00) AS op_pay,
            COALESCE(MAX(CASE WHEN pc.period_month = 1 THEN db.opening_receivable END), 0.00) AS op_rec,
            COALESCE(SUM(db.period_driver_share_80), 0.00) AS sh80,
            COALESCE(SUM(db.period_cash_retained), 0.00) AS cash_r,
            COALESCE(SUM(db.period_qr_retained), 0.00) AS qr_r,
            COALESCE(SUM(db.period_bonuses), 0.00) AS bon,
            COALESCE(SUM(db.period_discounts), 0.00) AS disc,
            COALESCE(SUM(db.period_settlements_paid), 0.00) AS paid_s,
            COALESCE(SUM(db.period_renditions_received), 0.00) AS rend_s,
            COALESCE(SUM(db.period_void_adjustments), 0.00) AS void_s,
            COALESCE(SUM(db.period_reserve_advances), 0.00) AS r_adv,
            COALESCE(SUM(db.period_reserve_recoveries), 0.00) AS r_rec,
            COALESCE(SUM(db.period_reserve_recoveries_direct), 0.00) AS r_recd,
            COALESCE(MAX(CASE WHEN pc.period_month = 12 THEN db.closing_payable END), 0.00) AS cl_pay,
            COALESCE(MAX(CASE WHEN pc.period_month = 12 THEN db.closing_receivable END), 0.00) AS cl_rec
        FROM public.period_closings pc
        JOIN public.period_closing_driver_balances db ON db.closing_id = pc.id
        WHERE pc.closing_type = 'MONTHLY' AND pc.period_year = v_target.period_year AND pc.status = 'CLOSED'
        GROUP BY db.driver_id
    ) d;

    v_sha256 := encode(
        sha256(convert_to(public._build_candidate_canonical_document(
            p_closing_id, 'ANNUAL', v_target.period_year, NULL, v_target.version_number,
            v_cutoff, v_mvcc_snap, v_cand_snap, v_cand_drv, v_source_keys, v_rec_report
        )::text, 'UTF8')),
        'hex'
    );

    UPDATE public.period_closings
    SET
        status = 'VALIDATED',
        validated_at = v_cutoff, validated_by = v_uid,
        cutoff_recorded_at = v_cutoff, cutoff_mvcc_snapshot = v_mvcc_snap,
        candidate_snapshot = v_cand_snap,
        candidate_driver_balances = v_cand_drv,
        candidate_source_keys = v_source_keys,
        candidate_snapshot_sha256 = v_sha256,
        source_month_version_keys = v_source_keys,
        reconciliation_passed = TRUE,
        reconciliation_report = v_rec_report,
        reserve_fund_integration_status = v_reserve_status,
        has_unknown_void_dates = COALESCE(v_has_unknown_voids, FALSE)
    WHERE id = p_closing_id;

    INSERT INTO public.period_closing_audit_log (closing_id, action, actor_id, metadata)
    VALUES (p_closing_id, 'VALIDATED', v_uid, jsonb_build_object('candidate_sha256', v_sha256, 'sources', v_source_keys));

    v_out := jsonb_build_object(
        'idempotent_replay', FALSE,
        'closing_id', p_closing_id,
        'closing_code', v_target.closing_code,
        'status', 'VALIDATED',
        'candidate_snapshot_sha256', v_sha256,
        'reconciliation_report', v_rec_report
    );

    IF p_idempotency_key IS NOT NULL THEN
        INSERT INTO public.global_closing_idempotency_log (operation_name, idempotency_key, response_payload, actor_id)
        VALUES ('validate_annual_closing_atomic', p_idempotency_key, v_out, v_uid);
    END IF;
    RETURN v_out;
END;
$$;

REVOKE ALL ON FUNCTION public.validate_annual_closing_atomic(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.validate_annual_closing_atomic(UUID, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.execute_annual_closing_atomic(
    p_closing_id UUID,
    p_idempotency_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_exec_at TIMESTAMPTZ := clock_timestamp();
    v_idem JSONB;
    v_target RECORD;
    v_recomputed_sha256 VARCHAR(64);
    v_current_keys TEXT[];
    v_snap JSONB;
    v_out JSONB;
BEGIN
    IF NOT public.has_global_closing_capability('EXECUTE') THEN
        RAISE EXCEPTION 'Permiso denegado para ejecutar Cierre Global anual.' USING ERRCODE = '42501';
    END IF;

    IF p_idempotency_key IS NOT NULL THEN
        SELECT response_payload INTO v_idem
        FROM public.global_closing_idempotency_log
        WHERE operation_name = 'execute_annual_closing_atomic' AND idempotency_key = p_idempotency_key;
        IF v_idem IS NOT NULL THEN
            RETURN v_idem || jsonb_build_object('idempotent_replay', TRUE);
        END IF;
    END IF;

    SELECT id, closing_type, period_key, period_year INTO v_target FROM public.period_closings WHERE id = p_closing_id;
    IF v_target.id IS NULL OR v_target.closing_type <> 'ANNUAL' THEN
        RAISE EXCEPTION 'Cierre anual no encontrado: %', p_closing_id USING ERRCODE = 'P0002';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('global_closing_annual:' || v_target.period_key));
    FOR v_m IN 1..12 LOOP
        PERFORM pg_advisory_xact_lock(hashtext('global_closing_monthly:' || v_target.period_year::text || '-' || lpad(v_m::text, 2, '0')));
    END LOOP;

    SELECT * INTO v_target FROM public.period_closings WHERE id = p_closing_id FOR UPDATE;
    IF v_target.status <> 'VALIDATED' THEN
        RAISE EXCEPTION 'El cierre anual % debe estar VALIDATED antes de ejecutarse (actual: %).',
            v_target.closing_code, v_target.status USING ERRCODE = '22023';
    END IF;

    v_recomputed_sha256 := encode(
        sha256(convert_to(public._build_candidate_canonical_document(
            v_target.id, v_target.closing_type, v_target.period_year, NULL, v_target.version_number,
            v_target.cutoff_recorded_at, v_target.cutoff_mvcc_snapshot,
            v_target.candidate_snapshot, v_target.candidate_driver_balances,
            v_target.candidate_source_keys, v_target.reconciliation_report
        )::text, 'UTF8')),
        'hex'
    );

    IF v_recomputed_sha256 <> v_target.candidate_snapshot_sha256 THEN
        RAISE EXCEPTION 'Integridad fallida: Hash candidato anual corrupto en %.', v_target.closing_code USING ERRCODE = '22000';
    END IF;

    SELECT ARRAY_AGG(period_key || ':V' || version_number::text ORDER BY period_month ASC)
    INTO v_current_keys
    FROM (
        SELECT period_key, version_number, period_month
        FROM public.period_closings
        WHERE closing_type = 'MONTHLY' AND period_year = v_target.period_year AND status = 'CLOSED'
        ORDER BY period_month ASC FOR UPDATE
    ) pc;

    IF v_current_keys IS DISTINCT FROM v_target.candidate_source_keys THEN
        RAISE EXCEPTION 'Candidato anual obsoleto: Los cierres mensuales cambiaron después de la validación. Invalide y revalide.' USING ERRCODE = '22000';
    END IF;

    v_snap := v_target.candidate_snapshot;

    UPDATE public.period_closings
    SET
        status = 'CLOSED', closed_at = v_exec_at, closed_by = v_uid,
        executed_at = v_exec_at, executed_by = v_uid,
        total_billing = (v_snap->>'gross_facturacion')::numeric(10,2),
        total_cash = (v_snap->>'cash_facturacion')::numeric(10,2),
        total_qr = (v_snap->>'qr_facturacion')::numeric(10,2),
        total_ticket = (v_snap->>'ticket_facturacion')::numeric(10,2),
        total_company_payments = (v_snap->>'period_corporate_payments')::numeric(10,2),
        total_adjustments = (v_snap->>'period_corporate_adjustments')::numeric(10,2),
        total_driver_settlements = (v_snap->>'paid_settlements_amount')::numeric(10,2),
        net_operating_result = (v_snap->>'central_commission_20')::numeric(10,2),
        audit_payload = v_target.reconciliation_report
    WHERE id = p_closing_id;

    INSERT INTO public.period_closing_snapshots (
        closing_id,
        gross_facturacion, driver_payout_80, central_commission_20,
        cash_facturacion, qr_facturacion, ticket_facturacion,
        period_corporate_tax,
        period_corporate_payments, period_corporate_adjustments,
        unreconciled_overpayments,
        paid_settlements_amount,
        renditions_received_amount, void_reversals_amount,
        opening_receivables, closing_receivables,
        opening_drivers_payable, closing_drivers_payable,
        opening_drivers_receivable, closing_drivers_receivable,
        opening_reserve_balance, reserve_contributions, reserve_advances,
        reserve_recoveries, closing_reserve_balance,
        reserve_fund_integration_status, cutoff_mvcc_snapshot, snapshot_payload, snapshot_sha256
    ) VALUES (
        p_closing_id,
        (v_snap->>'gross_facturacion')::numeric(14,2), (v_snap->>'driver_payout_80')::numeric(14,2),
        (v_snap->>'central_commission_20')::numeric(14,2), (v_snap->>'cash_facturacion')::numeric(14,2),
        (v_snap->>'qr_facturacion')::numeric(14,2), (v_snap->>'ticket_facturacion')::numeric(14,2),
        COALESCE((v_snap->>'period_corporate_tax')::numeric(14,2), 0.00),
        (v_snap->>'period_corporate_payments')::numeric(14,2), (v_snap->>'period_corporate_adjustments')::numeric(14,2),
        COALESCE((v_snap->>'unreconciled_overpayments')::numeric(14,2), 0.00),
        (v_snap->>'paid_settlements_amount')::numeric(14,2),
        COALESCE((v_snap->>'renditions_received_amount')::numeric(14,2), 0.00),
        COALESCE((v_snap->>'void_reversals_amount')::numeric(14,2), 0.00),
        (v_snap->>'opening_receivables')::numeric(14,2), (v_snap->>'closing_receivables')::numeric(14,2),
        (v_snap->>'opening_drivers_payable')::numeric(14,2), (v_snap->>'closing_drivers_payable')::numeric(14,2),
        (v_snap->>'opening_drivers_receivable')::numeric(14,2), (v_snap->>'closing_drivers_receivable')::numeric(14,2),
        (v_snap->>'opening_reserve_balance')::numeric(14,2), (v_snap->>'reserve_contributions')::numeric(14,2),
        (v_snap->>'reserve_advances')::numeric(14,2), (v_snap->>'reserve_recoveries')::numeric(14,2),
        (v_snap->>'closing_reserve_balance')::numeric(14,2),
        v_target.reserve_fund_integration_status, v_target.cutoff_mvcc_snapshot,
        v_target.reconciliation_report, v_target.candidate_snapshot_sha256
    );

    INSERT INTO public.period_closing_driver_balances (
        closing_id, driver_id,
        opening_payable, opening_receivable,
        period_driver_share_80, period_cash_retained, period_qr_retained,
        period_bonuses, period_discounts, period_settlements_paid,
        period_renditions_received, period_void_adjustments,
        period_reserve_advances, period_reserve_recoveries, period_reserve_recoveries_direct,
        closing_payable, closing_receivable
    )
    SELECT
        p_closing_id, (d->>'driver_id')::uuid,
        (d->>'opening_payable')::numeric(12,2), (d->>'opening_receivable')::numeric(12,2),
        (d->>'period_driver_share_80')::numeric(12,2), (d->>'period_cash_retained')::numeric(12,2),
        (d->>'period_qr_retained')::numeric(12,2), (d->>'period_bonuses')::numeric(12,2),
        (d->>'period_discounts')::numeric(12,2), (d->>'period_settlements_paid')::numeric(12,2),
        COALESCE((d->>'period_renditions_received')::numeric(12,2), 0.00),
        COALESCE((d->>'period_void_adjustments')::numeric(12,2), 0.00),
        (d->>'period_reserve_advances')::numeric(12,2), (d->>'period_reserve_recoveries')::numeric(12,2),
        (d->>'period_reserve_recoveries_direct')::numeric(12,2),
        (d->>'closing_payable')::numeric(12,2), (d->>'closing_receivable')::numeric(12,2)
    FROM jsonb_array_elements(v_target.candidate_driver_balances) d;

    INSERT INTO public.annual_closing_sources (
        annual_closing_id, monthly_closing_id, period_month, monthly_version_number, monthly_closing_code
    )
    SELECT p_closing_id, pc.id, pc.period_month, pc.version_number, pc.closing_code
    FROM public.period_closings pc
    WHERE pc.closing_type = 'MONTHLY' AND pc.period_year = v_target.period_year AND pc.status = 'CLOSED';

    INSERT INTO public.period_closing_audit_log (closing_id, action, actor_id, metadata)
    VALUES (p_closing_id, 'EXECUTED', v_uid, jsonb_build_object('closing_code', v_target.closing_code, 'sha256', v_target.candidate_snapshot_sha256));

    v_out := jsonb_build_object(
        'idempotent_replay', FALSE,
        'closing_id', p_closing_id,
        'closing_code', v_target.closing_code,
        'status', 'CLOSED',
        'source_month_version_keys', v_target.candidate_source_keys,
        'snapshot_sha256', v_target.candidate_snapshot_sha256
    );

    IF p_idempotency_key IS NOT NULL THEN
        INSERT INTO public.global_closing_idempotency_log (operation_name, idempotency_key, response_payload, actor_id)
        VALUES ('execute_annual_closing_atomic', p_idempotency_key, v_out, v_uid);
    END IF;
    RETURN v_out;
END;
$$;

REVOKE ALL ON FUNCTION public.execute_annual_closing_atomic(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.execute_annual_closing_atomic(UUID, TEXT) TO authenticated;

COMMIT;
