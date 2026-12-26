import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');

const MIG_20261202 = path.join(APP_DIR, 'supabase', 'migrations', '20261202000001_rbac_users_lifecycle_hardening.sql');
const MIG_20261006 = path.join(APP_DIR, 'supabase', 'migrations', '20261006000000_driver_lifecycle_reincorporation.sql');
const MIG_20261027 = path.join(APP_DIR, 'supabase', 'migrations', '20261027000002_stage2_corporate_rpc_and_fare_guardrail.sql');
const MIG_20261116 = path.join(APP_DIR, 'supabase', 'migrations', '20261116120000_enforce_single_active_ontheway_ride.sql');
const MIG_20261123 = path.join(APP_DIR, 'supabase', 'migrations', '20261123000002_driver_settlements_fase_b.sql');
const MIG_20261210 = path.join(APP_DIR, 'supabase', 'migrations', '20261210000002_block1_identity_hardening.sql');
const MIG_20261209 = path.join(APP_DIR, 'supabase', 'migrations', '20261209000002_block4a_corporate_isolation_and_offline_v20.sql');

const MIG_BLOQUE_A = path.join(APP_DIR, 'supabase', 'migrations', '20261215000001_f03_a_reactivate_driver_hardening.sql');
const MIG_BLOQUE_B = path.join(APP_DIR, 'supabase', 'migrations', '20261215000002_f03_b_rpc_authorization_hardening.sql');
const MIG_BLOQUE_B2 = path.join(APP_DIR, 'supabase', 'migrations', '20261215000003_f03_b2_rpc_authorization_hardening.sql');
const RB_BLOQUE_B2 = path.join(APP_DIR, 'supabase', 'migrations', 'rollback', '20261215000003_f03_b2_rpc_authorization_hardening_rollback.sql');

