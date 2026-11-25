import assert from 'assert';
import {
  evaluateAnnualClosingEligibility,
  evaluateMonthlyClosingEligibility,
  formatReserveFundValue,
  MonthlyClosingRecordLike,
  resolveGlobalClosingRoleCapabilities,
} from '../lib/reports/dashboard-kpis';
import {
  createIdempotencyKey,
  mapHistoryRowToRecord,
  translateGlobalClosingSqlError,
} from '../lib/services/global-closing';

// 1. Reserve fund NULL / UNINTEGRATED must NEVER be formatted as Bs. 0.00
assert.strictEqual(
  formatReserveFundValue(null, 'UNINTEGRATED'),
  'No conciliado (integración pendiente)'
);
assert.strictEqual(
  formatReserveFundValue(0, 'UNINTEGRATED'),
  'No conciliado (integración pendiente)'
);
assert.match(formatReserveFundValue(1500, 'INTEGRATED'), /1[.,]500[.,]00/);

// 2. 6-role RBAC matrix (including reserve_fund.* without auto-grants)
const superCap = resolveGlobalClosingRoleCapabilities('SUPERADMIN');
assert.strictEqual(superCap.canReopen, true);
assert.strictEqual(superCap.reserveFund.canAdvance, true);

const adminCap = resolveGlobalClosingRoleCapabilities('ADMIN');
assert.strictEqual(adminCap.canExecute, true);
assert.strictEqual(adminCap.canReopen, false);
assert.strictEqual(adminCap.reserveFund.canContribute, true);

const supNoPerms = resolveGlobalClosingRoleCapabilities('SUPERVISOR', []);
assert.strictEqual(supNoPerms.canView, false);
assert.strictEqual(supNoPerms.reserveFund.canView, false);

const supWithPerms = resolveGlobalClosingRoleCapabilities('SUPERVISOR', [
  'global_closing.edit',
  'global_closing.view',
  'global_closing.prepare',
  'reserve_fund.view',
  'reserve_fund.advance.create',
]);
assert.strictEqual(supWithPerms.canView, true);
assert.strictEqual(supWithPerms.canPrepare, true);
assert.strictEqual(supWithPerms.canExecute, false);
assert.strictEqual(supWithPerms.canReopen, false);
assert.strictEqual(supWithPerms.reserveFund.canView, true);
assert.strictEqual(supWithPerms.reserveFund.canAdvance, true);
assert.strictEqual(supWithPerms.reserveFund.canRecover, false);

for (const deniedRole of ['OPERATOR', 'DRIVER', 'CLIENT_USER']) {
  const cap = resolveGlobalClosingRoleCapabilities(deniedRole, [
    'global_closing.edit',
    'global_closing.view',
    'reserve_fund.view',
  ]);
  assert.strictEqual(cap.canView, false, `${deniedRole} must have canView=false`);
  assert.strictEqual(cap.reserveFund.canView, false);
}

// 3. Monthly lifecycle: pending -> draft -> validated -> closed -> reopened -> draft V2
const now = new Date('2026-11-21T12:00:00-04:00');
const ePending = evaluateMonthlyClosingEligibility(2026, 10, [], '2026-10', now);
assert.strictEqual(ePending.lifecycleStatus, 'pending');
assert.strictEqual(ePending.canPrepare, true);
assert.strictEqual(ePending.canExecute, false);

const octDraft: MonthlyClosingRecordLike = {
  id: 'id-1',
  closing_code: 'CM-2026-10-V1',
  closing_type: 'monthly',
  period_year: 2026,
  period_month: 10,
  version: 1,
  status: 'draft',
};
const eDraft = evaluateMonthlyClosingEligibility(2026, 10, [octDraft], '2026-10', now);
assert.strictEqual(eDraft.canValidate, true);
assert.strictEqual(eDraft.canExecute, false);

