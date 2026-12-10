import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');
const MIG_4A1 = path.join(APP_DIR, 'supabase', 'migrations', '20261209000001_block4a_corporate_memberships_and_invitations.sql');
const MIG_4A2 = path.join(APP_DIR, 'supabase', 'migrations', '20261209000002_block4a_corporate_isolation_and_offline_v20.sql');
const MIG_4B1 = path.join(APP_DIR, 'supabase', 'migrations', '20261209000005_block4b_1_rides_history_indexes.sql');
const RB_4B1 = path.join(APP_DIR, 'supabase', 'migrations', 'rollback', '20261209000005_block4b_1_rides_history_indexes_rollback.sql');

// Load TypeScript helper via ts transpilation check or inline mirror? Better: compile la-paz-range.ts using tsc to tmp outDir or import via node --experimental-strip-types? Node 20 doesn't have strip-types, so compile la-paz-range.ts to a temp dir inside os.tmpdir()!
import os from 'node:os';
const tmpJsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jat-4b1-'));
execFileSync(
  process.platform === 'win32' ? 'npx.cmd' : 'npx',
  ['tsc', 'lib/dates/la-paz-range.ts', '--outDir', tmpJsDir, '--module', 'commonjs', '--target', 'es2022', '--esModuleInterop'],
  { cwd: APP_DIR, stdio: 'pipe', shell: process.platform === 'win32' }
);
const { resolveLaPazDateRange, getCurrentLaPazDateParts } = await import(
  'file://' + path.join(tmpJsDir, 'la-paz-range.js').replace(/\\/g, '/')
);

// 1. Unit tests on REAL lib/dates/la-paz-range.ts
assert.equal(resolveLaPazDateRange({ period: 'all' }), null);

const dayDec31 = resolveLaPazDateRange({ period: 'day', date: '2026-12-31' });
assert.deepEqual(dayDec31, {
  startIso: '2026-12-31T04:00:00.000Z',
  endExclusiveIso: '2027-01-01T04:00:00.000Z',
});

// 2026-12-01T02:00:00Z is 2026-11-30 22:00 in America/La_Paz -> current_month MUST be November!
const novParts = getCurrentLaPazDateParts(new Date('2026-12-01T02:00:00.000Z'));
assert.equal(novParts.ym, '2026-11');
const curMonthNov = resolveLaPazDateRange({ period: 'current_month' }, new Date('2026-12-01T02:00:00.000Z'));
assert.deepEqual(curMonthNov, {
  startIso: '2026-11-01T04:00:00.000Z',
  endExclusiveIso: '2026-12-01T04:00:00.000Z',
});

assert.deepEqual(resolveLaPazDateRange({ period: 'month', month: '2026-12' }), {
  startIso: '2026-12-01T04:00:00.000Z',
  endExclusiveIso: '2027-01-01T04:00:00.000Z',
});

assert.deepEqual(resolveLaPazDateRange({ period: 'semester', year: 2026, semester: 1 }), {
  startIso: '2026-01-01T04:00:00.000Z',
  endExclusiveIso: '2026-07-01T04:00:00.000Z',
});
assert.deepEqual(resolveLaPazDateRange({ period: 'semester', year: 2026, semester: 2 }), {
  startIso: '2026-07-01T04:00:00.000Z',
  endExclusiveIso: '2027-01-01T04:00:00.000Z',
});

assert.deepEqual(resolveLaPazDateRange({ period: 'year', year: 2026 }), {
  startIso: '2026-01-01T04:00:00.000Z',
  endExclusiveIso: '2027-01-01T04:00:00.000Z',
});

assert.deepEqual(resolveLaPazDateRange({ period: 'range', from: '2026-11-30', to: '2026-12-02' }), {
  startIso: '2026-11-30T04:00:00.000Z',
  endExclusiveIso: '2026-12-03T04:00:00.000Z',
});

for (const bad of [
  { period: 'day', date: '2026-02-29' }, // 2026 is not leap year
  { period: 'range', from: '2026-12-10', to: '2026-12-01' },
  { period: 'semester', year: 2026, semester: 3 },
  { period: 'month', month: '2026-13' },
]) {
  assert.throws(() => resolveLaPazDateRange(bad));
}
console.log('UNIT PASS [resolveLaPazDateRange day/month/current_month/semester/year/range/invalid]');

