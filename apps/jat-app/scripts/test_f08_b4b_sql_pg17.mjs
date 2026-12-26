import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');

const MIG_B4B = path.join(APP_DIR, 'supabase', 'migrations', '20261226000001_f08_b4b_quotation_acceptance_and_reservations.sql');
const RB_B4B = path.join(APP_DIR, 'supabase', 'migrations', 'rollback', '20261226000001_f08_b4b_quotation_acceptance_and_reservations_rollback.sql');

const CONTAINER = 'jatapp_f08_b4b_pg17';
const DB = 'jatapp_f08_b4b_db';
const DB_RB = 'jatapp_f08_b4b_db_rb';
const PASS = 'pg17_f08_b4b_local';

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

function psqlAsAsync(userId, sql, dbName = DB) {
  return new Promise((resolve) => {
    const child = spawn(
      'docker',
      ['exec', '-i', CONTAINER, 'psql', '-U', 'postgres', '-d', dbName, '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1'],
      { stdio: ['pipe', 'pipe', 'pipe'] }
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('close', (code) => resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() }));
    child.stdin.write(`
      BEGIN;
      DO $$ BEGIN
        PERFORM set_config('request.jwt.claims', '{"sub":"${userId}","role":"authenticated","iat":1766700000,"session_id":"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"}', true);
      END $$;
      SET LOCAL ROLE authenticated;
      ${sql}
      COMMIT;
    `);
    child.stdin.end();
  });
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
      fare_status VARCHAR(30) NOT NULL DEFAULT 'pending_confirmation' CHECK (fare_status IN ('confirmed', 'pending_confirmation')),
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

    ALTER TABLE public.rides ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS rides_select_policy ON public.rides;
    CREATE POLICY rides_select_policy ON public.rides FOR SELECT USING (TRUE);
    DROP POLICY IF EXISTS rides_update_policy ON public.rides;
    CREATE POLICY rides_update_policy ON public.rides FOR UPDATE
      USING (public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR'))
      WITH CHECK (public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR'));

    REVOKE ALL ON TABLE public.rides FROM PUBLIC, anon, authenticated;
    GRANT SELECT, INSERT, UPDATE ON TABLE public.rides TO authenticated;
    GRANT ALL ON TABLE public.rides TO service_role;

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

    -- Stubs minimalistas de confirm_ride_fare_atomic / update_ride_status_atomic previos
    CREATE OR REPLACE FUNCTION public.update_ride_status_atomic(p_ride_id UUID, p_new_status VARCHAR, p_payment_method VARCHAR DEFAULT NULL, p_reason TEXT DEFAULT NULL)
    RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
    DECLARE v_ride RECORD;
    BEGIN
      SELECT * INTO v_ride FROM public.rides WHERE id = p_ride_id FOR UPDATE;
      IF p_new_status IN ('ontheway', 'completed') AND v_ride.fare_status <> 'confirmed' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Tarifa no confirmada.');
      END IF;
      UPDATE public.rides SET status = p_new_status, updated_at = now() WHERE id = p_ride_id;
      RETURN jsonb_build_object('success', true);
    END;
    $$;
  `, dbName);
}

async function main() {
  try {
    runDocker(['rm', '-f', CONTAINER]);
  } catch {}

  runDocker(['run', '-d', '--name', CONTAINER, '-e', `POSTGRES_PASSWORD=${PASS}`, 'postgres:17']);
  for (let i = 0; i < 30; i++) {
    try {
      runDocker(['exec', CONTAINER, 'pg_isready', '-U', 'postgres']);
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  runDocker(['exec', CONTAINER, 'psql', '-U', 'postgres', '-c', `CREATE DATABASE ${DB};`]);
  runDocker(['exec', CONTAINER, 'psql', '-U', 'postgres', '-c', `CREATE DATABASE ${DB_RB};`]);

  bootstrapDb(DB);
  bootstrapDb(DB_RB);

  const migSql = fs.readFileSync(MIG_B4B, 'utf8');
  const rbSql = fs.readFileSync(RB_B4B, 'utf8');

  psql(migSql, DB);
  psql(migSql, DB_RB);

  // 1. Verificar Rollback en DB_RB
  psql(rbSql, DB_RB);
  const rbCheck = psql(`
    SELECT
      (to_regclass('public.ride_quotes') IS NULL)::text || '|' ||
      (to_regclass('public.driver_quote_reservations') IS NULL)::text || '|' ||
      EXISTS (SELECT 1 FROM information_schema.table_privileges WHERE grantee='authenticated' AND table_name='rides' AND privilege_type='UPDATE')::text;
  `, DB_RB);
  assert.equal(rbCheck, 'true|true|true', `Rollback verification failed: ${rbCheck}`);

  // 2. Verificar privilegios efectivos en DB
  const tableUpdatePriv = psql(`
    SELECT COUNT(*) FROM information_schema.table_privileges
    WHERE table_schema='public' AND table_name='rides' AND privilege_type='UPDATE' AND grantee IN ('PUBLIC','anon','authenticated');
  `);
  assert.equal(tableUpdatePriv, '0', 'authenticated/anon/PUBLIC must NOT have table-level UPDATE on rides');

  const colUpdatePrivs = psql(`
    SELECT string_agg(column_name, ',' ORDER BY column_name)
    FROM information_schema.column_privileges
    WHERE table_schema='public' AND table_name='rides' AND privilege_type='UPDATE' AND grantee='authenticated';
  `);
  assert.equal(colUpdatePrivs, 'cargo_description,destination_address,observations,pickup_address,priority');

  // Seed actores y datos sintéticos
  const OP_ID = '10000000-0000-0000-0000-000000000001';
  const ADMIN_A = '20000000-0000-0000-0000-000000000001';
  const REQ_A1 = '20000000-0000-0000-0000-000000000002';
  const REQ_A2 = '20000000-0000-0000-0000-000000000003';
  const DRV1_USR = '30000000-0000-0000-0000-000000000001';
  const DRV2_USR = '30000000-0000-0000-0000-000000000002';
  const COMP_A = '40000000-0000-0000-0000-000000000001';
  const CUST_A1 = '50000000-0000-0000-0000-000000000001';
  const CUST_A2 = '50000000-0000-0000-0000-000000000002';
  const DRV_FAV = '60000000-0000-0000-0000-000000000001';
  const DRV_2 = '60000000-0000-0000-0000-000000000002';

  psql(`
    INSERT INTO auth.users (id, email) VALUES
      ('${OP_ID}', 'op@jat.test'),
      ('${ADMIN_A}', 'admin@corp.test'),
      ('${REQ_A1}', 'req1@corp.test'),
      ('${REQ_A2}', 'req2@corp.test'),
      ('${DRV1_USR}', 'drv1@jat.test'),
      ('${DRV2_USR}', 'drv2@jat.test');
    INSERT INTO public.profiles (id, full_name, role) VALUES
      ('${OP_ID}', 'Operador', 'OPERATOR'),
      ('${ADMIN_A}', 'Admin Corp', 'CLIENT_USER'),
      ('${REQ_A1}', 'Req 1', 'CLIENT_USER'),
      ('${REQ_A2}', 'Req 2', 'CLIENT_USER'),
      ('${DRV1_USR}', 'Moto Fav', 'DRIVER'),
      ('${DRV2_USR}', 'Moto Dos', 'DRIVER');
    INSERT INTO public.companies (id, business_name, favorite_drivers_enabled) VALUES ('${COMP_A}', 'Corp A', TRUE);
    INSERT INTO public.customers (id, company_id, full_name) VALUES ('${CUST_A1}', '${COMP_A}', 'Cliente 1'), ('${CUST_A2}', '${COMP_A}', 'Cliente 2');
    INSERT INTO public.company_users (profile_id, company_id, root_company_id, corporate_role, customer_id) VALUES
      ('${ADMIN_A}', '${COMP_A}', '${COMP_A}', 'PRIMARY_ADMIN', NULL),
      ('${REQ_A1}', '${COMP_A}', '${COMP_A}', 'REQUESTER', '${CUST_A1}'),
      ('${REQ_A2}', '${COMP_A}', '${COMP_A}', 'REQUESTER', '${CUST_A2}');
    INSERT INTO public.drivers (id, profile_id, movil_number, status) VALUES
      ('${DRV_FAV}', '${DRV1_USR}', 10, 'available'),
      ('${DRV_2}', '${DRV2_USR}', 11, 'available');
    INSERT INTO public.company_favorite_drivers (company_id, driver_id) VALUES ('${COMP_A}', '${DRV_FAV}');
  `);

  const RIDE_1 = '70000000-0000-0000-0000-000000000001';
  const RIDE_2 = '70000000-0000-0000-0000-000000000002';
  const RIDE_3 = '70000000-0000-0000-0000-000000000003';
  const RIDE_CONTRACT = '70000000-0000-0000-0000-000000000004';
  const RIDE_NORMAL = '70000000-0000-0000-0000-000000000005';

  psql(`
    INSERT INTO public.rides (id, ride_code, company_id, root_company_id_snapshot, customer_id, fare_status, initial_fare, total_fare, status) VALUES
      ('${RIDE_1}', 'R-001', '${COMP_A}', '${COMP_A}', '${CUST_A1}', 'pending_confirmation', 0, 0, 'pending'),
      ('${RIDE_2}', 'R-002', '${COMP_A}', '${COMP_A}', '${CUST_A2}', 'pending_confirmation', 0, 0, 'pending'),
      ('${RIDE_3}', 'R-003', '${COMP_A}', '${COMP_A}', '${CUST_A1}', 'pending_confirmation', 0, 0, 'pending'),
      ('${RIDE_CONTRACT}', 'R-004', '${COMP_A}', '${COMP_A}', '${CUST_A1}', 'confirmed', 25.00, 25.00, 'pending'),
      ('${RIDE_NORMAL}', 'R-005', NULL, NULL, NULL, 'confirmed', 30.00, 30.00, 'pending');
  `);

  // --- 12 PRUEBAS OBLIGATORIAS DE PROTECCIÓN ---
  // 1-6: UPDATE directo por authenticated (OPERATOR) en columnas protegidas
  for (const [col, val] of [
    ['fare_status', `'confirmed'`],
    ['initial_fare', '99.00'],
    ['total_fare', '99.00'],
    ['active_quote_id', `'${RIDE_1}'`],
    ['driver_id', `'${DRV_2}'`],
    ['status', `'assigned'`],
  ]) {
    expectFail(() => psqlAs(OP_ID, `UPDATE public.rides SET ${col} = ${val} WHERE id = '${RIDE_1}';`), 'permission denied');
  }

  // 12: Columnas no protegidas siguen funcionando según permisos legítimos
  psqlAs(OP_ID, `UPDATE public.rides SET observations = 'Nota operativa' WHERE id = '${RIDE_1}';`);
  assert.equal(psql(`SELECT observations FROM public.rides WHERE id = '${RIDE_1}';`), 'Nota operativa');

  // confirm_ride_fare_atomic deshabilitada
  expectFail(() => psqlAs(OP_ID, `SELECT public.confirm_ride_fare_atomic('${RIDE_1}', 35.00);`), 'permission denied');

  // 10: Asignar o iniciar carrera con tarifa pendiente bloqueado
  const assignPendingRes = JSON.parse(psqlAs(OP_ID, `SELECT public.assign_ride_driver_atomic('${RIDE_1}', '${DRV_2}')::text;`));
  assert.equal(assignPendingRes.success, false);
  expectFail(() => psql(`UPDATE public.rides SET status = 'ontheway' WHERE id = '${RIDE_1}';`), 'Invariante violada');

  // 8: Tarifario contractual sigue funcionando
  const contractAssign = JSON.parse(psqlAs(OP_ID, `SELECT public.assign_ride_driver_atomic('${RIDE_CONTRACT}', '${DRV_2}')::text;`));
  assert.equal(contractAssign.success, true);

  // 11: Otras RPC SECURITY DEFINER funcionan sobre carreras confirmadas
  const startContract = JSON.parse(psqlAs(OP_ID, `SELECT public.update_ride_status_atomic('${RIDE_CONTRACT}', 'ontheway')::text;`));
  assert.equal(startContract.success, true);

  // 9: Inmutabilidad de initial_fare después de confirmed
  expectFail(() => psql(`UPDATE public.rides SET initial_fare = 50.00 WHERE id = '${RIDE_CONTRACT}';`), 'initial_fare es inmutable');

  // --- RESERVAS Y CONCURRENCIA ---
  // Dos clientes intentando reservar el mismo motoquero concurrentemente
  const [resC1, resC2] = await Promise.all([
    psqlAsAsync(REQ_A1, `SELECT public.assign_corporate_favorite_driver_atomic('${RIDE_1}', '${DRV_FAV}')::text;`),
    psqlAsAsync(REQ_A2, `SELECT public.assign_corporate_favorite_driver_atomic('${RIDE_2}', '${DRV_FAV}')::text;`),
  ]);
  assert.equal(resC1.code, 0);
  assert.equal(resC2.code, 0);
  const j1 = JSON.parse(resC1.stdout);
  const j2 = JSON.parse(resC2.stdout);
  assert.equal((j1.reserved ? 1 : 0) + (j2.reserved ? 1 : 0), 1, 'Exactly one concurrent client may reserve DRV_FAV');
  const winnerRide = j1.reserved ? RIDE_1 : RIDE_2;
  const loserRide = j1.reserved ? RIDE_2 : RIDE_1;
  const winnerReq = j1.reserved ? REQ_A1 : REQ_A2;

  // Verificar assign_ride_driver_atomic bloqueado sobre DRV_FAV mientras está reservado
  const assignReservedRes = JSON.parse(psqlAs(OP_ID, `SELECT public.assign_ride_driver_atomic('${RIDE_NORMAL}', '${DRV_FAV}')::text;`));
  assert.equal(assignReservedRes.success, false);
  assert.ok(assignReservedRes.error.includes('reservado temporalmente'));

  // Verificar reassign_ride_driver_atomic bloqueado sobre DRV_FAV mientras está reservado (H-01)
  const reassignReservedRes = JSON.parse(psqlAs(OP_ID, `SELECT public.reassign_ride_driver_atomic('${RIDE_CONTRACT}', '${DRV_FAV}', 'OTRO', 'Test')::text;`));
  assert.equal(reassignReservedRes.success, false);
  assert.ok(reassignReservedRes.error.includes('reservado temporalmente'));

  // --- COTIZACIÓN, RECOTIZACIÓN, ACEPTACIÓN Y TRIGGER ANTI-BYPASS ---
  const q1 = JSON.parse(psqlAs(OP_ID, `SELECT public.quote_ride_fare_atomic('${winnerRide}', 40.00, 10, 'MANUAL_OPERATOR')::text;`));
  assert.equal(q1.success, true);

  // Recotización: marca q1 como SUPERSEDED antes de insertar q2
  const q2 = JSON.parse(psqlAs(OP_ID, `SELECT public.quote_ride_fare_atomic('${winnerRide}', 45.00, 10, 'MANUAL_OPERATOR')::text;`));
  assert.equal(q2.success, true);
  assert.equal(psql(`SELECT quote_status FROM public.ride_quotes WHERE id = '${q1.quote_id}';`), 'SUPERSEDED');

  // Trigger anti-bypass: intentar confirmar con quote SUPERSEDED o PENDING_RESPONSE desde postgres
  expectFail(() => psql(`UPDATE public.rides SET fare_status = 'confirmed', initial_fare = 45.00, total_fare = 45.00, active_quote_id = '${q1.quote_id}' WHERE id = '${winnerRide}';`), 'ACCEPTED');
  expectFail(() => psql(`UPDATE public.rides SET fare_status = 'confirmed', initial_fare = 45.00, total_fare = 45.00 WHERE id = '${winnerRide}';`), 'ACCEPTED');

  // 7: Aceptación autorizada por cliente -> pasa a confirmed y assigned automáticamente al favorito
  const acc1 = JSON.parse(psqlAs(winnerReq, `SELECT public.respond_corporate_ride_quote_atomic('${winnerRide}', '${q2.quote_id}', 'ACCEPT')::text;`));
  assert.equal(acc1.success, true);
  assert.equal(acc1.fare_status, 'confirmed');
  assert.equal(acc1.ride_status, 'assigned');
  assert.equal(acc1.assigned_on_accept, true);
  assert.equal(acc1.driver_id, DRV_FAV);

  // Rechazo en RIDE_3 con reserva: libera reserva y cancela carrera; no se puede recotizar cancelada
  const DRV_3 = '60000000-0000-0000-0000-000000000003';
  psql(`
    INSERT INTO public.drivers (id, profile_id, movil_number, status) VALUES ('${DRV_3}', '${DRV2_USR}', 12, 'available');
    INSERT INTO public.company_favorite_drivers (company_id, driver_id) VALUES ('${COMP_A}', '${DRV_3}');
  `);
  const r3Res = JSON.parse(psqlAs(REQ_A1, `SELECT public.assign_corporate_favorite_driver_atomic('${RIDE_3}', '${DRV_3}')::text;`));
  assert.equal(r3Res.reserved, true);
  const q3 = JSON.parse(psqlAs(OP_ID, `SELECT public.quote_ride_fare_atomic('${RIDE_3}', 55.00, 10)::text;`));
  const rej3 = JSON.parse(psqlAs(REQ_A1, `SELECT public.respond_corporate_ride_quote_atomic('${RIDE_3}', '${q3.quote_id}', 'REJECT', 'Muy caro')::text;`));
  assert.equal(rej3.success, true);
  assert.equal(rej3.ride_status, 'cancelled');
  assert.equal(rej3.reservation_outcome, 'RELEASED');
  const requoteCancelled = JSON.parse(psqlAs(OP_ID, `SELECT public.quote_ride_fare_atomic('${RIDE_3}', 40.00, 10)::text;`));
  assert.equal(requoteCancelled.success, false);

  // H-02 + aceptación tras reserva vencida (> 10 min):
  // Simulamos reserva vencida en loserRide y nueva reserva por otro ride, más aceptación con reserva expirada
  const rLoser = JSON.parse(psqlAs(winnerReq === REQ_A1 ? REQ_A2 : REQ_A1, `SELECT public.assign_corporate_favorite_driver_atomic('${loserRide}', '${DRV_3}')::text;`));
  assert.equal(rLoser.reserved, true);
  // Expirar manualmente el timestamp de reserva (simulando > 10 min)
  psql(`UPDATE public.driver_quote_reservations SET reservation_expires_at = clock_timestamp() - interval '1 minute' WHERE ride_id = '${loserRide}' AND status = 'ACTIVE';`);
  const qLoser = JSON.parse(psqlAs(OP_ID, `SELECT public.quote_ride_fare_atomic('${loserRide}', 60.00, 10)::text;`));
  assert.equal(qLoser.success, true);
  const accLoser = JSON.parse(psqlAs(winnerReq === REQ_A1 ? REQ_A2 : REQ_A1, `SELECT public.respond_corporate_ride_quote_atomic('${loserRide}', '${qLoser.quote_id}', 'ACCEPT')::text;`));
  assert.equal(accLoser.success, true);
  assert.equal(accLoser.fare_status, 'confirmed');
  assert.equal(accLoser.ride_status, 'pending');
  assert.equal(accLoser.assigned_on_accept, false);
  assert.equal(accLoser.reservation_outcome, 'EXPIRED');

  // Integridad FK compuesta: active_quote_id de otra carrera falla directamente en fk_rides_active_quote_same_ride
  const RIDE_CROSS = '70000000-0000-0000-0000-000000000006';
  psql(`
    INSERT INTO public.rides (id, ride_code, company_id, root_company_id_snapshot, customer_id, fare_status, initial_fare, total_fare, status)
    VALUES ('${RIDE_CROSS}', 'R-006', '${COMP_A}', '${COMP_A}', '${CUST_A1}', 'pending_confirmation', 0, 0, 'pending');
  `);
  expectFail(() => psql(`UPDATE public.rides SET active_quote_id = '${q2.quote_id}' WHERE id = '${RIDE_CROSS}';`), 'fk_rides_active_quote_same_ride');

  // Expiración fail-closed de cotización + liberación de reserva + release_driver_quote_reservation_atomic + UNAVAILABLE_AT_ACCEPT
  const DRV_4 = '60000000-0000-0000-0000-000000000004';
  psql(`
    INSERT INTO public.drivers (id, profile_id, movil_number, status) VALUES ('${DRV_4}', '${DRV2_USR}', 14, 'available');
    INSERT INTO public.company_favorite_drivers (company_id, driver_id) VALUES ('${COMP_A}', '${DRV_4}');
  `);
  const rCrossRes = JSON.parse(psqlAs(REQ_A1, `SELECT public.assign_corporate_favorite_driver_atomic('${RIDE_CROSS}', '${DRV_4}')::text;`));
  assert.equal(rCrossRes.reserved, true);
  // Liberación excepcional por Central (REQUESTER bloqueado, OPERATOR requiere motivo)
  expectFail(() => psqlAs(REQ_A1, `SELECT public.release_driver_quote_reservation_atomic('${RIDE_CROSS}', 'Intento');`), 'Permiso denegado');
  const relRes = JSON.parse(psqlAs(OP_ID, `SELECT public.release_driver_quote_reservation_atomic('${RIDE_CROSS}', 'Contingencia operativa')::text;`));
  assert.equal(relRes.success, true);
  assert.equal(relRes.status, 'RELEASED');

  // Re-reservar DRV_4, cotizar y expirar cotización -> ACCEPT devuelve QUOTE_EXPIRED
  const rCrossRes2 = JSON.parse(psqlAs(REQ_A1, `SELECT public.assign_corporate_favorite_driver_atomic('${RIDE_CROSS}', '${DRV_4}')::text;`));
  assert.equal(rCrossRes2.reserved, true);
  const qCross = JSON.parse(psqlAs(OP_ID, `SELECT public.quote_ride_fare_atomic('${RIDE_CROSS}', 50.00, 10)::text;`));
  psql(`UPDATE public.ride_quotes SET expires_at = clock_timestamp() - interval '1 minute' WHERE id = '${qCross.quote_id}';`);
  const expAcc = JSON.parse(psqlAs(REQ_A1, `SELECT public.respond_corporate_ride_quote_atomic('${RIDE_CROSS}', '${qCross.quote_id}', 'ACCEPT')::text;`));
  assert.equal(expAcc.success, false);
  assert.equal(expAcc.code, 'QUOTE_EXPIRED');
  assert.equal(psql(`SELECT fare_status FROM public.rides WHERE id = '${RIDE_CROSS}';`), 'expired');

  // Recotizar RIDE_CROSS tras expiración, reservar DRV_4, poner DRV_4 offline -> ACCEPT conserva tarifa en pending
  const qCross2 = JSON.parse(psqlAs(OP_ID, `SELECT public.quote_ride_fare_atomic('${RIDE_CROSS}', 52.00, 10)::text;`));
  assert.equal(qCross2.success, true);
  const rCrossRes3 = JSON.parse(psqlAs(REQ_A1, `SELECT public.assign_corporate_favorite_driver_atomic('${RIDE_CROSS}', '${DRV_4}')::text;`));
  assert.equal(rCrossRes3.reserved, true);
  psql(`UPDATE public.drivers SET status = 'offline' WHERE id = '${DRV_4}';`);
  const accOffline = JSON.parse(psqlAs(REQ_A1, `SELECT public.respond_corporate_ride_quote_atomic('${RIDE_CROSS}', '${qCross2.quote_id}', 'ACCEPT')::text;`));
  assert.equal(accOffline.success, true);
  assert.equal(accOffline.fare_status, 'confirmed');
  assert.equal(accOffline.ride_status, 'pending');
  assert.equal(accOffline.assigned_on_accept, false);
  assert.equal(accOffline.reservation_outcome, 'UNAVAILABLE_AT_ACCEPT');

  // Verificar get_corporate_favorite_drivers_availability
  const favAvail = psqlAs(REQ_A1, `SELECT COUNT(*) FROM public.get_corporate_favorite_drivers_availability('${COMP_A}');`);
  assert.ok(Number(favAvail) >= 1);

  // Aislamiento active-sync (D-039)
  const syncReq1 = psqlAs(REQ_A1, `SELECT COUNT(*) FROM public.get_corporate_active_rides_sync();`);
  const syncAdmin = psqlAs(ADMIN_A, `SELECT COUNT(*) FROM public.get_corporate_active_rides_sync();`);
  assert.ok(Number(syncAdmin) >= Number(syncReq1));

  console.log('F08_B4B_PG17_ALL_PASS');
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => {
    try { runDocker(['rm', '-f', CONTAINER]); } catch {}
  });
