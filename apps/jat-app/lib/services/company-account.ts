import { createClient } from '@/lib/supabase/client';
import { Company, CompanyTaxMode } from '@/types/database.types';
import { formatTicketCode } from '@/lib/services/tickets';
import {
  buildCompanyIndicatorDetails,
  CompanyIndicatorDetails,
  computeCompanyConsolidatedMetrics,
  CorporateAdjustmentInput,
  CorporatePaymentInput,
  CorporateRideInput,
  fetchPaginatedRows,
} from '@/lib/reports/dashboard-kpis';

export type MovementType = 'PAGO' | 'AJUSTE' | 'CIERRE';

export interface TaxBreakdown {
  tax_mode: CompanyTaxMode;
  tax_rate_label: string;
  subtotal_base: number;
  tax_amount: number;
  total_with_tax: number;
}

export function calculateTaxSurcharge(baseAmount: number, taxMode: CompanyTaxMode = 'SIN_FACTURA'): TaxBreakdown {
  const base = Math.round((baseAmount || 0) * 100) / 100;
  let taxAmount = 0;
  let taxRateLabel = 'Sin impuesto (0%)';

  if (taxMode === 'IVA_13') {
    taxRateLabel = 'IVA (13%)';
    taxAmount = Math.round(base * 0.13 * 100) / 100;
  } else if (taxMode === 'EFECTIVA_14_94') {
    taxRateLabel = 'Impuesto (14.94%)';
    // Direct formula: base * 14.94%
    taxAmount = Math.round(base * 0.1494 * 100) / 100;
  }

  const totalWithTax = Math.round((base + taxAmount) * 100) / 100;

  return {
    tax_mode: taxMode,
    tax_rate_label: taxRateLabel,
    subtotal_base: base,
    tax_amount: taxAmount,
    total_with_tax: totalWithTax,
  };
}

export interface CompanyMovement {
  id: string;
  date: string;
  type: MovementType;
  ticket_code: string;
  amount: number;
  applied_amount?: number;
  overpayment_amount?: number;
  payment_method?: string | null;
  reference_number?: string | null;
  notes?: string | null;
  registered_by_name?: string | null;
  payment_status?: string | null;
  voided_at?: string | null;
  void_reason?: string | null;
  void_closing_id?: string | null;
}

export interface AllocatedRideItem {
  id: string;
  amount_applied: number;
  created_at: string;
  ride: {
    id: string;
    ride_code: string;
    requester_person?: string | null;
    pickup_address?: string | null;
    destination_address?: string | null;
    total_fare: number;
    created_at: string;
    ticket_code?: string;
    driver_movil?: number | null;
  };
}

export interface CompanyAccountSummary {
  company: Company;
  subtotal_base: number; // Sum of completed Ticket rides base
  tax_breakdown: TaxBreakdown;
  total_charges: number; // Subtotal Base + Tax Amount (Total facturado histórico)
  total_payments: number; // Sum of valid corporate payments (Ingresos recibidos histórico)
  total_adjustments: number; // Sum of signed valid adjustments
  raw_net_balance: number; // Cargos con Impuesto - Pagos + Ajustes (puede ser negativo)
  pending_balance: number; // Deuda pendiente actual (>= 0)
  credit_balance: number; // Saldo a favor real (> 0 solo si raw_net_balance < 0)
  cobranza_status: 'PAGADO' | 'PARCIALMENTE_PAGADO' | 'PENDIENTE';
  last_payment_date?: string | null;
  movements_count: number;
}

/**
 * Enforces D-048 financial access control:
 * - Internal staff (SUPERADMIN, ADMIN, SUPERVISOR, OPERATOR) may access any company.
 * - CLIENT_USER may access financial data ONLY if active PRIMARY_ADMIN of the target company's root scope.
 * - REQUESTER and LEGACY_SHARED are strictly denied.
 */
