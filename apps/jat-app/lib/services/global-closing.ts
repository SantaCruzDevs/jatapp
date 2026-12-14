import { createClient } from '@/lib/supabase/client';
import {
  AnnualDivergenceDetail,
  GlobalClosingSnapshotSummary,
  MonthlyClosingRecordLike,
  PeriodClosingDriverBalanceSummary,
} from '@/lib/reports/dashboard-kpis';

export interface GlobalClosingConfig {
  openingMonthKey: string;
  reserveIntegrated: boolean;
}

export interface GlobalClosingRpcResult {
  idempotent_replay?: boolean;
  closing_id: string;
  closing_code: string;
  version_number?: number;
  status: string;
  candidate_snapshot_sha256?: string;
  snapshot_sha256?: string;
  cutoff_mvcc_snapshot?: string;
  reconciliation_report?: Record<string, unknown>;
  source_month_version_keys?: string[];
  preview?: Record<string, unknown>;
}

export interface ReserveFundMovementRecord {
  id: string;
  event_sequence: number;
  movement_type: 'CONTRIBUTION' | 'ADVANCE' | 'RECOVERY';
  amount: number;
  driver_id: string | null;
  settlement_id: string | null;
  effective_at: string;
  recorded_at: string;
  actor_id: string;
  reason: string;
  reference_code: string;
}

export interface SupabaseLikeError {
  code?: string;
  message?: string;
  details?: string;
  hint?: string;
}

/**
 * Generates a deterministic-format UUIDv4 idempotency key for mutable operations.
 */
