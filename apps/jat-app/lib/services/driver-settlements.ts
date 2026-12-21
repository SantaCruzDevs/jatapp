import { createClient } from '@/lib/supabase/client';
import { getCurrentUserIdClient } from '@/lib/services/auth';
import { getJatOperationalWeek } from '@/lib/utils/date-helpers';
import { DriverSettlement, DriverSettlementItem, Ride, PaymentMethod } from '@/types/database.types';

export type SettlementPaymentStatus =
  | 'pending_payment'
  | 'paid'
  | 'pending_rendition'
  | 'rendition_received'
  | 'not_applicable';

export interface IdempotencyRecord {
  fingerprint: string;
  key: string;
}

export function generateSettlementIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `idem-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
}

export function resolveStableIdempotencyKey(
  current: IdempotencyRecord | null,
  fingerprint: string,
  generator: () => string = generateSettlementIdempotencyKey
): IdempotencyRecord {
  if (current && current.fingerprint === fingerprint) {
    return current;
  }
  return { fingerprint, key: generator() };
}

export function buildSettlementCreateFingerprint(params: {
  action: 'create_draft' | 'create_closed' | 'create_and_pay';
  driver_id: string;
  cutoff_at: string;
  ride_ids: string[];
  gross_amount: number;
  driver_base_share: number;
  cash_collected: number;
  qr_collected: number;
  ticket_collected: number;
  bonus_amount: number;
  final_net_balance: number;
  result_type: 'motojat_paga' | 'motoquero_rinde' | 'conciliado';
}): string {
  const sortedRides = [...params.ride_ids].sort().join(',');
  return [
    params.action,
    params.driver_id,
    params.cutoff_at,
    sortedRides,
    Number(params.gross_amount).toFixed(2),
    Number(params.driver_base_share).toFixed(2),
    Number(params.cash_collected).toFixed(2),
    Number(params.qr_collected).toFixed(2),
    Number(params.ticket_collected).toFixed(2),
    Number(params.bonus_amount).toFixed(2),
    Number(params.final_net_balance).toFixed(2),
    params.result_type,
  ].join('|');
}

export function buildRenditionConfirmFingerprint(params: {
  settlement_id: string;
  received_amount: number;
  rendition_reference: string;
}): string {
  return [
    'confirm_rendition',
    params.settlement_id,
    Number(params.received_amount).toFixed(2),
    params.rendition_reference.trim(),
  ].join('|');
}

export function buildVoidSettlementFingerprint(params: {
  settlement_id: string;
  void_reason: string;
}): string {
  return ['void_settlement', params.settlement_id, params.void_reason.trim()].join('|');
}

export function validateRenditionInput(
  expectedAmount: number,
  rawReceivedAmount: string,
  rawReference: string
): { valid: boolean; receivedAmount: number; reference: string; error: string | null } {
  const expected = Number(Math.abs(expectedAmount).toFixed(2));
  const parsed = parseFloat(rawReceivedAmount);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return {
      valid: false,
      receivedAmount: 0,
      reference: rawReference.trim(),
      error: 'Ingrese un importe recibido válido mayor a cero.',
    };
  }
  const received = Number(parsed.toFixed(2));
  if (received !== expected) {
    return {
      valid: false,
      receivedAmount: received,
      reference: rawReference.trim(),
      error: `El importe recibido (Bs. ${received.toFixed(2)}) debe coincidir exactamente con el saldo exigible (Bs. ${expected.toFixed(2)}).`,
    };
  }
  const ref = rawReference.trim();
  if (ref.length < 3) {
    return {
      valid: false,
      receivedAmount: received,
      reference: ref,
      error: 'La referencia de cobro es obligatoria (mínimo 3 caracteres).',
    };
  }
  return { valid: true, receivedAmount: received, reference: ref, error: null };
}

export function formatSettlementPaymentStatus(
  paymentStatus?: string | null,
  resultType?: string | null
): { label: string; tone: 'emerald' | 'amber' | 'rose' | 'sky' } {
  if (paymentStatus === 'paid') {
    return { label: 'Pagado', tone: 'emerald' };
  }
  if (paymentStatus === 'pending_rendition') {
    return { label: 'Rendición pendiente', tone: 'rose' };
  }
  if (paymentStatus === 'rendition_received') {
    return { label: 'Rendición recibida', tone: 'emerald' };
  }
  if (paymentStatus === 'not_applicable' || resultType === 'conciliado') {
    return { label: 'No aplica / Conciliado', tone: 'sky' };
  }
  return { label: 'Pendiente de pago', tone: 'amber' };
}

export interface DriverCashSummary {
  driver_id: string;
  period_start: string;
  period_end: string;
  total_rides: number;
  gross_amount: number; // T (Total Facturado)
  driver_share_80: number; // G = T * 0.80 (Mi 80%)
  central_share_20: number; // C = T * 0.20 (20% MotoJAT)
  cash_amount: number; // E (Efectivo Cobrado)
  qr_amount: number; // QR (QR Cobrado)
  ticket_amount: number; // Total Tickets
  ticket_pending_amount: number; // Tickets pendientes de liquidación
  ticket_settled_amount: number; // Tickets liquidados
  net_balance: number; // S = G - E
  result_type: 'motojat_paga' | 'motoquero_rinde' | 'conciliado';
  result_amount: number;
  rides: Ride[];
}

export interface PreSettlementCandidateSummary {
  driver_id: string;
  cutoff_at: string;
  total_rides: number;
  gross_amount: number;
  driver_commission_pct: number;
  driver_base_share: number;
  central_commission_amount: number;
  cash_collected: number;
  qr_collected: number;
  ticket_collected: number;
  gross_net_balance: number;
  rides: Ride[];
}

export interface DriverSettlementWithDetails extends DriverSettlement {
  driver?: {
    id: string;
    movil_number: number;
    vehicle_plate: string;
    profile?: {
      full_name: string;
      phone: string | null;
    } | null;
  } | null;
  settled_by_profile?: {
    full_name: string;
    role: string;
  } | null;
}

export function canManageDriverSettlements(role?: string | null): boolean {
  return ['SUPERADMIN', 'ADMIN', 'SUPERVISOR'].includes((role || '').toUpperCase());
}

export function formatDriverPortalSettlementBadge(
  st: Pick<DriverSettlement, 'status' | 'settlement_status' | 'payment_status' | 'result_type'>
): { label: string; classes: string } {
  const stStatus = st.settlement_status || st.status;
  const payStatus = st.payment_status || 'pending_payment';

  if (stStatus === 'voided') {
    return {
      label: 'Anulado',
      classes: 'bg-rose-500/10 text-rose-400 border border-rose-500/30',
    };
  }
  if (stStatus === 'draft') {
    return {
      label: 'Borrador',
      classes: 'bg-sky-500/10 text-sky-400 border border-sky-500/30',
    };
  }
  if (payStatus === 'not_applicable' || st.result_type === 'conciliado') {
    return {
      label: 'Conciliado',
      classes: 'bg-sky-500/10 text-sky-400 border border-sky-500/30',
    };
  }
  if (payStatus === 'paid') {
    return {
      label: 'Pagado',
      classes: 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/30',
    };
  }
  if (payStatus === 'rendition_received') {
    return {
      label: 'Rendición recibida',
      classes: 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/30',
    };
  }
  if (payStatus === 'pending_rendition') {
    return {
      label: 'Rendición pendiente',
      classes: 'bg-rose-500/10 text-rose-400 border border-rose-500/30',
    };
  }
  return {
    label: 'Pendiente de pago',
    classes: 'bg-amber-500/10 text-amber-400 border border-amber-500/30',
  };
}

export function computePreSettlementTotals(
  rides: Array<Pick<Ride, 'total_fare' | 'payment_method'>>,
  driverCommissionPct: number = 80.00
): {
  gross_amount: number;
  driver_base_share: number;
  central_commission_amount: number;
  cash_collected: number;
  qr_collected: number;
  ticket_collected: number;
  gross_net_balance: number;
} {
  let gross = 0;
  let driverBaseShare = 0;
  let cash = 0;
  let qr = 0;
  let ticket = 0;

  rides.forEach((r) => {
    const fare = Number(r.total_fare || 0);
    gross += fare;
    driverBaseShare += Number((fare * (driverCommissionPct / 100)).toFixed(2));
    const pm = r.payment_method as PaymentMethod;
    if (pm === 'Efectivo') cash += fare;
    else if (pm === 'QR') qr += fare;
    else if (pm === 'Ticket') ticket += fare;
    else cash += fare;
  });

  const grossRounded = Number(gross.toFixed(2));
  const driverBaseRounded = Number(driverBaseShare.toFixed(2));
  const centralCommissionAmount = Number((grossRounded - driverBaseRounded).toFixed(2));
  const cashRounded = Number(cash.toFixed(2));
  const qrRounded = Number(qr.toFixed(2));
  const ticketRounded = Number(ticket.toFixed(2));
  const grossNetBalance = Number((driverBaseRounded - cashRounded - qrRounded).toFixed(2));

  return {
    gross_amount: grossRounded,
    driver_base_share: driverBaseRounded,
    central_commission_amount: centralCommissionAmount,
    cash_collected: cashRounded,
    qr_collected: qrRounded,
    ticket_collected: ticketRounded,
    gross_net_balance: grossNetBalance,
  };
}

/**
 * Computes pre-settlement candidate summary for a driver up to cutoff_at.
 * Filtering condition: status = 'completed' AND is_settled = false AND created_at <= cutoff_at.
 */
export async function getDriverPreSettlementCandidateSummary(
  driverId: string,
  cutoffAt?: string,
  driverCommissionPct: number = 80.00
): Promise<{ summary: PreSettlementCandidateSummary | null; error: Error | null }> {
  const supabase = createClient();
  const cutoffIso = cutoffAt ? new Date(cutoffAt).toISOString() : new Date().toISOString();

  const { data: ridesData, error } = await supabase
    .from('rides')
    .select('*')
    .eq('driver_id', driverId)
    .eq('status', 'completed')
    .eq('is_settled', false)
    .lte('created_at', cutoffIso)
    .order('created_at', { ascending: true });

  if (error) {
    console.error('Error fetching pre-settlement candidate rides:', error);
    return { summary: null, error: new Error(error.message) };
  }

  const rides = (ridesData || []) as Ride[];
  const totals = computePreSettlementTotals(rides, driverCommissionPct);

  const summary: PreSettlementCandidateSummary = {
    driver_id: driverId,
    cutoff_at: cutoffIso,
    total_rides: rides.length,
    gross_amount: totals.gross_amount,
    driver_commission_pct: driverCommissionPct,
    driver_base_share: totals.driver_base_share,
    central_commission_amount: totals.central_commission_amount,
    cash_collected: totals.cash_collected,
    qr_collected: totals.qr_collected,
    ticket_collected: totals.ticket_collected,
    gross_net_balance: totals.gross_net_balance,
    rides,
  };

  return { summary, error: null };
}

/**
 * Creates a driver settlement atomically using PostgreSQL RPC create_driver_settlement_atomic.
 * If status === 'draft', header is inserted without locking rides or creating items.
 * If status === 'closed', header, snapshot items and ride locks are created atomically.
 */
export async function createDriverSettlementAtomic(params: {
  driver_id: string;
  cutoff_at: string;
  driver_commission_pct?: number;
  bonus_amount?: number;
  discount_amount?: number;
  discount_reason?: string;
  status?: 'draft' | 'closed';
  idempotency_key: string;
}): Promise<{ settlementId: string | null; error: Error | null }> {
  if (!params.idempotency_key?.trim()) {
    return { settlementId: null, error: new Error('La clave de idempotencia es obligatoria.') };
  }
  const supabase = createClient();

  const { data, error } = await supabase.rpc('create_driver_settlement_atomic', {
    p_driver_id: params.driver_id,
    p_cutoff_at: params.cutoff_at,
    p_driver_commission_pct: params.driver_commission_pct ?? 80.00,
    p_bonus_amount: params.bonus_amount ?? 0.00,
    p_discount_amount: params.discount_amount ?? 0.00,
    p_discount_reason: params.discount_reason ?? null,
    p_status: params.status ?? 'closed',
    p_idempotency_key: params.idempotency_key.trim(),
  });

  if (error) {
    console.error('Error creating driver settlement atomically:', error);
    return { settlementId: null, error: new Error(error.message) };
  }

  return { settlementId: data as string, error: null };
}

/**
 * Creates and pays a driver settlement atomically in a single operation using RPC create_and_pay_driver_settlement_atomic.
 * Only valid for motojat_paga; sets settlement_status = 'closed' AND payment_status = 'paid' atomically.
 */
export async function createAndPayDriverSettlementAtomic(params: {
  driver_id: string;
  cutoff_at: string;
  driver_commission_pct?: number;
  bonus_amount?: number;
  discount_amount?: number;
  discount_reason?: string;
  idempotency_key: string;
}): Promise<{ settlementId: string | null; error: Error | null }> {
  if (!params.idempotency_key?.trim()) {
    return { settlementId: null, error: new Error('La clave de idempotencia es obligatoria.') };
  }
  const supabase = createClient();

  const { data, error } = await supabase.rpc('create_and_pay_driver_settlement_atomic', {
    p_driver_id: params.driver_id,
    p_cutoff_at: params.cutoff_at,
    p_driver_commission_pct: params.driver_commission_pct ?? 80.00,
    p_bonus_amount: params.bonus_amount ?? 0.00,
    p_discount_amount: params.discount_amount ?? 0.00,
    p_discount_reason: params.discount_reason ?? null,
    p_idempotency_key: params.idempotency_key.trim(),
  });

  if (error) {
    console.error('Error creating and paying driver settlement atomically:', error);
    return { settlementId: null, error: new Error(error.message) };
  }

  return { settlementId: data as string, error: null };
}

/**
 * Confirms a draft settlement to closed atomically using confirm_draft_settlement_atomic.
 */
export async function confirmDraftSettlementAtomic(
  settlementId: string
): Promise<{ error: Error | null }> {
  const supabase = createClient();

  const { error } = await supabase.rpc('confirm_draft_settlement_atomic', {
    p_settlement_id: settlementId,
  });

  if (error) {
    console.error('Error confirming draft settlement atomically:', error);
    return { error: new Error(error.message) };
  }

  return { error: null };
}

/**
 * Registers payout for a closed settlement atomically using mark_settlement_as_paid_atomic.
 */
export async function markSettlementAsPaidAtomic(
  settlementId: string
): Promise<{ error: Error | null }> {
  const supabase = createClient();

  const { error } = await supabase.rpc('mark_settlement_as_paid_atomic', {
    p_settlement_id: settlementId,
  });

  if (error) {
    console.error('Error marking settlement as paid:', error);
    return { error: new Error(error.message) };
  }

  return { error: null };
}

/**
 * Registers driver cash rendition receipt atomically using confirm_driver_rendition_atomic.
 */
export async function confirmDriverRenditionAtomic(params: {
  settlement_id: string;
  received_amount: number;
  rendition_reference: string;
  idempotency_key: string;
}): Promise<{ settlementId: string | null; error: Error | null }> {
  if (!params.idempotency_key?.trim()) {
    return { settlementId: null, error: new Error('La clave de idempotencia es obligatoria.') };
  }
  const supabase = createClient();

  const { data, error } = await supabase.rpc('confirm_driver_rendition_atomic', {
    p_settlement_id: params.settlement_id,
    p_received_amount: Number(params.received_amount.toFixed(2)),
    p_rendition_reference: params.rendition_reference.trim(),
    p_idempotency_key: params.idempotency_key.trim(),
  });

  if (error) {
    console.error('Error confirming driver rendition atomically:', error);
    return { settlementId: null, error: new Error(error.message) };
  }

  return { settlementId: data as string, error: null };
}

/**
 * Annulls an unpaid/unrendered settlement and releases locked rides using void_driver_settlement_atomic.
 */
export async function voidDriverSettlementAtomic(
  settlementId: string,
  voidReason: string,
  idempotencyKey: string
): Promise<{ settlementId: string | null; error: Error | null }> {
  if (!voidReason?.trim() || voidReason.trim().length < 3) {
    return { settlementId: null, error: new Error('El motivo de anulación es obligatorio (mínimo 3 caracteres).') };
  }
  if (!idempotencyKey?.trim()) {
    return { settlementId: null, error: new Error('La clave de idempotencia es obligatoria.') };
  }
  const supabase = createClient();

  const { data, error } = await supabase.rpc('void_driver_settlement_atomic', {
    p_settlement_id: settlementId,
    p_void_reason: voidReason.trim(),
    p_idempotency_key: idempotencyKey.trim(),
  });

  if (error) {
    console.error('Error voiding driver settlement:', error);
    return { settlementId: null, error: new Error(error.message) };
  }

  return { settlementId: (data as string) ?? settlementId, error: null };
}

/**
 * Legacy summary calculator retained for backward compatibility.
 * Allows filtering only unliquidated rides (onlyPending = true) for current pending balance.
 */
export async function getDriverCashSummary(
  driverId: string,
  periodFilter: string = 'month',
  startDate?: string,
  endDate?: string,
  onlyPending: boolean = false
): Promise<{ summary: DriverCashSummary | null; error: Error | null }> {
  const supabase = createClient();

  const now = new Date();
  let startIso: string | null = null;
  let endIso: string | null = null;

  if (periodFilter && periodFilter.includes('-') && (periodFilter.length >= 10)) {
    startIso = new Date(periodFilter).toISOString();
    if (startDate) {
      const endD = new Date(startDate);
      if (!startDate.includes('T')) endD.setHours(23, 59, 59, 999);
      endIso = endD.toISOString();
    }
  } else if (periodFilter === 'today') {
    try {
      // Bolivia Timezone (America/La_Paz, UTC-4)
      const boliviaDateStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz' }).format(now);
      startIso = new Date(`${boliviaDateStr}T00:00:00.000-04:00`).toISOString();
      endIso = new Date(`${boliviaDateStr}T23:59:59.999-04:00`).toISOString();
    } catch {
      const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
      const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
      startIso = start.toISOString();
      endIso = end.toISOString();
    }
  } else if (periodFilter === 'week') {
    const { startOfWeek, endOfWeek } = getJatOperationalWeek(now);
    startIso = startOfWeek.toISOString();
    endIso = endOfWeek.toISOString();
  } else if (periodFilter === 'month') {
    const startMonth = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0);
    startIso = startMonth.toISOString();
    endIso = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).toISOString();
  } else if (periodFilter === 'last_month') {
    const startLastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1, 0, 0, 0);
    const endLastMonth = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999);
    startIso = startLastMonth.toISOString();
    endIso = endLastMonth.toISOString();
  } else if (periodFilter === 'three_months' || periodFilter === 'last_3_months') {
    const cutoff = new Date();
    cutoff.setMonth(now.getMonth() - 3);
    cutoff.setHours(0, 0, 0, 0);
    startIso = cutoff.toISOString();
    endIso = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).toISOString();
  } else if (periodFilter === 'all') {
    startIso = null;
    endIso = null;
  } else if (periodFilter === 'custom') {
    if (startDate) startIso = new Date(startDate).toISOString();
    if (endDate) {
      const endD = new Date(endDate);
      endD.setHours(23, 59, 59, 999);
      endIso = endD.toISOString();
    }
  }

  let query = supabase
    .from('rides')
    .select('*')
    .eq('driver_id', driverId)
    .eq('status', 'completed')
    .order('created_at', { ascending: false });

  if (onlyPending) {
    query = query.eq('is_settled', false);
  }

  if (startIso) query = query.gte('created_at', startIso);
  if (endIso) query = query.lte('created_at', endIso);

  const { data: ridesData, error } = await query;
  if (error) {
    console.error('Error fetching driver cash summary rides:', error);
    return { summary: null, error: new Error(error.message) };
  }

  const rides = (ridesData || []) as Ride[];
  const ticketRideIds = rides
    .filter((r) => r.payment_method === 'Ticket')
    .map((r) => r.id);

  const settledRideIds = new Set<string>();
  if (ticketRideIds.length > 0) {
    const chunkSize = 200;
    for (let i = 0; i < ticketRideIds.length; i += chunkSize) {
      const chunk = ticketRideIds.slice(i, i + chunkSize);
      const { data: corporateTickets } = await supabase
        .from('corporate_tickets')
        .select('ride_id, status')
        .in('ride_id', chunk);

      if (corporateTickets) {
        corporateTickets.forEach((ct) => {
          if (ct.status === 'settled') settledRideIds.add(ct.ride_id);
        });
      }
    }
  }

  let gross = 0;
  let cash = 0;
  let qr = 0;
  let ticket = 0;
  let ticketPending = 0;
  let ticketSettled = 0;

  rides.forEach((r) => {
    const fare = Number(r.total_fare || 0);
    gross += fare;
    const pm = r.payment_method as PaymentMethod;
    if (pm === 'Efectivo') cash += fare;
    else if (pm === 'QR') qr += fare;
    else if (pm === 'Ticket') {
      ticket += fare;
      if (settledRideIds.has(r.id)) ticketSettled += fare;
      else ticketPending += fare;
    } else cash += fare;
  });

  const driver80 = Number((gross * 0.80).toFixed(2));
  const central20 = Number((gross * 0.20).toFixed(2));
  const netBalance = Number((driver80 - cash - qr).toFixed(2));

  let resultType: 'motojat_paga' | 'motoquero_rinde' | 'conciliado' = 'conciliado';
  if (netBalance > 0.009) resultType = 'motojat_paga';
  else if (netBalance < -0.009) resultType = 'motoquero_rinde';

  const summary: DriverCashSummary = {
    driver_id: driverId,
    period_start: startIso || new Date(0).toISOString(),
    period_end: endIso || new Date().toISOString(),
    total_rides: rides.length,
    gross_amount: gross,
    driver_share_80: driver80,
    central_share_20: central20,
    cash_amount: cash,
    qr_amount: qr,
    ticket_amount: ticket,
    ticket_pending_amount: ticketPending,
    ticket_settled_amount: ticketSettled,
    net_balance: netBalance,
    result_type: resultType,
    result_amount: Math.abs(netBalance),
    rides,
  };

  return { summary, error: null };
}

/**
 * Fetches all driver settlements with driver and profile joins.
 */
export async function getDriverSettlements(
  driverId?: string
): Promise<{ data: DriverSettlementWithDetails[] | null; error: Error | null }> {
  const supabase = createClient();

  let query = supabase
    .from('driver_settlements')
    .select(`
      *,
      driver:drivers (
        id,
        movil_number,
        vehicle_plate,
        profile:profiles (
          full_name,
          phone
        )
      ),
      settled_by_profile:profiles!driver_settlements_settled_by_fkey (
        full_name,
        role
      )
    `)
    .order('created_at', { ascending: false });

  if (driverId) {
    query = query.eq('driver_id', driverId);
  }

  const { data, error } = await query;
  if (error) {
    console.error('Error fetching driver settlements:', error);
    return { data: null, error: new Error(error.message) };
  }

  return { data: data as DriverSettlementWithDetails[], error: null };
}

/**
 * Legacy create driver settlement.
 */
export async function createDriverSettlement(params: {
  driver_id: string;
  period_start: string;
  period_end: string;
  status?: 'draft' | 'completed';
}): Promise<{ settlement: DriverSettlement | null; error: Error | null }> {
  const supabase = createClient();
  const userId = await getCurrentUserIdClient();

  const { summary, error: summaryErr } = await getDriverCashSummary(
    params.driver_id,
    params.period_start,
    params.period_end
  );

  if (summaryErr || !summary) {
    return { settlement: null, error: summaryErr || new Error('No se pudo calcular la liquidación.') };
  }

  const insertPayload = {
    driver_id: params.driver_id,
    period_start: summary.period_start,
    period_end: summary.period_end,
    total_rides: summary.total_rides,
    gross_amount: summary.gross_amount,
    central_commission_pct: 20.00,
    central_commission_amount: summary.central_share_20,
    driver_payout_amount: summary.driver_share_80,
    status: params.status || 'draft',
    settled_by: userId,
  };

  const { data: newSettlement, error } = await supabase
    .from('driver_settlements')
    .insert([insertPayload])
    .select()
    .single();

  if (error) {
    console.error('Error creating driver settlement:', error);
    return { settlement: null, error: new Error(error.message) };
  }

  if (params.status === 'completed' && newSettlement) {
    const rideIds = summary.rides.map((r) => r.id);
    if (rideIds.length > 0) {
      await supabase
        .from('corporate_tickets')
        .update({
          status: 'settled',
          settlement_id: newSettlement.id,
          updated_at: new Date().toISOString(),
        })
        .in('ride_id', rideIds);
    }
  }

  return { settlement: newSettlement as DriverSettlement, error: null };
}

/**
 * Legacy update settlement status.
 */
export async function updateSettlementStatus(
  settlementId: string,
  newStatus: 'completed' | 'voided'
): Promise<{ error: Error | null }> {
  const supabase = createClient();
  const userId = await getCurrentUserIdClient();

  const { error } = await supabase
    .from('driver_settlements')
    .update({
      status: newStatus,
      settled_by: userId,
      updated_at: new Date().toISOString(),
    })
    .eq('id', settlementId);

  if (error) {
    console.error('Error updating settlement status:', error);
    return { error: new Error(error.message) };
  }

  return { error: null };
}

/**
 * Fetches all snapshot settlement items for a given driver settlement.
 */
export async function getSettlementItemsBySettlementId(
  settlementId: string
): Promise<{ data: DriverSettlementItem[] | null; error: Error | null }> {
  const supabase = createClient();

  // Primary attempt: include ride details
  const { data, error } = await supabase
    .from('driver_settlement_items')
    .select('*, ride:rides(ride_code, requester_company, requester_person, pickup_address, destination_address)')
    .eq('settlement_id', settlementId)
    .order('created_at', { ascending: true });

  if (error) {
    // Fallback attempt: query items directly without foreign relation
    const fallback = await supabase
      .from('driver_settlement_items')
      .select('*')
      .eq('settlement_id', settlementId)
      .order('created_at', { ascending: true });

    if (fallback.error) {
      console.error('Error fetching settlement items:', fallback.error);
      return { data: null, error: new Error(fallback.error.message) };
    }

    return { data: fallback.data as unknown as DriverSettlementItem[], error: null };
  }

  return { data: data as unknown as DriverSettlementItem[], error: null };
}