async function assertFinancialAccountAccess(
  supabase: ReturnType<typeof createClient>,
  companyId?: string
): Promise<Error | null> {
  const { data: { user }, error: authErr } = await supabase.auth.getUser();
  if (authErr || !user) {
    return new Error('Sesión no válida o expirada.');
  }

  const { data: profile, error: profErr } = await supabase
    .from('profiles')
    .select('role, is_active')
    .eq('id', user.id)
    .single();

  if (profErr || !profile || !profile.is_active) {
    return new Error('Cuenta inactiva o no autorizada.');
  }

  if (['SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR'].includes(profile.role)) {
    return null;
  }

  if (profile.role !== 'CLIENT_USER') {
    return new Error('Acceso financiero denegado.');
  }

  const { data: membership } = await supabase
    .from('company_users')
    .select('company_id, root_company_id, corporate_role, is_active')
    .eq('profile_id', user.id)
    .eq('is_active', true)
    .maybeSingle();

  if (!membership || membership.corporate_role !== 'PRIMARY_ADMIN') {
    return new Error('Acceso financiero restringido exclusivamente al Administrador Principal de la empresa (D-048).');
  }

  if (companyId && membership.root_company_id !== companyId && membership.company_id !== companyId) {
    const { data: targetCo } = await supabase
      .from('companies')
      .select('id, parent_company_id')
      .eq('id', companyId)
      .maybeSingle();

    const targetRoot = targetCo?.parent_company_id || targetCo?.id;
    if (!targetRoot || targetRoot !== membership.root_company_id) {
      return new Error('No tiene permisos financieros sobre la empresa solicitada.');
    }
  }

  return null;
}

/**
 * Calculates ALWAYS-HISTORICAL consolidated corporate current account summary for a company.
 * Never depends on UI date filters.
 */
export async function getCompanyAccountSummary(
  companyId: string
): Promise<{ summary: CompanyAccountSummary | null; error: Error | null }> {
  const supabase = createClient();
  const accessErr = await assertFinancialAccountAccess(supabase, companyId);
  if (accessErr) {
    return { summary: null, error: accessErr };
  }

  // 1. Fetch Company details
  const { data: company, error: compErr } = await supabase
    .from('companies')
    .select('*')
    .eq('id', companyId)
    .single();

  if (compErr || !company) {
    return { summary: null, error: new Error('Empresa no encontrada.') };
  }

  // 2-4. Fetch all completed Ticket rides, payments, and adjustments in paginated batches
  const [ridesRes, paymentsRes, adjustmentsRes] = await Promise.all([
    fetchPaginatedRows<CorporateRideInput>(async (from, to) => {
      const res = await supabase
        .from('rides')
        .select('id, total_fare, status, payment_method, effective_tax_mode, created_at')
        .eq('company_id', companyId)
        .eq('status', 'completed')
        .eq('payment_method', 'Ticket')
        .order('id', { ascending: true })
        .range(from, to);
      return { data: (res.data as CorporateRideInput[] | null) ?? null, error: res.error };
    }),
    fetchPaginatedRows<CorporatePaymentInput>(async (from, to) => {
      const res = await supabase
        .from('company_payments')
        .select('id, amount, payment_status, payment_date')
        .eq('company_id', companyId)
        .order('id', { ascending: true })
        .range(from, to);
      return { data: (res.data as CorporatePaymentInput[] | null) ?? null, error: res.error };
    }),
    fetchPaginatedRows<CorporateAdjustmentInput>(async (from, to) => {
      const res = await supabase
        .from('company_adjustments')
        .select('id, amount, adjustment_type, adjustment_status, created_at')
        .eq('company_id', companyId)
        .order('id', { ascending: true })
        .range(from, to);
      return { data: (res.data as CorporateAdjustmentInput[] | null) ?? null, error: res.error };
    }),
  ]);

  if (ridesRes.error || !ridesRes.data) {
    return { summary: null, error: ridesRes.error || new Error('Error al consultar carreras.') };
  }
  if (paymentsRes.error || !paymentsRes.data) {
    return { summary: null, error: paymentsRes.error || new Error('Error al consultar pagos.') };
  }
  if (adjustmentsRes.error || !adjustmentsRes.data) {
    return { summary: null, error: adjustmentsRes.error || new Error('Error al consultar ajustes.') };
  }

  const metrics = computeCompanyConsolidatedMetrics(
    ((company as Company).tax_mode || 'SIN_FACTURA') as CompanyTaxMode,
    ridesRes.data,
    paymentsRes.data,
    adjustmentsRes.data
  );

  const summary: CompanyAccountSummary = {
    company: company as Company,
    subtotal_base: metrics.subtotal_base,
    tax_breakdown: metrics.tax_breakdown,
    total_charges: metrics.total_billed,
    total_payments: metrics.total_payments,
    total_adjustments: metrics.total_adjustments,
    raw_net_balance: metrics.raw_net_balance,
    pending_balance: metrics.pending_balance,
    credit_balance: metrics.credit_balance,
    cobranza_status: metrics.cobranza_status,
    last_payment_date: metrics.last_payment_date,
    movements_count: metrics.movements_count,
  };

  return { summary, error: null };
}