export function createIdempotencyKey(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}:${crypto.randomUUID()}`;
  }
  return `${prefix}:${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Translates PostgreSQL SQLSTATE / RPC errors into explicit Spanish operational messages.
 * Never converts errors into success states.
 */
export function translateGlobalClosingSqlError(err: unknown): string {
  const e = err as SupabaseLikeError | null;
  const code = e?.code || '';
  const rawMsg = e?.message || 'Error inesperado al comunicarse con PostgreSQL.';

  if (code === '42501') {
    return `Permiso denegado (${code}): ${rawMsg}`;
  }
  if (code === '22023') {
    return `Validación de ciclo/regla (${code}): ${rawMsg}`;
  }
  if (code === '22000') {
    return `Error de conciliación o integridad criptográfica (${code}): ${rawMsg}`;
  }
  if (code === '23505') {
    return `Conflicto de unicidad (${code}): Ya existe una versión activa para este período.`;
  }
  if (code === 'P0002') {
    return `Registro no encontrado (${code}): ${rawMsg}`;
  }
  if (rawMsg.toLowerCase().includes('fetch') || rawMsg.toLowerCase().includes('network')) {
    return 'Error de red al conectar con el backend. Conserva tu intento; puedes reintentar de forma idempotente.';
  }
  return code ? `Error (${code}): ${rawMsg}` : rawMsg;
}

export function mapRawSnapshot(
  raw: Record<string, unknown> | null | undefined
): GlobalClosingSnapshotSummary | null {
  if (!raw) return null;
  const integrationStatus =
    (raw.reserve_fund_integration_status as 'UNINTEGRATED' | 'PARTIAL' | 'INTEGRATED' | undefined) ||
    'UNINTEGRATED';

  const toNullableNum = (v: unknown): number | null => {
    if (v === null || v === undefined || integrationStatus === 'UNINTEGRATED') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };

  return {
    gross_facturacion: Number(raw.gross_facturacion ?? 0),
    driver_payout_80: Number(raw.driver_payout_80 ?? 0),
    central_commission_20: Number(raw.central_commission_20 ?? 0),
    cash_facturacion: Number(raw.cash_facturacion ?? 0),
    qr_facturacion: Number(raw.qr_facturacion ?? 0),
    ticket_facturacion: Number(raw.ticket_facturacion ?? 0),
    period_corporate_tax: Number(raw.period_corporate_tax ?? 0),
    period_corporate_payments: Number(raw.period_corporate_payments ?? 0),
    period_corporate_adjustments: Number(raw.period_corporate_adjustments ?? 0),
    unreconciled_overpayments: Number(raw.unreconciled_overpayments ?? 0),
    paid_settlements_amount: Number(raw.paid_settlements_amount ?? 0),
    renditions_received_amount: Number(raw.renditions_received_amount ?? 0),
    void_reversals_amount: Number(raw.void_reversals_amount ?? 0),
    opening_receivables: Number(raw.opening_receivables ?? 0),
    closing_receivables: Number(raw.closing_receivables ?? 0),
    opening_drivers_payable: Number(raw.opening_drivers_payable ?? 0),
    closing_drivers_payable: Number(raw.closing_drivers_payable ?? 0),
    opening_drivers_receivable: Number(raw.opening_drivers_receivable ?? 0),
    closing_drivers_receivable: Number(raw.closing_drivers_receivable ?? 0),
    opening_reserve_balance: toNullableNum(raw.opening_reserve_balance),
    reserve_contributions: toNullableNum(raw.reserve_contributions),
    reserve_advances: toNullableNum(raw.reserve_advances),
    reserve_recoveries: toNullableNum(raw.reserve_recoveries),
    closing_reserve_balance: toNullableNum(raw.closing_reserve_balance),
    reserve_fund_integration_status: integrationStatus,
    snapshot_sha256: (raw.snapshot_sha256 as string | null) ?? null,
  };
}

export function mapRawDriverBalance(
  raw: Record<string, unknown>
): PeriodClosingDriverBalanceSummary {
  return {
    driver_id: String(raw.driver_id ?? ''),
    opening_payable: Number(raw.opening_payable ?? 0),
    opening_receivable: Number(raw.opening_receivable ?? 0),
    period_driver_share_80: Number(raw.period_driver_share_80 ?? 0),
    period_cash_retained: Number(raw.period_cash_retained ?? 0),
    period_qr_retained: Number(raw.period_qr_retained ?? 0),
    period_bonuses: Number(raw.period_bonuses ?? 0),
    period_discounts: Number(raw.period_discounts ?? 0),
    period_settlements_paid: Number(raw.period_settlements_paid ?? 0),
    period_renditions_received: Number(raw.period_renditions_received ?? 0),
    period_void_adjustments: Number(raw.period_void_adjustments ?? 0),
    period_reserve_advances: Number(raw.period_reserve_advances ?? 0),
    period_reserve_recoveries: Number(raw.period_reserve_recoveries ?? 0),
    period_reserve_recoveries_direct: Number(raw.period_reserve_recoveries_direct ?? 0),
    closing_payable: Number(raw.closing_payable ?? 0),
    closing_receivable: Number(raw.closing_receivable ?? 0),
  };
}

export function mapRawDriverBalances(rawList: unknown): PeriodClosingDriverBalanceSummary[] {
  if (!Array.isArray(rawList)) return [];
  return rawList
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map(mapRawDriverBalance);
}

const r2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

export interface ClosingReconciliationVerification {
  split_80_20_ok: boolean;
  payment_methods_ok: boolean;
  drivers_non_compensated_ok: boolean;
  paid_settlements_ok: boolean;
  renditions_received_ok: boolean;
  void_reversals_ok: boolean;
  driver_balances_consistency_ok: boolean;
  has_discrepancy: boolean;
  discrepancies: string[];
}

export function verifyClosingReconciliation(
  snapshot: GlobalClosingSnapshotSummary | null | undefined,
  driverBalances?: PeriodClosingDriverBalanceSummary[]
): ClosingReconciliationVerification {
  if (!snapshot) {
    return {
      split_80_20_ok: false,
      payment_methods_ok: false,
      drivers_non_compensated_ok: false,
      paid_settlements_ok: false,
      renditions_received_ok: false,
      void_reversals_ok: false,
      driver_balances_consistency_ok: false,
      has_discrepancy: true,
      discrepancies: ['Snapshot no disponible para verificar conciliación.'],
    };
  }

  const discrepancies: string[] = [];
  const splitOk =
    Math.abs(r2(snapshot.driver_payout_80 + snapshot.central_commission_20) - r2(snapshot.gross_facturacion)) < 0.01;
  if (!splitOk) {
    discrepancies.push('La suma 80%/20% no coincide con la facturación bruta.');
  }

  const methodsOk =
    Math.abs(
      r2(snapshot.cash_facturacion + snapshot.qr_facturacion + snapshot.ticket_facturacion) -
        r2(snapshot.gross_facturacion)
    ) < 0.01;
  if (!methodsOk) {
    discrepancies.push('La suma de efectivo, QR y Ticket no coincide con la facturación bruta.');
  }

  const payable = snapshot.closing_drivers_payable ?? 0;
  const receivable = snapshot.closing_drivers_receivable ?? 0;
  const nonCompOk = payable >= 0 && receivable >= 0;
  if (!nonCompOk) {
    discrepancies.push('Existen saldos negativos inválidos en cuentas de motoqueros.');
  }

  const paidOk = Number.isFinite(snapshot.paid_settlements_amount) && snapshot.paid_settlements_amount >= 0;
  if (!paidOk) {
    discrepancies.push('El monto de liquidaciones pagadas es inválido o negativo.');
  }

  const rendAmt = snapshot.renditions_received_amount ?? 0;
  const rendOk = Number.isFinite(rendAmt) && rendAmt >= 0;
  if (!rendOk) {
    discrepancies.push('El monto de rendiciones recibidas es inválido o negativo.');
  }

  const voidAmt = snapshot.void_reversals_amount ?? 0;
  const voidOk = Number.isFinite(voidAmt);
  if (!voidOk) {
    discrepancies.push('El monto de ajustes por anulaciones excepcionales es inválido.');
  }

  let driverConsistencyOk = true;
  if (driverBalances && driverBalances.length > 0) {
    const sumPay = r2(driverBalances.reduce((acc, d) => acc + d.closing_payable, 0));
    const sumRec = r2(driverBalances.reduce((acc, d) => acc + d.closing_receivable, 0));
    const sumPaid = r2(driverBalances.reduce((acc, d) => acc + d.period_settlements_paid, 0));
    const sumRend = r2(driverBalances.reduce((acc, d) => acc + d.period_renditions_received, 0));
    const sumVoid = r2(driverBalances.reduce((acc, d) => acc + d.period_void_adjustments, 0));

    if (Math.abs(sumPay - r2(payable)) >= 0.01) {
      driverConsistencyOk = false;
      discrepancies.push(`Descuadre en Por Pagar a motoqueros: detalle Bs. ${sumPay.toFixed(2)} vs global Bs. ${r2(payable).toFixed(2)}.`);
    }
    if (Math.abs(sumRec - r2(receivable)) >= 0.01) {
      driverConsistencyOk = false;
      discrepancies.push(`Descuadre en Por Cobrar a motoqueros: detalle Bs. ${sumRec.toFixed(2)} vs global Bs. ${r2(receivable).toFixed(2)}.`);
    }
    if (Math.abs(sumPaid - r2(snapshot.paid_settlements_amount)) >= 0.01) {
      driverConsistencyOk = false;
      discrepancies.push(`Descuadre en Pagos Emitidos: detalle Bs. ${sumPaid.toFixed(2)} vs global Bs. ${r2(snapshot.paid_settlements_amount).toFixed(2)}.`);
    }
    if (Math.abs(sumRend - r2(rendAmt)) >= 0.01) {
      driverConsistencyOk = false;
      discrepancies.push(`Descuadre en Rendiciones Recibidas: detalle Bs. ${sumRend.toFixed(2)} vs global Bs. ${r2(rendAmt).toFixed(2)}.`);
    }
    if (Math.abs(sumVoid - r2(voidAmt)) >= 0.01) {
      driverConsistencyOk = false;
      discrepancies.push(`Descuadre en Ajustes por Anulaciones: detalle Bs. ${sumVoid.toFixed(2)} vs global Bs. ${r2(voidAmt).toFixed(2)}.`);
    }
  }

  return {
    split_80_20_ok: splitOk,
    payment_methods_ok: methodsOk,
    drivers_non_compensated_ok: nonCompOk,
    paid_settlements_ok: paidOk,
    renditions_received_ok: rendOk,
    void_reversals_ok: voidOk,
    driver_balances_consistency_ok: driverConsistencyOk,
    has_discrepancy: discrepancies.length > 0,
    discrepancies,
  };
}

export function mapHistoryRowToRecord(row: Record<string, unknown>): MonthlyClosingRecordLike {
  const statusRaw = String(row.status || 'CLOSED').toLowerCase();
  const status = (
    ['draft', 'validated', 'closed', 'reopened'].includes(statusRaw) ? statusRaw : 'closed'
  ) as MonthlyClosingRecordLike['status'];

  const closingTypeRaw = String(row.closing_type || 'MONTHLY').toLowerCase();
  const closingType = closingTypeRaw === 'annual' ? 'annual' : 'monthly';

  return {
    id: String(row.id),
    closing_code: String(row.closing_code),
    closing_type: closingType,
    period_year: Number(row.period_year),
    period_month: row.period_month === null || row.period_month === undefined ? 0 : Number(row.period_month),
    version: Number(row.version_number ?? 1),
    status,
    prepared_at: (row.prepared_at as string | null) ?? null,
    validated_at: (row.validated_at as string | null) ?? null,
    invalidated_at: (row.invalidated_at as string | null) ?? null,
    invalidation_reason: (row.invalidation_reason as string | null) ?? null,
    closed_at: (row.executed_at as string | null) ?? null,
    closed_by_name: (row.executed_by as string | null) ?? null,
    reopened_at: (row.reopened_at as string | null) ?? null,
    reopened_by_name: (row.reopened_by as string | null) ?? null,
    reopen_reason: (row.reopen_reason as string | null) ?? null,
    candidate_snapshot_sha256: (row.candidate_snapshot_sha256 as string | null) ?? null,
    reserve_fund_integration_status:
      (row.reserve_fund_integration_status as 'UNINTEGRATED' | 'PARTIAL' | 'INTEGRATED' | undefined) ||
      'UNINTEGRATED',
    has_unknown_void_dates: Boolean(row.has_unknown_void_dates),
    snapshot_summary: mapRawSnapshot(
      (row.snapshot as Record<string, unknown> | null | undefined) ??
        (row.candidate_snapshot as Record<string, unknown> | null | undefined)
    ),
    driver_balances: mapRawDriverBalances(row.driver_balances ?? row.candidate_driver_balances),
    reconciliation_report:
      ((row.reconciliation_report as Record<string, unknown> | null | undefined) ??
        (row.audit_payload as Record<string, unknown> | null | undefined)) ??
      null,
    source_month_version_keys: Array.isArray(row.source_month_version_keys)
      ? (row.source_month_version_keys as string[])
      : [],
    annual_divergences: Array.isArray(row.annual_divergences)
      ? (row.annual_divergences as AnnualDivergenceDetail[])
      : [],
  };
}

export async function fetchGlobalClosingConfig(): Promise<GlobalClosingConfig> {
  const supabase = createClient();
  const { data, error } = await supabase
    .from('system_settings')
    .select('key, value')
    .in('key', ['GLOBAL_CLOSING_OPENING_MONTH', 'GLOBAL_CLOSING_RESERVE_INTEGRATED']);

  if (error) {
    throw new Error(translateGlobalClosingSqlError(error));
  }

  const map = new Map<string, string>();
  for (const row of data || []) {
    map.set(row.key, row.value);
  }

  return {
    openingMonthKey: map.get('GLOBAL_CLOSING_OPENING_MONTH') || '2026-10',
    reserveIntegrated: map.get('GLOBAL_CLOSING_RESERVE_INTEGRATED') === 'true',
  };
}

export async function fetchGlobalClosingHistory(filters?: {
  year?: number | null;
  closingType?: 'MONTHLY' | 'ANNUAL' | null;
  status?: 'DRAFT' | 'VALIDATED' | 'CLOSED' | 'REOPENED' | null;
}): Promise<MonthlyClosingRecordLike[]> {
  const supabase = createClient();
  const { data, error } = await supabase.rpc('get_global_closing_history', {
    p_year: filters?.year ?? null,
    p_closing_type: filters?.closingType ?? null,
    p_status: filters?.status ?? null,
  });

  if (error) {
    throw new Error(translateGlobalClosingSqlError(error));
  }

  const rows = Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
  return rows.map(mapHistoryRowToRecord);
}

export async function prepareMonthlyClosingPreview(
  year: number,
  month: number
): Promise<{
  snapshot: GlobalClosingSnapshotSummary | null;
  driver_balances: PeriodClosingDriverBalanceSummary[];
  reconciliation_report: Record<string, unknown>;
  reconciliation_passed: boolean;
}> {
  const supabase = createClient();
  const { data, error } = await supabase.rpc('prepare_monthly_closing_preview', {
    p_year: year,
    p_month: month,
  });
  if (error) throw new Error(translateGlobalClosingSqlError(error));
  const payload = (data ?? {}) as Record<string, unknown>;
  return {
    snapshot: mapRawSnapshot(payload.snapshot as Record<string, unknown> | null | undefined),
    driver_balances: mapRawDriverBalances(payload.driver_balances),
    reconciliation_report: (payload.reconciliation_report as Record<string, unknown>) ?? {},
    reconciliation_passed: Boolean(payload.reconciliation_passed),
  };
}

export async function prepareMonthlyClosingAtomic(
  year: number,
  month: number,
  idempotencyKey: string
): Promise<GlobalClosingRpcResult> {
  const supabase = createClient();
  const { data, error } = await supabase.rpc('prepare_monthly_closing_atomic', {
    p_year: year,
    p_month: month,
    p_idempotency_key: idempotencyKey,
  });
  if (error) throw new Error(translateGlobalClosingSqlError(error));
  return data as GlobalClosingRpcResult;
}

export async function validateMonthlyClosingAtomic(
  closingId: string,
  idempotencyKey: string
): Promise<GlobalClosingRpcResult> {
  const supabase = createClient();
  const { data, error } = await supabase.rpc('validate_monthly_closing_atomic', {
    p_closing_id: closingId,
    p_idempotency_key: idempotencyKey,
  });
  if (error) throw new Error(translateGlobalClosingSqlError(error));
  return data as GlobalClosingRpcResult;
}

export async function invalidateValidatedClosingAtomic(
  closingId: string,
  reason: string,
  idempotencyKey: string
): Promise<GlobalClosingRpcResult> {
  const supabase = createClient();
  const { data, error } = await supabase.rpc('invalidate_validated_closing_atomic', {
    p_closing_id: closingId,
    p_reason: reason,
    p_idempotency_key: idempotencyKey,
  });
  if (error) throw new Error(translateGlobalClosingSqlError(error));
  return data as GlobalClosingRpcResult;
}

export async function executeMonthlyClosingAtomic(
  closingId: string,
  idempotencyKey: string
): Promise<GlobalClosingRpcResult> {
  const supabase = createClient();
  const { data, error } = await supabase.rpc('execute_monthly_closing_atomic', {
    p_closing_id: closingId,
    p_idempotency_key: idempotencyKey,
  });
  if (error) throw new Error(translateGlobalClosingSqlError(error));
  return data as GlobalClosingRpcResult;
}

export async function reopenGlobalClosingAtomic(
  closingId: string,
  reason: string,
  idempotencyKey: string
): Promise<GlobalClosingRpcResult> {
  const supabase = createClient();
  const { data, error } = await supabase.rpc('reopen_global_closing_atomic', {
    p_closing_id: closingId,
    p_reason: reason,
    p_idempotency_key: idempotencyKey,
  });
  if (error) throw new Error(translateGlobalClosingSqlError(error));
  return data as GlobalClosingRpcResult;
}

export async function prepareAnnualClosingAtomic(
  year: number,
  idempotencyKey: string
): Promise<GlobalClosingRpcResult> {
  const supabase = createClient();
  const { data, error } = await supabase.rpc('prepare_annual_closing_atomic', {
    p_year: year,
    p_idempotency_key: idempotencyKey,
  });
  if (error) throw new Error(translateGlobalClosingSqlError(error));
  return data as GlobalClosingRpcResult;
}

export async function validateAnnualClosingAtomic(
  closingId: string,
  idempotencyKey: string
): Promise<GlobalClosingRpcResult> {
  const supabase = createClient();
  const { data, error } = await supabase.rpc('validate_annual_closing_atomic', {
    p_closing_id: closingId,
    p_idempotency_key: idempotencyKey,
  });
  if (error) throw new Error(translateGlobalClosingSqlError(error));
  return data as GlobalClosingRpcResult;
}

export async function executeAnnualClosingAtomic(
  closingId: string,
  idempotencyKey: string
): Promise<GlobalClosingRpcResult> {
  const supabase = createClient();
  const { data, error } = await supabase.rpc('execute_annual_closing_atomic', {
    p_closing_id: closingId,
    p_idempotency_key: idempotencyKey,
  });
  if (error) throw new Error(translateGlobalClosingSqlError(error));
  return data as GlobalClosingRpcResult;
}

export async function fetchReserveFundMovements(): Promise<ReserveFundMovementRecord[]> {
  const supabase = createClient();
  const { data, error } = await supabase
    .from('reserve_fund_movements')
    .select('id, event_sequence, movement_type, amount, driver_id, settlement_id, effective_at, recorded_at, actor_id, reason, reference_code')
    .order('effective_at', { ascending: false })
    .order('event_sequence', { ascending: false })
    .limit(50);

  if (error) {
    throw new Error(translateGlobalClosingSqlError(error));
  }
  return (data || []) as ReserveFundMovementRecord[];
}

export async function registerReserveFundContributionAtomic(params: {
  amount: number;
  effectiveAt: string;
  reason: string;
  referenceCode: string;
  driverId?: string | null;
  idempotencyKey: string;
}): Promise<Record<string, unknown>> {
  const supabase = createClient();
  const { data, error } = await supabase.rpc('register_reserve_fund_contribution_atomic', {
    p_amount: params.amount,
    p_effective_at: params.effectiveAt,
    p_reason: params.reason,
    p_reference_code: params.referenceCode,
    p_driver_id: params.driverId ?? null,
    p_idempotency_key: params.idempotencyKey,
  });
  if (error) throw new Error(translateGlobalClosingSqlError(error));
  return data as Record<string, unknown>;
}

export async function registerReserveFundAdvanceAtomic(params: {
  driverId: string;
  amount: number;
  effectiveAt: string;
  reason: string;
  referenceCode: string;
  settlementId?: string | null;
  idempotencyKey: string;
}): Promise<Record<string, unknown>> {
  const supabase = createClient();
  const { data, error } = await supabase.rpc('register_reserve_fund_advance_atomic', {
    p_driver_id: params.driverId,
    p_amount: params.amount,
    p_effective_at: params.effectiveAt,
    p_reason: params.reason,
    p_reference_code: params.referenceCode,
    p_settlement_id: params.settlementId ?? null,
    p_idempotency_key: params.idempotencyKey,
  });
  if (error) throw new Error(translateGlobalClosingSqlError(error));
  return data as Record<string, unknown>;
}

export async function registerReserveFundRecoveryAtomic(params: {
  driverId: string;
  amount: number;
  effectiveAt: string;
  reason: string;
  referenceCode: string;
  settlementId?: string | null;
  idempotencyKey: string;
}): Promise<Record<string, unknown>> {
  const supabase = createClient();
  const { data, error } = await supabase.rpc('register_reserve_fund_recovery_atomic', {
    p_driver_id: params.driverId,
    p_amount: params.amount,
    p_effective_at: params.effectiveAt,
    p_reason: params.reason,
    p_reference_code: params.referenceCode,
    p_settlement_id: params.settlementId ?? null,
    p_idempotency_key: params.idempotencyKey,
  });
  if (error) throw new Error(translateGlobalClosingSqlError(error));
  return data as Record<string, unknown>;
}
