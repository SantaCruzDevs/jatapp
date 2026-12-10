import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');

const MIG_4A1 = path.join(APP_DIR, 'supabase', 'migrations', '20261209000001_block4a_corporate_memberships_and_invitations.sql');
const MIG_4A2 = path.join(APP_DIR, 'supabase', 'migrations', '20261209000002_block4a_corporate_isolation_and_offline_v20.sql');
const MIG_4A3 = path.join(APP_DIR, 'supabase', 'migrations', '20261209000003_block4a_3_company_invitations_lifecycle.sql');
const MIG_4A5 = path.join(APP_DIR, 'supabase', 'migrations', '20261209000004_block4a_5_corporate_portal_hardening.sql');
const MIG_4E1 = path.join(APP_DIR, 'supabase', 'migrations', '20261210000001_block4e_1_corporate_users_management.sql');
const MIG_B1 = path.join(APP_DIR, 'supabase', 'migrations', '20261210000002_block1_identity_hardening.sql');
const RB_B1 = path.join(APP_DIR, 'supabase', 'migrations', 'rollback', '20261210000002_block1_identity_hardening_rollback.sql');

const CONTAINER = 'jatapp_b1_test_pg17';
const DB = 'jatapp_b1_test';
const PASS = 'pg17_b1_local_only';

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
  const iat = Math.floor(Date.now() / 1000) + 10;
  const out = psql(`
    BEGIN;
    SELECT set_config('request.jwt.claims', '{"sub":"${userId}","role":"authenticated","iat":${iat}}', true);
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

  // Bootstrap base schema + helpers + assign_ride_driver_atomic + RLS
  psql(`
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE SCHEMA IF NOT EXISTS extensions;
    CREATE EXTENSION IF NOT EXISTS pgcrypto SCHEMA extensions;
    DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE service_role NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    GRANT USAGE ON SCHEMA extensions TO anon, authenticated, service_role;
    CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT NULLIF(btrim(COALESCE(current_setting('request.jwt.claims', true)::jsonb ->> 'sub', '')), '')::uuid;
    $$;
    CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
      SELECT COALESCE(NULLIF(btrim(COALESCE(current_setting('request.jwt.claims', true)::jsonb ->> 'role', '')), ''), current_user::text);
    $$;
    CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, raw_user_meta_data jsonb DEFAULT '{}'::jsonb, created_at timestamptz DEFAULT now());
    CREATE TABLE public.companies (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_name text NOT NULL, trade_name text, nit text, email text, status text NOT NULL DEFAULT 'active', parent_company_id uuid REFERENCES public.companies(id), primary_contact_customer_id uuid, uses_ticket_contract boolean DEFAULT false, tax_mode text DEFAULT 'SIN_FACTURA', reports_enabled boolean DEFAULT true, updated_at timestamptz DEFAULT now());
    CREATE TABLE public.profiles (id uuid PRIMARY KEY REFERENCES auth.users(id), full_name text, phone text, role varchar NOT NULL, is_active boolean DEFAULT true, token_valid_after timestamptz DEFAULT '-infinity'::timestamptz, created_at timestamptz DEFAULT now());
    CREATE TABLE public.customers (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), full_name text NOT NULL, phone text DEFAULT '70000000', email text, company_id uuid REFERENCES public.companies(id), user_id uuid REFERENCES auth.users(id), is_active boolean DEFAULT true, CONSTRAINT uq_customers_id_company UNIQUE (id, company_id));
    ALTER TABLE public.companies ADD CONSTRAINT fk_companies_primary_contact FOREIGN KEY (primary_contact_customer_id, id) REFERENCES public.customers(id, company_id);
    CREATE TABLE public.company_users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES public.companies(id), profile_id uuid NOT NULL REFERENCES public.profiles(id), created_at timestamptz DEFAULT now(), UNIQUE (company_id, profile_id));
    CREATE TABLE public.profile_login_aliases (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), profile_id uuid REFERENCES public.profiles(id), company_id uuid REFERENCES public.companies(id), alias_type text, alias_value text, is_active boolean DEFAULT true);
    CREATE TABLE public.drivers (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), profile_id uuid REFERENCES public.profiles(id), movil_number int NOT NULL DEFAULT 1, status text DEFAULT 'available', is_active boolean DEFAULT true, updated_at timestamptz DEFAULT now());
    CREATE TABLE public.driver_settlements (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), driver_id uuid REFERENCES public.drivers(id), status text DEFAULT 'open');
    CREATE TABLE public.rides (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), ride_code text NOT NULL, company_id uuid REFERENCES public.companies(id), customer_id uuid REFERENCES public.customers(id), driver_id uuid REFERENCES public.drivers(id), pickup_address text DEFAULT 'O', destination_address text DEFAULT 'D', cargo_description text DEFAULT 'C', observations text DEFAULT 'Obs', status text DEFAULT 'pending', fare_status text DEFAULT 'confirmed', total_fare numeric(10,2) DEFAULT 30, payment_method text DEFAULT 'Efectivo', requester_person text, created_by uuid REFERENCES public.profiles(id), created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
    CREATE TABLE public.ride_timeline (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), ride_id uuid REFERENCES public.rides(id), event_title text, event_description text, created_at timestamptz DEFAULT now());
    CREATE TABLE public.corporate_tickets (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), ride_id uuid NOT NULL UNIQUE REFERENCES public.rides(id), driver_id uuid, amount numeric(10,2), ticket_code text, status text, settlement_id uuid, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
    CREATE TABLE public.company_settlements (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid REFERENCES public.companies(id), created_at timestamptz DEFAULT now());
    CREATE TABLE public.user_lifecycle_audit_log (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      audit_seq bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
      target_profile_id uuid NOT NULL REFERENCES public.profiles(id),
      actor_profile_id uuid NOT NULL REFERENCES public.profiles(id),
      action text NOT NULL CHECK (action IN ('CREATED','PASSWORD_RESET','DEACTIVATED','REACTIVATED','ROLE_CHANGED','PROFILE_UPDATED')),
      reason text NULL,
      previous_values jsonb NULL,
      new_values jsonb NULL,
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    ALTER TABLE public.rides ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.drivers ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.corporate_tickets ENABLE ROW LEVEL SECURITY;
    GRANT SELECT, INSERT, UPDATE ON public.drivers TO authenticated;
    GRANT SELECT, INSERT, UPDATE ON public.rides TO authenticated;
    GRANT SELECT ON public.company_users, public.profiles, public.companies, public.customers, public.corporate_tickets TO authenticated;
    CREATE OR REPLACE FUNCTION public.is_active_account() RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER AS $$
    DECLARE v_uid uuid := auth.uid(); v_act boolean;
    BEGIN
      IF v_uid IS NULL THEN RETURN FALSE; END IF;
      SELECT is_active INTO v_act FROM public.profiles WHERE id = v_uid;
      RETURN COALESCE(v_act, FALSE);
    END $$;
    CREATE OR REPLACE FUNCTION public.get_user_role() RETURNS varchar LANGUAGE sql STABLE SECURITY DEFINER AS $$
      SELECT CASE WHEN public.is_active_account() THEN (SELECT role FROM public.profiles WHERE id = auth.uid()) ELSE NULL END;
    $$;
    CREATE POLICY drivers_select_policy ON public.drivers FOR SELECT USING (public.is_active_account() AND (public.get_user_role() IN ('SUPERADMIN','ADMIN','SUPERVISOR','OPERATOR') OR profile_id = auth.uid()));
    CREATE POLICY drivers_update_policy ON public.drivers FOR UPDATE USING (public.is_active_account() AND (public.get_user_role() IN ('SUPERADMIN','ADMIN','SUPERVISOR','OPERATOR') OR profile_id = auth.uid())) WITH CHECK (public.is_active_account() AND (public.get_user_role() IN ('SUPERADMIN','ADMIN','SUPERVISOR','OPERATOR') OR profile_id = auth.uid()));
    CREATE OR REPLACE FUNCTION public.assign_ride_driver_atomic(p_ride_id uuid, p_driver_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
    DECLARE v_uid uuid := auth.uid(); v_role text; v_ride record; v_driver record; v_cnt int;
    BEGIN
      v_role := public.get_user_role();
      IF v_role NOT IN ('SUPERADMIN','ADMIN','SUPERVISOR','OPERATOR') THEN
        RETURN jsonb_build_object('success', false, 'error', 'No autorizado');
      END IF;
      SELECT * INTO v_ride FROM public.rides WHERE id = p_ride_id FOR UPDATE;
      IF NOT FOUND OR v_ride.status <> 'pending' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Carrera no disponible');
      END IF;
      SELECT * INTO v_driver FROM public.drivers WHERE id = p_driver_id FOR UPDATE;
      IF NOT FOUND OR v_driver.status IN ('baja', 'offline') THEN
        RETURN jsonb_build_object('success', false, 'error', 'El motoquero seleccionado se encuentra fuera de línea (offline).');
      END IF;
      SELECT count(*) INTO v_cnt FROM public.rides WHERE driver_id = p_driver_id AND status IN ('assigned', 'ontheway');
      IF v_cnt >= 2 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Capacidad máxima');
      END IF;
      UPDATE public.rides SET driver_id = p_driver_id, status = 'assigned', updated_at = now() WHERE id = p_ride_id;
      UPDATE public.drivers SET status = 'busy', updated_at = now() WHERE id = p_driver_id;
      RETURN jsonb_build_object('success', true);
    END $$;
  `);

  for (const file of [MIG_4A1, MIG_4A2, MIG_4A3, MIG_4A5, MIG_4E1]) {
    psql(fs.readFileSync(file, 'utf8'));
  }
  const preMigAcceptDef = psql(`SELECT pg_get_functiondef('public.accept_company_invitation_atomic(text)'::regprocedure);`);
  psql(fs.readFileSync(MIG_B1, 'utf8'));

  // Seed identities & rides
  const CO_ID = '11111111-1111-4111-8111-111111111111';
  const ADMIN_ID = '22222222-2222-4222-8222-222222222221';
  const OP_ID = '22222222-2222-4222-8222-222222222222';
  const SUP_ID = '22222222-2222-4222-8222-222222222223';
  const SUPER_ID = '22222222-2222-4222-8222-222222222224';
  const DRV1_UID = '33333333-3333-4333-8333-333333333331';
  const DRV2_UID = '33333333-3333-4333-8333-333333333332';
  const CORP_ADMIN_UID = '44444444-4444-4444-8444-444444444441';
  const CLIENT_NEW_UID = '44444444-4444-4444-8444-444444444442';
  const DRV1_ID = '55555555-5555-4555-8555-555555555551';
  const DRV2_ID = '55555555-5555-4555-8555-555555555552';
  const RIDE_PENDING = '66666666-6666-4666-8666-666666666661';
  const RIDE_DRV1 = '66666666-6666-4666-8666-666666666662';
  const RIDE_DRV2 = '66666666-6666-4666-8666-666666666663';

  psql(`
    INSERT INTO auth.users (id, email) VALUES
      ('${ADMIN_ID}', 'admin@jat.bo'),
      ('${OP_ID}', 'op@jat.bo'),
      ('${SUP_ID}', 'sup@jat.bo'),
      ('${SUPER_ID}', 'super@jat.bo'),
      ('${DRV1_UID}', 'drv1@jat.bo'),
      ('${DRV2_UID}', 'drv2@jat.bo'),
      ('${CORP_ADMIN_UID}', 'corp@acme.bo'),
      ('${CLIENT_NEW_UID}', 'newclient@acme.bo');
    INSERT INTO public.profiles (id, full_name, phone, role, is_active) VALUES
      ('${ADMIN_ID}', 'Admin', '70000001', 'ADMIN', true),
      ('${OP_ID}', 'Operator', '70000002', 'OPERATOR', true),
      ('${SUP_ID}', 'Supervisor', '70000003', 'SUPERVISOR', true),
      ('${SUPER_ID}', 'Superadmin', '70000004', 'SUPERADMIN', true),
      ('${DRV1_UID}', 'Driver 1', '70000005', 'DRIVER', true),
      ('${DRV2_UID}', 'Driver 2', '70000006', 'DRIVER', true),
      ('${CORP_ADMIN_UID}', 'Corp Admin', '70000007', 'CLIENT_USER', true),
      ('${CLIENT_NEW_UID}', 'New Client', '70000008', 'CLIENT_USER', true);
    INSERT INTO public.companies (id, business_name, status) VALUES ('${CO_ID}', 'ACME SA', 'active');
    INSERT INTO public.customers (id, full_name, email, company_id, root_company_id, user_id) VALUES ('77777777-7777-4777-8777-777777777771', 'Corp Admin', 'corp@acme.bo', '${CO_ID}', '${CO_ID}', '${CORP_ADMIN_UID}');
    INSERT INTO public.company_users (company_id, root_company_id, profile_id, corporate_role, customer_id, is_active) VALUES ('${CO_ID}', '${CO_ID}', '${CORP_ADMIN_UID}', 'PRIMARY_ADMIN', '77777777-7777-4777-8777-777777777771', true);
    INSERT INTO public.drivers (id, profile_id, movil_number, status) VALUES
      ('${DRV1_ID}', '${DRV1_UID}', 10, 'available'),
      ('${DRV2_ID}', '${DRV2_UID}', 20, 'available');
    INSERT INTO public.rides (id, ride_code, company_id, root_company_id_snapshot, driver_id, status) VALUES
      ('${RIDE_PENDING}', 'TK-2612-000001', '${CO_ID}', '${CO_ID}', NULL, 'pending'),
      ('${RIDE_DRV1}', 'SJ-2612-000002', NULL, NULL, '${DRV1_ID}', 'assigned'),
      ('${RIDE_DRV2}', 'SJ-2612-000003', NULL, NULL, '${DRV2_ID}', 'assigned');
  `);

  // T-01 & T-02: DRIVER cannot UPDATE public.drivers directly (RLS USING filters out row -> 0 rows updated)
  psqlAs(DRV1_UID, `UPDATE public.drivers SET movil_number = 999 WHERE id = '${DRV1_ID}';`);
  psqlAs(DRV1_UID, `UPDATE public.drivers SET status = 'baja' WHERE id = '${DRV1_ID}';`);
  assert.equal(psql(`SELECT movil_number || ':' || status FROM public.drivers WHERE id = '${DRV1_ID}';`), '10:available');

  // T-03: DRIVER cannot go offline when active ride exists, CAN when no active rides
  expectFailAs(DRV1_UID, `SELECT public.set_driver_availability_atomic('offline');`, 'DRIVER_HAS_ACTIVE_RIDES');
  expectFailAs(DRV1_UID, `SELECT public.set_driver_availability_atomic('baja');`, 'INVALID_DRIVER_AVAILABILITY_STATUS');

  // Release DRV1 ride temporarily to test availability toggle & concurrency
  psql(`UPDATE public.rides SET status = 'completed' WHERE id = '${RIDE_DRV1}';`);
  psqlAs(DRV1_UID, `SELECT public.set_driver_availability_atomic('offline');`);
  assert.equal(psql(`SELECT status FROM public.drivers WHERE id = '${DRV1_ID}';`), 'offline');
  psqlAs(DRV1_UID, `SELECT public.set_driver_availability_atomic('available');`);
  assert.equal(psql(`SELECT status FROM public.drivers WHERE id = '${DRV1_ID}';`), 'available');

  // Concurrency test — BOTH deterministic execution orders (0 deadlocks, strict mutual exclusion)
  const iatNow = Math.floor(Date.now() / 1000) + 10;

  // Order 1: assign_ride_driver_atomic locks first -> availability must fail with DRIVER_HAS_ACTIVE_RIDES
  const assignFirstSql = `
    BEGIN;
    SELECT set_config('request.jwt.claims', '{"sub":"${OP_ID}","role":"authenticated","iat":${iatNow}}', true);
    SET LOCAL ROLE authenticated;
    SELECT public.assign_ride_driver_atomic('${RIDE_PENDING}', '${DRV1_ID}');
    SELECT pg_sleep(0.25);
    COMMIT;
  `;
  const availSecondSql = `
    BEGIN;
    SELECT set_config('request.jwt.claims', '{"sub":"${DRV1_UID}","role":"authenticated","iat":${iatNow}}', true);
    SET LOCAL ROLE authenticated;
    SELECT public.set_driver_availability_atomic('offline');
    COMMIT;
  `;
  const pAssign1 = psqlAsync(assignFirstSql);
  await new Promise((r) => setTimeout(r, 60));
  const pAvail2 = psqlAsync(availSecondSql);
  const [resA1, resAv2] = await Promise.all([pAssign1, pAvail2]);
  assert.equal(resA1.stderr.includes('deadlock'), false);
  assert.equal(resAv2.stderr.includes('deadlock'), false);
  assert.equal(psql(`SELECT status FROM public.rides WHERE id = '${RIDE_PENDING}';`), 'assigned');
  assert.equal(psql(`SELECT status FROM public.drivers WHERE id = '${DRV1_ID}';`), 'busy');
  assert.ok(resAv2.code !== 0 && resAv2.stderr.includes('DRIVER_HAS_ACTIVE_RIDES'));

  // Reset to pending / available for Order 2
  psql(`
    UPDATE public.rides SET status = 'pending', driver_id = NULL WHERE id = '${RIDE_PENDING}';
    UPDATE public.drivers SET status = 'available' WHERE id = '${DRV1_ID}';
  `);

  // Order 2: set_driver_availability_atomic('offline') locks first -> assign must fail (offline)
  const availFirstSql = `
    BEGIN;
    SELECT set_config('request.jwt.claims', '{"sub":"${DRV1_UID}","role":"authenticated","iat":${iatNow}}', true);
    SET LOCAL ROLE authenticated;
    SELECT public.set_driver_availability_atomic('offline');
    SELECT pg_sleep(0.25);
    COMMIT;
  `;
  const assignSecondSql = `
    BEGIN;
    SELECT set_config('request.jwt.claims', '{"sub":"${OP_ID}","role":"authenticated","iat":${iatNow}}', true);
    SET LOCAL ROLE authenticated;
    SELECT public.assign_ride_driver_atomic('${RIDE_PENDING}', '${DRV1_ID}');
    COMMIT;
  `;
  const pAvail1 = psqlAsync(availFirstSql);
  await new Promise((r) => setTimeout(r, 60));
  const pAssign2 = psqlAsync(assignSecondSql);
  const [resAv1, resA2] = await Promise.all([pAvail1, pAssign2]);
  assert.equal(resAv1.stderr.includes('deadlock'), false);
  assert.equal(resA2.stderr.includes('deadlock'), false);
  assert.equal(psql(`SELECT status FROM public.rides WHERE id = '${RIDE_PENDING}';`), 'pending');
  assert.equal(psql(`SELECT status FROM public.drivers WHERE id = '${DRV1_ID}';`), 'offline');
  assert.ok(resA2.stdout.includes('"success": false') || resA2.stdout.includes('"success":false'));

  console.log('CONCURRENCY PASS [Order 1 assign->avail & Order 2 avail->assign verified, 0 deadlocks]');

  // Reset RIDE_PENDING & DRV1 for A2 tests
  psql(`
    UPDATE public.rides SET status = 'pending', driver_id = NULL WHERE id = '${RIDE_PENDING}';
    UPDATE public.rides SET status = 'assigned', driver_id = '${DRV1_ID}' WHERE id = '${RIDE_DRV1}';
    UPDATE public.drivers SET status = 'busy' WHERE id = '${DRV1_ID}';
  `);

  // T-04, T-05, T-06, T-07: A2 rides_select_policy
  assert.equal(psqlAs(DRV1_UID, `SELECT count(*) FROM public.rides WHERE status = 'pending';`), '0');
  assert.equal(psqlAs(DRV1_UID, `SELECT count(*) FROM public.rides WHERE id = '${RIDE_DRV2}';`), '0');
  assert.equal(psqlAs(DRV1_UID, `SELECT string_agg(id::text, ',') FROM public.rides;`), RIDE_DRV1);
  assert.equal(psqlAs(OP_ID, `SELECT count(*) FROM public.rides WHERE status = 'pending';`), '1');

  // T-20, T-21, T-22: A7 accept_company_invitation_atomic rejects ALL internal roles atomically
  for (const [label, targetEmail, targetUid] of [
    ['DRIVER', 'drv1@jat.bo', DRV1_UID],
    ['OPERATOR', 'op@jat.bo', OP_ID],
    ['SUPERVISOR', 'sup@jat.bo', SUP_ID],
    ['ADMIN', 'admin@jat.bo', ADMIN_ID],
    ['SUPERADMIN', 'super@jat.bo', SUPER_ID],
  ]) {
    const rawTok = `tok_${label}_${Date.now()}`;
    psqlAs(CORP_ADMIN_UID, `SELECT public.create_company_invitation_atomic('${targetEmail}', 'REQUESTER', ARRAY[]::uuid[], 'Test', NULL);`);
    // Insert known hash directly for deterministic token acceptance check
    const invId = psql(`
      UPDATE public.company_invitations
      SET token_hash = encode(extensions.digest(convert_to('${rawTok}', 'UTF8'), 'sha256'), 'hex')
      WHERE invited_email = '${targetEmail}' AND status = 'PENDING'
      RETURNING id;
    `).split(/\r?\n/)[0].trim();
    expectFailAs(targetUid, `SELECT public.accept_company_invitation_atomic('${rawTok}');`, 'INTERNAL_ROLE_CANNOT_ACCEPT_INVITATION');
    assert.equal(psql(`SELECT status FROM public.company_invitations WHERE id = '${invId}';`), 'PENDING');
    assert.equal(psql(`SELECT role FROM public.profiles WHERE id = '${targetUid}';`), label);
  }

  // Authorized CLIENT_USER accepts invitation
  const clientTok = `tok_client_${Date.now()}`;
  psqlAs(CORP_ADMIN_UID, `SELECT public.create_company_invitation_atomic('newclient@acme.bo', 'REQUESTER', ARRAY[]::uuid[], 'New Client', NULL);`);
  psql(`
    UPDATE public.company_invitations
    SET token_hash = encode(extensions.digest(convert_to('${clientTok}', 'UTF8'), 'sha256'), 'hex')
    WHERE invited_email = 'newclient@acme.bo' AND status = 'PENDING';
  `);
  const accOut = psqlAs(CLIENT_NEW_UID, `SELECT public.accept_company_invitation_atomic('${clientTok}')->>'success';`);
  assert.equal(accOut, 'true');

  // Rollback & re-apply verification (including exact A7 function restoration)
  psql(fs.readFileSync(RB_B1, 'utf8'));
  assert.equal(psql(`SELECT count(*) FROM pg_proc WHERE proname = 'set_driver_availability_atomic';`), '0');
  const postRollbackAcceptDef = psql(`SELECT pg_get_functiondef('public.accept_company_invitation_atomic(text)'::regprocedure);`);
  assert.equal(postRollbackAcceptDef, preMigAcceptDef, 'Rollback must restore exact pre-migration accept_company_invitation_atomic()');
  assert.equal(psqlAs(DRV1_UID, `SELECT count(*) FROM public.rides WHERE status = 'pending';`), '1');
  psql(fs.readFileSync(MIG_B1, 'utf8'));
  assert.equal(psql(`SELECT count(*) FROM pg_proc WHERE proname = 'set_driver_availability_atomic';`), '1');
  assert.equal(psqlAs(DRV1_UID, `SELECT count(*) FROM public.rides WHERE status = 'pending';`), '0');

  console.log('PG17 PASS [BLOQUE 1 A1+A2+A7 + dual-order concurrency + exact A7 rollback verified]');
} finally {
  try { runDocker(['rm', '-f', CONTAINER]); } catch {}
}
