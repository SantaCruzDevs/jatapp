import { createClient } from '@/lib/supabase/client';
import { Company, PaymentMethod, Ride } from '@/types/database.types';
import {
  buildDriverPerformanceEvolution,
  buildMonthlyBillingEvolution,
  buildWeeklyBillingEvolution,
  calculatePaidSettlementsAndBonuses,
  calculatePaymentDistribution,
  calculatePendingDriverSettlements,
  computeCompanyBalancesBatch,
  DriverEvolutionPoint,
  fetchPaginatedRows,
  getLaPazDateString,
  getLaPazDayBoundsIso,
  getLaPazYearBoundsIso,
  MonthlyBillingRow,
  paginateCompanyDebtRanking,
  PaginatedCompanyDebtResult,
  round2,
  WeeklyBillingRow,
} from '@/lib/reports/dashboard-kpis';

export interface ExecutiveMetrics {
  period_start: string;
  period_end: string;
  // Resultados del período
  total_completed_rides: number;
  total_cancelled_rides: number;
  gross_facturacion: number;
  cash_facturacion: number;
  qr_facturacion: number;
  ticket_facturacion: number;
  unspecified_facturacion: number;
  ticket_count: number;
  cash_count: number;
  qr_count: number;
  unspecified_count: number;
  driver_payout_80: number;
  central_commission_20: number;
  paid_settlements_amount: number;
  paid_settlements_count: number;
  bonuses_delivered_amount: number;
  driver_collections_paid_amount: number;
  period_corporate_payments: number;
  // Saldos actuales (históricos al momento actual)
  company_accounts_receivable: number;
  pending_to_pay_drivers: number;
  pending_to_collect_drivers: number;
  drivers_to_pay_count: number;
  drivers_to_collect_count: number;
}

export interface DriverPerformanceReport {
  driver_id: string;
  movil_number: number;
  driver_name: string;
  total_rides: number;
  gross_fare: number;
  cash_handled: number;
  qr_fare: number;
  ticket_fare: number;
  unspecified_fare: number;
  driver_80_share: number;
  central_20_share: number;
  net_balance: number;
  result_type: 'motojat_paga' | 'motoquero_rinde' | 'conciliado';
}

export interface CompanyPerformanceReport {
  company_id: string;
  business_name: string;
  nit: string | null;
  tax_mode?: string;
  subtotal_base?: number;
  tax_amount?: number;
  total_rides: number;
  total_charges: number;
  total_payments: number;
  total_adjustments: number;
  pending_balance: number;
  cobranza_status: 'PAGADO' | 'PARCIALMENTE_PAGADO' | 'PENDIENTE';
}

export interface DailyMovementRow {
  date_label: string; // YYYY-MM-DD (America/La_Paz)
  total_rides: number;
  gross_fare: number;
  cash_fare: number;
  qr_fare: number;
  ticket_fare: number;
  unspecified_fare: number;
  driver_80: number;
  central_20: number;
}

/**
 * Calculates global executive metrics for a specified time period (America/La_Paz)
 * and current historical balances in parallel batch queries.
 */
