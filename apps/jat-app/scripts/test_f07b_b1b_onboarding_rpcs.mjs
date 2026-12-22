import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');

const MIG_D063 = path.join(APP_DIR, 'supabase', 'migrations', '20261216000001_d063_driver_movil_number_assignment_and_edit.sql');
const MIG_F05_A = path.join(APP_DIR, 'supabase', 'migrations', '20261222000001_f05_a_global_logout_session_cutoff.sql');
const MIG_B0 = path.join(APP_DIR, 'supabase', 'migrations', '20261222000002_f07b_b0_identity_hardening.sql');
const MIG_1A = path.join(APP_DIR, 'supabase', 'migrations', '20261222000003_f07b_b1a_requests_and_storage.sql');
const MIG_1B = path.join(APP_DIR, 'supabase', 'migrations', '20261222000004_f07b_b1b_onboarding_rpcs.sql');
const RB_1B = path.join(APP_DIR, 'supabase', 'migrations', 'rollback', '20261222000004_f07b_b1b_onboarding_rpcs_rollback.sql');

const CONTAINER = 'jatapp_f07b_b1b_pg17';
const DB = 'jatapp_f07b_b1b_db';
const DB_RB = 'jatapp_f07b_b1b_db_rb';
const PASS = 'pg17_f07b_b1b_local';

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

function psqlAs(userId, sessionId, iat, sql, dbName = DB) {
  return psql(`
    BEGIN;
    SELECT set_config('request.jwt.claims', '{"sub":"${userId}","role":"authenticated","iat":${iat},"session_id":"${sessionId}"}', true);
    SET LOCAL ROLE authenticated;
    ${sql}
    COMMIT;
  `, dbName);
}

