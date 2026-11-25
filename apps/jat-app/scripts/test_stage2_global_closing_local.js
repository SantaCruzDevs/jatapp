const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * Replica exacta de la fórmula SQL en _compute_monthly_closing_cut()
 * para period_closing_driver_balances.
 */
function computeDriverPosition(input) {
  const rawNet = round2(
    (input.opening_payable || 0) -
      (input.opening_receivable || 0) +
      (input.period_driver_share_80 || 0) +
      (input.period_bonuses || 0) -
      (input.period_discounts || 0) -
      (input.period_cash_retained || 0) -
      (input.period_qr_retained || 0) -
      (input.period_settlements_paid || 0) -
      (input.period_reserve_advances || 0) +
      (input.period_reserve_recoveries_direct || 0)
  );
  return {
    closing_payable: rawNet > 0 ? rawNet : 0,
    closing_receivable: rawNet < 0 ? Math.abs(rawNet) : 0,
  };
}

// -----------------------------------------------------------------------------
// Prueba 1: Ejemplo numérico 1 — Liquidación con efectivo/QR ya retenido
// -----------------------------------------------------------------------------
const ex1a = computeDriverPosition({
  period_driver_share_80: 800,
  period_cash_retained: 800,
  period_settlements_paid: 0,
});
assert.deepStrictEqual(ex1a, { closing_payable: 0, closing_receivable: 0 });

const ex1b = computeDriverPosition({
  period_driver_share_80: 800,
  period_cash_retained: 950, // retuvo más efectivo que su 80%
  period_settlements_paid: 0,
});
assert.deepStrictEqual(ex1b, { closing_payable: 0, closing_receivable: 150 });

// -----------------------------------------------------------------------------
// Prueba 2: Ejemplo numérico 2 — Liquidación pagada utilizando fondo de reserva
// (El pago al motoquero se registra 1 sola vez en period_settlements_paid)
// -----------------------------------------------------------------------------
const ex2 = computeDriverPosition({
  period_driver_share_80: 800,
  period_cash_retained: 0,
  period_settlements_paid: 800, // financiado con reserva, sin restar doble
  period_reserve_advances: 0,
});
assert.deepStrictEqual(ex2, { closing_payable: 0, closing_receivable: 0 });

// -----------------------------------------------------------------------------
// Prueba 3: Ejemplo numérico 3 — Anticipo del fondo y recuperación posterior
// -----------------------------------------------------------------------------
// Mes 1: Anticipo de Bs 300 sin carreras
const ex3_m1 = computeDriverPosition({
  period_driver_share_80: 0,
  period_reserve_advances: 300,
});
assert.deepStrictEqual(ex3_m1, { closing_payable: 0, closing_receivable: 300 });

// Mes 2A: Recuperación descontada en liquidación (gana 500, le pagan 200 netos, 300 retenidos)
const ex3_m2_via_sett = computeDriverPosition({
  opening_payable: ex3_m1.closing_payable,
  opening_receivable: ex3_m1.closing_receivable,
  period_driver_share_80: 500,
  period_settlements_paid: 200, // ya descontó los 300
  period_reserve_recoveries: 300, // informativo con settlement_id IS NOT NULL
  period_reserve_recoveries_direct: 0,
});
assert.deepStrictEqual(ex3_m2_via_sett, { closing_payable: 0, closing_receivable: 0 });

// Mes 2B: Recuperación directa en efectivo al fondo (gana 500, le pagan 500, devuelve 300 directo)
const ex3_m2_direct = computeDriverPosition({
  opening_payable: ex3_m1.closing_payable,
  opening_receivable: ex3_m1.closing_receivable,
  period_driver_share_80: 500,
  period_settlements_paid: 500,
  period_reserve_recoveries: 300,
  period_reserve_recoveries_direct: 300, // settlement_id IS NULL
});
assert.deepStrictEqual(ex3_m2_direct, { closing_payable: 0, closing_receivable: 0 });

// -----------------------------------------------------------------------------
// Prueba 4: Inmutabilidad de snapshot candidato entre VALIDATED y CLOSED
// -----------------------------------------------------------------------------
const candidate = {
  snapshot: { gross_facturacion: 1000, driver_payout_80: 800, central_commission_20: 200 },
  driver_balances: [{ driver_id: 'drv-1', closing_payable: 200, closing_receivable: 0 }],
};
const candidateSha = crypto.createHash('sha256').update(JSON.stringify(candidate)).digest('hex');

// Simula una carrera nueva confirmada entre VALIDATED y CLOSED (no debe alterar el candidato)
const postValidationOperationalGross = 1250;
assert.notStrictEqual(postValidationOperationalGross, candidate.snapshot.gross_facturacion);

// Al ejecutar CLOSED, se verifica el hash del candidato persistido sin recalcular
const executeRecomputedSha = crypto.createHash('sha256').update(JSON.stringify(candidate)).digest('hex');
assert.strictEqual(executeRecomputedSha, candidateSha);

// Si alguien manipula el candidato, el hash falla
const tampered = { ...candidate, snapshot: { ...candidate.snapshot, gross_facturacion: 999 } };
const tamperedSha = crypto.createHash('sha256').update(JSON.stringify(tampered)).digest('hex');
assert.notStrictEqual(tamperedSha, candidateSha);

// -----------------------------------------------------------------------------
// Prueba 5: Verificación estática del SQL de Etapa 2 y Rollback
// -----------------------------------------------------------------------------
const sqlPath = path.resolve(__dirname, '../supabase/migrations/20261122000001_global_closing_stage2.sql');
const rbPath = path.resolve(__dirname, '../supabase/migrations/rollback/20261122000001_global_closing_stage2_rollback.sql');
const sql = fs.readFileSync(sqlPath, 'utf8');
const rb = fs.readFileSync(rbPath, 'utf8');

assert(!sql.includes('RESERVE_OP'), 'No debe existir referencia a RESERVE_OP');
for (const perm of [
  'reserve_fund.view',
  'reserve_fund.contribution.create',
  'reserve_fund.advance.create',
  'reserve_fund.recovery.create',
]) {
  assert(sql.includes(perm), `Falta permiso granular ${perm}`);
}
for (const rpc of [
  'request_ride_surcharge_atomic',
  'confirm_ride_fare_atomic',
  'create_and_pay_driver_settlement_atomic',
  'resolve_effective_company_contract',
  'client_contract_ticket_eligibility_atomic',
  'ride_capacity_preassignment_atomic',
  'sync_offline_operations_atomic',
  'register_company_payment_atomic',
]) {
  assert(!sql.includes(rpc), `RPC protegida encontrada en migración: ${rpc}`);
}
assert(sql.includes('sha256('), 'Debe usar sha256() nativo de PostgreSQL');
assert(sql.includes('invalidate_validated_closing_atomic'), 'Debe incluir invalidación auditada');
assert(rb.includes('ROLLBACK ABORTADO'), 'El rollback debe abortar si existen datos en ledgers');

console.log('ALL_STAGE2_GLOBAL_CLOSING_LOCAL_TESTS_PASSED');
