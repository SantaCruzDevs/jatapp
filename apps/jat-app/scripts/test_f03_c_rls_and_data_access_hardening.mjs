import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');

const MIG_20261202 = path.join(APP_DIR, 'supabase', 'migrations', '20261202000001_rbac_users_lifecycle_hardening.sql');
const MIG_20261009 = path.join(APP_DIR, 'supabase', 'migrations', '20261009120001_ride_capacity_preassignment_atomic.sql');
const MIG_20261125 = path.join(APP_DIR, 'supabase', 'migrations', '20261125000002_canonical_contracts_and_tariffs_resolution.sql');
const MIG_20261029 = path.join(APP_DIR, 'supabase', 'migrations', '20261029000001_harden_rides_rls_security.sql');
const MIG_20261027 = path.join(APP_DIR, 'supabase', 'migrations', '20261027000002_stage2_corporate_rpc_and_fare_guardrail.sql');
const MIG_20261116 = path.join(APP_DIR, 'supabase', 'migrations', '20261116120000_enforce_single_active_ontheway_ride.sql');
const MIG_20261210 = path.join(APP_DIR, 'supabase', 'migrations', '20261210000002_block1_identity_hardening.sql');

const MIG_BLOQUE_A = path.join(APP_DIR, 'supabase', 'migrations', '20261215000001_f03_a_reactivate_driver_hardening.sql');
const MIG_BLOQUE_B = path.join(APP_DIR, 'supabase', 'migrations', '20261215000002_f03_b_rpc_authorization_hardening.sql');
const MIG_BLOQUE_B2 = path.join(APP_DIR, 'supabase', 'migrations', '20261215000003_f03_b2_rpc_authorization_hardening.sql');
const MIG_BLOQUE_C = path.join(APP_DIR, 'supabase', 'migrations', '20261215000004_f03_c_rls_and_data_access_hardening.sql');
const RB_BLOQUE_C = path.join(APP_DIR, 'supabase', 'migrations', 'rollback', '20261215000004_f03_c_rls_and_data_access_hardening_rollback.sql');

const CONTAINER = 'jatapp_f03_c_pg17';
const DB = 'jatapp_f03_c_db';
const DB_RB = 'jatapp_f03_c_db_rb';
const PASS = 'pg17_f03_c_local';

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

function psqlAsRole(roleName, claims, sql, dbName = DB) {
  const claimsSql = claims ? `'${JSON.stringify(claims)}'` : `'{}'`;
  const out = psql(`
    BEGIN;
    SELECT set_config('request.jwt.claims', ${claimsSql}, true);
    SET LOCAL ROLE ${roleName};
    ${sql}
    COMMIT;
  `, dbName);
  const lines = out.split(/\r?\n/);
  return lines.slice(3, -1).join('\n').trim();
}

function expectFail(fn, expectedPattern, label) {
  let failed = false;
  try {
    fn();
  } catch (err) {
    failed = true;
    const msg = `${err.stderr || ''}\n${err.message || ''}`;
    assert.match(msg, expectedPattern, `[${label}] Unexpected error: ${msg}`);
  }
  assert.equal(failed, true, `[${label}] Expected SQL call to fail, but it succeeded`);
}

