import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');

const MIG_PAY_BASE = path.join(APP_DIR, 'supabase', 'migrations', '20261003000002_company_payment_allocations.sql');
const MIG_BITEMP = path.join(APP_DIR, 'supabase', 'migrations', '20261121000001_bitemporal_event_ledgers.sql');
const MIG_GC_2 = path.join(APP_DIR, 'supabase', 'migrations', '20261122000001_global_closing_stage2.sql');
const MIG_GC_C1 = path.join(APP_DIR, 'supabase', 'migrations', '20261124000002_global_closing_fase_c1.sql');
const MIG_P0_01 = path.join(APP_DIR, 'supabase', 'migrations', '20261210000003_p0_01_register_company_payment_tax_mode.sql');
const MIG_P0_01_1 = path.join(APP_DIR, 'supabase', 'migrations', '20261214000001_p0_01_1_effective_tax_mode_fifo.sql');
const MIG_P0_04 = path.join(APP_DIR, 'supabase', 'migrations', '20261214000002_p0_04_global_closing_tax_and_overpayments.sql');
const MIG_P0_03 = path.join(APP_DIR, 'supabase', 'migrations', '20261214000003_p0_03_closing_persistence_and_annual_p0_04.sql');
const RB_P0_03 = path.join(APP_DIR, 'supabase', 'migrations', 'rollback', '20261214000003_p0_03_closing_persistence_and_annual_p0_04_rollback.sql');

const KPI_TS_PATH = path.join(APP_DIR, 'lib', 'reports', 'dashboard-kpis.ts');
const EXEC_TS_PATH = path.join(APP_DIR, 'lib', 'services', 'executive-reports.ts');
const REPORTS_PAGE_PATH = path.join(APP_DIR, 'app', '(dashboard)', 'reports', 'page.tsx');

const CONTAINER = 'jatapp_p003_test_pg17';
const DB = 'jatapp_p003_test';
const PASS = 'pg17_p003_local';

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

