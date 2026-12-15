import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');

const MIG_20261006 = path.join(APP_DIR, 'supabase', 'migrations', '20261006000000_movil_reuse_and_baja_status.sql');
const MIG_20261202 = path.join(APP_DIR, 'supabase', 'migrations', '20261202000001_rbac_users_lifecycle_hardening.sql');
const MIG_BLOQUE_A = path.join(APP_DIR, 'supabase', 'migrations', '20261215000001_f03_a_reactivate_driver_hardening.sql');
const RB_BLOQUE_A = path.join(APP_DIR, 'supabase', 'migrations', 'rollback', '20261215000001_f03_a_reactivate_driver_hardening_rollback.sql');

const CONTAINER = 'jatapp_f03_a_pg17';
const DB = 'jatapp_f03_a_db';
const DB_RB = 'jatapp_f03_a_db_rb';
const PASS = 'pg17_f03_a_local';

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

function expectFail(fn, expectedPattern, label) {
  let failed = false;
  try {
    fn();
  } catch (err) {
    failed = true;
    const msg = `${err.stderr || ''}\n${err.message || ''}`;
    assert.match(msg, expectedPattern, `[${label}] Unexpected error message: ${msg}`);
  }
  assert.equal(failed, true, `[${label}] Expected SQL call to fail, but it succeeded`);
}

async function waitReady() {
  for (let i = 0; i < 40; i++) {
    try {
      execFileSync('docker', ['exec', CONTAINER, 'psql', '-U', 'postgres', '-d', 'postgres', '-c', 'SELECT 1'], { stdio: 'ignore' });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 400));
    }
  }
  throw new Error('PG17 container not ready');
}

function extractReactivateHistoricalSql() {
  const raw = fs.readFileSync(MIG_20261006, 'utf8');
  const idx = raw.indexOf('CREATE OR REPLACE FUNCTION public.reactivate_driver');
  assert.ok(idx !== -1, 'Historical reactivate_driver not found in 20261006000000');
  return raw.slice(idx);
}