export async function getExecutiveMetrics(
  periodStart?: string,
  periodEnd?: string
): Promise<{ metrics: ExecutiveMetrics | null; error: Error | null }> {
  const supabase = createClient();

  const todayLaPaz = getLaPazDateString(new Date());
  const defaultBounds = getLaPazDayBoundsIso(todayLaPaz);
  const startIso = periodStart || defaultBounds.startIso;
  const endIso = periodEnd || defaultBounds.endIso;

  const [
    periodRidesRes,
    paidSettlementsRes,
    periodPaymentsRes,
    unsettledRidesRes,
    pendingClosedSettlementsRes,
    companiesRes,
    allTicketRidesRes,
    allCompanyPaymentsRes,
    allCompanyAdjustmentsRes,
  ] = await Promise.all([
    supabase
      .from('rides')
      .select('id, status, payment_method, total_fare, created_at')
      .gte('created_at', startIso)
      .lte('created_at', endIso),
    supabase
      .from('driver_settlements')
      .select('settlement_status, payment_status, final_net_balance, bonus_amount, paid_at')
      .eq('settlement_status', 'closed')
      .eq('payment_status', 'paid')
      .gte('paid_at', startIso)
      .lte('paid_at', endIso),
    supabase
      .from('company_payments')
      .select('amount, payment_status, payment_date')
      .gte('payment_date', startIso)
      .lte('payment_date', endIso),
    supabase
      .from('rides')
      .select('driver_id, status, payment_method, total_fare, is_settled')
      .eq('status', 'completed')
      .eq('is_settled', false),
    supabase
      .from('driver_settlements')
      .select('driver_id, final_net_balance')
      .eq('settlement_status', 'closed')
      .eq('payment_status', 'pending_payment'),
    supabase.from('companies').select('*'),
    supabase
      .from('rides')
      .select('company_id, total_fare')
      .eq('status', 'completed')
      .eq('payment_method', 'Ticket'),
    supabase.from('company_payments').select('company_id, amount, payment_status, payment_date'),
    supabase.from('company_adjustments').select('company_id, amount, adjustment_type, adjustment_status'),
  ]);

  if (periodRidesRes.error) {
    console.error('Error fetching executive rides metrics:', periodRidesRes.error);
    return { metrics: null, error: new Error(periodRidesRes.error.message) };
  }

  const periodRides = (periodRidesRes.data || []) as Ride[];
  const cancelledCount = periodRides.filter((r) => r.status === 'cancelled').length;
  const dist = calculatePaymentDistribution(periodRides);

  const driver80 = round2(dist.gross_facturacion * 0.8);
  const central20 = round2(dist.gross_facturacion * 0.2);

  const paidSummary = calculatePaidSettlementsAndBonuses(paidSettlementsRes.data || []);

  const periodCorporatePayments = round2(
    (periodPaymentsRes.data || [])
      .filter((p) => p.payment_status !== 'voided')
      .reduce((acc, p) => acc + Number(p.amount || 0), 0)
  );

  const pendingDrivers = calculatePendingDriverSettlements(
    unsettledRidesRes.data || [],
    pendingClosedSettlementsRes.data || []
  );

  const companyBalances = computeCompanyBalancesBatch(
    (companiesRes.data || []) as Company[],
    allTicketRidesRes.data || [],
    allCompanyPaymentsRes.data || [],
    allCompanyAdjustmentsRes.data || []
  );

  const totalReceivable = round2(
    companyBalances.reduce((acc, c) => acc + c.pending_balance, 0)
  );

  const metrics: ExecutiveMetrics = {
    period_start: startIso,
    period_end: endIso,
    total_completed_rides: dist.total_completed_rides,
    total_cancelled_rides: cancelledCount,
    gross_facturacion: dist.gross_facturacion,
    cash_facturacion: dist.cash_facturacion,
    qr_facturacion: dist.qr_facturacion,
    ticket_facturacion: dist.ticket_facturacion,
    unspecified_facturacion: dist.unspecified_facturacion,
    ticket_count: dist.ticket_count,
    cash_count: dist.cash_count,
    qr_count: dist.qr_count,
    unspecified_count: dist.unspecified_count,
    driver_payout_80: driver80,
    central_commission_20: central20,
    paid_settlements_amount: paidSummary.paid_settlements_amount,
    paid_settlements_count: paidSummary.paid_settlements_count,
    bonuses_delivered_amount: paidSummary.bonuses_delivered_amount,
    driver_collections_paid_amount: paidSummary.driver_collections_paid_amount,
    period_corporate_payments: periodCorporatePayments,
    company_accounts_receivable: totalReceivable,
    pending_to_pay_drivers: pendingDrivers.pending_to_pay_drivers,
    pending_to_collect_drivers: pendingDrivers.pending_to_collect_drivers,
    drivers_to_pay_count: pendingDrivers.drivers_to_pay_count,
    drivers_to_collect_count: pendingDrivers.drivers_to_collect_count,
  };

  return { metrics, error: null };
}

/**
 * Fetches stacked billing evolution (Ene..current month) in America/La_Paz for a given year.
 */