/**
 * Fetches reconciled historical drill-down details for the 3 interactive summary indicators.
 */
export async function getCompanyAccountIndicatorDetails(
  companyId: string
): Promise<{ details: CompanyIndicatorDetails | null; error: Error | null }> {
  const supabase = createClient();
  const accessErr = await assertFinancialAccountAccess(supabase, companyId);
  if (accessErr) {
    return { details: null, error: accessErr };
  }

  const { data: company, error: compErr } = await supabase
    .from('companies')
    .select('id, tax_mode')
    .eq('id', companyId)
    .single();

  if (compErr || !company) {
    return { details: null, error: new Error('Empresa no encontrada.') };
  }

  interface RawRideRow {
    id: string;
    ride_code: string;
    requester_person?: string | null;
    pickup_address?: string | null;
    destination_address?: string | null;
    total_fare: number | string | null;
    status: string;
    payment_method: string;
    effective_tax_mode?: CompanyTaxMode | null;
    created_at: string;
    driver?: { movil_number?: number } | { movil_number?: number }[] | null;
  }

  const [ridesRes, paymentsRes, adjustmentsRes] = await Promise.all([
    fetchPaginatedRows<RawRideRow>(async (from, to) => {
      const res = await supabase
        .from('rides')
        .select(`
          id,
          ride_code,
          requester_person,
          pickup_address,
          destination_address,
          total_fare,
          status,
          payment_method,
          effective_tax_mode,
          created_at,
          driver:drivers (
            movil_number
          )
        `)
        .eq('company_id', companyId)
        .eq('status', 'completed')
        .eq('payment_method', 'Ticket')
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to);
      return { data: (res.data as RawRideRow[] | null) ?? null, error: res.error };
    }),
    fetchPaginatedRows<CorporatePaymentInput>(async (from, to) => {
      const res = await supabase
        .from('company_payments')
        .select('id, amount, applied_amount, overpayment_amount, payment_date, payment_method, reference_number, notes, payment_status')
        .eq('company_id', companyId)
        .order('payment_date', { ascending: false })
        .order('id', { ascending: true })
        .range(from, to);
      return { data: (res.data as CorporatePaymentInput[] | null) ?? null, error: res.error };
    }),
    fetchPaginatedRows<CorporateAdjustmentInput>(async (from, to) => {
      const res = await supabase
        .from('company_adjustments')
        .select('id, amount, adjustment_type, adjustment_status, reason, created_at')
        .eq('company_id', companyId)
        .order('id', { ascending: true })
        .range(from, to);
      return { data: (res.data as CorporateAdjustmentInput[] | null) ?? null, error: res.error };
    }),
  ]);

  if (ridesRes.error || !ridesRes.data) {
    return { details: null, error: ridesRes.error || new Error('Error al consultar detalle de cargos.') };
  }
  if (paymentsRes.error || !paymentsRes.data) {
    return { details: null, error: paymentsRes.error || new Error('Error al consultar detalle de pagos.') };
  }
  if (adjustmentsRes.error || !adjustmentsRes.data) {
    return { details: null, error: adjustmentsRes.error || new Error('Error al consultar detalle de ajustes.') };
  }

  const rideIds = ridesRes.data.map((r) => r.id);
  const ticketMap = new Map<string, string>();
  const allocationsList: { ride_id: string; payment_id: string; amount_applied: number | string }[] = [];

  if (rideIds.length > 0) {
    // Chunk .in() queries in batches of 500 to avoid URL length / query limits
    for (let i = 0; i < rideIds.length; i += 500) {
      const chunk = rideIds.slice(i, i + 500);
      const [ctRes, alRes] = await Promise.all([
        supabase.from('corporate_tickets').select('ride_id, ticket_code').in('ride_id', chunk),
        supabase.from('company_payment_allocations').select('ride_id, payment_id, amount_applied').in('ride_id', chunk),
      ]);
      if (ctRes.error) {
        return { details: null, error: new Error(ctRes.error.message) };
      }
      if (alRes.error) {
        return { details: null, error: new Error(alRes.error.message) };
      }
      (ctRes.data || []).forEach((ct) => ticketMap.set(ct.ride_id, ct.ticket_code));
      (alRes.data || []).forEach((al) => allocationsList.push(al));
    }
  }

  const normalizedRides: CorporateRideInput[] = ridesRes.data.map((r) => {
    const driverObj = Array.isArray(r.driver) ? r.driver[0] : r.driver;
    return {
      id: r.id,
      ride_code: r.ride_code,
      ticket_code: formatTicketCode(r.ride_code, ticketMap.get(r.id)),
      requester_person: r.requester_person,
      pickup_address: r.pickup_address,
      destination_address: r.destination_address,
      movil_number: driverObj?.movil_number ?? null,
      total_fare: r.total_fare,
      status: r.status,
      payment_method: r.payment_method,
      effective_tax_mode: r.effective_tax_mode ?? null,
      created_at: r.created_at,
    };
  });

  const details = buildCompanyIndicatorDetails(
    ((company as { tax_mode?: CompanyTaxMode }).tax_mode || 'SIN_FACTURA') as CompanyTaxMode,
    normalizedRides,
    paymentsRes.data,
    adjustmentsRes.data,
    allocationsList
  );

  return { details, error: null };
}

