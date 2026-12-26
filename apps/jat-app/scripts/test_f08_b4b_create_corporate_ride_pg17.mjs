import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');

const MIG_B4B_1 = path.join(APP_DIR, 'supabase', 'migrations', '20261226000001_f08_b4b_quotation_acceptance_and_reservations.sql');
const MIG_B4B_2 = path.join(APP_DIR, 'supabase', 'migrations', '20261226000002_f08_b4b_fix_create_corporate_ride_rpc.sql');
const RB_B4B_2 = path.join(APP_DIR, 'supabase', 'migrations', 'rollback', '20261226000002_f08_b4b_fix_create_corporate_ride_rpc_rollback.sql');

const CONTAINER = 'jatapp_f08_b4b_fix_pg17';
const DB = 'jatapp_f08_b4b_fix_db';
const DB_RB = 'jatapp_f08_b4b_fix_db_rb';
const PASS = 'pg17_f08_b4b_fix_local';

function runDocker(args) {
  return execFileSync('docker', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
}

function psql(sql, dbName = DB) {
  return execFileSync(
    'docker',
    ['exec', '-i', CONTAINER, 'psql', '-U', 'postgres', '-d', dbName, '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1'],
    { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }
  ).trim();
}

function psqlAs(userId, sql, dbName = DB) {
  return psql(`
    BEGIN;
    DO $$ BEGIN
      PERFORM set_config('request.jwt.claims', '{"sub":"${userId}","role":"authenticated","iat":1766700000,"session_id":"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"}', true);
    END $$;
    SET LOCAL ROLE authenticated;
    ${sql}
    COMMIT;
  `, dbName);
}

function expectFail(fn, expectedSubstring) {
  let failed = false;
  try {
    fn();
  } catch (err) {
    failed = true;
    const msg = String(err.stderr || err.message || '');
    if (expectedSubstring) {
      assert.ok(msg.includes(expectedSubstring), `Expected "${expectedSubstring}", got: ${msg}`);
    }
  }
  assert.ok(failed, `Expected failure (${expectedSubstring}) but succeeded`);
}

function bootstrapDb(dbName) {
  psql(`
    CREATE EXTENSION IF NOT EXISTS pgcrypto;
    CREATE SCHEMA IF NOT EXISTS auth;
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
    END $$;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    GRANT USAGE ON SCHEMA auth TO postgres, service_role;

    CREATE TABLE auth.users (id UUID PRIMARY KEY, email TEXT);
    CREATE OR REPLACE FUNCTION auth.uid() RETURNS UUID LANGUAGE sql STABLE AS $$
      SELECT NULLIF(current_setting('request.jwt.claims', true)::jsonb ->> 'sub', '')::uuid;
    $$;
    CREATE OR REPLACE FUNCTION auth.role() RETURNS TEXT LANGUAGE sql STABLE AS $$
      SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true)::jsonb ->> 'role', ''), 'anon');
    $$;

    CREATE TABLE public.profiles (
      id UUID PRIMARY KEY REFERENCES auth.users(id),
      full_name TEXT NOT NULL DEFAULT 'User',
      role TEXT NOT NULL DEFAULT 'CLIENT_USER',
      is_active BOOLEAN NOT NULL DEFAULT TRUE
    );
    CREATE OR REPLACE FUNCTION public.is_active_account() RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
      SELECT COALESCE((SELECT is_active FROM public.profiles WHERE id = auth.uid()), FALSE);
    $$;
    CREATE OR REPLACE FUNCTION public.get_user_role() RETURNS TEXT LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
      SELECT role FROM public.profiles WHERE id = auth.uid();
    $$;
    CREATE OR REPLACE FUNCTION public.has_permission(p_perm TEXT) RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
      SELECT public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR');
    $$;

    CREATE TABLE public.companies (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      parent_company_id UUID REFERENCES public.companies(id),
      business_name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      favorite_drivers_enabled BOOLEAN NOT NULL DEFAULT TRUE
    );
    CREATE TABLE public.customers (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id UUID REFERENCES public.companies(id),
      full_name TEXT NOT NULL
    );
    CREATE TABLE public.company_users (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      profile_id UUID NOT NULL REFERENCES public.profiles(id),
      company_id UUID NOT NULL REFERENCES public.companies(id),
      root_company_id UUID NOT NULL REFERENCES public.companies(id),
      corporate_role TEXT NOT NULL,
      customer_id UUID REFERENCES public.customers(id),
      is_active BOOLEAN NOT NULL DEFAULT TRUE
    );
    CREATE TABLE public.company_user_branches (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      company_user_id UUID NOT NULL REFERENCES public.company_users(id),
      branch_company_id UUID NOT NULL REFERENCES public.companies(id),
      status TEXT NOT NULL DEFAULT 'ACTIVE'
    );
    CREATE TABLE public.drivers (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      profile_id UUID REFERENCES public.profiles(id),
      movil_number INT NOT NULL UNIQUE,
      vehicle_type VARCHAR NOT NULL DEFAULT 'Moto',
      vehicle_plate VARCHAR NOT NULL DEFAULT 'ABC-123',
      zone VARCHAR NOT NULL DEFAULT 'Centro',
      status VARCHAR NOT NULL DEFAULT 'available',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE public.company_favorite_drivers (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id UUID NOT NULL REFERENCES public.companies(id),
      driver_id UUID NOT NULL REFERENCES public.drivers(id),
      is_active BOOLEAN NOT NULL DEFAULT TRUE
    );
    CREATE TABLE public.rides (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      ride_code VARCHAR(50) UNIQUE NOT NULL,
      company_id UUID REFERENCES public.companies(id),
      root_company_id_snapshot UUID,
      customer_id UUID REFERENCES public.customers(id),
      requester_company VARCHAR(255) NOT NULL DEFAULT 'Corp',
      requester_person VARCHAR(255) NOT NULL DEFAULT 'User',
      pickup_address TEXT NOT NULL DEFAULT 'A',
      destination_address TEXT NOT NULL DEFAULT 'B',
      cargo_description TEXT,
      initial_fare NUMERIC(10,2) NOT NULL DEFAULT 0.00,
      wait_time_minutes INT DEFAULT 0,
      wait_time_cost NUMERIC(10,2) DEFAULT 0.00,
      surcharge_amount NUMERIC(10,2) DEFAULT 0.00,
      surcharge_status VARCHAR(30) DEFAULT 'none',
      total_fare NUMERIC(10,2) NOT NULL DEFAULT 0.00,
      fare_status VARCHAR(30) NOT NULL DEFAULT 'confirmed' CHECK (fare_status IN ('confirmed', 'pending_confirmation')),
      fare_confirmed_by UUID,
      fare_confirmed_at TIMESTAMPTZ,
      status VARCHAR(50) NOT NULL DEFAULT 'pending',
      priority VARCHAR(50) NOT NULL DEFAULT 'high',
      driver_id UUID REFERENCES public.drivers(id),
      payment_method VARCHAR(50) DEFAULT 'Efectivo',
      observations TEXT,
      is_settled BOOLEAN NOT NULL DEFAULT FALSE,
      settlement_id UUID,
      created_by UUID,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE public.ride_timeline (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      ride_id UUID NOT NULL REFERENCES public.rides(id) ON DELETE CASCADE,
      status_from VARCHAR(50),
      status_to VARCHAR(50) NOT NULL,
      event_title VARCHAR(255) NOT NULL,
      event_description TEXT,
      actor_id UUID,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE public.ride_reassignments (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      ride_id UUID NOT NULL REFERENCES public.rides(id) ON DELETE CASCADE,
      previous_driver_id UUID,
      new_driver_id UUID,
      reason_category VARCHAR(100),
      reason_detail TEXT,
      reassigned_by UUID,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE public.company_destinations (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id UUID NOT NULL REFERENCES public.companies(id),
      label VARCHAR(200) NOT NULL,
      origin_address TEXT,
      destination_address TEXT NOT NULL,
      base_fare NUMERIC(10,2) NOT NULL,
      is_active BOOLEAN NOT NULL DEFAULT TRUE
    );

    -- Stubs equivalentes a _resolve_effective_company_contract_internal y resolve_effective_corporate_fare
    CREATE OR REPLACE FUNCTION public._resolve_effective_company_contract_internal(p_company_id UUID, p_today DATE, p_depth INT DEFAULT 0)
    RETURNS TABLE (ticket_allowed BOOLEAN, block_reason VARCHAR) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
      SELECT (c.business_name NOT LIKE '%NoTicket%'), CASE WHEN c.business_name LIKE '%NoTicket%' THEN 'NO_CONTRACT'::varchar ELSE NULL::varchar END
      FROM public.companies c WHERE c.id = p_company_id;
    $$;

    CREATE OR REPLACE FUNCTION public.resolve_effective_corporate_fare(p_company_id UUID, p_pickup_address TEXT, p_destination_address TEXT, p_destination_id UUID DEFAULT NULL)
    RETURNS TABLE (
      matched BOOLEAN, tariff_source VARCHAR(20), destination_id UUID, destination_label VARCHAR(200),
      base_fare NUMERIC(10,2), fare_status VARCHAR(30), canonical_origin_address TEXT, canonical_destination_address TEXT
    ) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    DECLARE v_d RECORD;
    BEGIN
      SELECT d.id, d.label, d.base_fare, d.origin_address, d.destination_address INTO v_d
      FROM public.company_destinations d
      WHERE d.company_id = p_company_id AND d.is_active = TRUE
        AND ((p_destination_id IS NOT NULL AND d.id = p_destination_id) OR (lower(trim(d.destination_address)) = lower(trim(p_destination_address)) AND lower(trim(COALESCE(d.origin_address, ''))) = lower(trim(p_pickup_address))))
      LIMIT 1;
      IF FOUND THEN
        RETURN QUERY SELECT TRUE, 'OWN'::varchar(20), v_d.id, v_d.label, v_d.base_fare, 'confirmed'::varchar(30), v_d.origin_address, v_d.destination_address;
      ELSE
        RETURN QUERY SELECT FALSE, 'NONE'::varchar(20), NULL::uuid, NULL::varchar(200), 0.00::numeric(10,2), 'pending_confirmation'::varchar(30), NULL::text, NULL::text;
      END IF;
    END;
    $$;

    -- Firma antigua de 5 argumentos para probar migracion y rollback
    CREATE OR REPLACE FUNCTION public.create_corporate_ride_atomic(
      p_company_id UUID, p_pickup_address TEXT, p_destination_address TEXT, p_observations TEXT DEFAULT NULL, p_cargo_description TEXT DEFAULT NULL
    ) RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
    BEGIN RETURN gen_random_uuid(); END;
    $$;
  `, dbName);
}

async function main() {
  try { runDocker(['rm', '-f', CONTAINER]); } catch {}
  runDocker(['run', '-d', '--name', CONTAINER, '-e', `POSTGRES_PASSWORD=${PASS}`, 'postgres:17']);
  for (let i = 0; i < 30; i++) {
    try { runDocker(['exec', CONTAINER, 'pg_isready', '-U', 'postgres']); break; }
    catch { await new Promise((r) => setTimeout(r, 500)); }
  }
  runDocker(['exec', CONTAINER, 'psql', '-U', 'postgres', '-c', `CREATE DATABASE ${DB};`]);
  runDocker(['exec', CONTAINER, 'psql', '-U', 'postgres', '-c', `CREATE DATABASE ${DB_RB};`]);

  bootstrapDb(DB);
  bootstrapDb(DB_RB);

  const mig1 = fs.readFileSync(MIG_B4B_1, 'utf8');
  const mig2 = fs.readFileSync(MIG_B4B_2, 'utf8');
  const rb2 = fs.readFileSync(RB_B4B_2, 'utf8');

  psql(mig1, DB);
  psql(mig2, DB);

  // Rollback test en DB_RB
  psql(mig1, DB_RB);
  psql(mig2, DB_RB);
  psql(rb2, DB_RB);
  const rbSig = psql(`SELECT pg_get_function_identity_arguments(oid) FROM pg_proc WHERE proname='create_corporate_ride_atomic' AND pronamespace='public'::regnamespace;`, DB_RB);
  assert.equal(rbSig, 'p_company_id uuid, p_pickup_address text, p_destination_address text, p_observations text, p_cargo_description text');
  assert.equal(psql(`SELECT (to_regclass('public.ride_quotes') IS NOT NULL)::text;`, DB_RB), 'true');

  // Verificar unica funcion en DB (sin sobrecarga ambigua)
  assert.equal(psql(`SELECT COUNT(*) FROM pg_proc WHERE proname='create_corporate_ride_atomic' AND pronamespace='public'::regnamespace;`), '1');

  const OP = '10000000-0000-0000-0000-000000000001';
  const REQ_OK = '20000000-0000-0000-0000-000000000001';
  const REQ_NOTICKET = '20000000-0000-0000-0000-000000000002';
  const COMP_OK = '40000000-0000-0000-0000-000000000001';
  const COMP_NO_TKT = '40000000-0000-0000-0000-000000000002';
  const CUST_1 = '50000000-0000-0000-0000-000000000001';
  const CUST_2 = '50000000-0000-0000-0000-000000000002';
  const DRV_USR = '30000000-0000-0000-0000-000000000001';
  const DRV_1 = '60000000-0000-0000-0000-000000000001';

  psql(`
    INSERT INTO auth.users VALUES ('${OP}', 'op@jat.test'), ('${REQ_OK}', 'req1@corp.test'), ('${REQ_NOTICKET}', 'req2@corp.test'), ('${DRV_USR}', 'drv@jat.test');
    INSERT INTO public.profiles VALUES ('${OP}', 'Operador', 'OPERATOR', TRUE), ('${REQ_OK}', 'Juan Perez', 'CLIENT_USER', TRUE), ('${REQ_NOTICKET}', 'Maria', 'CLIENT_USER', TRUE), ('${DRV_USR}', 'Moto 1', 'DRIVER', TRUE);
    INSERT INTO public.companies VALUES ('${COMP_OK}', NULL, 'Corp Ticket OK', 'active', TRUE), ('${COMP_NO_TKT}', NULL, 'Corp NoTicket', 'active', TRUE);
    INSERT INTO public.customers VALUES ('${CUST_1}', '${COMP_OK}', 'Juan'), ('${CUST_2}', '${COMP_NO_TKT}', 'Maria');
    INSERT INTO public.company_users (profile_id, company_id, root_company_id, corporate_role, customer_id) VALUES
      ('${REQ_OK}', '${COMP_OK}', '${COMP_OK}', 'REQUESTER', '${CUST_1}'),
      ('${REQ_NOTICKET}', '${COMP_NO_TKT}', '${COMP_NO_TKT}', 'REQUESTER', '${CUST_2}');
    INSERT INTO public.company_destinations (company_id, label, origin_address, destination_address, base_fare) VALUES ('${COMP_OK}', 'Pactada', 'Origen Pactado', 'Destino Pactado', 25.00);
    INSERT INTO public.drivers (id, profile_id, movil_number, status) VALUES ('${DRV_1}', '${DRV_USR}', 50, 'available');
    INSERT INTO public.company_favorite_drivers (company_id, driver_id) VALUES ('${COMP_OK}', '${DRV_1}');
  `);

  // 1. Llamada antigua de 5 argumentos -> fuera de tarifario -> pending_confirmation y 0.00
  const r5 = psqlAs(REQ_OK, `SELECT public.create_corporate_ride_atomic('${COMP_OK}', 'Calle 1', 'Calle 2', 'Obs', 'Sobre')::text;`);
  assert.equal(psql(`SELECT fare_status || '|' || initial_fare::text || '|' || total_fare::text || '|' || payment_method FROM public.rides WHERE id='${r5}';`), 'pending_confirmation|0.00|0.00|Efectivo');

  // 2. Llamada nueva de 8 args: Contractual con Ticket elegible
  const rContract = psqlAs(REQ_OK, `SELECT public.create_corporate_ride_atomic('${COMP_OK}', 'Origen Pactado', 'Destino Pactado', 'Obs', 'Caja', NULL, 'Ticket', 'Juan Perez')::text;`);
  assert.equal(psql(`SELECT fare_status || '|' || initial_fare::text || '|' || total_fare::text || '|' || payment_method || '|' || (fare_confirmed_by IS NOT NULL)::text FROM public.rides WHERE id='${rContract}';`), 'confirmed|25.00|25.00|Ticket|true');

  // 3. QR & Ticket no elegible & método inválido
  const rQr = psqlAs(REQ_OK, `SELECT public.create_corporate_ride_atomic('${COMP_OK}', 'X', 'Y', 'Obs', 'Doc', NULL, 'QR', NULL)::text;`);
  assert.equal(psql(`SELECT fare_status || '|' || payment_method FROM public.rides WHERE id='${rQr}';`), 'pending_confirmation|QR');
  expectFail(() => psqlAs(REQ_NOTICKET, `SELECT public.create_corporate_ride_atomic('${COMP_NO_TKT}', 'X', 'Y', 'Obs', 'Doc', NULL, 'Ticket', NULL);`), 'TICKET_NOT_ALLOWED');
  expectFail(() => psqlAs(REQ_OK, `SELECT public.create_corporate_ride_atomic('${COMP_OK}', 'X', 'Y', 'Obs', 'Doc', NULL, 'Bitcoin', NULL);`), 'INVALID_PAYMENT_METHOD');

  // 4. Flujo completo Bloque 4B sobre rQr (favorito -> cotizar -> aceptar -> asignacion automatica)
  const fav = JSON.parse(psqlAs(REQ_OK, `SELECT public.assign_corporate_favorite_driver_atomic('${rQr}', '${DRV_1}')::text;`));
  assert.equal(fav.reserved, true);
  const q = JSON.parse(psqlAs(OP, `SELECT public.quote_ride_fare_atomic('${rQr}', 48.00, 10)::text;`));
  assert.equal(q.success, true);
  const acc = JSON.parse(psqlAs(REQ_OK, `SELECT public.respond_corporate_ride_quote_atomic('${rQr}', '${q.quote_id}', 'ACCEPT')::text;`));
  assert.equal(acc.success, true);
  assert.equal(acc.ride_status, 'assigned');
  assert.equal(acc.driver_id, DRV_1);

  console.log('F08_B4B_CREATE_CORP_RPC_PG17_ALL_PASS');
}

main()
  .catch((err) => { console.error(err); process.exitCode = 1; })
  .finally(() => { try { runDocker(['rm', '-f', CONTAINER]); } catch {} });