export async function getMonthlyBillingEvolution(
  year: number
): Promise<{ rows: MonthlyBillingRow[] | null; error: Error | null }> {
  const supabase = createClient();
  const { startIso, endIso } = getLaPazYearBoundsIso(year);

  const { data, error } = await supabase
    .from('rides')
    .select('status, payment_method, total_fare, created_at')
    .eq('status', 'completed')
    .gte('created_at', startIso)
    .lte('created_at', endIso);

  if (error) {
    console.error('Error fetching monthly billing evolution:', error);
    return { rows: null, error: new Error(error.message) };
  }

  return { rows: buildMonthlyBillingEvolution(data || [], year, getLaPazDateString(new Date())), error: null };
}

/**
 * Fetches weekly stacked billing evolution for a [startDateStr, endDateStr] range in America/La_Paz.
 */
export async function getWeeklyBillingEvolution(
  startDateStr: string,
  endDateStr: string
): Promise<{ rows: WeeklyBillingRow[] | null; error: Error | null }> {
  const supabase = createClient();
  const { startIso, endIso } = getLaPazDayBoundsIso(startDateStr, endDateStr);

  const { data, error } = await supabase
    .from('rides')
    .select('status, payment_method, total_fare, created_at')
    .eq('status', 'completed')
    .gte('created_at', startIso)
    .lte('created_at', endIso);

  if (error) {
    console.error('Error fetching weekly billing evolution:', error);
    return { rows: null, error: new Error(error.message) };
  }

  return { rows: buildWeeklyBillingEvolution(data || [], startDateStr, endDateStr), error: null };
}

/**
 * Generates driver fleet performance breakdown for a specified period (batch query, no N+1).
 */
export async function getDriverPerformanceReport(
  periodStart?: string,
  periodEnd?: string
): Promise<{ report: DriverPerformanceReport[] | null; error: Error | null }> {
  const supabase = createClient();

  const todayLaPaz = getLaPazDateString(new Date());
  const defaultBounds = getLaPazDayBoundsIso(todayLaPaz);
  const startIso = periodStart || defaultBounds.startIso;
  const endIso = periodEnd || defaultBounds.endIso;

  const [driversRes, ridesRes] = await Promise.all([
    supabase
      .from('drivers')
      .select(`
        id,
        movil_number,
        profile:profiles (
          full_name
        )
      `)
      .order('movil_number', { ascending: true }),
    supabase
      .from('rides')
      .select('driver_id, payment_method, total_fare')
      .eq('status', 'completed')
      .gte('created_at', startIso)
      .lte('created_at', endIso),
  ]);

  if (driversRes.error || !driversRes.data) {
    return { report: null, error: new Error(driversRes.error?.message || 'Error al obtener conductores.') };
  }

  const aggMap = new Map<
    string,
    { count: number; gross: number; cash: number; qr: number; ticket: number; unspecified: number }
  >();

  for (const r of ridesRes.data || []) {
    if (!r.driver_id) continue;
    const cur = aggMap.get(r.driver_id) || { count: 0, gross: 0, cash: 0, qr: 0, ticket: 0, unspecified: 0 };
    const fare = Number(r.total_fare || 0);
    cur.count += 1;
    cur.gross += fare;
    if (r.payment_method === 'Efectivo') cur.cash += fare;
    else if (r.payment_method === 'QR') cur.qr += fare;
    else if (r.payment_method === 'Ticket') cur.ticket += fare;
    else cur.unspecified += fare;
    aggMap.set(r.driver_id, cur);
  }

  const report: DriverPerformanceReport[] = driversRes.data.map((d) => {
    const agg = aggMap.get(d.id) || { count: 0, gross: 0, cash: 0, qr: 0, ticket: 0, unspecified: 0 };
    const gross = round2(agg.gross);
    const cash = round2(agg.cash);
    const qr = round2(agg.qr);
    const ticket = round2(agg.ticket);
    const unspecified = round2(agg.unspecified);
    const driver80 = round2(gross * 0.8);
    const central20 = round2(gross * 0.2);
    const netBalance = round2(driver80 - cash - qr);

    let resultType: 'motojat_paga' | 'motoquero_rinde' | 'conciliado' = 'conciliado';
    if (netBalance > 0.009) resultType = 'motojat_paga';
    else if (netBalance < -0.009) resultType = 'motoquero_rinde';

    return {
      driver_id: d.id,
      movil_number: d.movil_number,
      driver_name: (d.profile as { full_name?: string } | null)?.full_name || `Móvil #${d.movil_number}`,
      total_rides: agg.count,
      gross_fare: gross,
      cash_handled: cash,
      qr_fare: qr,
      ticket_fare: ticket,
      unspecified_fare: unspecified,
      driver_80_share: driver80,
      central_20_share: central20,
      net_balance: netBalance,
      result_type: resultType,
    };
  });

  return { report, error: null };
}