/**
 * Retrieves ONLY financial movements (PAGOS, AJUSTES, CIERRES) for a company directly from PostgreSQL.
 * Individual ride charges are excluded to keep the Account Statement focused purely on financial movements.
 */
export async function getCompanyAccountMovements(
  companyId: string,
  startDate?: string,
  endDate?: string,
  options?: { includeVoided?: boolean }
): Promise<{ movements: CompanyMovement[] | null; error: Error | null }> {
  const supabase = createClient();
  const accessErr = await assertFinancialAccountAccess(supabase, companyId);
  if (accessErr) {
    return { movements: null, error: accessErr };
  }
  const movements: CompanyMovement[] = [];

  interface RawPayRow {
    id: string;
    payment_date: string;
    amount: number;
    applied_amount?: number;
    overpayment_amount?: number;
    payment_method: string;
    reference_number?: string | null;
    notes?: string | null;
    payment_status?: string | null;
    registered_by?: string | null;
    voided_at?: string | null;
    void_reason?: string | null;
    void_closing_id?: string | null;
  }

  interface RawAdjRow {
    id: string;
    created_at: string;
    amount: number;
    adjustment_type?: string;
    adjustment_status?: string;
    reason: string;
    approved_by?: string | null;
  }

  interface RawSettleRow {
    id: string;
    settlement_code: string;
    period_end: string;
    period_net_charge: number;
    notes?: string | null;
  }

  const [paymentsRes, adjustmentsRes, settlementsRes] = await Promise.all([
    fetchPaginatedRows<RawPayRow>(async (from, to) => {
      let q = supabase.from('company_payments').select('*').eq('company_id', companyId);
      if (startDate) q = q.gte('payment_date', startDate);
      if (endDate) q = q.lte('payment_date', endDate);
      const res = await q.order('payment_date', { ascending: false }).order('id', { ascending: true }).range(from, to);
      return { data: (res.data as RawPayRow[] | null) ?? null, error: res.error };
    }),
    fetchPaginatedRows<RawAdjRow>(async (from, to) => {
      let q = supabase.from('company_adjustments').select('*').eq('company_id', companyId);
      if (startDate) q = q.gte('created_at', startDate);
      if (endDate) q = q.lte('created_at', endDate);
      const res = await q.order('created_at', { ascending: false }).order('id', { ascending: true }).range(from, to);
      return { data: (res.data as RawAdjRow[] | null) ?? null, error: res.error };
    }),
    fetchPaginatedRows<RawSettleRow>(async (from, to) => {
      let q = supabase.from('company_settlements').select('*').eq('company_id', companyId);
      if (startDate) q = q.gte('period_end', startDate);
      if (endDate) q = q.lte('period_end', endDate);
      const res = await q.order('period_end', { ascending: false }).order('id', { ascending: true }).range(from, to);
      return { data: (res.data as RawSettleRow[] | null) ?? null, error: res.error };
    }),
  ]);

  if (paymentsRes.error || !paymentsRes.data) {
    return { movements: null, error: paymentsRes.error || new Error('Error al consultar pagos.') };
  }
  if (adjustmentsRes.error || !adjustmentsRes.data) {
    return { movements: null, error: adjustmentsRes.error || new Error('Error al consultar ajustes.') };
  }
  if (settlementsRes.error || !settlementsRes.data) {
    return { movements: null, error: settlementsRes.error || new Error('Error al consultar cierres.') };
  }

  const includeVoided = Boolean(options?.includeVoided);
  const validPayments = paymentsRes.data.filter(
    (p) => includeVoided || !p.payment_status || p.payment_status !== 'voided'
  );

  validPayments.forEach((p) => {
    movements.push({
      id: p.id,
      date: p.payment_date,
      type: 'PAGO',
      ticket_code: `PAGO-${p.id.slice(0, 6).toUpperCase()}`,
      amount: Number(p.amount),
      applied_amount: p.applied_amount !== undefined ? Number(p.applied_amount) : Number(p.amount),
      overpayment_amount: p.overpayment_amount !== undefined ? Number(p.overpayment_amount) : 0,
      payment_method: p.payment_method,
      reference_number: p.reference_number || null,
      notes: p.notes || 'Abono recibido a cuenta corriente',
      payment_status: p.payment_status || 'confirmed',
      registered_by_name: p.registered_by || 'Administración',
      voided_at: p.voided_at || null,
      void_reason: p.void_reason || null,
      void_closing_id: p.void_closing_id || null,
    });
  });

  const validAdjustments = adjustmentsRes.data.filter(
    (a) => !a.adjustment_status || a.adjustment_status !== 'voided'
  );

  validAdjustments.forEach((a) => {
    let amt = Number(a.amount);
    let prefix = 'AJ';
    if (a.adjustment_type === 'credit_discount') {
      amt = -Math.abs(amt);
      prefix = 'AJ-NC';
    } else if (a.adjustment_type === 'charge_increase') {
      amt = Math.abs(amt);
      prefix = 'AJ-ND';
    }

    movements.push({
      id: a.id,
      date: a.created_at,
      type: 'AJUSTE',
      ticket_code: `${prefix}-${a.id.slice(0, 6).toUpperCase()}`,
      amount: amt,
      notes: a.reason,
      registered_by_name: a.approved_by || 'SUPERADMIN',
    });
  });

  settlementsRes.data.forEach((s) => {
    movements.push({
      id: s.id,
      date: s.period_end,
      type: 'CIERRE',
      ticket_code: s.settlement_code,
      amount: Number(s.period_net_charge),
      notes: s.notes || 'Consolidación financiera de período corporativo',
    });
  });

  // Sort chronologically descending (newest movements first)
  movements.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  return { movements, error: null };
}

