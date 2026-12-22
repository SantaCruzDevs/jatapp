import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');

const MIG_1A = path.join(APP_DIR, 'supabase', 'migrations', '20261222000003_f07b_b1a_requests_and_storage.sql');
const RB_1A = path.join(APP_DIR, 'supabase', 'migrations', 'rollback', '20261222000003_f07b_b1a_requests_and_storage_rollback.sql');

const CONTAINER = 'jatapp_f07b_b1a_pg17';
const DB = 'jatapp_f07b_b1a_db';
const DB_RB = 'jatapp_f07b_b1a_db_rb';
const PASS = 'pg17_f07b_b1a_local';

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

function expectFail(sql, expectedText, dbName = DB) {
  let failed = false;
  try {
    psql(sql, dbName);
  } catch (err) {
    failed = true;
    const msg = String(err.stderr || err.message || '');
    if (expectedText) {
      assert.ok(msg.includes(expectedText), `Expected "${expectedText}", got: ${msg}`);
    }
  }
  assert.ok(failed, `Expected SQL failure (${expectedText}) but succeeded`);
}

function bootstrapDb(dbName) {
  psql(`
    CREATE EXTENSION IF NOT EXISTS pgcrypto;
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE SCHEMA IF NOT EXISTS storage;
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
    END $$;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    GRANT USAGE ON SCHEMA storage TO service_role;

    CREATE TABLE auth.users (id UUID PRIMARY KEY, email TEXT);
    CREATE TABLE public.profiles (id UUID PRIMARY KEY REFERENCES auth.users(id), full_name TEXT, role TEXT NOT NULL DEFAULT 'CLIENT_USER');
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

    CREATE TABLE storage.buckets (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      public BOOLEAN DEFAULT FALSE,
      file_size_limit BIGINT,
      allowed_mime_types TEXT[]
    );
    CREATE TABLE storage.objects (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      bucket_id TEXT NOT NULL,
      name TEXT NOT NULL,
      metadata JSONB DEFAULT '{}'::jsonb
    );
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    GRANT ALL ON storage.objects TO service_role;
    GRANT ALL ON storage.buckets TO service_role;

    CREATE OR REPLACE FUNCTION public.update_updated_at_column()
    RETURNS TRIGGER LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at = now(); RETURN NEW; END; $$;
  `, dbName);

  psql(fs.readFileSync(MIG_1A, 'utf8'), dbName);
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

  const u1 = '00000000-0000-0000-0000-000000000001';
  const u2 = '00000000-0000-0000-0000-000000000002';
  const adm = '00000000-0000-0000-0000-000000000099';
  psql(`
    INSERT INTO auth.users (id, email) VALUES ('${u1}', 'u1@test.com'), ('${u2}', 'u2@test.com'), ('${adm}', 'adm@test.com');
    INSERT INTO public.profiles (id, full_name, role) VALUES ('${u1}', 'U1', 'CLIENT_USER'), ('${u2}', 'U2', 'CLIENT_USER'), ('${adm}', 'ADM', 'ADMIN');
  `);

  // 1. Bucket privado configurado correctamente
  const bkt = psql(`SELECT public::text || '|' || file_size_limit || '|' || array_to_string(allowed_mime_types, ',') FROM storage.buckets WHERE id = 'driver-onboarding-docs';`);
  assert.equal(bkt, 'false|5242880|image/jpeg,image/png,image/webp');

  // 2. Constraints de blood_type, moto_displacement_cc, status, rejected reason
  expectFail(`INSERT INTO public.driver_registration_requests (user_id, blood_type) VALUES ('${u1}', 'INVALID');`, 'driver_registration_requests_blood_type_check');
  expectFail(`INSERT INTO public.driver_registration_requests (user_id, moto_displacement_cc) VALUES ('${u1}', 10);`, 'driver_registration_requests_moto_displacement_cc_check');
  expectFail(`INSERT INTO public.driver_registration_requests (user_id, status) VALUES ('${u1}', 'REJECTED');`, 'drr_rejected_requires_reason');

  // 3. Borrador incompleto permitido y única solicitud abierta por usuario
  const req1 = psql(`INSERT INTO public.driver_registration_requests (user_id, full_name, national_id, moto_plate) VALUES ('${u1}', 'Juan', '123456', 'ABC-123') RETURNING id;`);
  expectFail(`INSERT INTO public.driver_registration_requests (user_id, attempt_number) VALUES ('${u1}', 2);`, 'idx_drr_single_open_per_user');

  // 4. Transición a PENDING e inmutabilidad posterior al envío
  psql(`UPDATE public.driver_registration_requests SET status = 'PENDING', submitted_at = now() WHERE id = '${req1}';`);
  expectFail(`UPDATE public.driver_registration_requests SET driver_photo_path = 'hacked.jpg' WHERE id = '${req1}';`, 'SUBMITTED_REQUEST_PAYLOAD_IMMUTABLE');

  // 5. Colisión de CI y Placa en solicitudes PENDING/APPROVED
  expectFail(`INSERT INTO public.driver_registration_requests (user_id, status, national_id, moto_plate) VALUES ('${u2}', 'PENDING', ' 123456 ', 'XYZ-999');`, 'idx_drr_active_national_id');
  expectFail(`INSERT INTO public.driver_registration_requests (user_id, status, national_id, moto_plate) VALUES ('${u2}', 'PENDING', '999999', ' abc-123 ');`, 'idx_drr_active_moto_plate');

  // 6. Rechazo permite nuevo intento (attempt_number = 2) preservando historial
  psql(`UPDATE public.driver_registration_requests SET status = 'REJECTED', rejection_reason = 'Foto borrosa', reviewed_by = '${adm}', reviewed_at = now() WHERE id = '${req1}';`);
  expectFail(`UPDATE public.driver_registration_requests SET status = 'PENDING' WHERE id = '${req1}';`, 'TERMINAL_REQUEST_IMMUTABLE');
  const req2 = psql(`INSERT INTO public.driver_registration_requests (user_id, attempt_number, previous_request_id, status) VALUES ('${u1}', 2, '${req1}', 'DRAFT') RETURNING id;`);
  assert.ok(req2);

  // 7. RLS bloquea acceso directo a authenticated y anon
  expectFail(`BEGIN; SET LOCAL ROLE authenticated; SELECT * FROM public.driver_registration_requests; COMMIT;`, 'permission denied');
  expectFail(`BEGIN; SET LOCAL ROLE anon; SELECT * FROM public.driver_registration_requests; COMMIT;`, 'permission denied');

  // 8. Audit log action_check acepta ONBOARDING_APPROVED y ONBOARDING_REJECTED con identity audit_seq
  const seq1 = psql(`INSERT INTO public.user_lifecycle_audit_log (target_profile_id, actor_profile_id, action) VALUES ('${u1}', '${adm}', 'ONBOARDING_APPROVED') RETURNING audit_seq;`);
  const seq2 = psql(`INSERT INTO public.user_lifecycle_audit_log (target_profile_id, actor_profile_id, action) VALUES ('${u1}', '${adm}', 'ONBOARDING_REJECTED') RETURNING audit_seq;`);
  assert.equal(Number(seq2), Number(seq1) + 1);

  // 9. Rollback en DB_RB
  psql(fs.readFileSync(RB_1A, 'utf8'), DB_RB);
  assert.equal(psql(`SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tablename = 'driver_registration_requests';`, DB_RB), '0');
  assert.equal(psql(`SELECT count(*) FROM storage.buckets WHERE id = 'driver-onboarding-docs';`, DB_RB), '0');

  console.log('F07B_B1A_PG17_ALL_PASS');
} finally {
  try { runDocker(['rm', '-f', CONTAINER]); } catch {}
}
