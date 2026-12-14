import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');
const KPI_TS_PATH = path.join(APP_DIR, 'lib', 'reports', 'dashboard-kpis.ts');

function loadDashboardKpis() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jatapp-p001-kpi-'));
  try {
    const companyAccountShim = `
exports.calculateTaxSurcharge = function calculateTaxSurcharge(baseAmount, taxMode = 'SIN_FACTURA') {
  const base = Math.round((baseAmount || 0) * 100) / 100;
  let taxAmount = 0;
  let taxRateLabel = 'Sin impuesto (0%)';
  if (taxMode === 'IVA_13') {
    taxRateLabel = 'IVA (13%)';
    taxAmount = Math.round(base * 0.13 * 100) / 100;
  } else if (taxMode === 'EFECTIVA_14_94') {
    taxRateLabel = 'Impuesto (14.94%)';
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
};
`;
    const shimPath = path.join(tmpDir, 'company-account.cjs');
    fs.writeFileSync(shimPath, companyAccountShim, 'utf8');

    const source = fs.readFileSync(KPI_TS_PATH, 'utf8');
    const transpiled = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
        esModuleInterop: true,
      },
    }).outputText.replace(
      /require\(["']@\/lib\/services\/company-account["']\)/g,
      `require(${JSON.stringify(shimPath)})`
    );

    const kpiCjsPath = path.join(tmpDir, 'dashboard-kpis.cjs');
    fs.writeFileSync(kpiCjsPath, transpiled, 'utf8');

    const require = createRequire(import.meta.url);
    return require(kpiCjsPath);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

const { buildCompanyIndicatorDetails, computeCompanyConsolidatedMetrics, round2 } = loadDashboardKpis();

function taxRateFor(taxMode) {
  if (taxMode === 'IVA_13') return 0.13;
  if (taxMode === 'EFECTIVA_14_94') return 0.1494;
  return 0;
}

function makeRides(count, fare, baseIso = '2026-12-01T10:00:00.000Z', prefix = 'r') {
  const startMs = new Date(baseIso).getTime();
  return Array.from({ length: count }, (_, idx) => ({
    id: `${prefix}-${String(idx + 1).padStart(4, '0')}`,
    ride_code: `TK-${String(idx + 1).padStart(4, '0')}`,
    ticket_code: `TK-${String(idx + 1).padStart(4, '0')}`,
    requester_person: 'QA',
    pickup_address: 'Origen',
    destination_address: 'Destino',
    movil_number: '10',
    total_fare: fare,
    status: 'completed',
    payment_method: 'Ticket',
    created_at: new Date(startMs + idx * 60_000).toISOString(),
  }));
}

function expectedCumulativeCaps(orderedRides, taxMode) {
  const rate = taxRateFor(taxMode);
  let runBase = 0;
  let runWithTax = 0;
  return orderedRides.map((r) => {
    const base = round2(Number(r.total_fare));
    runBase = round2(runBase + base);
    const target = round2(runBase + round2(runBase * rate));
    const cap = Math.max(0, round2(target - runWithTax));
    runWithTax = round2(runWithTax + cap);
    return { ride_id: r.id, base, cap };
  });
}

function simulateFifoAllocations(orderedRides, taxMode, payments) {
  const caps = expectedCumulativeCaps(orderedRides, taxMode);
  const allocatedByRide = new Map(caps.map((c) => [c.ride_id, 0]));
  const allocations = [];

  for (const p of payments) {
    if (p.payment_status === 'voided') continue;
    let rem = round2(Number(p.applied_amount ?? p.amount));
    for (const c of caps) {
      if (rem <= 0) break;
      const prev = allocatedByRide.get(c.ride_id) || 0;
      const out = round2(Math.max(0, c.cap - prev));
      if (out <= 0) continue;
      const take = round2(Math.min(rem, out));
      allocatedByRide.set(c.ride_id, round2(prev + take));
      allocations.push({ payment_id: p.id, ride_id: c.ride_id, amount_applied: take });
      rem = round2(rem - take);
    }
  }
  return { caps, allocatedByRide, allocations };
}

function assertPerRideDetails({ taxMode, rides, payments, allocations, expectedOrderedIds }) {
  const metrics = computeCompanyConsolidatedMetrics(taxMode, rides, payments, []);
  const details = buildCompanyIndicatorDetails(taxMode, rides, payments, [], allocations);
  const orderedRides = expectedOrderedIds
    ? expectedOrderedIds.map((id) => rides.find((r) => r.id === id))
    : [...rides].sort((a, b) => {
        const tDiff = new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
        if (tDiff !== 0) return tDiff;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });

  const expectedCaps = expectedCumulativeCaps(orderedRides, taxMode);
  const allocMap = new Map();
  const validPayIds = new Set(payments.filter((p) => p.payment_status !== 'voided').map((p) => p.id));
  for (const a of allocations) {
    if (!validPayIds.has(a.payment_id)) continue;
    allocMap.set(a.ride_id, round2((allocMap.get(a.ride_id) || 0) + Number(a.amount_applied)));
  }

  assert.equal(details.billed_charges.length, expectedCaps.length);

  let sumCaps = 0;
  let sumAllocated = 0;
  let sumPending = 0;
  const pendingById = new Map(details.pending_debt_items.map((p) => [p.ride_id, p]));

  for (let i = 0; i < details.billed_charges.length; i++) {
    const item = details.billed_charges[i];
    const exp = expectedCaps[i];
    const expAlloc = allocMap.get(exp.ride_id) || 0;
    const expPending = round2(Math.max(0, exp.cap - expAlloc));
    const expStatus =
      expAlloc >= exp.cap - 0.009 ? 'PAGADO' : expAlloc > 0.009 ? 'PARCIAL' : 'PENDIENTE';

    assert.equal(item.ride_id, exp.ride_id, `ride_id mismatch at index ${i}`);
    assert.ok(item.total_with_tax >= 0, `negative cap at ${item.ride_id}`);
    assert.equal(item.total_with_tax, exp.cap, `cap mismatch at ${item.ride_id}`);
    assert.equal(item.allocated_base, expAlloc, `allocated_base mismatch at ${item.ride_id}`);
    assert.equal(item.payment_status, expStatus, `status mismatch at ${item.ride_id}`);

    const pendingItem = pendingById.get(item.ride_id);
    if (expStatus === 'PAGADO') {
      assert.equal(pendingItem, undefined, `paid ride ${item.ride_id} must not be pending`);
    } else {
      assert.ok(pendingItem, `unpaid/partial ride ${item.ride_id} must appear in pending_debt_items`);
      assert.equal(pendingItem.original_with_tax, exp.cap);
      assert.equal(pendingItem.applied_amount, expAlloc);
      assert.equal(pendingItem.pending_amount, expPending);
    }

    sumCaps = round2(sumCaps + item.total_with_tax);
    sumAllocated = round2(sumAllocated + item.allocated_base);
    sumPending = round2(sumPending + expPending);
  }

  assert.equal(sumCaps, metrics.total_billed, 'sum of FIFO caps must equal metrics.total_billed');
  assert.equal(details.tickets_pending_sum, sumPending, 'tickets_pending_sum must equal sum of pending items');
  return { details, metrics, sumCaps, sumAllocated, sumPending };
}

// 1. 10, 20, 100 rides across SIN_FACTURA, IVA_13, EFECTIVA_14_94 — full payment
for (const [count, taxMode, fare] of [
  [10, 'SIN_FACTURA', 10.04],
  [10, 'IVA_13', 10.04],
  [10, 'EFECTIVA_14_94', 10.04],
  [20, 'IVA_13', 10.04],
  [100, 'SIN_FACTURA', 10.04],
  [100, 'IVA_13', 10.04],
  [100, 'EFECTIVA_14_94', 10.04],
]) {
  const rides = makeRides(count, fare, '2026-12-01T10:00:00.000Z', `m-${count}-${taxMode}`);
  const totalBilled = computeCompanyConsolidatedMetrics(taxMode, rides, [], []).total_billed;
  const payments = [{ id: `pay-full-${count}-${taxMode}`, amount: totalBilled, applied_amount: totalBilled, overpayment_amount: 0, payment_date: '2026-12-02T10:00:00.000Z', payment_method: 'Transferencia', payment_status: 'confirmed' }];
  const { allocations } = simulateFifoAllocations(rides, taxMode, payments);
  const res = assertPerRideDetails({ taxMode, rides, payments, allocations });
  assert.equal(res.sumAllocated, totalBilled);
  assert.equal(res.sumPending, 0);
  assert.equal(res.details.pending_debt_items.length, 0);
}

// 2. Partial payment + successive partials + voided historical payment on 10 rides IVA_13
{
  const rides = makeRides(10, 10.04, '2026-12-01T10:00:00.000Z', 'part10');
  // 10 * 10.04 = 100.40 -> IVA_13 = 113.45
  const paymentsStep1 = [
    { id: 'pay-void', amount: 113.45, applied_amount: 113.45, overpayment_amount: 0, payment_date: '2026-12-01T12:00:00.000Z', payment_method: 'Transferencia', payment_status: 'voided' },
    { id: 'pay-1', amount: 50.00, applied_amount: 50.00, overpayment_amount: 0, payment_date: '2026-12-02T10:00:00.000Z', payment_method: 'Transferencia', payment_status: 'confirmed' },
  ];
  const sim1 = simulateFifoAllocations(rides, 'IVA_13', paymentsStep1);
  // Also include stale voided allocation to confirm historical voided allocations are ignored
  const allocsWithVoid = [
    { payment_id: 'pay-void', ride_id: rides[0].id, amount_applied: 11.35 },
    ...sim1.allocations,
  ];
  const res1 = assertPerRideDetails({ taxMode: 'IVA_13', rides, payments: paymentsStep1, allocations: allocsWithVoid });
  assert.equal(res1.sumAllocated, 50.00);
  assert.equal(res1.sumPending, 63.45);
  // First 4 rides (caps 11.35+11.34+11.35+11.34 = 45.38) are PAGADO, 5th ride has 4.62 allocated -> PARCIAL, rides 6..10 PENDIENTE
  assert.equal(res1.details.billed_charges[3].payment_status, 'PAGADO');
  assert.equal(res1.details.billed_charges[4].payment_status, 'PARCIAL');
  assert.equal(res1.details.billed_charges[4].allocated_base, 4.62);
  assert.equal(res1.details.billed_charges[5].payment_status, 'PENDIENTE');

  // 3. New ride (11th) arrives AFTER partial payment -> prefix caps for rides 1..10 must stay identical
  const ridesWith11 = [
    ...rides,
    ...makeRides(1, 10.04, '2026-12-01T12:00:00.000Z', 'part10-new'),
  ];
  const paymentsStep2 = [
    ...paymentsStep1,
    { id: 'pay-2', amount: 30.00, applied_amount: 30.00, overpayment_amount: 0, payment_date: '2026-12-03T10:00:00.000Z', payment_method: 'Transferencia', payment_status: 'confirmed' },
  ];
  const sim2 = simulateFifoAllocations(ridesWith11, 'IVA_13', paymentsStep2);
  const res2 = assertPerRideDetails({ taxMode: 'IVA_13', rides: ridesWith11, payments: paymentsStep2, allocations: sim2.allocations });
  for (let i = 0; i < 10; i++) {
    assert.equal(res2.details.billed_charges[i].total_with_tax, res1.details.billed_charges[i].total_with_tax, `prefix cap changed at index ${i}`);
  }
  assert.equal(res2.sumCaps, 124.80);
  assert.equal(res2.sumAllocated, 80.00);
  assert.equal(res2.sumPending, 44.80);

  // Final partial completes 124.80
  const paymentsStep3 = [
    ...paymentsStep2,
    { id: 'pay-3', amount: 44.80, applied_amount: 44.80, overpayment_amount: 0, payment_date: '2026-12-04T10:00:00.000Z', payment_method: 'Transferencia', payment_status: 'confirmed' },
  ];
  const sim3 = simulateFifoAllocations(ridesWith11, 'IVA_13', paymentsStep3);
  const res3 = assertPerRideDetails({ taxMode: 'IVA_13', rides: ridesWith11, payments: paymentsStep3, allocations: sim3.allocations });
  assert.equal(res3.sumAllocated, 124.80);
  assert.equal(res3.sumPending, 0);
}

// 4. Deterministic UUID tie-breaking with identical created_at timestamps (matching PostgreSQL UUID ASC)
{
  const sameTs = '2026-12-05T15:00:00.000Z';
  const unsortedIds = [
    'ffffffff-0000-4000-8000-000000000004',
    '0000000a-0000-4000-8000-000000000003',
    '00000009-0000-4000-8000-000000000002',
    '00000000-0000-4000-8000-000000000001',
  ];
  const expectedOrderedIds = [
    '00000000-0000-4000-8000-000000000001',
    '00000009-0000-4000-8000-000000000002',
    '0000000a-0000-4000-8000-000000000003',
    'ffffffff-0000-4000-8000-000000000004',
  ];
  const rides = unsortedIds.map((id, idx) => ({
    id,
    ride_code: `TK-${idx}`,
    ticket_code: `TK-${idx}`,
    requester_person: 'QA',
    pickup_address: 'O',
    destination_address: 'D',
    movil_number: '1',
    total_fare: 10.04,
    status: 'completed',
    payment_method: 'Ticket',
    created_at: sameTs,
  }));
  const payments = [
    { id: 'pay-tie', amount: 22.69, applied_amount: 22.69, overpayment_amount: 0, payment_date: '2026-12-06T10:00:00.000Z', payment_method: 'Transferencia', payment_status: 'confirmed' },
  ];
  const orderedRides = expectedOrderedIds.map((id) => rides.find((r) => r.id === id));
  const sim = simulateFifoAllocations(orderedRides, 'IVA_13', payments);
  const res = assertPerRideDetails({
    taxMode: 'IVA_13',
    rides,
    payments,
    allocations: sim.allocations,
    expectedOrderedIds,
  });
  assert.deepEqual(res.details.billed_charges.map((b) => b.ride_id), expectedOrderedIds);
  assert.equal(res.details.billed_charges[0].payment_status, 'PAGADO');
  assert.equal(res.details.billed_charges[1].payment_status, 'PAGADO');
  assert.equal(res.details.billed_charges[2].payment_status, 'PENDIENTE');
  assert.equal(res.details.billed_charges[3].payment_status, 'PENDIENTE');
}

console.log('UNIT PASS [buildCompanyIndicatorDetails FIFO per-ride (10,20,100 rides, SIN_FACTURA/IVA_13/EFECTIVA_14_94, partials, historical+voided, post-partial ride, equal-timestamp UUID sort)]');