/**
 * Retrieves the allocated rides/tickets for a specific corporate payment.
 */
export async function getPaymentAllocatedRides(
  paymentId: string
): Promise<{ allocations: AllocatedRideItem[]; error: Error | null }> {
  const supabase = createClient();
  const accessErr = await assertFinancialAccountAccess(supabase);
  if (accessErr) {
    return { allocations: [], error: accessErr };
  }

  const { data: allocData, error: allocErr } = await supabase
    .from('company_payment_allocations')
    .select(`
      id,
      amount_applied,
      created_at,
      ride:rides (
        id,
        ride_code,
        requester_person,
        pickup_address,
        destination_address,
        total_fare,
        created_at,
        driver:drivers (
          movil_number
        )
      )
    `)
    .eq('payment_id', paymentId)
    .order('created_at', { ascending: true });

  if (allocErr) {
    console.error('Error fetching payment allocations:', allocErr);
    return { allocations: [], error: new Error(allocErr.message) };
  }

  if (!allocData || allocData.length === 0) {
    return { allocations: [], error: null };
  }

  // Fetch ticket codes for allocated rides
  const rideIds = allocData.map((item) => (item.ride as unknown as { id: string })?.id).filter(Boolean);
  const corpMap = new Map<string, string>();

  if (rideIds.length > 0) {
    const { data: corpTickets } = await supabase
      .from('corporate_tickets')
      .select('ride_id, ticket_code')
      .in('ride_id', rideIds);

    if (corpTickets) {
      corpTickets.forEach((ct) => corpMap.set(ct.ride_id, ct.ticket_code));
    }
  }

  const allocations: AllocatedRideItem[] = allocData.map((item) => {
    const r = item.ride as unknown as {
      id: string;
      ride_code: string;
      requester_person?: string | null;
      pickup_address?: string | null;
      destination_address?: string | null;
      total_fare: number;
      created_at: string;
      driver?: { movil_number?: number } | { movil_number?: number }[] | null;
    };

    const movil = Array.isArray(r.driver) ? r.driver[0]?.movil_number : r.driver?.movil_number;

    return {
      id: item.id,
      amount_applied: Number(item.amount_applied),
      created_at: item.created_at,
      ride: {
        id: r.id,
        ride_code: r.ride_code,
        requester_person: r.requester_person,
        pickup_address: r.pickup_address,
        destination_address: r.destination_address,
        total_fare: Number(r.total_fare),
        created_at: r.created_at,
        ticket_code: formatTicketCode(r.ride_code, corpMap.get(r.id)),
        driver_movil: movil || null,
      },
    };
  });

  return { allocations, error: null };
}

