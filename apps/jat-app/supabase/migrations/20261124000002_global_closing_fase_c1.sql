-- ==============================================================================
-- MIGRATION: 20261124000002_global_closing_fase_c1.sql
-- FASE C.1: Corrección del motor financiero de Cierre Global
--   1. Separación de flujos: SETTLEMENT_PAID (salida) vs RENDITION_RECEIVED (entrada)
--   2. Cálculo real de period_qr_retained desde ride_financial_events / driver_rides
--   3. Conciliación de anulaciones entre períodos (SETTLEMENT_VOIDED cross-period)
--      sin reescribir snapshots históricos ni eliminar eventos del ledger
--   4. Persistencia y agregación anual de renditions_received_amount y void_reversals_amount
-- ==============================================================================

BEGIN;

-- ------------------------------------------------------------------------------
-- 1. Columnas aditivas en snapshots y balances (preservan histórico en 0.00)
-- ------------------------------------------------------------------------------
ALTER TABLE public.period_closing_snapshots
    ADD COLUMN IF NOT EXISTS renditions_received_amount NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    ADD COLUMN IF NOT EXISTS void_reversals_amount NUMERIC(14,2) NOT NULL DEFAULT 0.00;

ALTER TABLE public.period_closing_driver_balances
    ADD COLUMN IF NOT EXISTS period_renditions_received NUMERIC(12,2) NOT NULL DEFAULT 0.00
        CHECK (period_renditions_received >= 0),
    ADD COLUMN IF NOT EXISTS period_void_adjustments NUMERIC(12,2) NOT NULL DEFAULT 0.00;

