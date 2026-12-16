import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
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
const MIG_BLOQUE_D = path.join(APP_DIR, 'supabase', 'migrations', '20261215000005_f03_d_realtime_rides_publication.sql');
const MIG_BLOQUE_E = path.join(APP_DIR, 'supabase', 'migrations', '20261215000006_f03_e_fcm_transactional_outbox.sql');
const RB_BLOQUE_E = path.join(APP_DIR, 'supabase', 'migrations', 'rollback', '20261215000006_f03_e_fcm_transactional_outbox_rollback.sql');

const CONTAINER = 'jatapp_f03_e_pg17';
const DB = 'jatapp_f03_e_db';
const DB_RB = 'jatapp_f03_e_db_rb';
const PASS = 'pg17_f03_e_local';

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

function psqlAsRoleAsync(roleName, claims, sql, dbName = DB) {
  return new Promise((resolve, reject) => {
    const claimsSql = claims ? `'${JSON.stringify(claims)}'` : `'{}'`;
    const fullSql = `
      BEGIN;
      SELECT set_config('request.jwt.claims', ${claimsSql}, true);
      SET LOCAL ROLE ${roleName};
      ${sql}
      COMMIT;
    `;
    const child = spawn(
      'docker',
      ['exec', '-i', CONTAINER, 'psql', '-U', 'postgres', '-d', dbName, '-X', '-t', '-A', '-v', 'ON_ERROR_STOP=1'],
      { stdio: ['pipe', 'pipe', 'pipe'] }
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`psql async exited ${code}: ${stderr}`));
      } else {
        const lines = stdout.trim().split(/\r?\n/);
        resolve(lines.slice(3, -1).join('\n').trim());
      }
    });
    child.stdin.write(fullSql);
    child.stdin.end();
  });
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

    CREATE PUBLICATION supabase_realtime WITH (publish = 'insert, update, delete, truncate');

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
      user_id uuid REFERENCES public.profiles(id),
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

    CREATE TABLE public.driver_settlements (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      driver_id uuid NOT NULL REFERENCES public.drivers(id),
      settlement_date timestamptz,
      total_rides int NOT NULL DEFAULT 0,
      total_gross numeric(10,2) NOT NULL DEFAULT 0,
      driver_share numeric(10,2) NOT NULL DEFAULT 0,
      company_share numeric(10,2) NOT NULL DEFAULT 0,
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
      ride_fare numeric(10,2) NOT NULL DEFAULT 0,
      driver_share numeric(10,2) NOT NULL DEFAULT 0,
      company_share numeric(10,2) NOT NULL DEFAULT 0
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

    CREATE TABLE public.user_permissions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      profile_id uuid REFERENCES public.profiles(id),
      permission_key varchar(100)
    );

    CREATE TABLE public.admin_audit_logs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      action text,
      target_user_id uuid,
      actor_id uuid,
      details jsonb
    );

    CREATE OR REPLACE FUNCTION public.get_user_role()
    RETURNS varchar
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = public, pg_temp
    AS $$
      SELECT role::varchar FROM public.profiles WHERE id = auth.uid();
    $$;

    CREATE OR REPLACE FUNCTION public.is_central_staff()
    RETURNS boolean
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = public, pg_temp
    AS $$
      SELECT COALESCE(public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR'), false);
    $$;

    ALTER TABLE public.rides ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.ride_timeline ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.driver_settlement_items ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.user_permissions ENABLE ROW LEVEL SECURITY;
    GRANT SELECT, INSERT, UPDATE ON public.rides TO authenticated;
    GRANT SELECT ON public.drivers, public.companies, public.company_users, public.driver_settlements, public.user_permissions TO authenticated;
  `, dbName);

  // Base migrations
  psql(extractSqlRange(MIG_20261202, '-- 1. Columnas de ciclo de vida', '-- 4. '), dbName);
  psql(extractSqlRange(MIG_20261210, 'DROP POLICY IF EXISTS rides_select_policy ON public.rides;', '-- 3. A7:'), dbName);

  psql(extractSqlRange(MIG_20261009, 'CREATE OR REPLACE FUNCTION public.assign_ride_driver_atomic', '-- 2. ACTUALIZACIÓN'), dbName);
  psql(extractSqlRange(MIG_20261125, 'CREATE OR REPLACE FUNCTION public.update_ride_status_atomic', '-- 3.'), dbName);
  psql(extractSqlRange(MIG_20261029, 'CREATE OR REPLACE FUNCTION public.request_ride_surcharge_atomic', '-- 6. GESTIÓN'), dbName);
  psql(extractSqlRange(MIG_20261027, 'CREATE OR REPLACE FUNCTION public.confirm_ride_fare_atomic(', '-- 2. RPC public.assign_corporate_favorite_driver_atomic'), dbName);
  psql(extractSqlRange(MIG_20261027, 'CREATE OR REPLACE FUNCTION public.assign_corporate_favorite_driver_atomic(', '-- 3. ACTUALIZACIÓN CONSERVADORA'), dbName);
  psql(extractSqlRange(MIG_20261116, 'CREATE OR REPLACE FUNCTION public.reassign_ride_driver_atomic('), dbName);

  // Bloques A, B, B2, C, D
  psql(fs.readFileSync(MIG_BLOQUE_A, 'utf8'), dbName);
  psql(fs.readFileSync(MIG_BLOQUE_B, 'utf8'), dbName);
  psql(fs.readFileSync(MIG_BLOQUE_B2, 'utf8'), dbName);
  psql(fs.readFileSync(MIG_BLOQUE_C, 'utf8'), dbName);
  psql(fs.readFileSync(MIG_BLOQUE_D, 'utf8'), dbName);
}

async function main() {
  console.log('=== Booting disposable PostgreSQL 17 container for FASE 03 BLOQUE E ===');
  try { runDocker(['rm', '-f', CONTAINER]); } catch {}
  runDocker(['run', '-d', '--name', CONTAINER, '-e', `POSTGRES_PASSWORD=${PASS}`, 'postgres:17']);

  try {
    await waitReady();
    initDisposableDb(DB);
    initDisposableDb(DB_RB);

    // Apply Bloque E to DB and DB_RB
    psql(fs.readFileSync(MIG_BLOQUE_E, 'utf8'), DB);
    psql(fs.readFileSync(MIG_BLOQUE_E, 'utf8'), DB_RB);

    // Seed actors
    const OP_ID = '11111111-1111-4111-8111-111111111111';
    const DRV1_PROF = '22222222-2222-4222-8222-222222222222';
    const DRV2_PROF = '33333333-3333-4333-8333-333333333333';
    const INACT_PROF = '44444444-4444-4444-8444-444444444444';
    const DRV1_ID = 'aaaa1111-1111-4111-8111-111111111111';
    const DRV2_ID = 'bbbb2222-2222-4222-8222-222222222222';

    const nowSec = Math.floor(Date.now() / 1000);
    const claimsOp = { sub: OP_ID, role: 'authenticated', iat: nowSec + 10 };
    const claimsDrv1 = { sub: DRV1_PROF, role: 'authenticated', iat: nowSec + 10 };
    const claimsDrv2 = { sub: DRV2_PROF, role: 'authenticated', iat: nowSec + 10 };
    const claimsInact = { sub: INACT_PROF, role: 'authenticated', iat: nowSec + 10 };
    const claimsAnon = { role: 'anon' };
    const claimsSvc = { role: 'service_role' };

    psql(`
      INSERT INTO public.profiles (id, full_name, role, is_active) VALUES
        ('${OP_ID}', 'Operador Central', 'OPERATOR', true),
        ('${DRV1_PROF}', 'Motoquero Uno', 'DRIVER', true),
        ('${DRV2_PROF}', 'Motoquero Dos', 'DRIVER', true),
        ('${INACT_PROF}', 'Motoquero Inactivo', 'DRIVER', false);
      INSERT INTO public.drivers (id, profile_id, movil_number, status) VALUES
        ('${DRV1_ID}', '${DRV1_PROF}', 11, 'available'),
        ('${DRV2_ID}', '${DRV2_PROF}', 22, 'available');
      INSERT INTO public.user_permissions (profile_id, permission_key) VALUES
        ('${OP_ID}', 'rides.reassign');
    `, DB);

    // -------------------------------------------------------------------------
    // TEST 1: Device Tokens & Pilot Android Gate
    // -------------------------------------------------------------------------
    console.log('1. Testing user_device_tokens & pilot Android gate...');
    const regOk = JSON.parse(psqlAsRole('authenticated', claimsDrv1,
      `SELECT public.register_device_token_atomic('fcm-tok-android-1', 'android', 'dev-1');`
    ));
    assert.equal(regOk.success, true);
    assert.equal(regOk.platform, 'android');

    // Pilot gate: reject iOS / web
    expectFail(
      () => psqlAsRole('authenticated', claimsDrv1, `SELECT public.register_device_token_atomic('fcm-tok-ios-1', 'ios', 'dev-2');`),
      /22023|solo se admite android/i,
      'Reject iOS in pilot'
    );

    // Inactive user rejected
    expectFail(
      () => psqlAsRole('authenticated', claimsInact, `SELECT public.register_device_token_atomic('fcm-tok-inact', 'android', 'dev-3');`),
      /42501|inactiva/i,
      'Reject inactive user'
    );

    // Non-DRIVER role (OPERATOR) rejected on register and deactivate
    expectFail(
      () => psqlAsRole('authenticated', claimsOp, `SELECT public.register_device_token_atomic('fcm-tok-op', 'android', 'dev-op');`),
      /42501|DRIVER/i,
      'Reject OPERATOR on register_device_token_atomic'
    );
    expectFail(
      () => psqlAsRole('authenticated', claimsOp, `SELECT public.deactivate_device_token_atomic('fcm-tok-android-1');`),
      /42501|DRIVER/i,
      'Reject OPERATOR on deactivate_device_token_atomic'
    );

    // anon & service_role rejected on register_device_token_atomic
    expectFail(
      () => psqlAsRole('anon', claimsAnon, `SELECT public.register_device_token_atomic('fcm-tok-anon', 'android', 'dev-4');`),
      /permission denied/i,
      'Reject anon register_device_token_atomic'
    );
    expectFail(
      () => psqlAsRole('service_role', claimsSvc, `SELECT public.register_device_token_atomic('fcm-tok-svc', 'android', 'dev-5');`),
      /permission denied/i,
      'Reject service_role register_device_token_atomic'
    );

    // Direct INSERT/UPDATE/DELETE on user_device_tokens blocked for authenticated
    expectFail(
      () => psqlAsRole('authenticated', claimsDrv1, `INSERT INTO public.user_device_tokens (profile_id, fcm_token) VALUES ('${DRV1_PROF}', 'hacked');`),
      /permission denied/i,
      'Block direct INSERT on user_device_tokens'
    );

    // Active token belonging to DRV1 cannot be hijacked by DRV2
    expectFail(
      () => psqlAsRole('authenticated', claimsDrv2, `SELECT public.register_device_token_atomic('fcm-tok-android-1', 'android', 'dev-1b');`),
      /42501|otro usuario activo/i,
      'Block hijacking active token owned by DRV1'
    );

    // DRV2 cannot deactivate DRV1's token; DRV1 can
    const deactWrong = JSON.parse(psqlAsRole('authenticated', claimsDrv2, `SELECT public.deactivate_device_token_atomic('fcm-tok-android-1');`));
    assert.equal(deactWrong.deactivated, false);
    const deactOwner = JSON.parse(psqlAsRole('authenticated', claimsDrv1, `SELECT public.deactivate_device_token_atomic('fcm-tok-android-1');`));
    assert.equal(deactOwner.deactivated, true);

    // After DRV1 deactivates on shared device, DRV2 can register the token cleanly
    psqlAsRole('authenticated', claimsDrv2, `SELECT public.register_device_token_atomic('fcm-tok-android-1', 'android', 'dev-1b');`);
    const drv1Count = psqlAsRole('authenticated', claimsDrv1, `SELECT count(*) FROM public.user_device_tokens WHERE fcm_token = 'fcm-tok-android-1';`);
    const drv2Count = psqlAsRole('authenticated', claimsDrv2, `SELECT count(*) FROM public.user_device_tokens WHERE fcm_token = 'fcm-tok-android-1';`);
    assert.equal(drv1Count, '0');
    assert.equal(drv2Count, '1');
    const deactDrv2 = JSON.parse(psqlAsRole('authenticated', claimsDrv2, `SELECT public.deactivate_device_token_atomic('fcm-tok-android-1');`));
    assert.equal(deactDrv2.deactivated, true);

    // -------------------------------------------------------------------------
    // TEST 2: Trigger transitions, ignored transitions, and intra-TX uniqueness
    // -------------------------------------------------------------------------
    console.log('2. Testing trg_enqueue_ride_fcm_outbox...');
    const RIDE_ID = psql(`INSERT INTO public.rides (ride_code, status) VALUES ('JAT-E1', 'pending') RETURNING id;`).split(/\r?\n/)[0].trim();
    assert.equal(psql(`SELECT count(*) FROM public.notification_outbox;`), '0', 'Pending ride without driver must not enqueue');

    // Assign to DRV1 via RPC
    psqlAsRole('authenticated', claimsOp, `SELECT public.assign_ride_driver_atomic('${RIDE_ID}', '${DRV1_ID}');`);
    assert.equal(psql(`SELECT count(*) || '|' || min(event_type) || '|' || min(target_profile_id::text) FROM public.notification_outbox;`),
      `1|RIDE_ASSIGNED|${DRV1_PROF}`);

    // Assigned -> ontheway -> must NOT enqueue
    psqlAsRole('authenticated', claimsDrv1, `SELECT public.update_ride_status_atomic('${RIDE_ID}', 'ontheway', NULL, NULL);`);
    assert.equal(psql(`SELECT count(*) FROM public.notification_outbox;`), '1', 'assigned -> ontheway must not enqueue');

    // Reassign DRV1 -> DRV2 -> enqueues RIDE_REASSIGNED_AWAY (DRV1) + RIDE_ASSIGNED (DRV2)
    psqlAsRole('authenticated', claimsOp, `SELECT public.reassign_ride_driver_atomic('${RIDE_ID}', '${DRV2_ID}', 'OPERATIVO', 'Prueba');`);
    const reassignTypes = psql(`SELECT string_agg(event_type || ':' || target_profile_id::text, ',' ORDER BY created_at, event_type) FROM public.notification_outbox WHERE event_type IN ('RIDE_REASSIGNED_AWAY', 'RIDE_ASSIGNED');`);
    assert.match(reassignTypes, new RegExp(`RIDE_REASSIGNED_AWAY:${DRV1_PROF}`));
    assert.match(reassignTypes, new RegExp(`RIDE_ASSIGNED:${DRV2_PROF}`));
    assert.equal(psql(`SELECT count(*) FROM public.notification_outbox;`), '3');

    // Surcharge pending -> approved on active ride -> enqueues SURCHARGE_RESOLVED
    psqlAsRole('authenticated', claimsDrv2, `SELECT public.request_ride_surcharge_atomic('${RIDE_ID}', 15.00, 'Espera');`);
    psql(`UPDATE public.rides SET surcharge_status = 'approved', total_fare = 35.00 WHERE id = '${RIDE_ID}';`);
    assert.equal(psql(`SELECT count(*) FROM public.notification_outbox WHERE event_type = 'SURCHARGE_RESOLVED';`), '1');

    // Cancel ride -> enqueues RIDE_CANCELLED
    psqlAsRole('authenticated', claimsOp, `SELECT public.update_ride_status_atomic('${RIDE_ID}', 'cancelled', NULL, 'Cancelada prueba');`);
    assert.equal(psql(`SELECT count(*) FROM public.notification_outbox WHERE event_type = 'RIDE_CANCELLED';`), '1');

    // Multi-transition in a SINGLE transaction (same txid_current()) -> sequence prevents collision
    const RIDE_TX = psql(`INSERT INTO public.rides (ride_code, status, driver_id) VALUES ('JAT-TX', 'assigned', '${DRV1_ID}') RETURNING id;`).split(/\r?\n/)[0].trim();
    psql(`
      BEGIN;
      UPDATE public.rides SET driver_id = '${DRV2_ID}' WHERE id = '${RIDE_TX}';
      UPDATE public.rides SET driver_id = '${DRV1_ID}' WHERE id = '${RIDE_TX}';
      COMMIT;
    `);
    const txAssignedCount = psql(`SELECT count(*) FROM public.notification_outbox WHERE payload->>'ride_id' = '${RIDE_TX}' AND event_type = 'RIDE_ASSIGNED';`);
    assert.equal(txAssignedCount, '3', 'All 3 assignments including two in same TX must be enqueued without event_key collision');

    // -------------------------------------------------------------------------
    // TEST 3: Outbox security, SKIP LOCKED concurrency, Lease 120s & lock_token
    // -------------------------------------------------------------------------
    console.log('3. Testing outbox security, SKIP LOCKED concurrency, 120s lease & lock_token...');
    expectFail(
      () => psqlAsRole('authenticated', claimsOp, `SELECT * FROM public.claim_notification_outbox_batch(10);`),
      /permission denied|42501/i,
      'Block authenticated from claim_notification_outbox_batch'
    );
    expectFail(
      () => psqlAsRole('anon', claimsAnon, `SELECT * FROM public.notification_outbox;`),
      /permission denied/i,
      'Block anon from notification_outbox'
    );

    // Clear outbox and insert 2 deterministic PENDING events for concurrency test
    psql(`TRUNCATE public.notification_outbox;`);
    psql(`
      INSERT INTO public.notification_outbox (event_key, target_profile_id, event_type, payload) VALUES
        ('conc-1', '${DRV1_PROF}', 'RIDE_ASSIGNED', '{"ride_id":"r1"}'::jsonb),
        ('conc-2', '${DRV2_PROF}', 'RIDE_ASSIGNED', '{"ride_id":"r2"}'::jsonb);
    `);

    const lockA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const lockB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const [resA, resB] = await Promise.all([
      psqlAsRoleAsync('service_role', claimsSvc, `SELECT event_key FROM public.claim_notification_outbox_batch(1, '${lockA}'::uuid);`),
      psqlAsRoleAsync('service_role', claimsSvc, `SELECT event_key FROM public.claim_notification_outbox_batch(1, '${lockB}'::uuid);`),
    ]);
    assert.ok(resA !== resB, `Concurrent workers claimed same row: ${resA} vs ${resB}`);
    assert.deepEqual([resA, resB].sort(), ['conc-1', 'conc-2']);

    // Stale/wrong lock_token cannot overwrite active claim
    const conc1Id = psql(`SELECT id FROM public.notification_outbox WHERE event_key = 'conc-1';`);
    const staleMark = JSON.parse(psqlAsRole('service_role', claimsSvc,
      `SELECT public.mark_notification_outbox_result('${conc1Id}'::uuid, '99999999-9999-4999-8999-999999999999'::uuid, true, NULL);`
    ));
    assert.equal(staleMark.updated, false);
    assert.equal(staleMark.reason, 'STALE_OR_MISSING_LOCK');

    // Simulate worker crash: expire locked_at (> 120s) on conc-1
    psql(`UPDATE public.notification_outbox SET locked_at = now() - INTERVAL '125 seconds' WHERE id = '${conc1Id}';`);
    const lockC = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const reclaimed = psqlAsRole('service_role', claimsSvc,
      `SELECT event_key || '|' || lock_token::text FROM public.claim_notification_outbox_batch(10, '${lockC}'::uuid);`
    );
    assert.equal(reclaimed, `conc-1|${lockC}`);

    // Old lock cannot mark after lease recovery
    const oldLockMark = JSON.parse(psqlAsRole('service_role', claimsSvc,
      `SELECT public.mark_notification_outbox_result('${conc1Id}'::uuid, '${lockA}'::uuid, true, NULL);`
    ));
    assert.equal(oldLockMark.updated, false);

    // New lock marks SENT cleanly
    const newLockMark = JSON.parse(psqlAsRole('service_role', claimsSvc,
      `SELECT public.mark_notification_outbox_result('${conc1Id}'::uuid, '${lockC}'::uuid, true, NULL);`
    ));
    assert.equal(newLockMark.updated, true);
    assert.equal(newLockMark.delivery_status, 'SENT');

    // Abandoned PROCESSING at max_attempts moves to DEAD_LETTER on claim sweep
    psql(`
      INSERT INTO public.notification_outbox (event_key, target_profile_id, event_type, payload, delivery_status, attempt_count, max_attempts, locked_at, lock_token)
      VALUES ('dead-1', '${DRV1_PROF}', 'RIDE_ASSIGNED', '{}'::jsonb, 'PROCESSING', 5, 5, now() - INTERVAL '130 seconds', '${lockA}'::uuid);
    `);
    psqlAsRole('service_role', claimsSvc, `SELECT count(*) FROM public.claim_notification_outbox_batch(10, '${lockC}'::uuid);`);
    assert.equal(psql(`SELECT delivery_status FROM public.notification_outbox WHERE event_key = 'dead-1';`), 'DEAD_LETTER');

    // -------------------------------------------------------------------------
    // TEST 4: Rollback verification on DB_RB
    // -------------------------------------------------------------------------
    console.log('4. Testing rollback on DB_RB...');
    psql(fs.readFileSync(RB_BLOQUE_E, 'utf8'), DB_RB);
    const rbTables = psql(`SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tablename IN ('user_device_tokens', 'notification_outbox');`, DB_RB);
    const rbFuncs = psql(`SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname IN ('register_device_token_atomic', 'deactivate_device_token_atomic', 'claim_notification_outbox_batch', 'mark_notification_outbox_result', 'fn_enqueue_ride_fcm_outbox');`, DB_RB);
    const rbSeq = psql(`SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = 'notification_outbox_event_seq';`, DB_RB);
    assert.equal(rbTables, '0');
    assert.equal(rbFuncs, '0');
    assert.equal(rbSeq, '0');

    console.log('F03_BLOQUE_E_PG17_ALL_PASS');
  } finally {
    try { runDocker(['rm', '-f', CONTAINER]); } catch {}
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
