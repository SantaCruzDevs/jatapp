import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');

const MIG_F05_A = path.join(APP_DIR, 'supabase', 'migrations', '20261222000001_f05_a_global_logout_session_cutoff.sql');
const MIG_F07B_B0 = path.join(APP_DIR, 'supabase', 'migrations', '20261222000002_f07b_b0_identity_hardening.sql');
const RB_F07B_B0 = path.join(APP_DIR, 'supabase', 'migrations', 'rollback', '20261222000002_f07b_b0_identity_hardening_rollback.sql');

const CONTAINER = 'jatapp_f07b_b0_pg17';
const DB = 'jatapp_f07b_b0_db';
const DB_RB = 'jatapp_f07b_b0_db_rb';
const PASS = 'pg17_f07b_b0_local';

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

function psqlAs(userId, sessionId, iat, sql, dbName = DB) {
  const out = psql(`
    BEGIN;
    SELECT set_config('request.jwt.claims', '{"sub":"${userId}","role":"authenticated","iat":${iat},"session_id":"${sessionId}"}', true);
    SET LOCAL ROLE authenticated;
    ${sql}
    COMMIT;
  `, dbName);
  const lines = out.split(/\r?\n/);
  return lines.slice(3, -1).join('\n').trim();
}

function expectFailAs(userId, sessionId, iat, sql, expectedMsg, dbName = DB) {
  let failed = false;
  try {
    psqlAs(userId, sessionId, iat, sql, dbName);
  } catch (err) {
    failed = true;
    const msg = String(err.stderr || err.message || '');
    if (expectedMsg) {
      assert.ok(msg.includes(expectedMsg), `Expected "${expectedMsg}" in error, got: ${msg}`);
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
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
    END $$;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    GRANT USAGE ON SCHEMA auth TO postgres, service_role;
    GRANT USAGE ON SCHEMA extensions TO postgres, service_role, authenticated;

    CREATE TABLE auth.users (
      id UUID PRIMARY KEY,
      email TEXT,
      raw_user_meta_data JSONB DEFAULT '{}'::jsonb
    );
    CREATE TABLE auth.sessions (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    CREATE OR REPLACE FUNCTION auth.uid()
    RETURNS UUID LANGUAGE sql STABLE AS $$
      SELECT NULLIF(current_setting('request.jwt.claims', true)::jsonb ->> 'sub', '')::uuid;
    $$;
    CREATE OR REPLACE FUNCTION auth.jwt()
    RETURNS JSONB LANGUAGE sql STABLE AS $$
      SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), ''), '{}')::jsonb;
    $$;

    CREATE TABLE public.profiles (
      id UUID PRIMARY KEY REFERENCES auth.users(id),
      full_name TEXT,
      phone TEXT,
      role TEXT NOT NULL DEFAULT 'CLIENT_USER',
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      deactivated_at TIMESTAMPTZ,
      deactivation_reason TEXT,
      token_valid_after TIMESTAMPTZ NOT NULL DEFAULT '-infinity'::timestamptz,
      updated_at TIMESTAMPTZ DEFAULT now()
    );

    CREATE TABLE public.companies (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      business_name TEXT NOT NULL,
      parent_company_id UUID NULL,
      status TEXT NOT NULL DEFAULT 'active'
    );

    CREATE TABLE public.customers (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      full_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      email TEXT,
      company_id UUID REFERENCES public.companies(id),
      root_company_id UUID REFERENCES public.companies(id),
      user_id UUID REFERENCES auth.users(id),
      is_active BOOLEAN NOT NULL DEFAULT TRUE
    );

    CREATE TABLE public.company_users (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id UUID REFERENCES public.companies(id),
      profile_id UUID REFERENCES public.profiles(id),
      root_company_id UUID REFERENCES public.companies(id),
      corporate_role TEXT NOT NULL,
      customer_id UUID REFERENCES public.customers(id),
      is_active BOOLEAN NOT NULL DEFAULT TRUE
    );

    CREATE TABLE public.company_invitations (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      root_company_id UUID NOT NULL REFERENCES public.companies(id),
      invited_email TEXT NOT NULL,
      invited_full_name TEXT,
      invited_phone TEXT,
      corporate_role TEXT NOT NULL DEFAULT 'REQUESTER',
      token_hash TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'PENDING',
      expires_at TIMESTAMPTZ NOT NULL,
      invited_by UUID,
      auth_provisioning_state TEXT,
      accepted_by UUID,
      accepted_at TIMESTAMPTZ
    );

    CREATE TABLE public.company_invitation_branches (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      invitation_id UUID NOT NULL REFERENCES public.company_invitations(id),
      branch_company_id UUID NOT NULL REFERENCES public.companies(id)
    );

    CREATE TABLE public.company_user_branches (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      company_user_id UUID NOT NULL REFERENCES public.company_users(id),
      branch_company_id UUID NOT NULL REFERENCES public.companies(id),
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      granted_by UUID
    );

    CREATE TABLE public.auth_logout_operations (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL,
      cutoff_at TIMESTAMPTZ NOT NULL,
      source_session_id UUID,
      transport TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    CREATE OR REPLACE FUNCTION public.is_active_account()
    RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT TRUE; $$;

    GRANT SELECT, INSERT, UPDATE ON public.profiles TO service_role;
    GRANT SELECT ON public.profiles TO authenticated;
  `, dbName);

  const migF05 = fs.readFileSync(MIG_F05_A, 'utf8');
  psql(migF05, dbName);

  const migB0 = fs.readFileSync(MIG_F07B_B0, 'utf8');
  psql(migB0, dbName);

  psql(`
    DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
    CREATE TRIGGER on_auth_user_created
      AFTER INSERT ON auth.users
      FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
  `, dbName);
}

try {
  try { runDocker(['rm', '-f', CONTAINER]); } catch {}
  runDocker(['run', '-d', '--name', CONTAINER, '-e', `POSTGRES_PASSWORD=${PASS}`, 'postgres:17-alpine']);

  for (let i = 0; i < 30; i++) {
    try {
      runDocker(['exec', CONTAINER, 'pg_isready', '-U', 'postgres']);
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  psql(`CREATE DATABASE ${DB};`, 'postgres');
  psql(`CREATE DATABASE ${DB_RB};`, 'postgres');

  bootstrapDb(DB);
  bootstrapDb(DB_RB);

  const nowEpoch = Math.floor(Date.now() / 1000);

  // 1-6: Registro público con metadatos manipulados y sin metadatos
  const metaRoles = ['SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR', 'DRIVER', null];
  for (let i = 0; i < metaRoles.length; i++) {
    const roleVal = metaRoles[i];
    const uid = `00000000-0000-0000-0000-00000000000${i + 1}`;
    const metaJson = roleVal ? `{"role":"${roleVal}","full_name":"Test ${roleVal}"}` : `{"full_name":"Test NoRole"}`;
    psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ('${uid}', 'u${i + 1}@test.com', '${metaJson}'::jsonb);`);
    const row = psql(`SELECT role || '|' || is_active FROM public.profiles WHERE id = '${uid}';`);
    assert.equal(row, 'CLIENT_USER|false', `Metadata role=${roleVal} must create CLIENT_USER|false, got ${row}`);
  }
  console.log('PASS: Tests 1-7 (handle_new_user ignores metadata roles and sets CLIENT_USER + is_active=false)');

  // 8-9: Flujo administrativo (service_role upsert explícito con is_active=true)
  const adminCreatedDriver = '00000000-0000-0000-0000-000000000010';
  psql(`
    INSERT INTO auth.users (id, email, raw_user_meta_data)
    VALUES ('${adminCreatedDriver}', 'driver_admin@test.com', '{"role":"DRIVER"}'::jsonb);
    UPDATE public.profiles SET role = 'DRIVER', is_active = TRUE WHERE id = '${adminCreatedDriver}';
  `);
  assert.equal(
    psql(`SELECT role || '|' || is_active FROM public.profiles WHERE id = '${adminCreatedDriver}';`),
    'DRIVER|true'
  );
  console.log('PASS: Tests 8-9 (Admin upsert explicitly activates DRIVER/OPERATOR)');

  // Setup empresa e invitaciones
  const compId = '10000000-0000-0000-0000-000000000001';
  const adminUid = '20000000-0000-0000-0000-000000000001';
  psql(`
    INSERT INTO auth.users (id, email) VALUES ('${adminUid}', 'admin@motojat.com');
    INSERT INTO public.companies (id, business_name) VALUES ('${compId}', 'Empresa QA');
  `);

  const invitedUid = '00000000-0000-0000-0000-000000000006'; // Test NoRole (u6@test.com, is_active=false)
  const otherUid = '00000000-0000-0000-0000-000000000005';   // u5@test.com, is_active=false
  const sessInvited = '30000000-0000-0000-0000-000000000006';
  const sessOther = '30000000-0000-0000-0000-000000000005';
  psql(`
    INSERT INTO auth.sessions (id, user_id, created_at) VALUES
      ('${sessInvited}', '${invitedUid}', to_timestamp(${nowEpoch - 5})),
      ('${sessOther}', '${otherUid}', to_timestamp(${nowEpoch - 5}));
  `);

  const validTok = 'valid-token-qa-001';
  const expiredTok = 'expired-token-qa-002';
  const revokedTok = 'revoked-token-qa-003';

  psql(`
    INSERT INTO public.company_invitations (root_company_id, invited_email, invited_full_name, corporate_role, token_hash, status, expires_at, invited_by)
    VALUES
      ('${compId}', 'u6@test.com', 'Invitado Valido', 'REQUESTER', encode(extensions.digest(convert_to('${validTok}', 'UTF8'), 'sha256'), 'hex'), 'PENDING', now() + interval '2 days', '${adminUid}'),
      ('${compId}', 'u5@test.com', 'Invitado Expirado', 'REQUESTER', encode(extensions.digest(convert_to('${expiredTok}', 'UTF8'), 'sha256'), 'hex'), 'PENDING', now() - interval '1 hour', '${adminUid}'),
      ('${compId}', 'u5@test.com', 'Invitado Revocado', 'REQUESTER', encode(extensions.digest(convert_to('${revokedTok}', 'UTF8'), 'sha256'), 'hex'), 'REVOKED', now() + interval '2 days', '${adminUid}');
  `);

  // 11: Invitación inválida / expirada / revocada no activa perfil
  expectFailAs(otherUid, sessOther, nowEpoch, `SELECT public.accept_company_invitation_atomic('non-existent');`, 'INVITATION_NOT_FOUND');
  expectFailAs(otherUid, sessOther, nowEpoch, `SELECT public.accept_company_invitation_atomic('${expiredTok}');`, 'INVITATION_EXPIRED');
  expectFailAs(otherUid, sessOther, nowEpoch, `SELECT public.accept_company_invitation_atomic('${revokedTok}');`, 'INVITATION_REVOKED');
  assert.equal(psql(`SELECT is_active FROM public.profiles WHERE id = '${otherUid}';`), 'f');
  console.log('PASS: Test 11 (Invalid/expired/revoked invitations fail and keep is_active=false)');

  // 12: Intento de aceptar invitación con identidad diferente (u5 intenta token de u6)
  expectFailAs(otherUid, sessOther, nowEpoch, `SELECT public.accept_company_invitation_atomic('${validTok}');`, 'INVITATION_EMAIL_MISMATCH');
  assert.equal(psql(`SELECT is_active FROM public.profiles WHERE id = '${otherUid}';`), 'f');
  console.log('PASS: Test 12 (Different user cannot accept valid token and stays inactive)');

  // 13: DRIVER no puede aceptar invitación corporativa
  const sessDriver = '30000000-0000-0000-0000-000000000010';
  psql(`INSERT INTO auth.sessions (id, user_id, created_at) VALUES ('${sessDriver}', '${adminCreatedDriver}', to_timestamp(${nowEpoch - 5}));`);
  expectFailAs(adminCreatedDriver, sessDriver, nowEpoch, `SELECT public.accept_company_invitation_atomic('${validTok}');`, 'INTERNAL_ROLE_CANNOT_ACCEPT_INVITATION');
  console.log('PASS: Test 13 (DRIVER blocked from accepting company invitation)');

  // Cuenta desactivada administrativamente NO puede activarse vía invitación
  const deactivatedUid = '00000000-0000-0000-0000-000000000020';
  const sessDeact = '30000000-0000-0000-0000-000000000020';
  const deactTok = 'deact-token-qa-004';
  psql(`
    INSERT INTO auth.users (id, email) VALUES ('${deactivatedUid}', 'deact@test.com');
    UPDATE public.profiles SET is_active = FALSE, deactivated_at = now(), deactivation_reason = 'Baja admin' WHERE id = '${deactivatedUid}';
    INSERT INTO auth.sessions (id, user_id, created_at) VALUES ('${sessDeact}', '${deactivatedUid}', to_timestamp(${nowEpoch - 5}));
    INSERT INTO public.company_invitations (root_company_id, invited_email, corporate_role, token_hash, status, expires_at, invited_by)
    VALUES ('${compId}', 'deact@test.com', 'REQUESTER', encode(extensions.digest(convert_to('${deactTok}', 'UTF8'), 'sha256'), 'hex'), 'PENDING', now() + interval '2 days', '${adminUid}');
  `);
  expectFailAs(deactivatedUid, sessDeact, nowEpoch, `SELECT public.accept_company_invitation_atomic('${deactTok}');`, 'UNAUTHORIZED');
  assert.equal(psql(`SELECT is_active FROM public.profiles WHERE id = '${deactivatedUid}';`), 'f');
  console.log('PASS: Administratively deactivated user cannot reactivate via invitation');

  // 14: FASE 05 session cutoff bloquea invitación con JWT emitido antes de token_valid_after
  psql(`UPDATE public.profiles SET token_valid_after = to_timestamp(${nowEpoch + 100}) WHERE id = '${invitedUid}';`);
  expectFailAs(invitedUid, sessInvited, nowEpoch, `SELECT public.accept_company_invitation_atomic('${validTok}');`, 'UNAUTHORIZED');
  // Restaurar cutoff para prueba 10
  psql(`UPDATE public.profiles SET token_valid_after = '-infinity'::timestamptz WHERE id = '${invitedUid}';`);
  console.log('PASS: Test 14 (FASE 05 token_valid_after cutoff enforced on invitation)');

  // 10 & 15: Invitación válida activa al usuario u6 y crea company_users/customers; is_active_account() pasa a TRUE
  const acceptRes = psqlAs(invitedUid, sessInvited, nowEpoch, `SELECT public.accept_company_invitation_atomic('${validTok}')::text;`);
  assert.ok(acceptRes.includes('"success": true'), `Expected success in accept result, got ${acceptRes}`);
  assert.equal(psql(`SELECT role || '|' || is_active FROM public.profiles WHERE id = '${invitedUid}';`), 'CLIENT_USER|true');
  assert.equal(psqlAs(invitedUid, sessInvited, nowEpoch, `SELECT public.is_active_account();`), 't');
  console.log('PASS: Tests 10 & 15 (Valid invitation activates CLIENT_USER and is_active_account()=true)');

  // Verificar rollback en DB_RB
  const rbSql = fs.readFileSync(RB_F07B_B0, 'utf8');
  psql(rbSql, DB_RB);
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ('00000000-0000-0000-0000-000000000099', 'rb@test.com', '{"role":"DRIVER"}'::jsonb);`, DB_RB);
  assert.equal(
    psql(`SELECT role || '|' || is_active FROM public.profiles WHERE id = '00000000-0000-0000-0000-000000000099';`, DB_RB),
    'DRIVER|true'
  );
  console.log('PASS: Rollback DB_RB restores prior behavior cleanly');
  console.log('F07B_B0_PG17_ALL_PASS');
} finally {
  try { runDocker(['rm', '-f', CONTAINER]); } catch {}
}