-- ------------------------------------------------------------------------------
-- 2. Motor corregido: public._compute_monthly_closing_cut
-- ------------------------------------------------------------------------------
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
            s.closing_drivers_payable,
            s.closing_drivers_receivable,
            COALESCE(s.closing_reserve_balance, 0.00)
        INTO v_open_recv, v_open_drv_pay, v_open_drv_rec, v_open_res
        FROM public.period_closing_snapshots s
        WHERE s.closing_id = v_prev_closing_id;
    END IF;

    WITH ride_origin AS (
        SELECT r.id AS ride_id
        FROM public.rides r
        WHERE r.created_at >= v_period_start AND r.created_at < v_period_end
    ),
    latest_rides AS (
        SELECT DISTINCT ON (e.ride_id)
            e.ride_id, e.operation_type, e.new_values
        FROM public.ride_financial_events e
        JOIN ride_origin ro ON ro.ride_id = e.ride_id
        WHERE e.recorded_at <= p_cutoff_recorded_at
          AND e.effective_at < v_period_end
        ORDER BY e.ride_id, e.recorded_at DESC, e.event_sequence DESC
    ),
    period_rides AS (
        SELECT
            ride_id,
            COALESCE((new_values->>'total_fare')::numeric(14,2), 0.00) AS total_fare,
            new_values->>'payment_method' AS payment_method,
            (new_values->>'driver_id')::uuid AS driver_id
        FROM latest_rides
        WHERE operation_type <> 'DELETE' AND new_values->>'status' = 'completed'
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
                 AND effective_at >= v_period_start AND COALESCE(new_values->>'payment_status', 'confirmed') = 'confirmed'
                THEN COALESCE((new_values->>'amount')::numeric(14,2), 0.00) ELSE 0.00
            END), 0.00) AS corp_payments,
            COALESCE(SUM(CASE
                WHEN entity_type = 'ADJUSTMENT' AND event_type IN ('CREATED', 'UPDATED')
                 AND effective_at >= v_period_start AND COALESCE(new_values->>'adjustment_status', 'active') <> 'voided'
                THEN COALESCE((new_values->>'amount')::numeric(14,2), 0.00) ELSE 0.00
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
    -- Flujo separado:
    --   SETTLEMENT_PAID     -> dinero saliente de MotoJAT (net_paid >= 0)
    --   RENDITION_RECEIVED  -> dinero entrante a MotoJAT (rendition_received >= 0, desde rendition_received_amount)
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
    -- Anulaciones entre períodos: si un SETTLEMENT_PAID o RENDITION_RECEIVED de un período anterior
    -- (< v_period_start) es anulado en el período actual [v_period_start, v_period_end),
    -- se revierte su efecto en raw_net del período actual sin reescribir snapshots cerrados.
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
            'period_corporate_payments', ct.corp_payments,
            'period_corporate_adjustments', ct.corp_adjustments,
            'paid_settlements_amount', st.paid_settlements,
            'renditions_received_amount', st.renditions_received,
            'void_reversals_amount', vt.void_reversals,
            'opening_receivables', v_open_recv,
            'closing_receivables', (v_open_recv + rt.ticket - ct.corp_payments + ct.corp_adjustments),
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
    FROM ride_totals rt, comp_totals ct, sett_totals st, void_totals vt, res_totals rs, driver_agg da;

    RETURN v_res;
END;
$$;

REVOKE ALL ON FUNCTION public._compute_monthly_closing_cut(INTEGER, INTEGER, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------------------------
-- 3. Persistencia mensual: execute_monthly_closing_atomic
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.execute_monthly_closing_atomic(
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
    v_snap JSONB;
    v_out JSONB;
BEGIN
    IF NOT public.has_global_closing_capability('EXECUTE') THEN
        RAISE EXCEPTION 'Permiso denegado para ejecutar Cierre Global mensual.' USING ERRCODE = '42501';
    END IF;

    IF p_idempotency_key IS NOT NULL THEN
        SELECT response_payload INTO v_idem
        FROM public.global_closing_idempotency_log
        WHERE operation_name = 'execute_monthly_closing_atomic' AND idempotency_key = p_idempotency_key;
        IF v_idem IS NOT NULL THEN
            RETURN v_idem || jsonb_build_object('idempotent_replay', TRUE);
        END IF;
    END IF;

    SELECT id, closing_type, period_key INTO v_target FROM public.period_closings WHERE id = p_closing_id;
    IF v_target.id IS NULL OR v_target.closing_type <> 'MONTHLY' THEN
        RAISE EXCEPTION 'Cierre mensual no encontrado: %', p_closing_id USING ERRCODE = 'P0002';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('global_closing_monthly:' || v_target.period_key));

    SELECT * INTO v_target FROM public.period_closings WHERE id = p_closing_id FOR UPDATE;
    IF v_target.status <> 'VALIDATED' THEN
        RAISE EXCEPTION 'El cierre % debe estar VALIDATED antes de ejecutarse (actual: %).',
            v_target.closing_code, v_target.status USING ERRCODE = '22023';
    END IF;

    IF v_target.candidate_snapshot IS NULL OR v_target.candidate_driver_balances IS NULL OR v_target.candidate_snapshot_sha256 IS NULL THEN
        RAISE EXCEPTION 'Integridad fallida: Snapshot candidato ausente en %.', v_target.closing_code USING ERRCODE = '22000';
    END IF;

    v_recomputed_sha256 := encode(
        sha256(convert_to(public._build_candidate_canonical_document(
            v_target.id, v_target.closing_type, v_target.period_year, v_target.period_month, v_target.version_number,
            v_target.cutoff_recorded_at, v_target.cutoff_mvcc_snapshot,
            v_target.candidate_snapshot, v_target.candidate_driver_balances,
            v_target.candidate_source_keys, v_target.reconciliation_report
        )::text, 'UTF8')),
        'hex'
    );

    IF v_recomputed_sha256 <> v_target.candidate_snapshot_sha256 THEN
        RAISE EXCEPTION 'Integridad fallida: El hash del snapshot candidato no coincide en %.', v_target.closing_code USING ERRCODE = '22000';
    END IF;

    v_snap := v_target.candidate_snapshot;

    UPDATE public.period_closings
    SET
        status = 'CLOSED',
        closed_at = v_exec_at,
        closed_by = v_uid,
        executed_at = v_exec_at,
        executed_by = v_uid,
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
        period_corporate_payments, period_corporate_adjustments, paid_settlements_amount,
        renditions_received_amount, void_reversals_amount,
        opening_receivables, closing_receivables,
        opening_drivers_payable, closing_drivers_payable,
        opening_drivers_receivable, closing_drivers_receivable,
        opening_reserve_balance, reserve_contributions, reserve_advances,
        reserve_recoveries, closing_reserve_balance,
        reserve_fund_integration_status, cutoff_mvcc_snapshot, snapshot_payload, snapshot_sha256
    ) VALUES (
        p_closing_id,
        (v_snap->>'gross_facturacion')::numeric(14,2),
        (v_snap->>'driver_payout_80')::numeric(14,2),
        (v_snap->>'central_commission_20')::numeric(14,2),
        (v_snap->>'cash_facturacion')::numeric(14,2),
        (v_snap->>'qr_facturacion')::numeric(14,2),
        (v_snap->>'ticket_facturacion')::numeric(14,2),
        (v_snap->>'period_corporate_payments')::numeric(14,2),
        (v_snap->>'period_corporate_adjustments')::numeric(14,2),
        (v_snap->>'paid_settlements_amount')::numeric(14,2),
        COALESCE((v_snap->>'renditions_received_amount')::numeric(14,2), 0.00),
        COALESCE((v_snap->>'void_reversals_amount')::numeric(14,2), 0.00),
        (v_snap->>'opening_receivables')::numeric(14,2),
        (v_snap->>'closing_receivables')::numeric(14,2),
        (v_snap->>'opening_drivers_payable')::numeric(14,2),
        (v_snap->>'closing_drivers_payable')::numeric(14,2),
        (v_snap->>'opening_drivers_receivable')::numeric(14,2),
        (v_snap->>'closing_drivers_receivable')::numeric(14,2),
        (v_snap->>'opening_reserve_balance')::numeric(14,2),
        (v_snap->>'reserve_contributions')::numeric(14,2),
        (v_snap->>'reserve_advances')::numeric(14,2),
        (v_snap->>'reserve_recoveries')::numeric(14,2),
        (v_snap->>'closing_reserve_balance')::numeric(14,2),
        v_target.reserve_fund_integration_status,
        v_target.cutoff_mvcc_snapshot,
        v_target.preview_payload,
        v_target.candidate_snapshot_sha256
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
        p_closing_id,
        (d->>'driver_id')::uuid,
        (d->>'opening_payable')::numeric(12,2),
        (d->>'opening_receivable')::numeric(12,2),
        (d->>'period_driver_share_80')::numeric(12,2),
        (d->>'period_cash_retained')::numeric(12,2),
        (d->>'period_qr_retained')::numeric(12,2),
        (d->>'period_bonuses')::numeric(12,2),
        (d->>'period_discounts')::numeric(12,2),
        (d->>'period_settlements_paid')::numeric(12,2),
        COALESCE((d->>'period_renditions_received')::numeric(12,2), 0.00),
        COALESCE((d->>'period_void_adjustments')::numeric(12,2), 0.00),
        (d->>'period_reserve_advances')::numeric(12,2),
        (d->>'period_reserve_recoveries')::numeric(12,2),
        (d->>'period_reserve_recoveries_direct')::numeric(12,2),
        (d->>'closing_payable')::numeric(12,2),
        (d->>'closing_receivable')::numeric(12,2)
    FROM jsonb_array_elements(v_target.candidate_driver_balances) d;

    INSERT INTO public.period_closing_audit_log (closing_id, action, actor_id, metadata)
    VALUES (p_closing_id, 'EXECUTED', v_uid, jsonb_build_object('closing_code', v_target.closing_code, 'sha256', v_target.candidate_snapshot_sha256));

    v_out := jsonb_build_object(
        'idempotent_replay', FALSE,
        'closing_id', p_closing_id,
        'closing_code', v_target.closing_code,
        'status', 'CLOSED',
        'snapshot_sha256', v_target.candidate_snapshot_sha256
    );

    IF p_idempotency_key IS NOT NULL THEN
        INSERT INTO public.global_closing_idempotency_log (operation_name, idempotency_key, response_payload, actor_id)
        VALUES ('execute_monthly_closing_atomic', p_idempotency_key, v_out, v_uid);
    END IF;
    RETURN v_out;
END;
$$;

REVOKE ALL ON FUNCTION public.execute_monthly_closing_atomic(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.execute_monthly_closing_atomic(UUID, TEXT) TO authenticated;

-- ------------------------------------------------------------------------------
-- 4. Agregación anual: validate_annual_closing_atomic & execute_annual_closing_atomic
-- ------------------------------------------------------------------------------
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
    v_corp_pay NUMERIC(14,2); v_corp_adj NUMERIC(14,2); v_paid_sett NUMERIC(14,2);
    v_rend_rec NUMERIC(14,2); v_void_rev NUMERIC(14,2);
    v_res_contrib NUMERIC(14,2); v_res_adv NUMERIC(14,2); v_res_recov NUMERIC(14,2);
    v_open_recv NUMERIC(14,2); v_close_recv NUMERIC(14,2);
    v_open_drv_pay NUMERIC(14,2); v_close_drv_pay NUMERIC(14,2);
    v_open_drv_rec NUMERIC(14,2); v_close_drv_rec NUMERIC(14,2);
    v_open_res NUMERIC(14,2); v_close_res NUMERIC(14,2);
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
        COALESCE(SUM(s.period_corporate_payments), 0.00), COALESCE(SUM(s.period_corporate_adjustments), 0.00),
        COALESCE(SUM(s.paid_settlements_amount), 0.00),
        COALESCE(SUM(s.renditions_received_amount), 0.00),
        COALESCE(SUM(s.void_reversals_amount), 0.00),
        SUM(s.reserve_contributions), SUM(s.reserve_advances), SUM(s.reserve_recoveries),
        BOOL_OR(pc.has_unknown_void_dates),
        BOOL_AND(s.reserve_fund_integration_status = 'INTEGRATED'),
        ARRAY_AGG(pc.period_key || ':V' || pc.version_number::text ORDER BY pc.period_month ASC)
    INTO v_gross, v_drv_80, v_comm_20, v_cash, v_qr, v_ticket, v_corp_pay, v_corp_adj, v_paid_sett,
         v_rend_rec, v_void_rev,
         v_res_contrib, v_res_adv, v_res_recov, v_has_unknown_voids, v_all_res_int, v_source_keys
    FROM public.period_closings pc JOIN public.period_closing_snapshots s ON s.closing_id = pc.id
    WHERE pc.closing_type = 'MONTHLY' AND pc.period_year = v_target.period_year AND pc.status = 'CLOSED';

    v_reserve_status := CASE WHEN COALESCE(v_all_res_int, FALSE) THEN 'INTEGRATED' ELSE 'UNINTEGRATED' END;

    SELECT s.opening_receivables, s.opening_drivers_payable, s.opening_drivers_receivable, s.opening_reserve_balance
    INTO v_open_recv, v_open_drv_pay, v_open_drv_rec, v_open_res
    FROM public.period_closings pc JOIN public.period_closing_snapshots s ON s.closing_id = pc.id
    WHERE pc.closing_type = 'MONTHLY' AND pc.period_year = v_target.period_year AND pc.period_month = 1 AND pc.status = 'CLOSED';

    SELECT s.closing_receivables, s.closing_drivers_payable, s.closing_drivers_receivable, s.closing_reserve_balance
    INTO v_close_recv, v_close_drv_pay, v_close_drv_rec, v_close_res
    FROM public.period_closings pc JOIN public.period_closing_snapshots s ON s.closing_id = pc.id
    WHERE pc.closing_type = 'MONTHLY' AND pc.period_year = v_target.period_year AND pc.period_month = 12 AND pc.status = 'CLOSED';

    v_reconciled := ((v_drv_80 + v_comm_20) = v_gross) AND ((v_cash + v_qr + v_ticket) = v_gross)
                    AND ((v_open_recv + v_ticket - v_corp_pay + v_corp_adj) = v_close_recv);

    IF NOT v_reconciled THEN
        RAISE EXCEPTION 'Conciliación anual fallida para %.', v_target.period_year USING ERRCODE = '22000';
    END IF;

    v_rec_report := jsonb_build_object(
        'split_80_20_ok', TRUE,
        'payment_methods_ok', TRUE,
        'annual_receivables_rollforward_ok', TRUE,
        'reserve_fund_status', v_reserve_status,
        'source_month_version_keys', v_source_keys
    );

    v_cand_snap := jsonb_build_object(
        'gross_facturacion', v_gross, 'driver_payout_80', v_drv_80, 'central_commission_20', v_comm_20,
        'cash_facturacion', v_cash, 'qr_facturacion', v_qr, 'ticket_facturacion', v_ticket,
        'period_corporate_payments', v_corp_pay, 'period_corporate_adjustments', v_corp_adj,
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
        period_corporate_payments, period_corporate_adjustments, paid_settlements_amount,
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
        (v_snap->>'period_corporate_payments')::numeric(14,2), (v_snap->>'period_corporate_adjustments')::numeric(14,2),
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