const CONTAINER = 'jatapp_f03_b2_pg17';
const DB = 'jatapp_f03_b2_db';
const DB_RB = 'jatapp_f03_b2_db_rb';
const PASS = 'pg17_f03_b2_local';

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

    CREATE SCHEMA IF NOT EXISTS extensions;
    GRANT USAGE ON SCHEMA extensions TO anon, authenticated, service_role;
    CREATE EXTENSION IF NOT EXISTS pgcrypto SCHEMA extensions;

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
      offline_id uuid UNIQUE,
      sync_idempotency_key varchar(100) UNIQUE,
      offline_revision bigint NOT NULL DEFAULT 0,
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

    CREATE OR REPLACE FUNCTION public.is_ride_ticket_eligible(p_company_id uuid)
    RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true; $$;
  `, dbName);

  // Lifecycle, is_active_account, get_user_role, has_permission
  psql(extractSqlRange(MIG_20261202, '-- 1. Columnas de ciclo de vida', '-- 4. '), dbName);

  // Historical confirm_ride_fare_atomic & assign_corporate_favorite_driver_atomic + grants (20261027000002)
  const sqlConfirmFare = extractSqlRange(MIG_20261027, 'CREATE OR REPLACE FUNCTION public.confirm_ride_fare_atomic(', '-- 2. RPC public.assign_corporate_favorite_driver_atomic');
  psql(sqlConfirmFare, dbName);

  const sqlAssignFav = extractSqlRange(MIG_20261027, 'CREATE OR REPLACE FUNCTION public.assign_corporate_favorite_driver_atomic(', '-- 3. ACTUALIZACIÓN CONSERVADORA');
  psql(sqlAssignFav, dbName);

  const sql20261027Grants = extractSqlRange(MIG_20261027, 'REVOKE ALL ON FUNCTION public.confirm_ride_fare_atomic(', 'REVOKE ALL ON FUNCTION public.update_ride_status_atomic(');
  psql(sql20261027Grants, dbName);

  // Historical reassign_ride_driver_atomic + grants (20261116120000)
  const sqlReassign = extractSqlRange(MIG_20261116, 'CREATE OR REPLACE FUNCTION public.reassign_ride_driver_atomic(');
  psql(sqlReassign, dbName);

  // Bloque A & Bloque B migrations (already deployed in Staging)
  psql(fs.readFileSync(MIG_BLOQUE_A, 'utf8'), dbName);
  psql(fs.readFileSync(MIG_BLOQUE_B, 'utf8'), dbName);
}

function getMetadata(dbName) {
  return JSON.parse(psql(`
    SELECT json_agg(t ORDER BY t.proname)::text FROM (
      SELECT
        p.proname,
        p.prosecdef,
        p.proowner::regrole::text AS owner,
        p.proconfig,
        COALESCE(p.proacl, acldefault('f', p.proowner))::text AS effective_acl,
        has_function_privilege('anon', p.oid, 'EXECUTE') AS exec_anon,
        has_function_privilege('authenticated', p.oid, 'EXECUTE') AS exec_authenticated,
        has_function_privilege('service_role', p.oid, 'EXECUTE') AS exec_service_role,
        EXISTS (
          SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
          WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'
        ) AS pub_exec,
        md5(regexp_replace(pg_get_functiondef(p.oid), '[[:space:]]+', ' ', 'g')) AS def_norm_md5
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND p.proname IN (
          'reassign_ride_driver_atomic',
          'confirm_ride_fare_atomic',
          'assign_corporate_favorite_driver_atomic'
        )
    ) t;
  `, dbName));
}

async function main() {
  try { runDocker(['rm', '-f', CONTAINER]); } catch {}
  runDocker(['run', '-d', '--name', CONTAINER, '-e', `POSTGRES_PASSWORD=${PASS}`, 'postgres:17']);
  await waitReady();

  try {
    // =========================================================================
    // 1. DB: Apply Bloque B2 & run full test matrix
    // =========================================================================
    initDisposableDb(DB);
    psql(fs.readFileSync(MIG_BLOQUE_B2, 'utf8'), DB);

    // Verify ACLs after B2
    const postB2Meta = getMetadata(DB);
    assert.equal(postB2Meta.length, 3);
    for (const m of postB2Meta) {
      assert.equal(m.prosecdef, true, `${m.proname} prosecdef`);
      assert.equal(m.owner, 'postgres', `${m.proname} owner`);
      assert.deepEqual(m.proconfig, ['search_path=public, pg_temp'], `${m.proname} search_path`);
      assert.equal(m.exec_anon, false, `${m.proname} exec_anon`);
      assert.equal(m.exec_service_role, false, `${m.proname} exec_service_role`);
      assert.equal(m.pub_exec, false, `${m.proname} pub_exec`);
      assert.equal(m.exec_authenticated, true, `${m.proname} exec_authenticated`);
    }

    // Seed fixtures
    const ids = JSON.parse(psql(`
      WITH ins_p AS (
        INSERT INTO public.profiles (id, full_name, role, is_active, token_valid_after) VALUES
          ('10000000-0000-0000-0000-000000000001', 'Super', 'SUPERADMIN', true, '2026-01-01T00:00:00Z'),
          ('10000000-0000-0000-0000-000000000002', 'Admin', 'ADMIN', true, '2026-01-01T00:00:00Z'),
          ('10000000-0000-0000-0000-000000000003', 'Sup NoPerm', 'SUPERVISOR', true, '2026-01-01T00:00:00Z'),
          ('10000000-0000-0000-0000-000000000004', 'Sup WithPerm', 'SUPERVISOR', true, '2026-01-01T00:00:00Z'),
          ('10000000-0000-0000-0000-000000000005', 'Op NoPerm', 'OPERATOR', true, '2026-01-01T00:00:00Z'),
          ('10000000-0000-0000-0000-000000000006', 'Op WithPerm', 'OPERATOR', true, '2026-01-01T00:00:00Z'),
          ('10000000-0000-0000-0000-000000000007', 'Driver 1', 'DRIVER', true, '2026-01-01T00:00:00Z'),
          ('10000000-0000-0000-0000-000000000008', 'Driver 2', 'DRIVER', true, '2026-01-01T00:00:00Z'),
          ('10000000-0000-0000-0000-000000000009', 'Driver 3', 'DRIVER', true, '2026-01-01T00:00:00Z'),
          ('10000000-0000-0000-0000-000000000010', 'Client PA A', 'CLIENT_USER', true, '2026-01-01T00:00:00Z'),
          ('10000000-0000-0000-0000-000000000011', 'Client Req A1', 'CLIENT_USER', true, '2026-01-01T00:00:00Z'),
          ('10000000-0000-0000-0000-000000000012', 'Client Req A2', 'CLIENT_USER', true, '2026-01-01T00:00:00Z'),
          ('10000000-0000-0000-0000-000000000013', 'Client Legacy A', 'CLIENT_USER', true, '2026-01-01T00:00:00Z'),
          ('10000000-0000-0000-0000-000000000014', 'Client InactiveMem A', 'CLIENT_USER', true, '2026-01-01T00:00:00Z'),
          ('10000000-0000-0000-0000-000000000015', 'Client PA B', 'CLIENT_USER', true, '2026-01-01T00:00:00Z'),
          ('10000000-0000-0000-0000-000000000016', 'Inactive Super', 'SUPERADMIN', false, '2026-01-01T00:00:00Z'),
          ('10000000-0000-0000-0000-000000000017', 'Revoked Admin', 'ADMIN', true, '2026-12-01T00:00:00Z'),
          ('10000000-0000-0000-0000-000000000018', 'Null Role', NULL, true, '2026-01-01T00:00:00Z')
      ),
      ins_perm AS (
        INSERT INTO public.user_permissions (profile_id, permission_key) VALUES
          ('10000000-0000-0000-0000-000000000004', 'rides.reassign'),
          ('10000000-0000-0000-0000-000000000006', 'rides.reassign')
      ),
      ins_drv AS (
        INSERT INTO public.drivers (id, profile_id, movil_number, status) VALUES
          ('20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000007', 101, 'busy'),
          ('20000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000008', 102, 'available'),
          ('20000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000009', 103, 'available')
      ),
      ins_comp AS (
        INSERT INTO public.companies (id, parent_company_id, business_name, favorite_drivers_enabled) VALUES
          ('30000000-0000-0000-0000-000000000001', NULL, 'Empresa A Matriz', true),
          ('30000000-0000-0000-0000-000000000002', '30000000-0000-0000-0000-000000000001', 'Empresa A Sucursal 1', true),
          ('30000000-0000-0000-0000-000000000003', '30000000-0000-0000-0000-000000000001', 'Empresa A Sucursal 2', true),
          ('30000000-0000-0000-0000-000000000004', NULL, 'Empresa B', true)
      ),
      ins_cust AS (
        INSERT INTO public.customers (id) VALUES
          ('40000000-0000-0000-0000-000000000001'),
          ('40000000-0000-0000-0000-000000000002')
      ),
      ins_cu AS (
        INSERT INTO public.company_users (id, profile_id, company_id, root_company_id, customer_id, corporate_role, is_active) VALUES
          ('50000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000010', '30000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001', NULL, 'PRIMARY_ADMIN', true),
          ('50000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000011', '30000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000001', 'REQUESTER', true),
          ('50000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000012', '30000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000002', 'REQUESTER', true),
          ('50000000-0000-0000-0000-000000000004', '10000000-0000-0000-0000-000000000013', '30000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001', NULL, 'LEGACY_SHARED', true),
          ('50000000-0000-0000-0000-000000000005', '10000000-0000-0000-0000-000000000014', '30000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001', NULL, 'PRIMARY_ADMIN', false),
          ('50000000-0000-0000-0000-000000000006', '10000000-0000-0000-0000-000000000015', '30000000-0000-0000-0000-000000000004', '30000000-0000-0000-0000-000000000004', NULL, 'PRIMARY_ADMIN', true)
      ),
      ins_cub AS (
        INSERT INTO public.company_user_branches (company_user_id, branch_company_id, status) VALUES
          ('50000000-0000-0000-0000-000000000002', '30000000-0000-0000-0000-000000000002', 'ACTIVE')
      ),
      ins_fav AS (
        INSERT INTO public.company_favorite_drivers (company_id, driver_id, is_active) VALUES
          ('30000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000002', true),
          ('30000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000003', true),
          ('30000000-0000-0000-0000-000000000003', '20000000-0000-0000-0000-000000000003', true)
      ),
      ins_rides AS (
        INSERT INTO public.rides (id, ride_code, company_id, customer_id, driver_id, status, fare_status, initial_fare, wait_time_cost, surcharge_status, surcharge_amount, total_fare) VALUES
          ('60000000-0000-0000-0000-000000000001', 'SJ-2612-000001', NULL, NULL, '20000000-0000-0000-0000-000000000001', 'assigned', 'confirmed', 25.00, 0.00, NULL, 0.00, 25.00),
          ('60000000-0000-0000-0000-000000000002', 'SJ-2612-000002', NULL, NULL, NULL, 'pending', 'pending_confirmation', 0.00, 5.00, 'approved', 10.00, 15.00),
          ('60000000-0000-0000-0000-000000000003', 'SJ-2612-000003', NULL, NULL, NULL, 'pending', 'pending_confirmation', 0.00, 0.00, NULL, 0.00, 0.00),
          ('60000000-0000-0000-0000-000000000004', 'CORP-0001', '30000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000001', NULL, 'pending', 'confirmed', 20.00, 0.00, NULL, 0.00, 20.00),
          ('60000000-0000-0000-0000-000000000005', 'CORP-0002', '30000000-0000-0000-0000-000000000002', '40000000-0000-0000-0000-000000000001', NULL, 'pending', 'confirmed', 20.00, 0.00, NULL, 0.00, 20.00),
          ('60000000-0000-0000-0000-000000000006', 'CORP-0003', '30000000-0000-0000-0000-000000000003', '40000000-0000-0000-0000-000000000001', NULL, 'pending', 'confirmed', 20.00, 0.00, NULL, 0.00, 20.00)
      )
      SELECT json_build_object('ok', true)::text;
    `));
    assert.equal(ids.ok, true);

    const iatValid = Math.floor(new Date('2026-12-15T12:00:00Z').getTime() / 1000);
    const iatRevoked = Math.floor(new Date('2026-06-01T00:00:00Z').getTime() / 1000);
    const claim = (sub, role = 'authenticated', iat = iatValid) => ({ sub, role, iat });

    // =========================================================================
    // 2. Test reassign_ride_driver_atomic
    // =========================================================================
    const r1 = '60000000-0000-0000-0000-000000000001';
    const d1 = '20000000-0000-0000-0000-000000000001';
    const d2 = '20000000-0000-0000-0000-000000000002';

    // Rejections (42501 / permission denied)
    expectFail(() => psqlAsRole('anon', { role: 'anon' }, `SELECT public.reassign_ride_driver_atomic('${r1}', '${d2}', 'OTRO', 'x');`), /permission denied|42501/i, 'reassign anon');
    expectFail(() => psqlAsRole('service_role', { role: 'service_role' }, `SELECT public.reassign_ride_driver_atomic('${r1}', '${d2}', 'OTRO', 'x');`), /permission denied|42501/i, 'reassign service_role');
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000001', 'service_role'), `SELECT public.reassign_ride_driver_atomic('${r1}', '${d2}', 'OTRO', 'x');`), /42501|autenticación humana/i, 'reassign spoofed service_role');
    expectFail(() => psqlAsRole('authenticated', { role: 'authenticated', iat: iatValid }, `SELECT public.reassign_ride_driver_atomic('${r1}', '${d2}', 'OTRO', 'x');`), /42501|autenticación humana/i, 'reassign missing sub');
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000016'), `SELECT public.reassign_ride_driver_atomic('${r1}', '${d2}', 'OTRO', 'x');`), /42501|inactiva/i, 'reassign inactive');
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000017', 'authenticated', iatRevoked), `SELECT public.reassign_ride_driver_atomic('${r1}', '${d2}', 'OTRO', 'x');`), /42501|revocada|inactiva/i, 'reassign revoked jwt');
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000018'), `SELECT public.reassign_ride_driver_atomic('${r1}', '${d2}', 'OTRO', 'x');`), /42501|rol no autorizado/i, 'reassign null role');
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000099'), `SELECT public.reassign_ride_driver_atomic('${r1}', '${d2}', 'OTRO', 'x');`), /42501|inactiva/i, 'reassign nonexistent user');
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000007'), `SELECT public.reassign_ride_driver_atomic('${r1}', '${d2}', 'OTRO', 'x');`), /42501|rol no autorizado/i, 'reassign driver');
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000010'), `SELECT public.reassign_ride_driver_atomic('${r1}', '${d2}', 'OTRO', 'x');`), /42501|rol no autorizado/i, 'reassign client_user');
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000003'), `SELECT public.reassign_ride_driver_atomic('${r1}', '${d2}', 'OTRO', 'x');`), /42501|rides\.reassign/i, 'reassign supervisor without perm');
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000005'), `SELECT public.reassign_ride_driver_atomic('${r1}', '${d2}', 'OTRO', 'x');`), /42501|rides\.reassign/i, 'reassign operator without perm');

    // Allowed: OPERATOR with rides.reassign -> d2, then ADMIN -> d1
    const resReassignOp = JSON.parse(psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000006'), `SELECT public.reassign_ride_driver_atomic('${r1}', '${d2}', 'OTRO', 'Cambio operativo')::text;`));
    assert.equal(resReassignOp.success, true);
    assert.equal(resReassignOp.new_driver_id, d2);

    const resReassignAdmin = JSON.parse(psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000002'), `SELECT public.reassign_ride_driver_atomic('${r1}', '${d1}', 'OTRO', 'Retorno')::text;`));
    assert.equal(resReassignAdmin.success, true);

    // =========================================================================
    // 3. Test confirm_ride_fare_atomic
    // =========================================================================
    const r2 = '60000000-0000-0000-0000-000000000002';
    const r3 = '60000000-0000-0000-0000-000000000003';

    expectFail(() => psqlAsRole('anon', { role: 'anon' }, `SELECT public.confirm_ride_fare_atomic('${r2}', 30);`), /permission denied|42501/i, 'confirm anon');
    expectFail(() => psqlAsRole('service_role', { role: 'service_role' }, `SELECT public.confirm_ride_fare_atomic('${r2}', 30);`), /permission denied|42501/i, 'confirm service_role');
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000016'), `SELECT public.confirm_ride_fare_atomic('${r2}', 30);`), /42501|inactiva/i, 'confirm inactive');
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000017', 'authenticated', iatRevoked), `SELECT public.confirm_ride_fare_atomic('${r2}', 30);`), /42501|revocada|inactiva/i, 'confirm revoked jwt');
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000007'), `SELECT public.confirm_ride_fare_atomic('${r2}', 30);`), /42501|rol no autorizado/i, 'confirm driver');
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000010'), `SELECT public.confirm_ride_fare_atomic('${r2}', 30);`), /42501|rol no autorizado/i, 'confirm client_user');
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000018'), `SELECT public.confirm_ride_fare_atomic('${r2}', 30);`), /42501|rol no autorizado/i, 'confirm null role');

    const resConfirmOp = JSON.parse(psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000005'), `SELECT public.confirm_ride_fare_atomic('${r2}', 30.00)::text;`));
    assert.equal(resConfirmOp.success, true);
    assert.equal(Number(resConfirmOp.total_fare), 45); // 30 + 5 wait + 10 approved surcharge

    const resConfirmSup = JSON.parse(psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000003'), `SELECT public.confirm_ride_fare_atomic('${r3}', 22.00)::text;`));
    assert.equal(resConfirmSup.success, true);

    // =========================================================================
    // 4. Test assign_corporate_favorite_driver_atomic
    // =========================================================================
    const r4 = '60000000-0000-0000-0000-000000000004'; // Empresa A Matriz, cust1
    const r5 = '60000000-0000-0000-0000-000000000005'; // Empresa A Suc 1 (assigned to Req A1), cust1
    const r6 = '60000000-0000-0000-0000-000000000006'; // Empresa A Suc 2 (NOT assigned to Req A1), cust1
    const d3 = '20000000-0000-0000-0000-000000000003';

    expectFail(() => psqlAsRole('anon', { role: 'anon' }, `SELECT public.assign_corporate_favorite_driver_atomic('${r4}', '${d2}');`), /permission denied|42501/i, 'fav anon');
    expectFail(() => psqlAsRole('service_role', { role: 'service_role' }, `SELECT public.assign_corporate_favorite_driver_atomic('${r4}', '${d2}');`), /permission denied|42501/i, 'fav service_role');
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000016'), `SELECT public.assign_corporate_favorite_driver_atomic('${r4}', '${d2}');`), /42501|inactiva/i, 'fav inactive');
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000017', 'authenticated', iatRevoked), `SELECT public.assign_corporate_favorite_driver_atomic('${r4}', '${d2}');`), /42501|revocada|inactiva/i, 'fav revoked');
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000007'), `SELECT public.assign_corporate_favorite_driver_atomic('${r4}', '${d2}');`), /42501|rol no autorizado/i, 'fav driver');
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000018'), `SELECT public.assign_corporate_favorite_driver_atomic('${r4}', '${d2}');`), /42501|rol no autorizado/i, 'fav null role');
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000015'), `SELECT public.assign_corporate_favorite_driver_atomic('${r4}', '${d2}');`), /42501|esta empresa/i, 'fav cross company PA B');
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000014'), `SELECT public.assign_corporate_favorite_driver_atomic('${r4}', '${d2}');`), /42501|esta empresa/i, 'fav inactive membership');
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000013'), `SELECT public.assign_corporate_favorite_driver_atomic('${r4}', '${d2}');`), /42501|rol corporativo/i, 'fav legacy_shared');
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000012'), `SELECT public.assign_corporate_favorite_driver_atomic('${r4}', '${d2}');`), /42501|solicitante autorizado/i, 'fav requester wrong customer');
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000011'), `SELECT public.assign_corporate_favorite_driver_atomic('${r6}', '${d3}');`), /42501|sucursal no asignada/i, 'fav requester unassigned branch');

    // Allowed: REQUESTER A1 on assigned branch (r5, d3) & PRIMARY_ADMIN A on matrix (r4, d2)
    const resFavReq = JSON.parse(psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000011'), `SELECT public.assign_corporate_favorite_driver_atomic('${r5}', '${d3}')::text;`));
    assert.equal(resFavReq.success, true);
    assert.equal(resFavReq.assigned, true);

    const resFavPa = JSON.parse(psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000010'), `SELECT public.assign_corporate_favorite_driver_atomic('${r4}', '${d2}')::text;`));
    assert.equal(resFavPa.success, true);
    assert.equal(resFavPa.assigned, true);

    // Allowed: Central OPERATOR on unassigned branch r6 (not blocked by corporate_users)
    // First confirm r6 is pending and d3 now has 1 assigned ride (capacity_full returns success=true, assigned=false)
    const resFavOp = JSON.parse(psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000005'), `SELECT public.assign_corporate_favorite_driver_atomic('${r6}', '${d3}')::text;`));
    assert.equal(resFavOp.success, true);
    assert.equal(resFavOp.assigned, false);
    assert.equal(resFavOp.reason, 'capacity_full');

    // =========================================================================
    // 5. Regressions: Bloque A & Bloque B
    // =========================================================================
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000005'), `SELECT public.reactivate_driver('20000000-0000-0000-0000-000000000001');`), /Permiso denegado|42501/i, 'regression Bloque A operator rejected');
    expectFail(() => psqlAsRole('service_role', { role: 'service_role' }, `SELECT public.assign_ride_driver_atomic('${r6}', '${d2}');`), /permission denied|42501/i, 'regression Bloque B service_role rejected');

    // =========================================================================
    // 5B. FASE 08 Bloque 4B Hardening: confirm_ride_fare_atomic disabled,
    //     quote_ride_fare_atomic RBAC, and existing RPCs preserved
    // =========================================================================
    const MIG_F08_B4B = path.join(APP_DIR, 'supabase', 'migrations', '20261226000001_f08_b4b_quotation_acceptance_and_reservations.sql');
    psql(`ALTER TABLE public.rides ADD COLUMN IF NOT EXISTS root_company_id_snapshot UUID;`, DB);
    psql(fs.readFileSync(MIG_F08_B4B, 'utf8'), DB);

    // confirm_ride_fare_atomic must now fail even for OPERATOR and SUPERVISOR
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000005'), `SELECT public.confirm_ride_fare_atomic('${r6}', 30);`), /permission denied|42501/i, 'B4B confirm_ride_fare_atomic disabled for operator');
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000003'), `SELECT public.confirm_ride_fare_atomic('${r6}', 30);`), /permission denied|42501/i, 'B4B confirm_ride_fare_atomic disabled for supervisor');

    // quote_ride_fare_atomic enforces Central roles
    expectFail(() => psqlAsRole('anon', { role: 'anon' }, `SELECT public.quote_ride_fare_atomic('${r6}', 30);`), /permission denied|42501/i, 'B4B quote anon');
    expectFail(() => psqlAsRole('service_role', { role: 'service_role' }, `SELECT public.quote_ride_fare_atomic('${r6}', 30);`), /permission denied|42501/i, 'B4B quote service_role');
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000007'), `SELECT public.quote_ride_fare_atomic('${r6}', 30);`), /42501|rol no autorizado/i, 'B4B quote driver');
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000010'), `SELECT public.quote_ride_fare_atomic('${r6}', 30);`), /42501|rol no autorizado/i, 'B4B quote client_user');

    // Existing D-039 & RBAC on assign_corporate_favorite_driver_atomic / reassign_ride_driver_atomic preserved
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000011'), `SELECT public.assign_corporate_favorite_driver_atomic('${r6}', '${d3}');`), /42501|sucursal no asignada/i, 'B4B fav requester unassigned branch');
    expectFail(() => psqlAsRole('authenticated', claim('10000000-0000-0000-0000-000000000007'), `SELECT public.reassign_ride_driver_atomic('${r1}', '${d2}', 'OTRO', 'Test');`), /42501|rol no autorizado/i, 'B4B reassign driver rejected');

    // =========================================================================
    // 6. DB_RB: Exact Rollback Verification (1:1 definition, owner, search_path, ACL)
    // =========================================================================
    initDisposableDb(DB_RB);
    const preB2Meta = getMetadata(DB_RB);

    psql(fs.readFileSync(MIG_BLOQUE_B2, 'utf8'), DB_RB);
    const midB2Meta = getMetadata(DB_RB);
    for (const m of midB2Meta) {
      assert.equal(m.exec_service_role, false, `DB_RB mid ${m.proname} exec_service_role`);
      assert.equal(m.exec_authenticated, true, `DB_RB mid ${m.proname} exec_authenticated`);
    }

    psql(fs.readFileSync(RB_BLOQUE_B2, 'utf8'), DB_RB);
    const postRbMeta = getMetadata(DB_RB);
    assert.deepEqual(postRbMeta, preB2Meta, 'DB_RB post-rollback metadata must match pre-B2 metadata 1:1');

    console.log('FASE03_BLOQUE_B2_LOCAL_PG17_PASS');
  } finally {
    try { runDocker(['rm', '-f', CONTAINER]); } catch {}
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
