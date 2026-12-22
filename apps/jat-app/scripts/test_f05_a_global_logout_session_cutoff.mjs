import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');

const MIG_20261202_1 = path.join(APP_DIR, 'supabase', 'migrations', '20261202000001_rbac_users_lifecycle_hardening.sql');
const MIG_20261202_2 = path.join(APP_DIR, 'supabase', 'migrations', '20261202000002_sec_inv_03_rls_and_jwt_cutoff_hardening.sql');
const MIG_F05_A = path.join(APP_DIR, 'supabase', 'migrations', '20261222000001_f05_a_global_logout_session_cutoff.sql');
const RB_F05_A = path.join(APP_DIR, 'supabase', 'migrations', 'rollback', '20261222000001_f05_a_global_logout_session_cutoff_rollback.sql');

const CONTAINER = 'jatapp_f05_a_pg17';
const DB = 'jatapp_f05_a_db';
const DB_RB = 'jatapp_f05_a_db_rb';
const PASS = 'pg17_f05_a_local';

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

function bootstrapDb(dbName) {
  psql(`
    CREATE SCHEMA IF NOT EXISTS auth;
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
    END $$;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    GRANT USAGE ON SCHEMA auth TO postgres, service_role;

    CREATE TABLE auth.users (id UUID PRIMARY KEY, email TEXT);
    CREATE TABLE auth.sessions (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL,
      created_at TIMESTAMPTZ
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
      role TEXT NOT NULL DEFAULT 'DRIVER',
      is_active BOOLEAN NOT NULL DEFAULT true,
      must_change_password BOOLEAN NOT NULL DEFAULT false,
      password_changed_at TIMESTAMPTZ,
      token_valid_after TIMESTAMPTZ DEFAULT '-infinity',
      deactivated_at TIMESTAMPTZ,
      deactivated_by UUID,
      deactivation_reason TEXT,
      reactivated_at TIMESTAMPTZ,
      reactivated_by UUID
    );
    CREATE TABLE public.companies (id UUID PRIMARY KEY, name TEXT);
    CREATE TABLE public.company_users (company_id UUID, profile_id UUID);
    CREATE TABLE public.drivers (id UUID PRIMARY KEY, profile_id UUID);
    CREATE TABLE public.customers (id UUID PRIMARY KEY);
    CREATE TABLE public.rides (id UUID PRIMARY KEY, driver_id UUID);
    CREATE TABLE public.ride_timeline (id UUID PRIMARY KEY, ride_id UUID);
    CREATE TABLE public.company_payments (id UUID PRIMARY KEY, company_id UUID);
    CREATE TABLE public.corporate_tickets (id UUID PRIMARY KEY, company_id UUID);
    CREATE TABLE public.driver_settlements (id UUID PRIMARY KEY, driver_id UUID);
    CREATE TABLE public.driver_settlement_items (id UUID PRIMARY KEY, settlement_id UUID);
    CREATE TABLE public.user_permissions (id UUID PRIMARY KEY);
    CREATE TABLE public.system_settings (id UUID PRIMARY KEY);
    CREATE TABLE public.audit_logs (id UUID PRIMARY KEY);
    CREATE TABLE public.user_lifecycle_audit_log (id UUID PRIMARY KEY);
    CREATE TABLE public.role_permissions (id UUID PRIMARY KEY);

    CREATE OR REPLACE FUNCTION public.get_user_role()
    RETURNS TEXT LANGUAGE sql STABLE AS $$ SELECT 'DRIVER'; $$;
  `, dbName);

  // Minimal subset of 20261202_1 trigger + 20261202_2 is_active_account
  psql(fs.readFileSync(MIG_20261202_1, 'utf8').match(/CREATE OR REPLACE FUNCTION public\.protect_profile_security_columns[\s\S]*?\$_\$ LANGUAGE plpgsql|CREATE OR REPLACE FUNCTION public\.protect_profile_security_columns[\s\S]*?\$\$ LANGUAGE plpgsql SET search_path = public, pg_temp;/)[0], dbName);
  psql(`
    DROP TRIGGER IF EXISTS trg_protect_profile_security_columns ON public.profiles;
    CREATE TRIGGER trg_protect_profile_security_columns
      BEFORE UPDATE ON public.profiles
      FOR EACH ROW EXECUTE FUNCTION public.protect_profile_security_columns();
  `, dbName);

  // Apply only section 1 of 20261202_2 (is_active_account)
  const m2 = fs.readFileSync(MIG_20261202_2, 'utf8');
  const fnSql = m2.match(/CREATE OR REPLACE FUNCTION public\.is_active_account\(\)[\s\S]*?GRANT EXECUTE ON FUNCTION public\.is_active_account\(\) TO authenticated, service_role, postgres;/)[0];
  psql(fnSql, dbName);
}