/**
 * Fetches driver fleet productivity + temporal evolution series in paginated batches.
 *
 * Criterio de atribución temporal:
 *   Filtra por `rides.created_at` (fecha de registro de la carrera en `America/La_Paz`,
 *   no necesariamente su instante de finalización), ya que `public.rides` no tiene `completed_at`
 *   y `updated_at` cambia con liquidaciones o ajustes posteriores.
 *
 * Consistencia de conjunto:
 *   Incluye únicamente carreras con `status = 'completed'` y `driver_id` no nulo.
 *   Las carreras completadas sin `driver_id` (ej. por eliminación previa de conductor) se excluyen
 *   de forma uniforme tanto de los indicadores por conductor como de la evolución temporal,
 *   reportando su cantidad en `excludedUnassignedCount` para trazabilidad.
 */
export interface DriverAnalyticsRide {
  id: string;
  driver_id: string | null;
  status: string;
  payment_method: string | null;
  total_fare: number | null;
  created_at: string;
}

export async function getDriverAnalyticsReport(params: {
  mode: 'weekly' | 'monthly' | 'annual' | 'custom';
  year: number;
  startDateStr: string;
  endDateStr: string;
}): Promise<{
  report: DriverPerformanceReport[] | null;
  evolution: DriverEvolutionPoint[] | null;
  rides: DriverAnalyticsRide[];
  excludedUnassignedCount: number;
  error: Error | null;
}> {
  const supabase = createClient();
  const { startIso, endIso } = getLaPazDayBoundsIso(params.startDateStr, params.endDateStr);

  interface DriverRow {
    id: string;
    movil_number: number;
    profile: { full_name?: string } | { full_name?: string }[] | null;
  }

  interface CompletedRideRow {
    id: string;
    driver_id: string | null;
    status: string;
    payment_method: string | null;
    total_fare: number | null;
    created_at: string;
  }

  const [driversRes, ridesRes] = await Promise.all([
    fetchPaginatedRows<DriverRow>(async (from, to) => {
      const res = await supabase
        .from('drivers')
        .select(`
          id,
          movil_number,
          profile:profiles (
            full_name
          )
        `)
        .order('movil_number', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to);
      return { data: (res.data as DriverRow[] | null) ?? null, error: res.error };
    }),
    fetchPaginatedRows<CompletedRideRow>(async (from, to) => {
      const res = await supabase
        .from('rides')
        .select('id, driver_id, status, payment_method, total_fare, created_at')
        .eq('status', 'completed')
        .gte('created_at', startIso)
        .lte('created_at', endIso)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to);
      return { data: (res.data as CompletedRideRow[] | null) ?? null, error: res.error };
    }),
  ]);

  if (driversRes.error || !driversRes.data) {
    return {
      report: null,
      evolution: null,
      rides: [],
      excludedUnassignedCount: 0,
      error: driversRes.error || new Error('Error al obtener conductores.'),
    };
  }
  if (ridesRes.error || !ridesRes.data) {
    return {
      report: null,
      evolution: null,
      rides: [],
      excludedUnassignedCount: 0,
      error: ridesRes.error || new Error('Error al obtener carreras completadas.'),
    };
  }

  // Unified dataset: only completed rides with a valid driver_id
  let excludedUnassignedCount = 0;
  const assignedRides: CompletedRideRow[] = [];
  for (const r of ridesRes.data) {
    if (!r.driver_id) {
      excludedUnassignedCount += 1;
      continue;
    }
    assignedRides.push(r);
  }

  const aggMap = new Map<
    string,
    { count: number; gross: number; cash: number; qr: number; ticket: number; unspecified: number }
  >();

  for (const r of assignedRides) {
    const driverId = r.driver_id!;
    const cur = aggMap.get(driverId) || { count: 0, gross: 0, cash: 0, qr: 0, ticket: 0, unspecified: 0 };
    const fare = Number(r.total_fare || 0);
    cur.count += 1;
    cur.gross += fare;
    if (r.payment_method === 'Efectivo') cur.cash += fare;
    else if (r.payment_method === 'QR') cur.qr += fare;
    else if (r.payment_method === 'Ticket') cur.ticket += fare;
    else cur.unspecified += fare;
    aggMap.set(driverId, cur);
  }

  const report: DriverPerformanceReport[] = driversRes.data.map((d) => {
    const agg = aggMap.get(d.id) || { count: 0, gross: 0, cash: 0, qr: 0, ticket: 0, unspecified: 0 };
    const gross = round2(agg.gross);
    const cash = round2(agg.cash);
    const qr = round2(agg.qr);
    const ticket = round2(agg.ticket);
    const unspecified = round2(agg.unspecified);
    const driver80 = round2(gross * 0.8);
    const central20 = round2(gross * 0.2);
    const netBalance = round2(driver80 - cash - qr);

    let resultType: 'motojat_paga' | 'motoquero_rinde' | 'conciliado' = 'conciliado';
    if (netBalance > 0.009) resultType = 'motojat_paga';
    else if (netBalance < -0.009) resultType = 'motoquero_rinde';

    const profileObj = Array.isArray(d.profile) ? d.profile[0] : d.profile;

    return {
      driver_id: d.id,
      movil_number: d.movil_number,
      driver_name: profileObj?.full_name || `Móvil #${d.movil_number}`,
      total_rides: agg.count,
      gross_fare: gross,
      cash_handled: cash,
      qr_fare: qr,
      ticket_fare: ticket,
      unspecified_fare: unspecified,
      driver_80_share: driver80,
      central_20_share: central20,
      net_balance: netBalance,
      result_type: resultType,
    };
  });

  const evolution = buildDriverPerformanceEvolution(
    assignedRides,
    params.mode,
    params.year,
    params.startDateStr,
    params.endDateStr,
    getLaPazDateString(new Date())
  );

  return { report, evolution, rides: assignedRides, excludedUnassignedCount, error: null };
}

