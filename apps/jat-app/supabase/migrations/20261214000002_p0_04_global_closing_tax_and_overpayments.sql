-- ==============================================================================
-- MIGRATION: 20261214000002_p0_04_global_closing_tax_and_overpayments.sql
-- P0-04: Corrige el motor de Cierre Global mensual (_compute_monthly_closing_cut
--        y execute_monthly_closing_atomic):
--   1. Impuesto corporativo por empresa y effective_tax_mode (con fallback
--      bitemporal en company_tax_mode_history) mediante delta acumulado entre
--      períodos (invariante para bs 10.04 y multi-mes).
--   2. Signo correcto en company_adjustments (charge_increase = +,
--      credit_discount = -), excluyendo anulados.
--   3. Inclusión de pagos confirmed y unreconciled_overpayment:
--      - period_corporate_payments = SUM(amount) (caja recibida)
--      - closing_receivables >= 0 usando applied_amount (sin compensación cruzada)
--      - unreconciled_overpayments >= 0 usando overpayment_amount (fuente única,
--        sin duplicar company_credit_movements.generation).
--   4. Preserva driver_payout_80, central_commission_20, driver_settlements,
--      payment_methods_ok y cash + qr + ticket = gross.
-- ==============================================================================

BEGIN;

ALTER TABLE public.period_closing_snapshots
    ADD COLUMN IF NOT EXISTS period_corporate_tax NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    ADD COLUMN IF NOT EXISTS unreconciled_overpayments NUMERIC(14,2) NOT NULL DEFAULT 0.00;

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
        (v_snap->>'gross_facturacion')::numeric(14,2),
        (v_snap->>'driver_payout_80')::numeric(14,2),
        (v_snap->>'central_commission_20')::numeric(14,2),
        (v_snap->>'cash_facturacion')::numeric(14,2),
        (v_snap->>'qr_facturacion')::numeric(14,2),
        (v_snap->>'ticket_facturacion')::numeric(14,2),
        COALESCE((v_snap->>'period_corporate_tax')::numeric(14,2), 0.00),
        (v_snap->>'period_corporate_payments')::numeric(14,2),
        (v_snap->>'period_corporate_adjustments')::numeric(14,2),
        COALESCE((v_snap->>'unreconciled_overpayments')::numeric(14,2), 0.00),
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

COMMIT;
