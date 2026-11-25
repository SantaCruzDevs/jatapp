import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Module from 'node:module';

// Mock @/lib/supabase/client and @/lib/utils/date-helpers before loading driver-settlements
interface RpcCall {
  fn: string;
  args: Record<string, unknown>;
}

const rpcCalls: RpcCall[] = [];
let nextRpcResponse: { data: unknown; error: { message: string } | null } = {
  data: '11111111-1111-4111-8111-111111111111',
  error: null,
};

const mockSupabaseClient = {
  rpc: async (fn: string, args: Record<string, unknown>) => {
    rpcCalls.push({ fn, args });
    return nextRpcResponse;
  },
  from: () => {
    throw new Error('Unexpected direct table query in isolated RPC unit test');
  },
};

const moduleAny = Module as unknown as {
  _load: (request: string, parent: NodeModule | null, isMain: boolean) => unknown;
};
const originalLoad = moduleAny._load;
const compiledRoot = path.resolve(__dirname, '..');

moduleAny._load = function patchedLoad(request: string, parent: NodeModule | null, isMain: boolean) {
  if (request === '@/lib/supabase/client') {
    return { createClient: () => mockSupabaseClient };
  }
  if (request.startsWith('@/')) {
    const mapped = path.join(compiledRoot, request.slice(2));
    return originalLoad.call(this, mapped, parent, isMain);
  }
  return originalLoad.call(this, request, parent, isMain);
};

import type { DriverSettlement } from '../types/database.types';

