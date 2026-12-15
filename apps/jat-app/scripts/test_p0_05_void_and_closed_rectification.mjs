import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');

const MIG_PATHS = [
  '20261003000002_company_payment_allocations.sql',
  '20261121000001_bitemporal_event_ledgers.sql',
  '20261122000001_global_closing_stage2.sql',
  '20261124000002_global_closing_fase_c1.sql',
  '20261210000003_p0_01_register_company_payment_tax_mode.sql',
  '20261214000001_p0_01_1_effective_tax_mode_fifo.sql',
  '20261214000002_p0_04_global_closing_tax_and_overpayments.sql',
  '20261214000003_p0_03_closing_persistence_and_annual_p0_04.sql',
].map((f) => path.join(APP_DIR, 'supabase', 'migrations', f));

const MIG_P0_05 = path.join(APP_DIR, 'supabase', 'migrations', '20261214000004_p0_05_void_and_closed_rectification.sql');
const RB_P0_05 = path.join(APP_DIR, 'supabase', 'migrations', 'rollback', '20261214000004_p0_05_void_and_closed_rectification_rollback.sql');

const CONTAINER = 'jatapp_p005_test_pg17';
const DB = 'jatapp_p005_test';
const PASS = 'pg17_p005_local';

function runDocker(args) {
  return execFileSync('docker', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
}

function psql(sql, dbName = DB) {
  return execFileSync(
    'docker',
    ['exec', '-i', CONTAINER, 'psql', '-U', 'postgres', '-d', dbName, '-X', '-t', '-A', '-v', 'ON_ERROR_STOP=1'],
    { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }
  ).trim();
}

function psqlAs(userId, sql, dbName = DB) {
  const out = psql(`
    BEGIN;
    SELECT set_config('request.jwt.claims', json_build_object('sub', '${userId}', 'role', 'authenticated')::text, true);
    SET LOCAL ROLE authenticated;
    ${sql}
    COMMIT;
  `, dbName);
  const lines = out.split(/\r?\n/);
  return lines.slice(3, -1).join('\n').trim();
}

async function psqlAsAsync(userId, sql, dbName = DB) {
  const fullSql = `
    BEGIN;
    SELECT set_config('request.jwt.claims', json_build_object('sub', '${userId}', 'role', 'authenticated')::text, true);
    SET LOCAL ROLE authenticated;
    ${sql}
    COMMIT;
  `;
  const { stdout } = await execFileAsync(
    'docker',
    ['exec', '-i', CONTAINER, 'psql', '-U', 'postgres', '-d', dbName, '-X', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-c', fullSql],
    { encoding: 'utf8' }
  );
  const lines = stdout.trim().split(/\r?\n/);
  return lines.slice(3, -1).join('\n').trim();
}

async function waitReady() {
  for (let i = 0; i < 40; i++) {
    try {
      execFileSync('docker', ['exec', CONTAINER, 'psql', '-U', 'postgres', '-d', DB, '-c', 'SELECT 1'], { stdio: 'ignore' });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 400));
    }
  }
  throw new Error('PG17 container not ready');
}

