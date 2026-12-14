import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');

const MIG_PAY_BASE = path.join(APP_DIR, 'supabase', 'migrations', '20261003000002_company_payment_allocations.sql');
const MIG_P0_01 = path.join(APP_DIR, 'supabase', 'migrations', '20261210000003_p0_01_register_company_payment_tax_mode.sql');
const MIG_P0_01_1 = path.join(APP_DIR, 'supabase', 'migrations', '20261214000001_p0_01_1_effective_tax_mode_fifo.sql');
const RB_P0_01_1 = path.join(APP_DIR, 'supabase', 'migrations', 'rollback', '20261214000001_p0_01_1_effective_tax_mode_fifo_rollback.sql');
const KPI_TS_PATH = path.join(APP_DIR, 'lib', 'reports', 'dashboard-kpis.ts');

function loadDashboardKpis() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jatapp-p0011-kpi-'));
  try {
    const companyAccountShim = `
exports.calculateTaxSurcharge = function calculateTaxSurcharge(baseAmount, taxMode = 'SIN_FACTURA') {
  const base = Math.round((baseAmount || 0) * 100) / 100;
  let taxAmount = 0;
  let taxRateLabel = 'Sin impuesto (0%)';
  if (taxMode === 'IVA_13') { taxRateLabel = 'IVA (13%)'; taxAmount = Math.round(base * 0.13 * 100) / 100; }
  else if (taxMode === 'EFECTIVA_14_94') { taxRateLabel = 'Impuesto (14.94%)'; taxAmount = Math.round(base * 0.1494 * 100) / 100; }
  return { tax_mode: taxMode, tax_rate_label: taxRateLabel, subtotal_base: base, tax_amount: taxAmount, total_with_tax: Math.round((base + taxAmount) * 100) / 100 };
};
`;
    const shimPath = path.join(tmpDir, 'company-account.cjs');
    fs.writeFileSync(shimPath, companyAccountShim, 'utf8');
    const transpiled = ts.transpileModule(fs.readFileSync(KPI_TS_PATH, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
    }).outputText.replace(/require\(["']@\/lib\/services\/company-account["']\)/g, `require(${JSON.stringify(shimPath)})`);
    const kpiCjsPath = path.join(tmpDir, 'dashboard-kpis.cjs');
    fs.writeFileSync(kpiCjsPath, transpiled, 'utf8');
    return createRequire(import.meta.url)(kpiCjsPath);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

const { buildCompanyIndicatorDetails, computeCompanyConsolidatedMetrics, round2 } = loadDashboardKpis();

const CONTAINER = 'jatapp_p0011_test_pg17';
const DB = 'jatapp_p0011_test';
const PASS = 'pg17_p0011_local';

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

function psqlAsync(sql) {
  return new Promise((resolve) => {
    const child = spawn(
      'docker',
      ['exec', '-i', CONTAINER, 'psql', '-U', 'postgres', '-d', DB, '-X', '-t', '-A', '-v', 'ON_ERROR_STOP=1'],
      { stdio: ['pipe', 'pipe', 'pipe'] }
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('close', (code) => resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() }));
    child.stdin.write(sql);
    child.stdin.end();
  });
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

function expectFailAs(userId, sql, expectedMsg) {
  let failed = false;
  try {
    psqlAs(userId, sql);
  } catch (err) {
    failed = true;
    const msg = `${err.stderr || ''}\n${err.message || ''}`;
    assert.ok(msg.includes(expectedMsg), `Expected "${expectedMsg}" in error, got: ${msg}`);
  }
  assert.equal(failed, true, `Expected SQL to fail with "${expectedMsg}"`);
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
    CREATE TABLE public.companies (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_name text NOT NULL, tax_mode text NOT NULL DEFAULT 'SIN_FACTURA', status text NOT NULL DEFAULT 'active');
    CREATE TABLE public.company_users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid REFERENCES public.companies(id), profile_id uuid REFERENCES public.profiles(id));
    CREATE TABLE public.company_tax_mode_history (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      event_sequence bigserial NOT NULL,
      company_id uuid NOT NULL REFERENCES public.companies(id),
      tax_mode varchar(20) NOT NULL,
      valid_from timestamptz NOT NULL,
      valid_to timestamptz,
      recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      changed_by uuid,
      is_baseline boolean NOT NULL DEFAULT false,
      reason text
    );
    CREATE TABLE public.drivers (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), profile_id uuid REFERENCES public.profiles(id));
    CREATE TABLE public.driver_settlements (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), driver_id uuid REFERENCES public.drivers(id), final_net_balance numeric(10,2) DEFAULT 80.00);
    CREATE TABLE public.rides (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid REFERENCES public.companies(id),
      driver_id uuid REFERENCES public.drivers(id),
      status text NOT NULL DEFAULT 'completed',
      payment_method text NOT NULL DEFAULT 'Ticket',
      effective_tax_mode varchar(20),
      total_fare numeric(10,2) NOT NULL DEFAULT 0.00,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.company_settlements (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid REFERENCES public.companies(id), settlement_status text NOT NULL DEFAULT 'closed', final_accumulated_balance numeric(10,2) DEFAULT 0.00, period_end timestamptz DEFAULT now(), closed_at timestamptz DEFAULT now());
    CREATE TABLE public.company_settlement_items (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), settlement_id uuid REFERENCES public.company_settlements(id), ride_id uuid UNIQUE REFERENCES public.rides(id));
    CREATE TABLE public.company_adjustments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid REFERENCES public.companies(id), adjustment_type text NOT NULL, amount numeric(10,2) NOT NULL, adjustment_status text NOT NULL DEFAULT 'pending');
    CREATE TABLE public.company_payments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES public.companies(id), amount numeric(10,2) NOT NULL, applied_amount numeric(10,2) NOT NULL, overpayment_amount numeric(10,2) NOT NULL DEFAULT 0.00, payment_date timestamptz NOT NULL DEFAULT now(), payment_method varchar(50) NOT NULL, reference_number varchar(100), notes text, registered_by uuid, idempotency_key varchar(100) UNIQUE, payment_status varchar(50) NOT NULL DEFAULT 'confirmed', created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE public.company_credit_movements (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES public.companies(id), payment_id uuid REFERENCES public.company_payments(id), settlement_id uuid, source_credit_movement_id uuid, credit_type text NOT NULL, amount numeric(10,2) NOT NULL, balance_after numeric(10,2) NOT NULL, reason text, created_by uuid, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE public.system_settings (key text PRIMARY KEY, value text NOT NULL);

    CREATE OR REPLACE FUNCTION public.get_user_role() RETURNS varchar LANGUAGE sql STABLE SECURITY DEFINER AS $$
      SELECT role FROM public.profiles WHERE id = auth.uid() AND is_active = true;
    $$;
  `);

  psql(fs.readFileSync(MIG_PAY_BASE, 'utf8'));
  psql(fs.readFileSync(MIG_P0_01, 'utf8'));
  const preMigDef = psql(`SELECT pg_get_functiondef('public.register_company_payment_atomic(uuid,numeric,character varying,character varying,character varying,text)'::regprocedure);`);
  psql(fs.readFileSync(MIG_P0_01_1, 'utf8'));

  const ADMIN_UID = '11111111-1111-4111-8111-111111111111';
  const DRV_ID = '22222222-2222-4222-8222-222222222221';
  const SETT_DRV_ID = '22222222-2222-4222-8222-222222222222';
  const CO_MIXED = '44444444-4444-4444-8444-444444444441';
  const CO_HIST = '44444444-4444-4444-8444-444444444442';
  const CO_CONC = '44444444-4444-4444-8444-444444444443';

  psql(`
    INSERT INTO public.profiles (id, full_name, role) VALUES ('${ADMIN_UID}', 'Admin', 'ADMIN');
    INSERT INTO public.drivers (id) VALUES ('${DRV_ID}');
    INSERT INTO public.driver_settlements (id, driver_id, final_net_balance) VALUES ('${SETT_DRV_ID}', '${DRV_ID}', 80.00);

    INSERT INTO public.companies (id, business_name, tax_mode) VALUES
      ('${CO_MIXED}', 'Mixed Regimes Corp', 'EFECTIVA_14_94'),
      ('${CO_HIST}', 'Historical Fallback Corp', 'EFECTIVA_14_94'),
      ('${CO_CONC}', 'Concurrency Mixed', 'IVA_13');

    -- CO_MIXED: interleaved effective_tax_mode in chronological FIFO order + Cash/QR excluded
    --   10-01 SIN_FACTURA    10.04 -> cap 10.04
    --   10-02 IVA_13         10.04 -> cap 11.35 (cum IVA 10.04 -> 11.35)
    --   10-03 EFECTIVA_14_94 10.04 -> cap 11.54 (cum EFF 10.04 -> 11.54)
    --   10-04 IVA_13         10.04 -> cap 11.34 (cum IVA 20.08 -> 22.69 - 11.35 = 11.34)
    --   10-05 SIN_FACTURA    10.04 -> cap 10.04 (cum SIN 20.08 -> 20.08)
    --   10-06 EFECTIVA_14_94 10.04 -> cap 11.54 (cum EFF 20.08 -> 23.08 - 11.54 = 11.54)
    --   Total = 20.08 + 22.69 + 23.08 = 65.85
    INSERT INTO public.rides (id, company_id, driver_id, status, payment_method, effective_tax_mode, total_fare, created_at) VALUES
      ('44440000-0000-4000-8000-000000000000', '${CO_MIXED}', '${DRV_ID}', 'completed', 'Efectivo', 'IVA_13', 500.00, '2026-09-30T10:00:00Z'),
      ('44440000-0000-4000-8000-000000000099', '${CO_MIXED}', '${DRV_ID}', 'completed', 'QR', 'IVA_13', 300.00, '2026-09-30T11:00:00Z'),
      ('44440000-0000-4000-8000-000000000001', '${CO_MIXED}', '${DRV_ID}', 'completed', 'Ticket', 'SIN_FACTURA', 10.04, '2026-10-01T10:00:00Z'),
      ('44440000-0000-4000-8000-000000000002', '${CO_MIXED}', '${DRV_ID}', 'completed', 'Ticket', 'IVA_13', 10.04, '2026-10-02T10:00:00Z'),
      ('44440000-0000-4000-8000-000000000003', '${CO_MIXED}', '${DRV_ID}', 'completed', 'Ticket', 'EFECTIVA_14_94', 10.04, '2026-10-03T10:00:00Z'),
      ('44440000-0000-4000-8000-000000000004', '${CO_MIXED}', '${DRV_ID}', 'completed', 'Ticket', 'IVA_13', 10.04, '2026-10-04T10:00:00Z'),
      ('44440000-0000-4000-8000-000000000005', '${CO_MIXED}', '${DRV_ID}', 'completed', 'Ticket', 'SIN_FACTURA', 10.04, '2026-10-05T10:00:00Z'),
      ('44440000-0000-4000-8000-000000000006', '${CO_MIXED}', '${DRV_ID}', 'completed', 'Ticket', 'EFECTIVA_14_94', 10.04, '2026-10-06T10:00:00Z');

    -- CO_HIST: rides with effective_tax_mode IS NULL resolved via company_tax_mode_history
    -- Includes duplicate valid_from tie broken by recorded_at & event_sequence!
    INSERT INTO public.company_tax_mode_history (company_id, tax_mode, valid_from, valid_to, recorded_at) VALUES
      ('${CO_HIST}', 'SIN_FACTURA', '2026-10-01T00:00:00Z', '2026-11-01T00:00:00Z', '2026-10-01T00:00:00Z'),
      ('${CO_HIST}', 'SIN_FACTURA', '2026-11-01T00:00:00Z', '2026-12-01T00:00:00Z', '2026-11-01T00:00:00Z'),
      ('${CO_HIST}', 'IVA_13',      '2026-11-01T00:00:00Z', '2026-12-01T00:00:00Z', '2026-11-01T01:00:00Z'),
      ('${CO_HIST}', 'EFECTIVA_14_94', '2026-12-01T00:00:00Z', NULL, '2026-12-01T00:00:00Z');

    INSERT INTO public.rides (id, company_id, driver_id, status, payment_method, effective_tax_mode, total_fare, created_at) VALUES
      ('55550000-0000-4000-8000-000000000000', '${CO_HIST}', '${DRV_ID}', 'completed', 'Ticket', NULL, 100.00, '2026-09-15T10:00:00Z'),
      ('55550000-0000-4000-8000-000000000001', '${CO_HIST}', '${DRV_ID}', 'completed', 'Ticket', NULL, 100.00, '2026-10-15T10:00:00Z'),
      ('55550000-0000-4000-8000-000000000002', '${CO_HIST}', '${DRV_ID}', 'completed', 'Ticket', NULL, 100.00, '2026-11-15T10:00:00Z'),
      ('55550000-0000-4000-8000-000000000003', '${CO_HIST}', '${DRV_ID}', 'completed', 'Ticket', NULL, 100.00, '2026-12-05T10:00:00Z');
    -- Expected CO_HIST: 100.00 (safe SIN_FACTURA fallback, no companies.tax_mode leak) + 100.00 (SIN) + 113.00 (IVA_13) + 114.94 (EFF) = 427.94

    -- CO_CONC
    INSERT INTO public.rides (company_id, driver_id, status, payment_method, effective_tax_mode, total_fare, created_at) VALUES
      ('${CO_CONC}', '${DRV_ID}', 'completed', 'Ticket', 'IVA_13', 100.00, '2026-12-01T10:00:00Z');
  `);

  // 1. CO_MIXED: Partial 1 (25.00) -> ride1=10.04, ride2=11.35, ride3=3.61 (sum 25.00)
  const pMix1 = psqlAs(ADMIN_UID, `SELECT public.register_company_payment_atomic('${CO_MIXED}', 25.00, 'Transferencia', 'k-mix-1');`);
  assert.equal(psqlAs(ADMIN_UID, `SELECT public.register_company_payment_atomic('${CO_MIXED}', 25.00, 'Transferencia', 'k-mix-1');`), pMix1);
  expectFailAs(ADMIN_UID, `SELECT public.register_company_payment_atomic('${CO_MIXED}', 24.00, 'Transferencia', 'k-mix-1');`, 'idempotencia duplicada');

  const mixStep1 = psql(`
    SELECT string_agg(r.id || ':' || COALESCE(al.alloc, 0.00), ',' ORDER BY r.created_at ASC, r.id ASC)
    FROM public.rides r
    LEFT JOIN (SELECT ride_id, SUM(amount_applied) AS alloc FROM public.company_payment_allocations GROUP BY ride_id) al ON al.ride_id = r.id
    WHERE r.company_id = '${CO_MIXED}' AND r.payment_method = 'Ticket';
  `);
  assert.equal(mixStep1, [
    '44440000-0000-4000-8000-000000000001:10.04',
    '44440000-0000-4000-8000-000000000002:11.35',
    '44440000-0000-4000-8000-000000000003:3.61',
    '44440000-0000-4000-8000-000000000004:0.00',
    '44440000-0000-4000-8000-000000000005:0.00',
    '44440000-0000-4000-8000-000000000006:0.00',
  ].join(','));

  // 2. CO_MIXED: Partial 2 (40.85) completes exact 65.85
  const pMix2 = psqlAs(ADMIN_UID, `SELECT public.register_company_payment_atomic('${CO_MIXED}', 40.85, 'Transferencia', 'k-mix-2');`);
  assert.equal(psql(`SELECT applied_amount || ':' || overpayment_amount FROM public.company_payments WHERE id = '${pMix2}';`), '40.85:0.00');
  const mixStep2 = psql(`
    SELECT string_agg(r.id || ':' || COALESCE(al.alloc, 0.00), ',' ORDER BY r.created_at ASC, r.id ASC)
    FROM public.rides r
    LEFT JOIN (SELECT ride_id, SUM(amount_applied) AS alloc FROM public.company_payment_allocations GROUP BY ride_id) al ON al.ride_id = r.id
    WHERE r.company_id = '${CO_MIXED}' AND r.payment_method = 'Ticket';
  `);
  const expectedFinalCaps = [
    { id: '44440000-0000-4000-8000-000000000001', cap: 10.04, mode: 'SIN_FACTURA', ts: '2026-10-01T10:00:00Z' },
    { id: '44440000-0000-4000-8000-000000000002', cap: 11.35, mode: 'IVA_13', ts: '2026-10-02T10:00:00Z' },
    { id: '44440000-0000-4000-8000-000000000003', cap: 11.54, mode: 'EFECTIVA_14_94', ts: '2026-10-03T10:00:00Z' },
    { id: '44440000-0000-4000-8000-000000000004', cap: 11.34, mode: 'IVA_13', ts: '2026-10-04T10:00:00Z' },
    { id: '44440000-0000-4000-8000-000000000005', cap: 10.04, mode: 'SIN_FACTURA', ts: '2026-10-05T10:00:00Z' },
    { id: '44440000-0000-4000-8000-000000000006', cap: 11.54, mode: 'EFECTIVA_14_94', ts: '2026-10-06T10:00:00Z' },
  ];
  assert.equal(mixStep2, expectedFinalCaps.map((x) => `${x.id}:${x.cap.toFixed(2)}`).join(','));

  // 3. Verify TypeScript computeCompanyConsolidatedMetrics & buildCompanyIndicatorDetails match SQL 100%!
  const tsRides = expectedFinalCaps.map((x) => ({
    id: x.id,
    total_fare: 10.04,
    status: 'completed',
    payment_method: 'Ticket',
    effective_tax_mode: x.mode,
    created_at: x.ts,
  }));
  const tsPays = [
    { id: pMix1, amount: 25.00, applied_amount: 25.00, overpayment_amount: 0, payment_date: '2026-10-07T10:00:00Z', payment_status: 'confirmed' },
    { id: pMix2, amount: 40.85, applied_amount: 40.85, overpayment_amount: 0, payment_date: '2026-10-08T10:00:00Z', payment_status: 'confirmed' },
  ];
  const tsAllocs = expectedFinalCaps.map((x) => ({ ride_id: x.id, payment_id: pMix2, amount_applied: x.cap }));
  const metrics = computeCompanyConsolidatedMetrics('EFECTIVA_14_94', tsRides, tsPays, []);
  assert.equal(metrics.total_billed, 65.85);
  assert.equal(metrics.pending_balance, 0);
  const details = buildCompanyIndicatorDetails('EFECTIVA_14_94', tsRides, tsPays, [], tsAllocs);
  assert.equal(details.pending_debt_items.length, 0);
  for (let i = 0; i < expectedFinalCaps.length; i++) {
    assert.equal(details.billed_charges[i].ride_id, expectedFinalCaps[i].id);
    assert.equal(details.billed_charges[i].total_with_tax, expectedFinalCaps[i].cap);
    assert.equal(details.billed_charges[i].payment_status, 'PAGADO');
  }

  // 4. CO_HIST: bitemporal fallback + safe SIN_FACTURA when no history covers 2026-09-15 (100.00 + 100.00 + 113.00 + 114.94 = 427.94)
  const pHist = psqlAs(ADMIN_UID, `SELECT public.register_company_payment_atomic('${CO_HIST}', 427.94, 'Transferencia', 'k-hist-1');`);
  assert.equal(psql(`SELECT applied_amount || ':' || overpayment_amount FROM public.company_payments WHERE id = '${pHist}';`), '427.94:0.00');
  const histAllocs = psql(`
    SELECT string_agg(r.id || ':' || cpa.amount_applied, ',' ORDER BY r.created_at ASC)
    FROM public.company_payment_allocations cpa JOIN public.rides r ON r.id = cpa.ride_id
    WHERE cpa.payment_id = '${pHist}';
  `);
  assert.equal(histAllocs, [
    '55550000-0000-4000-8000-000000000000:100.00',
    '55550000-0000-4000-8000-000000000001:100.00',
    '55550000-0000-4000-8000-000000000002:113.00',
    '55550000-0000-4000-8000-000000000003:114.94',
  ].join(','));

  // 5. Concurrency + 80/20 invariance
  const concSql = (k) => `BEGIN; SELECT set_config('request.jwt.claims', json_build_object('sub','${ADMIN_UID}','role','authenticated')::text, true); SET LOCAL ROLE authenticated; SELECT public.register_company_payment_atomic('${CO_CONC}', 113.00, 'Transferencia', '${k}'); COMMIT;`;
  const [c1, c2] = await Promise.all([psqlAsync(concSql('k-c1')), psqlAsync(concSql('k-c2'))]);
  assert.equal(c1.code, 0, c1.stderr);
  assert.equal(c2.code, 0, c2.stderr);
  assert.equal(psql(`SELECT SUM(applied_amount) || ':' || SUM(overpayment_amount) FROM public.company_payments WHERE company_id = '${CO_CONC}';`), '113.00:113.00');
  assert.equal(psql(`SELECT final_net_balance FROM public.driver_settlements WHERE id = '${SETT_DRV_ID}';`), '80.00');

  // 6. Rollback exactness to 20261210000003 & re-apply
  const norm = (s) => s.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim();
  psql(fs.readFileSync(RB_P0_01_1, 'utf8'));
  const postRb = psql(`SELECT pg_get_functiondef('public.register_company_payment_atomic(uuid,numeric,character varying,character varying,character varying,text)'::regprocedure);`);
  assert.equal(norm(postRb), norm(preMigDef));
  psql(fs.readFileSync(MIG_P0_01_1, 'utf8'));

  console.log('PG17 PASS [P0-01.1 bitemporal effective_tax_mode + multi-regime FIFO + TS exact match + concurrency + rollback verified]');
} finally {
  try { runDocker(['rm', '-f', CONTAINER]); } catch {}
}