function psqlAsAsync(userId, sessionId, iat, sql, dbName = DB) {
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
      SELECT set_config('request.jwt.claims', '{"sub":"${userId}","role":"authenticated","iat":${iat},"session_id":"${sessionId}"}', true);
      SET LOCAL ROLE authenticated;
      ${sql}
      COMMIT;
    `);
    child.stdin.end();
  });
}

function expectFailAs(userId, sessionId, iat, sql, expectedMsg, dbName = DB) {
  let failed = false;
  try {
    psqlAs(userId, sessionId, iat, sql, dbName);
  } catch (err) {
    failed = true;
    const msg = String(err.stderr || err.message || '');
    if (expectedMsg) {
      assert.ok(msg.includes(expectedMsg), `Expected "${expectedMsg}", got: ${msg}`);
    }
  }
  assert.ok(failed, `Expected failure (${expectedMsg}) but succeeded`);
}

function bootstrapDb(dbName) {
  psql(`
    CREATE EXTENSION IF NOT EXISTS pgcrypto;
    CREATE SCHEMA IF NOT EXISTS extensions;
    CREATE OR REPLACE FUNCTION extensions.digest(bytea, text)
    RETURNS bytea LANGUAGE sql IMMUTABLE AS $$ SELECT public.digest($1, $2); $$;

    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE SCHEMA IF NOT EXISTS storage;
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
    END $$;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    GRANT USAGE ON SCHEMA auth TO postgres, service_role;
    GRANT USAGE ON SCHEMA storage TO service_role;
    GRANT USAGE ON SCHEMA extensions TO postgres, service_role, authenticated;

    CREATE TABLE auth.users (id UUID PRIMARY KEY, email TEXT, raw_user_meta_data JSONB DEFAULT '{}'::jsonb);
    CREATE TABLE auth.sessions (id UUID PRIMARY KEY, user_id UUID NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
    CREATE OR REPLACE FUNCTION auth.uid() RETURNS UUID LANGUAGE sql STABLE AS $$
      SELECT NULLIF(current_setting('request.jwt.claims', true)::jsonb ->> 'sub', '')::uuid;
    $$;
    CREATE OR REPLACE FUNCTION auth.jwt() RETURNS JSONB LANGUAGE sql STABLE AS $$
      SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), ''), '{}')::jsonb;
    $$;

    CREATE TABLE public.profiles (
      id UUID PRIMARY KEY REFERENCES auth.users(id),
      full_name TEXT NOT NULL DEFAULT 'User',
      phone TEXT,
      role TEXT NOT NULL DEFAULT 'CLIENT_USER',
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
      password_changed_at TIMESTAMPTZ,
      token_valid_after TIMESTAMPTZ NOT NULL DEFAULT '-infinity'::timestamptz,
      deactivated_at TIMESTAMPTZ,
      deactivated_by UUID,
      deactivation_reason TEXT,
      reactivated_at TIMESTAMPTZ,
      reactivated_by UUID,
      updated_at TIMESTAMPTZ DEFAULT now()
    );

    CREATE TABLE public.drivers (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      profile_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
      movil_number INTEGER NOT NULL,
      vehicle_type VARCHAR NOT NULL,
      vehicle_plate VARCHAR NOT NULL,
      zone VARCHAR NOT NULL,
      rating NUMERIC DEFAULT 5.00,
      status VARCHAR DEFAULT 'available',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    CREATE TABLE public.rides (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), driver_id UUID, status TEXT);
    CREATE TABLE public.user_lifecycle_audit_log (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      audit_seq BIGINT GENERATED ALWAYS AS IDENTITY NOT NULL,
      target_profile_id UUID NOT NULL REFERENCES public.profiles(id),
      actor_profile_id UUID NOT NULL REFERENCES public.profiles(id),
      action TEXT NOT NULL,
      reason TEXT,
      previous_values JSONB,
      new_values JSONB,
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
      CONSTRAINT user_lifecycle_audit_log_action_check CHECK (
        action = ANY (ARRAY['CREATED','PASSWORD_RESET','DEACTIVATED','REACTIVATED','ROLE_CHANGED','PROFILE_UPDATED'])
      )
    );
    CREATE TABLE public.auth_logout_operations (
      id UUID PRIMARY KEY, user_id UUID NOT NULL, cutoff_at TIMESTAMPTZ NOT NULL,
      source_session_id UUID, transport TEXT NOT NULL, status TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT now()
    );
    CREATE TABLE public.companies (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), business_name TEXT, parent_company_id UUID, status TEXT DEFAULT 'active');
    CREATE TABLE public.customers (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), full_name TEXT, phone TEXT, email TEXT, company_id UUID, root_company_id UUID, user_id UUID, is_active BOOLEAN DEFAULT TRUE);
    CREATE TABLE public.company_users (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), company_id UUID, profile_id UUID, root_company_id UUID, corporate_role TEXT, customer_id UUID, is_active BOOLEAN DEFAULT TRUE);
    CREATE TABLE public.company_invitations (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), root_company_id UUID, invited_email TEXT, invited_full_name TEXT, invited_phone TEXT, corporate_role TEXT, token_hash TEXT UNIQUE, status TEXT, expires_at TIMESTAMPTZ, invited_by UUID, auth_provisioning_state TEXT, accepted_by UUID, accepted_at TIMESTAMPTZ);
    CREATE TABLE public.company_invitation_branches (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), invitation_id UUID, branch_company_id UUID);
    CREATE TABLE public.company_user_branches (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), company_user_id UUID, branch_company_id UUID, status TEXT, granted_by UUID);

    CREATE TABLE storage.buckets (id TEXT PRIMARY KEY, name TEXT NOT NULL, public BOOLEAN DEFAULT FALSE, file_size_limit BIGINT, allowed_mime_types TEXT[]);
    CREATE TABLE storage.objects (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id TEXT NOT NULL, name TEXT NOT NULL, metadata JSONB DEFAULT '{}'::jsonb);
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    GRANT ALL ON storage.objects TO service_role;
    GRANT ALL ON storage.buckets TO service_role;

    CREATE OR REPLACE FUNCTION public.update_updated_at_column() RETURNS TRIGGER LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at = now(); RETURN NEW; END; $$;
    CREATE OR REPLACE FUNCTION public.get_user_role() RETURNS VARCHAR LANGUAGE sql STABLE SECURITY DEFINER AS $$
      SELECT role::varchar FROM public.profiles WHERE id = auth.uid();
    $$;
    CREATE OR REPLACE FUNCTION public.is_active_account() RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT TRUE; $$;

    CREATE OR REPLACE FUNCTION public.protect_profile_security_columns()
    RETURNS TRIGGER LANGUAGE plpgsql AS $$
    DECLARE v_jwt_role TEXT;
    BEGIN
      IF (NEW.is_active IS DISTINCT FROM OLD.is_active OR NEW.token_valid_after IS DISTINCT FROM OLD.token_valid_after) THEN
        v_jwt_role := COALESCE(auth.jwt() ->> 'role', '');
        IF v_jwt_role = 'service_role' OR (v_jwt_role = '' AND session_user IN ('postgres', 'supabase_admin')) THEN RETURN NEW; END IF;
        RAISE EXCEPTION 'Permiso denegado: Las columnas de seguridad...' USING ERRCODE = '42501';
      END IF;
      RETURN NEW;
    END; $$;
    CREATE TRIGGER trg_protect_profile_security_columns BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.protect_profile_security_columns();
    GRANT SELECT, INSERT, UPDATE ON public.profiles TO service_role;
    GRANT SELECT ON public.profiles TO authenticated;
  `, dbName);

  psql(fs.readFileSync(MIG_D063, 'utf8'), dbName);
  psql(`
    DROP TRIGGER IF EXISTS trg_drivers_assign_movil ON public.drivers;
    CREATE TRIGGER trg_drivers_assign_movil
      BEFORE INSERT ON public.drivers
      FOR EACH ROW EXECUTE FUNCTION public.assign_next_movil_number_trigger();
  `, dbName);
  psql(fs.readFileSync(MIG_F05_A, 'utf8'), dbName);
  psql(fs.readFileSync(MIG_B0, 'utf8'), dbName);
  psql(fs.readFileSync(MIG_1A, 'utf8'), dbName);
  psql(fs.readFileSync(MIG_1B, 'utf8'), dbName);
}

try {
  try { runDocker(['rm', '-f', CONTAINER]); } catch {}
  runDocker(['run', '-d', '--name', CONTAINER, '-e', `POSTGRES_PASSWORD=${PASS}`, 'postgres:17-alpine']);
  for (let i = 0; i < 30; i++) {
    try { runDocker(['exec', CONTAINER, 'pg_isready', '-U', 'postgres']); break; }
    catch { await new Promise((r) => setTimeout(r, 500)); }
  }
  psql(`CREATE DATABASE ${DB};`, 'postgres');
  psql(`CREATE DATABASE ${DB_RB};`, 'postgres');
  bootstrapDb(DB);
  bootstrapDb(DB_RB);

  const nowEpoch = Math.floor(Date.now() / 1000);
  const adm = '10000000-0000-0000-0000-000000000001';
  const op = '10000000-0000-0000-0000-000000000002';
  const app1 = '20000000-0000-0000-0000-000000000001';
  const app2 = '20000000-0000-0000-0000-000000000002';
  const existingDrvUid = '20000000-0000-0000-0000-000000000099';
  const sessAdm = '30000000-0000-0000-0000-000000000001';
  const sessOp = '30000000-0000-0000-0000-000000000002';
  const sessApp1 = '40000000-0000-0000-0000-000000000001';
  const sessApp2 = '40000000-0000-0000-0000-000000000002';

  psql(`
    INSERT INTO auth.users (id, email) VALUES
      ('${adm}', 'adm@jat.com'), ('${op}', 'op@jat.com'),
      ('${app1}', 'app1@jat.com'), ('${app2}', 'app2@jat.com'), ('${existingDrvUid}', 'drv@jat.com');
    INSERT INTO public.profiles (id, full_name, role, is_active) VALUES
      ('${adm}', 'Admin', 'ADMIN', TRUE),
      ('${op}', 'Operator', 'OPERATOR', TRUE),
      ('${app1}', 'Aspirante 1', 'CLIENT_USER', FALSE),
      ('${app2}', 'Aspirante 2', 'CLIENT_USER', FALSE),
      ('${existingDrvUid}', 'Driver Existente', 'DRIVER', TRUE);
    INSERT INTO auth.sessions (id, user_id, created_at) VALUES
      ('${sessAdm}', '${adm}', to_timestamp(${nowEpoch - 5})),
      ('${sessOp}', '${op}', to_timestamp(${nowEpoch - 5})),
      ('${sessApp1}', '${app1}', to_timestamp(${nowEpoch - 5})),
      ('${sessApp2}', '${app2}', to_timestamp(${nowEpoch - 5}));
    INSERT INTO public.drivers (profile_id, movil_number, vehicle_type, vehicle_plate, zone, status)
    VALUES ('${existingDrvUid}', 1, 'Moto', 'EXIST-01', 'Centro', 'available');
  `);

  // 1. Solicitud incompleta falla en submit
  const req1 = psql(`INSERT INTO public.driver_registration_requests (user_id, full_name) VALUES ('${app1}', 'Carlos Perez') RETURNING id;`);
  expectFailAs(app1, sessApp1, nowEpoch, `SELECT public.submit_driver_registration_request('${req1}');`, 'INVALID_NATIONAL_ID');

  // 2. Completar campos pero SIN fotos en Storage -> falla
  const drvPath1 = `${app1}/${req1}/driver_photo.jpg`;
  const motoPath1 = `${app1}/${req1}/moto_photo.jpg`;
  psql(`
    UPDATE public.driver_registration_requests SET
      national_id = '9876543', birth_date = '1995-05-10', phone = '70011223', blood_type = 'O+',
      driver_photo_path = '${drvPath1}', moto_photo_path = '${motoPath1}',
      moto_brand = 'Honda', moto_model = 'XR150', moto_displacement_cc = 150, moto_plate = 'MOTO-101',
      emergency_contact_name = 'Maria Perez', emergency_contact_phone = '70099887', emergency_contact_relation = 'Madre'
    WHERE id = '${req1}';
  `);
  expectFailAs(app1, sessApp1, nowEpoch, `SELECT public.submit_driver_registration_request('${req1}');`, 'DRIVER_PHOTO_MISSING_OR_INVALID');

  // 3. Subir fotos válidas a storage.objects y enviar (submit concurrente)
  psql(`
    INSERT INTO storage.objects (bucket_id, name, metadata) VALUES
      ('driver-onboarding-docs', '${drvPath1}', '{"mimetype":"image/jpeg","size":120000}'::jsonb),
      ('driver-onboarding-docs', '${motoPath1}', '{"mimetype":"image/png","size":220000}'::jsonb);
  `);
  const [subA, subB] = await Promise.all([
    psqlAsAsync(app1, sessApp1, nowEpoch, `SELECT public.submit_driver_registration_request('${req1}')::text;`),
    psqlAsAsync(app1, sessApp1, nowEpoch, `SELECT public.submit_driver_registration_request('${req1}')::text;`),
  ]);
  const subSuccessCount = [subA, subB].filter((r) => r.code === 0).length;
  assert.equal(subSuccessCount, 1, `Concurrent submit must succeed exactly once, got A=${subA.code} B=${subB.code}`);
  console.log('PASS: Submit validation + missing photo check + concurrent submit');

  // 4. Rechazo con motivo corto falla, rechazo válido funciona + reenvío
  expectFailAs(adm, sessAdm, nowEpoch, `SELECT public.reject_driver_registration_request('${req1}', 'corto');`, 'INVALID_REJECTION_REASON');
  psqlAs(adm, sessAdm, nowEpoch, `SELECT public.reject_driver_registration_request('${req1}', 'La fotografía de la placa no es legible.');`);
  assert.equal(psql(`SELECT status FROM public.driver_registration_requests WHERE id = '${req1}';`), 'REJECTED');
  assert.equal(psql(`SELECT count(*) FROM public.user_lifecycle_audit_log WHERE target_profile_id = '${app1}' AND action = 'ONBOARDING_REJECTED';`), '1');

  // Reenvío intento 2
  const req1_v2 = psql(`INSERT INTO public.driver_registration_requests (user_id, attempt_number, previous_request_id, full_name, national_id, birth_date, phone, blood_type, moto_brand, moto_model, moto_displacement_cc, moto_plate, emergency_contact_name, emergency_contact_phone, emergency_contact_relation) VALUES ('${app1}', 2, '${req1}', 'Carlos Perez', '9876543', '1995-05-10', '70011223', 'O+', 'Honda', 'XR150', 150, 'MOTO-101', 'Maria Perez', '70099887', 'Madre') RETURNING id;`);
  const drvPath2 = `${app1}/${req1_v2}/driver_photo.jpg`;
  const motoPath2 = `${app1}/${req1_v2}/moto_photo.jpg`;
  psql(`
    UPDATE public.driver_registration_requests SET driver_photo_path = '${drvPath2}', moto_photo_path = '${motoPath2}' WHERE id = '${req1_v2}';
    INSERT INTO storage.objects (bucket_id, name, metadata) VALUES
      ('driver-onboarding-docs', '${drvPath2}', '{"mimetype":"image/jpeg","size":120000}'::jsonb),
      ('driver-onboarding-docs', '${motoPath2}', '{"mimetype":"image/jpeg","size":150000}'::jsonb);
  `);
  psqlAs(app1, sessApp1, nowEpoch, `SELECT public.submit_driver_registration_request('${req1_v2}');`);
  console.log('PASS: Rejection + ONBOARDING_REJECTED audit + Resubmission attempt 2');

  // 5. Pruebas negativas de aprobación (RBAC, zona ausente/inválida, móvil duplicado con rollback)
  expectFailAs(op, sessOp, nowEpoch, `SELECT public.approve_driver_registration_request('${req1_v2}', 'Equipetrol', 'auto', NULL);`, 'FORBIDDEN_APPROVAL_ROLE');
  expectFailAs(adm, sessAdm, nowEpoch, `SELECT public.approve_driver_registration_request('${req1_v2}', '', 'auto', NULL);`, 'INVALID_DRIVER_ZONE');
  expectFailAs(adm, sessAdm, nowEpoch, `SELECT public.approve_driver_registration_request('${req1_v2}', 'A', 'auto', NULL);`, 'INVALID_DRIVER_ZONE');
  expectFailAs(adm, sessAdm, nowEpoch, `SELECT public.approve_driver_registration_request('${req1_v2}', 'Equipetrol', 'manual', 1);`, 'MOVIL_NUMBER_ALREADY_IN_USE');

  // Verificar que tras fallo de móvil duplicado no hubo aprobación parcial
  assert.equal(psql(`SELECT role || '|' || is_active FROM public.profiles WHERE id = '${app1}';`), 'CLIENT_USER|false');
  assert.equal(psql(`SELECT count(*) FROM public.drivers WHERE profile_id = '${app1}';`), '0');
  assert.equal(psql(`SELECT status FROM public.driver_registration_requests WHERE id = '${req1_v2}';`), 'PENDING');
  assert.equal(psql(`SELECT count(*) FROM public.user_lifecycle_audit_log WHERE target_profile_id = '${app1}' AND action = 'ONBOARDING_APPROVED';`), '0');
  console.log('PASS: RBAC + Zone validation + Atomic rollback on duplicate movil');

  // 6. Doble aprobación concurrente (solo 1 gana; status='offline', D-063 auto -> movil 2)
  const [appA, appB] = await Promise.all([
    psqlAsAsync(adm, sessAdm, nowEpoch, `SELECT public.approve_driver_registration_request('${req1_v2}', 'Equipetrol', 'auto', NULL)::text;`),
    psqlAsAsync(adm, sessAdm, nowEpoch, `SELECT public.approve_driver_registration_request('${req1_v2}', 'Equipetrol', 'auto', NULL)::text;`),
  ]);
  assert.equal([appA, appB].filter((r) => r.code === 0).length, 1, `Double approval must succeed only once: A=${JSON.stringify(appA)} B=${JSON.stringify(appB)}`);
  assert.equal(psql(`SELECT role || '|' || is_active FROM public.profiles WHERE id = '${app1}';`), 'DRIVER|true');
  assert.equal(psql(`SELECT movil_number || '|' || status || '|' || zone FROM public.drivers WHERE profile_id = '${app1}';`), '2|offline|Equipetrol');
  assert.equal(psql(`SELECT status || '|' || assigned_movil_number FROM public.driver_registration_requests WHERE id = '${req1_v2}';`), 'APPROVED|2');
  assert.equal(psql(`SELECT count(*) FROM public.user_lifecycle_audit_log WHERE target_profile_id = '${app1}' AND action = 'ONBOARDING_APPROVED';`), '1');
  console.log('PASS: Concurrent double approval + D-063 movil=2 + offline + Equipetrol + audit_seq');

  // 7. Rollback 1B en DB_RB
  psql(fs.readFileSync(RB_1B, 'utf8'), DB_RB);
  assert.equal(psql(`SELECT count(*) FROM pg_proc WHERE proname IN ('submit_driver_registration_request','approve_driver_registration_request','reject_driver_registration_request');`, DB_RB), '0');
  console.log('PASS: Rollback DB_RB cleanly drops B1B RPCs');
  console.log('F07B_B1B_PG17_ALL_PASS');
} finally {
  try { runDocker(['rm', '-f', CONTAINER]); } catch {}
}
