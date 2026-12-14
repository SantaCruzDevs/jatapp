import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');

const MIG_PAY_BASE = path.join(APP_DIR, 'supabase', 'migrations', '20261003000002_company_payment_allocations.sql');
const MIG_P0_01 = path.join(APP_DIR, 'supabase', 'migrations', '20261210000003_p0_01_register_company_payment_tax_mode.sql');
const RB_P0_01 = path.join(APP_DIR, 'supabase', 'migrations', 'rollback', '20261210000003_p0_01_register_company_payment_tax_mode_rollback.sql');

const CONTAINER = 'jatapp_p001_test_pg17';
const DB = 'jatapp_p001_test';
const PASS = 'pg17_p001_local_only';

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
    child.on('close', (code) => {
      resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() });
    });
    child.stdin.write(sql);
    child.stdin.end();
  });
}

function psqlAs(userId, sql) {
  const out = psql(`
    BEGIN;
    SELECT set_config('request.jwt.claims', '{"sub":"${userId}","role":"authenticated"}', true);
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
    CREATE TABLE public.drivers (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), profile_id uuid REFERENCES public.profiles(id));
    CREATE TABLE public.driver_settlements (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), driver_id uuid REFERENCES public.drivers(id), final_net_balance numeric(10,2) DEFAULT 80.00);
    CREATE TABLE public.rides (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid REFERENCES public.companies(id), driver_id uuid REFERENCES public.drivers(id), status text NOT NULL DEFAULT 'completed', payment_method text NOT NULL DEFAULT 'Ticket', total_fare numeric(10,2) NOT NULL DEFAULT 0.00, created_at timestamptz NOT NULL DEFAULT now());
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
  const preMigDef = psql(`SELECT pg_get_functiondef('public.register_company_payment_atomic(uuid,numeric,character varying,character varying,character varying,text)'::regprocedure);`);
  psql(fs.readFileSync(MIG_P0_01, 'utf8'));

  const ADMIN_UID = '11111111-1111-4111-8111-111111111111';
  const DRV_UID = '11111111-1111-4111-8111-111111111112';
  const CLIENT_UID = '11111111-1111-4111-8111-111111111113';
  const DRV_ID = '22222222-2222-4222-8222-222222222221';
  const SETT_DRV_ID = '22222222-2222-4222-8222-222222222222';

  const CO_SIN = '33333333-3333-4333-8333-333333333331';
  const CO_IVA_1 = '33333333-3333-4333-8333-333333333332';
  const CO_IVA_10 = '33333333-3333-4333-8333-333333333333';
  const CO_IVA_20 = '33333333-3333-4333-8333-333333333334';
  const CO_IVA_100 = '33333333-3333-4333-8333-333333333335';
  const CO_EFF = '33333333-3333-4333-8333-333333333336';
  const CO_CONC = '33333333-3333-4333-8333-333333333337';
  const CO_TIE = '33333333-3333-4333-8333-333333333338';

  const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

  function verifyPerRideFifo(companyId, taxRate, expectedCorporateDebt, expectedTotalApplied) {
    const raw = psql(`
      SELECT r.id || '|' || r.total_fare || '|' || COALESCE(al.alloc, 0.00)
      FROM public.rides r
      LEFT JOIN (
        SELECT cpa.ride_id, SUM(cpa.amount_applied) AS alloc
        FROM public.company_payment_allocations cpa
        JOIN public.company_payments cp ON cp.id = cpa.payment_id
        WHERE cp.payment_status <> 'voided'
        GROUP BY cpa.ride_id
      ) al ON al.ride_id = r.id
      WHERE r.company_id = '${companyId}'
        AND r.status = 'completed'
        AND LOWER(COALESCE(r.payment_method, '')) = 'ticket'
        AND NOT EXISTS (SELECT 1 FROM public.company_settlement_items WHERE ride_id = r.id)
      ORDER BY r.created_at ASC, r.id ASC;
    `);
    const rows = raw ? raw.split(/\r?\n/).filter(Boolean).map((line) => {
      const [id, fare, alloc] = line.split('|');
      return { id, fare: Number(fare), alloc: Number(alloc) };
    }) : [];
    assert.ok(rows.length > 0, `Expected rides for ${companyId}`);

    let runBase = 0;
    let runWithTax = 0;
    let remExpected = round2(expectedTotalApplied);
    let sumCaps = 0;
    let sumAlloc = 0;

    for (const row of rows) {
      runBase = round2(runBase + row.fare);
      const targetCum = round2(runBase + round2(runBase * taxRate));
      const cap = Math.max(0, round2(targetCum - runWithTax));
      runWithTax = round2(runWithTax + cap);

      const expectedAlloc = round2(Math.min(remExpected, cap));
      remExpected = round2(remExpected - expectedAlloc);
      const outstanding = round2(cap - row.alloc);

      assert.ok(cap >= 0, `Negative cap on ride ${row.id}`);
      assert.ok(row.alloc <= cap + 0.0001, `Allocation ${row.alloc} exceeds cap ${cap} on ride ${row.id}`);
      assert.ok(outstanding >= -0.0001, `Negative outstanding ${outstanding} on ride ${row.id}`);
      assert.equal(row.alloc, expectedAlloc, `FIFO allocation mismatch on ride ${row.id}`);

      if (expectedTotalApplied === expectedCorporateDebt) {
        assert.equal(outstanding, 0, `Expected 0 outstanding after full payment on ride ${row.id}`);
      }

      sumCaps = round2(sumCaps + cap);
      sumAlloc = round2(sumAlloc + row.alloc);
    }

    assert.equal(sumCaps, expectedCorporateDebt, `Sum of caps ${sumCaps} !== corporate debt ${expectedCorporateDebt}`);
    assert.equal(sumAlloc, expectedTotalApplied, `Sum of allocations ${sumAlloc} !== applied ${expectedTotalApplied}`);
    return rows;
  }

  psql(`
    INSERT INTO public.profiles (id, full_name, role) VALUES
      ('${ADMIN_UID}', 'Admin', 'ADMIN'),
      ('${DRV_UID}', 'Driver', 'DRIVER'),
      ('${CLIENT_UID}', 'Client', 'CLIENT_USER');
    INSERT INTO public.drivers (id, profile_id) VALUES ('${DRV_ID}', '${DRV_UID}');
    INSERT INTO public.driver_settlements (id, driver_id, final_net_balance) VALUES ('${SETT_DRV_ID}', '${DRV_ID}', 80.00);
    INSERT INTO public.companies (id, business_name, tax_mode) VALUES
      ('${CO_SIN}', 'Sin Factura Corp', 'SIN_FACTURA'),
      ('${CO_IVA_1}', 'IVA 1 Ride', 'IVA_13'),
      ('${CO_IVA_10}', 'IVA 10 Rides', 'IVA_13'),
      ('${CO_IVA_20}', 'IVA 20 Rides', 'IVA_13'),
      ('${CO_IVA_100}', 'IVA 100 Rides', 'IVA_13'),
      ('${CO_EFF}', 'Efectiva 14.94', 'EFECTIVA_14_94'),
      ('${CO_CONC}', 'Concurrency IVA', 'IVA_13'),
      ('${CO_TIE}', 'UUID Tie Break IVA', 'IVA_13');

    -- Cash & QR rides ignored by corporate payment RPC
    INSERT INTO public.rides (company_id, driver_id, status, payment_method, total_fare, created_at) VALUES
      ('${CO_IVA_100}', '${DRV_ID}', 'completed', 'Efectivo', 500.00, '2026-12-01T09:00:00Z'),
      ('${CO_IVA_100}', '${DRV_ID}', 'completed', 'QR', 300.00, '2026-12-01T09:30:00Z');

    -- SIN_FACTURA: 2 rides of 50.00 = 100.00
    INSERT INTO public.rides (company_id, driver_id, status, payment_method, total_fare, created_at) VALUES
      ('${CO_SIN}', '${DRV_ID}', 'completed', 'Ticket', 50.00, '2026-12-01T10:00:00Z'),
      ('${CO_SIN}', '${DRV_ID}', 'completed', 'Ticket', 50.00, '2026-12-01T11:00:00Z');

    -- IVA 1 ride: 33.33 -> 37.66
    INSERT INTO public.rides (company_id, driver_id, status, payment_method, total_fare, created_at) VALUES
      ('${CO_IVA_1}', '${DRV_ID}', 'completed', 'Ticket', 33.33, '2026-12-01T10:00:00Z');

    -- IVA 10 rides of 10.04 = 100.40 base -> 113.45 total
    INSERT INTO public.rides (company_id, driver_id, status, payment_method, total_fare, created_at)
    SELECT '${CO_IVA_10}', '${DRV_ID}', 'completed', 'Ticket', 10.04, '2026-12-01T10:00:00Z'::timestamptz + (g * interval '1 minute')
    FROM generate_series(1, 10) AS g;

    -- IVA 20 rides of 10.04 = 200.80 base -> 226.90 total
    INSERT INTO public.rides (company_id, driver_id, status, payment_method, total_fare, created_at)
    SELECT '${CO_IVA_20}', '${DRV_ID}', 'completed', 'Ticket', 10.04, '2026-12-01T10:00:00Z'::timestamptz + (g * interval '1 minute')
    FROM generate_series(1, 20) AS g;

    -- IVA 100 rides of 10.04 = 1004.00 base -> 1134.52 total
    INSERT INTO public.rides (company_id, driver_id, status, payment_method, total_fare, created_at)
    SELECT '${CO_IVA_100}', '${DRV_ID}', 'completed', 'Ticket', 10.04, '2026-12-01T10:00:00Z'::timestamptz + (g * interval '1 minute')
    FROM generate_series(1, 100) AS g;

    -- EFECTIVA_14_94: 100 rides of 10.04 = 1004.00 base -> 1154.00 total
    INSERT INTO public.rides (company_id, driver_id, status, payment_method, total_fare, created_at)
    SELECT '${CO_EFF}', '${DRV_ID}', 'completed', 'Ticket', 10.04, '2026-12-01T10:00:00Z'::timestamptz + (g * interval '1 minute')
    FROM generate_series(1, 100) AS g;

    -- Concurrency IVA_13: 100.00 base -> 113.00 total
    INSERT INTO public.rides (company_id, driver_id, status, payment_method, total_fare, created_at) VALUES
      ('${CO_CONC}', '${DRV_ID}', 'completed', 'Ticket', 100.00, '2026-12-01T10:00:00Z');

    -- UUID tie-break with identical created_at (inserted out of UUID order)
    INSERT INTO public.rides (id, company_id, driver_id, status, payment_method, total_fare, created_at) VALUES
      ('ffffffff-0000-4000-8000-000000000004', '${CO_TIE}', '${DRV_ID}', 'completed', 'Ticket', 10.04, '2026-12-05T15:00:00Z'),
      ('0000000a-0000-4000-8000-000000000003', '${CO_TIE}', '${DRV_ID}', 'completed', 'Ticket', 10.04, '2026-12-05T15:00:00Z'),
      ('00000009-0000-4000-8000-000000000002', '${CO_TIE}', '${DRV_ID}', 'completed', 'Ticket', 10.04, '2026-12-05T15:00:00Z'),
      ('00000000-0000-4000-8000-000000000001', '${CO_TIE}', '${DRV_ID}', 'completed', 'Ticket', 10.04, '2026-12-05T15:00:00Z');
  `);

  // Security
  expectFailAs(DRV_UID, `SELECT public.register_company_payment_atomic('${CO_SIN}', 10.00, 'Transferencia', 'sec-1');`, 'Acceso denegado');
  expectFailAs(CLIENT_UID, `SELECT public.register_company_payment_atomic('${CO_SIN}', 10.00, 'Transferencia', 'sec-2');`, 'Acceso denegado');

  // SIN_FACTURA + idempotency + mismatch
  const pSin1 = psqlAs(ADMIN_UID, `SELECT public.register_company_payment_atomic('${CO_SIN}', 100.00, 'Transferencia', 'k-sin-1');`);
  assert.equal(psqlAs(ADMIN_UID, `SELECT public.register_company_payment_atomic('${CO_SIN}', 100.00, 'Transferencia', 'k-sin-1');`), pSin1);
  expectFailAs(ADMIN_UID, `SELECT public.register_company_payment_atomic('${CO_SIN}', 99.00, 'Transferencia', 'k-sin-1');`, 'idempotencia duplicada');
  assert.equal(psql(`SELECT applied_amount || ':' || overpayment_amount FROM public.company_payments WHERE id = '${pSin1}';`), '100.00:0.00');

  // 1 ride IVA_13 (33.33 -> 37.66)
  const p1 = psqlAs(ADMIN_UID, `SELECT public.register_company_payment_atomic('${CO_IVA_1}', 37.66, 'Transferencia', 'k-iva1');`);
  assert.equal(psql(`SELECT applied_amount || ':' || overpayment_amount FROM public.company_payments WHERE id = '${p1}';`), '37.66:0.00');
  assert.equal(psql(`SELECT SUM(amount_applied) FROM public.company_payment_allocations WHERE payment_id = '${p1}';`), '37.66');

  // 10 rides IVA_13 (113.45): 2 successive partials (50.00 + 74.80) + new ride added after first partial!
  const p10_1 = psqlAs(ADMIN_UID, `SELECT public.register_company_payment_atomic('${CO_IVA_10}', 50.00, 'Transferencia', 'k-iva10-1');`);
  assert.equal(psql(`SELECT SUM(amount_applied) FROM public.company_payment_allocations WHERE payment_id = '${p10_1}';`), '50.00');
  verifyPerRideFifo(CO_IVA_10, 0.13, 113.45, 50.00);
  // Add 11th ride of 10.04 AFTER partial payment -> total base = 110.44 -> ROUND(110.44 * 0.13, 2) = 14.36 -> total 124.80 -> remaining = 74.80
  psql(`INSERT INTO public.rides (company_id, driver_id, status, payment_method, total_fare, created_at) VALUES ('${CO_IVA_10}', '${DRV_ID}', 'completed', 'Ticket', 10.04, '2026-12-01T12:00:00Z');`);
  const p10_2 = psqlAs(ADMIN_UID, `SELECT public.register_company_payment_atomic('${CO_IVA_10}', 74.80, 'Transferencia', 'k-iva10-2');`);
  assert.equal(psql(`SELECT applied_amount || ':' || overpayment_amount || ':' || payment_status FROM public.company_payments WHERE id = '${p10_2}';`), '74.80:0.00:confirmed');
  assert.equal(psql(`SELECT SUM(cpa.amount_applied) FROM public.company_payment_allocations cpa JOIN public.company_payments cp ON cp.id = cpa.payment_id WHERE cp.company_id = '${CO_IVA_10}';`), '124.80');
  verifyPerRideFifo(CO_IVA_10, 0.13, 124.80, 124.80);

  // 20 rides IVA_13 (226.90) exact + overpayment credit
  psql(`INSERT INTO public.system_settings (key, value) VALUES ('COMPANY_CREDIT_ENABLED', 'true') ON CONFLICT (key) DO UPDATE SET value = 'true';`);
  const p20 = psqlAs(ADMIN_UID, `SELECT public.register_company_payment_atomic('${CO_IVA_20}', 250.00, 'Transferencia', 'k-iva20');`);
  assert.equal(psql(`SELECT applied_amount || ':' || overpayment_amount || ':' || payment_status FROM public.company_payments WHERE id = '${p20}';`), '226.90:23.10:confirmed');
  assert.equal(psql(`SELECT SUM(amount_applied) FROM public.company_payment_allocations WHERE payment_id = '${p20}';`), '226.90');
  assert.equal(psql(`SELECT balance_after FROM public.company_credit_movements WHERE payment_id = '${p20}';`), '23.10');
  verifyPerRideFifo(CO_IVA_20, 0.13, 226.90, 226.90);

  // 100 rides IVA_13 (1134.52) exact -> 0 overpayment, SUM(allocations) === 1134.52, Cash/QR untouched!
  const p100 = psqlAs(ADMIN_UID, `SELECT public.register_company_payment_atomic('${CO_IVA_100}', 1134.52, 'Transferencia', 'k-iva100');`);
  assert.equal(psql(`SELECT applied_amount || ':' || overpayment_amount || ':' || payment_status FROM public.company_payments WHERE id = '${p100}';`), '1134.52:0.00:confirmed');
  assert.equal(psql(`SELECT count(*) || ':' || SUM(amount_applied) FROM public.company_payment_allocations WHERE payment_id = '${p100}';`), '100:1134.52');
  verifyPerRideFifo(CO_IVA_100, 0.13, 1134.52, 1134.52);

  // Reversal check (void p100 without creating a new RPC, then re-pay 1134.52 cleanly!)
  psql(`UPDATE public.company_payments SET payment_status = 'voided' WHERE id = '${p100}';`);
  const p100Re = psqlAs(ADMIN_UID, `SELECT public.register_company_payment_atomic('${CO_IVA_100}', 1134.52, 'Transferencia', 'k-iva100-re');`);
  assert.equal(psql(`SELECT applied_amount || ':' || overpayment_amount || ':' || payment_status FROM public.company_payments WHERE id = '${p100Re}';`), '1134.52:0.00:confirmed');
  assert.equal(psql(`SELECT count(*) || ':' || SUM(amount_applied) FROM public.company_payment_allocations WHERE payment_id = '${p100Re}';`), '100:1134.52');
  verifyPerRideFifo(CO_IVA_100, 0.13, 1134.52, 1134.52);

  // 100 rides EFECTIVA_14_94 (1004.00 base -> 1154.00 total)
  const pEff = psqlAs(ADMIN_UID, `SELECT public.register_company_payment_atomic('${CO_EFF}', 1154.00, 'Transferencia', 'k-eff100');`);
  assert.equal(psql(`SELECT applied_amount || ':' || overpayment_amount FROM public.company_payments WHERE id = '${pEff}';`), '1154.00:0.00');
  assert.equal(psql(`SELECT count(*) || ':' || SUM(amount_applied) FROM public.company_payment_allocations WHERE payment_id = '${pEff}';`), '100:1154.00');
  verifyPerRideFifo(CO_EFF, 0.1494, 1154.00, 1154.00);

  // UUID tie-break with equal created_at (partial payment 22.69 pays first 2 UUIDs in ASC order)
  psqlAs(ADMIN_UID, `SELECT public.register_company_payment_atomic('${CO_TIE}', 22.69, 'Transferencia', 'k-tie-1');`);
  const tieRows = verifyPerRideFifo(CO_TIE, 0.13, 45.38, 22.69);
  assert.deepEqual(tieRows.map((r) => r.id), [
    '00000000-0000-4000-8000-000000000001',
    '00000009-0000-4000-8000-000000000002',
    '0000000a-0000-4000-8000-000000000003',
    'ffffffff-0000-4000-8000-000000000004',
  ]);

  // Concurrency: 2 parallel payments for CO_CONC (113.00 each) -> total applied 113.00
  const payConc1 = `BEGIN; SELECT set_config('request.jwt.claims', '{"sub":"${ADMIN_UID}","role":"authenticated"}', true); SET LOCAL ROLE authenticated; SELECT public.register_company_payment_atomic('${CO_CONC}', 113.00, 'Transferencia', 'k-conc-1'); COMMIT;`;
  const payConc2 = `BEGIN; SELECT set_config('request.jwt.claims', '{"sub":"${ADMIN_UID}","role":"authenticated"}', true); SET LOCAL ROLE authenticated; SELECT public.register_company_payment_atomic('${CO_CONC}', 113.00, 'Transferencia', 'k-conc-2'); COMMIT;`;
  const [r1, r2] = await Promise.all([psqlAsync(payConc1), psqlAsync(payConc2)]);
  assert.equal(r1.code, 0, r1.stderr);
  assert.equal(r2.code, 0, r2.stderr);
  assert.equal(psql(`SELECT SUM(applied_amount) || ':' || SUM(overpayment_amount) FROM public.company_payments WHERE company_id = '${CO_CONC}';`), '113.00:113.00');

  // driver_settlements untouched
  assert.equal(psql(`SELECT final_net_balance FROM public.driver_settlements WHERE id = '${SETT_DRV_ID}';`), '80.00');

  // Rollback & re-apply verification
  const normalizeSql = (s) => s.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim();
  psql(fs.readFileSync(RB_P0_01, 'utf8'));
  const postRollbackDef = psql(`SELECT pg_get_functiondef('public.register_company_payment_atomic(uuid,numeric,character varying,character varying,character varying,text)'::regprocedure);`);
  assert.equal(normalizeSql(postRollbackDef), normalizeSql(preMigDef));
  psql(fs.readFileSync(MIG_P0_01, 'utf8'));

  console.log('PG17 PASS [P0-01 cumulative FIFO (1,10,20,100 rides, SIN_FACTURA/IVA_13/EFECTIVA_14_94), partial+new ride, voided re-pay, concurrency & rollback verified]');
} finally {
  try { runDocker(['rm', '-f', CONTAINER]); } catch {}
}