function extractRbacHelpersSql() {
  const raw = fs.readFileSync(MIG_20261202, 'utf8');
  // Extract from BEGIN; through is_active_account() and get_user_role()
  const start = raw.indexOf('-- 1. Columnas de ciclo de vida');
  const end = raw.indexOf('-- 4. ');
  assert.ok(start !== -1 && end !== -1, 'Could not locate RBAC helper sections in 20261202000001');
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
      role varchar NOT NULL,
      must_change_password boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE public.drivers (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      profile_id uuid REFERENCES public.profiles(id),
      movil_number int,
      status text NOT NULL DEFAULT 'available',
      vehicle_plate text,
      vehicle_type text,
      zone text,
      rating numeric(3,2) DEFAULT 5.00,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
  `, dbName);

  // Apply real RBAC lifecycle columns, user_lifecycle_audit_log, is_active_account(), and get_user_role()
  psql(extractRbacHelpersSql(), dbName);

  // Apply historical reactivate_driver from 20261006000000
  psql(extractReactivateHistoricalSql(), dbName);
}

const IDS = {
  superadmin: '10000000-0000-4000-8000-000000000001',
  admin: '10000000-0000-4000-8000-000000000002',
  supervisor: '10000000-0000-4000-8000-000000000003',
  operator: '10000000-0000-4000-8000-000000000004',
  driver: '10000000-0000-4000-8000-000000000005',
  clientUser: '10000000-0000-4000-8000-000000000006',
  adminInactive: '10000000-0000-4000-8000-000000000007',
  supervisorRevoked: '10000000-0000-4000-8000-000000000008',
  bajaDriverProfile: '10000000-0000-4000-8000-000000000009',
};

const DRIVER_IDS = {
  active1: '20000000-0000-4000-8000-000000000001',
  bajaFreeMovil: '20000000-0000-4000-8000-000000000002',
  bajaTakenMovil: '20000000-0000-4000-8000-000000000003',
  bajaAdminTest: '20000000-0000-4000-8000-000000000004',
  bajaServiceTest: '20000000-0000-4000-8000-000000000005',
};

function seedFixtures(dbName) {
  const nowEpoch = Math.floor(Date.now() / 1000);
  psql(`
    INSERT INTO public.profiles (id, full_name, role, is_active, token_valid_after, must_change_password) VALUES
      ('${IDS.superadmin}', 'QA Superadmin', 'SUPERADMIN', true, '-infinity'::timestamptz, false),
      ('${IDS.admin}', 'QA Admin', 'ADMIN', true, '-infinity'::timestamptz, false),
      ('${IDS.supervisor}', 'QA Supervisor', 'SUPERVISOR', true, '-infinity'::timestamptz, false),
      ('${IDS.operator}', 'QA Operator', 'OPERATOR', true, '-infinity'::timestamptz, false),
      ('${IDS.driver}', 'QA Driver', 'DRIVER', true, '-infinity'::timestamptz, false),
      ('${IDS.clientUser}', 'QA Client', 'CLIENT_USER', true, '-infinity'::timestamptz, false),
      ('${IDS.adminInactive}', 'QA Admin Inactive', 'ADMIN', false, '-infinity'::timestamptz, false),
      ('${IDS.supervisorRevoked}', 'QA Supervisor Revoked', 'SUPERVISOR', true, to_timestamp(${nowEpoch + 3600}), false),
      ('${IDS.bajaDriverProfile}', 'QA Baja Driver Account', 'DRIVER', false, '2026-12-01T00:00:00Z'::timestamptz, true);

    INSERT INTO public.drivers (id, profile_id, movil_number, status) VALUES
      ('${DRIVER_IDS.active1}', '${IDS.driver}', 1, 'available'),
      ('${DRIVER_IDS.bajaFreeMovil}', '${IDS.bajaDriverProfile}', 7, 'baja'),
      ('${DRIVER_IDS.bajaTakenMovil}', NULL, 1, 'baja'),
      ('${DRIVER_IDS.bajaAdminTest}', NULL, 8, 'baja'),
      ('${DRIVER_IDS.bajaServiceTest}', NULL, 9, 'baja');
  `, dbName);
  return nowEpoch;
}

function getCatalogSnapshot(dbName) {
  const row = psql(`
    SELECT json_build_object(
      'owner', pg_get_userbyid(p.proowner),
      'secdef', p.prosecdef,
      'proconfig', p.proconfig,
      'proacl', COALESCE(p.proacl::text, '<NULL>'),
      'exec_anon', has_function_privilege('anon', p.oid, 'EXECUTE'),
      'exec_authenticated', has_function_privilege('authenticated', p.oid, 'EXECUTE'),
      'exec_service_role', has_function_privilege('service_role', p.oid, 'EXECUTE'),
      'def', pg_get_functiondef(p.oid)
    )::text
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'reactivate_driver'
      AND pg_get_function_identity_arguments(p.oid) = 'p_driver_id uuid';
  `, dbName);
  return JSON.parse(row);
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

  try {
    await waitReady();
    const pgVersion = psql('SELECT version();', 'postgres');
    assert.match(pgVersion, /PostgreSQL 17\./, `Expected PG 17, got: ${pgVersion}`);

    // -------------------------------------------------------------------------
    // PART 1: DB (Implementation & Security Tests)
    // -------------------------------------------------------------------------
    initDisposableDb(DB);
    const nowEpoch = seedFixtures(DB);

    const preMigCatalog = getCatalogSnapshot(DB);
    assert.equal(preMigCatalog.exec_anon, true, 'Baseline should reflect SEC-F02-01 (anon=true)');
    assert.equal(preMigCatalog.exec_authenticated, true, 'Baseline should reflect SEC-F02-01 (authenticated=true)');

    // Apply candidate Bloque A migration
    psql(fs.readFileSync(MIG_BLOQUE_A, 'utf8'), DB);

    const postMigCatalog = getCatalogSnapshot(DB);
    assert.equal(postMigCatalog.owner, 'postgres');
    assert.equal(postMigCatalog.secdef, true);
    assert.ok(postMigCatalog.proconfig.includes('search_path=public, pg_temp'));
    assert.equal(postMigCatalog.exec_anon, false, 'Post-migration anon MUST be false');
    assert.equal(postMigCatalog.exec_authenticated, true, 'Post-migration authenticated MUST be true');
    assert.equal(postMigCatalog.exec_service_role, true, 'Post-migration service_role MUST be true');
    assert.ok(!/[{,]=X\//.test(postMigCatalog.proacl), `PUBLIC must NOT have EXECUTE in proacl: ${postMigCatalog.proacl}`);
    const defNoComments = postMigCatalog.def.replace(/--.*$/gm, '');
    assert.ok(!/current_user\s*=\s*'postgres'/i.test(defNoComments), 'Must NOT use current_user = postgres');

    // Negative tests
    expectFail(
      () => psqlAsRole('anon', { role: 'anon' }, `SELECT public.reactivate_driver('${DRIVER_IDS.bajaFreeMovil}');`),
      /permission denied for function reactivate_driver/i,
      'anon SQL role'
    );

    expectFail(
      () => psqlAsRole('authenticated', { role: 'anon' }, `SELECT public.reactivate_driver('${DRIVER_IDS.bajaFreeMovil}');`),
      /42501|Permiso denegado/i,
      'authenticated role with anon claim / no sub'
    );

    expectFail(
      () => psqlAsRole('authenticated', { role: 'unknown_ctx' }, `SELECT public.reactivate_driver('${DRIVER_IDS.bajaFreeMovil}');`),
      /42501|Permiso denegado/i,
      'unrecognized context'
    );

    for (const [label, uid] of [
      ['DRIVER', IDS.driver],
      ['CLIENT_USER', IDS.clientUser],
      ['OPERATOR', IDS.operator],
      ['ADMIN_INACTIVE', IDS.adminInactive],
      ['SUPERVISOR_REVOKED_JWT', IDS.supervisorRevoked],
    ]) {
      expectFail(
        () => psqlAsRole(
          'authenticated',
          { sub: uid, role: 'authenticated', iat: nowEpoch },
          `SELECT public.reactivate_driver('${DRIVER_IDS.bajaFreeMovil}');`
        ),
        /Permiso denegado/i,
        label
      );
    }

    // Positive 1: SUPERADMIN reactivates driver with linked inactive profile (Case A: recovers movil 7)
    const superOut = psqlAsRole(
      'authenticated',
      { sub: IDS.superadmin, role: 'authenticated', iat: nowEpoch },
      `SELECT (public.reactivate_driver('${DRIVER_IDS.bajaFreeMovil}')).movil_number;`
    );
    assert.equal(superOut, '7', 'Case A should recover old movil 7');

    // Verify independence between drivers.status and profiles.is_active / token_valid_after / must_change_password
    const profileCheck = psql(`
      SELECT json_build_object(
        'driver_status', d.status,
        'is_active', p.is_active,
        'token_valid_after', p.token_valid_after,
        'must_change_password', p.must_change_password
      )::text
      FROM public.drivers d
      JOIN public.profiles p ON p.id = d.profile_id
      WHERE d.id = '${DRIVER_IDS.bajaFreeMovil}';
    `);
    const pJson = JSON.parse(profileCheck);
    assert.equal(pJson.driver_status, 'available');
    assert.equal(pJson.is_active, false, 'profiles.is_active MUST remain false');
    assert.equal(pJson.must_change_password, true, 'must_change_password MUST remain unchanged');
    assert.match(pJson.token_valid_after, /^2026-12-01/, 'token_valid_after MUST remain unchanged');

    const auditCount = psql(`
      SELECT COUNT(*) FROM public.user_lifecycle_audit_log
      WHERE target_profile_id = '${IDS.bajaDriverProfile}'
        AND actor_profile_id = '${IDS.superadmin}'
        AND action = 'PROFILE_UPDATED'
        AND metadata->>'scope' = 'driver_operational_reactivation';
    `);
    assert.equal(auditCount, '1', 'Operational reactivation audit trace should be recorded');

    // Positive 2: ADMIN reactivates driver whose old movil 1 is taken (Case B: lowest free = 2)
    const adminOut = psqlAsRole(
      'authenticated',
      { sub: IDS.admin, role: 'authenticated', iat: nowEpoch },
      `SELECT (public.reactivate_driver('${DRIVER_IDS.bajaTakenMovil}')).movil_number;`
    );
    assert.equal(adminOut, '2', 'Case B should assign lowest free positive integer (2)');

    // Positive 3: SUPERVISOR reactivates driver
    const supOut = psqlAsRole(
      'authenticated',
      { sub: IDS.supervisor, role: 'authenticated', iat: nowEpoch },
      `SELECT (public.reactivate_driver('${DRIVER_IDS.bajaAdminTest}')).movil_number;`
    );
    assert.equal(supOut, '8');

    // Positive 4: service_role (auth.uid() IS NULL AND auth.role() = 'service_role')
    const srvOut = psqlAsRole(
      'service_role',
      { role: 'service_role' },
      `SELECT (public.reactivate_driver('${DRIVER_IDS.bajaServiceTest}')).movil_number;`
    );
    assert.equal(srvOut, '9');

    // -------------------------------------------------------------------------
    // PART 2: DB_RB (Migration + Safe Functional Rollback Verification)
    // -------------------------------------------------------------------------
    initDisposableDb(DB_RB);
    const rbEpoch = seedFixtures(DB_RB);
    const baselineRb = getCatalogSnapshot(DB_RB);

    // Apply migration then safe functional rollback
    psql(fs.readFileSync(MIG_BLOQUE_A, 'utf8'), DB_RB);
    psql(fs.readFileSync(RB_BLOQUE_A, 'utf8'), DB_RB);

    const postRbCatalog = getCatalogSnapshot(DB_RB);
    assert.equal(postRbCatalog.owner, 'postgres', 'Rollback owner must be postgres');
    assert.equal(postRbCatalog.secdef, true, 'Rollback secdef must be true');
    assert.ok(postRbCatalog.proconfig.includes('search_path=public, pg_temp'), 'Rollback search_path must be public, pg_temp');
    assert.equal(postRbCatalog.def, baselineRb.def, 'Rollback function definition must match historical 20261006000000');

    // SEC-F02-01-RB ACL invariants after safe functional rollback:
    assert.equal(postRbCatalog.exec_anon, false, 'Post-rollback anon MUST be false');
    assert.equal(postRbCatalog.exec_authenticated, false, 'Post-rollback authenticated MUST be false on historical definition');
    assert.equal(postRbCatalog.exec_service_role, true, 'Post-rollback service_role MUST be true');
    assert.ok(!/[{,]=X\//.test(postRbCatalog.proacl), `Post-rollback PUBLIC must NOT have EXECUTE in proacl: ${postRbCatalog.proacl}`);

    // Runtime verification after safe functional rollback
    expectFail(
      () => psqlAsRole('anon', { role: 'anon' }, `SELECT public.reactivate_driver('${DRIVER_IDS.bajaFreeMovil}');`, DB_RB),
      /permission denied for function reactivate_driver/i,
      'DB_RB anon'
    );
    expectFail(
      () => psqlAsRole(
        'authenticated',
        { sub: IDS.driver, role: 'authenticated', iat: rbEpoch },
        `SELECT public.reactivate_driver('${DRIVER_IDS.bajaFreeMovil}');`,
        DB_RB
      ),
      /permission denied for function reactivate_driver/i,
      'DB_RB unprivileged authenticated (DRIVER)'
    );
    expectFail(
      () => psqlAsRole(
        'authenticated',
        { sub: IDS.operator, role: 'authenticated', iat: rbEpoch },
        `SELECT public.reactivate_driver('${DRIVER_IDS.bajaFreeMovil}');`,
        DB_RB
      ),
      /permission denied for function reactivate_driver/i,
      'DB_RB unprivileged authenticated (OPERATOR)'
    );

    const rbSrvOut = psqlAsRole(
      'service_role',
      { role: 'service_role' },
      `SELECT (public.reactivate_driver('${DRIVER_IDS.bajaServiceTest}')).movil_number;`,
      DB_RB
    );
    assert.equal(rbSrvOut, '9', 'DB_RB service_role must still succeed');

    console.log(JSON.stringify({
      status: 'F03_BLOQUE_A_PG17_ALL_PASS',
      pgVersion: pgVersion.split(' on ')[0],
      preMigAcl: {
        owner: preMigCatalog.owner,
        proconfig: preMigCatalog.proconfig,
        proacl: preMigCatalog.proacl,
        exec_anon: preMigCatalog.exec_anon,
        exec_authenticated: preMigCatalog.exec_authenticated,
        exec_service_role: preMigCatalog.exec_service_role,
      },
      postMigAcl: {
        owner: postMigCatalog.owner,
        proconfig: postMigCatalog.proconfig,
        proacl: postMigCatalog.proacl,
        exec_anon: postMigCatalog.exec_anon,
        exec_authenticated: postMigCatalog.exec_authenticated,
        exec_service_role: postMigCatalog.exec_service_role,
      },
      postRollbackAcl: {
        owner: postRbCatalog.owner,
        proconfig: postRbCatalog.proconfig,
        proacl: postRbCatalog.proacl,
        exec_anon: postRbCatalog.exec_anon,
        exec_authenticated: postRbCatalog.exec_authenticated,
        exec_service_role: postRbCatalog.exec_service_role,
        definitionMatchesHistorical: postRbCatalog.def === baselineRb.def,
      },
    }, null, 2));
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