/**
 * Registers a corporate payment for a company into PostgreSQL Supabase DB atomically using RPC register_company_payment_atomic.
 */
export async function registerCompanyPayment(params: {
  company_id: string;
  amount: number;
  payment_date?: string;
  payment_method: string;
  reference_number?: string | null;
  notes?: string | null;
  idempotency_key?: string | null;
}): Promise<{ data?: { id: string } | null; error: Error | null }> {
  if (params.amount <= 0) {
    return { data: null, error: new Error('El importe del pago debe ser un número positivo mayor a 0.') };
  }

  const supabase = createClient();
  const idempotencyKey =
    params.idempotency_key ||
    `pay_${params.company_id}_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;

  const { data, error } = await supabase.rpc('register_company_payment_atomic', {
    p_company_id: params.company_id,
    p_amount: params.amount,
    p_payment_method: params.payment_method,
    p_idempotency_key: idempotencyKey,
    p_reference_number: params.reference_number || null,
    p_notes: params.notes || null,
  });

  if (error) {
    console.error('Error executing register_company_payment_atomic RPC in PostgreSQL:', error);
    return { data: null, error: new Error(error.message) };
  }

  return { data: { id: data as string }, error: null };
}

/**
 * Checks whether a corporate payment date belongs to a CLOSED monthly period closing.
 */
export async function getPaymentPeriodClosingStatus(paymentDateIso: string): Promise<{
  isClosed: boolean;
  closing: { id: string; period_key: string; closing_code: string; status: string } | null;
  error: Error | null;
}> {
  const supabase = createClient();
  const { data, error } = await supabase
    .from('period_closings')
    .select('id, period_key, closing_code, status, period_start, period_end')
    .eq('closing_type', 'MONTHLY')
    .eq('status', 'CLOSED')
    .lte('period_start', paymentDateIso)
    .gt('period_end', paymentDateIso)
    .limit(1)
    .maybeSingle();

  if (error) {
    return { isClosed: false, closing: null, error: new Error(error.message) };
  }
  if (!data) {
    return { isClosed: false, closing: null, error: null };
  }
  return {
    isClosed: true,
    closing: {
      id: data.id,
      period_key: data.period_key,
      closing_code: data.closing_code,
      status: data.status,
    },
    error: null,
  };
}

/**
 * Voids a corporate payment in an OPEN period via void_company_payment_atomic.
 */
export async function voidCompanyPayment(params: {
  paymentId: string;
  reason: string;
  idempotencyKey?: string | null;
}): Promise<{ data: Record<string, unknown> | null; error: Error | null }> {
  const trimmedReason = params.reason.trim();
  if (trimmedReason.length < 3) {
    return { data: null, error: new Error('El motivo de anulación es obligatorio (mínimo 3 caracteres).') };
  }

  const supabase = createClient();
  const idempotencyKey =
    params.idempotencyKey ||
    `void_pay_${params.paymentId}_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;

  const { data, error } = await supabase.rpc('void_company_payment_atomic', {
    p_payment_id: params.paymentId,
    p_void_reason: trimmedReason,
    p_idempotency_key: idempotencyKey,
  });

  if (error) {
    return { data: null, error: new Error(error.message) };
  }
  return { data: data as Record<string, unknown>, error: null };
}