async function waitReady() {
  let okStreak = 0;
  for (let i = 0; i < 40; i++) {
    try {
      execFileSync('docker', ['exec', CONTAINER, 'psql', '-U', 'postgres', '-d', 'postgres', '-c', 'SELECT 1'], { stdio: 'ignore' });
      okStreak++;
      if (okStreak >= 2) return;
    } catch {
      okStreak = 0;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('PG17 container not ready');
}

function extractSqlRange(filePath, startMarker, endMarker = null) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const start = raw.indexOf(startMarker);
  assert.ok(start !== -1, `Start marker "${startMarker}" not found in ${filePath}`);
  const end = endMarker ? raw.indexOf(endMarker, start) : raw.length;
  assert.ok(end !== -1, `End marker "${endMarker}" not found in ${filePath}`);
  return raw.slice(start, end);
}

function initDisposableDb(dbName) {
  psql(`DROP DATABASE IF EXISTS ${dbName};`, 'postgres');
  psql(`CREATE DATABASE ${dbName};`, 'postgres');

  psql(`
    DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE service_role NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

    CREATE SCHEMA IF NOT EXISTS auth;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;

    CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT NULLIF(btrim(COALESCE(current_setting('request.jwt.claims', true)::jsonb ->> 'sub', '')), '')::uuid;
    $$;
    CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
      SELECT NULLIF(btrim(COALESCE(current_setting('request.jwt.claims', true)::jsonb ->> 'role', '')), '');
    $$;
    CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
      SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), ''), '{}')::jsonb;
    $$;

    CREATE TABLE public.profiles (
      id uuid PRIMARY KEY,
      full_name text,
      email text,
      role varchar,
      must_change_password boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE public.drivers (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      profile_id uuid REFERENCES public.profiles(id),
      movil_number int,
      status text NOT NULL DEFAULT 'available',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE public.companies (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      parent_company_id uuid REFERENCES public.companies(id),
      business_name text NOT NULL,
      favorite_drivers_enabled boolean NOT NULL DEFAULT false,
      is_active boolean NOT NULL DEFAULT true
    );

    CREATE TABLE public.customers (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      uses_ticket_contract boolean NOT NULL DEFAULT false,
      is_active boolean NOT NULL DEFAULT true
    );

    CREATE TABLE public.company_users (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      profile_id uuid NOT NULL REFERENCES public.profiles(id),
      company_id uuid NOT NULL REFERENCES public.companies(id),
      root_company_id uuid NOT NULL REFERENCES public.companies(id),
      customer_id uuid REFERENCES public.customers(id),
      corporate_role text NOT NULL,
      is_active boolean NOT NULL DEFAULT true
    );

    CREATE TABLE public.company_user_branches (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_user_id uuid NOT NULL REFERENCES public.company_users(id),
      branch_company_id uuid NOT NULL REFERENCES public.companies(id),
      status text NOT NULL DEFAULT 'ACTIVE'
    );

    CREATE TABLE public.company_favorite_drivers (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES public.companies(id),
      driver_id uuid NOT NULL REFERENCES public.drivers(id),
      is_active boolean NOT NULL DEFAULT true
    );

    CREATE TABLE public.rides (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      ride_code varchar(50) NOT NULL DEFAULT 'JAT-0001',
      company_id uuid REFERENCES public.companies(id),
      root_company_id_snapshot uuid REFERENCES public.companies(id),
      customer_id uuid REFERENCES public.customers(id),
      driver_id uuid REFERENCES public.drivers(id),
      requester_person text DEFAULT 'Solicitante',
      requester_company text DEFAULT 'Particular',
      pickup_address text DEFAULT 'Origen',
      destination_address text DEFAULT 'Destino',
      initial_fare numeric(10,2) NOT NULL DEFAULT 20.00,
      wait_time_minutes int DEFAULT 0,
      wait_time_cost numeric(10,2) DEFAULT 0.00,
      total_fare numeric(10,2) NOT NULL DEFAULT 20.00,
      status varchar(50) NOT NULL DEFAULT 'pending',
      priority varchar(20) DEFAULT 'high',
      payment_method varchar(50) NOT NULL DEFAULT 'Efectivo',
      observations text,
      cargo_description text,
      fare_status varchar(50) DEFAULT 'confirmed',
      fare_confirmed_by uuid,
      fare_confirmed_at timestamptz,
      surcharge_amount numeric(10,2) DEFAULT 0.00,
      surcharge_reason text,
      surcharge_status varchar(30),
      cancelled_at timestamptz,
      cancelled_by uuid,
      cancellation_reason text,
      is_settled boolean NOT NULL DEFAULT false,
      settlement_id uuid,
      created_by uuid REFERENCES public.profiles(id),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE public.ride_timeline (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      ride_id uuid NOT NULL REFERENCES public.rides(id),
      status_from text,
      status_to text,
      event_title text,
      event_description text,
      actor_id uuid,
      created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE public.ride_reassignments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      ride_id uuid NOT NULL REFERENCES public.rides(id),
      previous_driver_id uuid REFERENCES public.drivers(id),
      previous_movil_number int,
      new_driver_id uuid REFERENCES public.drivers(id),
      new_movil_number int,
      reason_category varchar(100),
      reason_detail text,
      reassigned_by uuid,
      created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE public.corporate_tickets (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      ride_id uuid UNIQUE NOT NULL REFERENCES public.rides(id),
      driver_id uuid NOT NULL REFERENCES public.drivers(id),
      amount numeric(10,2) NOT NULL,
      ticket_code text NOT NULL,
      status text NOT NULL DEFAULT 'pending',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE public.user_permissions (
      profile_id uuid NOT NULL REFERENCES public.profiles(id),
      permission_key varchar NOT NULL,
      PRIMARY KEY (profile_id, permission_key)
    );

    CREATE TABLE public.driver_settlements (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      driver_id uuid NOT NULL REFERENCES public.drivers(id),
      settlement_date timestamptz,
      total_rides int NOT NULL,
      total_gross numeric(10,2) NOT NULL,
      driver_share numeric(10,2) NOT NULL,
      company_share numeric(10,2) NOT NULL,
      notes text,
      payment_method varchar,
      created_by uuid REFERENCES public.profiles(id),
      settled_by uuid REFERENCES public.profiles(id),
      idempotency_key text UNIQUE,
      created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE public.driver_settlement_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      settlement_id uuid NOT NULL REFERENCES public.driver_settlements(id),
      ride_id uuid UNIQUE NOT NULL REFERENCES public.rides(id),
      ride_fare numeric(10,2) NOT NULL,
      driver_share numeric(10,2) NOT NULL,
      company_share numeric(10,2) NOT NULL
    );

    CREATE TABLE public.driver_obligation_events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      driver_id uuid NOT NULL,
      ride_id uuid,
      event_type text NOT NULL,
      amount numeric(10,2) NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE OR REPLACE FUNCTION public._resolve_effective_company_contract_internal(
      p_company_id uuid, p_date date, p_grace int DEFAULT 0
    ) RETURNS TABLE(ticket_allowed boolean, block_reason text, warning_message text)
    LANGUAGE sql STABLE AS $$
      SELECT true, null::text, null::text;
    $$;

    ALTER TABLE public.rides ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.ride_timeline ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.driver_settlement_items ENABLE ROW LEVEL SECURITY;
    GRANT SELECT, INSERT, UPDATE ON public.rides TO authenticated;
    GRANT SELECT ON public.drivers, public.companies, public.company_users, public.driver_settlements TO authenticated;
  `, dbName);

  // RBAC lifecycle helpers
  psql(extractSqlRange(MIG_20261202, '-- 1. Columnas de ciclo de vida', '-- 4. '), dbName);

  // rides_select_policy (from 20261210000002)
  psql(extractSqlRange(MIG_20261210, 'DROP POLICY IF EXISTS rides_select_policy ON public.rides;', '-- 3. A7:'), dbName);

  // RPCs from A, B, B2
  psql(extractSqlRange(MIG_20261009, 'CREATE OR REPLACE FUNCTION public.assign_ride_driver_atomic', '-- 2. ACTUALIZACIÓN'), dbName);
  psql(extractSqlRange(MIG_20261125, 'CREATE OR REPLACE FUNCTION public.update_ride_status_atomic', '-- 3.'), dbName);
  psql(extractSqlRange(MIG_20261029, 'CREATE OR REPLACE FUNCTION public.request_ride_surcharge_atomic', '-- 6. GESTIÓN'), dbName);
  psql(extractSqlRange(MIG_20261027, 'CREATE OR REPLACE FUNCTION public.confirm_ride_fare_atomic(', '-- 2. RPC public.assign_corporate_favorite_driver_atomic'), dbName);
  psql(extractSqlRange(MIG_20261027, 'CREATE OR REPLACE FUNCTION public.assign_corporate_favorite_driver_atomic(', '-- 3. ACTUALIZACIÓN CONSERVADORA'), dbName);
  psql(extractSqlRange(MIG_20261116, 'CREATE OR REPLACE FUNCTION public.reassign_ride_driver_atomic('), dbName);

  psql(fs.readFileSync(MIG_BLOQUE_A, 'utf8'), dbName);
  psql(fs.readFileSync(MIG_BLOQUE_B, 'utf8'), dbName);
  psql(fs.readFileSync(MIG_BLOQUE_B2, 'utf8'), dbName);

  // Apply exact pre-C state via rollback script (sets pre-C policies & table grants)
  psql(fs.readFileSync(RB_BLOQUE_C, 'utf8'), dbName);
}

function getMetadata(dbName) {
  return JSON.parse(psql(`
    SELECT json_build_object(
      'tables', (
        SELECT json_agg(t ORDER BY t.relname) FROM (
          SELECT
            c.relname,
            c.relrowsecurity,
            c.relforcerowsecurity,
            has_table_privilege('anon', c.oid, 'SELECT') AS anon_s,
            has_table_privilege('anon', c.oid, 'INSERT') AS anon_i,
            has_table_privilege('anon', c.oid, 'UPDATE') AS anon_u,
            has_table_privilege('anon', c.oid, 'DELETE') AS anon_d,
            has_table_privilege('authenticated', c.oid, 'SELECT') AS auth_s,
            has_table_privilege('authenticated', c.oid, 'INSERT') AS auth_i,
            has_table_privilege('authenticated', c.oid, 'UPDATE') AS auth_u,
            has_table_privilege('authenticated', c.oid, 'DELETE') AS auth_d
          FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relname IN ('ride_timeline', 'driver_settlement_items')
        ) t
      ),
      'policies', (
        SELECT json_agg(p ORDER BY p.tablename, p.policyname) FROM (
          SELECT tablename, policyname, cmd, roles, qual, with_check
          FROM pg_policies
          WHERE schemaname = 'public' AND tablename IN ('ride_timeline', 'driver_settlement_items')
        ) p
      )
    )::text;
  `, dbName));
}

async function main() {
  try { runDocker(['rm', '-f', CONTAINER]); } catch {}
  runDocker(['run', '-d', '--name', CONTAINER, '-e', `POSTGRES_PASSWORD=${PASS}`, 'postgres:17']);
  await waitReady();

  try {
    // =========================================================================
    // 1. DB: Apply Bloque C & run full RLS + RPC + regression matrix
    // =========================================================================
    initDisposableDb(DB);
    psql(fs.readFileSync(MIG_BLOQUE_C, 'utf8'), DB);

    const postCMeta = getMetadata(DB);
    const rt = postCMeta.tables.find((t) => t.relname === 'ride_timeline');
    const dsi = postCMeta.tables.find((t) => t.relname === 'driver_settlement_items');
    assert.deepEqual(
      { s: rt.auth_s, i: rt.auth_i, u: rt.auth_u, d: rt.auth_d, anon_s: rt.anon_s, rls: rt.relrowsecurity, force: rt.relforcerowsecurity },
      { s: true, i: true, u: false, d: false, anon_s: false, rls: true, force: false }
    );
    assert.deepEqual(
      { s: dsi.auth_s, i: dsi.auth_i, u: dsi.auth_u, d: dsi.auth_d, anon_s: dsi.anon_s, rls: dsi.relrowsecurity },
      { s: true, i: false, u: false, d: false, anon_s: false, rls: true }
    );
    assert.deepEqual(
      postCMeta.policies.filter((p) => p.tablename === 'ride_timeline').map((p) => p.policyname),
      ['ride_timeline_insert_policy', 'ride_timeline_select_policy']
    );
    assert.deepEqual(
      postCMeta.policies.filter((p) => p.tablename === 'driver_settlement_items').map((p) => p.policyname),
      ['driver_settlement_items_select_policy']
    );

    // Seed fixtures
    psql(`
      INSERT INTO public.profiles (id, full_name, role, is_active, token_valid_after) VALUES
        ('10000000-0000-0000-0000-000000000001', 'Super', 'SUPERADMIN', true, '2026-01-01T00:00:00Z'),
        ('10000000-0000-0000-0000-000000000002', 'Admin', 'ADMIN', true, '2026-01-01T00:00:00Z'),
        ('10000000-0000-0000-0000-000000000003', 'Supervisor', 'SUPERVISOR', true, '2026-01-01T00:00:00Z'),
        ('10000000-0000-0000-0000-000000000004', 'Operator', 'OPERATOR', true, '2026-01-01T00:00:00Z'),
        ('10000000-0000-0000-0000-000000000005', 'Driver 1', 'DRIVER', true, '2026-01-01T00:00:00Z'),
        ('10000000-0000-0000-0000-000000000006', 'Driver 2', 'DRIVER', true, '2026-01-01T00:00:00Z'),
        ('10000000-0000-0000-0000-000000000007', 'Client PA A', 'CLIENT_USER', true, '2026-01-01T00:00:00Z'),
        ('10000000-0000-0000-0000-000000000008', 'Client Req A1', 'CLIENT_USER', true, '2026-01-01T00:00:00Z'),
        ('10000000-0000-0000-0000-000000000009', 'Client Req A2', 'CLIENT_USER', true, '2026-01-01T00:00:00Z'),
        ('10000000-0000-0000-0000-000000000010', 'Inactive Op', 'OPERATOR', false, '2026-01-01T00:00:00Z'),
        ('10000000-0000-0000-0000-000000000011', 'Revoked Sup', 'SUPERVISOR', true, '2026-12-01T00:00:00Z');

      INSERT INTO public.drivers (id, profile_id, movil_number, status) VALUES
        ('20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000005', 101, 'busy'),
        ('20000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000006', 102, 'available');

      INSERT INTO public.companies (id, parent_company_id, business_name, favorite_drivers_enabled) VALUES
        ('30000000-0000-0000-0000-000000000001', NULL, 'Empresa A', true),
        ('30000000-0000-0000-0000-000000000002', NULL, 'Empresa B', true);

      INSERT INTO public.customers (id) VALUES
        ('40000000-0000-0000-0000-000000000001'),
        ('40000000-0000-0000-0000-000000000002');

      INSERT INTO public.company_users (id, profile_id, company_id, root_company_id, customer_id, corporate_role, is_active) VALUES
        ('50000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000007', '30000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001', NULL, 'PRIMARY_ADMIN', true),
        ('50000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000008', '30000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000001', 'REQUESTER', true),
        ('50000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000009', '30000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000002', 'REQUESTER', true);

      INSERT INTO public.company_favorite_drivers (company_id, driver_id, is_active) VALUES
        ('30000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000002', true);

      INSERT INTO public.rides (id, ride_code, company_id, root_company_id_snapshot, customer_id, driver_id, status, fare_status, total_fare, created_by) VALUES
        ('60000000-0000-0000-0000-000000000001', 'TK-2612-000001', '30000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', 'assigned', 'confirmed', 30.00, '10000000-0000-0000-0000-000000000008'),
        ('60000000-0000-0000-0000-000000000002', 'TK-2612-000002', '30000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000002', 'assigned', 'confirmed', 30.00, '10000000-0000-0000-0000-000000000009'),
        ('60000000-0000-0000-0000-000000000003', 'TK-2612-000003', '30000000-0000-0000-0000-000000000002', '30000000-0000-0000-0000-000000000002', NULL, NULL, 'pending', 'confirmed', 25.00, '10000000-0000-0000-0000-000000000004'),
        ('60000000-0000-0000-0000-000000000004', 'CORP-0004', '30000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000001', NULL, 'pending', 'confirmed', 20.00, '10000000-0000-0000-0000-000000000008');

      INSERT INTO public.ride_timeline (ride_id, status_from, status_to, event_title, actor_id) VALUES
        ('60000000-0000-0000-0000-000000000001', NULL, 'pending', 'Seed 1', '10000000-0000-0000-0000-000000000004'),
        ('60000000-0000-0000-0000-000000000002', NULL, 'pending', 'Seed 2', '10000000-0000-0000-0000-000000000004'),
        ('60000000-0000-0000-0000-000000000003', NULL, 'pending', 'Seed 3', '10000000-0000-0000-0000-000000000004');

      INSERT INTO public.driver_settlements (id, driver_id, total_rides, total_gross, driver_share, company_share) VALUES
        ('70000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', 1, 30.00, 24.00, 6.00),
        ('70000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000002', 1, 30.00, 24.00, 6.00);

      INSERT INTO public.driver_settlement_items (settlement_id, ride_id, ride_fare, driver_share, company_share) VALUES
        ('70000000-0000-0000-0000-000000000001', '60000000-0000-0000-0000-000000000001', 30.00, 24.00, 6.00),
        ('70000000-0000-0000-0000-000000000002', '60000000-0000-0000-0000-000000000002', 30.00, 24.00, 6.00);
    `);

    const iatValid = Math.floor(new Date('2026-12-15T12:00:00Z').getTime() / 1000);
    const iatRevoked = Math.floor(new Date('2026-06-01T00:00:00Z').getTime() / 1000);
    const claim = (sub, role = 'authenticated', iat = iatValid) => ({ sub, role, iat });

    // SELECT isolation (no recursion!)
    assert.equal(Number(psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000003'), `SELECT COUNT(*) FROM public.ride_timeline;`)), 3); // SUPERVISOR sees all
    assert.equal(Number(psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000005'), `SELECT COUNT(*) FROM public.ride_timeline;`)), 1); // DRIVER 1 sees only ride 1
    assert.equal(Number(psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000007'), `SELECT COUNT(*) FROM public.ride_timeline;`)), 2); // PA A sees Empresa A (rides 1 & 2)
    assert.equal(Number(psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000008'), `SELECT COUNT(*) FROM public.ride_timeline;`)), 1); // Req A1 sees only cust1 (ride 1)
    assert.equal(Number(psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000010'), `SELECT COUNT(*) FROM public.ride_timeline;`)), 0); // Inactive sees 0
    assert.equal(Number(psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000011', 'authenticated', iatRevoked), `SELECT COUNT(*) FROM public.ride_timeline;`)), 0); // Revoked sees 0

    // Direct INSERT allowed for Central (addTimelineEvent pattern)
    const insOp = psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000004'), `INSERT INTO public.ride_timeline (ride_id, status_from, status_to, event_title, actor_id) VALUES ('60000000-0000-0000-0000-000000000001', 'pending', 'pending', 'Op Event', '10000000-0000-0000-0000-000000000004') RETURNING event_title;`);
    assert.equal(insOp.split(/\r?\n/)[0], 'Op Event');
    const insSup = psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000003'), `INSERT INTO public.ride_timeline (ride_id, status_from, status_to, event_title, actor_id) VALUES ('60000000-0000-0000-0000-000000000001', 'pending', 'pending', 'Sup Event', '10000000-0000-0000-0000-000000000003') RETURNING event_title;`);
    assert.equal(insSup.split(/\r?\n/)[0], 'Sup Event');

    // Direct INSERT rejections
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000004'), `INSERT INTO public.ride_timeline (ride_id, event_title, actor_id) VALUES ('60000000-0000-0000-0000-000000000001', 'Null Actor', NULL);`), /42501|row-level security/i, 'central actor_id null rejected');
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000004'), `INSERT INTO public.ride_timeline (ride_id, event_title, actor_id) VALUES ('60000000-0000-0000-0000-000000000001', 'Spoof Actor', '10000000-0000-0000-0000-000000000001');`), /42501|row-level security/i, 'central spoofed actor_id rejected');
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000005'), `INSERT INTO public.ride_timeline (ride_id, event_title, actor_id) VALUES ('60000000-0000-0000-0000-000000000001', 'Driver Spoof', '10000000-0000-0000-0000-000000000005');`), /42501|row-level security/i, 'driver direct insert rejected');
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000008'), `INSERT INTO public.ride_timeline (ride_id, event_title, actor_id) VALUES ('60000000-0000-0000-0000-000000000001', 'Client Spoof', '10000000-0000-0000-0000-000000000008');`), /42501|row-level security/i, 'client_user direct insert rejected');
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000010'), `INSERT INTO public.ride_timeline (ride_id, event_title, actor_id) VALUES ('60000000-0000-0000-0000-000000000001', 'Inactive', '10000000-0000-0000-0000-000000000010');`), /42501|row-level security/i, 'inactive direct insert rejected');
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000001'), `UPDATE public.ride_timeline SET event_title = 'X';`), /permission denied/i, 'authenticated update ride_timeline denied');
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000001'), `DELETE FROM public.ride_timeline;`), /permission denied/i, 'authenticated delete ride_timeline denied');

    // SECURITY DEFINER RPC writers still work!
    const rpcSurcharge = JSON.parse(psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000005'), `SELECT public.request_ride_surcharge_atomic('60000000-0000-0000-0000-000000000001', 15.00, 'Espera')::text;`));
    assert.equal(rpcSurcharge.success, true);

    const rpcStatus = JSON.parse(psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000005'), `SELECT public.update_ride_status_atomic('60000000-0000-0000-0000-000000000001', 'ontheway', NULL, NULL)::text;`));
    assert.equal(rpcStatus.success, true);

    const rpcFav = JSON.parse(psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000008'), `SELECT public.assign_corporate_favorite_driver_atomic('60000000-0000-0000-0000-000000000004', '20000000-0000-0000-0000-000000000002')::text;`));
    assert.equal(rpcFav.success, true);

    // driver_settlement_items SELECT isolation & write rejection
    assert.equal(Number(psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000003'), `SELECT COUNT(*) FROM public.driver_settlement_items;`)), 2); // SUPERVISOR sees all
    assert.equal(Number(psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000005'), `SELECT COUNT(*) FROM public.driver_settlement_items;`)), 1); // DRIVER 1 sees own
    assert.equal(Number(psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000007'), `SELECT COUNT(*) FROM public.driver_settlement_items;`)), 0); // CLIENT_USER sees 0
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000001'), `DELETE FROM public.driver_settlement_items;`), /permission denied/i, 'delete driver_settlement_items denied');
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000001'), `INSERT INTO public.driver_settlement_items (settlement_id, ride_id, ride_fare, driver_share, company_share) VALUES ('70000000-0000-0000-0000-000000000001', '60000000-0000-0000-0000-000000000003', 10, 8, 2);`), /permission denied/i, 'insert driver_settlement_items denied');

    // Regressions A, B, B2
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000004'), `SELECT public.reactivate_driver('20000000-0000-0000-0000-000000000001');`), /Permiso denegado|42501/i, 'regression Bloque A');
    expectFail(() => psqlAsRole('service_role', { role: 'service_role' }, `SELECT public.assign_ride_driver_atomic('60000000-0000-0000-0000-000000000003', '20000000-0000-0000-0000-000000000002');`), /permission denied|42501/i, 'regression Bloque B');
    expectFail(() => psqlAsRole('service_role', { role: 'service_role' }, `SELECT public.reassign_ride_driver_atomic('60000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000002', 'OTRO', 'x');`), /permission denied|42501/i, 'regression Bloque B2');

    // =========================================================================
    // 2. DB_RB: Exact Rollback Verification (1:1 policies + table grants)
    // =========================================================================
    initDisposableDb(DB_RB);
    const preCMeta = getMetadata(DB_RB);

    psql(fs.readFileSync(MIG_BLOQUE_C, 'utf8'), DB_RB);
    const midCMeta = getMetadata(DB_RB);
    assert.equal(midCMeta.policies.length, 3);

    psql(fs.readFileSync(RB_BLOQUE_C, 'utf8'), DB_RB);
    const postRbMeta = getMetadata(DB_RB);
    assert.deepEqual(postRbMeta, preCMeta, 'DB_RB post-rollback metadata must match pre-C metadata 1:1');

    console.log('FASE03_BLOQUE_C_LOCAL_PG17_PASS');
  } finally {
    try { runDocker(['rm', '-f', CONTAINER]); } catch {}
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