/**
 * Generates corporate companies performance report (paginated batch queries, current historical balances).
 */
export async function getCompanyPerformanceReport(): Promise<{
  report: CompanyPerformanceReport[] | null;
  error: Error | null;
}> {
  const supabase = createClient();

  interface CompRideRow {
    id: string;
    company_id: string | null;
    total_fare: number | string | null;
  }
  interface CompPaymentRow {
    id: string;
    company_id: string;
    amount: number | string | null;
    payment_status?: string | null;
    payment_date?: string | null;
  }
  interface CompAdjustmentRow {
    id: string;
    company_id: string;
    amount: number | string | null;
    adjustment_type?: string | null;
    adjustment_status?: string | null;
  }

  const [companiesRes, ticketRidesRes, paymentsRes, adjustmentsRes] = await Promise.all([
    fetchPaginatedRows<Company & { id: string }>(async (from, to) => {
      const res = await supabase
        .from('companies')
        .select('*')
        .order('business_name', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to);
      return { data: (res.data as (Company & { id: string })[] | null) ?? null, error: res.error };
    }),
    fetchPaginatedRows<CompRideRow>(async (from, to) => {
      const res = await supabase
        .from('rides')
        .select('id, company_id, total_fare')
        .eq('status', 'completed')
        .eq('payment_method', 'Ticket')
        .order('id', { ascending: true })
        .range(from, to);
      return { data: (res.data as CompRideRow[] | null) ?? null, error: res.error };
    }),
    fetchPaginatedRows<CompPaymentRow>(async (from, to) => {
      const res = await supabase
        .from('company_payments')
        .select('id, company_id, amount, payment_status, payment_date')
        .order('id', { ascending: true })
        .range(from, to);
      return { data: (res.data as CompPaymentRow[] | null) ?? null, error: res.error };
    }),
    fetchPaginatedRows<CompAdjustmentRow>(async (from, to) => {
      const res = await supabase
        .from('company_adjustments')
        .select('id, company_id, amount, adjustment_type, adjustment_status')
        .order('id', { ascending: true })
        .range(from, to);
      return { data: (res.data as CompAdjustmentRow[] | null) ?? null, error: res.error };
    }),
  ]);

  if (companiesRes.error || !companiesRes.data) {
    return { report: null, error: companiesRes.error || new Error('Error al obtener empresas.') };
  }
  if (ticketRidesRes.error || !ticketRidesRes.data) {
    return { report: null, error: ticketRidesRes.error || new Error('Error al obtener carreras corporativas.') };
  }
  if (paymentsRes.error || !paymentsRes.data) {
    return { report: null, error: paymentsRes.error || new Error('Error al obtener pagos corporativos.') };
  }
  if (adjustmentsRes.error || !adjustmentsRes.data) {
    return { report: null, error: adjustmentsRes.error || new Error('Error al obtener ajustes corporativos.') };
  }

  const report = computeCompanyBalancesBatch(
    companiesRes.data as Company[],
    ticketRidesRes.data,
    paymentsRes.data,
    adjustmentsRes.data
  );

  return { report, error: null };
}