function initBaseSchema(dbName) {
  psql(`
    DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE service_role NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT NULLIF(btrim(COALESCE(current_setting('request.jwt.claims', true)::jsonb ->> 'sub', '')), '')::uuid;
    $$;
    CREATE TABLE public.profiles (id uuid PRIMARY KEY, full_name text, email text, role varchar NOT NULL, is_active boolean DEFAULT true);
    CREATE TABLE public.user_permissions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), profile_id uuid REFERENCES public.profiles(id), permission_key text NOT NULL);
    CREATE TABLE public.companies (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_name text NOT NULL, tax_mode varchar(20) NOT NULL DEFAULT 'SIN_FACTURA', status text NOT NULL DEFAULT 'active');
    CREATE TABLE public.company_users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid REFERENCES public.companies(id), profile_id uuid REFERENCES public.profiles(id));
    CREATE TABLE public.drivers (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), profile_id uuid REFERENCES public.profiles(id));
    CREATE TABLE public.driver_settlements (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), driver_id uuid REFERENCES public.drivers(id),
      settlement_code text, period_start timestamptz, period_end timestamptz,
      gross_amount numeric(12,2) DEFAULT 0.00, driver_payout_amount numeric(12,2) DEFAULT 0.00,
      bonus_amount numeric(12,2) DEFAULT 0.00, discount_amount numeric(12,2) DEFAULT 0.00,
      final_net_balance numeric(10,2) DEFAULT 80.00, result_type text, status text DEFAULT 'completed',
      settlement_status text DEFAULT 'closed', payment_status text DEFAULT 'pending_payment',
      rendition_received_amount numeric(12,2) DEFAULT 0.00, paid_at timestamptz, rendition_received_at timestamptz, voided_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.rides (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid REFERENCES public.companies(id), driver_id uuid REFERENCES public.drivers(id),
      status text NOT NULL DEFAULT 'completed', payment_method text NOT NULL DEFAULT 'Ticket', effective_tax_mode varchar(20),
      initial_fare numeric(10,2) NOT NULL DEFAULT 0.00, wait_time_cost numeric(10,2) DEFAULT 0.00, surcharge_amount numeric(10,2) DEFAULT 0.00,
      surcharge_status text, fare_status text DEFAULT 'confirmed', total_fare numeric(10,2) NOT NULL DEFAULT 0.00,
      is_settled boolean DEFAULT false, settlement_id uuid, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.company_settlements (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid REFERENCES public.companies(id), settlement_status text NOT NULL DEFAULT 'closed', final_accumulated_balance numeric(10,2) DEFAULT 0.00, tax_amount numeric(10,2) DEFAULT 0.00, period_end timestamptz DEFAULT now(), closed_at timestamptz DEFAULT now());
    CREATE TABLE public.company_settlement_items (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), settlement_id uuid REFERENCES public.company_settlements(id), ride_id uuid UNIQUE REFERENCES public.rides(id), created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE public.company_adjustments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid REFERENCES public.companies(id), adjustment_type text NOT NULL, amount numeric(10,2) NOT NULL, adjustment_status text NOT NULL DEFAULT 'pending', reason text, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE public.company_payments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES public.companies(id),
      amount numeric(10,2) NOT NULL, applied_amount numeric(10,2) NOT NULL, overpayment_amount numeric(10,2) NOT NULL DEFAULT 0.00,
      payment_date timestamptz NOT NULL DEFAULT now(), payment_method varchar(50) NOT NULL, reference_number varchar(100), notes text,
      registered_by uuid, idempotency_key varchar(100) UNIQUE, payment_status varchar(50) NOT NULL DEFAULT 'confirmed', voided_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.company_credit_movements (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES public.companies(id), payment_id uuid REFERENCES public.company_payments(id), settlement_id uuid, source_credit_movement_id uuid, credit_type text NOT NULL, amount numeric(10,2) NOT NULL, balance_after numeric(10,2) NOT NULL, reason text, created_by uuid, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE public.system_settings (key text PRIMARY KEY, value text NOT NULL, description text);
    CREATE TABLE public.period_closings (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), period_start timestamptz NOT NULL, period_end timestamptz NOT NULL,
      closed_at timestamptz, closed_by uuid, total_billing numeric(10,2) DEFAULT 0, total_cash numeric(10,2) DEFAULT 0,
      total_qr numeric(10,2) DEFAULT 0, total_ticket numeric(10,2) DEFAULT 0, total_company_payments numeric(10,2) DEFAULT 0,
      total_adjustments numeric(10,2) DEFAULT 0, total_driver_settlements numeric(10,2) DEFAULT 0, net_operating_result numeric(10,2) DEFAULT 0,
      audit_payload jsonb, created_at timestamptz NOT NULL DEFAULT now(), CONSTRAINT unq_period_closings_range UNIQUE (period_start, period_end)
    );
    CREATE OR REPLACE FUNCTION public.get_user_role() RETURNS varchar LANGUAGE sql STABLE SECURITY DEFINER AS $$
      SELECT role FROM public.profiles WHERE id = auth.uid() AND is_active = true;
    $$;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.company_payments TO authenticated, service_role;
  `, dbName);
  for (const m of MIG_PATHS) {
    psql(fs.readFileSync(m, 'utf8'), dbName);
  }
}

