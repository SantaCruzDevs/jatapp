import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');

const MIG_20261202 = path.join(APP_DIR, 'supabase', 'migrations', '20261202000001_rbac_users_lifecycle_hardening.sql');
const MIG_20261009 = path.join(APP_DIR, 'supabase', 'migrations', '20261009120001_ride_capacity_preassignment_atomic.sql');
const MIG_20261125 = path.join(APP_DIR, 'supabase', 'migrations', '20261125000002_canonical_contracts_and_tariffs_resolution.sql');
const MIG_20261029 = path.join(APP_DIR, 'supabase', 'migrations', '20261029000001_harden_rides_rls_security.sql');
const MIG_20261123 = path.join(APP_DIR, 'supabase', 'migrations', '20261123000002_driver_settlements_fase_b.sql');
const MIG_20261210 = path.join(APP_DIR, 'supabase', 'migrations', '20261210000002_block1_identity_hardening.sql');
const MIG_20261209 = path.join(APP_DIR, 'supabase', 'migrations', '20261209000002_block4a_corporate_isolation_and_offline_v20.sql');

const MIG_BLOQUE_B = path.join(APP_DIR, 'supabase', 'migrations', '20261215000002_f03_b_rpc_authorization_hardening.sql');
const RB_BLOQUE_B = path.join(APP_DIR, 'supabase', 'migrations', 'rollback', '20261215000002_f03_b_rpc_authorization_hardening_rollback.sql');

const CONTAINER = 'jatapp_f03_b_pg17';
const DB = 'jatapp_f03_b_db';
const DB_RB = 'jatapp_f03_b_db_rb';
const PASS = 'pg17_f03_b_local';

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

