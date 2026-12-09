import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');
const MIG_4A1 = path.join(APP_DIR, 'supabase', 'migrations', '20261209000001_block4a_corporate_memberships_and_invitations.sql');
const MIG_4A2 = path.join(APP_DIR, 'supabase', 'migrations', '20261209000002_block4a_corporate_isolation_and_offline_v20.sql');
const MIG_4A3 = path.join(APP_DIR, 'supabase', 'migrations', '20261209000003_block4a_3_company_invitations_lifecycle.sql');
const MIG_4A5 = path.join(APP_DIR, 'supabase', 'migrations', '20261209000004_block4a_5_corporate_portal_hardening.sql');
const RB_4A5 = path.join(APP_DIR, 'supabase', 'migrations', 'rollback', '20261209000004_block4a_5_corporate_portal_hardening_rollback.sql');

const CONTAINER = 'jatapp_b4a5_test_pg17';
const PORT = 55439;
const DB = 'jatapp_b4a5_test';
const PASS = 'pg17_b4a5_local_only';

function runDocker(args, opts = {}) {
  return execFileSync('docker', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], ...opts });
}

function psql(sql) {
  return execFileSync(
    'docker',
    ['exec', '-i', CONTAINER, 'psql', '-U', 'postgres', '-d', DB, '-X', '-t', '-A', '-v', 'ON_ERROR_STOP=1'],
    { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }
  ).trim();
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
  throw new Error('PG17 container did not become ready in time');
}

