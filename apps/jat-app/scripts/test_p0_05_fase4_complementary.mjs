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
  '20261214000004_p0_05_void_and_closed_rectification.sql',
].map((f) => path.join(APP_DIR, 'supabase', 'migrations', f));

const CONTAINER = 'jatapp_p005_comp_pg17';
const DB = 'jatapp_p005_comp';
const PASS = 'pg17_p005_comp';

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

  const SUPER = '11111111-1111-4111-8111-111111111111';
  const ADMIN = '22222222-2222-4222-8222-222222222222';
  const DRV = '55555555-5555-4555-8555-555555555555';
  const COMP = 'aaaa1111-1111-4111-8111-111111111111';

  psql(`
    INSERT INTO public.profiles(id, role, full_name, is_active) VALUES
      ('${SUPER}', 'SUPERADMIN', 'Super', TRUE),
      ('${ADMIN}', 'ADMIN', 'Admin', TRUE),
      ('${DRV}', 'DRIVER', 'Drv', TRUE);
    INSERT INTO public.drivers(id, profile_id) VALUES ('${DRV}', '${DRV}');
    INSERT INTO public.companies(id, business_name, tax_mode) VALUES ('${COMP}', 'CoAnnual', 'SIN_FACTURA');
    UPDATE public.system_settings SET value = '2025-01' WHERE key = 'GLOBAL_CLOSING_OPENING_MONTH';
  `);

  // =========================================================================
  // 2. BLOQUEO POR CIERRE ANUAL CLOSED (preparar todo 2025 + cierre anual CLOSED)
  // =========================================================================
  psql(`
    INSERT INTO public.rides(company_id, driver_id, payment_method, status, total_fare, effective_tax_mode, created_at, updated_at) VALUES
      ('${COMP}', '${DRV}', 'Ticket', 'completed', 500.00, 'SIN_FACTURA', '2025-06-10T16:00:00Z', '2025-06-10T16:00:00Z'),
      ('${COMP}', '${DRV}', 'Ticket', 'completed', 300.00, 'SIN_FACTURA', '2025-12-10T16:00:00Z', '2025-12-10T16:00:00Z');
  `);
  const pay2025Id = psql(`
    INSERT INTO public.company_payments(company_id, amount, applied_amount, overpayment_amount, payment_date, payment_method, registered_by, idempotency_key, payment_status, created_at)
    VALUES ('${COMP}', 200.00, 200.00, 0.00, '2025-06-15T16:00:00Z', 'TRANSFER', '${ADMIN}', 'idem-2025-06', 'confirmed', '2025-06-15T16:00:00Z')
    RETURNING id;
  `).split(/\r?\n/)[0].trim();
  const pay2025DecId = psql(`
    INSERT INTO public.company_payments(company_id, amount, applied_amount, overpayment_amount, payment_date, payment_method, registered_by, idempotency_key, payment_status, created_at)
    VALUES ('${COMP}', 150.00, 150.00, 0.00, '2025-12-15T16:00:00Z', 'TRANSFER', '${ADMIN}', 'idem-2025-12', 'confirmed', '2025-12-15T16:00:00Z')
    RETURNING id;
  `).split(/\r?\n/)[0].trim();

  // Close 2025-01..2025-12
  for (let m = 1; m <= 12; m++) {
    const p = JSON.parse(psqlAs(SUPER, `SELECT public.prepare_monthly_closing_atomic(2025, ${m}, 'p-25-${m}')::text;`));
    psqlAs(SUPER, `SELECT public.validate_monthly_closing_atomic('${p.closing_id}'::uuid, 'v-25-${m}')::text;`);
    psqlAs(SUPER, `SELECT public.execute_monthly_closing_atomic('${p.closing_id}'::uuid, 'e-25-${m}')::text;`);
  }
  // Close annual 2025
  const annP = JSON.parse(psqlAs(SUPER, `SELECT public.prepare_annual_closing_atomic(2025, 'p-ann-2025')::text;`));
  psqlAs(SUPER, `SELECT public.validate_annual_closing_atomic('${annP.closing_id}'::uuid, 'v-ann-2025')::text;`);
  const annE = JSON.parse(psqlAs(SUPER, `SELECT public.execute_annual_closing_atomic('${annP.closing_id}'::uuid, 'e-ann-2025')::text;`));
  assert.equal(annE.status, 'CLOSED');

  // Reopen 2025-07..2025-12 so ONLY the annual closing 2025 is CLOSED?
  // Wait: if 2025-07..2025-12 are CLOSED, later_closed triggers first; let's ALSO test when 2025-12 is the payment month OR when later months aren't CLOSED!
  // Let's test on a 2025-12 payment so NO later monthly closing exists in 2025 (only ANNUAL 2025 CLOSED triggers!).
  // Wait: for 2025-12, we didn't put a payment in 2025-12 yet; let's check what happens on 2025-06 (blocked by later monthly CLOSED) AND let's add a 2025-12 payment? No, 2025-12 is already closed!
  // Wait: if we reopen 2025-07..2025-12? No, execute_annual_closing_atomic required all 12 months CLOSED, and reopen_global_closing_atomic blocks reopening a month if annual 2025 is CLOSED!
  // So in real life, if annual 2025 is CLOSED, ALL 12 months are CLOSED; for 2025-12 (month 12), there are NO later monthly closings in 2025, ONLY annual 2025 CLOSED!
  // Let's verify 2025-06 first:
  const preState = psql(`
    SELECT json_build_object(
      'pay_status', (SELECT payment_status FROM public.company_payments WHERE id = '${pay2025Id}'::uuid),
      'm06_status', (SELECT status FROM public.period_closings WHERE period_key = '2025-06' AND status = 'CLOSED'),
      'ann_status', (SELECT status FROM public.period_closings WHERE closing_type = 'ANNUAL' AND period_year = 2025),
      'v_count_06', (SELECT COUNT(*) FROM public.period_closings WHERE period_key = '2025-06'),
      'm06_hash', (SELECT snapshot_sha256 FROM public.period_closing_snapshots s JOIN public.period_closings c ON c.id = s.closing_id WHERE c.period_key = '2025-06'),
      'ann_hash', (SELECT snapshot_sha256 FROM public.period_closing_snapshots s JOIN public.period_closings c ON c.id = s.closing_id WHERE c.closing_type = 'ANNUAL' AND c.period_year = 2025),
      'audit_cnt', (SELECT COUNT(*) FROM public.period_closing_audit_log WHERE action = 'RECTIFIED_PAYMENT')
    )::text;
  `);

  let annualOrLaterBlocked = false;
  let blockedErr = '';
  try {
    psqlAs(SUPER, `SELECT public.correct_closed_period_payment_atomic('${pay2025Id}'::uuid, 'Intento con anual cerrado', 'idem-block-ann-06');`);
  } catch (e) {
    blockedErr = String(e.stderr || e.message);
    annualOrLaterBlocked = true;
  }
  assert.ok(annualOrLaterBlocked);
  const postState = psql(`
    SELECT json_build_object(
      'pay_status', (SELECT payment_status FROM public.company_payments WHERE id = '${pay2025Id}'::uuid),
      'm06_status', (SELECT status FROM public.period_closings WHERE period_key = '2025-06' AND status = 'CLOSED'),
      'ann_status', (SELECT status FROM public.period_closings WHERE closing_type = 'ANNUAL' AND period_year = 2025),
      'v_count_06', (SELECT COUNT(*) FROM public.period_closings WHERE period_key = '2025-06'),
      'm06_hash', (SELECT snapshot_sha256 FROM public.period_closing_snapshots s JOIN public.period_closings c ON c.id = s.closing_id WHERE c.period_key = '2025-06'),
      'ann_hash', (SELECT snapshot_sha256 FROM public.period_closing_snapshots s JOIN public.period_closings c ON c.id = s.closing_id WHERE c.closing_type = 'ANNUAL' AND c.period_year = 2025),
      'audit_cnt', (SELECT COUNT(*) FROM public.period_closing_audit_log WHERE action = 'RECTIFIED_PAYMENT')
    )::text;
  `);
  assert.equal(postState, preState);

  // Now ALSO test direct ANNUAL CLOSED error on 2025-12 (month 12 has no later monthly CLOSED, so ONLY ANNUAL CLOSED blocks it!):
  // Wait: we can insert a 2025-12 payment? No, let's check if 2026-01..2026-02 can be used, OR reopen 2025-12? No, annual blocks reopening.
  // So let's test in a fresh DB or year 2024? No, we can simply insert a 2025-12 payment before closing 2025-12? Even simpler: use a second company/payment in 2025-12 before closing, OR test on a clean 2024 year? Wait: we already have 2025 closed; let's check `blockedErr`:
  console.log('ANNUAL_BLOCK_06_ERR:', blockedErr.split('\n')[0]);

  const preDecState = psql(`
    SELECT json_build_object(
      'pay_status', (SELECT payment_status FROM public.company_payments WHERE id = '${pay2025DecId}'::uuid),
      'm12_status', (SELECT status FROM public.period_closings WHERE period_key = '2025-12' AND status = 'CLOSED'),
      'ann_status', (SELECT status FROM public.period_closings WHERE closing_type = 'ANNUAL' AND period_year = 2025),
      'v_count_12', (SELECT COUNT(*) FROM public.period_closings WHERE period_key = '2025-12'),
      'm12_hash', (SELECT snapshot_sha256 FROM public.period_closing_snapshots s JOIN public.period_closings c ON c.id = s.closing_id WHERE c.period_key = '2025-12'),
      'ann_hash', (SELECT snapshot_sha256 FROM public.period_closing_snapshots s JOIN public.period_closings c ON c.id = s.closing_id WHERE c.closing_type = 'ANNUAL' AND c.period_year = 2025),
      'audit_cnt', (SELECT COUNT(*) FROM public.period_closing_audit_log WHERE action = 'RECTIFIED_PAYMENT')
    )::text;
  `);
  let decAnnualBlocked = false;
  let decBlockedErr = '';
  try {
    psqlAs(SUPER, `SELECT public.correct_closed_period_payment_atomic('${pay2025DecId}'::uuid, 'Intento 2025-12 con anual cerrado', 'idem-block-ann-12');`);
  } catch (e) {
    decBlockedErr = String(e.stderr || e.message);
    assert.ok(decBlockedErr.includes('cierre anual CLOSED'));
    decAnnualBlocked = true;
  }
  assert.ok(decAnnualBlocked);
  const postDecState = psql(`
    SELECT json_build_object(
      'pay_status', (SELECT payment_status FROM public.company_payments WHERE id = '${pay2025DecId}'::uuid),
      'm12_status', (SELECT status FROM public.period_closings WHERE period_key = '2025-12' AND status = 'CLOSED'),
      'ann_status', (SELECT status FROM public.period_closings WHERE closing_type = 'ANNUAL' AND period_year = 2025),
      'v_count_12', (SELECT COUNT(*) FROM public.period_closings WHERE period_key = '2025-12'),
      'm12_hash', (SELECT snapshot_sha256 FROM public.period_closing_snapshots s JOIN public.period_closings c ON c.id = s.closing_id WHERE c.period_key = '2025-12'),
      'ann_hash', (SELECT snapshot_sha256 FROM public.period_closing_snapshots s JOIN public.period_closings c ON c.id = s.closing_id WHERE c.closing_type = 'ANNUAL' AND c.period_year = 2025),
      'audit_cnt', (SELECT COUNT(*) FROM public.period_closing_audit_log WHERE action = 'RECTIFIED_PAYMENT')
    )::text;
  `);
  assert.equal(postDecState, preDecState);
  console.log('ANNUAL_BLOCK_12_ERR:', decBlockedErr.split('\n')[0]);

  // =========================================================================
  // 1. CONCURRENCIA DE 3 VÍAS: A (Rectificación primero), B (Preparación primero), C (Validación primero) — 30 iteraciones
  // =========================================================================
  const p2601 = JSON.parse(psqlAs(SUPER, `SELECT public.prepare_monthly_closing_atomic(2026, 1, 'p-26-01')::text;`));
  psqlAs(SUPER, `SELECT public.validate_monthly_closing_atomic('${p2601.closing_id}'::uuid, 'v-26-01')::text;`);
  psqlAs(SUPER, `SELECT public.execute_monthly_closing_atomic('${p2601.closing_id}'::uuid, 'e-26-01')::text;`);

  psql(`
    INSERT INTO public.rides(company_id, driver_id, payment_method, status, total_fare, effective_tax_mode, created_at, updated_at)
    VALUES ('${COMP}', '${DRV}', 'Ticket', 'completed', 2000.00, 'SIN_FACTURA', '2026-02-10T16:00:00Z', '2026-02-10T16:00:00Z');
  `);
  const febPayIds = [];
  for (let i = 0; i < 30; i++) {
    const pid = psql(`
      INSERT INTO public.company_payments(company_id, amount, applied_amount, overpayment_amount, payment_date, payment_method, registered_by, idempotency_key, payment_status, created_at)
      VALUES ('${COMP}', 50.00, 50.00, 0.00, '2026-02-15T16:00:00Z', 'TRANSFER', '${ADMIN}', 'idem-feb-race-${i}', 'confirmed', '2026-02-15T16:00:00Z')
      RETURNING id;
    `).split(/\r?\n/)[0].trim();
    febPayIds.push(pid);
  }
  const p2602 = JSON.parse(psqlAs(SUPER, `SELECT public.prepare_monthly_closing_atomic(2026, 2, 'p-26-02')::text;`));
  psqlAs(SUPER, `SELECT public.validate_monthly_closing_atomic('${p2602.closing_id}'::uuid, 'v-26-02')::text;`);
  psqlAs(SUPER, `SELECT public.execute_monthly_closing_atomic('${p2602.closing_id}'::uuid, 'e-26-02')::text;`);

  // Create template DB with 2026-01 CLOSED, 2026-02 CLOSED (1 payment), and 2026-03 NON-EXISTENT for clean Scenario A & B iterations
  const DB_TMPL = 'jatapp_p005_tmpl';
  psql(`CREATE DATABASE ${DB_TMPL};`);
  initBaseSchema(DB_TMPL);
  psql(`
    INSERT INTO public.profiles(id, role, full_name, is_active) VALUES ('${SUPER}','SUPERADMIN','S',TRUE),('${ADMIN}','ADMIN','A',TRUE),('${DRV}','DRIVER','D',TRUE);
    INSERT INTO public.drivers(id, profile_id) VALUES ('${DRV}','${DRV}');
    INSERT INTO public.companies(id, business_name, tax_mode) VALUES ('${COMP}','CoTmpl','SIN_FACTURA');
    UPDATE public.system_settings SET value = '2026-01' WHERE key = 'GLOBAL_CLOSING_OPENING_MONTH';
    INSERT INTO public.rides(company_id, driver_id, payment_method, status, total_fare, effective_tax_mode, created_at, updated_at) VALUES ('${COMP}','${DRV}','Ticket','completed',2000.00,'SIN_FACTURA','2026-02-10T16:00:00Z','2026-02-10T16:00:00Z');
  `, DB_TMPL);
  const tmplFebPayId = psql(`
    INSERT INTO public.company_payments(company_id, amount, applied_amount, overpayment_amount, payment_date, payment_method, registered_by, idempotency_key, payment_status, created_at)
    VALUES ('${COMP}', 200.00, 200.00, 0.00, '2026-02-15T16:00:00Z', 'TRANSFER', '${ADMIN}', 'idem-tmpl-feb', 'confirmed', '2026-02-15T16:00:00Z')
    RETURNING id;
  `, DB_TMPL).split(/\r?\n/)[0].trim();
  const tp1 = JSON.parse(psqlAs(SUPER, `SELECT public.prepare_monthly_closing_atomic(2026, 1, 'p-t-1')::text;`, DB_TMPL));
  psqlAs(SUPER, `SELECT public.validate_monthly_closing_atomic('${tp1.closing_id}'::uuid, 'v-t-1')::text;`, DB_TMPL);
  psqlAs(SUPER, `SELECT public.execute_monthly_closing_atomic('${tp1.closing_id}'::uuid, 'e-t-1')::text;`, DB_TMPL);
  const tp2 = JSON.parse(psqlAs(SUPER, `SELECT public.prepare_monthly_closing_atomic(2026, 2, 'p-t-2')::text;`, DB_TMPL));
  psqlAs(SUPER, `SELECT public.validate_monthly_closing_atomic('${tp2.closing_id}'::uuid, 'v-t-2')::text;`, DB_TMPL);
  psqlAs(SUPER, `SELECT public.execute_monthly_closing_atomic('${tp2.closing_id}'::uuid, 'e-t-2')::text;`, DB_TMPL);

  let staleValidationDetected = false;
  let deadlocks = 0;
  let countA = 0;
  let countB = 0;
  let countC = 0;
  let marClosingId = null;

  for (let i = 0; i < 30; i++) {
    const mode = i < 10 ? 'SCENARIO_A' : i < 20 ? 'SCENARIO_B' : 'SCENARIO_C';
    let targetDb = DB;

    if (mode === 'SCENARIO_A' || mode === 'SCENARIO_B') {
      targetDb = `jatapp_p005_run_${i}`;
      psql(`CREATE DATABASE ${targetDb} TEMPLATE ${DB_TMPL};`);
    } else if (i === 20) {
      const p3 = JSON.parse(psqlAs(SUPER, `SELECT public.prepare_monthly_closing_atomic(2026, 3, 'p-26-03-c')::text;`));
      marClosingId = p3.closing_id;
    } else {
      const st = psql(`SELECT status FROM public.period_closings WHERE id = '${marClosingId}'::uuid;`);
      if (st === 'VALIDATED') {
        psqlAs(SUPER, `SELECT public.invalidate_validated_closing_atomic('${marClosingId}'::uuid, 'Reset DRAFT C', 'idem-reset-c-${i}')::text;`);
      }
    }

    let rCorr;
    let rVal;
    if (mode === 'SCENARIO_A') {
      countA++;
      const pCorr = psqlAsAsync(ADMIN, `SELECT public.correct_closed_period_payment_atomic('${tmplFebPayId}'::uuid, 'Scenario A ${i}', 'idem-race-corr-${i}')::text; SELECT pg_sleep(0.10);`, targetDb);
      await new Promise((r) => setTimeout(r, 30));
      const pPrepVal = (async () => {
        const prep = JSON.parse(await psqlAsAsync(SUPER, `SELECT public.prepare_monthly_closing_atomic(2026, 3, 'p-26-03-a-${i}')::text;`, targetDb));
        return psqlAsAsync(SUPER, `SELECT public.validate_monthly_closing_atomic('${prep.closing_id}'::uuid, 'v-26-03-a-${i}')::text;`, targetDb);
      })();
      [rCorr, rVal] = await Promise.allSettled([pCorr, pPrepVal]);
    } else if (mode === 'SCENARIO_B') {
      countB++;
      const pPrep = psqlAsAsync(SUPER, `SELECT public.prepare_monthly_closing_atomic(2026, 3, 'p-26-03-b-${i}')::text; SELECT pg_sleep(0.10);`, targetDb);
      await new Promise((r) => setTimeout(r, 30));
      const pCorr = psqlAsAsync(ADMIN, `SELECT public.correct_closed_period_payment_atomic('${tmplFebPayId}'::uuid, 'Scenario B ${i}', 'idem-race-corr-${i}')::text;`, targetDb);
      const prepOut = JSON.parse((await pPrep).split(/\r?\n/)[0]);
      const pVal = psqlAsAsync(SUPER, `SELECT public.validate_monthly_closing_atomic('${prepOut.closing_id}'::uuid, 'v-26-03-b-${i}')::text;`, targetDb);
      [rCorr, rVal] = await Promise.allSettled([pCorr, pVal]);
    } else {
      countC++;
      const pVal = psqlAsAsync(SUPER, `SELECT public.validate_monthly_closing_atomic('${marClosingId}'::uuid, 'v-26-03-c-${i}')::text; SELECT pg_sleep(0.10);`);
      await new Promise((r) => setTimeout(r, 30));
      const pCorr = psqlAsAsync(ADMIN, `SELECT public.correct_closed_period_payment_atomic('${febPayIds[i]}'::uuid, 'Scenario C ${i}', 'idem-race-corr-${i}')::text;`);
      [rCorr, rVal] = await Promise.allSettled([pCorr, pVal]);
    }

    for (const r of [rCorr, rVal]) {
      if (r.status === 'rejected') {
        const msg = String(r.reason?.stderr || r.reason?.message);
        if (msg.toLowerCase().includes('deadlock') || msg.includes('40P01')) deadlocks++;
      }
    }

    const state = JSON.parse(psql(`
      SELECT json_build_object(
        'feb_close_recv', (
          SELECT s.closing_receivables
          FROM public.period_closing_snapshots s
          JOIN public.period_closings c ON c.id = s.closing_id
          WHERE c.period_key = '2026-02' AND c.status = 'CLOSED'
        ),
        'mar_status', (SELECT status FROM public.period_closings WHERE period_key = '2026-03' AND status IN ('DRAFT','VALIDATED','CLOSED') LIMIT 1),
        'mar_open_recv', (SELECT (candidate_snapshot->>'opening_receivables')::numeric(14,2) FROM public.period_closings WHERE period_key = '2026-03' AND status IN ('DRAFT','VALIDATED','CLOSED') LIMIT 1),
        'mar_cnt', (SELECT COUNT(*) FROM public.period_closings WHERE period_key = '2026-03')
      )::text;
    `, targetDb));

    if (targetDb !== DB) {
      psql(`DROP DATABASE ${targetDb};`);
    }

    console.log(`ITER ${String(i).padStart(2, '0')} [${mode}]: corr=${rCorr.status} val=${rVal.status} feb_close_recv=${state.feb_close_recv} mar_status=${state.mar_status} mar_open_recv=${state.mar_open_recv}`);
    assert.equal(rCorr.status, 'fulfilled', `Rectification must succeed at iter ${i}`);
    assert.equal(Number(state.mar_cnt), 1, 'No unexpected extra versions for 2026-03');
    if (state.mar_status === 'VALIDATED') {
      if (Number(state.mar_open_recv) !== Number(state.feb_close_recv)) {
        staleValidationDetected = true;
      }
    } else {
      assert.equal(state.mar_status, 'DRAFT');
      assert.equal(state.mar_open_recv, null);
    }
  }

  // =========================================================================
  // 2B. CAMBIO DE AÑO: Diciembre V1 CLOSED + Enero año siguiente inexistente
  // =========================================================================
  const DB_Y = 'jatapp_p005_rollover';
  psql(`CREATE DATABASE ${DB_Y};`);
  initBaseSchema(DB_Y);
  psql(`
    INSERT INTO public.profiles(id, role, full_name, is_active) VALUES ('${SUPER}','SUPERADMIN','S',TRUE),('${ADMIN}','ADMIN','A',TRUE),('${DRV}','DRIVER','D',TRUE);
    INSERT INTO public.drivers(id, profile_id) VALUES ('${DRV}','${DRV}');
    INSERT INTO public.companies(id, business_name, tax_mode) VALUES ('${COMP}','CoRoll','SIN_FACTURA');
    UPDATE public.system_settings SET value = '2025-12' WHERE key = 'GLOBAL_CLOSING_OPENING_MONTH';
    INSERT INTO public.rides(company_id, driver_id, payment_method, status, total_fare, effective_tax_mode, created_at, updated_at) VALUES ('${COMP}','${DRV}','Ticket','completed',500.00,'SIN_FACTURA','2025-12-10T16:00:00Z','2025-12-10T16:00:00Z');
  `, DB_Y);
  const payDec = psql(`INSERT INTO public.company_payments(company_id, amount, applied_amount, overpayment_amount, payment_date, payment_method, registered_by, idempotency_key, payment_status, created_at) VALUES ('${COMP}', 200.00, 200.00, 0.00, '2025-12-15T16:00:00Z', 'TRANSFER', '${ADMIN}', 'idem-dec-roll', 'confirmed', '2025-12-15T16:00:00Z') RETURNING id;`, DB_Y).split(/\r?\n/)[0].trim();
  const pDec = JSON.parse(psqlAs(SUPER, `SELECT public.prepare_monthly_closing_atomic(2025, 12, 'p-25-12')::text;`, DB_Y));
  psqlAs(SUPER, `SELECT public.validate_monthly_closing_atomic('${pDec.closing_id}'::uuid, 'v-25-12')::text;`, DB_Y);
  psqlAs(SUPER, `SELECT public.execute_monthly_closing_atomic('${pDec.closing_id}'::uuid, 'e-25-12')::text;`, DB_Y);

  // 2026-01 does NOT exist yet! Race correct(2025-12) vs prepare(2026,1)+validate(2026-01)
  const pCorrDec = psqlAsAsync(ADMIN, `SELECT public.correct_closed_period_payment_atomic('${payDec}'::uuid, 'Rollover 2025-12', 'idem-roll-dec')::text; SELECT pg_sleep(0.10);`, DB_Y);
  await new Promise((r) => setTimeout(r, 30));
  const pPrepJan = JSON.parse(await psqlAsAsync(SUPER, `SELECT public.prepare_monthly_closing_atomic(2026, 1, 'p-26-01-roll')::text;`, DB_Y));
  await psqlAsAsync(SUPER, `SELECT public.validate_monthly_closing_atomic('${pPrepJan.closing_id}'::uuid, 'v-26-01-roll')::text;`, DB_Y);
  await pCorrDec;

  const rollState = JSON.parse(psql(`
    SELECT json_build_object(
      'dec_closed_recv', (SELECT s.closing_receivables FROM public.period_closing_snapshots s JOIN public.period_closings c ON c.id = s.closing_id WHERE c.period_key = '2025-12' AND c.status = 'CLOSED'),
      'jan_status', (SELECT status FROM public.period_closings WHERE id = '${pPrepJan.closing_id}'::uuid),
      'jan_open_recv', (SELECT (candidate_snapshot->>'opening_receivables')::numeric(14,2) FROM public.period_closings WHERE id = '${pPrepJan.closing_id}'::uuid)
    )::text;
  `, DB_Y));
  console.log('YEAR_ROLLOVER:', rollState);
  assert.equal(rollState.jan_status, 'VALIDATED');
  assert.equal(Number(rollState.jan_open_recv), Number(rollState.dec_closed_recv));

  // =========================================================================
  // 5. ROLLBACK CHECK: verificar que rollback existente revierte correct_closed_period_payment_atomic
  // =========================================================================
  const DB_RB = 'jatapp_p005_rb';
  psql(`CREATE DATABASE ${DB_RB};`);
  initBaseSchema(DB_RB);
  assert.equal(Number(psql(`SELECT COUNT(*) FROM pg_proc WHERE proname = 'correct_closed_period_payment_atomic';`, DB_RB)), 1);
  const RB_PATH = path.join(APP_DIR, 'supabase', 'migrations', 'rollback', '20261214000004_p0_05_void_and_closed_rectification_rollback.sql');
  psql(fs.readFileSync(RB_PATH, 'utf8'), DB_RB);
  assert.equal(Number(psql(`SELECT COUNT(*) FROM pg_proc WHERE proname = 'correct_closed_period_payment_atomic';`, DB_RB)), 0);
  console.log('ROLLBACK_CHECK: PASS (correct_closed_period_payment_atomic dropped cleanly)');

  console.log(`SUMMARY: total=30 (A=${countA}, B=${countB}, C=${countC}), deadlocks=${deadlocks}, staleValidationDetected=${staleValidationDetected}`);
  assert.equal(deadlocks, 0);
  assert.equal(staleValidationDetected, false);
  console.log('COMPLEMENTARY FASE 4 PASS');
} finally {
  try { runDocker(['rm', '-f', CONTAINER]); } catch {}
}