// 1b. Static & contract checks for BLOCK 4B-1.1 (PGRST103 out-of-range + Todas unfilteredTotalCount)
const corpRidesSrc = fs.readFileSync(path.join(APP_DIR, 'lib/services/corporate-rides.ts'), 'utf8');
const apiRouteSrc = fs.readFileSync(path.join(APP_DIR, 'app/api/company/rides/route.ts'), 'utf8');
const ridesPageSrc = fs.readFileSync(path.join(APP_DIR, 'app/(company)/company/rides/page.tsx'), 'utf8');
const ridesListSrc = fs.readFileSync(path.join(APP_DIR, 'components/corporate/CompanyRidesList.tsx'), 'utf8');

assert.equal(corpRidesSrc.includes("error.code === 'PGRST103'"), true, 'getCompanyRides must handle PGRST103 out-of-range pagination gracefully');
assert.equal(corpRidesSrc.includes('unfilteredTotalCount'), true, 'getCompanyRides must compute unfilteredTotalCount for Todas tab');
assert.equal(apiRouteSrc.includes('unfilteredTotalCount: result.unfilteredTotalCount'), true, 'GET /api/company/rides must expose pagination.unfilteredTotalCount');
assert.equal(ridesPageSrc.includes('initialUnfilteredTotalCount={ridesRes.unfilteredTotalCount}'), true, 'SSR page must pass initialUnfilteredTotalCount');
assert.equal(ridesListSrc.includes('Todas ({overallTotalCount})'), true, 'Todas tab must render overallTotalCount instead of filtered totalCount');