/**
 * Fetches minimal columns to compute and paginate historical corporate debt ranking (10 per page).
 * Excludes zero balances and applies deterministic tie-breaking.
 */
export async function getCompanyDebtRankingPage(params: {
  order: 'desc' | 'asc';
  page: number;
  pageSize?: number;
}): Promise<{
  result: PaginatedCompanyDebtResult<CompanyPerformanceReport> | null;
  error: Error | null;
}> {
  const supabase = createClient();

  const [companiesRes, ticketRidesRes, paymentsRes, adjustmentsRes] = await Promise.all([
    supabase.from('companies').select('id, business_name, nit, tax_mode'),
    supabase
      .from('rides')
      .select('company_id, total_fare')
      .eq('status', 'completed')
      .eq('payment_method', 'Ticket'),
    supabase.from('company_payments').select('company_id, amount, payment_status'),
    supabase.from('company_adjustments').select('company_id, amount, adjustment_type, adjustment_status'),
  ]);

  if (companiesRes.error || !companiesRes.data) {
    return {
      result: null,
      error: new Error(companiesRes.error?.message || 'Error al obtener ranking de empresas.'),
    };
  }

  const computed = computeCompanyBalancesBatch(
    companiesRes.data as Company[],
    ticketRidesRes.data || [],
    paymentsRes.data || [],
    adjustmentsRes.data || []
  );

  return {
    result: paginateCompanyDebtRanking(computed, params.order, params.page, params.pageSize ?? 10),
    error: null,
  };
}

/**
 * Generates daily movement log rows grouped in America/La_Paz timezone.
 */
