import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');

const MIG_20261202 = path.join(APP_DIR, 'supabase', 'migrations', '20261202000001_rbac_users_lifecycle_hardening.sql');
const MIG_20261125 = path.join(APP_DIR, 'supabase', 'migrations', '20261125000002_canonical_contracts_and_tariffs_resolution.sql');
const MIG_20261210 = path.join(APP_DIR, 'supabase', 'migrations', '20261210000002_block1_identity_hardening.sql');
const MIG_BLOQUE_B = path.join(APP_DIR, 'supabase', 'migrations', '20261215000002_f03_b_rpc_authorization_hardening.sql');
const MIG_BLOQUE_F = path.join(APP_DIR, 'supabase', 'migrations', '20261215000007_f03_f_driver_support_rpcs.sql');
const RB_BLOQUE_F = path.join(APP_DIR, 'supabase', 'migrations', 'rollback', '20261215000007_f03_f_driver_support_rpcs_rollback.sql');

const CONTAINER = 'jatapp_f03_f_pg17';
const DB = 'jatapp_f03_f_db';
const DB_RB = 'jatapp_f03_f_db_rb';
const PASS = 'pg17_f03_f_local';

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
    ROLLBACK;
  `, dbName);
  const lines = out.split(/\r?\n/);
  return lines.slice(3, -1).join('\n').trim();
}

function expectFailure(fn, pattern, label) {
  let failed = false;
  let errText = '';
  try {
    fn();
  } catch (err) {
    failed = true;
    errText = `${err.message || ''}\n${err.stderr || ''}`;
  }
  assert.equal(failed, true, `${label}: expected failure but succeeded`);
  if (pattern) {
    assert.match(errText, pattern, `${label}: unexpected error: ${errText}`);
  }
}

function setupContainer() {
  try { runDocker(['rm', '-f', CONTAINER]); } catch {}
  runDocker(['run', '-d', '--name', CONTAINER, '-e', `POSTGRES_PASSWORD=${PASS}`, '-e', `POSTGRES_DB=${DB}`, 'postgres:17-alpine']);
  for (let i = 0; i < 40; i++) {
    try {
      runDocker(['exec', CONTAINER, 'pg_isready', '-U', 'postgres', '-d', DB]);
      psql('SELECT 1;', DB);
      break;
    } catch {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400);
    }
  }
  psql(`CREATE DATABASE ${DB_RB};`, DB);
}

function bootstrapSchema(dbName) {
  psql(`
    CREATE EXTENSION IF NOT EXISTS pgcrypto;
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE SCHEMA IF NOT EXISTS extensions;

    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
    END $$;

    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

    CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT NULLIF(NULLIF(current_setting('request.jwt.claims', true), '')::jsonb->>'sub', '')::uuid;
    $$;
    CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
      SELECT COALESCE(NULLIF(NULLIF(current_setting('request.jwt.claims', true), '')::jsonb->>'role', ''), current_user::text);
    $$;
    CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
      SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb);
    $$;

    CREATE TABLE auth.users (id uuid PRIMARY KEY, email text);
    CREATE TABLE public.profiles (
      id uuid PRIMARY KEY,
      full_name text NOT NULL,
      role text NOT NULL DEFAULT 'CLIENT_USER',
      is_active boolean NOT NULL DEFAULT true,
      must_change_password boolean NOT NULL DEFAULT false,
      token_valid_after timestamptz,
      phone text,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.drivers (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      profile_id uuid REFERENCES public.profiles(id),
      movil_number int NOT NULL,
      status text NOT NULL DEFAULT 'available',
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.companies (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      parent_company_id uuid REFERENCES public.companies(id),
      business_name text NOT NULL,
      status text NOT NULL DEFAULT 'active',
      uses_ticket_contract boolean NOT NULL DEFAULT false,
      is_active boolean NOT NULL DEFAULT true
    );
    CREATE TABLE public.company_contracts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES public.companies(id),
      contract_number varchar(100) NOT NULL DEFAULT 'CTR-001',
      status varchar(30) NOT NULL DEFAULT 'active',
      start_date date NOT NULL DEFAULT CURRENT_DATE - 30,
      end_date date NOT NULL DEFAULT CURRENT_DATE + 30,
      auto_renew boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now()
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
    CREATE TABLE public.rides (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      ride_code varchar(50) NOT NULL DEFAULT 'JAT-0001',
      company_id uuid REFERENCES public.companies(id),
      root_company_id_snapshot uuid REFERENCES public.companies(id),
      customer_id uuid REFERENCES public.customers(id),
      driver_id uuid REFERENCES public.drivers(id),
      total_fare numeric(10,2) NOT NULL DEFAULT 20.00,
      status varchar(50) NOT NULL DEFAULT 'pending',
      payment_method varchar(50) NOT NULL DEFAULT 'Efectivo',
      surcharge_status varchar(30),
      is_settled boolean NOT NULL DEFAULT false,
      settlement_id uuid,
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
    CREATE TABLE public.driver_settlements (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      driver_id uuid NOT NULL REFERENCES public.drivers(id),
      cutoff_at timestamptz,
      period_start timestamptz,
      period_end timestamptz,
      total_rides int NOT NULL,
      gross_amount numeric(12,2) NOT NULL,
      central_commission_pct numeric(5,2),
      central_commission_amount numeric(12,2),
      driver_payout_amount numeric(12,2),
      driver_commission_pct numeric(5,2),
      driver_base_share numeric(12,2),
      cash_collected numeric(12,2),
      qr_collected numeric(12,2),
      ticket_collected numeric(12,2),
      bonus_amount numeric(12,2) DEFAULT 0,
      discount_amount numeric(12,2) DEFAULT 0,
      discount_reason text,
      final_net_balance numeric(12,2),
      result_type text,
      settlement_status text,
      payment_status text,
      created_by uuid,
      settled_by uuid,
      idempotency_key text,
      request_fingerprint text,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.driver_settlement_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      settlement_id uuid NOT NULL REFERENCES public.driver_settlements(id),
      ride_id uuid NOT NULL REFERENCES public.rides(id),
      fare_amount_snapshot numeric(10,2),
      driver_pct_snapshot numeric(5,2),
      driver_share_snapshot numeric(10,2),
      payment_method_snapshot text,
      ticket_id uuid,
      ride_created_at timestamptz,
      is_voided boolean NOT NULL DEFAULT false
    );
    CREATE TABLE public.corporate_tickets (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      ride_id uuid NOT NULL REFERENCES public.rides(id),
      driver_id uuid,
      amount numeric(10,2),
      ticket_code text,
      status text NOT NULL DEFAULT 'pending',
      settlement_id uuid,
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now()
    );

    CREATE OR REPLACE FUNCTION public.get_user_role() RETURNS varchar(50) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
      SELECT role::varchar(50) FROM public.profiles WHERE id = auth.uid();
    $$;
    CREATE OR REPLACE FUNCTION public.is_active_account() RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    DECLARE
      v_active boolean;
      v_cutoff timestamptz;
      v_iat bigint;
    BEGIN
      IF auth.uid() IS NULL THEN RETURN FALSE; END IF;
      SELECT is_active, token_valid_after INTO v_active, v_cutoff FROM public.profiles WHERE id = auth.uid();
      IF COALESCE(v_active, FALSE) IS NOT TRUE THEN RETURN FALSE; END IF;
      IF v_cutoff IS NOT NULL THEN
        v_iat := NULLIF(NULLIF(current_setting('request.jwt.claims', true), '')::jsonb->>'iat', '')::bigint;
        IF v_iat IS NULL OR to_timestamp(v_iat) < v_cutoff THEN RETURN FALSE; END IF;
      END IF;
      RETURN TRUE;
    END;
    $$;
    CREATE OR REPLACE FUNCTION public.has_permission(p_perm text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
      SELECT public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR');
    $$;
    CREATE OR REPLACE FUNCTION public.user_has_permission(p_perm text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
      SELECT public.has_permission(p_perm);
    $$;
  `, dbName);

  psql(fs.readFileSync(MIG_20261125, 'utf8'), dbName);
  psql(fs.readFileSync(MIG_20261202, 'utf8'), dbName);
  psql(fs.readFileSync(MIG_20261210, 'utf8'), dbName);
  psql(fs.readFileSync(MIG_BLOQUE_B, 'utf8'), dbName);
  psql(fs.readFileSync(MIG_BLOQUE_F, 'utf8'), dbName);

  psql(`
    INSERT INTO auth.users (id, email) VALUES
      ('10000000-0000-4000-8000-000000000001', 'admin@jat.test'),
      ('10000000-0000-4000-8000-000000000002', 'op@jat.test'),
      ('10000000-0000-4000-8000-000000000003', 'drv1@jat.test'),
      ('10000000-0000-4000-8000-000000000004', 'drv2@jat.test'),
      ('10000000-0000-4000-8000-000000000005', 'inact@jat.test'),
      ('10000000-0000-4000-8000-000000000006', 'client@jat.test'),
      ('10000000-0000-4000-8000-000000000007', 'drv3@jat.test');

    INSERT INTO public.profiles (id, full_name, role, is_active, token_valid_after) VALUES
      ('10000000-0000-4000-8000-000000000001', 'Admin', 'ADMIN', true, NULL),
      ('10000000-0000-4000-8000-000000000002', 'Operador', 'OPERATOR', true, NULL),
      ('10000000-0000-4000-8000-000000000003', 'Driver 1', 'DRIVER', true, to_timestamp(1700000000)),
      ('10000000-0000-4000-8000-000000000004', 'Driver 2', 'DRIVER', true, NULL),
      ('10000000-0000-4000-8000-000000000005', 'Inactivo', 'DRIVER', false, NULL),
      ('10000000-0000-4000-8000-000000000006', 'Cliente', 'CLIENT_USER', true, NULL),
      ('10000000-0000-4000-8000-000000000007', 'Driver 3', 'DRIVER', true, NULL);

    INSERT INTO public.drivers (id, profile_id, movil_number, status) VALUES
      ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000003', 1, 'available'),
      ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000004', 2, 'available'),
      ('20000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000005', 3, 'available'),
      ('20000000-0000-4000-8000-000000000004', '10000000-0000-4000-8000-000000000007', 4, 'available');

    INSERT INTO public.companies (id, business_name, status, uses_ticket_contract, is_active) VALUES
      ('30000000-0000-4000-8000-000000000001', 'Empresa Ticket OK', 'active', true, true),
      ('30000000-0000-4000-8000-000000000002', 'Empresa Sin Ticket', 'active', false, true);

    INSERT INTO public.company_contracts (company_id, status) VALUES
      ('30000000-0000-4000-8000-000000000001', 'active');

    INSERT INTO public.customers (id, uses_ticket_contract, is_active) VALUES
      ('40000000-0000-4000-8000-000000000001', true, true),
      ('40000000-0000-4000-8000-000000000002', false, true);

    INSERT INTO public.rides (id, ride_code, company_id, customer_id, driver_id, total_fare, status, payment_method) VALUES
      ('50000000-0000-4000-8000-000000000001', 'R-ELIG-CO', '30000000-0000-4000-8000-000000000001', NULL, '20000000-0000-4000-8000-000000000001', 11.11, 'completed', 'Ticket'),
      ('50000000-0000-4000-8000-000000000002', 'R-NOELIG-CO', '30000000-0000-4000-8000-000000000002', NULL, '20000000-0000-4000-8000-000000000001', 13.33, 'completed', 'Efectivo'),
      ('50000000-0000-4000-8000-000000000003', 'R-ELIG-CU', NULL, '40000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 17.77, 'completed', 'QR'),
      ('50000000-0000-4000-8000-000000000004', 'R-NOELIG-CU', NULL, '40000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000001', 10.00, 'ontheway', 'Efectivo'),
      ('50000000-0000-4000-8000-000000000005', 'R-DRV2', '30000000-0000-4000-8000-000000000001', NULL, '20000000-0000-4000-8000-000000000002', 50.00, 'completed', 'Efectivo');
  `, dbName);
}

const claimsAdmin = { sub: '10000000-0000-4000-8000-000000000001', role: 'authenticated', iat: 1800000000 };
const claimsOp = { sub: '10000000-0000-4000-8000-000000000002', role: 'authenticated', iat: 1800000000 };
const claimsDrv1 = { sub: '10000000-0000-4000-8000-000000000003', role: 'authenticated', iat: 1800000000 };
const claimsDrv1Revoked = { sub: '10000000-0000-4000-8000-000000000003', role: 'authenticated', iat: 1600000000 };
const claimsDrv2 = { sub: '10000000-0000-4000-8000-000000000004', role: 'authenticated', iat: 1800000000 };
const claimsInact = { sub: '10000000-0000-4000-8000-000000000005', role: 'authenticated', iat: 1800000000 };
const claimsClient = { sub: '10000000-0000-4000-8000-000000000006', role: 'authenticated', iat: 1800000000 };
const claimsDrv3Empty = { sub: '10000000-0000-4000-8000-000000000007', role: 'authenticated', iat: 1800000000 };

try {
  setupContainer();
  bootstrapSchema(DB);
  bootstrapSchema(DB_RB);

  // --- 1. check_ride_ticket_eligible ---
  assert.equal(psqlAsRole('authenticated', claimsDrv1, `SELECT public.check_ride_ticket_eligible('50000000-0000-4000-8000-000000000001');`), 't');
  assert.equal(psqlAsRole('authenticated', claimsDrv1, `SELECT public.check_ride_ticket_eligible('50000000-0000-4000-8000-000000000003');`), 't');
  assert.equal(psqlAsRole('authenticated', claimsDrv1, `SELECT public.check_ride_ticket_eligible('50000000-0000-4000-8000-000000000002');`), 'f');
  assert.equal(psqlAsRole('authenticated', claimsDrv1, `SELECT public.check_ride_ticket_eligible('50000000-0000-4000-8000-000000000004');`), 'f');
  assert.equal(psqlAsRole('authenticated', claimsDrv1, `SELECT public.check_ride_ticket_eligible('50000000-0000-4000-8000-999999999999');`), 'f');
  assert.equal(psqlAsRole('authenticated', claimsDrv1, `SELECT public.check_ride_ticket_eligible(NULL);`), 'f');

  // Carrera ajena -> 42501
  expectFailure(() => psqlAsRole('authenticated', claimsDrv1, `SELECT public.check_ride_ticket_eligible('50000000-0000-4000-8000-000000000005');`), /42501|no pertenece/, 'other driver ride');
  // Inactiva, revocado, CLIENT_USER, anon, service_role
  expectFailure(() => psqlAsRole('authenticated', claimsInact, `SELECT public.check_ride_ticket_eligible('50000000-0000-4000-8000-000000000001');`), /42501|inactiva/, 'inactive account');
  expectFailure(() => psqlAsRole('authenticated', claimsDrv1Revoked, `SELECT public.check_ride_ticket_eligible('50000000-0000-4000-8000-000000000001');`), /42501|inactiva|revocada/, 'revoked jwt');
  expectFailure(() => psqlAsRole('authenticated', claimsClient, `SELECT public.check_ride_ticket_eligible('50000000-0000-4000-8000-000000000001');`), /42501|no autorizado/, 'client_user');
  expectFailure(() => psqlAsRole('anon', null, `SELECT public.check_ride_ticket_eligible('50000000-0000-4000-8000-000000000001');`), /permission denied/, 'anon');
  expectFailure(() => psqlAsRole('service_role', { role: 'service_role' }, `SELECT public.check_ride_ticket_eligible('50000000-0000-4000-8000-000000000001');`), /permission denied/, 'service_role');
  // OPERATOR y ADMIN permitidos
  assert.equal(psqlAsRole('authenticated', claimsOp, `SELECT public.check_ride_ticket_eligible('50000000-0000-4000-8000-000000000001');`), 't');
  assert.equal(psqlAsRole('authenticated', claimsAdmin, `SELECT public.check_ride_ticket_eligible('50000000-0000-4000-8000-000000000002');`), 'f');

  // --- 2. get_driver_cash_summary & 1:1 parity with create_driver_settlement_atomic ---
  // Driver 1 completed rides: 11.11 (Ticket -> 8.89), 13.33 (Efectivo -> 10.66), 17.77 (QR -> 14.22)
  // gross = 42.21, driver_share_80 = 8.89 + 10.66 + 14.22 = 33.77, central_share_20 = 8.44
  // cash = 13.33, qr = 17.77, ticket = 11.11, net_balance = 33.77 - 13.33 - 17.77 = 2.67 (motojat_paga)
  const sumDrv1 = JSON.parse(psqlAsRole('authenticated', claimsDrv1, `SELECT public.get_driver_cash_summary('today', true)::text;`));
  assert.equal(sumDrv1.total_rides, 3);
  assert.equal(sumDrv1.gross_amount, 42.21);
  assert.equal(sumDrv1.driver_share_80, 33.77);
  assert.equal(sumDrv1.central_share_20, 8.44);
  assert.equal(sumDrv1.cash_amount, 13.33);
  assert.equal(sumDrv1.qr_amount, 17.77);
  assert.equal(sumDrv1.ticket_amount, 11.11);
  assert.equal(sumDrv1.ticket_pending_amount, 11.11);
  assert.equal(sumDrv1.ticket_settled_amount, 0);
  assert.equal(sumDrv1.net_balance, 2.67);
  assert.equal(sumDrv1.result_type, 'motojat_paga');

  // Compare against real create_driver_settlement_atomic inside transaction & test p_only_pending = true vs false
  const settledCheck = psql(`
    BEGIN;
    SELECT set_config('request.jwt.claims', '${JSON.stringify(claimsDrv1)}', true);
    SET LOCAL ROLE authenticated;
    SELECT public.get_driver_cash_summary('all', true)::text;
    RESET ROLE;
    SELECT set_config('request.jwt.claims', '${JSON.stringify(claimsAdmin)}', true);
    SET LOCAL ROLE authenticated;
    SELECT public.create_driver_settlement_atomic(
      '20000000-0000-4000-8000-000000000001'::uuid,
      NOW() + INTERVAL '1 minute',
      80.00, 0.00, 0.00, NULL::text, 'closed'::varchar, 'idem_f03_f_1'::text
    );
    RESET ROLE;
    SELECT row_to_json(ds)::text FROM public.driver_settlements ds WHERE idempotency_key = 'idem_f03_f_1';
    SELECT set_config('request.jwt.claims', '${JSON.stringify(claimsDrv1)}', true);
    SET LOCAL ROLE authenticated;
    SELECT public.get_driver_cash_summary('all', true)::text;
    SELECT public.get_driver_cash_summary('all', false)::text;
    ROLLBACK;
  `);
  const jsonLines = settledCheck.split(/\r?\n/).filter((l) => l.includes('"gross_amount"'));
  const preJson = JSON.parse(jsonLines[0]);
  const dsRow = JSON.parse(jsonLines[1]);
  const afterPending = JSON.parse(jsonLines[2]);
  const afterAll = JSON.parse(jsonLines[3]);

  assert.equal(preJson.gross_amount, Number(dsRow.gross_amount));
  assert.equal(preJson.driver_share_80, Number(dsRow.driver_base_share));
  assert.equal(preJson.central_share_20, Number(dsRow.central_commission_amount));
  assert.equal(preJson.cash_amount, Number(dsRow.cash_collected));
  assert.equal(preJson.qr_amount, Number(dsRow.qr_collected));
  assert.equal(preJson.ticket_amount, Number(dsRow.ticket_collected));
  assert.equal(preJson.net_balance, Number(dsRow.final_net_balance));
  assert.equal(preJson.result_type, dsRow.result_type);

  assert.equal(afterPending.total_rides, 0);
  assert.equal(afterPending.gross_amount, 0);
  assert.equal(afterAll.total_rides, 3);
  assert.equal(afterAll.ticket_pending_amount, 0);
  assert.equal(afterAll.ticket_settled_amount, 11.11);

  // Driver 2 aislamiento (solo ve su carrera de 50.00)
  const sumDrv2 = JSON.parse(psqlAsRole('authenticated', claimsDrv2, `SELECT public.get_driver_cash_summary('month', false)::text;`));
  assert.equal(sumDrv2.total_rides, 1);
  assert.equal(sumDrv2.gross_amount, 50);
  assert.equal(sumDrv2.driver_share_80, 40);

  // Driver 3 sin movimientos
  const sumDrv3 = JSON.parse(psqlAsRole('authenticated', claimsDrv3Empty, `SELECT public.get_driver_cash_summary('week', false)::text;`));
  assert.equal(sumDrv3.total_rides, 0);
  assert.equal(sumDrv3.result_type, 'conciliado');

  // --- 2B. Pruebas exhaustivas de semana operativa (13 casos) + redondeo 80/20 + Ticket sync ---
  // Limites reales de la semana operativa actual en America/La_Paz
  const weekBoundsJson = JSON.parse(psql(`
    WITH ref AS (SELECT (NOW() AT TIME ZONE 'America/La_Paz') AS local_now),
    bounds AS (
      SELECT
        CASE WHEN EXTRACT(ISODOW FROM local_now) = 7
          THEN (date_trunc('day', local_now) - INTERVAL '6 days') AT TIME ZONE 'America/La_Paz'
          ELSE (date_trunc('week', local_now)) AT TIME ZONE 'America/La_Paz'
        END AS start_at,
        CASE WHEN EXTRACT(ISODOW FROM local_now) = 7
          THEN (date_trunc('day', local_now)) AT TIME ZONE 'America/La_Paz'
          ELSE (date_trunc('week', local_now) + INTERVAL '6 days') AT TIME ZONE 'America/La_Paz'
        END AS end_at
      FROM ref
    )
    SELECT json_build_object('start_at', start_at, 'end_at', end_at)::text FROM bounds;
  `));
  const wkStart = weekBoundsJson.start_at;
  const wkEnd = weekBoundsJson.end_at;

  // Insertar carreras con timestamps exactos de borde para Driver 3 dentro de transacción ROLLBACK
  const weekTestOut = psql(`
    BEGIN;
    -- 1. Inmediatamente anterior al inicio (-1 microsecond): EXCLUIDO
    INSERT INTO public.rides (driver_id, total_fare, status, payment_method, created_at)
    VALUES ('20000000-0000-4000-8000-000000000004', 10.00, 'completed', 'Efectivo', '${wkStart}'::timestamptz - INTERVAL '1 microsecond');
    -- 2. Exactamente en el inicio (Lunes 00:00:00-04 = 04:00:00 UTC): INCLUIDO
    INSERT INTO public.rides (driver_id, total_fare, status, payment_method, created_at)
    VALUES ('20000000-0000-4000-8000-000000000004', 10.01, 'completed', 'Efectivo', '${wkStart}'::timestamptz);
    -- 3. Martes: INCLUIDO
    INSERT INTO public.rides (driver_id, total_fare, status, payment_method, created_at)
    VALUES ('20000000-0000-4000-8000-000000000004', 10.01, 'completed', 'Efectivo', '${wkStart}'::timestamptz + INTERVAL '1 day 12 hours');
    -- 4. Sabado (1ms antes del fin exclusivo Domingo 00:00-04): INCLUIDO
    INSERT INTO public.rides (driver_id, total_fare, status, payment_method, created_at)
    VALUES ('20000000-0000-4000-8000-000000000004', 10.01, 'completed', 'Efectivo', '${wkEnd}'::timestamptz - INTERVAL '1 millisecond');
    -- 5. Exactamente en el fin exclusivo (Domingo 00:00:00-04): EXCLUIDO
    INSERT INTO public.rides (driver_id, total_fare, status, payment_method, created_at)
    VALUES ('20000000-0000-4000-8000-000000000004', 100.00, 'completed', 'Efectivo', '${wkEnd}'::timestamptz);
    -- 6. Domingo 20:00-04 (= Lunes 00:00 UTC): EXCLUIDO (UTC vs America/La_Paz)
    INSERT INTO public.rides (driver_id, total_fare, status, payment_method, created_at)
    VALUES ('20000000-0000-4000-8000-000000000004', 200.00, 'completed', 'Efectivo', '${wkEnd}'::timestamptz + INTERVAL '20 hours');
    -- 7. Lunes siguiente 00:00-04: EXCLUIDO
    INSERT INTO public.rides (driver_id, total_fare, status, payment_method, created_at)
    VALUES ('20000000-0000-4000-8000-000000000004', 300.00, 'completed', 'Efectivo', '${wkEnd}'::timestamptz + INTERVAL '1 day');

    SELECT set_config('request.jwt.claims', '${JSON.stringify(claimsDrv3Empty)}', true);
    SET LOCAL ROLE authenticated;
    SELECT public.get_driver_cash_summary('week', false)::text;
    RESET ROLE;

    -- Dejar solo las 3 carreras de la semana para comparar 1:1 redondeo 24.03 vs create_driver_settlement_atomic
    DELETE FROM public.rides WHERE driver_id = '20000000-0000-4000-8000-000000000004' AND (created_at < '${wkStart}'::timestamptz OR created_at >= '${wkEnd}'::timestamptz);
    SELECT set_config('request.jwt.claims', '${JSON.stringify(claimsAdmin)}', true);
    SET LOCAL ROLE authenticated;
    SELECT public.create_driver_settlement_atomic(
      '20000000-0000-4000-8000-000000000004'::uuid,
      '${wkEnd}'::timestamptz - INTERVAL '1 millisecond',
      80.00, 0.00, 0.00, NULL::text, 'closed'::varchar, 'idem_wk_round'::text
    );
    RESET ROLE;
    SELECT row_to_json(ds)::text FROM public.driver_settlements ds WHERE idempotency_key = 'idem_wk_round';
    ROLLBACK;
  `);
  const wkJson = weekTestOut.split(/\r?\n/).filter((l) => l.includes('"gross_amount"'));
  const wkSummary = JSON.parse(wkJson[0]);
  const wkSettlement = JSON.parse(wkJson[1]);
  assert.equal(wkSummary.total_rides, 3, 'Only Mon, Tue, Sat must be included');
  assert.equal(wkSummary.gross_amount, 30.03);
  assert.equal(wkSummary.driver_share_80, 24.03, 'Per-ride rounding: 3 * 8.01 = 24.03');
  assert.equal(wkSummary.driver_share_80, Number(wkSettlement.driver_base_share), 'Must match create_driver_settlement_atomic');

  // Validar casos calendario: Domingo retrocede a semana anterior, cambio de mes (2026-12-02) y cambio de año (2026-01-01)
  const calChecks = JSON.parse(psql(`
    WITH cases(name, ref_ts) AS (
      VALUES
        ('sunday_prev_week', '2026-12-20 12:00:00-04'::timestamptz),
        ('month_cross',      '2026-12-02 12:00:00-04'::timestamptz),
        ('year_cross',       '2026-01-01 12:00:00-04'::timestamptz)
    ),
    calc AS (
      SELECT
        name,
        (ref_ts AT TIME ZONE 'America/La_Paz') AS ln
      FROM cases
    ),
    bounds AS (
      SELECT
        name,
        CASE WHEN EXTRACT(ISODOW FROM ln) = 7
          THEN to_char((date_trunc('day', ln) - INTERVAL '6 days'), 'YYYY-MM-DD')
          ELSE to_char(date_trunc('week', ln), 'YYYY-MM-DD')
        END AS start_d,
        CASE WHEN EXTRACT(ISODOW FROM ln) = 7
          THEN to_char(date_trunc('day', ln), 'YYYY-MM-DD')
          ELSE to_char((date_trunc('week', ln) + INTERVAL '6 days'), 'YYYY-MM-DD')
        END AS end_d
      FROM calc
    )
    SELECT json_object_agg(name, json_build_object('start', start_d, 'end', end_d))::text FROM bounds;
  `));
  assert.deepEqual(calChecks.sunday_prev_week, { start: '2026-12-14', end: '2026-12-20' });
  assert.deepEqual(calChecks.month_cross, { start: '2026-11-30', end: '2026-12-06' });
  assert.deepEqual(calChecks.year_cross, { start: '2025-12-29', end: '2026-01-04' });

  // Validar sincronizacion Ticket (rides.is_settled <-> corporate_tickets.status) en misma transaccion
  const ticketSyncOut = psql(`
    BEGIN;
    INSERT INTO public.corporate_tickets (ride_id, driver_id, amount, ticket_code, status)
    VALUES ('50000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 11.11, 'TK-SYNC-1', 'pending');
    SELECT set_config('request.jwt.claims', '${JSON.stringify(claimsAdmin)}', true);
    SET LOCAL ROLE authenticated;
    SELECT public.create_driver_settlement_atomic(
      '20000000-0000-4000-8000-000000000001'::uuid,
      NOW() + INTERVAL '1 minute',
      80.00, 0.00, 0.00, NULL::text, 'closed'::varchar, 'idem_tk_sync'::text
    );
    RESET ROLE;
    SELECT json_build_object(
      'ride_is_settled', r.is_settled,
      'ticket_status', ct.status
    )::text
    FROM public.rides r
    JOIN public.corporate_tickets ct ON ct.ride_id = r.id
    WHERE r.id = '50000000-0000-4000-8000-000000000001';
    ROLLBACK;
  `);
  const tkSyncLine = ticketSyncOut.split(/\r?\n/).find((l) => l.includes('ride_is_settled'));
  assert.deepEqual(JSON.parse(tkSyncLine), { ride_is_settled: true, ticket_status: 'settled' });

  // Seguridad get_driver_cash_summary
  expectFailure(() => psqlAsRole('authenticated', claimsDrv1, `SELECT public.get_driver_cash_summary('invalid_period', false);`), /inválido/, 'invalid period');
  expectFailure(() => psqlAsRole('authenticated', claimsInact, `SELECT public.get_driver_cash_summary('today', false);`), /42501|inactiva/, 'inactive cash summary');
  expectFailure(() => psqlAsRole('authenticated', claimsDrv1Revoked, `SELECT public.get_driver_cash_summary('today', false);`), /42501|revocada/, 'revoked cash summary');
  expectFailure(() => psqlAsRole('authenticated', claimsOp, `SELECT public.get_driver_cash_summary('today', false);`), /42501|conductor/, 'operator cash summary');
  expectFailure(() => psqlAsRole('authenticated', claimsAdmin, `SELECT public.get_driver_cash_summary('today', false);`), /42501|conductor/, 'admin cash summary');
  expectFailure(() => psqlAsRole('authenticated', claimsClient, `SELECT public.get_driver_cash_summary('today', false);`), /42501|conductor/, 'client cash summary');
  expectFailure(() => psqlAsRole('anon', null, `SELECT public.get_driver_cash_summary('today', false);`), /permission denied/, 'anon cash summary');
  expectFailure(() => psqlAsRole('service_role', { role: 'service_role' }, `SELECT public.get_driver_cash_summary('today', false);`), /permission denied/, 'service_role cash summary');

  // --- 3. Rollback validation on DB_RB ---
  psql(fs.readFileSync(RB_BLOQUE_F, 'utf8'), DB_RB);
  const fnCountAfterRb = psql(`
    SELECT count(*) FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN ('check_ride_ticket_eligible', 'get_driver_cash_summary');
  `, DB_RB);
  assert.equal(fnCountAfterRb, '0', 'Rollback must drop both Bloque F functions');

  const existingFnCount = psql(`
    SELECT count(*) FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN ('update_ride_status_atomic', 'create_driver_settlement_atomic');
  `, DB_RB);
  assert.equal(existingFnCount, '2', 'Existing functions must remain intact after rollback');

  console.log('F03_BLOQUE_F_PG17_ALL_PASS');
} finally {
  try { runDocker(['rm', '-f', CONTAINER]); } catch {}
}