async function runTests() {
  // Dynamic require after Module._load hook is installed
  const svc = require('../lib/services/driver-settlements') as typeof import('../lib/services/driver-settlements');

  let passed = 0;
  const check = async (name: string, fn: () => void | Promise<void>) => {
    await fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  };

  await check('1. buildSettlementCreateFingerprint stability and sensitivity', () => {
    const base = {
      action: 'create_and_pay' as const,
      driver_id: 'drv-1',
      cutoff_at: '2026-11-23T12:00:00.000Z',
      ride_ids: ['r-2', 'r-1'],
      gross_amount: 100,
      driver_base_share: 80,
      cash_collected: 20,
      qr_collected: 0,
      ticket_collected: 0,
      bonus_amount: 0,
      final_net_balance: 60,
      result_type: 'motojat_paga' as const,
    };
    const fp1 = svc.buildSettlementCreateFingerprint(base);
    const fp2 = svc.buildSettlementCreateFingerprint({ ...base, ride_ids: ['r-1', 'r-2'] });
    assert.equal(fp1, fp2, 'ride_ids order should not alter fingerprint');

    const fpChangedBonus = svc.buildSettlementCreateFingerprint({ ...base, bonus_amount: 10, final_net_balance: 70 });
    assert.notEqual(fp1, fpChangedBonus, 'bonus change must alter fingerprint');

    const fpChangedAction = svc.buildSettlementCreateFingerprint({ ...base, action: 'create_closed' });
    assert.notEqual(fp1, fpChangedAction, 'action change must alter fingerprint');

    const fpChangedResult = svc.buildSettlementCreateFingerprint({ ...base, result_type: 'conciliado', final_net_balance: 0 });
    assert.notEqual(fp1, fpChangedResult, 'result_type change must alter fingerprint');
  });

  await check('2. buildRenditionConfirmFingerprint & buildVoidSettlementFingerprint', () => {
    const r1 = svc.buildRenditionConfirmFingerprint({
      settlement_id: 'st-1',
      received_amount: 50,
      rendition_reference: '  REC-01  ',
    });
    const r2 = svc.buildRenditionConfirmFingerprint({
      settlement_id: 'st-1',
      received_amount: 50,
      rendition_reference: 'REC-01',
    });
    const r3 = svc.buildRenditionConfirmFingerprint({
      settlement_id: 'st-1',
      received_amount: 55,
      rendition_reference: 'REC-01',
    });
    assert.equal(r1, r2);
    assert.notEqual(r1, r3);

    const v1 = svc.buildVoidSettlementFingerprint({ settlement_id: 'st-1', void_reason: '  Error de corte  ' });
    const v2 = svc.buildVoidSettlementFingerprint({ settlement_id: 'st-1', void_reason: 'Error de corte' });
    const v3 = svc.buildVoidSettlementFingerprint({ settlement_id: 'st-1', void_reason: 'Otro motivo' });
    assert.equal(v1, v2);
    assert.notEqual(v1, v3);
  });

  await check('3. resolveStableIdempotencyKey reuses key on retry and rotates on change', () => {
    let seq = 0;
    const gen = () => `key-${++seq}`;
    const first = svc.resolveStableIdempotencyKey(null, 'fp-a', gen);
    assert.equal(first.key, 'key-1');

    const retry = svc.resolveStableIdempotencyKey(first, 'fp-a', gen);
    assert.equal(retry.key, 'key-1', 'Retry with same fingerprint must reuse key');

    const changed = svc.resolveStableIdempotencyKey(retry, 'fp-b', gen);
    assert.equal(changed.key, 'key-2', 'Changed fingerprint must generate new key');
  });

  await check('4. validateRenditionInput covers exact, partial, excess, and short/missing reference', () => {
    const exact = svc.validateRenditionInput(125.5, '125.50', 'REC-CAJA-001');
    assert.equal(exact.valid, true);
    assert.equal(exact.receivedAmount, 125.5);
    assert.equal(exact.reference, 'REC-CAJA-001');

    const partial = svc.validateRenditionInput(125.5, '100.00', 'REC-CAJA-001');
    assert.equal(partial.valid, false);
    assert.ok(partial.error?.includes('125.50'));

    const excess = svc.validateRenditionInput(125.5, '150.00', 'REC-CAJA-001');
    assert.equal(excess.valid, false);

    const shortRef = svc.validateRenditionInput(125.5, '125.50', 'AB');
    assert.equal(shortRef.valid, false);

    const emptyRef = svc.validateRenditionInput(125.5, '125.50', '   ');
    assert.equal(emptyRef.valid, false);
  });

  await check('5. formatSettlementPaymentStatus handles all 5 statuses and conciliado', () => {
    assert.deepEqual(svc.formatSettlementPaymentStatus('pending_payment', 'motojat_paga'), {
      label: 'Pendiente de pago',
      tone: 'amber',
    });
    assert.deepEqual(svc.formatSettlementPaymentStatus('paid', 'motojat_paga'), {
      label: 'Pagado',
      tone: 'emerald',
    });
    assert.deepEqual(svc.formatSettlementPaymentStatus('pending_rendition', 'motoquero_rinde'), {
      label: 'Rendición pendiente',
      tone: 'rose',
    });
    assert.deepEqual(svc.formatSettlementPaymentStatus('rendition_received', 'motoquero_rinde'), {
      label: 'Rendición recibida',
      tone: 'emerald',
    });
    assert.deepEqual(svc.formatSettlementPaymentStatus('not_applicable', 'conciliado'), {
      label: 'No aplica / Conciliado',
      tone: 'sky',
    });
    assert.deepEqual(svc.formatSettlementPaymentStatus('pending_payment', 'conciliado'), {
      label: 'No aplica / Conciliado',
      tone: 'sky',
    });
  });

  await check('6. Service RPCs pass idempotency_key and handle errors cleanly', async () => {
    rpcCalls.length = 0;
    nextRpcResponse = { data: 'st-created-1', error: null };

    const createRes = await svc.createDriverSettlementAtomic({
      driver_id: 'drv-1',
      cutoff_at: '2026-11-23T12:00:00.000Z',
      bonus_amount: 0,
      discount_amount: 0,
      status: 'closed',
      idempotency_key: 'idem-create-1',
    });
    assert.equal(createRes.settlementId, 'st-created-1');
    assert.equal(createRes.error, null);
    assert.equal(rpcCalls[0].fn, 'create_driver_settlement_atomic');
    assert.equal(rpcCalls[0].args.p_idempotency_key, 'idem-create-1');

    const payRes = await svc.createAndPayDriverSettlementAtomic({
      driver_id: 'drv-1',
      cutoff_at: '2026-11-23T12:00:00.000Z',
      bonus_amount: 10,
      idempotency_key: 'idem-pay-1',
    });
    assert.equal(payRes.settlementId, 'st-created-1');
    assert.equal(rpcCalls[1].fn, 'create_and_pay_driver_settlement_atomic');
    assert.equal(rpcCalls[1].args.p_idempotency_key, 'idem-pay-1');

    const rendRes = await svc.confirmDriverRenditionAtomic({
      settlement_id: 'st-rend-1',
      received_amount: 45,
      rendition_reference: 'REC-777',
      idempotency_key: 'idem-rend-1',
    });
    assert.equal(rendRes.settlementId, 'st-created-1');
    assert.equal(rpcCalls[2].fn, 'confirm_driver_rendition_atomic');
    assert.equal(rpcCalls[2].args.p_received_amount, 45);
    assert.equal(rpcCalls[2].args.p_rendition_reference, 'REC-777');
    assert.equal(rpcCalls[2].args.p_idempotency_key, 'idem-rend-1');

    const voidRes = await svc.voidDriverSettlementAtomic('st-void-1', 'Error en corte', 'idem-void-1');
    assert.equal(voidRes.settlementId, 'st-created-1');
    assert.equal(rpcCalls[3].fn, 'void_driver_settlement_atomic');
    assert.equal(rpcCalls[3].args.p_void_reason, 'Error en corte');
    assert.equal(rpcCalls[3].args.p_idempotency_key, 'idem-void-1');

    // Validation rejection before RPC
    const badVoid = await svc.voidDriverSettlementAtomic('st-void-1', 'ab', 'idem-void-2');
    assert.ok(badVoid.error !== null);
    assert.equal(rpcCalls.length, 4, 'Invalid void reason must not call RPC');

    // RPC error propagation
    nextRpcResponse = { data: null, error: { message: 'Idempotency key conflict' } };
    const conflictRes = await svc.confirmDriverRenditionAtomic({
      settlement_id: 'st-rend-1',
      received_amount: 45,
      rendition_reference: 'REC-777',
      idempotency_key: 'idem-rend-conflict',
    });
    assert.equal(conflictRes.settlementId, null);
    assert.equal(conflictRes.error?.message, 'Idempotency key conflict');
  });

  await check('7. Historical settlement fixtures (Staging IDs & historical discount) remain compatible', () => {
    const hist1: DriverSettlement = {
      id: '50c50c7a-17a5-4f9c-8288-d379f9b25611',
      driver_id: 'drv-hist-1',
      settlement_code: 'LIQ-HIST-001',
      period_start: '2026-11-16T00:00:00Z',
      period_end: '2026-11-20T23:59:59Z',
      cutoff_at: '2026-11-20T23:59:59Z',
      total_rides: 1,
      gross_amount: 75,
      driver_commission_pct: 80,
      central_commission_pct: 20,
      driver_payout_amount: 60,
      central_commission_amount: 15,
      driver_base_share: 60,
      cash_collected: 0,
      qr_collected: 0,
      ticket_collected: 75,
      bonus_amount: 0,
      discount_amount: 0,
      final_net_balance: 60,
      result_type: 'motojat_paga',
      status: 'closed',
      settlement_status: 'closed',
      payment_status: 'paid',
      settled_by: 'admin-1',
      created_at: '2026-11-20T23:59:59Z',
      updated_at: '2026-11-20T23:59:59Z',
    };

    const hist2: DriverSettlement = {
      id: '84082c70-4b1a-4b62-9354-44e8febf5c6c',
      driver_id: 'drv-hist-2',
      settlement_code: 'LIQ-HIST-001',
      period_start: '2026-11-16T00:00:00Z',
      period_end: '2026-11-21T23:59:59Z',
      cutoff_at: '2026-11-21T23:59:59Z',
      total_rides: 15,
      gross_amount: 732.5,
      driver_commission_pct: 80,
      central_commission_pct: 20,
      driver_payout_amount: 586,
      central_commission_amount: 146.5,
      driver_base_share: 586,
      cash_collected: 0,
      qr_collected: 0,
      ticket_collected: 732.5,
      bonus_amount: 0,
      discount_amount: 15,
      discount_reason: 'Descuento histórico de prueba',
      final_net_balance: 586,
      result_type: 'motojat_paga',
      status: 'closed',
      settlement_status: 'closed',
      payment_status: 'paid',
      settled_by: 'admin-1',
      paid_by: 'admin-1',
      idempotency_key: null,
      request_fingerprint: null,
      void_idempotency_key: null,
      void_request_fingerprint: null,
      rendition_idempotency_key: null,
      rendition_request_fingerprint: null,
      created_at: '2026-11-21T23:59:59Z',
      updated_at: '2026-11-21T23:59:59Z',
    };

    assert.equal(svc.formatSettlementPaymentStatus(hist1.payment_status, hist1.result_type).label, 'Pagado');
    assert.equal(svc.formatSettlementPaymentStatus(hist2.payment_status, hist2.result_type).label, 'Pagado');
    assert.equal(hist2.discount_amount, 15);
  });

  await check('8. formatDriverPortalSettlementBadge covers all 5 payment statuses plus voided and draft', () => {
    assert.equal(
      svc.formatDriverPortalSettlementBadge({ status: 'closed', settlement_status: 'closed', payment_status: 'pending_payment', result_type: 'motojat_paga' }).label,
      'Pendiente de pago'
    );
    assert.equal(
      svc.formatDriverPortalSettlementBadge({ status: 'closed', settlement_status: 'closed', payment_status: 'paid', result_type: 'motojat_paga' }).label,
      'Pagado'
    );
    assert.equal(
      svc.formatDriverPortalSettlementBadge({ status: 'closed', settlement_status: 'closed', payment_status: 'pending_rendition', result_type: 'motoquero_rinde' }).label,
      'Rendición pendiente'
    );
    assert.equal(
      svc.formatDriverPortalSettlementBadge({ status: 'closed', settlement_status: 'closed', payment_status: 'rendition_received', result_type: 'motoquero_rinde' }).label,
      'Rendición recibida'
    );
    assert.equal(
      svc.formatDriverPortalSettlementBadge({ status: 'closed', settlement_status: 'closed', payment_status: 'not_applicable', result_type: 'conciliado' }).label,
      'Conciliado'
    );
    assert.equal(
      svc.formatDriverPortalSettlementBadge({ status: 'voided', settlement_status: 'voided', payment_status: 'pending_payment', result_type: 'motojat_paga' }).label,
      'Anulado'
    );
    assert.equal(
      svc.formatDriverPortalSettlementBadge({ status: 'draft', settlement_status: 'draft', payment_status: 'pending_payment', result_type: 'motojat_paga' }).label,
      'Borrador'
    );
  });

  await check('9. computePreSettlementTotals rounds per ride (2 rides of Bs. 12.53 => 20.04, not 20.05)', () => {
    const twoRides = svc.computePreSettlementTotals([
      { total_fare: 12.53, payment_method: 'Ticket' },
      { total_fare: 12.53, payment_method: 'Efectivo' },
    ], 80);
    assert.equal(twoRides.gross_amount, 25.06);
    assert.equal(twoRides.driver_base_share, 20.04);
    assert.equal(twoRides.central_commission_amount, 5.02);
    assert.equal(twoRides.cash_collected, 12.53);
    assert.equal(twoRides.ticket_collected, 12.53);
    assert.equal(twoRides.gross_net_balance, 7.51);

    const mixedRides = svc.computePreSettlementTotals([
      { total_fare: 12.53, payment_method: 'Efectivo' },
      { total_fare: 12.53, payment_method: 'QR' },
      { total_fare: 10.11, payment_method: 'Ticket' },
    ], 80);
    // 10.02 + 10.02 + 8.09 = 28.13 (aggregate 35.17 * 0.80 = 28.136 -> 28.14)
    assert.equal(mixedRides.gross_amount, 35.17);
    assert.equal(mixedRides.driver_base_share, 28.13);
    assert.equal(mixedRides.central_commission_amount, 7.04);
    assert.equal(mixedRides.gross_net_balance, Number((28.13 - 12.53 - 12.53).toFixed(2)));
  });

  await check('10. canManageDriverSettlements authorizes SUPERADMIN, ADMIN, SUPERVISOR and blocks OPERATOR', () => {
    assert.equal(svc.canManageDriverSettlements('SUPERADMIN'), true);
    assert.equal(svc.canManageDriverSettlements('ADMIN'), true);
    assert.equal(svc.canManageDriverSettlements('SUPERVISOR'), true);
    assert.equal(svc.canManageDriverSettlements('supervisor'), true);
    assert.equal(svc.canManageDriverSettlements('OPERATOR'), false);
    assert.equal(svc.canManageDriverSettlements('DRIVER'), false);
    assert.equal(svc.canManageDriverSettlements(null), false);
  });

  await check('11. Conciliado confirmation message is present in drivers/page.tsx', () => {
    const driversPagePath = path.join('D:', 'Antigravity Projects', 'workspace', 'JATapp', 'apps', 'jat-app', 'app', '(dashboard)', 'drivers', 'page.tsx');
    const content = fs.readFileSync(driversPagePath, 'utf8');
    assert.ok(
      content.includes('Las liquidaciones quedarán cerradas como conciliadas en Bs. 0,00 (sin movimiento monetario).'),
      'Expected conciliado confirmation text in drivers/page.tsx'
    );
  });

  console.log(`\nALL ${passed} UNIT TESTS PASSED.`);
}

runTests().catch((err) => {
  console.error('TEST FAILURE:', err);
  process.exit(1);
});