function loadFrontendModules(simulatedSupabaseError) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jatapp-p003-'));
  try {
    const compAcctShim = `
exports.calculateTaxSurcharge = function(base, taxMode = 'SIN_FACTURA') {
  const b = Math.round((base || 0) * 100) / 100;
  if (taxMode === 'IVA_13') { const t = Math.round(b * 0.13 * 100) / 100; return { baseAmount: b, taxRate: 0.13, taxAmount: t, totalAmount: Math.round((b + t) * 100) / 100, taxRateLabel: 'IVA (13%)' }; }
  if (taxMode === 'EFECTIVA_14_94') { const t = Math.round(b * 0.1494 * 100) / 100; return { baseAmount: b, taxRate: 0.1494, taxAmount: t, totalAmount: Math.round((b + t) * 100) / 100, taxRateLabel: 'Impuesto (14.94%)' }; }
  return { baseAmount: b, taxRate: 0, taxAmount: 0, totalAmount: b, taxRateLabel: 'Sin impuesto (0%)' };
};
exports.getCorporateTaxRate = function(taxMode = 'SIN_FACTURA') {
  if (taxMode === 'IVA_13') return 0.13;
  if (taxMode === 'EFECTIVA_14_94') return 0.1494;
  return 0;
};
`;
    const kpiRaw = fs.readFileSync(KPI_TS_PATH, 'utf8')
      .replace("from '@/lib/services/company-account'", "from './company-account-shim'");
    const kpiJs = ts.transpileModule(kpiRaw, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
    });

    const supabaseShim = `
exports.createClient = function() {
  return {
    auth: { getUser: async () => ({ data: { user: { id: '11111111-1111-1111-1111-111111111111' } } }) },
    from: () => ({
      upsert: () => ({ select: () => ({ single: async () => ({ data: null, error: { message: ${JSON.stringify(simulatedSupabaseError)} } }) }) }),
      select: () => ({ order: async () => ({ data: null, error: { message: ${JSON.stringify(simulatedSupabaseError)} } }) }),
    }),
  };
};
`;
    const execRaw = fs.readFileSync(EXEC_TS_PATH, 'utf8')
      .replace("from '@/lib/supabase/client'", "from './supabase-shim'")
      .replace("from '@/lib/reports/dashboard-kpis'", "from './dashboard-kpis'")
      .replace("from '@/lib/services/company-account'", "from './company-account-shim'");
    const execJs = ts.transpileModule(execRaw, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
    });

    fs.writeFileSync(path.join(tmpDir, 'company-account-shim.js'), compAcctShim);
    fs.writeFileSync(path.join(tmpDir, 'dashboard-kpis.js'), kpiJs.outputText);
    fs.writeFileSync(path.join(tmpDir, 'supabase-shim.js'), supabaseShim);
    fs.writeFileSync(path.join(tmpDir, 'executive-reports.js'), execJs.outputText);

    const require = createRequire(import.meta.url);
    return {
      kpis: require(path.join(tmpDir, 'dashboard-kpis.js')),
      exec: require(path.join(tmpDir, 'executive-reports.js')),
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

try {
  // Scenario 3: Frontend error propagation & dead modal removal
  const errMsg = 'permission denied for table period_closings (42501)';
  const { kpis, exec } = loadFrontendModules(errMsg);
  const saveRes = await exec.savePeriodClosing({
    period_start: '2027-01-01T04:00:00Z',
    period_end: '2027-02-01T04:00:00Z',
    gross_facturacion: 100,
    cash_facturacion: 0,
    qr_facturacion: 0,
    ticket_facturacion: 100,
    period_corporate_payments: 0,
    paid_settlements_amount: 0,
    central_commission_20: 20,
    total_completed_rides: 1,
    total_cancelled_rides: 0,
    company_accounts_receivable: 100,
    bonuses_delivered_amount: 0,
    pending_to_pay_drivers: 80,
    pending_to_collect_drivers: 0,
  });
  assert.equal(saveRes.closing, null);
  assert.ok(saveRes.error instanceof Error && saveRes.error.message.includes('42501'));

  const histRes = await exec.getHistoricalPeriodClosings();
  assert.equal(histRes.closings, null);
  assert.ok(histRes.error instanceof Error && histRes.error.message.includes('42501'));

  const reportsPageSrc = fs.readFileSync(REPORTS_PAGE_PATH, 'utf8');
  assert.ok(!reportsPageSrc.includes('savePeriodClosing'));
  assert.ok(!reportsPageSrc.includes('isClosingModalOpen'));
  assert.ok(!reportsPageSrc.includes('handleConfirmGlobalClose'));
  assert.ok(reportsPageSrc.includes('<GlobalClosingPanel'));
  console.log('SCENARIO 3 PASS: savePeriodClosing & getHistoricalPeriodClosings propagate errors; dead modal removed from reports/page.tsx');

  // Spin up PG17
  try { runDocker(['rm', '-f', CONTAINER]); } catch {}
  runDocker(['run', '-d', '--name', CONTAINER, '-e', `POSTGRES_PASSWORD=${PASS}`, '-e', `POSTGRES_DB=${DB}`, 'postgres:17-alpine']);
  await waitReady();

  // Base schema prerequisites
  psql(`
    DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE service_role NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE TABLE auth.users (id UUID PRIMARY KEY, email TEXT);
    CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT NULLIF(btrim(COALESCE(current_setting('request.jwt.claims', true)::jsonb ->> 'sub', '')), '')::uuid;
    $$;

    CREATE TABLE public.profiles (id uuid PRIMARY KEY, full_name text, email text, role varchar NOT NULL, is_active boolean DEFAULT true);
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
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.company_settlements (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid REFERENCES public.companies(id), settlement_status text NOT NULL DEFAULT 'closed', final_accumulated_balance numeric(10,2) DEFAULT 0.00, tax_amount numeric(10,2) DEFAULT 0.00, period_end timestamptz DEFAULT now(), closed_at timestamptz DEFAULT now());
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
      CONSTRAINT unq_period_closings_range UNIQUE (period_start, period_end)
    );
    CREATE OR REPLACE FUNCTION public.get_user_role() RETURNS varchar LANGUAGE sql STABLE SECURITY DEFINER AS $$
      SELECT role FROM public.profiles WHERE id = auth.uid() AND is_active = true;
    $$;
  `);

  for (const mig of [MIG_PAY_BASE, MIG_BITEMP, MIG_GC_2, MIG_GC_C1, MIG_P0_01, MIG_P0_01_1, MIG_P0_04]) {
    psql(fs.readFileSync(mig, 'utf8'));
  }

  // Snapshot original definitions before P0-03
  const preValidateDef = psql(`SELECT pg_get_functiondef('public.validate_annual_closing_atomic(uuid,text)'::regprocedure);`);
  const preExecuteDef = psql(`SELECT pg_get_functiondef('public.execute_annual_closing_atomic(uuid,text)'::regprocedure);`);

  // Apply P0-03
  psql(fs.readFileSync(MIG_P0_03, 'utf8'));

  // Seed users & companies
  const SUPERADMIN = '11111111-1111-1111-1111-111111111111';
  const ADMIN = '22222222-2222-2222-2222-222222222222';
  const DRIVER = '33333333-3333-3333-3333-333333333333';
  const COMP_A = 'aaaa1111-1111-1111-1111-111111111111';
  const COMP_B = 'bbbb2222-2222-2222-2222-222222222222';
  const COMP_C = 'cccc3333-3333-3333-3333-333333333333';

  psql(`
    INSERT INTO auth.users(id, email) VALUES ('${SUPERADMIN}', 'super@jat.bo'), ('${ADMIN}', 'admin@jat.bo'), ('${DRIVER}', 'drv@jat.bo');
    INSERT INTO public.profiles(id, role, full_name, email) VALUES
      ('${SUPERADMIN}', 'SUPERADMIN', 'Super', 'super@jat.bo'),
      ('${ADMIN}', 'ADMIN', 'Admin', 'admin@jat.bo'),
      ('${DRIVER}', 'DRIVER', 'Driver', 'drv@jat.bo');
    INSERT INTO public.drivers(id, profile_id) VALUES ('${DRIVER}', '${DRIVER}');
    INSERT INTO public.companies(id, business_name, tax_mode) VALUES
      ('${COMP_A}', 'Empresa SIN', 'SIN_FACTURA'),
      ('${COMP_B}', 'Empresa IVA13', 'IVA_13'),
      ('${COMP_C}', 'Empresa EF1494', 'EFECTIVA_14_94');
    UPDATE public.system_settings SET value = '2025-01' WHERE key = 'GLOBAL_CLOSING_OPENING_MONTH';
  `);

  // Scenario 1: Permission error on direct upsert into period_closings as authenticated
  let permDenied = false;
  try {
    psqlAs(ADMIN, `
      INSERT INTO public.period_closings(period_start, period_end)
      VALUES ('2027-01-01T04:00:00Z', '2027-02-01T04:00:00Z');
    `);
  } catch (e) {
    assert.ok(String(e.stderr || e.message).includes('permission denied'));
    permDenied = true;
  }
  assert.ok(permDenied);
  console.log('SCENARIO 1 PASS: Direct upsert/insert on period_closings rejected with permission denied (42501)');

  // Scenario 2: Constraint error (missing NOT NULL closing_code / period_year / period_key as postgres, and duplicate active monthly)
  let constraintErr = false;
  try {
    psql(`INSERT INTO public.period_closings(period_start, period_end) VALUES ('2027-01-01T04:00:00Z', '2027-02-01T04:00:00Z');`);
  } catch (e) {
    assert.ok(String(e.stderr || e.message).includes('null value in column'));
    constraintErr = true;
  }
  assert.ok(constraintErr);
  console.log('SCENARIO 2 PASS: Constraint NOT NULL error verified on incomplete period_closings insert');

  // Seed 12 months of 2025 across 3 tax regimes + corporate payment with unreconciled overpayment in 2025-12
  for (let m = 1; m <= 12; m++) {
    const mm = String(m).padStart(2, '0');
    const ts = `2025-${mm}-10T16:00:00Z`;
    let comp = COMP_B;
    let taxMode = 'IVA_13';
    let fare = '10.00';
    if (m === 1) { comp = COMP_B; taxMode = 'IVA_13'; fare = '100.00'; }
    else if (m === 2) { comp = COMP_C; taxMode = 'EFECTIVA_14_94'; fare = '100.00'; }
    else if (m === 3) { comp = COMP_A; taxMode = 'SIN_FACTURA'; fare = '50.00'; }
    psql(`
      INSERT INTO public.rides(company_id, driver_id, payment_method, status, total_fare, effective_tax_mode, created_at, updated_at)
      VALUES ('${comp}', '${DRIVER}', 'Ticket', 'completed', ${fare}, '${taxMode}', '${ts}', '${ts}');
    `);
  }

  // Corporate payment on COMP_B in 2025-12 for 250.00 (debt 214.70 -> applied 214.70, overpayment 35.30)
  psql(`
    INSERT INTO public.company_payments(
      company_id, amount, applied_amount, overpayment_amount,
      payment_date, payment_method, reference_number, notes,
      registered_by, idempotency_key, payment_status
    ) VALUES (
      '${COMP_B}', 250.00, 214.70, 35.30,
      '2025-12-15T16:00:00Z', 'TRANSFER', 'REF-2025-12', 'SobrePago 2025',
      '${ADMIN}', 'idem-2025-12-pay', 'unreconciled_overpayment'
    );
  `);

  // Scenarios 4, 5, 6, 7: Close all 12 months of 2025 sequentially
  const monthlyClosingsForTs = [];
  for (let m = 1; m <= 12; m++) {
    const prep = JSON.parse(psqlAs(SUPERADMIN, `SELECT public.prepare_monthly_closing_atomic(2025, ${m}, 'idem-prep-${m}')::text;`));
    const val = JSON.parse(psqlAs(SUPERADMIN, `SELECT public.validate_monthly_closing_atomic('${prep.closing_id}'::uuid, 'idem-val-${m}')::text;`));
    const execM = JSON.parse(psqlAs(SUPERADMIN, `SELECT public.execute_monthly_closing_atomic('${prep.closing_id}'::uuid, 'idem-exec-${m}')::text;`));
    assert.equal(execM.status, 'CLOSED');

    const snapRow = JSON.parse(psql(`
      SELECT row_to_json(s)::text FROM public.period_closing_snapshots s WHERE s.closing_id = '${prep.closing_id}'::uuid;
    `));
    if (m === 1) {
      assert.equal(Number(snapRow.period_corporate_tax), 13.00);
      console.log('SCENARIO 4 PASS: Monthly closing 2025-01 persisted period_corporate_tax = 13.00');
    }
    if (m === 12) {
      assert.equal(Number(snapRow.unreconciled_overpayments), 35.30);
      console.log('SCENARIO 5 PASS: Monthly closing 2025-12 persisted unreconciled_overpayments = 35.30');
    }
    monthlyClosingsForTs.push({
      id: prep.closing_id,
      closing_type: 'monthly',
      period_year: 2025,
      period_month: m,
      period_key: `2025-${String(m).padStart(2, '0')}`,
      closing_code: execM.closing_code,
      version: 1,
      status: 'closed',
      snapshot_summary: snapRow,
    });
  }
  console.log('SCENARIOS 6 & 7 PASS: 12 monthly closings (2025-01..2025-12) across SIN_FACTURA, IVA_13, EFECTIVA_14_94 executed');

  // Scenario 8: Annual closing 2025 (prepare -> validate -> execute) + TS evaluateAnnualClosingEligibility parity
  const annPrep = JSON.parse(psqlAs(SUPERADMIN, `SELECT public.prepare_annual_closing_atomic(2025, 'idem-ann-prep')::text;`));
  const annVal = JSON.parse(psqlAs(SUPERADMIN, `SELECT public.validate_annual_closing_atomic('${annPrep.closing_id}'::uuid, 'idem-ann-val')::text;`));
  assert.equal(annVal.status, 'VALIDATED');
  assert.equal(annVal.reconciliation_report.annual_receivables_rollforward_ok, true);
  assert.equal(annVal.reconciliation_report.months_continuity_ok, true);
  assert.equal(annVal.reconciliation_report.unreconciled_overpayments_non_negative_ok, true);
  assert.equal(annVal.reconciliation_report.has_clamped_receivables, false);
  assert.equal(annVal.reconciliation_report.months_rollforward_ok, true);

  // Scenario 9: Idempotency of validate & execute annual
  const annValReplay = JSON.parse(psqlAs(SUPERADMIN, `SELECT public.validate_annual_closing_atomic('${annPrep.closing_id}'::uuid, 'idem-ann-val')::text;`));
  assert.equal(annValReplay.idempotent_replay, true);

  const annExec = JSON.parse(psqlAs(SUPERADMIN, `SELECT public.execute_annual_closing_atomic('${annPrep.closing_id}'::uuid, 'idem-ann-exec')::text;`));
  assert.equal(annExec.status, 'CLOSED');
  const annExecReplay = JSON.parse(psqlAs(SUPERADMIN, `SELECT public.execute_annual_closing_atomic('${annPrep.closing_id}'::uuid, 'idem-ann-exec')::text;`));
  assert.equal(annExecReplay.idempotent_replay, true);
  console.log('SCENARIO 9 PASS: Annual closing validate/execute idempotency verified');

  const annSnap = JSON.parse(psql(`
    SELECT row_to_json(s)::text FROM public.period_closing_snapshots s WHERE s.closing_id = '${annPrep.closing_id}'::uuid;
  `));
  assert.equal(Number(annSnap.ticket_facturacion), 340.00);
  assert.equal(Number(annSnap.period_corporate_tax), 39.64);
  assert.equal(Number(annSnap.period_corporate_payments), 250.00);
  assert.equal(Number(annSnap.unreconciled_overpayments), 35.30);
  assert.equal(Number(annSnap.closing_receivables), 164.94);

  const tsAnnual = kpis.evaluateAnnualClosingEligibility(2025, monthlyClosingsForTs, '2025-01');
  assert.equal(tsAnnual.canExecuteOfficialAnnual, true);
  assert.equal(tsAnnual.consolidatedSummary.period_corporate_tax, 39.64);
  assert.equal(tsAnnual.consolidatedSummary.unreconciled_overpayments, 35.30);
  assert.equal(tsAnnual.consolidatedSummary.closing_receivables, 164.94);
  console.log('SCENARIO 8 PASS: Annual closing reconciliation & TS evaluateAnnualClosingEligibility exact parity (tax=39.64, overpay=35.30, close_recv=164.94)');

  // Scenario 10: Immutability of CLOSED closings and snapshots + monthly closings untouched
  let snapMutBlocked = false;
  let snapMutErr = '';
  try {
    psql(`UPDATE public.period_closing_snapshots SET period_corporate_tax = 999.00 WHERE closing_id = '${annPrep.closing_id}'::uuid;`);
  } catch (e) {
    snapMutErr = String(e.stderr || e.message).split(/\r?\n/).find((l) => l.includes('ERROR:')) || String(e.message);
    snapMutBlocked = true;
  }
  assert.ok(snapMutBlocked);

  let closedMutBlocked = false;
  let closedMutErr = '';
  try {
    psql(`UPDATE public.period_closings SET total_billing = 1.00 WHERE id = '${annPrep.closing_id}'::uuid;`);
  } catch (e) {
    closedMutErr = String(e.stderr || e.message).split(/\r?\n/).find((l) => l.includes('ERROR:')) || String(e.message);
    closedMutBlocked = true;
  }
  assert.ok(closedMutBlocked);

  const monthlyClosedCount = Number(psql(`SELECT COUNT(*) FROM public.period_closings WHERE closing_type = 'MONTHLY' AND period_year = 2025 AND status = 'CLOSED';`));
  assert.equal(monthlyClosedCount, 12);
  console.log(`SCENARIO 10 PASS: CLOSED period_closings (${closedMutErr}) and period_closing_snapshots (${snapMutErr}) immutable; 12 monthly closings untouched`);

  // Scenario 11: Hash integrity (corrupt candidate_snapshot_sha256 in a DRAFT->VALIDATED test)
  assert.equal(annVal.candidate_snapshot_sha256, annExec.snapshot_sha256);
  assert.equal(annSnap.snapshot_sha256, annExec.snapshot_sha256);
  const ann2Prep = JSON.parse(psqlAs(SUPERADMIN, `
    SELECT public.reopen_global_closing_atomic('${annPrep.closing_id}'::uuid, 'Reapertura prueba hash integridad', 'idem-reopen-ann')::text;
  `));
  assert.equal(ann2Prep.status, 'REOPENED');
  const annV2 = JSON.parse(psqlAs(SUPERADMIN, `SELECT public.prepare_annual_closing_atomic(2025, 'idem-ann2-prep')::text;`));
  psqlAs(SUPERADMIN, `SELECT public.validate_annual_closing_atomic('${annV2.closing_id}'::uuid, 'idem-ann2-val')::text;`);
  // Tamper candidate_snapshot bypassing trigger? No, VALIDATED allows update by postgres; let's test hash mismatch detection
  psql(`ALTER TABLE public.period_closings DISABLE TRIGGER trg_protect_period_closings_lifecycle;`);
  psql(`UPDATE public.period_closings SET candidate_snapshot = jsonb_set(candidate_snapshot, '{period_corporate_tax}', '999.00'::jsonb) WHERE id = '${annV2.closing_id}'::uuid;`);
  psql(`ALTER TABLE public.period_closings ENABLE TRIGGER trg_protect_period_closings_lifecycle;`);
  let hashBlocked = false;
  try {
    psqlAs(SUPERADMIN, `SELECT public.execute_annual_closing_atomic('${annV2.closing_id}'::uuid, 'idem-ann2-exec')::text;`);
  } catch (e) {
    assert.ok(String(e.stderr || e.message).includes('Integridad fallida'));
    hashBlocked = true;
  }
  assert.ok(hashBlocked);
  console.log('SCENARIO 11 PASS: Hash integrity verified & tampered candidate rejected with 22000');

  // Scenario 12: Exact rollback & re-apply
  psql(fs.readFileSync(RB_P0_03, 'utf8'));
  const postRbValidateDef = psql(`SELECT pg_get_functiondef('public.validate_annual_closing_atomic(uuid,text)'::regprocedure);`);
  const postRbExecuteDef = psql(`SELECT pg_get_functiondef('public.execute_annual_closing_atomic(uuid,text)'::regprocedure);`);
  assert.equal(postRbValidateDef, preValidateDef);
  assert.equal(postRbExecuteDef, preExecuteDef);
  psql(fs.readFileSync(MIG_P0_03, 'utf8'));
  console.log('SCENARIO 12 PASS: Exact rollback restored pre-P0-03 definitions and re-apply succeeded');

  // Scenario 13: Differentiate legitimate 0.00 balance vs real clamping (credit_discount) + adjustments (charge_increase / credit_discount)
  // Run in fresh DB inside same PG17 container so 2023 (clamped) -> 2024 (legitimate 0.00 + adjustments) start cleanly from 2023-01
  const DB_CLAMP = 'jatapp_p003_clamp';
  const psqlClamp = (sql) => execFileSync(
    'docker',
    ['exec', '-i', CONTAINER, 'psql', '-U', 'postgres', '-d', DB_CLAMP, '-X', '-t', '-A', '-v', 'ON_ERROR_STOP=1'],
    { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }
  ).trim();
  const psqlClampAs = (uid, sql) => {
    const out = psqlClamp(`BEGIN; SELECT set_config('request.jwt.claims', json_build_object('sub','${uid}','role','authenticated')::text, true); SET LOCAL ROLE authenticated; ${sql} COMMIT;`);
    return out.split(/\r?\n/).slice(3, -1).join('\n').trim();
  };
  psql(`CREATE DATABASE ${DB_CLAMP};`);
  psqlClamp(`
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
  `);
  for (const mig of [MIG_PAY_BASE, MIG_BITEMP, MIG_GC_2, MIG_GC_C1, MIG_P0_01, MIG_P0_01_1, MIG_P0_04, MIG_P0_03]) {
    psqlClamp(fs.readFileSync(mig, 'utf8'));
  }
  psqlClamp(`
    INSERT INTO public.profiles(id, role, full_name) VALUES ('${SUPERADMIN}','SUPERADMIN','Super'), ('${DRIVER}','DRIVER','Drv');
    INSERT INTO public.drivers(id, profile_id) VALUES ('${DRIVER}','${DRIVER}');
    INSERT INTO public.companies(id, business_name, tax_mode) VALUES ('${COMP_A}','CoA','SIN_FACTURA'), ('${COMP_B}','CoB','IVA_13');
    UPDATE public.system_settings SET value = '2023-01' WHERE key = 'GLOBAL_CLOSING_OPENING_MONTH';

    -- 2023-06: CoA ticket 50.00 + credit_discount 80.00 -> raw_closing = -30.00 -> clamped to 0.00!
    INSERT INTO public.rides(company_id, driver_id, payment_method, status, total_fare, effective_tax_mode, created_at, updated_at)
    VALUES ('${COMP_A}', '${DRIVER}', 'Ticket', 'completed', 50.00, 'SIN_FACTURA', '2023-06-15T16:00:00Z', '2023-06-15T16:00:00Z');
    INSERT INTO public.company_adjustments(company_id, adjustment_type, amount, adjustment_status, reason, created_at)
    VALUES ('${COMP_A}', 'credit_discount', 80.00, 'active', 'Descuento mayor al saldo', '2023-06-20T16:00:00Z');

    -- 2024: CoB ticket 100.00 (IVA_13 -> 113.00) + charge_increase 10.00 - credit_discount 5.00 = 118.00; exact payment 118.00 -> legitimate 0.00 (NO clamping!)
    INSERT INTO public.rides(company_id, driver_id, payment_method, status, total_fare, effective_tax_mode, created_at, updated_at)
    VALUES ('${COMP_B}', '${DRIVER}', 'Ticket', 'completed', 100.00, 'IVA_13', '2024-03-15T16:00:00Z', '2024-03-15T16:00:00Z');
    INSERT INTO public.company_adjustments(company_id, adjustment_type, amount, adjustment_status, reason, created_at) VALUES
      ('${COMP_B}', 'charge_increase', 10.00, 'active', 'Recargo operativo', '2024-04-10T16:00:00Z'),
      ('${COMP_B}', 'credit_discount', 5.00, 'active', 'Descuento comercial', '2024-05-10T16:00:00Z');
    INSERT INTO public.company_payments(company_id, amount, applied_amount, overpayment_amount, payment_date, payment_method, registered_by, idempotency_key, payment_status)
    VALUES ('${COMP_B}', 118.00, 118.00, 0.00, '2024-12-10T16:00:00Z', 'TRANSFER', '${SUPERADMIN}', 'pay-2024-exact', 'confirmed');
  `);

  for (const yr of [2023, 2024]) {
    for (let m = 1; m <= 12; m++) {
      const p = JSON.parse(psqlClampAs(SUPERADMIN, `SELECT public.prepare_monthly_closing_atomic(${yr}, ${m}, 'c-p-${yr}-${m}')::text;`));
      psqlClampAs(SUPERADMIN, `SELECT public.validate_monthly_closing_atomic('${p.closing_id}'::uuid, 'c-v-${yr}-${m}')::text;`);
      psqlClampAs(SUPERADMIN, `SELECT public.execute_monthly_closing_atomic('${p.closing_id}'::uuid, 'c-e-${yr}-${m}')::text;`);
    }
  }
  const a23p = JSON.parse(psqlClampAs(SUPERADMIN, `SELECT public.prepare_annual_closing_atomic(2023, 'ca-23-p')::text;`));
  const a23v = JSON.parse(psqlClampAs(SUPERADMIN, `SELECT public.validate_annual_closing_atomic('${a23p.closing_id}'::uuid, 'ca-23-v')::text;`));
  assert.equal(a23v.reconciliation_report.has_clamped_receivables, true);
  assert.equal(a23v.reconciliation_report.months_rollforward_ok, true);

  const a24p = JSON.parse(psqlClampAs(SUPERADMIN, `SELECT public.prepare_annual_closing_atomic(2024, 'ca-24-p')::text;`));
  const a24v = JSON.parse(psqlClampAs(SUPERADMIN, `SELECT public.validate_annual_closing_atomic('${a24p.closing_id}'::uuid, 'ca-24-v')::text;`));
  assert.equal(a24v.reconciliation_report.has_clamped_receivables, false);
  assert.equal(a24v.reconciliation_report.months_rollforward_ok, true);
  const a24e = JSON.parse(psqlClampAs(SUPERADMIN, `SELECT public.execute_annual_closing_atomic('${a24p.closing_id}'::uuid, 'ca-24-e')::text;`));
  assert.equal(a24e.status, 'CLOSED');
  console.log('SCENARIO 13 PASS: Real clamping (2023: has_clamped_receivables=true) vs legitimate 0.00 + adjustments (2024: has_clamped_receivables=false) verified');

  console.log('ALL 13 P0-03 SCENARIOS PASSED');
} finally {
  try { runDocker(['rm', '-f', CONTAINER]); } catch {}
}