export async function getDailyMovementLogs(
  periodStart?: string,
  periodEnd?: string
): Promise<{ logs: DailyMovementRow[] | null; error: Error | null }> {
  const supabase = createClient();

  const todayLaPaz = getLaPazDateString(new Date());
  const defaultBounds = getLaPazDayBoundsIso(todayLaPaz);
  const startIso = periodStart || defaultBounds.startIso;
  const endIso = periodEnd || defaultBounds.endIso;

  const { data: rides, error } = await supabase
    .from('rides')
    .select('status, payment_method, total_fare, created_at')
    .eq('status', 'completed')
    .gte('created_at', startIso)
    .lte('created_at', endIso)
    .order('created_at', { ascending: true });

  if (error) {
    return { logs: null, error: new Error(error.message) };
  }

  const map = new Map<string, DailyMovementRow>();

  (rides || []).forEach((r) => {
    const dateLabel = getLaPazDateString(r.created_at);
    const fare = Number(r.total_fare || 0);

    if (!map.has(dateLabel)) {
      map.set(dateLabel, {
        date_label: dateLabel,
        total_rides: 0,
        gross_fare: 0,
        cash_fare: 0,
        qr_fare: 0,
        ticket_fare: 0,
        unspecified_fare: 0,
        driver_80: 0,
        central_20: 0,
      });
    }

    const item = map.get(dateLabel)!;
    item.total_rides += 1;
    item.gross_fare = round2(item.gross_fare + fare);

    const pm = r.payment_method as PaymentMethod | null;
    if (pm === 'Efectivo') item.cash_fare = round2(item.cash_fare + fare);
    else if (pm === 'QR') item.qr_fare = round2(item.qr_fare + fare);
    else if (pm === 'Ticket') item.ticket_fare = round2(item.ticket_fare + fare);
    else item.unspecified_fare = round2(item.unspecified_fare + fare);

    item.driver_80 = round2(item.gross_fare * 0.8);
    item.central_20 = round2(item.gross_fare * 0.2);
  });

  const logs = Array.from(map.values()).sort((a, b) => a.date_label.localeCompare(b.date_label));
  return { logs, error: null };
}

/**
 * Generates structured CSV for global executive report export.
 */
export function exportExecutiveReportCSV(
  metrics: ExecutiveMetrics,
  dailyLogs: DailyMovementRow[],
  driverReport: DriverPerformanceReport[],
  companyReport: CompanyPerformanceReport[]
): string {
  const lines: string[] = [];

  lines.push('MOTOSERVI JUSTO A TIEMPO S.R.L. — REPORTE EJECUTIVO GLOBAL');
  lines.push(`Periodo: ${getLaPazDateString(metrics.period_start)} al ${getLaPazDateString(metrics.period_end)} (America/La_Paz)`);
  lines.push(`Fecha Emisión: ${new Date().toLocaleString('es-BO', { timeZone: 'America/La_Paz' })}`);
  lines.push('');

  lines.push('SALDOS ACTUALES Y RESULTADOS DEL PERÍODO');
  lines.push(`Por Cobrar a Empresas (Saldo Actual),${metrics.company_accounts_receivable.toFixed(2)}`);
  lines.push(`Liquidaciones Pendientes - Por Pagar a Motoqueros,${metrics.pending_to_pay_drivers.toFixed(2)}`);
  lines.push(`Liquidaciones Pendientes - Por Rendir a MotoJAT,${metrics.pending_to_collect_drivers.toFixed(2)}`);
  lines.push(`Carreras Completadas (Período),${metrics.total_completed_rides}`);
  lines.push(`Carreras Canceladas (Período),${metrics.total_cancelled_rides}`);
  lines.push(`Facturación Total (Período),${metrics.gross_facturacion.toFixed(2)}`);
  lines.push(`Facturación Efectivo,${metrics.cash_facturacion.toFixed(2)}`);
  lines.push(`Facturación Pago QR,${metrics.qr_facturacion.toFixed(2)}`);
  lines.push(`Facturación Tickets Corporativos,${metrics.ticket_facturacion.toFixed(2)}`);
  if (metrics.unspecified_facturacion > 0) {
    lines.push(`Facturación Sin Especificar,${metrics.unspecified_facturacion.toFixed(2)}`);
  }
  lines.push(`Base Motoqueros 80%,${metrics.driver_payout_80.toFixed(2)}`);
  lines.push(`Participación MotoJAT 20%,${metrics.central_commission_20.toFixed(2)}`);
  lines.push(`Liquidaciones Pagadas en Período,${metrics.paid_settlements_amount.toFixed(2)}`);
  lines.push(`Bonos Entregados en Período,${metrics.bonuses_delivered_amount.toFixed(2)}`);
  lines.push(`Cobros de Empresas en Período,${metrics.period_corporate_payments.toFixed(2)}`);
  lines.push('');

  lines.push('DESGLOSE DIARIO DE MOVIMIENTOS');
  lines.push('Fecha,Carreras,Bruto (Bs.),Efectivo (Bs.),QR (Bs.),Tickets (Bs.),Motoqueros 80%,Central 20%');
  dailyLogs.forEach((l) => {
    lines.push(`${l.date_label},${l.total_rides},${l.gross_fare.toFixed(2)},${l.cash_fare.toFixed(2)},${l.qr_fare.toFixed(2)},${l.ticket_fare.toFixed(2)},${l.driver_80.toFixed(2)},${l.central_20.toFixed(2)}`);
  });
  lines.push('');

  lines.push('PERFORMANCE DE FLOTA DE MOTOQUEROS');
  lines.push('Móvil,Nombre Conductor,Carreras,Bruto (Bs.),Efectivo Cobrado (Bs.),QR (Bs.),Tickets (Bs.),80% Base,Estado Rendición');
  driverReport.forEach((d) => {
    lines.push(`Móvil #${d.movil_number},"${d.driver_name}",${d.total_rides},${d.gross_fare.toFixed(2)},${d.cash_handled.toFixed(2)},${d.qr_fare.toFixed(2)},${d.ticket_fare.toFixed(2)},${d.driver_80_share.toFixed(2)},${d.result_type}`);
  });
  lines.push('');

  lines.push('ESTADO DE CUENTAS CORPORATIVAS EMPRESARIALES');
  lines.push('Empresa,NIT,Total Tickets (Bs.),Pagos Recibidos (Bs.),Ajustes (Bs.),Saldo Pendiente (Bs.),Estado Cobranza');
  companyReport.forEach((c) => {
    lines.push(`"${c.business_name}",${c.nit || 'Sin NIT'},${c.total_charges.toFixed(2)},${c.total_payments.toFixed(2)},${c.total_adjustments.toFixed(2)},${c.pending_balance.toFixed(2)},${c.cobranza_status}`);
  });

  return lines.join('\n');
}