/**
 * Executes an exceptional versioned correction of a payment belonging to a CLOSED monthly period
 * via correct_closed_period_payment_atomic (ADMIN or SUPERADMIN).
 */
export async function correctClosedPeriodPayment(params: {
  paymentId: string;
  reason: string;
  idempotencyKey?: string | null;
}): Promise<{ data: Record<string, unknown> | null; error: Error | null }> {
  const trimmedReason = params.reason.trim();
  if (trimmedReason.length < 10) {
    return {
      data: null,
      error: new Error('La justificación para rectificar un período cerrado debe tener al menos 10 caracteres.'),
    };
  }

  const supabase = createClient();
  const idempotencyKey =
    params.idempotencyKey ||
    `rectify_pay_${params.paymentId}_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;

  const { data, error } = await supabase.rpc('correct_closed_period_payment_atomic', {
    p_payment_id: params.paymentId,
    p_reason: trimmedReason,
    p_idempotency_key: idempotencyKey,
  });

  if (error) {
    return { data: null, error: new Error(error.message) };
  }
  return { data: data as Record<string, unknown>, error: null };
}

export interface ClosingRectificationVersion {
  id: string;
  closing_code: string;
  version_number: number;
  status: string;
  previous_version_id: string | null;
  closed_at: string | null;
  reopened_at: string | null;
  reopen_reason: string | null;
  snapshot: {
    period_corporate_payments: number;
    closing_receivables: number;
    snapshot_sha256: string;
  } | null;
  audit_entries: {
    id: string;
    action: string;
    actor_id: string | null;
    reason: string | null;
    recorded_at: string;
    metadata: Record<string, unknown> | null;
  }[];
}

/**
 * Retrieves all versions and rectification audit trail for a monthly period_key.
 */
export async function getPeriodClosingVersionsAndAudit(periodKey: string): Promise<{
  versions: ClosingRectificationVersion[] | null;
  error: Error | null;
}> {
  const supabase = createClient();
  const { data: closings, error } = await supabase
    .from('period_closings')
    .select(
      'id, closing_code, version_number, status, previous_version_id, closed_at, reopened_at, reopen_reason, period_closing_snapshots(period_corporate_payments, closing_receivables, snapshot_sha256), period_closing_audit_log(id, action, actor_id, reason, recorded_at, metadata)'
    )
    .eq('closing_type', 'MONTHLY')
    .eq('period_key', periodKey)
    .order('version_number', { ascending: true });

  if (error) {
    return { versions: null, error: new Error(error.message) };
  }

  const versions: ClosingRectificationVersion[] = (closings || []).map((row: Record<string, unknown>) => {
    const snapArr = row.period_closing_snapshots as
      | { period_corporate_payments: number; closing_receivables: number; snapshot_sha256: string }[]
      | { period_corporate_payments: number; closing_receivables: number; snapshot_sha256: string }
      | null;
    const snap = Array.isArray(snapArr) ? snapArr[0] || null : snapArr;
    const logs = ((row.period_closing_audit_log as ClosingRectificationVersion['audit_entries'] | null) || [])
      .slice()
      .sort((a, b) => String(a.recorded_at || '').localeCompare(String(b.recorded_at || '')));
    return {
      id: String(row.id),
      closing_code: String(row.closing_code),
      version_number: Number(row.version_number),
      status: String(row.status),
      previous_version_id: row.previous_version_id ? String(row.previous_version_id) : null,
      closed_at: row.closed_at ? String(row.closed_at) : null,
      reopened_at: row.reopened_at ? String(row.reopened_at) : null,
      reopen_reason: row.reopen_reason ? String(row.reopen_reason) : null,
      snapshot: snap
        ? {
            period_corporate_payments: Number(snap.period_corporate_payments),
            closing_receivables: Number(snap.closing_receivables),
            snapshot_sha256: String(snap.snapshot_sha256),
          }
        : null,
      audit_entries: logs,
    };
  });

  return { versions, error: null };
}

/**
 * Registers a financial adjustment for a company into PostgreSQL Supabase DB.
 */
export async function registerCompanyAdjustment(params: {
  company_id: string;
  amount: number;
  reason: string;
  adjustment_type?: 'charge_increase' | 'credit_discount';
}): Promise<{ data?: { id: string } | null; error: Error | null }> {
  if (!params.reason || params.reason.trim() === '') {
    return { data: null, error: new Error('Debe especificar un motivo válido para registrar un ajuste.') };
  }

  const supabase = createClient();
  const { data: authData } = await supabase.auth.getUser();
  const userId = authData.user?.id || null;

  const adjType =
    params.adjustment_type || (params.amount < 0 ? 'credit_discount' : 'charge_increase');

  const insertPayload = {
    company_id: params.company_id,
    amount: params.amount,
    reason: params.reason.trim(),
    approved_by: userId,
    adjustment_type: adjType,
    adjustment_status: 'pending',
  };

  const { data: dbResult, error: dbErr } = await supabase
    .from('company_adjustments')
    .insert([insertPayload])
    .select('id')
    .single();

  if (dbErr) {
    console.error('Error inserting company adjustment into PostgreSQL:', dbErr);
    return { data: null, error: new Error(dbErr.message) };
  }

  return { data: { id: dbResult?.id as string }, error: null };
}

/**
 * Generates structured CSV for Excel export.
 */
export function exportAccountStatementCSV(
  company: Company,
  movements: CompanyMovement[],
  summary: CompanyAccountSummary
): string {
  const headers = [
    'Fecha',
    'Tipo Movimiento',
    'Código Comprobante',
    'Importe (Bs.)',
    'Monto Aplicado (Bs.)',
    'Sobrepago/Crédito (Bs.)',
    'Método Pago',
    'Referencia',
    'Observaciones',
  ];

  const rows = movements.map((m) => [
    new Date(m.date).toLocaleString('es-BO'),
    m.type,
    m.ticket_code,
    m.amount.toFixed(2),
    (m.applied_amount !== undefined ? m.applied_amount : m.amount).toFixed(2),
    (m.overpayment_amount || 0).toFixed(2),
    m.payment_method || '—',
    m.reference_number || '—',
    `"${(m.notes || '').replace(/"/g, '""')}"`,
  ]);

  const summaryRows = [
    [],
    ['RESUMEN DE CUENTA CORRIENTE'],
    ['Empresa', `"${company.business_name}"`],
    ['NIT', company.nit || 'Sin NIT'],
    ['Total Cargos Consumidos', summary.total_charges.toFixed(2)],
    ['Total Pagos Recibidos', summary.total_payments.toFixed(2)],
    ['Total Ajustes Aplicados', summary.total_adjustments.toFixed(2)],
    ['SALDO PENDIENTE', summary.pending_balance.toFixed(2)],
    ['Estado Cobranza', summary.cobranza_status],
  ];

  const allLines = [
    headers.join(','),
    ...rows.map((r) => r.join(',')),
    ...summaryRows.map((sr) => sr.join(',')),
  ];

  return allLines.join('\n');
}