const octVal: MonthlyClosingRecordLike = { ...octDraft, status: 'validated' };
const eVal = evaluateMonthlyClosingEligibility(2026, 10, [octVal], '2026-10', now);
assert.strictEqual(eVal.canExecute, true);

const octReopened: MonthlyClosingRecordLike = {
  ...octDraft,
  status: 'reopened',
  reopen_reason: 'Corrección autorizada',
};
const eReopen = evaluateMonthlyClosingEligibility(2026, 10, [octReopened], '2026-10', now);
assert.strictEqual(eReopen.canPrepare, true);
assert.strictEqual(eReopen.parentReopenedVersion?.version, 1);

// 4. Annual consolidation preserves NULL reserve fund when unintegrated
const months2025: MonthlyClosingRecordLike[] = Array.from({ length: 12 }, (_, i) => ({
  id: `m-${i + 1}`,
  closing_code: `CM-2025-${String(i + 1).padStart(2, '0')}-V1`,
  closing_type: 'monthly',
  period_year: 2025,
  period_month: i + 1,
  version: 1,
  status: 'closed',
  snapshot_summary: {
    gross_facturacion: 100,
    driver_payout_80: 80,
    central_commission_20: 20,
    cash_facturacion: 50,
    qr_facturacion: 30,
    ticket_facturacion: 20,
    period_corporate_payments: 15,
    paid_settlements_amount: 80,
    opening_receivables: i === 0 ? 10 : 999,
    closing_receivables: i === 11 ? 70 : 888,
    opening_reserve_balance: null,
    closing_reserve_balance: null,
    reserve_fund_integration_status: 'UNINTEGRATED',
  },
}));
const ann = evaluateAnnualClosingEligibility(2025, months2025, '2025-01');
assert.strictEqual(ann.closedMonthsCount, 12);
assert.strictEqual(ann.consolidatedSummary.gross_facturacion, 1200);
assert.strictEqual(ann.consolidatedSummary.opening_receivables, 10);
assert.strictEqual(ann.consolidatedSummary.closing_receivables, 70);
assert.strictEqual(ann.consolidatedSummary.closing_reserve_balance, null);
assert.strictEqual(ann.consolidatedSummary.reserve_fund_integration_status, 'UNINTEGRATED');

// 5. History mapper & SQLSTATE error translation & idempotency key
const mapped = mapHistoryRowToRecord({
  id: 'h-1',
  closing_code: 'CA-2025-V1',
  closing_type: 'ANNUAL',
  period_year: 2025,
  period_month: null,
  version_number: 1,
  status: 'CLOSED',
  reserve_fund_integration_status: 'UNINTEGRATED',
  snapshot: {
    gross_facturacion: 1200,
    driver_payout_80: 960,
    central_commission_20: 240,
    cash_facturacion: 600,
    qr_facturacion: 360,
    ticket_facturacion: 240,
    period_corporate_payments: 180,
    paid_settlements_amount: 960,
    opening_reserve_balance: null,
    closing_reserve_balance: null,
    reserve_fund_integration_status: 'UNINTEGRATED',
  },
  annual_divergences: [{ period_month: 3, snapshot_version: 1, current_version: 2, current_status: 'CLOSED' }],
});
assert.strictEqual(mapped.snapshot_summary?.closing_reserve_balance, null);
assert.strictEqual(mapped.annual_divergences?.length, 1);

assert.match(translateGlobalClosingSqlError({ code: '42501', message: 'Solo SUPERADMIN' }), /Permiso denegado \(42501\)/);
assert.match(translateGlobalClosingSqlError({ code: '22000', message: 'Hash mismatch' }), /integridad criptográfica \(22000\)/);
assert.match(translateGlobalClosingSqlError({ message: 'Failed to fetch' }), /Error de red/);

const k1 = createIdempotencyKey('test');
const k2 = createIdempotencyKey('test');
assert.notStrictEqual(k1, k2);

console.log('ALL_STAGE3_FRONTEND_UNIT_TESTS_PASSED');