/**
 * Saves and freezes global period closing in PostgreSQL database (period_closings).
 */
export async function savePeriodClosing(
  metrics: ExecutiveMetrics,
  auditPayload?: Record<string, unknown>
): Promise<{ closing: Record<string, unknown> | null; error: Error | null }> {
  const supabase = createClient();
  const { data: authData } = await supabase.auth.getUser();
  const userId = authData.user?.id || null;

  const insertPayload = {
    period_start: metrics.period_start,
    period_end: metrics.period_end,
    closed_at: new Date().toISOString(),
    closed_by: userId,
    total_billing: metrics.gross_facturacion,
    total_cash: metrics.cash_facturacion,
    total_qr: metrics.qr_facturacion,
    total_ticket: metrics.ticket_facturacion,
    total_company_payments: metrics.period_corporate_payments,
    total_adjustments: 0,
    total_driver_settlements: metrics.paid_settlements_amount,
    net_operating_result: metrics.central_commission_20,
    audit_payload: auditPayload || {
      completed_rides: metrics.total_completed_rides,
      cancelled_rides: metrics.total_cancelled_rides,
      company_accounts_receivable: metrics.company_accounts_receivable,
      bonuses_delivered_amount: metrics.bonuses_delivered_amount,
      pending_to_pay_drivers: metrics.pending_to_pay_drivers,
      pending_to_collect_drivers: metrics.pending_to_collect_drivers,
    },
  };

  const { data, error } = await supabase
    .from('period_closings')
    .upsert([insertPayload], { onConflict: 'period_start,period_end' })
    .select()
    .single();

  if (error) {
    console.warn('Could not save closing to period_closings table (fallback to local audit snapshot):', error.message);
    return { closing: insertPayload, error: null };
  }

  return { closing: data as Record<string, unknown>, error: null };
}

/**
 * Fetches historical period closings from PostgreSQL database (period_closings).
 */
export async function getHistoricalPeriodClosings(): Promise<{
  closings: Record<string, unknown>[] | null;
  error: Error | null;
}> {
  const supabase = createClient();
  const { data, error } = await supabase
    .from('period_closings')
    .select('*')
    .order('closed_at', { ascending: false });

  if (error) {
    console.warn('Fallback: period_closings table query failed:', error.message);
    return { closings: [], error: null };
  }

  return { closings: data || [], error: null };
}