try {
  try { runDocker(['rm', '-f', CONTAINER]); } catch {}
  runDocker(['run', '-d', '--name', CONTAINER, '-e', `POSTGRES_PASSWORD=${PASS}`, '-e', `POSTGRES_DB=${DB}`, 'postgres:17-alpine']);
  await waitReady();

  initBaseSchema(DB);
  psql(fs.readFileSync(MIG_P0_05, 'utf8'));

  const SUPER = '11111111-1111-1111-1111-111111111111';
  const ADMIN = '22222222-2222-2222-2222-222222222222';
  const SUP = '33333333-3333-3333-3333-333333333333';
  const OPER = '44444444-4444-4444-4444-444444444444';
  const DRV = '55555555-5555-5555-5555-555555555555';
  const CLIENT = '66666666-6666-6666-6666-666666666666';
  const INACTIVE_ADMIN = '77777777-7777-7777-7777-777777777777';
  const COMP_A = 'aaaa1111-1111-1111-1111-111111111111';
  const COMP_B = 'bbbb2222-2222-2222-2222-222222222222';

  psql(`
    INSERT INTO public.profiles(id, role, full_name, is_active) VALUES
      ('${SUPER}', 'SUPERADMIN', 'Super', TRUE),
      ('${ADMIN}', 'ADMIN', 'Admin', TRUE),
      ('${SUP}', 'SUPERVISOR', 'Sup', TRUE),
      ('${OPER}', 'OPERATOR', 'Oper', TRUE),
      ('${DRV}', 'DRIVER', 'Drv', TRUE),
      ('${CLIENT}', 'CLIENT_USER', 'Cli', TRUE),
      ('${INACTIVE_ADMIN}', 'ADMIN', 'Inactive', FALSE);
    INSERT INTO public.drivers(id, profile_id) VALUES ('${DRV}', '${DRV}');
    INSERT INTO public.companies(id, business_name, tax_mode) VALUES
      ('${COMP_A}', 'CoA_IVA13', 'IVA_13'),
      ('${COMP_B}', 'CoB_SIN', 'SIN_FACTURA');
    UPDATE public.system_settings SET value = '2026-09' WHERE key = 'GLOBAL_CLOSING_OPENING_MONTH';
    -- Seed driver settlement to verify 80/20 invariance
    INSERT INTO public.driver_settlements(id, driver_id, gross_amount, driver_payout_amount, final_net_balance, settlement_status)
    VALUES ('dddd1111-1111-1111-1111-111111111111', '${DRV}', 100.00, 80.00, 80.00, 'closed');
  `);

  // =========================================================================
  // A. PAGOS Y DEUDA
  // =========================================================================
  // Seed 2 rides for COMP_A (500 + 500 = 1000 base + 13% = 1130.00 total debt)
  psql(`
    INSERT INTO public.rides(company_id, driver_id, payment_method, status, total_fare, effective_tax_mode, created_at, updated_at) VALUES
      ('${COMP_A}', '${DRV}', 'Ticket', 'completed', 500.00, 'IVA_13', '2026-10-10T16:00:00Z', '2026-10-10T16:00:00Z'),
      ('${COMP_A}', '${DRV}', 'Ticket', 'completed', 500.00, 'IVA_13', '2026-10-12T16:00:00Z', '2026-10-12T16:00:00Z');
  `);

  // A1: Reject payment > pending debt (1200 > 1130) with exact message (debt, entered, diff)
  let overpayRejected = false;
  try {
    psqlAs(ADMIN, `SELECT public.register_company_payment_atomic('${COMP_A}'::uuid, 1200.00, 'TRANSFER', 'idem-over-1200', 'REF-O', 'Sobre');`);
  } catch (e) {
    const msg = String(e.stderr || e.message);
    assert.ok(msg.includes('supera la deuda pendiente'));
    assert.ok(msg.includes('1130.00') && msg.includes('1200.00') && msg.includes('70.00'));
    overpayRejected = true;
  }
  assert.ok(overpayRejected);
  assert.equal(Number(psql(`SELECT COUNT(*) FROM public.company_credit_movements;`)), 0);

  // A2: Normal payment (600.00 <= 1130.00)
  const pay1Id = psqlAs(ADMIN, `SELECT public.register_company_payment_atomic('${COMP_A}'::uuid, 600.00, 'TRANSFER', 'idem-pay-600', 'REF-600', 'Pago 1')::text;`);
  assert.equal(Number(psql(`SELECT COUNT(*) FROM public.company_payment_allocations WHERE payment_id = '${pay1Id}'::uuid;`)), 2);

  // A3: Concurrent dual payments that individually <= 530.00 remaining, together > 530.00 (400 + 400 = 800 > 530)
  const [c1, c2] = await Promise.allSettled([
    psqlAsAsync(ADMIN, `SELECT public.register_company_payment_atomic('${COMP_A}'::uuid, 400.00, 'TRANSFER', 'idem-conc-1', 'R1', 'C1')::text;`),
    psqlAsAsync(SUPER, `SELECT public.register_company_payment_atomic('${COMP_A}'::uuid, 400.00, 'TRANSFER', 'idem-conc-2', 'R2', 'C2')::text;`),
  ]);
  const fulfilled = [c1, c2].filter((r) => r.status === 'fulfilled');
  const rejected = [c1, c2].filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.ok(String(rejected[0].reason?.stderr || rejected[0].reason?.message).includes('supera la deuda pendiente'));
  const winnerPayId = fulfilled[0].value.trim();

  // A4: Ordinary void of winnerPayId (400.00) + debt restoration + allocations preserved + double void rejected + idempotency
  const voidRes = JSON.parse(psqlAs(ADMIN, `SELECT public.void_company_payment_atomic('${winnerPayId}'::uuid, 'Error de monto', 'idem-void-win')::text;`));
  assert.equal(voidRes.payment_status, 'voided');
  assert.equal(voidRes.idempotent_replay, false);
  // Historical allocations preserved!
  assert.ok(Number(psql(`SELECT COUNT(*) FROM public.company_payment_allocations WHERE payment_id = '${winnerPayId}'::uuid;`)) >= 1);
  // Idempotent replay
  const voidReplay = JSON.parse(psqlAs(ADMIN, `SELECT public.void_company_payment_atomic('${winnerPayId}'::uuid, 'Error de monto', 'idem-void-win')::text;`));
  assert.equal(voidReplay.idempotent_replay, true);
  // Fingerprint conflict (23505)
  let fpConflict = false;
  try {
    psqlAs(ADMIN, `SELECT public.void_company_payment_atomic('${winnerPayId}'::uuid, 'Otro motivo', 'idem-void-win');`);
  } catch (e) {
    assert.ok(String(e.stderr || e.message).includes('Conflicto de idempotencia'));
    fpConflict = true;
  }
  assert.ok(fpConflict);
  // Double void rejected
  let doubleVoid = false;
  try {
    psqlAs(ADMIN, `SELECT public.void_company_payment_atomic('${winnerPayId}'::uuid, 'Reintento sin clave', 'idem-void-win-2');`);
  } catch (e) {
    assert.ok(String(e.stderr || e.message).includes('ya fue anulado'));
    doubleVoid = true;
  }
  assert.ok(doubleVoid);
  // Debt restored: can pay remaining 530.00 now!
  const payRestId = psqlAs(ADMIN, `SELECT public.register_company_payment_atomic('${COMP_A}'::uuid, 530.00, 'TRANSFER', 'idem-pay-530', 'REF-530', 'Resto')::text;`);
  assert.ok(payRestId.length === 36);
  // Void both pay1Id & payRestId so COMP_A has 0 payments for clean Section B/C setup, or keep clean DB
  console.log('SECTION A PASS: Overpay rejection, concurrent serialization, ordinary void, FIFO restoration, idempotency & 23505');

  // =========================================================================
  // B. TRATAMIENTO TEMPORAL (25-Oct payment voided 03-Nov while Oct is OPEN)
  // =========================================================================
  // Close 2026-09 cleanly first
  const s9p = JSON.parse(psqlAs(SUPER, `SELECT public.prepare_monthly_closing_atomic(2026, 9, 'p-26-09')::text;`));
  psqlAs(SUPER, `SELECT public.validate_monthly_closing_atomic('${s9p.closing_id}'::uuid, 'v-26-09')::text;`);
  psqlAs(SUPER, `SELECT public.execute_monthly_closing_atomic('${s9p.closing_id}'::uuid, 'e-26-09')::text;`);

  // Insert COMP_B ride in 2026-10 (200.00 SIN_FACTURA) + payment on 2026-10-25, plus an Oct 15 payment for COMP_A (500.00)
  psql(`
    INSERT INTO public.rides(company_id, driver_id, payment_method, status, total_fare, effective_tax_mode, created_at, updated_at)
    VALUES ('${COMP_B}', '${DRV}', 'Ticket', 'completed', 200.00, 'SIN_FACTURA', '2026-10-20T16:00:00Z', '2026-10-20T16:00:00Z');
  `);
  const octCompAPay1 = psql(`
    INSERT INTO public.company_payments(company_id, amount, applied_amount, overpayment_amount, payment_date, payment_method, registered_by, idempotency_key, payment_status, created_at)
    VALUES ('${COMP_A}', 600.00, 600.00, 0.00, '2026-10-15T16:00:00Z', 'TRANSFER', '${ADMIN}', 'idem-oct-15-compa-1', 'confirmed', '2026-10-15T16:00:00Z')
    RETURNING id;
  `).split(/\r?\n/)[0].trim();
  const octCompAPay2 = psql(`
    INSERT INTO public.company_payments(company_id, amount, applied_amount, overpayment_amount, payment_date, payment_method, registered_by, idempotency_key, payment_status, created_at)
    VALUES ('${COMP_A}', 530.00, 530.00, 0.00, '2026-10-16T16:00:00Z', 'TRANSFER', '${ADMIN}', 'idem-oct-16-compa-2', 'confirmed', '2026-10-16T16:00:00Z')
    RETURNING id;
  `).split(/\r?\n/)[0].trim();
  const octPayId = psql(`
    INSERT INTO public.company_payments(company_id, amount, applied_amount, overpayment_amount, payment_date, payment_method, registered_by, idempotency_key, payment_status, created_at)
    VALUES ('${COMP_B}', 200.00, 200.00, 0.00, '2026-10-25T16:00:00Z', 'TRANSFER', '${ADMIN}', 'idem-oct-25', 'confirmed', '2026-10-25T16:00:00Z')
    RETURNING id;
  `).split(/\r?\n/)[0].trim();
  // Capture pre-void cutoff timestamp, then void on "Nov 3" (void_company_payment_atomic uses clock_timestamp(), which is >= 2026-11-01, i.e. after October!)
  const preVoidCutoff = psql(`SELECT clock_timestamp()::text;`);
  await new Promise((r) => setTimeout(r, 30));
  const octVoidRes = JSON.parse(psqlAs(ADMIN, `SELECT public.void_company_payment_atomic('${octPayId}'::uuid, 'Anulado en noviembre/diciembre', 'idem-void-oct25')::text;`));
  assert.equal(octVoidRes.payment_status, 'voided');
  // Historical cutoff BEFORE void still sees 200.00 + 1130.00 = 1330.00 in October!
  const cutBeforeVoid = JSON.parse(psql(`SELECT public._compute_monthly_closing_cut(2026, 10, '${preVoidCutoff}'::timestamptz)::text;`));
  assert.equal(Number(cutBeforeVoid.snapshot.period_corporate_payments), 1330.00);
  // Current cutoff AFTER void excludes octPayId from October (only COMP_A's 1130.00 remains)!
  const cutAfterVoidOct = JSON.parse(psql(`SELECT public._compute_monthly_closing_cut(2026, 10, clock_timestamp())::text;`));
  assert.equal(Number(cutAfterVoidOct.snapshot.period_corporate_payments), 1130.00);
  // November cut does NOT miscount the voided October payment!
  // (Verify voided_at >= 2026-11-01 and effective_at in company_financial_events preserved real voided_at)
  const evMeta = JSON.parse(psql(`SELECT json_build_object('event_type', event_type, 'eff_after_oct', effective_at >= '2026-11-01T04:00:00Z'::timestamptz)::text FROM public.company_financial_events WHERE entity_id = '${octPayId}'::uuid AND event_type = 'VOIDED';`));
  assert.equal(evMeta.event_type, 'VOIDED');
  assert.equal(evMeta.eff_after_oct, true);
  console.log('SECTION B PASS: Oct payment voided post-Oct excluded from Oct closing, real voided_at/effective_at preserved, historical cutoff respected');

  // =========================================================================
  // C & D. RECTIFICACIÓN DE CIERRES CLOSED + RBAC + SEGURIDAD
  // =========================================================================
  // Close 2026-10 (V1: COMP_A paid 1130.00, COMP_B unpaid 200.00 => period_corporate_payments = 1130.00, closing_receivables = 200.00)
  const s10p = JSON.parse(psqlAs(SUPER, `SELECT public.prepare_monthly_closing_atomic(2026, 10, 'p-26-10')::text;`));
  psqlAs(SUPER, `SELECT public.validate_monthly_closing_atomic('${s10p.closing_id}'::uuid, 'v-26-10')::text;`);
  const s10e = JSON.parse(psqlAs(SUPER, `SELECT public.execute_monthly_closing_atomic('${s10p.closing_id}'::uuid, 'e-26-10')::text;`));
  assert.equal(s10e.status, 'CLOSED');

  // Ordinary void on CLOSED period rejected!
  let ordVoidClosedRejected = false;
  try {
    psqlAs(ADMIN, `SELECT public.void_company_payment_atomic('${octCompAPay1}'::uuid, 'Intento ordinario', 'idem-ord-closed');`);
  } catch (e) {
    assert.ok(String(e.stderr || e.message).includes('período cerrado'));
    ordVoidClosedRejected = true;
  }
  assert.ok(ordVoidClosedRejected);

  // D: Unauthorized roles rejected on correct_closed_period_payment_atomic & inactive ADMIN rejected
  for (const uid of [SUP, OPER, DRV, CLIENT, INACTIVE_ADMIN]) {
    let denied = false;
    try {
      psqlAs(uid, `SELECT public.correct_closed_period_payment_atomic('${octCompAPay1}'::uuid, 'Intento no autorizado', 'idem-unauth-${uid}');`);
    } catch (e) {
      assert.ok(String(e.stderr || e.message).includes('Permiso denegado') || String(e.stderr || e.message).includes('42501'));
      denied = true;
    }
    assert.ok(denied, `Expected 42501 for ${uid}`);
  }
  // ADMIN cannot call general reopen_global_closing_atomic (REOPEN remains SUPERADMIN-only)
  let adminReopenDenied = false;
  try {
    psqlAs(ADMIN, `SELECT public.reopen_global_closing_atomic('${s10p.closing_id}'::uuid, 'Intento ADMIN reopen general', 'idem-adm-reopen');`);
  } catch (e) {
    assert.ok(String(e.stderr || e.message).includes('Solo SUPERADMIN'));
    adminReopenDenied = true;
  }
  assert.ok(adminReopenDenied);
  // Private _reopen_closing_internal cannot be called directly by authenticated
  let privDenied = false;
  try {
    psqlAs(SUPER, `SELECT public._reopen_closing_internal('${s10p.closing_id}'::uuid, 'Direct call test', '${SUPER}'::uuid, '{}'::jsonb);`);
  } catch (e) {
    assert.ok(String(e.stderr || e.message).includes('permission denied'));
    privDenied = true;
  }
  assert.ok(privDenied);

  // C: Prepare & VALIDATE 2026-11 to test automatic invalidation of later VALIDATED closing!
  const s11p = JSON.parse(psqlAs(SUPER, `SELECT public.prepare_monthly_closing_atomic(2026, 11, 'p-26-11')::text;`));
  const s11v = JSON.parse(psqlAs(SUPER, `SELECT public.validate_monthly_closing_atomic('${s11p.closing_id}'::uuid, 'v-26-11')::text;`));
  assert.equal(s11v.status, 'VALIDATED');

  // Execute exceptional correction as ADMIN on octCompAPay1 (600.00 in 2026-10)
  const rectRes = JSON.parse(psqlAs(ADMIN, `
    SELECT public.correct_closed_period_payment_atomic('${octCompAPay1}'::uuid, 'Rectificación autorizada por ADMIN', 'idem-rect-adm-1')::text;
  `));
  assert.equal(rectRes.original_closing_status, 'REOPENED');
  assert.equal(rectRes.corrected_closing_status, 'CLOSED');
  assert.equal(Number(rectRes.original_payments), 1130.00);
  assert.equal(Number(rectRes.corrected_payments), 530.00);
  assert.equal(Number(rectRes.original_closing_receivables), 200.00);
  assert.equal(Number(rectRes.corrected_closing_receivables), 800.00);

  // Verify V1 REOPENED + snapshot V1 intact + V2 CLOSED + snapshot V2 valid + Nov VALIDATED invalidated to DRAFT!
  assert.equal(psql(`SELECT status FROM public.period_closings WHERE id = '${s10p.closing_id}'::uuid;`), 'REOPENED');
  assert.equal(Number(psql(`SELECT period_corporate_payments FROM public.period_closing_snapshots WHERE closing_id = '${s10p.closing_id}'::uuid;`)), 1130.00);
  assert.equal(psql(`SELECT previous_version_id::text FROM public.period_closings WHERE id = '${rectRes.corrected_closing_id}'::uuid;`), s10p.closing_id);
  assert.equal(psql(`SELECT status FROM public.period_closings WHERE id = '${s11p.closing_id}'::uuid;`), 'DRAFT');
  assert.ok(Number(psql(`SELECT COUNT(*) FROM public.period_closing_audit_log WHERE closing_id = '${rectRes.corrected_closing_id}'::uuid AND action = 'RECTIFIED_PAYMENT';`)) === 1);

  // Idempotent replay of correct_closed_period_payment_atomic
  const rectReplay = JSON.parse(psqlAs(ADMIN, `
    SELECT public.correct_closed_period_payment_atomic('${octCompAPay1}'::uuid, 'Rectificación autorizada por ADMIN', 'idem-rect-adm-1')::text;
  `));
  assert.equal(rectReplay.idempotent_replay, true);
  assert.equal(rectReplay.corrected_closing_id, rectRes.corrected_closing_id);

  // Now close 2026-11 (V1) and verify later CLOSED blocks rectifying 2026-10 (octCompAPay2)!
  psqlAs(SUPER, `SELECT public.validate_monthly_closing_atomic('${s11p.closing_id}'::uuid, 'v-26-11-2')::text;`);
  psqlAs(SUPER, `SELECT public.execute_monthly_closing_atomic('${s11p.closing_id}'::uuid, 'e-26-11-2')::text;`);
  let laterClosedBlocked = false;
  try {
    psqlAs(SUPER, `SELECT public.correct_closed_period_payment_atomic('${octCompAPay2}'::uuid, 'Intento con nov cerrado', 'idem-rect-blocked');`);
  } catch (e) {
    assert.ok(String(e.stderr || e.message).includes('períodos mensuales posteriores en estado CLOSED'));
    laterClosedBlocked = true;
  }
  assert.ok(laterClosedBlocked);
  // Confirm octCompAPay2 stayed 'confirmed' (atomicity)
  assert.equal(psql(`SELECT payment_status FROM public.company_payments WHERE id = '${octCompAPay2}'::uuid;`), 'confirmed');

  // Also test SUPERADMIN executing correct_closed_period_payment_atomic when 2026-11 is reopened/DRAFT? Wait: 2026-11 is CLOSED, let's test SUPERADMIN on a 2026-11 payment after adding one, or reopen 2026-11 first:
  psqlAs(SUPER, `SELECT public.reopen_global_closing_atomic('${s11p.closing_id}'::uuid, 'Reapertura para prueba SUPERADMIN', 'idem-reopen-11')::text;`);
  // Now 2026-11 is REOPENED (not CLOSED/VALIDATED/DRAFT), so SUPERADMIN can rectify octCompAPay2 (530.00) in 2026-10 -> V3 CLOSED!
  const rectSuperRes = JSON.parse(psqlAs(SUPER, `
    SELECT public.correct_closed_period_payment_atomic('${octCompAPay2}'::uuid, 'Rectificación SUPERADMIN V3', 'idem-rect-sup-v3')::text;
  `));
  assert.equal(rectSuperRes.corrected_closing_status, 'CLOSED');
  assert.equal(Number(rectSuperRes.corrected_payments), 0.00);
  assert.equal(Number(rectSuperRes.corrected_closing_receivables), 1330.00);

  // Verify 80/20 driver_settlements untouched!
  assert.equal(Number(psql(`SELECT final_net_balance FROM public.driver_settlements WHERE id = 'dddd1111-1111-1111-1111-111111111111';`)), 80.00);
  console.log('SECTIONS C & D PASS: RBAC, REOPEN SUPERADMIN-only, ADMIN/SUPERADMIN V1->V2->V3 rectification, later VALIDATED invalidation, later CLOSED block, 80/20 intact');

  // =========================================================================
  // E. CONCURRENCIA (Parallel register + void, validate + rectify — 0 deadlocks)
  // =========================================================================
  psql(`INSERT INTO public.rides(company_id, driver_id, payment_method, status, total_fare, effective_tax_mode, created_at, updated_at) VALUES ('${COMP_A}', '${DRV}', 'Ticket', 'completed', 500.00, 'IVA_13', '2026-12-01T16:00:00Z', '2026-12-01T16:00:00Z');`);
  const concPayA = psqlAs(ADMIN, `SELECT public.register_company_payment_atomic('${COMP_A}'::uuid, 100.00, 'TRANSFER', 'idem-e-1', 'E1', 'E1')::text;`);
  const concRes = await Promise.allSettled([
    psqlAsAsync(ADMIN, `SELECT public.void_company_payment_atomic('${concPayA}'::uuid, 'Conc void 1', 'idem-ev-1')::text;`),
    psqlAsAsync(SUPER, `SELECT public.void_company_payment_atomic('${concPayA}'::uuid, 'Conc void 2', 'idem-ev-2')::text;`),
    psqlAsAsync(ADMIN, `SELECT public.register_company_payment_atomic('${COMP_A}'::uuid, 200.00, 'TRANSFER', 'idem-e-2', 'E2', 'E2')::text;`),
  ]);
  const concErrors = concRes.filter((r) => r.status === 'rejected').map((r) => String(r.reason?.stderr || r.reason?.message));
  assert.ok(!concErrors.some((m) => m.toLowerCase().includes('deadlock')));
  console.log('SECTION E PASS: Concurrent register + void serialized cleanly with 0 deadlocks');

  // =========================================================================
  // G. ROLLBACK REAL EN BASE DESECHABLE PG17
  // =========================================================================
  const DB_RB = 'jatapp_p005_rb_test';
  psql(`CREATE DATABASE ${DB_RB};`);
  initBaseSchema(DB_RB);

  const preHasCap = psql(`SELECT pg_get_functiondef('public.has_global_closing_capability(text)'::regprocedure);`, DB_RB);
  const preReopen = psql(`SELECT pg_get_functiondef('public.reopen_global_closing_atomic(uuid,text,text)'::regprocedure);`, DB_RB);
  const preRegPay = psql(`SELECT pg_get_functiondef('public.register_company_payment_atomic(uuid,numeric,varchar,varchar,varchar,text)'::regprocedure);`, DB_RB);
  const preCut = psql(`SELECT pg_get_functiondef('public._compute_monthly_closing_cut(integer,integer,timestamp with time zone)'::regprocedure);`, DB_RB);
  assert.equal(Number(psql(`SELECT COUNT(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='company_payments' AND column_name='voided_by';`, DB_RB)), 0);

  psql(fs.readFileSync(MIG_P0_05, 'utf8'), DB_RB);
  assert.ok(Number(psql(`SELECT COUNT(*) FROM pg_proc WHERE proname = 'correct_closed_period_payment_atomic';`, DB_RB)) === 1);
  assert.equal(Number(psql(`SELECT COUNT(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='company_payments' AND column_name='voided_by';`, DB_RB)), 1);

  psql(fs.readFileSync(RB_P0_05, 'utf8'), DB_RB);
  assert.equal(Number(psql(`SELECT COUNT(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='company_payments' AND column_name='voided_by';`, DB_RB)), 0);
  assert.equal(psql(`SELECT pg_get_functiondef('public.has_global_closing_capability(text)'::regprocedure);`, DB_RB), preHasCap);
  assert.equal(psql(`SELECT pg_get_functiondef('public.reopen_global_closing_atomic(uuid,text,text)'::regprocedure);`, DB_RB), preReopen);
  assert.equal(psql(`SELECT pg_get_functiondef('public.register_company_payment_atomic(uuid,numeric,varchar,varchar,varchar,text)'::regprocedure);`, DB_RB), preRegPay);
  assert.equal(psql(`SELECT pg_get_functiondef('public._compute_monthly_closing_cut(integer,integer,timestamp with time zone)'::regprocedure);`, DB_RB), preCut);
  assert.equal(Number(psql(`SELECT COUNT(*) FROM pg_proc WHERE proname IN ('correct_closed_period_payment_atomic','void_company_payment_atomic','_reopen_closing_internal');`, DB_RB)), 0);
  console.log('SECTION G PASS: Real PG17 rollback restored exact pre-P0-05 function definitions with 0 residual P0-05 objects');

  console.log('ALL P0-05 FASE 4 SCENARIOS PASSED');
} finally {
  try { runDocker(['rm', '-f', CONTAINER]); } catch {}
}
