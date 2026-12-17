import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');

const MIG_20261006 = path.join(APP_DIR, 'supabase', 'migrations', '20261006000000_movil_reuse_and_baja_status.sql');
const MIG_20261202 = path.join(APP_DIR, 'supabase', 'migrations', '20261202000001_rbac_users_lifecycle_hardening.sql');
const MIG_20261210 = path.join(APP_DIR, 'supabase', 'migrations', '20261210000002_block1_identity_hardening.sql');
const MIG_BLOQUE_A = path.join(APP_DIR, 'supabase', 'migrations', '20261215000001_f03_a_reactivate_driver_hardening.sql');
const MIG_D063 = path.join(APP_DIR, 'supabase', 'migrations', '20261216000001_d063_driver_movil_number_assignment_and_edit.sql');
const RB_D063 = path.join(APP_DIR, 'supabase', 'migrations', 'rollback', '20261216000001_d063_driver_movil_number_assignment_and_edit_rollback.sql');

const CONTAINER = 'jatapp_d063_pg17';
const DB = 'jatapp_d063_db';
const DB_RB = 'jatapp_d063_db_rb';
const PASS = 'pg17_d063_local';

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

function psqlAsRole(roleName, claims, sql, dbName = DB) {
  const claimsSql = claims ? `'${JSON.stringify(claims)}'` : `'{}'`;
  const out = psql(`
    BEGIN;
    SELECT set_config('request.jwt.claims', ${claimsSql}, true);
    SET LOCAL ROLE ${roleName};
    ${sql}
    COMMIT;
  `, dbName);
  return out.split(/\r?\n/).slice(1).join('\n').trim();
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
      ['exec', '-i', CONTAINER, 'psql', '-U', 'postgres', '-d', dbName, '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1'],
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
        resolve(stdout.trim().split(/\r?\n/).slice(1).join('\n').trim());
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
    DO $$ BEGIN CREATE ROLE service_role NOLOGIN BYPASSRLS; EXCEPTION WHEN duplicate_object THEN ALTER ROLE service_role BYPASSRLS; END $$;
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
      role varchar,
      must_change_password boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE public.drivers (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      profile_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
      movil_number int NOT NULL,
      vehicle_type varchar NOT NULL DEFAULT 'Motocicleta',
      vehicle_plate varchar NOT NULL DEFAULT 'QA-001',
      zone varchar NOT NULL DEFAULT 'Centro',
      rating numeric(3,2) DEFAULT 5.00,
      status varchar NOT NULL DEFAULT 'available',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE public.rides (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      ride_code varchar(50) NOT NULL DEFAULT 'JAT-0001',
      driver_id uuid REFERENCES public.drivers(id),
      status varchar(50) NOT NULL DEFAULT 'pending',
      created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE public.driver_settlements (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      driver_id uuid NOT NULL REFERENCES public.drivers(id),
      total_gross numeric(10,2) NOT NULL DEFAULT 100.00,
      driver_share numeric(10,2) NOT NULL DEFAULT 80.00,
      created_at timestamptz NOT NULL DEFAULT now()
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

    ALTER TABLE public.drivers ENABLE ROW LEVEL SECURITY;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.drivers TO authenticated;
    GRANT ALL ON public.drivers TO service_role;
  `, dbName);

  psql(extractSqlRange(MIG_20261202, '-- 1. Columnas de ciclo de vida', '-- 4. '), dbName);
  psql(extractSqlRange(MIG_20261210, '-- 3. A7:'), dbName);
  psql(fs.readFileSync(MIG_20261006, 'utf8'), dbName);
  psql(fs.readFileSync(MIG_BLOQUE_A, 'utf8'), dbName);

  psql(`
    CREATE POLICY drivers_select_policy ON public.drivers FOR SELECT TO authenticated USING (true);
    CREATE POLICY drivers_update_policy ON public.drivers FOR UPDATE TO authenticated
      USING (public.is_active_account() AND public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR'));
  `, dbName);
}

async function main() {
  console.log('=== Booting disposable PostgreSQL 17 container for D-063 ===');
  try { runDocker(['rm', '-f', CONTAINER]); } catch {}
  runDocker(['run', '-d', '--name', CONTAINER, '-e', `POSTGRES_PASSWORD=${PASS}`, 'postgres:17']);

  try {
    await waitReady();
    initDisposableDb(DB);
    initDisposableDb(DB_RB);

    psql(fs.readFileSync(MIG_D063, 'utf8'), DB);
    psql(fs.readFileSync(MIG_D063, 'utf8'), DB_RB);

    const SA_ID = '11111111-1111-4111-8111-111111111111';
    const ADM_ID = '22222222-2222-4222-8222-222222222222';
    const SUP_ID = '33333333-3333-4333-8333-333333333333';
    const OP_ID = '44444444-4444-4444-8444-444444444444';
    const DRV_P1 = '55555555-5555-4555-8555-555555555555';
    const DRV_P2 = '66666666-6666-4666-8666-666666666666';

    const nowSec = Math.floor(Date.now() / 1000);
    const claimsSa = { sub: SA_ID, role: 'authenticated', iat: nowSec + 10 };
    const claimsAdm = { sub: ADM_ID, role: 'authenticated', iat: nowSec + 10 };
    const claimsSup = { sub: SUP_ID, role: 'authenticated', iat: nowSec + 10 };
    const claimsOp = { sub: OP_ID, role: 'authenticated', iat: nowSec + 10 };
    const claimsDrv1 = { sub: DRV_P1, role: 'authenticated', iat: nowSec + 10 };
    const claimsAnon = { role: 'anon' };
    const claimsSvc = { role: 'service_role' };

    psql(`
      INSERT INTO public.profiles (id, full_name, role, is_active) VALUES
        ('${SA_ID}', 'Soporte', 'SUPERADMIN', true),
        ('${ADM_ID}', 'Admin', 'ADMIN', true),
        ('${SUP_ID}', 'Supervisor', 'SUPERVISOR', true),
        ('${OP_ID}', 'Operador', 'OPERATOR', true),
        ('${DRV_P1}', 'Moto Uno', 'DRIVER', true),
        ('${DRV_P2}', 'Moto Dos', 'DRIVER', true);
    `, DB);

    // 1. Asignación automática
    console.log('1. Testing automatic assignment...');
    const d1 = psql(`INSERT INTO public.drivers (profile_id, movil_number) VALUES ('${DRV_P1}', NULL) RETURNING id || '|' || movil_number;`).split('|');
    assert.equal(d1[1], '1');

    // 2. Asignación manual (#50) y automática siguiente (#2)
    console.log('2. Testing manual assignment + auto gap...');
    const d2 = psql(`INSERT INTO public.drivers (profile_id, movil_number) VALUES ('${DRV_P2}', 50) RETURNING id || '|' || movil_number;`).split('|');
    assert.equal(d2[1], '50');
    const d3 = psql(`INSERT INTO public.drivers (movil_number) VALUES (NULL) RETURNING id || '|' || movil_number;`).split('|');
    assert.equal(d3[1], '2');
    assert.equal(psql(`SELECT movil_number FROM public.drivers WHERE id = '${d2[0]}';`), '50');

    // 3. Rechazo de número duplicado manual
    console.log('3. Testing duplicate manual rejection...');
    expectFail(
      () => psql(`INSERT INTO public.drivers (movil_number) VALUES (50);`),
      /23505|ya está asignado/i,
      'Reject duplicate manual movil_number'
    );

    // 4. Asignaciones simultáneas (auto + auto y manual + manual)
    console.log('4. Testing concurrent assignments...');
    const [cAuto1, cAuto2] = await Promise.all([
      psqlAsRoleAsync('service_role', claimsSvc, `INSERT INTO public.drivers (movil_number) VALUES (NULL) RETURNING movil_number;`),
      psqlAsRoleAsync('service_role', claimsSvc, `INSERT INTO public.drivers (movil_number) VALUES (NULL) RETURNING movil_number;`),
    ]);
    assert.deepEqual([Number(cAuto1), Number(cAuto2)].sort((a, b) => a - b), [3, 4]);

    const manualResults = await Promise.allSettled([
      psqlAsRoleAsync('service_role', claimsSvc, `INSERT INTO public.drivers (movil_number) VALUES (77) RETURNING movil_number;`),
      psqlAsRoleAsync('service_role', claimsSvc, `INSERT INTO public.drivers (movil_number) VALUES (77) RETURNING movil_number;`),
    ]);
    const okCount = manualResults.filter((r) => r.status === 'fulfilled').length;
    const failCount = manualResults.filter((r) => r.status === 'rejected').length;
    assert.equal(okCount, 1);
    assert.equal(failCount, 1);

    // 5. Reactivación con número libre y ocupado
    console.log('5. Testing reactivation with free and occupied movil...');
    psql(`UPDATE public.drivers SET status = 'baja' WHERE id = '${d2[0]}';`);
    const reactFree = psqlAsRole('authenticated', claimsAdm, `SELECT movil_number FROM public.reactivate_driver('${d2[0]}');`);
    assert.equal(reactFree, '50');

    psql(`UPDATE public.drivers SET status = 'baja' WHERE id = '${d2[0]}';`);
    psql(`INSERT INTO public.drivers (movil_number) VALUES (50);`);
    const reactOcc = psqlAsRole('authenticated', claimsSup, `SELECT movil_number FROM public.reactivate_driver('${d2[0]}');`);
    assert.equal(reactOcc, '5');

    // 6. Integridad histórica + edición administrativa (SUPERADMIN, ADMIN, SUPERVISOR)
    console.log('6. Testing historical integrity + administrative edits...');
    const histRideId = psql(`INSERT INTO public.rides (ride_code, driver_id, status) VALUES ('JAT-HIST', '${d1[0]}', 'completed') RETURNING id;`).split(/\r?\n/)[0].trim();
    const histSettleId = psql(`INSERT INTO public.driver_settlements (driver_id) VALUES ('${d1[0]}') RETURNING id;`).split(/\r?\n/)[0].trim();

    const edSa = JSON.parse(psqlAsRole('authenticated', claimsSa,
      `SELECT public.update_driver_movil_number_atomic('${d1[0]}', 90, 'Reasignación Central');`
    ));
    assert.equal(edSa.changed, true);
    assert.equal(edSa.previous_movil_number, 1);
    assert.equal(edSa.new_movil_number, 90);
    assert.ok(edSa.audit_seq);

    const edAdm = JSON.parse(psqlAsRole('authenticated', claimsAdm,
      `SELECT public.update_driver_movil_number_atomic('${d1[0]}', 91, 'Ajuste Admin');`
    ));
    assert.equal(edAdm.new_movil_number, 91);

    const edSup = JSON.parse(psqlAsRole('authenticated', claimsSup,
      `SELECT public.update_driver_movil_number_atomic('${d1[0]}', 92, 'Ajuste Supervisor');`
    ));
    assert.equal(edSup.new_movil_number, 92);

    assert.equal(psql(`SELECT driver_id FROM public.rides WHERE id = '${histRideId}';`), d1[0]);
    assert.equal(psql(`SELECT driver_id FROM public.driver_settlements WHERE id = '${histSettleId}';`), d1[0]);

    // 7. Rechazos RBAC y bypass UPDATE directo
    console.log('7. Testing RBAC rejections and direct UPDATE guard...');
    expectFail(
      () => psqlAsRole('authenticated', claimsOp, `SELECT public.update_driver_movil_number_atomic('${d1[0]}', 99, 'Op');`),
      /42501|SUPERADMIN, ADMIN o SUPERVISOR/i,
      'Reject OPERATOR edit RPC'
    );
    expectFail(
      () => psqlAsRole('authenticated', claimsDrv1, `SELECT public.update_driver_movil_number_atomic('${d1[0]}', 99, 'Drv');`),
      /42501|SUPERADMIN, ADMIN o SUPERVISOR/i,
      'Reject DRIVER edit RPC'
    );
    expectFail(
      () => psqlAsRole('anon', claimsAnon, `SELECT public.update_driver_movil_number_atomic('${d1[0]}', 99, 'Anon');`),
      /permission denied/i,
      'Reject anon edit RPC'
    );
    expectFail(
      () => psqlAsRole('service_role', claimsSvc, `SELECT public.update_driver_movil_number_atomic('${d1[0]}', 99, 'Svc');`),
      /permission denied/i,
      'Reject service_role edit RPC'
    );
    expectFail(
      () => psqlAsRole('authenticated', claimsOp, `UPDATE public.drivers SET movil_number = 999 WHERE id = '${d1[0]}';`),
      /42501|RPC administrativa autorizada/i,
      'Block direct UPDATE of movil_number by OPERATOR'
    );

    // 8. Rechazo durante carrera en curso
    console.log('8. Testing active ride rejection...');
    const activeRideId = psql(`INSERT INTO public.rides (ride_code, driver_id, status) VALUES ('JAT-ACT', '${d1[0]}', 'assigned') RETURNING id;`).split(/\r?\n/)[0].trim();
    expectFail(
      () => psqlAsRole('authenticated', claimsSa, `SELECT public.update_driver_movil_number_atomic('${d1[0]}', 95, 'En curso');`),
      /P0001|carrera en curso/i,
      'Reject edit during active ride'
    );
    psql(`UPDATE public.rides SET status = 'completed' WHERE id = '${activeRideId}';`);

    // 9. Auditoría verificada
    const auditRows = psql(`SELECT count(*) FROM public.user_lifecycle_audit_log WHERE target_profile_id = '${DRV_P1}' AND metadata->>'scope' = 'driver_movil_update';`);
    assert.equal(auditRows, '3');

    // 10. Rollback en DB_RB
    console.log('9. Testing exact rollback on DB_RB...');
    psql(fs.readFileSync(RB_D063, 'utf8'), DB_RB);
    const rbFuncs = psql(`SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('_next_available_movil_number', 'protect_driver_movil_number_update', 'update_driver_movil_number_atomic');`, DB_RB);
    assert.equal(rbFuncs, '0');

    console.log('D063_PG17_ALL_PASS');
  } finally {
    try { runDocker(['rm', '-f', CONTAINER]); } catch {}
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