async function main() {
  try {
    try { runDocker(['rm', '-f', CONTAINER]); } catch {}

    runDocker([
      'run', '-d', '--name', CONTAINER,
      '-e', `POSTGRES_PASSWORD=${PASS}`,
      '-e', `POSTGRES_DB=${DB}`,
      '-p', `127.0.0.1:${PORT}:5432`,
      'postgres:17-alpine',
    ]);

    await waitReady();

    // 1. Bootstrap base tables + REAL is_active_account() & get_user_role() from Staging
    psql(`
      CREATE EXTENSION IF NOT EXISTS pgcrypto;
      CREATE SCHEMA IF NOT EXISTS auth;
      DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE service_role NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT NULLIF(btrim(COALESCE(current_setting('request.jwt.claims', true)::jsonb ->> 'sub', '')), '')::uuid;
      $$;

      CREATE TABLE auth.users (
        id uuid PRIMARY KEY,
        email text,
        raw_user_meta_data jsonb DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE public.companies (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        business_name text NOT NULL,
        trade_name text,
        nit text,
        email text,
        status text NOT NULL DEFAULT 'active',
        parent_company_id uuid NULL REFERENCES public.companies(id),
        primary_contact_customer_id uuid NULL,
        uses_ticket_contract boolean NOT NULL DEFAULT false,
        tax_mode text NOT NULL DEFAULT 'SIN_FACTURA',
        reports_enabled boolean NOT NULL DEFAULT true,
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE public.profiles (
        id uuid PRIMARY KEY REFERENCES auth.users(id),
        full_name text,
        role varchar NOT NULL,
        is_active boolean NOT NULL DEFAULT true,
        token_valid_after timestamptz NOT NULL DEFAULT '2026-01-01T00:00:00Z'::timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE public.customers (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        full_name text NOT NULL,
        phone text NOT NULL DEFAULT '70000000',
        email text,
        company_id uuid REFERENCES public.companies(id) ON DELETE SET NULL,
        user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
        CONSTRAINT uq_customers_id_company UNIQUE (id, company_id)
      );

      ALTER TABLE public.companies
        ADD CONSTRAINT fk_companies_primary_contact
        FOREIGN KEY (primary_contact_customer_id, id)
        REFERENCES public.customers(id, company_id)
        ON DELETE SET NULL (primary_contact_customer_id);

      CREATE TABLE public.company_users (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
        profile_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (company_id, profile_id)
      );

      CREATE TABLE public.profile_login_aliases (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        profile_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
        company_id uuid REFERENCES public.companies(id) ON DELETE CASCADE,
        alias_type text NOT NULL,
        alias_value text NOT NULL,
        is_active boolean NOT NULL DEFAULT true
      );

      CREATE TABLE public.drivers (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        profile_id uuid REFERENCES public.profiles(id),
        status text NOT NULL DEFAULT 'available',
        is_active boolean NOT NULL DEFAULT true
      );

      CREATE TABLE public.driver_settlements (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        driver_id uuid REFERENCES public.drivers(id),
        status text NOT NULL DEFAULT 'open'
      );

      CREATE TABLE public.rides (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        ride_code text NOT NULL DEFAULT 'TK-2612-000001',
        company_id uuid REFERENCES public.companies(id),
        customer_id uuid REFERENCES public.customers(id) ON DELETE SET NULL,
        driver_id uuid REFERENCES public.drivers(id),
        pickup_address text NOT NULL DEFAULT 'Origen',
        destination_address text NOT NULL DEFAULT 'Destino',
        status text NOT NULL DEFAULT 'pending',
        fare_status text NOT NULL DEFAULT 'estimated',
        total_fare numeric(10,2) DEFAULT 30.00,
        payment_method text DEFAULT 'cash',
        requester_person text,
        requester_phone text,
        created_by uuid REFERENCES public.profiles(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE public.corporate_tickets (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        ride_id uuid NOT NULL REFERENCES public.rides(id),
        driver_id uuid REFERENCES public.drivers(id),
        settlement_id uuid REFERENCES public.driver_settlements(id),
        amount numeric(10,2) NOT NULL DEFAULT 0,
        ticket_code text NOT NULL,
        status text NOT NULL DEFAULT 'pending',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE public.company_settlements (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        company_id uuid REFERENCES public.companies(id),
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE public.user_lifecycle_audit_log (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        actor_profile_id uuid REFERENCES public.profiles(id),
        target_profile_id uuid REFERENCES public.profiles(id),
        action text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE OR REPLACE FUNCTION public.is_active_account()
      RETURNS boolean
      LANGUAGE plpgsql
      STABLE SECURITY DEFINER
      SET search_path TO 'public', 'pg_temp'
      AS $function$
      DECLARE
        v_uid UUID;
        v_is_active BOOLEAN;
        v_token_valid_after TIMESTAMPTZ;
        v_claims_raw TEXT;
        v_claims JSONB;
        v_iat_raw TEXT;
        v_iat_epoch DOUBLE PRECISION;
        v_iat_ts TIMESTAMPTZ;
      BEGIN
        BEGIN
          v_uid := auth.uid();
        EXCEPTION WHEN OTHERS THEN
          RETURN FALSE;
        END;
        IF v_uid IS NULL THEN RETURN FALSE; END IF;

        SELECT p.is_active, p.token_valid_after
        INTO v_is_active, v_token_valid_after
        FROM public.profiles p
        WHERE p.id = v_uid;

        IF NOT FOUND OR v_is_active IS NOT TRUE OR v_token_valid_after IS NULL THEN
          RETURN FALSE;
        END IF;

        v_claims_raw := NULLIF(btrim(COALESCE(current_setting('request.jwt.claims', true), '')), '');
        IF v_claims_raw IS NOT NULL THEN
          BEGIN
            v_claims := v_claims_raw::jsonb;
          EXCEPTION WHEN OTHERS THEN
            RETURN FALSE;
          END;
          v_iat_raw := NULLIF(btrim(COALESCE(v_claims ->> 'iat', '')), '');
        ELSE
          v_iat_raw := NULLIF(btrim(COALESCE(current_setting('request.jwt.claim.iat', true), '')), '');
        END IF;

        IF v_iat_raw IS NULL OR v_iat_raw !~ '^[0-9]+(\\.[0-9]+)?$' THEN
          RETURN FALSE;
        END IF;

        BEGIN
          v_iat_epoch := v_iat_raw::double precision;
          v_iat_ts := to_timestamp(v_iat_epoch);
        EXCEPTION WHEN OTHERS THEN
          RETURN FALSE;
        END;

        IF v_iat_ts IS NULL OR v_iat_ts < date_trunc('second', v_token_valid_after) THEN
          RETURN FALSE;
        END IF;

        RETURN TRUE;
      END;
      $function$;

      CREATE OR REPLACE FUNCTION public.get_user_role()
      RETURNS character varying
      LANGUAGE plpgsql
      STABLE SECURITY DEFINER
      SET search_path TO 'public', 'pg_temp'
      AS $function$
      DECLARE
        u_role VARCHAR;
      BEGIN
        IF NOT public.is_active_account() THEN
          RETURN NULL;
        END IF;
        SELECT role INTO u_role FROM public.profiles WHERE id = auth.uid();
        RETURN u_role;
      END;
      $function$;

      GRANT SELECT ON public.company_users, public.profiles, public.companies, public.rides, public.customers TO authenticated;
    `);

    // 2. Apply REAL migrations 4A-1, 4A-2, 4A-3
    psql(fs.readFileSync(MIG_4A1, 'utf8'));
    psql(fs.readFileSync(MIG_4A2, 'utf8'));
    psql(fs.readFileSync(MIG_4A3, 'utf8'));

    // Snapshot pg_policies before 4A-5
    const policiesBefore = psql(`
      SELECT schemaname || '.' || tablename || ':' || policyname || ':' || cmd
      FROM pg_policies
      WHERE schemaname = 'public'
      ORDER BY 1;
    `);

    // Apply REAL migration 4A-5
    psql(fs.readFileSync(MIG_4A5, 'utf8'));

    // Verify pg_policies unchanged after 4A-5
    const policiesAfter = psql(`
      SELECT schemaname || '.' || tablename || ':' || policyname || ':' || cmd
      FROM pg_policies
      WHERE schemaname = 'public'
      ORDER BY 1;
    `);
    assert.equal(policiesAfter, policiesBefore, 'RLS policies must remain intact after 4A-5');
    console.log('TEST PASS [RLS policies preserved after 4A-5]');

    // 3. Seed synthetic multi-tenant fixtures matching real schema
    psql(`
      INSERT INTO public.companies (id, business_name, status) VALUES
        ('10000000-0000-0000-0000-000000000001', 'Farmacorp', 'active'),
        ('10000000-0000-0000-0000-000000000002', 'Baneco', 'active'),
        ('10000000-0000-0000-0000-000000000003', 'Suspended Co', 'suspended'),
        ('10000000-0000-0000-0000-000000000004', 'Inactive Profile Co', 'active');

      INSERT INTO auth.users (id, email) VALUES
        ('20000000-0000-0000-0000-000000000001', 'admin@farmacorp.bo'),
        ('20000000-0000-0000-0000-000000000002', 'soli1@farmacorp.bo'),
        ('20000000-0000-0000-0000-000000000003', 'soli2@farmacorp.bo'),
        ('20000000-0000-0000-0000-000000000004', 'admin@baneco.bo'),
        ('20000000-0000-0000-0000-000000000005', 'soli1@baneco.bo'),
        ('20000000-0000-0000-0000-000000000006', 'inactive_prof@farmacorp.bo'),
        ('20000000-0000-0000-0000-000000000007', 'inactive_cu@farmacorp.bo'),
        ('20000000-0000-0000-0000-000000000008', 'legacy@farmacorp.bo'),
        ('20000000-0000-0000-0000-000000000009', 'orphan@farmacorp.bo'),
        ('20000000-0000-0000-0000-000000000010', 'admin@suspended.bo');

      INSERT INTO public.profiles (id, full_name, role, is_active, token_valid_after) VALUES
        ('20000000-0000-0000-0000-000000000001', 'Admin Farmacorp', 'CLIENT_USER', true, '2026-06-01T00:00:00Z'),
        ('20000000-0000-0000-0000-000000000002', 'Soli Farma 1', 'CLIENT_USER', true, '2026-06-01T00:00:00Z'),
        ('20000000-0000-0000-0000-000000000003', 'Soli Farma 2', 'CLIENT_USER', true, '2026-06-01T00:00:00Z'),
        ('20000000-0000-0000-0000-000000000004', 'Admin Baneco', 'CLIENT_USER', true, '2026-06-01T00:00:00Z'),
        ('20000000-0000-0000-0000-000000000005', 'Soli Baneco 1', 'CLIENT_USER', true, '2026-06-01T00:00:00Z'),
        ('20000000-0000-0000-0000-000000000006', 'Inactive Profile', 'CLIENT_USER', false, '2026-06-01T00:00:00Z'),
        ('20000000-0000-0000-0000-000000000007', 'Inactive CU', 'CLIENT_USER', true, '2026-06-01T00:00:00Z'),
        ('20000000-0000-0000-0000-000000000008', 'Legacy User', 'CLIENT_USER', true, '2026-06-01T00:00:00Z'),
        ('20000000-0000-0000-0000-000000000009', 'Orphan User', 'CLIENT_USER', true, '2026-06-01T00:00:00Z'),
        ('20000000-0000-0000-0000-000000000010', 'Suspended Co Admin', 'CLIENT_USER', true, '2026-06-01T00:00:00Z');

      INSERT INTO public.company_users (id, company_id, root_company_id, profile_id, corporate_role, is_active) VALUES
        ('30000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', 'PRIMARY_ADMIN', true),
        ('30000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000002', 'REQUESTER', true),
        ('30000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000003', 'REQUESTER', true),
        ('30000000-0000-0000-0000-000000000004', '10000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000004', 'PRIMARY_ADMIN', true),
        ('30000000-0000-0000-0000-000000000005', '10000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000005', 'REQUESTER', true),
        ('30000000-0000-0000-0000-000000000006', '10000000-0000-0000-0000-000000000004', '10000000-0000-0000-0000-000000000004', '20000000-0000-0000-0000-000000000006', 'PRIMARY_ADMIN', true),
        ('30000000-0000-0000-0000-000000000007', '10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000007', 'PRIMARY_ADMIN', false),
        ('30000000-0000-0000-0000-000000000008', '10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000008', 'LEGACY_SHARED', true),
        ('30000000-0000-0000-0000-000000000010', '10000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000003', '20000000-0000-0000-0000-000000000010', 'PRIMARY_ADMIN', true);

      INSERT INTO public.company_invitations (id, root_company_id, invited_email, corporate_role, token_hash, status, expires_at, invited_by) VALUES
        ('40000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'farma_inv@farmacorp.bo', 'REQUESTER', 'secret_hash_farma', 'PENDING', now() + interval '72 hours', '20000000-0000-0000-0000-000000000001'),
        ('40000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000002', 'baneco_inv@baneco.bo', 'REQUESTER', 'secret_hash_baneco', 'PENDING', now() + interval '72 hours', '20000000-0000-0000-0000-000000000004');
    `);

    const validIat = Math.floor(new Date('2026-07-01T00:00:00Z').getTime() / 1000);
    const staleIat = Math.floor(new Date('2026-05-01T00:00:00Z').getTime() / 1000);

    // Positive 1: PRIMARY_ADMIN Farmacorp
    const farmaOut = psql(`
      BEGIN;
      SELECT set_config('request.jwt.claims', '${JSON.stringify({ sub: '20000000-0000-0000-0000-000000000001', role: 'authenticated', iat: validIat })}', true);
      SET LOCAL ROLE authenticated;
      SELECT public.get_company_users_and_invitations_atomic()::text;
      ROLLBACK;
    `).split('\n').filter((l) => l.trim().startsWith('{')).pop();
    const farmaJson = JSON.parse(farmaOut);
    assert.equal(farmaJson.root_company_id, '10000000-0000-0000-0000-000000000001');
    assert.ok(farmaJson.members.some((m) => m.full_name === 'Admin Farmacorp'));
    assert.ok(farmaJson.members.some((m) => m.full_name === 'Soli Farma 1'));
    assert.ok(farmaJson.members.some((m) => m.full_name === 'Soli Farma 2'));
    assert.ok(!farmaJson.members.some((m) => m.full_name === 'Admin Baneco'));
    assert.equal(farmaJson.invitations.length, 1);
    assert.equal(farmaJson.invitations[0].invited_email, 'farma_inv@farmacorp.bo');
    assert.equal(farmaJson.invitations[0].token_hash, undefined);
    console.log('TEST PASS [PRIMARY_ADMIN Farmacorp]: scoped members & invitations, no token_hash, no Baneco leak');

    // Positive 2: PRIMARY_ADMIN Baneco
    const banecoOut = psql(`
      BEGIN;
      SELECT set_config('request.jwt.claims', '${JSON.stringify({ sub: '20000000-0000-0000-0000-000000000004', role: 'authenticated', iat: validIat })}', true);
      SET LOCAL ROLE authenticated;
      SELECT public.get_company_users_and_invitations_atomic()::text;
      ROLLBACK;
    `).split('\n').filter((l) => l.trim().startsWith('{')).pop();
    const banecoJson = JSON.parse(banecoOut);
    assert.equal(banecoJson.root_company_id, '10000000-0000-0000-0000-000000000002');
    assert.ok(banecoJson.members.some((m) => m.full_name === 'Admin Baneco'));
    assert.ok(!banecoJson.members.some((m) => m.full_name === 'Admin Farmacorp'));
    assert.equal(banecoJson.invitations.length, 1);
    assert.equal(banecoJson.invitations[0].invited_email, 'baneco_inv@baneco.bo');
    console.log('TEST PASS [PRIMARY_ADMIN Baneco]: isolated to Baneco');

    // Negative cases
    const negativeCases = [
      ['REQUESTER Farmacorp', '20000000-0000-0000-0000-000000000002', 'authenticated', validIat, 'PRIMARY_ADMIN_REQUIRED'],
      ['profiles.is_active = false', '20000000-0000-0000-0000-000000000006', 'authenticated', validIat, 'UNAUTHORIZED'],
      ['company_users.is_active = false', '20000000-0000-0000-0000-000000000007', 'authenticated', validIat, 'PRIMARY_ADMIN_REQUIRED'],
      ['companies.status <> active', '20000000-0000-0000-0000-000000000010', 'authenticated', validIat, 'ROOT_COMPANY_INACTIVE'],
      ['iat < token_valid_after', '20000000-0000-0000-0000-000000000001', 'authenticated', staleIat, 'UNAUTHORIZED'],
      ['LEGACY_SHARED', '20000000-0000-0000-0000-000000000008', 'authenticated', validIat, 'PRIMARY_ADMIN_REQUIRED'],
      ['Usuario sin membresia', '20000000-0000-0000-0000-000000000009', 'authenticated', validIat, 'PRIMARY_ADMIN_REQUIRED'],
      ['Invocacion anon', '', 'anon', validIat, 'permission denied'],
    ];

    for (const [label, sub, role, iat, expectedErr] of negativeCases) {
      let caught = '';
      try {
        psql(`
          BEGIN;
          SELECT set_config('request.jwt.claims', '${sub ? JSON.stringify({ sub, role, iat }) : '{}'}', true);
          SET LOCAL ROLE ${role};
          SELECT public.get_company_users_and_invitations_atomic();
          ROLLBACK;
        `);
      } catch (err) {
        caught = String(err.stderr || err.message);
      }
      assert.ok(caught.includes(expectedErr), `${label}: expected "${expectedErr}", got "${caught}"`);
      console.log(`TEST PASS [${label}]: denied with "${expectedErr}"`);
    }

    // 4. Execute REAL rollback 4A-5 and confirm RLS + prior 4A-1/4A-2/4A-3 objects intact
    psql(fs.readFileSync(RB_4A5, 'utf8'));
    const fnAfterRb = psql(`SELECT count(*) FROM pg_proc WHERE proname = 'get_company_users_and_invitations_atomic';`);
    assert.equal(fnAfterRb, '0');
    const policiesAfterRb = psql(`
      SELECT schemaname || '.' || tablename || ':' || policyname || ':' || cmd
      FROM pg_policies
      WHERE schemaname = 'public'
      ORDER BY 1;
    `);
    assert.equal(policiesAfterRb, policiesBefore, 'Rollback must leave prior RLS policies intact');
    const priorFuncs = psql(`
      SELECT count(*) FROM pg_proc
      WHERE proname IN ('create_company_invitation_atomic', 'create_corporate_ride_atomic', 'accept_company_invitation_atomic');
    `);
    assert.equal(priorFuncs, '3', 'Prior 4A-2/4A-3 RPCs must remain intact');
    console.log('TEST PASS [Rollback 4A-5]: function dropped, RLS & 4A-1/4A-2/4A-3 objects intact');
  } finally {
    try { runDocker(['rm', '-f', CONTAINER]); } catch {}
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