async function psqlAsRoleAsync(roleName, claims, sql, dbName = DB) {
  const claimsSql = claims ? `'${JSON.stringify(claims)}'` : `'{}'`;
  const fullSql = `
    BEGIN;
    SELECT set_config('request.jwt.claims', ${claimsSql}, true);
    SET LOCAL ROLE ${roleName};
    ${sql}
    COMMIT;
  `;
  const { stdout } = await execFileAsync(
    'docker',
    ['exec', CONTAINER, 'psql', '-U', 'postgres', '-d', dbName, '-X', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-c', fullSql],
    { encoding: 'utf8' }
  );
  const lines = stdout.trim().split(/\r?\n/);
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
      business_name text NOT NULL,
      is_active boolean NOT NULL DEFAULT true
    );

    CREATE TABLE public.customers (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      uses_ticket_contract boolean NOT NULL DEFAULT false,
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

    CREATE TABLE public.corporate_tickets (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      ride_id uuid UNIQUE NOT NULL REFERENCES public.rides(id),
      driver_id uuid NOT NULL REFERENCES public.drivers(id),
      amount numeric(10,2) NOT NULL,
      ticket_code varchar(100) NOT NULL,
      status varchar(50) NOT NULL DEFAULT 'pending',
      settlement_id uuid,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE public.driver_settlements (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      driver_id uuid NOT NULL REFERENCES public.drivers(id),
      cutoff_at timestamptz NOT NULL DEFAULT now(),
      period_start timestamptz NOT NULL,
      period_end timestamptz NOT NULL,
      total_rides int NOT NULL DEFAULT 0,
      gross_amount numeric(10,2) NOT NULL DEFAULT 0.00,
      central_commission_pct numeric(5,2) NOT NULL DEFAULT 20.00,
      central_commission_amount numeric(10,2) NOT NULL DEFAULT 0.00,
      driver_payout_amount numeric(10,2) NOT NULL DEFAULT 0.00,
      driver_commission_pct numeric(5,2) NOT NULL DEFAULT 80.00,
      driver_base_share numeric(10,2) NOT NULL DEFAULT 0.00,
      cash_collected numeric(10,2) NOT NULL DEFAULT 0.00,
      qr_collected numeric(10,2) NOT NULL DEFAULT 0.00,
      ticket_collected numeric(10,2) NOT NULL DEFAULT 0.00,
      bonus_amount numeric(10,2) NOT NULL DEFAULT 0.00,
      discount_amount numeric(10,2) NOT NULL DEFAULT 0.00,
      discount_reason text,
      final_net_balance numeric(10,2) NOT NULL DEFAULT 0.00,
      result_type varchar(30) DEFAULT 'conciliado',
      status varchar(50) DEFAULT 'completed',
      settlement_status varchar(50) DEFAULT 'closed',
      payment_status varchar(50) DEFAULT 'pending_payment',
      created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
      settled_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE public.driver_settlement_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      settlement_id uuid NOT NULL REFERENCES public.driver_settlements(id),
      ride_id uuid NOT NULL REFERENCES public.rides(id),
      fare_amount_snapshot numeric(10,2) NOT NULL,
      driver_pct_snapshot numeric(5,2) NOT NULL,
      driver_share_snapshot numeric(10,2) NOT NULL,
      payment_method_snapshot varchar(50),
      ticket_id uuid,
      ride_created_at timestamptz,
      is_voided boolean NOT NULL DEFAULT false
    );

    CREATE TABLE public.driver_obligation_events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      settlement_id uuid,
      driver_id uuid,
      event_type text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE public.ride_offline_origins (
      offline_id uuid PRIMARY KEY REFERENCES public.rides(id) ON DELETE RESTRICT,
      actor_id uuid NOT NULL REFERENCES public.profiles(id),
      server_revision bigint NOT NULL DEFAULT 1,
      central_modified_after_sync boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE public.ride_offline_device_sequences (
      offline_id uuid NOT NULL REFERENCES public.ride_offline_origins(offline_id) ON DELETE RESTRICT,
      device_id text NOT NULL,
      last_local_seq bigint NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (offline_id, device_id)
    );

    CREATE TABLE public.ride_offline_idempotency_keys (
      idempotency_key text PRIMARY KEY,
      actor_id uuid NOT NULL REFERENCES public.profiles(id),
      offline_id uuid NOT NULL,
      operation_id uuid NOT NULL UNIQUE,
      payload_hash text NOT NULL,
      resulting_revision bigint NOT NULL,
      response_payload jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE OR REPLACE FUNCTION public._resolve_effective_company_contract_internal(
      p_company_id uuid, p_date date, p_grace int DEFAULT 0
    ) RETURNS TABLE(ticket_allowed boolean, block_reason text, warning_message text)
    LANGUAGE sql STABLE AS $$
      SELECT false, 'no_contract'::text, 'Sin contrato'::text;
    $$;
  `, dbName);

  // RBAC lifecycle columns & helpers (is_active_account, get_user_role)
  psql(extractSqlRange(MIG_20261202, '-- 1. Columnas de ciclo de vida', '-- 4. '), dbName);

  // Historical 4 RPCs + regression RPCs
  psql(extractSqlRange(MIG_20261009, 'CREATE OR REPLACE FUNCTION public.assign_ride_driver_atomic', '-- 2. ACTUALIZACIÓN'), dbName);
  psql(extractSqlRange(MIG_20261125, 'CREATE OR REPLACE FUNCTION public.update_ride_status_atomic', '-- 3.'), dbName);
  psql(extractSqlRange(MIG_20261029, 'CREATE OR REPLACE FUNCTION public.request_ride_surcharge_atomic', '-- 6. GESTIÓN'), dbName);
  psql(extractSqlRange(MIG_20261123, '-- 1. Columnas', '-- 4. B1 + B3 + B4'), dbName);
  psql(extractSqlRange(MIG_20261210, 'CREATE OR REPLACE FUNCTION public.set_driver_availability_atomic', '-- 2.'), dbName);
  psql(extractSqlRange(MIG_20261209, 'CREATE OR REPLACE FUNCTION public.sync_offline_ride_atomic'), dbName);
}

const IDS = {
  superadmin: '10000000-0000-4000-8000-000000000001',
  admin: '10000000-0000-4000-8000-000000000002',
  supervisor: '10000000-0000-4000-8000-000000000003',
  operator: '10000000-0000-4000-8000-000000000004',
  driver1: '10000000-0000-4000-8000-000000000005',
  driver2: '10000000-0000-4000-8000-000000000006',
  clientUser: '10000000-0000-4000-8000-000000000007',
  inactiveOp: '10000000-0000-4000-8000-000000000008',
  inactiveDriver: '10000000-0000-4000-8000-000000000009',
  revokedSup: '10000000-0000-4000-8000-000000000010',
  nullRoleUser: '10000000-0000-4000-8000-000000000011',
  missingProfileUser: '10000000-0000-4000-8000-000000000099',
};

const DRV_IDS = {
  drv1: '20000000-0000-4000-8000-000000000001',
  drv2: '20000000-0000-4000-8000-000000000002',
  drv3: '20000000-0000-4000-8000-000000000003',
};

const RIDE_IDS = {
  pending1: '30000000-0000-4000-8000-000000000001',
  pending2: '30000000-0000-4000-8000-000000000002',
  pending3: '30000000-0000-4000-8000-000000000003',
  pendingConc: '30000000-0000-4000-8000-000000000004',
  settledOdd1: '30000000-0000-4000-8000-000000000005',
  settledOdd2: '30000000-0000-4000-8000-000000000006',
};

function seedFixtures(dbName) {
  const nowEpoch = Math.floor(Date.now() / 1000);
  psql(`
    INSERT INTO public.profiles (id, full_name, role, is_active, token_valid_after) VALUES
      ('${IDS.superadmin}', 'QA Superadmin', 'SUPERADMIN', true, '-infinity'::timestamptz),
      ('${IDS.admin}', 'QA Admin', 'ADMIN', true, '-infinity'::timestamptz),
      ('${IDS.supervisor}', 'QA Supervisor', 'SUPERVISOR', true, '-infinity'::timestamptz),
      ('${IDS.operator}', 'QA Operator', 'OPERATOR', true, '-infinity'::timestamptz),
      ('${IDS.driver1}', 'QA Driver 1', 'DRIVER', true, '-infinity'::timestamptz),
      ('${IDS.driver2}', 'QA Driver 2', 'DRIVER', true, '-infinity'::timestamptz),
      ('${IDS.clientUser}', 'QA Client', 'CLIENT_USER', true, '-infinity'::timestamptz),
      ('${IDS.inactiveOp}', 'QA Inactive Op', 'OPERATOR', false, '-infinity'::timestamptz),
      ('${IDS.inactiveDriver}', 'QA Inactive Drv', 'DRIVER', false, '-infinity'::timestamptz),
      ('${IDS.revokedSup}', 'QA Revoked Sup', 'SUPERVISOR', true, to_timestamp(${nowEpoch + 3600})),
      ('${IDS.nullRoleUser}', 'QA Null Role', NULL, true, '-infinity'::timestamptz);

    INSERT INTO public.drivers (id, profile_id, movil_number, status) VALUES
      ('${DRV_IDS.drv1}', '${IDS.driver1}', 1, 'available'),
      ('${DRV_IDS.drv2}', '${IDS.driver2}', 2, 'available'),
      ('${DRV_IDS.drv3}', '${IDS.inactiveDriver}', 3, 'available');

    INSERT INTO public.rides (id, ride_code, driver_id, total_fare, status, payment_method, is_settled, created_at) VALUES
      ('${RIDE_IDS.pending1}', 'JAT-101', NULL, 25.00, 'pending', 'Efectivo', false, now() - interval '2 hours'),
      ('${RIDE_IDS.pending2}', 'JAT-102', NULL, 30.00, 'pending', 'Efectivo', false, now() - interval '2 hours'),
      ('${RIDE_IDS.pending3}', 'JAT-103', NULL, 35.00, 'pending', 'Efectivo', false, now() - interval '2 hours'),
      ('${RIDE_IDS.pendingConc}', 'JAT-104', NULL, 40.00, 'pending', 'Efectivo', false, now() - interval '2 hours'),
      ('${RIDE_IDS.settledOdd1}', 'JAT-201', '${DRV_IDS.drv2}', 33.33, 'completed', 'Efectivo', false, now() - interval '1 hour'),
      ('${RIDE_IDS.settledOdd2}', 'JAT-202', '${DRV_IDS.drv2}', 17.77, 'completed', 'QR', false, now() - interval '30 minutes');
  `, dbName);
  return nowEpoch;
}

const RPC_NAMES = [
  'assign_ride_driver_atomic',
  'update_ride_status_atomic',
  'request_ride_surcharge_atomic',
  'create_driver_settlement_atomic',
];

function getCatalog(dbName) {
  const rows = psql(`
    SELECT json_agg(json_build_object(
      'name', p.proname,
      'owner', pg_get_userbyid(p.proowner),
      'secdef', p.prosecdef,
      'proconfig', p.proconfig,
      'proacl', COALESCE(p.proacl::text, '<NULL>'),
      'exec_anon', has_function_privilege('anon', p.oid, 'EXECUTE'),
      'exec_authenticated', has_function_privilege('authenticated', p.oid, 'EXECUTE'),
      'exec_service_role', has_function_privilege('service_role', p.oid, 'EXECUTE'),
      'def', pg_get_functiondef(p.oid)
    ) ORDER BY p.proname)::text
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = ANY(ARRAY[${RPC_NAMES.map((r) => `'${r}'`).join(',')}]);
  `, dbName);
  return JSON.parse(rows);
}

async function main() {
  try {
    runDocker(['rm', '-f', CONTAINER]);
  } catch {
    // ignore
  }

  runDocker([
    'run', '-d', '--name', CONTAINER,
    '-e', `POSTGRES_PASSWORD=${PASS}`,
    'postgres:17-alpine',
  ]);

  const report = { status: null, pgVersion: null, tests: [], regressions: [], acl: {}, rollback: {} };

  try {
    await waitReady();
    const pgVersion = psql('SELECT version();', 'postgres');
    assert.match(pgVersion, /PostgreSQL 17\./);
    report.pgVersion = pgVersion.split(' on ')[0];

    // =========================================================================
    // PART 1: DB (Migration & Security + Business Tests)
    // =========================================================================
    initDisposableDb(DB);
    const nowEpoch = seedFixtures(DB);

    psql(fs.readFileSync(MIG_BLOQUE_B, 'utf8'), DB);

    const postMig = getCatalog(DB);
    assert.equal(postMig.length, 4);
    for (const r of postMig) {
      assert.equal(r.owner, 'postgres', `${r.name} owner`);
      assert.equal(r.secdef, true, `${r.name} secdef`);
      assert.ok(r.proconfig.includes('search_path=public, pg_temp'), `${r.name} search_path`);
      assert.equal(r.exec_anon, false, `${r.name} exec_anon must be false`);
      assert.equal(r.exec_service_role, false, `${r.name} exec_service_role must be false`);
      assert.equal(r.exec_authenticated, true, `${r.name} exec_authenticated must be true`);
      assert.ok(!/[{,]=X\//.test(r.proacl), `${r.name} PUBLIC must not have EXECUTE`);
      const noComments = r.def.replace(/--.*$/gm, '');
      assert.ok(!/current_user\s*=\s*'postgres'/i.test(noComments), `${r.name} must not use current_user=postgres`);
    }
    report.acl.postMigration = postMig.map(({ def, ...m }) => m);

    const authCommonNegatives = (labelPrefix, callSql) => {
      expectFail(() => psqlAsRole('anon', { role: 'anon' }, callSql), /permission denied|42501/i, `${labelPrefix}:anon`);
      expectFail(() => psqlAsRole('service_role', { role: 'service_role' }, callSql), /permission denied|42501/i, `${labelPrefix}:service_role`);
      expectFail(() => psqlAsRole('authenticated', { role: 'unknown_ctx' }, callSql), /42501|Permiso denegado/i, `${labelPrefix}:unknown_ctx`);
      expectFail(() => psqlAsRole('authenticated', { sub: IDS.missingProfileUser, role: 'authenticated', iat: nowEpoch }, callSql), /42501|Permiso denegado/i, `${labelPrefix}:missing_profile`);
      expectFail(() => psqlAsRole('authenticated', { sub: IDS.nullRoleUser, role: 'authenticated', iat: nowEpoch }, callSql), /42501|Permiso denegado/i, `${labelPrefix}:null_role`);
      expectFail(() => psqlAsRole('authenticated', { sub: IDS.inactiveOp, role: 'authenticated', iat: nowEpoch }, callSql), /42501|Permiso denegado/i, `${labelPrefix}:inactive_op`);
      expectFail(() => psqlAsRole('authenticated', { sub: IDS.revokedSup, role: 'authenticated', iat: nowEpoch }, callSql), /42501|Permiso denegado/i, `${labelPrefix}:revoked_jwt`);
    };

    // 1. assign_ride_driver_atomic
    authCommonNegatives('assign', `SELECT public.assign_ride_driver_atomic('${RIDE_IDS.pending1}', '${DRV_IDS.drv1}');`);
    expectFail(() => psqlAsRole('authenticated', { sub: IDS.driver1, role: 'authenticated', iat: nowEpoch }, `SELECT public.assign_ride_driver_atomic('${RIDE_IDS.pending1}', '${DRV_IDS.drv1}');`), /42501|Permiso denegado/i, 'assign:DRIVER');
    expectFail(() => psqlAsRole('authenticated', { sub: IDS.clientUser, role: 'authenticated', iat: nowEpoch }, `SELECT public.assign_ride_driver_atomic('${RIDE_IDS.pending1}', '${DRV_IDS.drv1}');`), /42501|Permiso denegado/i, 'assign:CLIENT_USER');

    // Positive assign (OPERATOR) + capacity check (1 ontheway + 1 assigned max)
    const a1 = JSON.parse(psqlAsRole('authenticated', { sub: IDS.operator, role: 'authenticated', iat: nowEpoch }, `SELECT public.assign_ride_driver_atomic('${RIDE_IDS.pending1}', '${DRV_IDS.drv1}')::text;`));
    assert.equal(a1.success, true);

    // Move pending1 -> ontheway by driver1 (valid transition)
    const u1 = JSON.parse(psqlAsRole('authenticated', { sub: IDS.driver1, role: 'authenticated', iat: nowEpoch }, `SELECT public.update_ride_status_atomic('${RIDE_IDS.pending1}', 'ontheway', NULL, NULL)::text;`));
    assert.equal(u1.success, true);

    // Preassign pending2 to driver1 (valid: 1 ontheway + 1 assigned)
    const a2 = JSON.parse(psqlAsRole('authenticated', { sub: IDS.admin, role: 'authenticated', iat: nowEpoch }, `SELECT public.assign_ride_driver_atomic('${RIDE_IDS.pending2}', '${DRV_IDS.drv1}')::text;`));
    assert.equal(a2.success, true);
    assert.equal(a2.is_preassignment, true);

    // Third ride pending3 to driver1 must fail capacity (< 2)
    const a3 = JSON.parse(psqlAsRole('authenticated', { sub: IDS.admin, role: 'authenticated', iat: nowEpoch }, `SELECT public.assign_ride_driver_atomic('${RIDE_IDS.pending3}', '${DRV_IDS.drv1}')::text;`));
    assert.equal(a3.success, false);

    // Concurrency test: 2 parallel assigns on same pendingConc ride -> exactly 1 succeeds, 1 fails state check
    const [c1Raw, c2Raw] = await Promise.all([
      psqlAsRoleAsync('authenticated', { sub: IDS.operator, role: 'authenticated', iat: nowEpoch }, `SELECT public.assign_ride_driver_atomic('${RIDE_IDS.pendingConc}', '${DRV_IDS.drv2}')::text;`),
      psqlAsRoleAsync('authenticated', { sub: IDS.supervisor, role: 'authenticated', iat: nowEpoch }, `SELECT public.assign_ride_driver_atomic('${RIDE_IDS.pendingConc}', '${DRV_IDS.drv2}')::text;`),
    ]);
    const c1 = JSON.parse(c1Raw);
    const c2 = JSON.parse(c2Raw);
    assert.equal(Number(c1.success) + Number(c2.success), 1, 'Concurrent assign must succeed once and fail once');
    report.tests.push({ rpc: 'assign_ride_driver_atomic', status: 'PASS' });

    // 2. update_ride_status_atomic
    authCommonNegatives('update_status', `SELECT public.update_ride_status_atomic('${RIDE_IDS.pending2}', 'ontheway', NULL, NULL);`);
    expectFail(() => psqlAsRole('authenticated', { sub: IDS.clientUser, role: 'authenticated', iat: nowEpoch }, `SELECT public.update_ride_status_atomic('${RIDE_IDS.pending2}', 'ontheway', NULL, NULL);`), /42501|Permiso denegado/i, 'update:CLIENT_USER');
    expectFail(() => psqlAsRole('authenticated', { sub: IDS.inactiveDriver, role: 'authenticated', iat: nowEpoch }, `SELECT public.update_ride_status_atomic('${RIDE_IDS.pending2}', 'ontheway', NULL, NULL);`), /42501|Permiso denegado/i, 'update:inactive_driver');
    // Foreign ride for driver2
    expectFail(() => psqlAsRole('authenticated', { sub: IDS.driver2, role: 'authenticated', iat: nowEpoch }, `SELECT public.update_ride_status_atomic('${RIDE_IDS.pending2}', 'ontheway', NULL, NULL);`), /42501|no está autorizado/i, 'update:foreign_ride');
    // Driver cannot cancel own ride
    expectFail(() => psqlAsRole('authenticated', { sub: IDS.driver1, role: 'authenticated', iat: nowEpoch }, `SELECT public.update_ride_status_atomic('${RIDE_IDS.pending2}', 'cancelled', NULL, 'test');`), /42501|no está autorizado/i, 'update:driver_cancel');
    // Driver cannot jump assigned -> completed
    const uJump = JSON.parse(psqlAsRole('authenticated', { sub: IDS.driver1, role: 'authenticated', iat: nowEpoch }, `SELECT public.update_ride_status_atomic('${RIDE_IDS.pending2}', 'completed', 'Efectivo', NULL)::text;`));
    assert.equal(uJump.success, false);
    report.tests.push({ rpc: 'update_ride_status_atomic', status: 'PASS' });

    // 3. request_ride_surcharge_atomic
    authCommonNegatives('surcharge', `SELECT public.request_ride_surcharge_atomic('${RIDE_IDS.pending1}', 10.00, 'Espera');`);
    expectFail(() => psqlAsRole('authenticated', { sub: IDS.operator, role: 'authenticated', iat: nowEpoch }, `SELECT public.request_ride_surcharge_atomic('${RIDE_IDS.pending1}', 10.00, 'Espera');`), /42501|Permiso denegado/i, 'surcharge:OPERATOR');
    expectFail(() => psqlAsRole('authenticated', { sub: IDS.driver2, role: 'authenticated', iat: nowEpoch }, `SELECT public.request_ride_surcharge_atomic('${RIDE_IDS.pending1}', 10.00, 'Espera');`), /42501|no está asignado/i, 'surcharge:foreign_ride');
    const sOk = JSON.parse(psqlAsRole('authenticated', { sub: IDS.driver1, role: 'authenticated', iat: nowEpoch }, `SELECT public.request_ride_surcharge_atomic('${RIDE_IDS.pending1}', 15.00, 'Peaje')::text;`));
    assert.equal(sOk.success, true);
    const sDup = JSON.parse(psqlAsRole('authenticated', { sub: IDS.driver1, role: 'authenticated', iat: nowEpoch }, `SELECT public.request_ride_surcharge_atomic('${RIDE_IDS.pending1}', 5.00, 'Otro')::text;`));
    assert.equal(sDup.success, false);
    report.tests.push({ rpc: 'request_ride_surcharge_atomic', status: 'PASS' });

    // 4. create_driver_settlement_atomic (including NULL NOT IN closure, 80/20 odd rounding & idempotency)
    authCommonNegatives('settlement', `SELECT public.create_driver_settlement_atomic('${DRV_IDS.drv2}', now(), 80.00, 0, 0, NULL, 'closed', 'idem-neg');`);
    expectFail(() => psqlAsRole('authenticated', { sub: IDS.driver2, role: 'authenticated', iat: nowEpoch }, `SELECT public.create_driver_settlement_atomic('${DRV_IDS.drv2}', now(), 80.00, 0, 0, NULL, 'closed', 'idem-drv');`), /42501|Permiso denegado/i, 'settlement:DRIVER');
    expectFail(() => psqlAsRole('authenticated', { sub: IDS.operator, role: 'authenticated', iat: nowEpoch }, `SELECT public.create_driver_settlement_atomic('${DRV_IDS.drv2}', now(), 80.00, 0, 0, NULL, 'closed', 'idem-op');`), /42501|Permiso denegado/i, 'settlement:OPERATOR');

    const cutoffIso = new Date(Date.now() + 60000).toISOString();
    const setId1 = psqlAsRole('authenticated', { sub: IDS.supervisor, role: 'authenticated', iat: nowEpoch }, `SELECT public.create_driver_settlement_atomic('${DRV_IDS.drv2}', '${cutoffIso}'::timestamptz, 80.00, 0, 0, NULL, 'closed', 'idem-ok-1');`);
    const setIdReplay = psqlAsRole('authenticated', { sub: IDS.supervisor, role: 'authenticated', iat: nowEpoch }, `SELECT public.create_driver_settlement_atomic('${DRV_IDS.drv2}', '${cutoffIso}'::timestamptz, 80.00, 0, 0, NULL, 'closed', 'idem-ok-1');`);
    assert.equal(setId1, setIdReplay, 'Idempotent replay must return same settlement UUID');

    expectFail(
      () => psqlAsRole('authenticated', { sub: IDS.supervisor, role: 'authenticated', iat: nowEpoch }, `SELECT public.create_driver_settlement_atomic('${DRV_IDS.drv2}', '${cutoffIso}'::timestamptz, 80.00, 5.00, 0, NULL, 'closed', 'idem-ok-1');`),
      /idempotencia ya fue utilizada/i,
      'settlement:idem_mismatch'
    );

    // Check 80/20 odd-fare rounding: 33.33*0.8=26.664->26.66, 17.77*0.8=14.216->14.22; total gross=51.10, driver_base=40.88, central=10.22
    const fin = JSON.parse(psql(`
      SELECT json_build_object(
        'gross_amount', gross_amount,
        'driver_base_share', driver_base_share,
        'central_commission_amount', central_commission_amount,
        'created_by', created_by,
        'settled_by', settled_by,
        'items_sum', (SELECT SUM(driver_share_snapshot) FROM public.driver_settlement_items WHERE settlement_id = '${setId1}')
      )::text
      FROM public.driver_settlements WHERE id = '${setId1}';
    `));
    assert.equal(Number(fin.gross_amount), 51.1);
    assert.equal(Number(fin.driver_base_share), 40.88);
    assert.equal(Number(fin.central_commission_amount), 10.22);
    assert.equal(Number(fin.items_sum), 40.88);
    assert.equal(fin.created_by, IDS.supervisor);
    assert.equal(fin.settled_by, IDS.supervisor);
    report.tests.push({ rpc: 'create_driver_settlement_atomic', status: 'PASS', financial80_20: fin });

    // 5. Regressions: complete pendingConc as OPERATOR, then test set_driver_availability_atomic & sync_offline_ride_atomic
    const compConc = JSON.parse(psqlAsRole('authenticated', { sub: IDS.operator, role: 'authenticated', iat: nowEpoch }, `SELECT public.update_ride_status_atomic('${RIDE_IDS.pendingConc}', 'completed', 'Efectivo', NULL)::text;`));
    assert.equal(compConc.success, true);

    const avail = JSON.parse(psqlAsRole('authenticated', { sub: IDS.driver2, role: 'authenticated', iat: nowEpoch }, `SELECT public.set_driver_availability_atomic('offline')::text;`));
    assert.equal(avail.success, true);
    report.regressions.push({ rpc: 'set_driver_availability_atomic', status: 'PASS' });

    const offId = '40000000-0000-4000-8000-000000000001';
    const syncOut = JSON.parse(psqlAsRole('authenticated', { sub: IDS.operator, role: 'authenticated', iat: nowEpoch }, `
      SELECT public.sync_offline_ride_atomic(
        '${offId}'::uuid, 'OFF-001', NULL, NULL, 'Sol', 'Part', 'A', 'B',
        20.00, 0, 0.00, 20.00, 'pending', 'high', NULL, 'Efectivo', NULL, NULL,
        now(), now(), 'off-idem-1', '${offId}'::uuid, 'dev-1', 1, 0
      )::text;
    `));
    assert.equal(syncOut.offline_id, offId, `Unexpected syncOut: ${JSON.stringify(syncOut)}`);
    report.regressions.push({ rpc: 'sync_offline_ride_atomic', status: 'PASS' });

    // =========================================================================
    // PART 2: DB_RB (Isolated Migration + Safe Rollback Verification)
    // =========================================================================
    initDisposableDb(DB_RB);
    const baselineRb = getCatalog(DB_RB);
    psql(fs.readFileSync(MIG_BLOQUE_B, 'utf8'), DB_RB);
    psql(fs.readFileSync(RB_BLOQUE_B, 'utf8'), DB_RB);
    const postRb = getCatalog(DB_RB);

    for (let i = 0; i < RPC_NAMES.length; i++) {
      const b = baselineRb[i];
      const r = postRb[i];
      assert.equal(r.name, b.name);
      assert.equal(r.owner, 'postgres', `DB_RB ${r.name} owner`);
      assert.equal(r.secdef, true, `DB_RB ${r.name} secdef`);
      assert.deepEqual(r.proconfig, b.proconfig, `DB_RB ${r.name} proconfig`);
      assert.equal(r.def, b.def, `DB_RB ${r.name} def must match historical`);
      assert.equal(r.exec_anon, false, `DB_RB ${r.name} exec_anon must be false`);
      assert.equal(r.exec_authenticated, false, `DB_RB ${r.name} exec_authenticated must be false`);
      assert.equal(r.exec_service_role, false, `DB_RB ${r.name} exec_service_role must be false`);
      assert.ok(!/[{,]=X\//.test(r.proacl), `DB_RB ${r.name} PUBLIC must not have EXECUTE`);
    }

    report.rollback = {
      status: 'PASS',
      catalog: postRb.map(({ def, ...m }) => ({ ...m, matchesHistoricalDef: true })),
    };
    report.status = 'FASE03_BLOQUE_B_LOCAL_PG17_PASS';
    console.log(JSON.stringify(report, null, 2));
  } finally {
    try {
      runDocker(['rm', '-f', CONTAINER]);
    } catch {
      // ignore
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
