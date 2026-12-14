import { Company, CompanyTaxMode, PaymentMethod } from '@/types/database.types';
import { calculateTaxSurcharge } from '@/lib/services/company-account';

export const JAT_TIMEZONE = 'America/La_Paz';

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * Formats a Date or ISO string to YYYY-MM-DD in America/La_Paz (UTC-4).
 */
export function getLaPazDateString(input: Date | string = new Date()): string {
  const d = typeof input === 'string' ? new Date(input) : input;
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: JAT_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

/**
 * Returns UTC ISO bounds [startIso, endIso] for a YYYY-MM-DD date in America/La_Paz (UTC-4).
 */
export function getLaPazDayBoundsIso(startDateStr: string, endDateStr?: string): {
  startIso: string;
  endIso: string;
} {
  const endStr = endDateStr || startDateStr;
  return {
    startIso: new Date(`${startDateStr}T00:00:00.000-04:00`).toISOString(),
    endIso: new Date(`${endStr}T23:59:59.999-04:00`).toISOString(),
  };
}

/**
 * Returns YYYY-MM in America/La_Paz.
 */
export function getLaPazMonthKey(input: Date | string): string {
  return getLaPazDateString(input).slice(0, 7);
}

/**
 * Returns [startIso, endIso] for the full calendar year in America/La_Paz.
 */
export function getLaPazYearBoundsIso(year: number): { startIso: string; endIso: string } {
  return {
    startIso: new Date(`${year}-01-01T00:00:00.000-04:00`).toISOString(),
    endIso: new Date(`${year}-12-31T23:59:59.999-04:00`).toISOString(),
  };
}

/**
 * Returns [startDateStr, endDateStr] for Quarter, Semester, or Year of a YYYY-MM-DD date.
 */
export function getLaPazPeriodDateStrings(
  todayStr: string,
  preset: 'month' | 'quarter' | 'semester' | 'year'
): { startStr: string; endStr: string } {
  const [y, m] = todayStr.split('-').map(Number);
  if (preset === 'month') {
    const lastDay = new Date(y, m, 0).getDate();
    return {
      startStr: `${y}-${String(m).padStart(2, '0')}-01`,
      endStr: `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`,
    };
  }
  if (preset === 'quarter') {
    const qStartMonth = Math.floor((m - 1) / 3) * 3 + 1;
    const qEndMonth = qStartMonth + 2;
    const lastDay = new Date(y, qEndMonth, 0).getDate();
    return {
      startStr: `${y}-${String(qStartMonth).padStart(2, '0')}-01`,
      endStr: `${y}-${String(qEndMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`,
    };
  }
  if (preset === 'semester') {
    const sStartMonth = m <= 6 ? 1 : 7;
    const sEndMonth = m <= 6 ? 6 : 12;
    const lastDay = new Date(y, sEndMonth, 0).getDate();
    return {
      startStr: `${y}-${String(sStartMonth).padStart(2, '0')}-01`,
      endStr: `${y}-${String(sEndMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`,
    };
  }
  return {
    startStr: `${y}-01-01`,
    endStr: `${y}-12-31`,
  };
}

export interface RideLike {
  id?: string;
  driver_id?: string | null;
  company_id?: string | null;
  status?: string | null;
  payment_method?: PaymentMethod | string | null;
  total_fare?: number | string | null;
  is_settled?: boolean | null;
  created_at?: string;
}

export interface PaymentDistributionResult {
  total_completed_rides: number;
  gross_facturacion: number;
  ticket_facturacion: number;
  cash_facturacion: number;
  qr_facturacion: number;
  unspecified_facturacion: number;
  ticket_count: number;
  cash_count: number;
  qr_count: number;
  unspecified_count: number;
}

/**
 * Aggregates completed rides by payment method without folding null/unknown into Efectivo.
 */
export function calculatePaymentDistribution(rides: RideLike[]): PaymentDistributionResult {
  let gross = 0;
  let ticket = 0;
  let cash = 0;
  let qr = 0;
  let unspecified = 0;

  let ticketCount = 0;
  let cashCount = 0;
  let qrCount = 0;
  let unspecifiedCount = 0;

  for (const r of rides) {
    if (r.status !== 'completed') continue;
    const fare = Number(r.total_fare || 0);
    gross += fare;

    if (r.payment_method === 'Ticket') {
      ticket += fare;
      ticketCount += 1;
    } else if (r.payment_method === 'Efectivo') {
      cash += fare;
      cashCount += 1;
    } else if (r.payment_method === 'QR') {
      qr += fare;
      qrCount += 1;
    } else {
      unspecified += fare;
      unspecifiedCount += 1;
    }
  }

  return {
    total_completed_rides: ticketCount + cashCount + qrCount + unspecifiedCount,
    gross_facturacion: round2(gross),
    ticket_facturacion: round2(ticket),
    cash_facturacion: round2(cash),
    qr_facturacion: round2(qr),
    unspecified_facturacion: round2(unspecified),
    ticket_count: ticketCount,
    cash_count: cashCount,
    qr_count: qrCount,
    unspecified_count: unspecifiedCount,
  };
}

export interface PieSliceItem {
  key: 'Ticket' | 'Efectivo' | 'QR' | 'SinEspecificar';
  label: string;
  count: number;
  amount: number;
  percentage: number; // 1-decimal percentage; sum === 100.0 when total > 0
  color: string;
}

/**
 * Computes pie chart slices with Hamilton largest-remainder rounding to 0.1%
 * so non-empty slices always sum to exactly 100.0%.
 */
export function buildPaymentPieSlices(dist: PaymentDistributionResult): PieSliceItem[] {
  const base: Omit<PieSliceItem, 'percentage'>[] = [
    {
      key: 'Ticket',
      label: 'Tickets',
      count: dist.ticket_count,
      amount: dist.ticket_facturacion,
      color: '#A855F7',
    },
    {
      key: 'Efectivo',
      label: 'Efectivo',
      count: dist.cash_count,
      amount: dist.cash_facturacion,
      color: '#F59E0B',
    },
    {
      key: 'QR',
      label: 'QR',
      count: dist.qr_count,
      amount: dist.qr_facturacion,
      color: '#38BDF8',
    },
  ];

  if (dist.unspecified_count > 0) {
    base.push({
      key: 'SinEspecificar',
      label: 'Sin especificar',
      count: dist.unspecified_count,
      amount: dist.unspecified_facturacion,
      color: '#94A3B8',
    });
  }

  const total = base.reduce((acc, s) => acc + s.count, 0);
  if (total === 0) {
    return base.map((s) => ({ ...s, percentage: 0 }));
  }

  const rawTenths = base.map((s, idx) => {
    const exact = (s.count / total) * 1000;
    const floor = Math.floor(exact);
    return { idx, floor, remainder: exact - floor };
  });

  const targetSum = 1000;
  let remaining = targetSum - rawTenths.reduce((acc, item) => acc + item.floor, 0);

  const sortedByRemainder = [...rawTenths].sort((a, b) => b.remainder - a.remainder);
  for (let i = 0; i < sortedByRemainder.length && remaining > 0; i++) {
    sortedByRemainder[i].floor += 1;
    remaining -= 1;
  }

  const tenthsByIdx = new Map(rawTenths.map((r) => [r.idx, r.floor]));
  return base.map((s, idx) => ({
    ...s,
    percentage: Number(((tenthsByIdx.get(idx) || 0) / 10).toFixed(1)),
  }));
}

export interface ClosedPendingSettlementLike {
  driver_id: string;
  final_net_balance: number | string | null;
}

export interface PendingDriverSettlementsBreakdown {
  pending_to_pay_drivers: number;
  pending_to_collect_drivers: number;
  drivers_to_pay_count: number;
  drivers_to_collect_count: number;
}

/**
 * Computes global pending driver settlements WITHOUT compensating across different drivers
 * and WITHOUT double counting between unsettled rides and closed pending_payment settlements.
 */
export function calculatePendingDriverSettlements(
  unsettledCompletedRides: RideLike[],
  closedPendingSettlements: ClosedPendingSettlementLike[]
): PendingDriverSettlementsBreakdown {
  const ridesByDriver = new Map<string, { gross: number; cash: number; qr: number }>();

  for (const r of unsettledCompletedRides) {
    if (r.status !== 'completed' || r.is_settled !== false || !r.driver_id) continue;
    const cur = ridesByDriver.get(r.driver_id) || { gross: 0, cash: 0, qr: 0 };
    const fare = Number(r.total_fare || 0);
    cur.gross += fare;
    if (r.payment_method === 'Efectivo') cur.cash += fare;
    else if (r.payment_method === 'QR') cur.qr += fare;
    ridesByDriver.set(r.driver_id, cur);
  }

  const perDriverNet = new Map<string, number>();

  for (const [driverId, agg] of ridesByDriver.entries()) {
    const share80 = round2(agg.gross * 0.8);
    const net = round2(share80 - agg.cash - agg.qr);
    perDriverNet.set(driverId, net);
  }

  for (const s of closedPendingSettlements) {
    if (!s.driver_id) continue;
    const prev = perDriverNet.get(s.driver_id) || 0;
    perDriverNet.set(s.driver_id, round2(prev + Number(s.final_net_balance || 0)));
  }

  let toPay = 0;
  let toCollect = 0;
  let toPayCount = 0;
  let toCollectCount = 0;

  for (const net of perDriverNet.values()) {
    if (net > 0.009) {
      toPay += net;
      toPayCount += 1;
    } else if (net < -0.009) {
      toCollect += Math.abs(net);
      toCollectCount += 1;
    }
  }

  return {
    pending_to_pay_drivers: round2(toPay),
    pending_to_collect_drivers: round2(toCollect),
    drivers_to_pay_count: toPayCount,
    drivers_to_collect_count: toCollectCount,
  };
}

export interface PaidSettlementLike {
  settlement_status?: string | null;
  payment_status?: string | null;
  final_net_balance?: number | string | null;
  bonus_amount?: number | string | null;
  paid_at?: string | null;
}

export interface PaidSettlementsSummary {
  paid_settlements_amount: number;
  paid_settlements_count: number;
  bonuses_delivered_amount: number;
  driver_collections_paid_amount: number;
}

/**
 * Sums paid settlements and bonuses strictly from closed + paid driver_settlements in period.
 */
export function calculatePaidSettlementsAndBonuses(
  settlements: PaidSettlementLike[]
): PaidSettlementsSummary {
  let paidToDrivers = 0;
  let driverCollections = 0;
  let bonuses = 0;
  let count = 0;

  for (const s of settlements) {
    if (s.settlement_status !== 'closed' || s.payment_status !== 'paid') continue;
    count += 1;
    const net = Number(s.final_net_balance || 0);
    if (net > 0) paidToDrivers += net;
    else if (net < 0) driverCollections += Math.abs(net);
    bonuses += Number(s.bonus_amount || 0);
  }

  return {
    paid_settlements_amount: round2(paidToDrivers),
    paid_settlements_count: count,
    bonuses_delivered_amount: round2(bonuses),
    driver_collections_paid_amount: round2(driverCollections),
  };
}

export interface MonthlyBillingRow {
  monthKey: string; // YYYY-MM
  label: string;    // Ene..Dic
  ticket_amount: number;
  cash_amount: number;
  qr_amount: number;
  unspecified_amount: number;
  total_amount: number;
  total_rides: number;
}

const MONTH_LABELS = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

/**
 * Builds monthly stacked billing evolution for a given year in America/La_Paz,
 * omitting future months so they are not rendered as zero-billing operational periods.
 */
export function buildMonthlyBillingEvolution(
  rides: RideLike[],
  year: number,
  referenceDateStr: string = getLaPazDateString(new Date())
): MonthlyBillingRow[] {
  const [refYear, refMonth] = referenceDateStr.split('-').map(Number);
  let maxMonth = 12;
  if (year > refYear) {
    return [];
  }
  if (year === refYear) {
    maxMonth = refMonth;
  }

  const rows: MonthlyBillingRow[] = MONTH_LABELS.slice(0, maxMonth).map((label, idx) => ({
    monthKey: `${year}-${String(idx + 1).padStart(2, '0')}`,
    label,
    ticket_amount: 0,
    cash_amount: 0,
    qr_amount: 0,
    unspecified_amount: 0,
    total_amount: 0,
    total_rides: 0,
  }));

  const rowMap = new Map(rows.map((r) => [r.monthKey, r]));

  for (const r of rides) {
    if (r.status !== 'completed' || !r.created_at) continue;
    const mKey = getLaPazMonthKey(r.created_at);
    const row = rowMap.get(mKey);
    if (!row) continue;

    const fare = Number(r.total_fare || 0);
    row.total_rides += 1;
    row.total_amount = round2(row.total_amount + fare);

    if (r.payment_method === 'Ticket') row.ticket_amount = round2(row.ticket_amount + fare);
    else if (r.payment_method === 'Efectivo') row.cash_amount = round2(row.cash_amount + fare);
    else if (r.payment_method === 'QR') row.qr_amount = round2(row.qr_amount + fare);
    else row.unspecified_amount = round2(row.unspecified_amount + fare);
  }

  return rows;
}

export interface WeeklyBillingRow {
  weekKey: string;
  label: string;
  rangeLabel: string;
  ticket_amount: number;
  cash_amount: number;
  qr_amount: number;
  unspecified_amount: number;
  total_amount: number;
  total_rides: number;
}

/**
 * Builds weekly stacked billing evolution across a given [startDateStr, endDateStr] range in America/La_Paz.
 */
export function buildWeeklyBillingEvolution(
  rides: RideLike[],
  startDateStr: string,
  endDateStr: string
): WeeklyBillingRow[] {
  const buckets: WeeklyBillingRow[] = [];
  const cursor = new Date(`${startDateStr}T12:00:00.000-04:00`);
  const endD = new Date(`${endDateStr}T12:00:00.000-04:00`);

  if (Number.isNaN(cursor.getTime()) || Number.isNaN(endD.getTime()) || cursor > endD) {
    return [];
  }

  // Align bucket boundaries by calendar weeks (Monday-Sunday) clipped to [startDateStr, endDateStr]
  let weekIdx = 1;
  while (cursor <= endD) {
    const wStartStr = getLaPazDateString(cursor);
    const dayOfWeek = cursor.getUTCDay(); // 0=Sun..6=Sat (at 16:00 UTC = 12:00 -04:00, UTC day matches La Paz day)
    const daysToSunday = dayOfWeek === 0 ? 0 : 7 - dayOfWeek;
    const wEnd = new Date(cursor);
    wEnd.setUTCDate(wEnd.getUTCDate() + daysToSunday);
    if (wEnd > endD) wEnd.setTime(endD.getTime());
    const wEndStr = getLaPazDateString(wEnd);

    buckets.push({
      weekKey: `${wStartStr}_${wEndStr}`,
      label: `Sem ${weekIdx}`,
      rangeLabel: wStartStr === wEndStr ? wStartStr : `${wStartStr.slice(5)} al ${wEndStr.slice(5)}`,
      ticket_amount: 0,
      cash_amount: 0,
      qr_amount: 0,
      unspecified_amount: 0,
      total_amount: 0,
      total_rides: 0,
    });

    cursor.setTime(wEnd.getTime());
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    weekIdx += 1;
  }

  for (const r of rides) {
    if (r.status !== 'completed' || !r.created_at) continue;
    const dStr = getLaPazDateString(r.created_at);
    const bucket = buckets.find((b) => {
      const [bStart, bEnd] = b.weekKey.split('_');
      return dStr >= bStart && dStr <= bEnd;
    });
    if (!bucket) continue;

    const fare = Number(r.total_fare || 0);
    bucket.total_rides += 1;
    bucket.total_amount = round2(bucket.total_amount + fare);

    if (r.payment_method === 'Ticket') bucket.ticket_amount = round2(bucket.ticket_amount + fare);
    else if (r.payment_method === 'Efectivo') bucket.cash_amount = round2(bucket.cash_amount + fare);
    else if (r.payment_method === 'QR') bucket.qr_amount = round2(bucket.qr_amount + fare);
    else bucket.unspecified_amount = round2(bucket.unspecified_amount + fare);
  }

  return buckets;
}

/**
 * Batch-computes current corporate receivables across all companies preserving exact tax_mode logic.
 */
export function computeCompanyBalancesBatch(
  companies: Company[],
  ticketRides: { company_id: string | null; total_fare: number | string | null }[],
  payments: { company_id: string; amount: number | string | null; payment_status?: string | null; payment_date?: string | null }[],
  adjustments: { company_id: string; amount: number | string | null; adjustment_type?: string | null; adjustment_status?: string | null }[]
) {
  const chargesByComp = new Map<string, number>();
  for (const r of ticketRides) {
    if (!r.company_id) continue;
    chargesByComp.set(r.company_id, (chargesByComp.get(r.company_id) || 0) + Number(r.total_fare || 0));
  }

  const paymentsByComp = new Map<string, { total: number; count: number; lastDate: string | null }>();
  for (const p of payments) {
    if (p.payment_status === 'voided') continue;
    const cur = paymentsByComp.get(p.company_id) || { total: 0, count: 0, lastDate: null };
    cur.total += Number(p.amount || 0);
    cur.count += 1;
    if (p.payment_date && (!cur.lastDate || p.payment_date > cur.lastDate)) cur.lastDate = p.payment_date;
    paymentsByComp.set(p.company_id, cur);
  }

  const adjustmentsByComp = new Map<string, { total: number; count: number }>();
  for (const a of adjustments) {
    if (a.adjustment_status === 'voided') continue;
    const cur = adjustmentsByComp.get(a.company_id) || { total: 0, count: 0 };
    const amt = Number(a.amount || 0);
    if (a.adjustment_type === 'charge_increase') cur.total += Math.abs(amt);
    else if (a.adjustment_type === 'credit_discount') cur.total -= Math.abs(amt);
    else cur.total += amt;
    cur.count += 1;
    adjustmentsByComp.set(a.company_id, cur);
  }

  return companies.map((c) => {
    const subtotalBase = round2(chargesByComp.get(c.id) || 0);
    const taxBreakdown = calculateTaxSurcharge(subtotalBase, (c.tax_mode || 'SIN_FACTURA') as CompanyTaxMode);
    const payInfo = paymentsByComp.get(c.id) || { total: 0, count: 0, lastDate: null };
    const adjInfo = adjustmentsByComp.get(c.id) || { total: 0, count: 0 };
    const totalCharges = taxBreakdown.total_with_tax;
    const totalPayments = round2(payInfo.total);
    const totalAdjustments = round2(adjInfo.total);
    const pendingBalance = round2(totalCharges - totalPayments + totalAdjustments);

    let cobranzaStatus: 'PAGADO' | 'PARCIALMENTE_PAGADO' | 'PENDIENTE' = 'PENDIENTE';
    if (pendingBalance <= 0.009) cobranzaStatus = 'PAGADO';
    else if (totalPayments > 0) cobranzaStatus = 'PARCIALMENTE_PAGADO';

    return {
      company_id: c.id,
      business_name: c.business_name,
      nit: c.nit,
      tax_mode: c.tax_mode,
      subtotal_base: subtotalBase,
      tax_amount: taxBreakdown.tax_amount,
      total_rides: payInfo.count + adjInfo.count,
      total_charges: totalCharges,
      total_payments: totalPayments,
      total_adjustments: totalAdjustments,
      pending_balance: pendingBalance,
      cobranza_status: cobranzaStatus,
    };
  });
}

export interface DriverRankingRow {
  driver_id: string;
  movil_number: number;
  driver_name: string;
  total_rides: number;
  gross_fare: number;
}

/**
 * Deterministic sorting for Top 10 Driver Ranking with tie-breakers:
 * primary metric -> secondary metric -> movil_number ASC -> driver_id ASC.
 */
export function sortAndSliceDriverRanking<T extends DriverRankingRow>(
  rows: T[],
  metric: 'rides' | 'billing',
  order: 'desc' | 'asc',
  limit: number = 10
): T[] {
  const dir = order === 'desc' ? -1 : 1;
  return [...rows]
    .filter((d) => (metric === 'rides' ? d.total_rides > 0 : d.gross_fare > 0))
    .sort((a, b) => {
      const primary =
        metric === 'rides' ? a.total_rides - b.total_rides : a.gross_fare - b.gross_fare;
      if (primary !== 0) return primary * dir;

      const secondary =
        metric === 'rides' ? a.gross_fare - b.gross_fare : a.total_rides - b.total_rides;
      if (secondary !== 0) return secondary * dir;

      if (a.movil_number !== b.movil_number) return a.movil_number - b.movil_number;
      return a.driver_id.localeCompare(b.driver_id);
    })
    .slice(0, limit);
}

export interface CompanyDebtRow {
  company_id: string;
  business_name: string;
  nit: string | null;
  pending_balance: number;
}

export interface PaginatedCompanyDebtResult<T extends CompanyDebtRow> {
  items: T[];
  totalCount: number;
  page: number;
  totalPages: number;
  startIndex: number;
  endIndex: number;
}

/**
 * Filters out zero balances, applies deterministic sorting (balance -> business_name -> company_id),
 * and paginates 10 companies per page.
 */
export function paginateCompanyDebtRanking<T extends CompanyDebtRow>(
  rows: T[],
  order: 'desc' | 'asc',
  requestedPage: number,
  pageSize: number = 10
): PaginatedCompanyDebtResult<T> {
  const nonZero = rows.filter((c) => c.pending_balance > 0.009);
  const sorted = [...nonZero].sort((a, b) => {
    const diff =
      order === 'desc'
        ? b.pending_balance - a.pending_balance
        : a.pending_balance - b.pending_balance;
    if (Math.abs(diff) > 0.0001) return diff;
    const nameCmp = a.business_name.localeCompare(b.business_name, 'es');
    if (nameCmp !== 0) return nameCmp;
    return a.company_id.localeCompare(b.company_id);
  });

  const totalCount = sorted.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const safePage = Math.min(Math.max(1, requestedPage), totalPages);
  const offset = (safePage - 1) * pageSize;
  const items = sorted.slice(offset, offset + pageSize);

  return {
    items,
    totalCount,
    page: safePage,
    totalPages,
    startIndex: totalCount === 0 ? 0 : offset + 1,
    endIndex: offset + items.length,
  };
}

export function getDaysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

/**
 * Computes exact YYYY-MM-DD bounds for weeks 1..5 of a month in America/La_Paz:
 * - W1: 1-7, W2: 8-14, W3: 15-21, W4: 22-28, W5: 29..lastDayOfMonth.
 * For non-leap Feb (28 days), week 5 returns hasDays = false.
 */
export function getMonthWeekDateRange(
  year: number,
  month: number,
  week: 1 | 2 | 3 | 4 | 5
): { startStr: string; endStr: string; hasDays: boolean } {
  const lastDay = getDaysInMonth(year, month);
  const mm = String(month).padStart(2, '0');
  const startDay = (week - 1) * 7 + 1;
  if (startDay > lastDay) {
    return { startStr: `${year}-${mm}-${String(lastDay).padStart(2, '0')}`, endStr: `${year}-${mm}-${String(lastDay).padStart(2, '0')}`, hasDays: false };
  }
  const endDay = week === 5 ? lastDay : Math.min(week * 7, lastDay);
  return {
    startStr: `${year}-${mm}-${String(startDay).padStart(2, '0')}`,
    endStr: `${year}-${mm}-${String(endDay).padStart(2, '0')}`,
    hasDays: true,
  };
}

export interface DriverReportKPIs {
  activeDrivers: number;
  totalRides: number;
  totalBilling: number;
  avgPerRide: number;
}

export function computeDriverReportKPIs(rows: DriverRankingRow[]): DriverReportKPIs {
  let activeDrivers = 0;
  let totalRides = 0;
  let totalBilling = 0;

  for (const r of rows) {
    if (r.total_rides > 0) activeDrivers += 1;
    totalRides += r.total_rides;
    totalBilling += r.gross_fare;
  }

  const roundedBilling = round2(totalBilling);
  return {
    activeDrivers,
    totalRides,
    totalBilling: roundedBilling,
    avgPerRide: totalRides > 0 ? round2(roundedBilling / totalRides) : 0,
  };
}

export interface DriverEvolutionPoint {
  key: string;
  label: string;
  tooltipLabel: string;
  total_rides: number;
  gross_fare: number;
}

/**
 * Paginates a Supabase/PostgREST query in batches via `.range(from, to)`,
 * deduplicating by `id` and failing atomically if any batch errors (never returning partial data).
 */
export async function fetchPaginatedRows<T extends { id: string }>(
  fetchBatch: (from: number, to: number) => Promise<{ data: T[] | null; error: { message: string } | null }>,
  batchSize: number = 1000
): Promise<{ data: T[] | null; error: Error | null }> {
  const seenIds = new Set<string>();
  const allRows: T[] = [];
  let from = 0;

  while (true) {
    const to = from + batchSize - 1;
    const { data, error } = await fetchBatch(from, to);

    if (error) {
      return { data: null, error: new Error(error.message) };
    }

    const batch = data || [];
    for (const row of batch) {
      if (!seenIds.has(row.id)) {
        seenIds.add(row.id);
        allRows.push(row);
      }
    }

    if (batch.length < batchSize) {
      break;
    }

    from += batchSize;
  }

  return { data: allRows, error: null };
}

export type DriverTableSortKey = 'rides' | 'billing' | 'avg';

export interface PaginatedDriverTableResult<T extends DriverRankingRow> {
  items: T[];
  totalCount: number;
  page: number;
  totalPages: number;
  startIndex: number;
  endIndex: number;
}

/**
 * Filters driver rows by name or movil number, sorts deterministically, and paginates (default 10/page).
 */
export function filterSortPaginateDriverRows<T extends DriverRankingRow>(
  rows: T[],
  searchQuery: string,
  sortKey: DriverTableSortKey,
  sortOrder: 'asc' | 'desc',
  requestedPage: number,
  pageSize: number = 10
): PaginatedDriverTableResult<T> {
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const numericQuery = normalizedQuery.replace(/^#/, '');

  const filtered = normalizedQuery
    ? rows.filter((r) => {
        const nameMatch = r.driver_name.toLowerCase().includes(normalizedQuery);
        const movilMatch = String(r.movil_number).includes(numericQuery);
        return nameMatch || movilMatch;
      })
    : [...rows];

  const dir = sortOrder === 'desc' ? -1 : 1;
  filtered.sort((a, b) => {
    const avgA = a.total_rides > 0 ? a.gross_fare / a.total_rides : 0;
    const avgB = b.total_rides > 0 ? b.gross_fare / b.total_rides : 0;
    let primary = 0;
    if (sortKey === 'rides') primary = a.total_rides - b.total_rides;
    else if (sortKey === 'billing') primary = a.gross_fare - b.gross_fare;
    else primary = avgA - avgB;

    if (Math.abs(primary) > 0.0001) return primary * dir;
    if (a.movil_number !== b.movil_number) return a.movil_number - b.movil_number;
    return a.driver_id.localeCompare(b.driver_id);
  });

  const totalCount = filtered.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const safePage = Math.min(Math.max(1, requestedPage), totalPages);
  const offset = (safePage - 1) * pageSize;
  const items = filtered.slice(offset, offset + pageSize);

  return {
    items,
    totalCount,
    page: safePage,
    totalPages,
    startIndex: totalCount === 0 ? 0 : offset + 1,
    endIndex: offset + items.length,
  };
}

/**
 * Builds temporal evolution for Driver Report using the exact same completed rides set
 * (requires `status === 'completed'`, `created_at`, and `driver_id`) without inventing future periods:
 * - weekly: daily
 * - monthly: weeks of the month (S1: 1-7, S2: 8-14, S3: 15-21, S4: 22-28, S5: 29..endOfMonth)
 * - annual: monthly
 * - custom: daily (<= 45 days) or monthly (> 45 days)
 */
export function buildDriverPerformanceEvolution(
  rides: (RideLike & { driver_id?: string | null })[],
  mode: 'weekly' | 'monthly' | 'annual' | 'custom',
  year: number,
  startDateStr: string,
  endDateStr: string,
  referenceDateStr: string = getLaPazDateString(new Date())
): DriverEvolutionPoint[] {
  const validRides = rides.filter(
    (r) => r.status === 'completed' && Boolean(r.created_at) && Boolean(r.driver_id)
  );

  if (mode === 'annual') {
    const monthly = buildMonthlyBillingEvolution(validRides, year, referenceDateStr);
    return monthly.map((m) => ({
      key: m.monthKey,
      label: m.label,
      tooltipLabel: `${m.label} ${year}`,
      total_rides: m.total_rides,
      gross_fare: m.total_amount,
    }));
  }

  if (mode === 'monthly') {
    const month = Number(startDateStr.slice(5, 7));
    if (!Number.isFinite(month) || month < 1 || month > 12) return [];

    const weeks: (1 | 2 | 3 | 4 | 5)[] = [1, 2, 3, 4, 5];
    const weekBuckets: {
      startStr: string;
      endStr: string;
      point: DriverEvolutionPoint;
    }[] = [];

    for (const w of weeks) {
      const bounds = getMonthWeekDateRange(year, month, w);
      if (!bounds.hasDays) continue;
      // Do not generate future weeks beyond referenceDateStr (America/La_Paz)
      if (bounds.startStr > referenceDateStr) continue;

      const startDay = Number(bounds.startStr.slice(8, 10));
      const endDay = Number(bounds.endStr.slice(8, 10));
      const daySpan = startDay === endDay ? `${startDay}` : `${startDay}–${endDay}`;

      weekBuckets.push({
        startStr: bounds.startStr,
        endStr: bounds.endStr,
        point: {
          key: `${year}-${String(month).padStart(2, '0')}-W${w}`,
          label: `S${w}`,
          tooltipLabel: `Semana ${w} (${daySpan} ${MONTH_LABELS[month - 1]} ${year})`,
          total_rides: 0,
          gross_fare: 0,
        },
      });
    }

    for (const r of validRides) {
      const dStr = getLaPazDateString(r.created_at!);
      const bucket = weekBuckets.find((b) => dStr >= b.startStr && dStr <= b.endStr);
      if (!bucket) continue;
      bucket.point.total_rides += 1;
      bucket.point.gross_fare = round2(bucket.point.gross_fare + Number(r.total_fare || 0));
    }

    return weekBuckets.map((b) => b.point);
  }

  // weekly & custom: clip end date to referenceDateStr so future periods are never generated
  const effectiveEndStr = endDateStr > referenceDateStr ? referenceDateStr : endDateStr;
  const cursor = new Date(`${startDateStr}T12:00:00.000-04:00`);
  const endD = new Date(`${effectiveEndStr}T12:00:00.000-04:00`);

  if (Number.isNaN(cursor.getTime()) || Number.isNaN(endD.getTime()) || cursor > endD) {
    return [];
  }

  // If custom range spans > 45 days, group by month YYYY-MM
  const diffDays = Math.round((endD.getTime() - cursor.getTime()) / (1000 * 60 * 60 * 24)) + 1;
  if (mode === 'custom' && diffDays > 45) {
    const map = new Map<string, DriverEvolutionPoint>();
    const mCursor = new Date(`${startDateStr.slice(0, 7)}-15T12:00:00.000-04:00`);
    const mEnd = new Date(`${effectiveEndStr.slice(0, 7)}-15T12:00:00.000-04:00`);
    while (mCursor <= mEnd) {
      const mKey = getLaPazMonthKey(mCursor);
      const mIdx = Number(mKey.slice(5, 7)) - 1;
      const label = `${MONTH_LABELS[mIdx]} ${mKey.slice(2, 4)}`;
      map.set(mKey, {
        key: mKey,
        label,
        tooltipLabel: `${MONTH_LABELS[mIdx]} ${mKey.slice(0, 4)}`,
        total_rides: 0,
        gross_fare: 0,
      });
      mCursor.setUTCMonth(mCursor.getUTCMonth() + 1);
    }
    for (const r of validRides) {
      const mKey = getLaPazMonthKey(r.created_at!);
      const pt = map.get(mKey);
      if (!pt) continue;
      pt.total_rides += 1;
      pt.gross_fare = round2(pt.gross_fare + Number(r.total_fare || 0));
    }
    return Array.from(map.values());
  }

  // Daily grouping (weekly or custom <= 45 days)
  const map = new Map<string, DriverEvolutionPoint>();
  while (cursor <= endD) {
    const dStr = getLaPazDateString(cursor);
    const shortLabel = dStr.slice(8, 10);
    map.set(dStr, {
      key: dStr,
      label: shortLabel,
      tooltipLabel: dStr,
      total_rides: 0,
      gross_fare: 0,
    });
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  for (const r of validRides) {
    const dStr = getLaPazDateString(r.created_at!);
    const pt = map.get(dStr);
    if (!pt) continue;
    pt.total_rides += 1;
    pt.gross_fare = round2(pt.gross_fare + Number(r.total_fare || 0));
  }

  return Array.from(map.values());
}

export type DriverEvolutionGranularity = 'daily' | 'weekly' | 'monthly';

function formatShortLaPazDate(dateStr: string): string {
  const day = dateStr.slice(8, 10);
  const mIdx = Number(dateStr.slice(5, 7)) - 1;
  const monthAbbr = MONTH_LABELS[mIdx] || dateStr.slice(5, 7);
  return `${day} ${monthAbbr}`;
}

/**
 * Builds Fleet Performance Evolution series strictly bounded to [startDateStr, endDateStr]
 * in America/La_Paz for an independent chart granularity (`daily` | `weekly` | `monthly`):
 * - Filters `status === 'completed'`, valid `created_at` inside [startDateStr, endDateStr], and non-null `driver_id`.
 * - Includes zero-activity buckets so no period looks missing.
 * - Never generates buckets outside [startDateStr, endDateStr].
 */
export function buildDriverEvolutionByGranularity(
  rides: (RideLike & { driver_id?: string | null })[],
  granularity: DriverEvolutionGranularity,
  startDateStr: string,
  endDateStr: string
): DriverEvolutionPoint[] {
  const startD = new Date(`${startDateStr}T12:00:00.000-04:00`);
  const endD = new Date(`${endDateStr}T12:00:00.000-04:00`);
  if (Number.isNaN(startD.getTime()) || Number.isNaN(endD.getTime()) || startD > endD) {
    return [];
  }

  const validRides = rides.filter((r) => {
    if (r.status !== 'completed' || !r.created_at || !r.driver_id) return false;
    const dStr = getLaPazDateString(r.created_at);
    return dStr >= startDateStr && dStr <= endDateStr;
  });

  if (granularity === 'daily') {
    const totalDays = Math.round((endD.getTime() - startD.getTime()) / (1000 * 60 * 60 * 24)) + 1;
    const multiMonth = startDateStr.slice(0, 7) !== endDateStr.slice(0, 7) || totalDays > 31;
    const map = new Map<string, DriverEvolutionPoint>();
    const cursor = new Date(startD.getTime());

    while (cursor <= endD) {
      const dStr = getLaPazDateString(cursor);
      const label = multiMonth ? `${dStr.slice(8, 10)}/${dStr.slice(5, 7)}` : dStr.slice(8, 10);
      map.set(dStr, {
        key: dStr,
        label,
        tooltipLabel: `${formatShortLaPazDate(dStr)} ${dStr.slice(0, 4)}`,
        total_rides: 0,
        gross_fare: 0,
      });
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }

    for (const r of validRides) {
      const dStr = getLaPazDateString(r.created_at!);
      const pt = map.get(dStr);
      if (!pt) continue;
      pt.total_rides += 1;
      pt.gross_fare = round2(pt.gross_fare + Number(r.total_fare || 0));
    }

    return Array.from(map.values());
  }

  if (granularity === 'weekly') {
    // Workweeks Monday–Saturday, Sundays excluded, week numbering resets each calendar month,
    // first/last weeks of each month can be partial, and clipped strictly to [startDateStr, endDateStr].
    const weekBuckets: { startStr: string; endStr: string; point: DriverEvolutionPoint }[] = [];
    const startMonthKey = startDateStr.slice(0, 7);
    const endMonthKey = endDateStr.slice(0, 7);
    const mCursor = new Date(`${startMonthKey}-15T12:00:00.000-04:00`);
    const mEnd = new Date(`${endMonthKey}-15T12:00:00.000-04:00`);

    while (mCursor <= mEnd) {
      const mKey = getLaPazMonthKey(mCursor);
      const mYear = Number(mKey.slice(0, 4));
      const mNum = Number(mKey.slice(5, 7));
      const mIdx = mNum - 1;
      const monthAbbr = MONTH_LABELS[mIdx];
      const lastDay = getDaysInMonth(mYear, mNum);

      let weekNumInMonth = 0;
      let day = 1;

      while (day <= lastDay) {
        const segStart = `${mKey}-${String(day).padStart(2, '0')}`;
        const dObj = new Date(`${segStart}T12:00:00.000-04:00`);
        const dow = dObj.getUTCDay(); // 0=Sun, 1=Mon .. 6=Sat

        if (dow === 0) {
          day += 1;
          continue;
        }

        const daysUntilSat = 6 - dow;
        const segEndDay = Math.min(lastDay, day + daysUntilSat);
        const segEnd = `${mKey}-${String(segEndDay).padStart(2, '0')}`;
        weekNumInMonth += 1;

        const effStart = segStart < startDateStr ? startDateStr : segStart;
        const effEnd = segEnd > endDateStr ? endDateStr : segEnd;

        if (effStart <= effEnd) {
          const sDay = effStart.slice(8, 10);
          const eDay = effEnd.slice(8, 10);
          const rangeLabel = effStart === effEnd ? `${sDay} ${monthAbbr}` : `${sDay}–${eDay} ${monthAbbr}`;

          weekBuckets.push({
            startStr: effStart,
            endStr: effEnd,
            point: {
              key: `${effStart}_${effEnd}`,
              label: rangeLabel,
              tooltipLabel: `S${weekNumInMonth} · ${rangeLabel} ${mYear}`,
              total_rides: 0,
              gross_fare: 0,
            },
          });
        }

        day = segEndDay + 1;
      }

      mCursor.setUTCMonth(mCursor.getUTCMonth() + 1);
    }

    for (const r of validRides) {
      const dStr = getLaPazDateString(r.created_at!);
      const bucket = weekBuckets.find((b) => dStr >= b.startStr && dStr <= b.endStr);
      if (!bucket) continue; // Excludes Sundays (dow === 0)
      bucket.point.total_rides += 1;
      bucket.point.gross_fare = round2(bucket.point.gross_fare + Number(r.total_fare || 0));
    }

    return weekBuckets.map((b) => b.point);
  }

  // monthly: calendar months overlapping [startDateStr, endDateStr]
  const startMonthKey = startDateStr.slice(0, 7);
  const endMonthKey = endDateStr.slice(0, 7);
  const mCursor = new Date(`${startMonthKey}-15T12:00:00.000-04:00`);
  const mEnd = new Date(`${endMonthKey}-15T12:00:00.000-04:00`);
  const map = new Map<string, DriverEvolutionPoint>();

  while (mCursor <= mEnd) {
    const mKey = getLaPazMonthKey(mCursor);
    const mYear = Number(mKey.slice(0, 4));
    const mNum = Number(mKey.slice(5, 7));
    const mIdx = mNum - 1;
    const mFirst = `${mKey}-01`;
    const mLast = `${mKey}-${String(getDaysInMonth(mYear, mNum)).padStart(2, '0')}`;
    const effStart = mFirst < startDateStr ? startDateStr : mFirst;
    const effEnd = mLast > endDateStr ? endDateStr : mLast;
    const isClipped = effStart !== mFirst || effEnd !== mLast;

    const label = `${MONTH_LABELS[mIdx]} ${mKey.slice(2, 4)}`;
    const tooltipLabel = isClipped
      ? `${MONTH_LABELS[mIdx]} ${mYear} (${effStart.slice(8, 10)}–${effEnd.slice(8, 10)})`
      : `${MONTH_LABELS[mIdx]} ${mYear}`;

    map.set(mKey, {
      key: mKey,
      label,
      tooltipLabel,
      total_rides: 0,
      gross_fare: 0,
    });
    mCursor.setUTCMonth(mCursor.getUTCMonth() + 1);
  }

  for (const r of validRides) {
    const mKey = getLaPazMonthKey(r.created_at!);
    const pt = map.get(mKey);
    if (!pt) continue;
    pt.total_rides += 1;
    pt.gross_fare = round2(pt.gross_fare + Number(r.total_fare || 0));
  }

  return Array.from(map.values());
}

/**
 * Computes clean Y-axis scale max and 5 tick values [max, 75%, 50%, 25%, 0].
 */
export function computeChartYAxisTicks(rawMax: number): { scaleMax: number; ticks: number[] } {
  if (rawMax <= 0) {
    return { scaleMax: 4, ticks: [4, 3, 2, 1, 0] };
  }
  const roughStep = rawMax / 4;
  const magnitude = Math.pow(10, Math.floor(Math.log10(roughStep)));
  const residual = roughStep / magnitude;
  let niceResidual = 1;
  if (residual > 5) niceResidual = 10;
  else if (residual > 2) niceResidual = 5;
  else if (residual > 1) niceResidual = 2;
  const step = Math.max(1, niceResidual * magnitude);
  const scaleMax = step * 4;
  return {
    scaleMax,
    ticks: [scaleMax, step * 3, step * 2, step, 0],
  };
}

export interface CompanyConsolidatedMetrics {
  subtotal_base: number;
  tax_breakdown: ReturnType<typeof calculateTaxSurcharge>;
  total_billed: number;
  total_payments: number;
  total_adjustments: number;
  raw_net_balance: number;
  pending_balance: number;
  credit_balance: number;
  cobranza_status: 'PAGADO' | 'PARCIALMENTE_PAGADO' | 'PENDIENTE';
  last_payment_date: string | null;
  movements_count: number;
}

export interface CorporateRideInput {
  id: string;
  ride_code?: string;
  ticket_code?: string;
  requester_person?: string | null;
  pickup_address?: string | null;
  destination_address?: string | null;
  movil_number?: number | string | null;
  total_fare: number | string | null;
  status?: string | null;
  payment_method?: string | null;
  effective_tax_mode?: CompanyTaxMode | null;
  created_at: string;
}

export interface CorporatePaymentInput {
  id: string;
  amount: number | string | null;
  applied_amount?: number | string | null;
  overpayment_amount?: number | string | null;
  payment_date: string;
  payment_method?: string | null;
  reference_number?: string | null;
  notes?: string | null;
  payment_status?: string | null;
}

export interface CorporateAdjustmentInput {
  id: string;
  amount: number | string | null;
  adjustment_type?: string | null;
  adjustment_status?: string | null;
  reason?: string | null;
  created_at: string;
}

export function getSignedAdjustmentAmount(a: Pick<CorporateAdjustmentInput, 'amount' | 'adjustment_type'>): number {
  const amt = Number(a.amount || 0);
  if (a.adjustment_type === 'charge_increase') return Math.abs(amt);
  if (a.adjustment_type === 'credit_discount') return -Math.abs(amt);
  return amt;
}

export function resolveRideTaxMode(
  rideTaxMode: CompanyTaxMode | string | null | undefined,
  fallbackTaxMode: CompanyTaxMode = 'SIN_FACTURA'
): CompanyTaxMode {
  const candidate = rideTaxMode || fallbackTaxMode || 'SIN_FACTURA';
  if (candidate === 'IVA_13' || candidate === 'EFECTIVA_14_94' || candidate === 'SIN_FACTURA') {
    return candidate;
  }
  return 'SIN_FACTURA';
}

export function taxRateForMode(taxMode: CompanyTaxMode): number {
  if (taxMode === 'IVA_13') return 0.13;
  if (taxMode === 'EFECTIVA_14_94') return 0.1494;
  return 0;
}

/**
 * Computes consolidated historical corporate account metrics.
 * Never depends on UI date filters.
 * `credit_balance` is ONLY > 0 when `raw_net_balance < 0` (real consolidated overpayment).
 */
export function computeCompanyConsolidatedMetrics(
  taxMode: CompanyTaxMode,
  ticketRides: Pick<CorporateRideInput, 'total_fare' | 'status' | 'payment_method' | 'effective_tax_mode'>[],
  payments: Pick<CorporatePaymentInput, 'amount' | 'payment_status' | 'payment_date'>[],
  adjustments: Pick<CorporateAdjustmentInput, 'amount' | 'adjustment_type' | 'adjustment_status'>[]
): CompanyConsolidatedMetrics {
  const baseByMode: Record<CompanyTaxMode, number> = {
    SIN_FACTURA: 0,
    IVA_13: 0,
    EFECTIVA_14_94: 0,
  };
  for (const r of ticketRides) {
    if (r.status && r.status !== 'completed') continue;
    if (r.payment_method && r.payment_method.toLowerCase() !== 'ticket') continue;
    const m = resolveRideTaxMode(r.effective_tax_mode, taxMode || 'SIN_FACTURA');
    baseByMode[m] += Number(r.total_fare || 0);
  }

  const subtotalBase = round2(baseByMode.SIN_FACTURA + baseByMode.IVA_13 + baseByMode.EFECTIVA_14_94);
  const sinTotal = round2(baseByMode.SIN_FACTURA);
  const ivaBase = round2(baseByMode.IVA_13);
  const ivaTax = round2(ivaBase * 0.13);
  const effBase = round2(baseByMode.EFECTIVA_14_94);
  const effTax = round2(effBase * 0.1494);
  const taxAmount = round2(ivaTax + effTax);
  const totalBilled = round2(sinTotal + ivaBase + ivaTax + effBase + effTax);

  const defaultBreakdown = calculateTaxSurcharge(subtotalBase, taxMode || 'SIN_FACTURA');
  const taxBreakdown = {
    ...defaultBreakdown,
    subtotal_base: subtotalBase,
    tax_amount: taxAmount,
    total_with_tax: totalBilled,
  };

  const validPayments = payments.filter((p) => !p.payment_status || p.payment_status !== 'voided');
  let paySum = 0;
  let lastPaymentDate: string | null = null;
  for (const p of validPayments) {
    paySum += Number(p.amount || 0);
    if (p.payment_date && (!lastPaymentDate || p.payment_date > lastPaymentDate)) {
      lastPaymentDate = p.payment_date;
    }
  }
  const totalPayments = round2(paySum);

  const validAdjustments = adjustments.filter((a) => !a.adjustment_status || a.adjustment_status !== 'voided');
  let adjSum = 0;
  for (const a of validAdjustments) {
    adjSum += getSignedAdjustmentAmount(a);
  }
  const totalAdjustments = round2(adjSum);

  const rawNetBalance = round2(totalBilled - totalPayments + totalAdjustments);
  const pendingBalance = rawNetBalance > 0 ? rawNetBalance : 0;
  const creditBalance = rawNetBalance < 0 ? round2(Math.abs(rawNetBalance)) : 0;

  let cobranzaStatus: 'PAGADO' | 'PARCIALMENTE_PAGADO' | 'PENDIENTE' = 'PENDIENTE';
  if (rawNetBalance <= 0.009) cobranzaStatus = 'PAGADO';
  else if (totalPayments > 0 || totalAdjustments < 0) cobranzaStatus = 'PARCIALMENTE_PAGADO';

  return {
    subtotal_base: subtotalBase,
    tax_breakdown: taxBreakdown,
    total_billed: totalBilled,
    total_payments: totalPayments,
    total_adjustments: totalAdjustments,
    raw_net_balance: rawNetBalance,
    pending_balance: pendingBalance,
    credit_balance: creditBalance,
    cobranza_status: cobranzaStatus,
    last_payment_date: lastPaymentDate,
    movements_count: validPayments.length + validAdjustments.length,
  };
}

export interface BilledChargeDetailItem {
  ride_id: string;
  ticket_code: string;
  date: string;
  movil_number: string;
  origin: string;
  destination: string;
  base_amount: number;
  tax_amount: number;
  total_with_tax: number;
  allocated_base: number;
  payment_status: 'PAGADO' | 'PARCIAL' | 'PENDIENTE';
}

export interface ReceivedPaymentDetailItem {
  id: string;
  date: string;
  receipt_code: string;
  amount: number;
  payment_method: string;
  reference_number: string | null;
  applied_amount: number;
  unapplied_amount: number;
  notes: string | null;
}

export interface PendingDebtDetailItem {
  ride_id: string;
  ticket_code: string;
  date: string;
  original_with_tax: number;
  applied_amount: number;
  pending_amount: number;
}

export interface CompanyIndicatorDetails {
  billed_charges: BilledChargeDetailItem[];
  received_payments: ReceivedPaymentDetailItem[];
  pending_debt_items: PendingDebtDetailItem[];
  tickets_pending_sum: number;
  applicable_adjustments: number;
  unallocated_payment_offset: number;
}

/**
 * Builds reconciled drill-down details for the 3 interactive corporate summary cards.
 */
export function buildCompanyIndicatorDetails(
  taxMode: CompanyTaxMode,
  ticketRides: CorporateRideInput[],
  payments: CorporatePaymentInput[],
  adjustments: CorporateAdjustmentInput[],
  allocations: { ride_id: string; payment_id: string; amount_applied: number | string }[]
): CompanyIndicatorDetails {
  const metrics = computeCompanyConsolidatedMetrics(taxMode, ticketRides, payments, adjustments);

  const validPaymentIds = new Set(
    payments.filter((p) => !p.payment_status || p.payment_status !== 'voided').map((p) => p.id)
  );

  const allocByRide = new Map<string, number>();
  for (const al of allocations) {
    if (!validPaymentIds.has(al.payment_id)) continue;
    allocByRide.set(al.ride_id, round2((allocByRide.get(al.ride_id) || 0) + Number(al.amount_applied || 0)));
  }

  const completedRides = [...ticketRides]
    .filter((r) => (!r.status || r.status === 'completed') && (!r.payment_method || r.payment_method.toLowerCase() === 'ticket'))
    .sort((a, b) => {
      const tDiff = new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
      if (tDiff !== 0) return tDiff;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });

  const accByMode: Record<CompanyTaxMode, { runningBase: number; runningWithTax: number }> = {
    SIN_FACTURA: { runningBase: 0, runningWithTax: 0 },
    IVA_13: { runningBase: 0, runningWithTax: 0 },
    EFECTIVA_14_94: { runningBase: 0, runningWithTax: 0 },
  };
  const billedCharges: BilledChargeDetailItem[] = completedRides.map((r) => {
    const baseAmount = round2(Number(r.total_fare || 0));
    const mode = resolveRideTaxMode(r.effective_tax_mode, taxMode);
    const rate = taxRateForMode(mode);
    const acc = accByMode[mode];
    acc.runningBase = round2(acc.runningBase + baseAmount);
    const targetCumWithTax = round2(acc.runningBase + round2(acc.runningBase * rate));
    const totalWithTax = Math.max(0, round2(targetCumWithTax - acc.runningWithTax));
    const taxAmount = round2(totalWithTax - baseAmount);
    acc.runningWithTax = round2(acc.runningWithTax + totalWithTax);

    const allocatedBase = allocByRide.get(r.id) || 0;
    let paymentStatus: 'PAGADO' | 'PARCIAL' | 'PENDIENTE' = 'PENDIENTE';
    if (allocatedBase >= totalWithTax - 0.009) paymentStatus = 'PAGADO';
    else if (allocatedBase > 0.009) paymentStatus = 'PARCIAL';

    return {
      ride_id: r.id,
      ticket_code: r.ticket_code || r.ride_code || r.id.slice(0, 8),
      date: r.created_at,
      movil_number: r.movil_number ? `#${r.movil_number}` : '—',
      origin: (r.pickup_address || '').trim() || 'No registrado',
      destination: (r.destination_address || '').trim() || 'No registrado',
      base_amount: baseAmount,
      tax_amount: taxAmount,
      total_with_tax: totalWithTax,
      allocated_base: allocatedBase,
      payment_status: paymentStatus,
    };
  });

  const validPayments = payments
    .filter((p) => !p.payment_status || p.payment_status !== 'voided')
    .sort((a, b) => new Date(b.payment_date).getTime() - new Date(a.payment_date).getTime());

  const receivedPayments: ReceivedPaymentDetailItem[] = validPayments.map((p) => {
    const amount = round2(Number(p.amount || 0));
    const applied = p.applied_amount !== undefined && p.applied_amount !== null ? round2(Number(p.applied_amount)) : amount;
    const unapplied =
      p.overpayment_amount !== undefined && p.overpayment_amount !== null
        ? round2(Number(p.overpayment_amount))
        : round2(Math.max(0, amount - applied));

    return {
      id: p.id,
      date: p.payment_date,
      receipt_code: `PAGO-${p.id.slice(0, 6).toUpperCase()}`,
      amount,
      payment_method: p.payment_method || 'Transferencia',
      reference_number: p.reference_number || null,
      applied_amount: applied,
      unapplied_amount: unapplied,
      notes: p.notes || null,
    };
  });

  // Pending debt items: exclude fully paid tickets (allocated_base >= base_amount)
  const pendingDebtItems: PendingDebtDetailItem[] = [];
  let ticketsPendingSum = 0;

  for (const item of billedCharges) {
    if (item.payment_status === 'PAGADO') continue;
    const pendingAmount = round2(Math.max(0, item.total_with_tax - item.allocated_base));
    if (pendingAmount <= 0.009) continue;

    pendingDebtItems.push({
      ride_id: item.ride_id,
      ticket_code: item.ticket_code,
      date: item.date,
      original_with_tax: item.total_with_tax,
      applied_amount: item.allocated_base,
      pending_amount: pendingAmount,
    });
    ticketsPendingSum = round2(ticketsPendingSum + pendingAmount);
  }

  const totalOffset = round2(metrics.pending_balance - ticketsPendingSum);
  const unallocatedPaymentOffset = round2(totalOffset - metrics.total_adjustments);

  return {
    billed_charges: billedCharges,
    received_payments: receivedPayments,
    pending_debt_items: pendingDebtItems,
    tickets_pending_sum: ticketsPendingSum,
    applicable_adjustments: metrics.total_adjustments,
    unallocated_payment_offset: unallocatedPaymentOffset,
  };
}

export interface StatementPeriodReconciliation {
  opening_balance: number;
  period_charges_base: number;
  period_charges_tax: number;
  period_charges_total: number;
  period_adjustments: number;
  period_payments: number;
  closing_balance: number;
  final_pending_debt: number;
  credit_balance: number;
}

/**
 * Reconciles corporate statement PDF for any period:
 *   opening_balance + period_charges_total + period_adjustments - period_payments === closing_balance
 * where closing_balance matches consolidated debt up to endIso (or all history if omitted).
 */
export function computeCorporateStatementReconciliation(
  taxMode: CompanyTaxMode,
  ticketRides: CorporateRideInput[],
  payments: CorporatePaymentInput[],
  adjustments: CorporateAdjustmentInput[],
  startIso?: string,
  endIso?: string
): StatementPeriodReconciliation {
  const startMs = startIso ? new Date(startIso).getTime() : null;
  const endMs = endIso ? new Date(endIso).getTime() : null;

  let preBase = 0;
  let periodBase = 0;
  for (const r of ticketRides) {
    if (r.status && r.status !== 'completed') continue;
    if (r.payment_method && r.payment_method.toLowerCase() !== 'ticket') continue;
    const tMs = new Date(r.created_at).getTime();
    if (endMs !== null && tMs > endMs) continue;
    const fare = Number(r.total_fare || 0);
    if (startMs !== null && tMs < startMs) preBase += fare;
    else periodBase += fare;
  }

  const openingTax = calculateTaxSurcharge(round2(preBase), taxMode || 'SIN_FACTURA');
  const upToEndTax = calculateTaxSurcharge(round2(preBase + periodBase), taxMode || 'SIN_FACTURA');
  const periodChargesTotal = round2(upToEndTax.total_with_tax - openingTax.total_with_tax);
  const periodChargesTax = round2(upToEndTax.tax_amount - openingTax.tax_amount);
  const periodChargesBase = round2(periodBase);

  let prePayments = 0;
  let periodPayments = 0;
  for (const p of payments) {
    if (p.payment_status === 'voided') continue;
    const tMs = new Date(p.payment_date).getTime();
    if (endMs !== null && tMs > endMs) continue;
    const amt = Number(p.amount || 0);
    if (startMs !== null && tMs < startMs) prePayments += amt;
    else periodPayments += amt;
  }

  let preAdjustments = 0;
  let periodAdjustments = 0;
  for (const a of adjustments) {
    if (a.adjustment_status === 'voided') continue;
    const tMs = new Date(a.created_at).getTime();
    if (endMs !== null && tMs > endMs) continue;
    const amt = getSignedAdjustmentAmount(a);
    if (startMs !== null && tMs < startMs) preAdjustments += amt;
    else periodAdjustments += amt;
  }

  const openingBalance = round2(openingTax.total_with_tax - round2(prePayments) + round2(preAdjustments));
  const roundedPeriodPay = round2(periodPayments);
  const roundedPeriodAdj = round2(periodAdjustments);
  const closingBalance = round2(openingBalance + periodChargesTotal + roundedPeriodAdj - roundedPeriodPay);

  return {
    opening_balance: openingBalance,
    period_charges_base: periodChargesBase,
    period_charges_tax: periodChargesTax,
    period_charges_total: periodChargesTotal,
    period_adjustments: roundedPeriodAdj,
    period_payments: roundedPeriodPay,
    closing_balance: closingBalance,
    final_pending_debt: closingBalance > 0 ? closingBalance : 0,
    credit_balance: closingBalance < 0 ? round2(Math.abs(closingBalance)) : 0,
  };
}

export type ReassignmentPeriodPreset =
  | 'today'
  | 'week'
  | 'month'
  | 'quarter'
  | 'semester'
  | 'year'
  | 'custom'
  | 'all';

/**
 * Resolves startIso/endIso in America/La_Paz for the Reassignments period selector.
 * For `'all'`, returns undefined bounds so all historical records are fetched.
 * For `'custom'`, validates that startDate <= endDate.
 */
export function resolveReassignmentsPeriodBounds(
  preset: ReassignmentPeriodPreset,
  customStart?: string,
  customEnd?: string,
  referenceDateStr: string = getLaPazDateString(new Date())
): {
  startStr?: string;
  endStr?: string;
  startIso?: string;
  endIso?: string;
  error?: string;
} {
  if (preset === 'all') {
    return {};
  }

  let startStr: string;
  let endStr: string;

  if (preset === 'today') {
    startStr = referenceDateStr;
    endStr = referenceDateStr;
  } else if (preset === 'week') {
    const refD = new Date(`${referenceDateStr}T12:00:00.000-04:00`);
    const dow = refD.getUTCDay(); // 0=Sun, 1=Mon..6=Sat
    const diffToMon = dow === 0 ? -6 : 1 - dow;
    const monD = new Date(refD.getTime());
    monD.setUTCDate(monD.getUTCDate() + diffToMon);
    const sunD = new Date(monD.getTime());
    sunD.setUTCDate(sunD.getUTCDate() + 6);
    startStr = getLaPazDateString(monD);
    endStr = getLaPazDateString(sunD);
  } else if (preset === 'custom') {
    if (!customStart || !customEnd) {
      return { error: 'Debe seleccionar fecha inicial y fecha final.' };
    }
    if (customStart > customEnd) {
      return { error: 'La fecha inicial no puede ser posterior a la fecha final.' };
    }
    startStr = customStart;
    endStr = customEnd;
  } else {
    const bounds = getLaPazPeriodDateStrings(referenceDateStr, preset);
    startStr = bounds.startStr;
    endStr = bounds.endStr;
  }

  const { startIso, endIso } = getLaPazDayBoundsIso(startStr, endStr);
  return { startStr, endStr, startIso, endIso };
}

export type GlobalClosingLifecycleStatus = 'pending' | 'draft' | 'validated' | 'closed' | 'reopened';

export interface PeriodClosingDriverBalanceSummary {
  driver_id: string;
  opening_payable: number;
  opening_receivable: number;
  period_driver_share_80: number;
  period_cash_retained: number;
  period_qr_retained: number;
  period_bonuses: number;
  period_discounts: number;
  period_settlements_paid: number;
  period_renditions_received: number;
  period_void_adjustments: number;
  period_reserve_advances: number;
  period_reserve_recoveries: number;
  period_reserve_recoveries_direct: number;
  closing_payable: number;
  closing_receivable: number;
}

export interface GlobalClosingSnapshotSummary {
  gross_facturacion: number;
  driver_payout_80: number;
  central_commission_20: number;
  cash_facturacion: number;
  qr_facturacion: number;
  ticket_facturacion: number;
  period_corporate_tax?: number;
  period_corporate_payments: number;
  period_corporate_adjustments?: number;
  unreconciled_overpayments?: number;
  paid_settlements_amount: number;
  renditions_received_amount?: number;
  void_reversals_amount?: number;
  opening_receivables?: number;
  closing_receivables?: number;
  opening_drivers_payable?: number;
  closing_drivers_payable?: number;
  opening_drivers_receivable?: number;
  closing_drivers_receivable?: number;
  opening_reserve_balance?: number | null;
  reserve_contributions?: number | null;
  reserve_advances?: number | null;
  reserve_recoveries?: number | null;
  closing_reserve_balance?: number | null;
  reserve_fund_integration_status?: 'UNINTEGRATED' | 'PARTIAL' | 'INTEGRATED';
  snapshot_sha256?: string | null;
}

export interface AnnualDivergenceDetail {
  period_month: number;
  snapshot_version: number;
  current_version: number | null;
  current_status: string | null;
}

export interface MonthlyClosingRecordLike {
  id: string;
  closing_code: string;
  closing_type?: 'monthly' | 'annual';
  period_year: number;
  period_month: number; // 1..12 for monthly, 0 for annual
  version: number;
  status: Exclude<GlobalClosingLifecycleStatus, 'pending'>;
  parent_closing_id?: string | null;
  prepared_at?: string | null;
  validated_at?: string | null;
  invalidated_at?: string | null;
  invalidation_reason?: string | null;
  reopen_reason?: string | null;
  reopened_by_name?: string | null;
  reopened_at?: string | null;
  closed_at?: string | null;
  closed_by_name?: string | null;
  observations?: string | null;
  candidate_snapshot_sha256?: string | null;
  reserve_fund_integration_status?: 'UNINTEGRATED' | 'PARTIAL' | 'INTEGRATED';
  has_unknown_void_dates?: boolean;
  snapshot_summary?: GlobalClosingSnapshotSummary | null;
  driver_balances?: PeriodClosingDriverBalanceSummary[];
  reconciliation_report?: Record<string, unknown> | null;
  source_month_version_keys?: string[];
  annual_divergences?: AnnualDivergenceDetail[];
}

export interface MonthlyClosingBounds {
  monthKey: string;
  periodYear: number;
  periodMonth: number;
  periodStartIso: string; // Explicit TIMESTAMPTZ [start
  periodEndIso: string;   // Explicit TIMESTAMPTZ end)
  displayRangeLabel: string;
  semiOpenLabel: string;
}

/**
 * Builds explicit semi-open [period_start, period_end) TIMESTAMPTZ bounds in America/La_Paz (-04:00).
 * Never relies on session timezone implicit conversions.
 */
export function getLaPazMonthlyClosingBounds(year: number, month: number): MonthlyClosingBounds {
  const mm = String(month).padStart(2, '0');
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const nextMm = String(nextMonth).padStart(2, '0');
  const lastDay = String(getDaysInMonth(year, month)).padStart(2, '0');

  const startLocal = `${year}-${mm}-01T00:00:00.000-04:00`;
  const endLocal = `${nextYear}-${nextMm}-01T00:00:00.000-04:00`;

  return {
    monthKey: `${year}-${mm}`,
    periodYear: year,
    periodMonth: month,
    periodStartIso: new Date(startLocal).toISOString(),
    periodEndIso: new Date(endLocal).toISOString(),
    displayRangeLabel: `01/${mm}/${year} – ${lastDay}/${mm}/${year}`,
    semiOpenLabel: `[${year}-${mm}-01, ${nextYear}-${nextMm}-01)`,
  };
}

function addMonthsKey(monthKey: string, delta: number): string {
  const y = Number(monthKey.slice(0, 4));
  const m = Number(monthKey.slice(5, 7));
  const total = y * 12 + (m - 1) + delta;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return `${ny}-${String(nm).padStart(2, '0')}`;
}

export interface MonthlyClosingEligibility {
  bounds: MonthlyClosingBounds;
  lifecycleStatus: GlobalClosingLifecycleStatus;
  canPrepare: boolean;
  canValidate: boolean;
  canExecute: boolean;
  canReopen: boolean;
  ineligibleReason: string | null;
  activeOrLatestVersion: MonthlyClosingRecordLike | null;
  parentReopenedVersion: MonthlyClosingRecordLike | null;
  previousMonthClosing: MonthlyClosingRecordLike | null;
  nextEligibleMonthKey: string | null;
}

/**
 * Evaluates strict monthly closing eligibility, chronological continuity from explicit `openingMonthKey`,
 * and version lifecycle without allowing partial, current, future, or skipped months.
 */
export function evaluateMonthlyClosingEligibility(
  year: number,
  month: number,
  closings: MonthlyClosingRecordLike[],
  openingMonthKey: string,
  now: Date = new Date()
): MonthlyClosingEligibility {
  const monthlyClosings = closings.filter((c) => !c.closing_type || c.closing_type === 'monthly');
  const bounds = getLaPazMonthlyClosingBounds(year, month);
  const targetKey = bounds.monthKey;

  const versionsForMonth = monthlyClosings
    .filter((c) => c.period_year === year && c.period_month === month)
    .sort((a, b) => b.version - a.version);

  const latestVersion = versionsForMonth[0] || null;
  const closedVersion = versionsForMonth.find((v) => v.status === 'closed') || null;
  const reopenedVersion = versionsForMonth.find((v) => v.status === 'reopened') || null;

  const prevMonthKey = addMonthsKey(targetKey, -1);
  const prevY = Number(prevMonthKey.slice(0, 4));
  const prevM = Number(prevMonthKey.slice(5, 7));
  const previousMonthClosing =
    monthlyClosings
      .filter((c) => c.period_year === prevY && c.period_month === prevM && c.status === 'closed')
      .sort((a, b) => b.version - a.version)[0] || null;

  // Determine first pending month from explicit openingMonthKey
  let cursorKey = openingMonthKey;
  let nextEligibleMonthKey: string | null = null;
  for (let i = 0; i < 120; i++) {
    const cy = Number(cursorKey.slice(0, 4));
    const cm = Number(cursorKey.slice(5, 7));
    const cBounds = getLaPazMonthlyClosingBounds(cy, cm);
    if (now.getTime() < new Date(cBounds.periodEndIso).getTime()) {
      break; // Current/future month not yet completed
    }
    const isClosed = monthlyClosings.some(
      (c) => c.period_year === cy && c.period_month === cm && c.status === 'closed'
    );
    if (!isClosed) {
      nextEligibleMonthKey = cursorKey;
      break;
    }
    cursorKey = addMonthsKey(cursorKey, 1);
  }

  // 1. Before explicit opening month
  if (targetKey < openingMonthKey) {
    return {
      bounds,
      lifecycleStatus: closedVersion ? 'closed' : latestVersion ? latestVersion.status : 'pending',
      canPrepare: false,
      canValidate: false,
      canExecute: false,
      canReopen: Boolean(closedVersion),
      ineligibleReason: `Período anterior al mes de apertura operativa explícito (${openingMonthKey}).`,
      activeOrLatestVersion: latestVersion,
      parentReopenedVersion: reopenedVersion,
      previousMonthClosing,
      nextEligibleMonthKey,
    };
  }

  // 2. Current (in-progress) or future month
  if (now.getTime() < new Date(bounds.periodEndIso).getTime()) {
    const nextY = month === 12 ? year + 1 : year;
    const nextM = String(month === 12 ? 1 : month + 1).padStart(2, '0');
    return {
      bounds,
      lifecycleStatus: 'pending',
      canPrepare: false,
      canValidate: false,
      canExecute: false,
      canReopen: false,
      ineligibleReason: `Período en curso o futuro: disponible para cierre oficial a partir del 01/${nextM}/${nextY} 00:00 (America/La_Paz).`,
      activeOrLatestVersion: null,
      parentReopenedVersion: null,
      previousMonthClosing,
      nextEligibleMonthKey,
    };
  }

  // 3. Already has an active official closed version
  if (closedVersion) {
    return {
      bounds,
      lifecycleStatus: 'closed',
      canPrepare: false,
      canValidate: false,
      canExecute: false,
      canReopen: true,
      ineligibleReason: `Ya existe un cierre oficial vigente (${closedVersion.closing_code}). Solo SUPERADMIN puede reabrirlo.`,
      activeOrLatestVersion: closedVersion,
      parentReopenedVersion: reopenedVersion,
      previousMonthClosing,
      nextEligibleMonthKey,
    };
  }

  // 4. Has draft or validated version in progress
  if (latestVersion && (latestVersion.status === 'draft' || latestVersion.status === 'validated')) {
    return {
      bounds,
      lifecycleStatus: latestVersion.status,
      canPrepare: false,
      canValidate: latestVersion.status === 'draft',
      canExecute: latestVersion.status === 'validated',
      canReopen: false,
      ineligibleReason: null,
      activeOrLatestVersion: latestVersion,
      parentReopenedVersion: reopenedVersion,
      previousMonthClosing,
      nextEligibleMonthKey,
    };
  }

  // 5. Reopened version awaiting V(N+1)
  if (reopenedVersion) {
    return {
      bounds,
      lifecycleStatus: 'reopened',
      canPrepare: true,
      canValidate: false,
      canExecute: false,
      canReopen: false,
      ineligibleReason: null,
      activeOrLatestVersion: reopenedVersion,
      parentReopenedVersion: reopenedVersion,
      previousMonthClosing,
      nextEligibleMonthKey,
    };
  }

  // 6. Pending month: must match first pending month (strict chronological continuity)
  if (nextEligibleMonthKey && targetKey > nextEligibleMonthKey) {
    return {
      bounds,
      lifecycleStatus: 'pending',
      canPrepare: false,
      canValidate: false,
      canExecute: false,
      canReopen: false,
      ineligibleReason: `Continuidad cronológica requerida: debe cerrar primero el período ${nextEligibleMonthKey} antes de cerrar ${targetKey}.`,
      activeOrLatestVersion: null,
      parentReopenedVersion: null,
      previousMonthClosing,
      nextEligibleMonthKey,
    };
  }

  return {
    bounds,
    lifecycleStatus: 'pending',
    canPrepare: true,
    canValidate: false,
    canExecute: false,
    canReopen: false,
    ineligibleReason: null,
    activeOrLatestVersion: null,
    parentReopenedVersion: null,
    previousMonthClosing,
    nextEligibleMonthKey,
  };
}

export interface ReserveFundRoleCapabilities {
  canView: boolean;
  canContribute: boolean;
  canAdvance: boolean;
  canRecover: boolean;
}

export interface GlobalClosingRoleCapabilities {
  canView: boolean;
  canPrepare: boolean;
  canInvalidate: boolean;
  canExecute: boolean;
  canDownload: boolean;
  canReopen: boolean;
  reserveFund: ReserveFundRoleCapabilities;
}

/**
 * Resolves effective role capabilities for Cierre Global & Reserve Fund.
 * Only SUPERADMIN can reopen a closed period; SUPERVISOR is gated by `global_closing.edit`
 * and explicit `reserve_fund.*` keys without automatic assignment.
 */
export function resolveGlobalClosingRoleCapabilities(
  role: string | null | undefined,
  grantedKeys: string[] = []
): GlobalClosingRoleCapabilities {
  if (role === 'SUPERADMIN') {
    return {
      canView: true,
      canPrepare: true,
      canInvalidate: true,
      canExecute: true,
      canDownload: true,
      canReopen: true,
      reserveFund: { canView: true, canContribute: true, canAdvance: true, canRecover: true },
    };
  }
  if (role === 'ADMIN') {
    return {
      canView: true,
      canPrepare: true,
      canInvalidate: true,
      canExecute: true,
      canDownload: true,
      canReopen: false,
      reserveFund: { canView: true, canContribute: true, canAdvance: true, canRecover: true },
    };
  }
  if (role === 'SUPERVISOR') {
    const keys = new Set(grantedKeys);
    const masterOn = keys.has('global_closing.edit');
    const canPrepare = masterOn && keys.has('global_closing.prepare');
    const canExecute = masterOn && keys.has('global_closing.execute');
    return {
      canView: masterOn && keys.has('global_closing.view'),
      canPrepare,
      canInvalidate: masterOn && (canPrepare || canExecute),
      canExecute,
      canDownload: masterOn && keys.has('global_closing.download'),
      canReopen: false,
      reserveFund: {
        canView: keys.has('reserve_fund.view'),
        canContribute: keys.has('reserve_fund.contribution.create'),
        canAdvance: keys.has('reserve_fund.advance.create'),
        canRecover: keys.has('reserve_fund.recovery.create'),
      },
    };
  }
  return {
    canView: false,
    canPrepare: false,
    canInvalidate: false,
    canExecute: false,
    canDownload: false,
    canReopen: false,
    reserveFund: { canView: false, canContribute: false, canAdvance: false, canRecover: false },
  };
}

/**
 * Formats reserve fund monetary values without ever displaying NULL/UNINTEGRATED as Bs. 0.00.
 */
export function formatReserveFundValue(
  value: number | null | undefined,
  integrationStatus?: 'UNINTEGRATED' | 'PARTIAL' | 'INTEGRATED'
): string {
  if (value === null || value === undefined || integrationStatus === 'UNINTEGRATED') {
    return 'No conciliado (integración pendiente)';
  }
  return `Bs. ${round2(value).toLocaleString('es-BO', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export interface AnnualClosingEligibility {
  year: number;
  closedMonthsCount: number;
  expectedMonthsInYear: number;
  isPartialOpeningYear: boolean;
  partialStartMonth: number | null;
  canExecuteOfficialAnnual: boolean;
  needsAnnualReview: boolean;
  annualStatus: GlobalClosingLifecycleStatus;
  activeOrLatestAnnualVersion: MonthlyClosingRecordLike | null;
  consolidatedSummary: GlobalClosingSnapshotSummary;
  sourceMonthVersionKeys: string[];
  reason: string;
}

/**
 * Consolidates official monthly snapshots for a calendar year (Jan..Dec) without recalculating
 * raw rides/payments or double-counting balances. Requires 12/12 closed months for official closing.
 */
export function evaluateAnnualClosingEligibility(
  year: number,
  closings: MonthlyClosingRecordLike[],
  openingMonthKey: string
): AnnualClosingEligibility {
  const openingYear = Number(openingMonthKey.slice(0, 4));
  const openingMonth = Number(openingMonthKey.slice(5, 7));
  const isPartialOpeningYear = openingYear === year && openingMonth > 1;
  const partialStartMonth = isPartialOpeningYear ? openingMonth : null;
  const expectedMonthsInYear = isPartialOpeningYear ? 13 - openingMonth : 12;

  const monthlyOfficialByMonth: MonthlyClosingRecordLike[] = [];
  for (let m = 1; m <= 12; m++) {
    const official = closings
      .filter(
        (c) =>
          (!c.closing_type || c.closing_type === 'monthly') &&
          c.period_year === year &&
          c.period_month === m &&
          c.status === 'closed'
      )
      .sort((a, b) => b.version - a.version)[0];
    if (official) monthlyOfficialByMonth.push(official);
  }

  const closedMonthsCount = monthlyOfficialByMonth.length;
  const sourceMonthVersionKeys = monthlyOfficialByMonth.map(
    (m) => `${m.period_year}-${String(m.period_month).padStart(2, '0')}:V${m.version}`
  );

  // Consolidate flow totals from monthly snapshots; point-in-time balances use first opening / last closing
  const sortedMonths = [...monthlyOfficialByMonth].sort((a, b) => a.period_month - b.period_month);
  const allReserveIntegrated =
    sortedMonths.length === 12 &&
    sortedMonths.every(
      (m) =>
        m.snapshot_summary?.reserve_fund_integration_status === 'INTEGRATED' &&
        m.snapshot_summary?.opening_reserve_balance !== null &&
        m.snapshot_summary?.opening_reserve_balance !== undefined &&
        m.snapshot_summary?.closing_reserve_balance !== null &&
        m.snapshot_summary?.closing_reserve_balance !== undefined
    );

  const consolidatedSummary: GlobalClosingSnapshotSummary = {
    gross_facturacion: 0,
    driver_payout_80: 0,
    central_commission_20: 0,
    cash_facturacion: 0,
    qr_facturacion: 0,
    ticket_facturacion: 0,
    period_corporate_tax: 0,
    period_corporate_payments: 0,
    period_corporate_adjustments: 0,
    unreconciled_overpayments: sortedMonths[sortedMonths.length - 1]?.snapshot_summary?.unreconciled_overpayments ?? 0,
    paid_settlements_amount: 0,
    renditions_received_amount: 0,
    void_reversals_amount: 0,
    opening_receivables: sortedMonths[0]?.snapshot_summary?.opening_receivables ?? 0,
    closing_receivables: sortedMonths[sortedMonths.length - 1]?.snapshot_summary?.closing_receivables ?? 0,
    opening_drivers_payable: sortedMonths[0]?.snapshot_summary?.opening_drivers_payable ?? 0,
    closing_drivers_payable: sortedMonths[sortedMonths.length - 1]?.snapshot_summary?.closing_drivers_payable ?? 0,
    opening_drivers_receivable: sortedMonths[0]?.snapshot_summary?.opening_drivers_receivable ?? 0,
    closing_drivers_receivable:
      sortedMonths[sortedMonths.length - 1]?.snapshot_summary?.closing_drivers_receivable ?? 0,
    opening_reserve_balance: allReserveIntegrated
      ? (sortedMonths[0]?.snapshot_summary?.opening_reserve_balance ?? null)
      : null,
    reserve_contributions: allReserveIntegrated ? 0 : null,
    reserve_advances: allReserveIntegrated ? 0 : null,
    reserve_recoveries: allReserveIntegrated ? 0 : null,
    closing_reserve_balance: allReserveIntegrated
      ? (sortedMonths[sortedMonths.length - 1]?.snapshot_summary?.closing_reserve_balance ?? null)
      : null,
    reserve_fund_integration_status: allReserveIntegrated ? 'INTEGRATED' : 'UNINTEGRATED',
  };

  for (const m of sortedMonths) {
    const s = m.snapshot_summary;
    if (!s) continue;
    consolidatedSummary.gross_facturacion = round2(consolidatedSummary.gross_facturacion + s.gross_facturacion);
    consolidatedSummary.driver_payout_80 = round2(consolidatedSummary.driver_payout_80 + s.driver_payout_80);
    consolidatedSummary.central_commission_20 = round2(consolidatedSummary.central_commission_20 + s.central_commission_20);
    consolidatedSummary.cash_facturacion = round2(consolidatedSummary.cash_facturacion + s.cash_facturacion);
    consolidatedSummary.qr_facturacion = round2(consolidatedSummary.qr_facturacion + s.qr_facturacion);
    consolidatedSummary.ticket_facturacion = round2(consolidatedSummary.ticket_facturacion + s.ticket_facturacion);
    consolidatedSummary.period_corporate_tax = round2(
      (consolidatedSummary.period_corporate_tax || 0) + (s.period_corporate_tax || 0)
    );
    consolidatedSummary.period_corporate_payments = round2(
      consolidatedSummary.period_corporate_payments + s.period_corporate_payments
    );
    consolidatedSummary.period_corporate_adjustments = round2(
      (consolidatedSummary.period_corporate_adjustments || 0) + (s.period_corporate_adjustments || 0)
    );
    consolidatedSummary.paid_settlements_amount = round2(
      consolidatedSummary.paid_settlements_amount + s.paid_settlements_amount
    );
    consolidatedSummary.renditions_received_amount = round2(
      (consolidatedSummary.renditions_received_amount || 0) + (s.renditions_received_amount || 0)
    );
    consolidatedSummary.void_reversals_amount = round2(
      (consolidatedSummary.void_reversals_amount || 0) + (s.void_reversals_amount || 0)
    );
    if (allReserveIntegrated) {
      consolidatedSummary.reserve_contributions = round2(
        (consolidatedSummary.reserve_contributions || 0) + (s.reserve_contributions || 0)
      );
      consolidatedSummary.reserve_advances = round2(
        (consolidatedSummary.reserve_advances || 0) + (s.reserve_advances || 0)
      );
      consolidatedSummary.reserve_recoveries = round2(
        (consolidatedSummary.reserve_recoveries || 0) + (s.reserve_recoveries || 0)
      );
    }
  }

  const annualVersions = closings
    .filter((c) => c.closing_type === 'annual' && c.period_year === year)
    .sort((a, b) => b.version - a.version);
  const latestAnnual = annualVersions[0] || null;
  const closedAnnual = annualVersions.find((a) => a.status === 'closed') || null;

  // Check if any underlying month changed since closedAnnual was executed
  let needsAnnualReview = false;
  if (closedAnnual) {
    const prevKeys = (closedAnnual.source_month_version_keys || []).join(',');
    const currKeys = sourceMonthVersionKeys.join(',');
    if (closedMonthsCount < 12 || (prevKeys && prevKeys !== currKeys)) {
      needsAnnualReview = true;
    }
  }

  if (isPartialOpeningYear) {
    return {
      year,
      closedMonthsCount,
      expectedMonthsInYear,
      isPartialOpeningYear: true,
      partialStartMonth,
      canExecuteOfficialAnnual: false,
      needsAnnualReview: false,
      annualStatus: 'pending',
      activeOrLatestAnnualVersion: latestAnnual,
      consolidatedSummary,
      sourceMonthVersionKeys,
      reason: `Año de apertura operativa parcial (${openingMonthKey} a ${year}-12). El cierre anual oficial requiere los 12 meses de enero a diciembre cerrados.`,
    };
  }

  if (closedAnnual) {
    return {
      year,
      closedMonthsCount,
      expectedMonthsInYear,
      isPartialOpeningYear: false,
      partialStartMonth: null,
      canExecuteOfficialAnnual: false,
      needsAnnualReview,
      annualStatus: 'closed',
      activeOrLatestAnnualVersion: closedAnnual,
      consolidatedSummary: closedAnnual.snapshot_summary || consolidatedSummary,
      sourceMonthVersionKeys,
      reason: needsAnnualReview
        ? `Cierre anual ${closedAnnual.closing_code} requiere revisión controlada porque un cierre mensual subyacente fue reabierto o actualizado.`
        : `Cierre anual oficial vigente (${closedAnnual.closing_code}).`,
    };
  }

  const canExecuteOfficialAnnual = closedMonthsCount === 12;
  return {
    year,
    closedMonthsCount,
    expectedMonthsInYear,
    isPartialOpeningYear: false,
    partialStartMonth: null,
    canExecuteOfficialAnnual,
    needsAnnualReview: false,
    annualStatus: latestAnnual ? latestAnnual.status : 'pending',
    activeOrLatestAnnualVersion: latestAnnual,
    consolidatedSummary,
    sourceMonthVersionKeys,
    reason: canExecuteOfficialAnnual
      ? `Los 12/12 meses de ${year} están cerrados. Cierre anual listo para consolidar.`
      : `Cobertura actual: ${closedMonthsCount}/12 meses cerrados. El cierre anual oficial se habilitará al completar los 12 meses.`,
  };
}


