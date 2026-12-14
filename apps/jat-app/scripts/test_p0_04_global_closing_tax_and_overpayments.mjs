import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');

const MIG_PAY_BASE = path.join(APP_DIR, 'supabase', 'migrations', '20261003000002_company_payment_allocations.sql');
const MIG_BITEMP = path.join(APP_DIR, 'supabase', 'migrations', '20261121000001_bitemporal_event_ledgers.sql');
const MIG_GC_2 = path.join(APP_DIR, 'supabase', 'migrations', '20261122000001_global_closing_stage2.sql');
const MIG_GC_C1 = path.join(APP_DIR, 'supabase', 'migrations', '20261124000002_global_closing_fase_c1.sql');
const MIG_P0_01 = path.join(APP_DIR, 'supabase', 'migrations', '20261210000003_p0_01_register_company_payment_tax_mode.sql');
const MIG_P0_01_1 = path.join(APP_DIR, 'supabase', 'migrations', '20261214000001_p0_01_1_effective_tax_mode_fifo.sql');
const MIG_P0_04 = path.join(APP_DIR, 'supabase', 'migrations', '20261214000002_p0_04_global_closing_tax_and_overpayments.sql');
const RB_P0_04 = path.join(APP_DIR, 'supabase', 'migrations', 'rollback', '20261214000002_p0_04_global_closing_tax_and_overpayments_rollback.sql');

const CONTAINER = 'jatapp_p004_test_pg17';
const DB = 'jatapp_p004_test';
const PASS = 'pg17_p004_local';