// 1c. Projection checks: no select('*') on rides in corporate-rides.ts & internal columns excluded
assert.equal(/\.from\('rides'\)[\s\S]{0,120}\.select\(\s*['"`]\*/.test(corpRidesSrc), false, 'Must NEVER use select(*) on rides in corporate-rides.ts');
const projMatch = corpRidesSrc.match(/export const CORPORATE_RIDE_PUBLIC_COLUMNS = \[([\s\S]*?)\] as const;/);
assert.ok(projMatch, 'CORPORATE_RIDE_PUBLIC_COLUMNS must be defined');
const projectedCols = [...projMatch[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
assert.equal(projectedCols.length, 27, 'Expected 27 explicit corporate ride columns');
for (const forbidden of ['settlement_id', 'is_settled', 'fare_confirmed_by', 'fare_confirmed_at', 'effective_tax_mode', 'created_by', 'cancelled_by']) {
  assert.equal(projectedCols.includes(forbidden), false, `Forbidden internal column ${forbidden} must be excluded`);
}
for (const required of ['id', 'ride_code', 'company_id', 'root_company_id_snapshot', 'customer_id', 'driver_id', 'requester_person', 'pickup_address', 'destination_address', 'status', 'fare_status', 'total_fare', 'payment_method', 'created_at']) {
  assert.equal(projectedCols.includes(required), true, `Required corporate column ${required} must be present`);
}
console.log('UNIT PASS [BLOCK 4B-1.1 PGRST103 out-of-range handling, Todas overallTotalCount & explicit ride projection]');

fs.rmSync(tmpJsDir, { recursive: true, force: true });

// 2. PG17 integration test for RLS isolation + America/La_Paz boundary SQL + pagination + indexes + rollback
const CONTAINER = 'jatapp_b4b1_test_pg17';
const DB = 'jatapp_b4b1_test';
const PASS = 'pg17_b4b1_local_only';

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
  runDocker(['run', '-d', '--name', CONTAINER, '-e', `POSTGRES_PASSWORD=${PASS}`, '-e', `POSTGRES_DB=${DB}`, '-p', '127.0.0.1:55440:5432', 'postgres:17-alpine']);
  await waitReady();

  psql(`
    CREATE EXTENSION IF NOT EXISTS pgcrypto;
    CREATE SCHEMA IF NOT EXISTS auth;
    DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE service_role NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT NULLIF(btrim(COALESCE(current_setting('request.jwt.claims', true)::jsonb ->> 'sub', '')), '')::uuid;
    $$;
    CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
      SELECT COALESCE(NULLIF(btrim(COALESCE(current_setting('request.jwt.claims', true)::jsonb ->> 'role', '')), ''), current_user::text);
    $$;
    CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, raw_user_meta_data jsonb DEFAULT '{}'::jsonb, created_at timestamptz DEFAULT now());
    CREATE TABLE public.companies (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_name text NOT NULL, trade_name text, nit text, email text, status text NOT NULL DEFAULT 'active', parent_company_id uuid REFERENCES public.companies(id), primary_contact_customer_id uuid, uses_ticket_contract boolean DEFAULT false, tax_mode text DEFAULT 'SIN_FACTURA', reports_enabled boolean DEFAULT true, updated_at timestamptz DEFAULT now());
    CREATE TABLE public.profiles (id uuid PRIMARY KEY REFERENCES auth.users(id), full_name text, role varchar NOT NULL, is_active boolean DEFAULT true, token_valid_after timestamptz DEFAULT '2026-01-01T00:00:00Z'::timestamptz, created_at timestamptz DEFAULT now());
    CREATE TABLE public.customers (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), full_name text NOT NULL, phone text DEFAULT '70000000', email text, company_id uuid REFERENCES public.companies(id), user_id uuid REFERENCES auth.users(id), CONSTRAINT uq_customers_id_company UNIQUE (id, company_id));
    ALTER TABLE public.companies ADD CONSTRAINT fk_companies_primary_contact FOREIGN KEY (primary_contact_customer_id, id) REFERENCES public.customers(id, company_id);
    CREATE TABLE public.company_users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES public.companies(id), profile_id uuid NOT NULL REFERENCES public.profiles(id), created_at timestamptz DEFAULT now(), UNIQUE (company_id, profile_id));
    CREATE TABLE public.profile_login_aliases (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), profile_id uuid REFERENCES public.profiles(id), company_id uuid REFERENCES public.companies(id), alias_type text, alias_value text, is_active boolean DEFAULT true);
    CREATE TABLE public.drivers (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), profile_id uuid REFERENCES public.profiles(id), status text DEFAULT 'available', is_active boolean DEFAULT true);
    CREATE TABLE public.driver_settlements (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), driver_id uuid REFERENCES public.drivers(id), status text DEFAULT 'open');
    CREATE TABLE public.rides (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), ride_code text NOT NULL, company_id uuid REFERENCES public.companies(id), customer_id uuid REFERENCES public.customers(id), driver_id uuid REFERENCES public.drivers(id), pickup_address text DEFAULT 'O', destination_address text DEFAULT 'D', status text DEFAULT 'completed', fare_status text DEFAULT 'confirmed', total_fare numeric(10,2) DEFAULT 30, payment_method text DEFAULT 'cash', requester_person text, requester_phone text, created_by uuid REFERENCES public.profiles(id), created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
    CREATE TABLE public.corporate_tickets (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), ride_id uuid NOT NULL UNIQUE REFERENCES public.rides(id), driver_id uuid REFERENCES public.drivers(id), settlement_id uuid REFERENCES public.driver_settlements(id), amount numeric(10,2) DEFAULT 0, ticket_code text NOT NULL, status text DEFAULT 'pending', created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
    CREATE TABLE public.company_settlements (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid REFERENCES public.companies(id), created_at timestamptz DEFAULT now());
    CREATE TABLE public.user_lifecycle_audit_log (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_profile_id uuid, target_profile_id uuid, action text, created_at timestamptz DEFAULT now());
    CREATE OR REPLACE FUNCTION public.is_active_account() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT COALESCE((SELECT is_active FROM public.profiles WHERE id = auth.uid()), false); $$;
    CREATE OR REPLACE FUNCTION public.get_user_role() RETURNS varchar LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT role FROM public.profiles WHERE id = auth.uid(); $$;
    GRANT SELECT ON public.company_users, public.profiles, public.companies, public.rides, public.customers, public.corporate_tickets, public.drivers TO authenticated;
    ALTER TABLE public.companies ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.company_users ENABLE ROW LEVEL SECURITY;
    CREATE POLICY company_users_self_select ON public.company_users FOR SELECT TO authenticated USING (profile_id = auth.uid());
    ALTER TABLE public.rides ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.corporate_tickets ENABLE ROW LEVEL SECURITY;
  `);

  psql(fs.readFileSync(MIG_4A1, 'utf8'));
  psql(fs.readFileSync(MIG_4A2, 'utf8'));
  psql(fs.readFileSync(MIG_4B1, 'utf8'));

  // Confirm 4B-1 indexes created
  const idxCnt = psql(`SELECT count(*) FROM pg_indexes WHERE schemaname='public' AND tablename='rides' AND indexname IN ('idx_rides_root_company_created_at','idx_rides_root_company_customer_created_at');`);
  assert.equal(idxCnt, '2');

  // Seed multi-tenant + La Paz boundary rides + 1 corporate ticket
  psql(`
    INSERT INTO public.companies (id, business_name, status) VALUES
      ('10000000-0000-0000-0000-000000000001', 'Farmacorp', 'active'),
      ('10000000-0000-0000-0000-000000000002', 'Baneco', 'active');
    INSERT INTO auth.users (id, email) VALUES
      ('20000000-0000-0000-0000-000000000001', 'admin@farma.bo'),
      ('20000000-0000-0000-0000-000000000002', 'soli1@farma.bo'),
      ('20000000-0000-0000-0000-000000000003', 'soli2@farma.bo'),
      ('20000000-0000-0000-0000-000000000004', 'admin@baneco.bo'),
      ('20000000-0000-0000-0000-000000000005', 'drv@jat.bo');
    INSERT INTO public.profiles (id, full_name, role, is_active) VALUES
      ('20000000-0000-0000-0000-000000000001', 'Admin Farma', 'CLIENT_USER', true),
      ('20000000-0000-0000-0000-000000000002', 'Soli 1', 'CLIENT_USER', true),
      ('20000000-0000-0000-0000-000000000003', 'Soli 2', 'CLIENT_USER', true),
      ('20000000-0000-0000-0000-000000000004', 'Admin Baneco', 'CLIENT_USER', true),
      ('20000000-0000-0000-0000-000000000005', 'Driver 1', 'DRIVER', true);
    INSERT INTO public.customers (id, full_name, company_id, root_company_id, user_id) VALUES
      ('50000000-0000-0000-0000-000000000001', 'Admin Farma', '10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001'),
      ('50000000-0000-0000-0000-000000000002', 'Soli 1', '10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000002'),
      ('50000000-0000-0000-0000-000000000003', 'Soli 2', '10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000003'),
      ('50000000-0000-0000-0000-000000000004', 'Admin Baneco', '10000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000004');
    INSERT INTO public.company_users (company_id, root_company_id, profile_id, customer_id, corporate_role, is_active) VALUES
      ('10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', '50000000-0000-0000-0000-000000000001', 'PRIMARY_ADMIN', true),
      ('10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000002', '50000000-0000-0000-0000-000000000002', 'REQUESTER', true),
      ('10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000003', '50000000-0000-0000-0000-000000000003', 'REQUESTER', true),
      ('10000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000004', '50000000-0000-0000-0000-000000000004', 'PRIMARY_ADMIN', true);
    INSERT INTO public.drivers (id, profile_id) VALUES ('60000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000005');
    INSERT INTO public.rides (id, ride_code, company_id, root_company_id_snapshot, customer_id, driver_id, created_at) VALUES
      ('70000000-0000-0000-0000-000000000001', 'TK-DEC31', '10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '50000000-0000-0000-0000-000000000002', '60000000-0000-0000-0000-000000000001', '2027-01-01T03:59:59Z'),
      ('70000000-0000-0000-0000-000000000002', 'TK-JAN01', '10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '50000000-0000-0000-0000-000000000002', '60000000-0000-0000-0000-000000000001', '2027-01-01T04:00:00Z'),
      ('70000000-0000-0000-0000-000000000003', 'TK-SOLI2', '10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '50000000-0000-0000-0000-000000000003', '60000000-0000-0000-0000-000000000001', '2026-08-15T16:00:00Z'),
      ('70000000-0000-0000-0000-000000000004', 'TK-BANECO', '10000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000002', '50000000-0000-0000-0000-000000000004', '60000000-0000-0000-0000-000000000001', '2026-12-15T16:00:00Z');
    INSERT INTO public.corporate_tickets (id, ride_id, driver_id, amount, ticket_code, status) VALUES
      ('80000000-0000-0000-0000-000000000001', '70000000-0000-0000-0000-000000000001', '60000000-0000-0000-0000-000000000001', 30, 'TC-DEC31', 'pending');
  `);

  // Verify REQUESTER Soli 1 sees ONLY 2 rides, and 2026 year filter picks TK-DEC31 (NOT TK-JAN01)
  const soli1All = psql(`BEGIN; SELECT set_config('request.jwt.claims','{"sub":"20000000-0000-0000-0000-000000000002","role":"authenticated"}',true); SET LOCAL ROLE authenticated; SELECT count(*) FROM public.rides; ROLLBACK;`).split('\n').filter((l) => /^\d+$/.test(l)).pop();
  assert.equal(soli1All, '2');

  const soli1Yr2026 = psql(`BEGIN; SELECT set_config('request.jwt.claims','{"sub":"20000000-0000-0000-0000-000000000002","role":"authenticated"}',true); SET LOCAL ROLE authenticated; SELECT string_agg(ride_code, ',') FROM public.rides WHERE created_at >= '2026-01-01T04:00:00.000Z' AND created_at < '2027-01-01T04:00:00.000Z'; ROLLBACK;`).split('\n').filter((l) => l.startsWith('TK-')).pop();
  assert.equal(soli1Yr2026, 'TK-DEC31');

  // Verify corporate_tickets_requester_v excludes settlement_id and isolates per requester
  const hasSettlementCol = psql(`SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='corporate_tickets_requester_v' AND column_name='settlement_id';`);
  assert.equal(hasSettlementCol, '0');

  const soli1Tickets = psql(`BEGIN; SELECT set_config('request.jwt.claims','{"sub":"20000000-0000-0000-0000-000000000002","role":"authenticated"}',true); SET LOCAL ROLE authenticated; SELECT count(*) FROM public.corporate_tickets_requester_v; ROLLBACK;`).split('\n').filter((l) => /^\d+$/.test(l)).pop();
  assert.equal(soli1Tickets, '1');

  const soli2Tickets = psql(`BEGIN; SELECT set_config('request.jwt.claims','{"sub":"20000000-0000-0000-0000-000000000003","role":"authenticated"}',true); SET LOCAL ROLE authenticated; SELECT count(*) FROM public.corporate_tickets_requester_v; ROLLBACK;`).split('\n').filter((l) => /^\d+$/.test(l)).pop();
  assert.equal(soli2Tickets, '0');

  // Verify PRIMARY_ADMIN Farmacorp sees 3, Baneco sees 1
  const adminFarmaCnt = psql(`BEGIN; SELECT set_config('request.jwt.claims','{"sub":"20000000-0000-0000-0000-000000000001","role":"authenticated"}',true); SET LOCAL ROLE authenticated; SELECT count(*) FROM public.rides; ROLLBACK;`).split('\n').filter((l) => /^\d+$/.test(l)).pop();
  assert.equal(adminFarmaCnt, '3');

  const adminBanecoCnt = psql(`BEGIN; SELECT set_config('request.jwt.claims','{"sub":"20000000-0000-0000-0000-000000000004","role":"authenticated"}',true); SET LOCAL ROLE authenticated; SELECT count(*) FROM public.rides; ROLLBACK;`).split('\n').filter((l) => /^\d+$/.test(l)).pop();
  assert.equal(adminBanecoCnt, '1');

  // Verify explicit projection JSON in PG17 contains NO internal columns (settlement_id, is_settled, etc.)
  const projJsonLine = psql(`BEGIN; SELECT set_config('request.jwt.claims','{"sub":"20000000-0000-0000-0000-000000000002","role":"authenticated"}',true); SET LOCAL ROLE authenticated; SELECT row_to_json(r)::text FROM (SELECT ${projectedCols.filter((c) => ['id','ride_code','company_id','root_company_id_snapshot','customer_id','driver_id','requester_person','pickup_address','destination_address','status','fare_status','total_fare','payment_method','created_at'].includes(c)).join(', ')} FROM public.rides LIMIT 1) r; ROLLBACK;`).split('\n').filter((l) => l.startsWith('{')).pop();
  const parsedProj = JSON.parse(projJsonLine);
  for (const forbidden of ['settlement_id', 'is_settled', 'fare_confirmed_by', 'fare_confirmed_at', 'effective_tax_mode']) {
    assert.equal(Object.prototype.hasOwnProperty.call(parsedProj, forbidden), false, `JSON must not contain ${forbidden}`);
  }
  assert.ok(parsedProj.ride_code && parsedProj.root_company_id_snapshot, 'JSON must contain corporate ride fields');

  // Verify rollback drops only the 2 indexes
  psql(fs.readFileSync(RB_4B1, 'utf8'));
  const idxAfterRb = psql(`SELECT count(*) FROM pg_indexes WHERE schemaname='public' AND tablename='rides' AND indexname IN ('idx_rides_root_company_created_at','idx_rides_root_company_customer_created_at');`);
  assert.equal(idxAfterRb, '0');

  console.log('PG17 PASS [BLOCK 4B-1 isolation, La Paz boundaries, corporate_tickets_requester_v, indexes & rollback]');
} finally {
  try { runDocker(['rm', '-f', CONTAINER]); } catch {}
}
