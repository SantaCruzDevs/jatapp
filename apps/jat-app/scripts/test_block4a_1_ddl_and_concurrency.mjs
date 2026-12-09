import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const appRoot = path.resolve(__dirname, '..');

const CONTAINER = 'jatapp_b4a1_pg17_test';
const MIG_PATH = path.join(appRoot, 'supabase/migrations/20261209000001_block4a_corporate_memberships_and_invitations.sql');
const RB_PATH = path.join(appRoot, 'supabase/migrations/rollback/20261209000001_block4a_corporate_memberships_and_invitations_rollback.sql');
const REASSIGN_MIG_PATH = path.join(appRoot, 'supabase/migrations/20261116120000_enforce_single_active_ontheway_ride.sql');

function execCmd(cmd, args, input = null) {
  return new Promise((resolve, reject) => {
    const child = execFile(cmd, args, { maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(`${cmd} ${args.join(' ')} failed: ${stderr || err.message}`));
      resolve(stdout.trim());
    });
    if (input !== null) {
      child.stdin.write(input);
      child.stdin.end();
    }
  });
}

async function psql(sql) {
  return execCmd('docker', ['exec', '-e', 'PGPASSWORD=postgres', '-i', CONTAINER, 'psql', '-h', '127.0.0.1', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', '-t', '-A'], sql);
}

async function main() {
  await execCmd('docker', ['rm', '-f', CONTAINER]).catch(() => {});
  await execCmd('docker', [
    'run', '-d', '--name', CONTAINER, '-p', '127.0.0.1:5441:5432',
    '-e', 'POSTGRES_PASSWORD=postgres', '-e', 'POSTGRES_DB=postgres', 'postgres:17-alpine',
  ]);

  try {
    for (let i = 0; i < 40; i++) {
      try {
        const ready = await psql('SELECT 1;');
        if (ready === '1') break;
      } catch {
        await new Promise((r) => setTimeout(r, 300));
      }
    }

    // Bootstrap minimal base schema matching Staging dependencies
    await psql(`
      CREATE EXTENSION IF NOT EXISTS pgcrypto;
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE TABLE auth.users (id UUID PRIMARY KEY, email TEXT);
      CREATE TABLE public.companies (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        business_name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        parent_company_id UUID NULL REFERENCES public.companies(id),
        primary_contact_customer_id UUID NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE public.profiles (id UUID PRIMARY KEY REFERENCES auth.users(id), full_name TEXT, role TEXT NOT NULL);
      CREATE TABLE public.customers (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        full_name TEXT NOT NULL,
        phone TEXT NOT NULL,
        email TEXT,
        company_id UUID REFERENCES public.companies(id) ON DELETE SET NULL,
        user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
        CONSTRAINT uq_customers_id_company UNIQUE (id, company_id)
      );
      ALTER TABLE public.companies
        ADD CONSTRAINT fk_companies_primary_contact
        FOREIGN KEY (primary_contact_customer_id, id)
        REFERENCES public.customers(id, company_id)
        ON DELETE SET NULL (primary_contact_customer_id);
      CREATE TABLE public.company_users (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
        profile_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (company_id, profile_id)
      );
      CREATE TABLE public.rides (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        ride_code TEXT NOT NULL DEFAULT 'JAT-TEST',
        company_id UUID REFERENCES public.companies(id),
        customer_id UUID REFERENCES public.customers(id) ON DELETE SET NULL,
        driver_id UUID NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        is_settled BOOLEAN NOT NULL DEFAULT FALSE,
        settlement_id UUID NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE public.drivers (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        profile_id UUID NOT NULL REFERENCES public.profiles(id),
        movil_number INT NOT NULL,
        status TEXT NOT NULL DEFAULT 'available',
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE public.ride_reassignments (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        ride_id UUID NOT NULL REFERENCES public.rides(id),
        previous_driver_id UUID NULL,
        previous_movil_number INT NULL,
        new_driver_id UUID NOT NULL,
        new_movil_number INT NOT NULL,
        reason_category TEXT NOT NULL,
        reason_detail TEXT NULL,
        reassigned_by UUID NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE public.ride_timeline (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        ride_id UUID NOT NULL REFERENCES public.rides(id),
        status_from TEXT NOT NULL,
        status_to TEXT NOT NULL,
        event_title TEXT NOT NULL,
        event_description TEXT NOT NULL,
        actor_id UUID NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS UUID LANGUAGE sql STABLE AS $$
        SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::UUID;
      $$;
      CREATE OR REPLACE FUNCTION public.has_permission(p_perm TEXT) RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
        SELECT TRUE;
      $$;
      CREATE OR REPLACE FUNCTION public.lock_company_hierarchy_statement()
      RETURNS TRIGGER LANGUAGE plpgsql SECURITY INVOKER AS $$
      BEGIN
        PERFORM pg_advisory_xact_lock(2026112501);
        RETURN NULL;
      END;
      $$;
      CREATE TRIGGER trg_companies_hierarchy_lock_stmt
        BEFORE INSERT OR UPDATE OF parent_company_id ON public.companies
        FOR EACH STATEMENT
        EXECUTE FUNCTION public.lock_company_hierarchy_statement();
    `);

    // Load real reassign_ride_driver_atomic from migration 20261116120000
    const reassignSrc = fs.readFileSync(REASSIGN_MIG_PATH, 'utf8');
    const fnStart = reassignSrc.indexOf('CREATE OR REPLACE FUNCTION public.reassign_ride_driver_atomic(');
    const fnEnd = reassignSrc.indexOf('$$;', fnStart);
    assert.ok(fnStart !== -1 && fnEnd !== -1, 'Expected to locate reassign_ride_driver_atomic in migration');
    const reassignFnSql = reassignSrc.slice(fnStart, fnEnd + 3);
    await psql(reassignFnSql);

    // 0. Pre-populate historical company_users rows (including >1 row for same profile_id) BEFORE migration
    const histIdsRaw = await psql(`
      WITH ins_u AS (
        INSERT INTO auth.users (id, email)
        VALUES ('11111111-1111-1111-1111-111111111111', 'hist_dup@test.local')
        RETURNING id
      ), ins_p AS (
        INSERT INTO public.profiles (id, full_name, role)
        SELECT id, 'Hist Dup User', 'CLIENT_USER' FROM ins_u
        RETURNING id
      ), ins_c AS (
        INSERT INTO public.companies (id, business_name, status, parent_company_id)
        VALUES
          ('22222222-2222-2222-2222-222222222221', 'Hist Matriz A', 'active', NULL),
          ('22222222-2222-2222-2222-222222222222', 'Hist Matriz B', 'active', NULL)
        RETURNING id
      )
      INSERT INTO public.company_users (id, company_id, profile_id)
      VALUES
        ('33333333-3333-3333-3333-333333333331', '22222222-2222-2222-2222-222222222221', '11111111-1111-1111-1111-111111111111'),
        ('33333333-3333-3333-3333-333333333332', '22222222-2222-2222-2222-222222222222', '11111111-1111-1111-1111-111111111111')
      RETURNING id;
    `);
    assert.equal(histIdsRaw.split(/\r?\n/).filter(Boolean).length, 2, 'Expected 2 pre-migration company_users rows');

    // 1. Apply BLOCK 4A-1 migration transactionally
    const migSql = fs.readFileSync(MIG_PATH, 'utf8');
    await psql(`BEGIN;\n${migSql}\nCOMMIT;`);

    // Verify historical company_users preservation: is_active IS NULL, IDs intact, no premature uq_company_users_one_active_per_profile
    const histNullCount = Number(await psql(`
      SELECT count(*) FROM public.company_users
      WHERE profile_id = '11111111-1111-1111-1111-111111111111'
        AND is_active IS NULL
        AND id IN ('33333333-3333-3333-3333-333333333331', '33333333-3333-3333-3333-333333333332');
    `));
    assert.equal(histNullCount, 2, 'Expected historical company_users rows (incl. duplicate profile_id) to keep is_active IS NULL');
    const premIdxCount = Number(await psql(`
      SELECT count(*) FROM pg_indexes
      WHERE schemaname = 'public' AND indexname = 'uq_company_users_one_active_per_profile';
    `));
    assert.equal(premIdxCount, 0, 'Expected uq_company_users_one_active_per_profile NOT to be created before reconciliation');

    // 2. Seed test entities + test constraints, cycles, immutability, FKs & concurrency
    await psql(`
      DO $$
      DECLARE
        v_mat1 UUID := gen_random_uuid();
        v_mat2 UUID := gen_random_uuid();
        v_br1  UUID := gen_random_uuid();
        v_br2  UUID := gen_random_uuid();
        v_u1   UUID := gen_random_uuid();
        v_u2   UUID := gen_random_uuid();
        v_cust1 UUID := gen_random_uuid();
        v_cu1  UUID := gen_random_uuid();
        v_cub1 UUID;
        v_inv1 UUID := gen_random_uuid();
        v_ride_hist UUID := gen_random_uuid();
        v_ride_new  UUID := gen_random_uuid();
      BEGIN
        INSERT INTO auth.users VALUES (v_u1, 'admin@m1.test'), (v_u2, 'req@m1.test');
        INSERT INTO public.profiles VALUES (v_u1, 'Admin M1', 'CLIENT_USER'), (v_u2, 'Req M1', 'CLIENT_USER');
        INSERT INTO public.companies (id, business_name, status, parent_company_id) VALUES
          (v_mat1, 'Matriz 1', 'active', NULL),
          (v_mat2, 'Matriz 2', 'active', NULL),
          (v_br1,  'Sucursal 1', 'active', v_mat1),
          (v_br2,  'Sucursal Otra', 'active', v_mat2);

        -- fk_companies_primary_contact compatibility with customers.root_company_id
        INSERT INTO public.customers (id, full_name, phone, company_id, root_company_id, user_id)
        VALUES (v_cust1, 'Req M1', '70000001', v_mat1, v_mat1, v_u2);
        UPDATE public.companies SET primary_contact_customer_id = v_cust1 WHERE id = v_mat1;

        INSERT INTO public.company_users (id, company_id, profile_id, root_company_id, corporate_role, customer_id, is_active)
        VALUES (v_cu1, v_mat1, v_u2, v_mat1, 'REQUESTER', v_cust1, TRUE);

        -- Cross-matrix branch assignment must fail
        BEGIN
          INSERT INTO public.company_user_branches (company_user_id, branch_company_id, granted_by)
          VALUES (v_cu1, v_br2, v_u1);
          RAISE EXCEPTION 'Expected cross-matrix branch insert to fail';
        EXCEPTION WHEN invalid_parameter_value THEN NULL; END;

        -- Valid branch grant -> revoke -> block REVOKED->ACTIVE -> block DELETE -> re-grant new row
        INSERT INTO public.company_user_branches (company_user_id, branch_company_id, granted_by)
        VALUES (v_cu1, v_br1, v_u1) RETURNING id INTO v_cub1;

        UPDATE public.company_user_branches
        SET status = 'REVOKED', revoked_by = v_u1, revoked_at = clock_timestamp(), revocation_reason = 'MANUAL'
        WHERE id = v_cub1;

        BEGIN
          UPDATE public.company_user_branches SET status = 'ACTIVE', revoked_at = NULL, revoked_by = NULL WHERE id = v_cub1;
          RAISE EXCEPTION 'Expected REVOKED->ACTIVE to fail';
        EXCEPTION WHEN invalid_parameter_value THEN NULL; END;

        BEGIN
          DELETE FROM public.company_user_branches WHERE id = v_cub1;
          RAISE EXCEPTION 'Expected DELETE on company_user_branches to fail';
        EXCEPTION WHEN insufficient_privilege THEN NULL; END;

        -- New cycle creates new row cleanly
        INSERT INTO public.company_user_branches (company_user_id, branch_company_id, granted_by)
        VALUES (v_cu1, v_br1, v_u1);

        -- Reparenting branch to mat2 auto-revokes ACTIVE assignment preserving history
        UPDATE public.companies SET parent_company_id = v_mat2 WHERE id = v_br1;
        IF (SELECT count(*) FROM public.company_user_branches WHERE company_user_id = v_cu1 AND status = 'ACTIVE') <> 0 THEN
          RAISE EXCEPTION 'Expected reparenting to revoke active branch assignments';
        END IF;

        -- Snapshot immutability: BEFORE INSERT ignores spoofed value; BEFORE UPDATE blocks all changes (including NULL->value)
        INSERT INTO public.rides (id, company_id, customer_id, root_company_id_snapshot)
        VALUES (v_ride_hist, v_mat1, v_cust1, v_mat2);
        IF (SELECT root_company_id_snapshot FROM public.rides WHERE id = v_ride_hist) <> v_mat1 THEN
          RAISE EXCEPTION 'Expected BEFORE INSERT to ignore spoofed snapshot and compute v_mat1';
        END IF;
        BEGIN
          UPDATE public.rides SET root_company_id_snapshot = v_mat2 WHERE id = v_ride_hist;
          RAISE EXCEPTION 'Expected snapshot mutation to fail';
        EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
        -- Driver update (simulating reassign_ride_driver_atomic) succeeds
        UPDATE public.rides SET driver_id = gen_random_uuid() WHERE id = v_ride_hist;

        -- New ride auto-populates root_company_id_snapshot
        INSERT INTO public.rides (id, company_id, customer_id) VALUES (v_ride_new, v_br1, v_cust1);
        IF (SELECT root_company_id_snapshot FROM public.rides WHERE id = v_ride_new) <> v_mat2 THEN
          RAISE EXCEPTION 'Expected auto snapshot = v_mat2';
        END IF;

        -- Invitations: ACCEPTED requires metadata; company_invitation_branches blocks cross-matrix branch
        BEGIN
          INSERT INTO public.company_invitations (id, root_company_id, invited_email, corporate_role, token_hash, expires_at, status, invited_by)
          VALUES (v_inv1, v_mat1, 'x@m1.test', 'REQUESTER', 'h1', NOW() + interval '72 hours', 'ACCEPTED', v_u1);
          RAISE EXCEPTION 'Expected ACCEPTED without accepted_by to fail';
        EXCEPTION WHEN check_violation THEN NULL; END;

        INSERT INTO public.company_invitations (id, root_company_id, invited_email, corporate_role, token_hash, expires_at, status, invited_by)
        VALUES (v_inv1, v_mat1, 'x@m1.test', 'REQUESTER', 'h1_ok', NOW() + interval '72 hours', 'PENDING', v_u1);
        BEGIN
          INSERT INTO public.company_invitation_branches (invitation_id, branch_company_id) VALUES (v_inv1, v_br2);
          RAISE EXCEPTION 'Expected cross-matrix invitation branch to fail';
        EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
      END $$;
    `);

    // 3. Parallel concurrency test on company_user_branches active uniqueness
    await psql(`
      INSERT INTO auth.users VALUES ('00000000-0000-0000-0000-000000000010', 'conc@m1.test');
      INSERT INTO public.profiles VALUES ('00000000-0000-0000-0000-000000000010', 'Conc', 'CLIENT_USER');
      INSERT INTO public.companies (id, business_name, status) VALUES ('00000000-0000-0000-0000-000000000020', 'Conc Mat', 'active');
      INSERT INTO public.company_users (id, company_id, profile_id, root_company_id, corporate_role, is_active)
      VALUES ('00000000-0000-0000-0000-000000000030', '00000000-0000-0000-0000-000000000020', '00000000-0000-0000-0000-000000000010', '00000000-0000-0000-0000-000000000020', 'REQUESTER', TRUE);
    `);
    const concRes = await Promise.allSettled(
      Array.from({ length: 5 }, () =>
        psql("INSERT INTO public.company_user_branches (company_user_id, branch_company_id) VALUES ('00000000-0000-0000-0000-000000000030', '00000000-0000-0000-0000-000000000020');")
      )
    );
    const okCnt = concRes.filter((r) => r.status === 'fulfilled').length;
    assert.equal(okCnt, 1, `Expected exactly 1 concurrent active branch insert to succeed, got ${okCnt}`);

    // 3B. True 2-connection concurrent reparenting tests (both lock acquisition orders)
    await psql(`
      INSERT INTO auth.users (id, email) VALUES
        ('44444444-4444-4444-4444-444444444441', 'c_adm@test.local'),
        ('44444444-4444-4444-4444-444444444442', 'c_req@test.local');
      INSERT INTO public.profiles (id, full_name, role) VALUES
        ('44444444-4444-4444-4444-444444444441', 'Conc Admin', 'ADMIN'),
        ('44444444-4444-4444-4444-444444444442', 'Conc Req', 'CLIENT_USER');
      INSERT INTO public.companies (id, business_name, status, parent_company_id) VALUES
        ('55555555-5555-5555-5555-555555555551', 'Conc Mat 1', 'active', NULL),
        ('55555555-5555-5555-5555-555555555552', 'Conc Mat 2', 'active', NULL),
        ('55555555-5555-5555-5555-555555555553', 'Conc Br A', 'active', '55555555-5555-5555-5555-555555555551'),
        ('55555555-5555-5555-5555-555555555554', 'Conc Br B', 'active', '55555555-5555-5555-5555-555555555551');
      INSERT INTO public.company_users (id, company_id, profile_id, root_company_id, corporate_role, is_active) VALUES
        ('66666666-6666-6666-6666-666666666661', '55555555-5555-5555-5555-555555555551', '44444444-4444-4444-4444-444444444442', '55555555-5555-5555-5555-555555555551', 'REQUESTER', TRUE);
    `);

    // Order 1: Tx A (branch insert) acquires lock first and holds 0.5s; Tx B (reparent Br A -> Mat 2) starts 0.15s later and waits
    const order1Res = await Promise.all([
      psql(`
        BEGIN;
        INSERT INTO public.company_user_branches (company_user_id, branch_company_id, granted_by)
        VALUES ('66666666-6666-6666-6666-666666666661', '55555555-5555-5555-5555-555555555553', '44444444-4444-4444-4444-444444444441');
        SELECT pg_sleep(0.5);
        COMMIT;
      `),
      (async () => {
        await new Promise((r) => setTimeout(r, 150));
        return psql(`
          BEGIN;
          UPDATE public.companies SET parent_company_id = '55555555-5555-5555-5555-555555555552'
          WHERE id = '55555555-5555-5555-5555-555555555553';
          COMMIT;
        `);
      })(),
    ]);
    assert.equal(order1Res.length, 2, 'Expected Order 1 concurrent reparenting to complete without deadlock');
    const brAActive = Number(await psql("SELECT count(*) FROM public.company_user_branches WHERE branch_company_id = '55555555-5555-5555-5555-555555555553' AND status = 'ACTIVE';"));
    const brARevoked = Number(await psql("SELECT count(*) FROM public.company_user_branches WHERE branch_company_id = '55555555-5555-5555-5555-555555555553' AND status = 'REVOKED' AND revocation_reason = 'BRANCH_REPARENTED';"));
    assert.equal(brAActive, 0, 'Order 1: expected 0 ACTIVE assignments after reparenting');
    assert.equal(brARevoked, 1, 'Order 1: expected 1 REVOKED (BRANCH_REPARENTED) historical row');

    // Order 2: Tx B (reparent Br B -> Mat 2) acquires lock first and holds 0.5s; Tx A (branch insert for old Mat 1) starts 0.15s later and waits
    const order2Res = await Promise.allSettled([
      psql(`
        BEGIN;
        UPDATE public.companies SET parent_company_id = '55555555-5555-5555-5555-555555555552'
        WHERE id = '55555555-5555-5555-5555-555555555554';
        SELECT pg_sleep(0.5);
        COMMIT;
      `),
      (async () => {
        await new Promise((r) => setTimeout(r, 150));
        return psql(`
          BEGIN;
          INSERT INTO public.company_user_branches (company_user_id, branch_company_id, granted_by)
          VALUES ('66666666-6666-6666-6666-666666666661', '55555555-5555-5555-5555-555555555554', '44444444-4444-4444-4444-444444444441');
          COMMIT;
        `);
      })(),
    ]);
    assert.equal(order2Res[0].status, 'fulfilled', 'Order 2: reparenting Tx B must succeed');
    assert.equal(order2Res[1].status, 'rejected', 'Order 2: stale branch insert Tx A must fail cleanly after lock release');
    assert.match(order2Res[1].reason.message, /no pertenece a la empresa matriz de la membresía/i, 'Order 2: expected cross-matrix error, not deadlock');
    const brBActive = Number(await psql("SELECT count(*) FROM public.company_user_branches WHERE branch_company_id = '55555555-5555-5555-5555-555555555554' AND status = 'ACTIVE';"));
    assert.equal(brBActive, 0, 'Order 2: expected 0 ACTIVE assignments for reparented Br B');

    // 4. Real reassign_ride_driver_atomic execution test
    const reassignJsonStr = await psql(`
      DO $$
      DECLARE
        v_d1 UUID := '77777777-7777-7777-7777-777777777771';
        v_d2 UUID := '77777777-7777-7777-7777-777777777772';
        v_p1 UUID := '77777777-7777-7777-7777-777777777781';
        v_p2 UUID := '77777777-7777-7777-7777-777777777782';
        v_r1 UUID := '88888888-8888-8888-8888-888888888881';
      BEGIN
        INSERT INTO auth.users (id, email) VALUES (v_p1, 'drv1@test.local'), (v_p2, 'drv2@test.local');
        INSERT INTO public.profiles (id, full_name, role) VALUES (v_p1, 'Driver Uno', 'DRIVER'), (v_p2, 'Driver Dos', 'DRIVER');
        INSERT INTO public.drivers (id, profile_id, movil_number, status) VALUES (v_d1, v_p1, 101, 'busy'), (v_d2, v_p2, 102, 'available');
        INSERT INTO public.rides (id, ride_code, company_id, driver_id, status)
        VALUES (v_r1, 'JAT-404', '55555555-5555-5555-5555-555555555553', v_d1, 'assigned');
      END $$;
      BEGIN;
      SET LOCAL request.jwt.claim.sub = '44444444-4444-4444-4444-444444444441';
      SELECT public.reassign_ride_driver_atomic(
        '88888888-8888-8888-8888-888888888881'::UUID,
        '77777777-7777-7777-7777-777777777772'::UUID,
        'OTRO',
        'Prueba real BLOCK 4A-1'
      )::TEXT;
      COMMIT;
    `);
    const lines = reassignJsonStr.split(/\r?\n/).filter(Boolean);
    const reassignRes = JSON.parse(lines[lines.length - 1]);
    assert.equal(reassignRes.success, true, `Expected reassign_ride_driver_atomic success=true, got ${JSON.stringify(reassignRes)}`);
    assert.equal(reassignRes.new_driver_id, '77777777-7777-7777-7777-777777777772');
    const rideAfter = await psql("SELECT driver_id || '|' || root_company_id_snapshot FROM public.rides WHERE id = '88888888-8888-8888-8888-888888888881';");
    assert.equal(rideAfter, '77777777-7777-7777-7777-777777777772|55555555-5555-5555-5555-555555555552', 'Expected driver_id updated and root_company_id_snapshot preserved');

    // 5. Transactional rollback & zero residual objects
    const rbSql = fs.readFileSync(RB_PATH, 'utf8');
    await psql(`BEGIN;\n${rbSql}\nCOMMIT;`);
    const remTbl = Number(await psql("SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name IN ('company_user_branches','company_invitations','company_invitation_branches');"));
    assert.equal(remTbl, 0, 'Expected 0 residual BLOCK 4A tables after rollback');
    console.log('BLOCK4A_1_PG17_DDL_CONCURRENCY_AND_ROLLBACK_TESTS: PASS');
  } finally {
    await execCmd('docker', ['rm', '-f', CONTAINER]).catch(() => {});
  }
}

main().catch((err) => {
  console.error('BLOCK4A_1_TEST_FAILED:', err);
  process.exit(1);
});