function runDocker(args) {
  return execFileSync('docker', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
}

function psql(sql) {
  return execFileSync(
    'docker',
    ['exec', '-i', CONTAINER, 'psql', '-U', 'postgres', '-d', DB, '-X', '-t', '-A', '-v', 'ON_ERROR_STOP=1'],
    { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }
  ).trim();
}

function psqlAs(userId, sql) {
  const out = psql(`
    BEGIN;
    SELECT set_config('request.jwt.claims', json_build_object('sub', '${userId}', 'role', 'authenticated')::text, true);
    SET LOCAL ROLE authenticated;
    ${sql}
    COMMIT;
  `);
  const lines = out.split(/\r?\n/);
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

try {
  try { runDocker(['rm', '-f', CONTAINER]); } catch {}
  runDocker(['run', '-d', '--name', CONTAINER, '-e', `POSTGRES_PASSWORD=${PASS}`, '-e', `POSTGRES_DB=${DB}`, 'postgres:17-alpine']);
  await waitReady();

  // Base schema prerequisites for 20261003000002, 20261121000001, 20261122000001, 20261124000002
  psql(`
    DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE service_role NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT NULLIF(btrim(COALESCE(current_setting('request.jwt.claims', true)::jsonb ->> 'sub', '')), '')::uuid;
    $$;

    CREATE TABLE public.profiles (id uuid PRIMARY KEY, full_name text, role varchar NOT NULL, is_active boolean DEFAULT true);
    CREATE TABLE public.user_permissions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), profile_id uuid REFERENCES public.profiles(id), permission_key text NOT NULL);
    CREATE TABLE public.companies (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_name text NOT NULL, tax_mode varchar(20) NOT NULL DEFAULT 'SIN_FACTURA', status text NOT NULL DEFAULT 'active');
    CREATE TABLE public.company_users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid REFERENCES public.companies(id), profile_id uuid REFERENCES public.profiles(id));
    CREATE TABLE public.drivers (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), profile_id uuid REFERENCES public.profiles(id));
    CREATE TABLE public.driver_settlements (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      driver_id uuid REFERENCES public.drivers(id),
      settlement_code text,
      period_start timestamptz,
      period_end timestamptz,
      gross_amount numeric(12,2) DEFAULT 0.00,
      driver_payout_amount numeric(12,2) DEFAULT 0.00,
      bonus_amount numeric(12,2) DEFAULT 0.00,
      discount_amount numeric(12,2) DEFAULT 0.00,
      final_net_balance numeric(10,2) DEFAULT 80.00,
      result_type text,
      status text DEFAULT 'completed',
      settlement_status text DEFAULT 'closed',
      payment_status text DEFAULT 'pending_payment',
      rendition_received_amount numeric(12,2) DEFAULT 0.00,
      paid_at timestamptz,
      rendition_received_at timestamptz,
      voided_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.rides (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid REFERENCES public.companies(id),
      driver_id uuid REFERENCES public.drivers(id),
      status text NOT NULL DEFAULT 'completed',
      payment_method text NOT NULL DEFAULT 'Ticket',
      effective_tax_mode varchar(20),
      initial_fare numeric(10,2) NOT NULL DEFAULT 0.00,
      wait_time_cost numeric(10,2) DEFAULT 0.00,
      surcharge_amount numeric(10,2) DEFAULT 0.00,
      surcharge_status text,
      fare_status text DEFAULT 'confirmed',
      total_fare numeric(10,2) NOT NULL DEFAULT 0.00,
      is_settled boolean DEFAULT false,
      settlement_id uuid,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.company_settlements (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid REFERENCES public.companies(id), settlement_status text NOT NULL DEFAULT 'closed', final_accumulated_balance numeric(10,2) DEFAULT 0.00, period_end timestamptz DEFAULT now(), closed_at timestamptz DEFAULT now());
    CREATE TABLE public.company_settlement_items (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), settlement_id uuid REFERENCES public.company_settlements(id), ride_id uuid UNIQUE REFERENCES public.rides(id), created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE public.company_adjustments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid REFERENCES public.companies(id),
      adjustment_type text NOT NULL,
      amount numeric(10,2) NOT NULL,
      adjustment_status text NOT NULL DEFAULT 'pending',
      reason text,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.company_payments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES public.companies(id),
      amount numeric(10,2) NOT NULL,
      applied_amount numeric(10,2) NOT NULL,
      overpayment_amount numeric(10,2) NOT NULL DEFAULT 0.00,
      payment_date timestamptz NOT NULL DEFAULT now(),
      payment_method varchar(50) NOT NULL,
      reference_number varchar(100),
      notes text,
      registered_by uuid,
      idempotency_key varchar(100) UNIQUE,
      payment_status varchar(50) NOT NULL DEFAULT 'confirmed',
      voided_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.company_credit_movements (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES public.companies(id), payment_id uuid REFERENCES public.company_payments(id), settlement_id uuid, source_credit_movement_id uuid, credit_type text NOT NULL, amount numeric(10,2) NOT NULL, balance_after numeric(10,2) NOT NULL, reason text, created_by uuid, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE public.system_settings (key text PRIMARY KEY, value text NOT NULL, description text);
    CREATE TABLE public.period_closings (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      period_start timestamptz NOT NULL,
      period_end timestamptz NOT NULL,
      closed_at timestamptz,
      closed_by uuid,
      total_billing numeric(10,2) DEFAULT 0,
      total_cash numeric(10,2) DEFAULT 0,
      total_qr numeric(10,2) DEFAULT 0,
      total_ticket numeric(10,2) DEFAULT 0,
      total_company_payments numeric(10,2) DEFAULT 0,
      total_adjustments numeric(10,2) DEFAULT 0,
      total_driver_settlements numeric(10,2) DEFAULT 0,
      net_operating_result numeric(10,2) DEFAULT 0,
      audit_payload jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT period_closings_period_start_period_end_key UNIQUE (period_start, period_end)
    );

    CREATE OR REPLACE FUNCTION public.get_user_role() RETURNS varchar LANGUAGE sql STABLE SECURITY DEFINER AS $$
      SELECT role FROM public.profiles WHERE id = auth.uid() AND is_active = true;
    $$;
  `);

  psql(fs.readFileSync(MIG_PAY_BASE, 'utf8'));
  psql(fs.readFileSync(MIG_BITEMP, 'utf8'));
  psql(fs.readFileSync(MIG_GC_2, 'utf8'));
  psql(fs.readFileSync(MIG_GC_C1, 'utf8'));
  psql(fs.readFileSync(MIG_P0_01, 'utf8'));
  psql(fs.readFileSync(MIG_P0_01_1, 'utf8'));

  const preCutDef = psql(`SELECT pg_get_functiondef('public._compute_monthly_closing_cut(integer,integer,timestamp with time zone)'::regprocedure);`);
  const preExecDef = psql(`SELECT pg_get_functiondef('public.execute_monthly_closing_atomic(uuid,text)'::regprocedure);`);

  psql(fs.readFileSync(MIG_P0_04, 'utf8'));

  const SUPER_UID = '11111111-1111-4111-8111-111111111111';
  const DRV_ID = '22222222-2222-4222-8222-222222222221';
  const SETT_DRV_ID = '22222222-2222-4222-8222-222222222222';
  const CO_A = '66666666-6666-4666-8666-666666666661';
  const CO_B = '66666666-6666-4666-8666-666666666662';

  psql(`
    INSERT INTO public.profiles (id, full_name, role) VALUES ('${SUPER_UID}', 'SuperAdmin', 'SUPERADMIN');
    INSERT INTO public.drivers (id) VALUES ('${DRV_ID}');
    INSERT INTO public.driver_settlements (id, driver_id, final_net_balance, settlement_status) VALUES ('${SETT_DRV_ID}', '${DRV_ID}', 80.00, 'draft');
    INSERT INTO public.system_settings (key, value) VALUES
      ('GLOBAL_CLOSING_OPENING_MONTH', '2026-10'),
      ('GLOBAL_CLOSING_RESERVE_INTEGRATED', 'false'),
      ('COMPANY_CREDIT_ENABLED', 'false')
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;

    INSERT INTO public.companies (id, business_name, tax_mode) VALUES
      ('${CO_A}', 'Empresa A', 'SIN_FACTURA'),
      ('${CO_B}', 'Empresa B', 'IVA_13');

    -- Month 2026-10 (America/La_Paz UTC-4: 2026-10-01T04:00Z .. 2026-11-01T04:00Z)
    INSERT INTO public.rides (company_id, driver_id, status, payment_method, total_fare, created_at) VALUES
      ('${CO_A}', '${DRV_ID}', 'completed', 'Efectivo', 50.00, '2026-10-10T14:00:00Z'),
      ('${CO_A}', '${DRV_ID}', 'completed', 'QR',       30.00, '2026-10-10T15:00:00Z'),
      ('${CO_A}', '${DRV_ID}', 'completed', 'Ticket',   10.04, '2026-10-10T16:00:00Z'),
      ('${CO_B}', '${DRV_ID}', 'completed', 'Ticket',   10.04, '2026-10-10T17:00:00Z');
  `);

  // Close Month 2026-10
  const prepOct = JSON.parse(psqlAs(SUPER_UID, `SELECT public.prepare_monthly_closing_atomic(2026, 10, 'p-oct')::text;`));
  psqlAs(SUPER_UID, `SELECT public.validate_monthly_closing_atomic('${prepOct.closing_id}', 'v-oct');`);
  psqlAs(SUPER_UID, `SELECT public.execute_monthly_closing_atomic('${prepOct.closing_id}', 'e-oct');`);

  const octSnap = psql(`
    SELECT gross_facturacion || '|' || driver_payout_80 || '|' || central_commission_20 || '|' ||
           cash_facturacion || '|' || qr_facturacion || '|' || ticket_facturacion || '|' ||
           period_corporate_tax || '|' || closing_receivables || '|' || unreconciled_overpayments
    FROM public.period_closing_snapshots WHERE closing_id = '${prepOct.closing_id}';
  `);
  assert.equal(octSnap, '100.08|80.06|20.02|50.00|30.00|20.08|1.31|21.39|0.00');

  // Month 2026-11:
  // - CO_A switches to EFECTIVA_14_94, adds Ticket 100.00 (-> 114.94), credit_discount 20.00, charge_increase 15.00, voided 999.00, pays 50.00
  // - CO_B stays IVA_13, adds Ticket 10.04 (cum 20.08 -> tax delta 1.30 -> total 11.34; CO_B total = 22.69), pays 50.00 (applied 22.69, overpay 27.31)
  psql(`
    UPDATE public.companies SET tax_mode = 'EFECTIVA_14_94' WHERE id = '${CO_A}';
    INSERT INTO public.rides (company_id, driver_id, status, payment_method, total_fare, created_at) VALUES
      ('${CO_A}', '${DRV_ID}', 'completed', 'Ticket', 100.00, '2026-11-10T14:00:00Z'),
      ('${CO_B}', '${DRV_ID}', 'completed', 'Ticket',  10.04, '2026-11-10T15:00:00Z');
    INSERT INTO public.company_adjustments (company_id, adjustment_type, amount, adjustment_status, created_at) VALUES
      ('${CO_A}', 'credit_discount', 20.00, 'pending', '2026-11-11T14:00:00Z'),
      ('${CO_A}', 'charge_increase', 15.00, 'pending', '2026-11-11T15:00:00Z'),
      ('${CO_A}', 'charge_increase', 999.00, 'voided', '2026-11-11T16:00:00Z');
  `);

  const pNovA = psqlAs(SUPER_UID, `SELECT public.register_company_payment_atomic('${CO_A}', 50.00, 'Transferencia', 'k-nov-a');`);
  const pNovB = psqlAs(SUPER_UID, `SELECT public.register_company_payment_atomic('${CO_B}', 50.00, 'Transferencia', 'k-nov-b');`);
  // Align payment effective_at in company_financial_events into 2026-11 window for historical month test
  psql(`UPDATE public.company_financial_events SET effective_at = '2026-11-15T14:00:00Z' WHERE entity_id IN ('${pNovA}', '${pNovB}');`);

  const prepNov = JSON.parse(psqlAs(SUPER_UID, `SELECT public.prepare_monthly_closing_atomic(2026, 11, 'p-nov')::text;`));
  psqlAs(SUPER_UID, `SELECT public.validate_monthly_closing_atomic('${prepNov.closing_id}', 'v-nov');`);

  // Immutability check 3: Lifecycle trigger blocks direct tampering of candidate_snapshot->period_corporate_tax on VALIDATED closing
  let lifecycleBlockedValidated = false;
  try {
    psql(`UPDATE public.period_closings SET candidate_snapshot = jsonb_set(candidate_snapshot, '{period_corporate_tax}', '9999.00'::jsonb) WHERE id = '${prepNov.closing_id}';`);
  } catch (err) {
    lifecycleBlockedValidated = true;
    assert.ok(`${err.stderr || ''}${err.message || ''}`.includes('Transición inválida desde VALIDATED'));
  }
  assert.equal(lifecycleBlockedValidated, true, 'VALIDATED candidate_snapshot must be protected by lifecycle trigger');

  psqlAs(SUPER_UID, `SELECT public.execute_monthly_closing_atomic('${prepNov.closing_id}', 'e-nov');`);

  const novSnap = psql(`
    SELECT ticket_facturacion || '|' || period_corporate_tax || '|' || period_corporate_payments || '|' ||
           period_corporate_adjustments || '|' || opening_receivables || '|' || closing_receivables || '|' || unreconciled_overpayments
    FROM public.period_closing_snapshots WHERE closing_id = '${prepNov.closing_id}';
  `);
  // ticket=110.04, tax=14.94+1.30=16.24, payments=100.00, adj=-5.00, open=21.39, close=69.98, overpay=27.31
  assert.equal(novSnap, '110.04|16.24|100.00|-5.00|21.39|69.98|27.31');

  // Verify P0-01.1 transactional pending debt for CO_A === 69.98 (exact match with closing_receivables!)
  psql(`
    BEGIN;
    SELECT set_config('request.jwt.claims', json_build_object('sub', '${SUPER_UID}', 'role', 'authenticated')::text, true);
    SET LOCAL ROLE authenticated;
    SELECT public.register_company_payment_atomic('${CO_A}', 69.98, 'Transferencia', 'k-nov-a-verify');
    RESET ROLE;
    DO $$ DECLARE v_app NUMERIC; v_ov NUMERIC; BEGIN
      SELECT applied_amount, overpayment_amount INTO v_app, v_ov FROM public.company_payments WHERE idempotency_key = 'k-nov-a-verify';
      IF v_app <> 69.98 OR v_ov <> 0.00 THEN RAISE EXCEPTION 'Expected 69.98/0.00, got %/%', v_app, v_ov; END IF;
    END $$;
    ROLLBACK;
  `);

  // Verify driver_settlements 80/20 untouched
  assert.equal(psql(`SELECT final_net_balance FROM public.driver_settlements WHERE id = '${SETT_DRV_ID}';`), '80.00');

  // Immutability check 1: Re-executing CLOSED closing fails
  let closedReexecFailed = false;
  try {
    psqlAs(SUPER_UID, `SELECT public.execute_monthly_closing_atomic('${prepOct.closing_id}', 'e-oct-reexec');`);
  } catch (err) {
    closedReexecFailed = true;
    assert.ok(`${err.stderr || ''}${err.message || ''}`.includes('VALIDATED'));
  }
  assert.equal(closedReexecFailed, true, 'CLOSED closing must not be re-executable');

  // Immutability check 2: Historical reconstruction at T_oct remains identical even after future company_settlement & tax_mode change
  const octCutBefore = JSON.parse(psql(`SELECT (public._compute_monthly_closing_cut(2026, 10, '2026-11-02T00:00:00Z'::timestamptz)->'snapshot')::text;`));
  psql(`
    INSERT INTO public.company_settlements (id, company_id, settlement_status, final_accumulated_balance, period_end, closed_at)
    VALUES ('77777777-7777-4777-8777-777777777771', '${CO_B}', 'closed', 11.35, '2026-11-01T04:00:00Z', '2026-12-01T10:00:00Z');
    INSERT INTO public.company_settlement_items (settlement_id, ride_id, created_at)
    SELECT '77777777-7777-4777-8777-777777777771', id, '2026-12-01T10:00:00Z'
    FROM public.rides WHERE company_id = '${CO_B}' AND created_at < '2026-11-01T04:00:00Z';
    UPDATE public.companies SET tax_mode = 'EFECTIVA_14_94' WHERE id = '${CO_B}';
  `);
  const octCutAfter = JSON.parse(psql(`SELECT (public._compute_monthly_closing_cut(2026, 10, '2026-11-02T00:00:00Z'::timestamptz)->'snapshot')::text;`));
  assert.deepEqual(octCutAfter, octCutBefore, 'Historical cut at same cutoff must be invariant after future settlement and tax_mode change');

  // Exact rollback & re-apply
  const norm = (s) => s.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim();
  psql(fs.readFileSync(RB_P0_04, 'utf8'));
  const postRbCut = psql(`SELECT pg_get_functiondef('public._compute_monthly_closing_cut(integer,integer,timestamp with time zone)'::regprocedure);`);
  const postRbExec = psql(`SELECT pg_get_functiondef('public.execute_monthly_closing_atomic(uuid,text)'::regprocedure);`);
  assert.equal(norm(postRbCut), norm(preCutDef));
  assert.equal(norm(postRbExec), norm(preExecDef));
  psql(fs.readFileSync(MIG_P0_04, 'utf8'));

  console.log('PG17 PASS [P0-04 global closing tax delta, multi-month 10.04, credit_discount sign, unreconciled_overpayment separation, P0-01.1 match & rollback verified]');
} finally {
  try { runDocker(['rm', '-f', CONTAINER]); } catch {}
}