async function main() {
  try {
    runDocker(['rm', '-f', CONTAINER]);
  } catch {}

  runDocker(['run', '-d', '--name', CONTAINER, '-e', `POSTGRES_PASSWORD=${PASS}`, '-p', '55442:5432', 'postgres:17-alpine']);
  for (let i = 0; i < 30; i++) {
    try {
      psql('SELECT 1', 'postgres');
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  try {
    psql(`CREATE DATABASE ${DB};`, 'postgres');
    psql(`CREATE DATABASE ${DB_RB};`, 'postgres');
    bootstrapDb(DB);
    bootstrapDb(DB_RB);

    const migSql = fs.readFileSync(MIG_F05_A, 'utf8');
    const rbSql = fs.readFileSync(RB_F05_A, 'utf8');
    psql(migSql, DB);
    psql(migSql, DB_RB);

    const u1 = '11111111-1111-1111-1111-111111111111';
    const u2 = '22222222-2222-2222-2222-222222222222';
    const sessA = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    const sessB = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
    const sessNew = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
    const sessOther = 'dddddddd-dddd-dddd-dddd-dddddddddddd';
    const logout1 = '99999999-9999-9999-9999-999999999991';
    const logout2 = '99999999-9999-9999-9999-999999999992';

    const t0 = 1797920000;
    const tCutoff = t0 + 10;
    const tNew = tCutoff;

    psql(`
      INSERT INTO auth.users(id, email) VALUES ('${u1}', 'u1@jat.test'), ('${u2}', 'u2@jat.test');
      INSERT INTO public.profiles(id, full_name, role, is_active, token_valid_after)
      VALUES ('${u1}', 'Driver 1', 'DRIVER', true, to_timestamp(${t0})),
             ('${u2}', 'Driver 2', 'DRIVER', true, to_timestamp(${t0}));
      INSERT INTO auth.sessions(id, user_id, created_at) VALUES
        ('${sessA}', '${u1}', to_timestamp(${t0})),
        ('${sessB}', '${u1}', to_timestamp(${t0 + 1})),
        ('${sessNew}', '${u1}', to_timestamp(${tNew})),
        ('${sessOther}', '${u2}', to_timestamp(${tNew}));
    `);

    // 1. Privilege audit
    const privs = psql(`
      SELECT
        has_table_privilege('anon', 'public.auth_logout_operations', 'SELECT'),
        has_table_privilege('authenticated', 'public.auth_logout_operations', 'SELECT'),
        has_function_privilege('authenticated', 'public.register_global_logout_atomic(uuid,uuid,timestamptz,uuid,text)', 'EXECUTE'),
        has_function_privilege('service_role', 'public.register_global_logout_atomic(uuid,uuid,timestamptz,uuid,text)', 'EXECUTE'),
        has_function_privilege('authenticated', 'public.is_session_valid_for_cutoff(uuid,uuid,bigint)', 'EXECUTE'),
        has_function_privilege('service_role', 'public.is_session_valid_for_cutoff(uuid,uuid,bigint)', 'EXECUTE');
    `);
    assert.equal(privs, 'f|f|f|t|f|t', `Unexpected privileges: ${privs}`);

    // 2. Reject source_session_id belonging to another user
    assert.throws(() => {
      psql(`SELECT public.register_global_logout_atomic('${logout1}', '${u1}', to_timestamp(${tCutoff}), '${sessOther}', 'bearer');`);
    }, /no pertenece al usuario/);

    // 3. Register global logout atomically
    const res1 = JSON.parse(psql(`SELECT public.register_global_logout_atomic('${logout1}', '${u1}', to_timestamp(${tCutoff}), '${sessA}', 'bearer');`));
    assert.equal(res1.ok, true);
    assert.equal(res1.idempotent, false);

    // 4. Idempotent repeat with same logoutId & params
    const resIdem = JSON.parse(psql(`SELECT public.register_global_logout_atomic('${logout1}', '${u1}', to_timestamp(${tCutoff + 50}), '${sessA}', 'bearer');`));
    assert.equal(resIdem.idempotent, true);

    // 5. Reject reuse of same logoutId with different params
    assert.throws(() => {
      psql(`SELECT public.register_global_logout_atomic('${logout1}', '${u2}', to_timestamp(${tCutoff}), '${sessOther}', 'bearer');`);
    }, /idempotencia/);

    // 6. Monotonic GREATEST: smaller cutoff never lowers token_valid_after
    const resSmall = JSON.parse(psql(`SELECT public.register_global_logout_atomic('${logout2}', '${u1}', to_timestamp(${t0 + 2}), '${sessNew}', 'cookie');`));
    assert.equal(new Date(resSmall.effective_cutoff).getTime() / 1000, tCutoff);

    // 7. Refreshed JWT on old session B (iat >= cutoff, but session.created_at < cutoff) MUST be rejected
    const refreshedOldOk = psql(`SELECT public.is_session_valid_for_cutoff('${u1}', '${sessB}', ${tCutoff + 30});`);
    assert.equal(refreshedOldOk, 'f');

    const refreshedOldRls = psql(`
      SELECT set_config('request.jwt.claims', '{"sub":"${u1}","iat":${tCutoff + 30},"session_id":"${sessB}"}', true),
             public.is_active_account();
    `).split('|')[1];
    assert.equal(refreshedOldRls, 'f');

    // 8. New login session (created_at >= cutoff) MUST pass
    const newSessOk = psql(`SELECT public.is_session_valid_for_cutoff('${u1}', '${sessNew}', ${tNew});`);
    assert.equal(newSessOk, 't');

    const newSessRls = psql(`
      SELECT set_config('request.jwt.claims', '{"sub":"${u1}","iat":${tNew},"session_id":"${sessNew}"}', true),
             public.is_active_account();
    `).split('|')[1];
    assert.equal(newSessRls, 't');

    // 9. Session belonging to another user MUST fail
    const crossUserOk = psql(`SELECT public.is_session_valid_for_cutoff('${u1}', '${sessOther}', ${tNew});`);
    assert.equal(crossUserOk, 'f');

    // 10. Nonexistent session MUST fail
    const missingSessOk = psql(`SELECT public.is_session_valid_for_cutoff('${u1}', 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', ${tNew});`);
    assert.equal(missingSessOk, 'f');

    // 11. Inactive user MUST fail even with valid session
    psql(`UPDATE public.profiles SET is_active = false WHERE id = '${u1}';`);
    const inactiveOk = psql(`SELECT public.is_session_valid_for_cutoff('${u1}', '${sessNew}', ${tNew});`);
    assert.equal(inactiveOk, 'f');

    // 12. DB_RB rollback check
    psql(rbSql, DB_RB);
    const rbCheck = psql(`
      SELECT
        to_regclass('public.auth_logout_operations') IS NULL,
        to_regprocedure('public.register_global_logout_atomic(uuid,uuid,timestamptz,uuid,text)') IS NULL,
        to_regprocedure('public.is_session_valid_for_cutoff(uuid,uuid,bigint)') IS NULL;
    `, DB_RB);
    assert.equal(rbCheck, 't|t|t', `Rollback incomplete: ${rbCheck}`);

    console.log('F05_BLOQUE_A_PG17_ALL_PASS');
  } finally {
    try {
      runDocker(['rm', '-f', CONTAINER]);
    } catch {}
  }
}

main().catch((err) => {
  console.error('PG17_TEST_FAIL:', err);
  process.exit(1);
});
