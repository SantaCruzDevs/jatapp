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
const MIG_4E1 = path.join(APP_DIR, 'supabase', 'migrations', '20261210000001_block4e_1_corporate_users_management.sql');
const RB_4E1 = path.join(APP_DIR, 'supabase', 'migrations', 'rollback', '20261210000001_block4e_1_corporate_users_management_rollback.sql');

const CONTAINER = 'jatapp_b4e1_test_pg17';
const DB = 'jatapp_b4e1_test';
const PASS = 'pg17_b4e1_local_only';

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

function psqlAs(userId, sql) {
  return psql(`
    BEGIN;
    SELECT set_config('request.jwt.claims', '{"sub":"${userId}","role":"authenticated"}', true);
    SET LOCAL ROLE authenticated;
    ${sql}
    COMMIT;
  `);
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
    CREATE TABLE public.profiles (id uuid PRIMARY KEY REFERENCES auth.users(id), full_name text, phone text, role varchar NOT NULL, is_active boolean DEFAULT true, token_valid_after timestamptz DEFAULT '2026-01-01T00:00:00Z'::timestamptz, created_at timestamptz DEFAULT now());
    CREATE TABLE public.customers (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), full_name text NOT NULL, phone text DEFAULT '70000000', email text, company_id uuid REFERENCES public.companies(id), user_id uuid REFERENCES auth.users(id), is_active boolean DEFAULT true, CONSTRAINT uq_customers_id_company UNIQUE (id, company_id));
    ALTER TABLE public.companies ADD CONSTRAINT fk_companies_primary_contact FOREIGN KEY (primary_contact_customer_id, id) REFERENCES public.customers(id, company_id);
    CREATE TABLE public.company_users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES public.companies(id), profile_id uuid NOT NULL REFERENCES public.profiles(id), created_at timestamptz DEFAULT now(), UNIQUE (company_id, profile_id));
    CREATE TABLE public.profile_login_aliases (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), profile_id uuid REFERENCES public.profiles(id), company_id uuid REFERENCES public.companies(id), alias_type text, alias_value text, is_active boolean DEFAULT true);
    CREATE TABLE public.drivers (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), profile_id uuid REFERENCES public.profiles(id), status text DEFAULT 'available', is_active boolean DEFAULT true);
    CREATE TABLE public.driver_settlements (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), driver_id uuid REFERENCES public.drivers(id), status text DEFAULT 'open');
    CREATE TABLE public.rides (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), ride_code text NOT NULL, company_id uuid REFERENCES public.companies(id), customer_id uuid REFERENCES public.customers(id), driver_id uuid REFERENCES public.drivers(id), pickup_address text DEFAULT 'O', destination_address text DEFAULT 'D', status text DEFAULT 'completed', fare_status text DEFAULT 'confirmed', total_fare numeric(10,2) DEFAULT 30, payment_method text DEFAULT 'Efectivo', requester_person text, created_by uuid REFERENCES public.profiles(id), created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
    CREATE TABLE public.corporate_tickets (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), ride_id uuid NOT NULL UNIQUE REFERENCES public.rides(id), driver_id uuid REFERENCES public.drivers(id), settlement_id uuid REFERENCES public.driver_settlements(id), amount numeric(10,2) DEFAULT 0, ticket_code text NOT NULL, status text DEFAULT 'pending', created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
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
    CREATE OR REPLACE FUNCTION public.is_active_account() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT COALESCE((SELECT is_active FROM public.profiles WHERE id = auth.uid()), false); $$;
    CREATE OR REPLACE FUNCTION public.get_user_role() RETURNS varchar LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT role FROM public.profiles WHERE id = auth.uid(); $$;
    GRANT SELECT ON public.company_users, public.profiles, public.companies, public.rides, public.customers, public.corporate_tickets, public.drivers TO authenticated;
    ALTER TABLE public.companies ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.company_users ENABLE ROW LEVEL SECURITY;
    CREATE POLICY company_users_self_select ON public.company_users FOR SELECT TO authenticated USING (profile_id = auth.uid());
    ALTER TABLE public.rides ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.corporate_tickets ENABLE ROW LEVEL SECURITY;
  `);

  psql(fs.readFileSync(MIG_4A1, 'utf8'));
  psql(fs.readFileSync(MIG_4A2, 'utf8'));
  psql(fs.readFileSync(MIG_4A3, 'utf8'));
  psql(fs.readFileSync(MIG_4A5, 'utf8'));
  psql(fs.readFileSync(MIG_4E1, 'utf8'));

  // Seed Farmacorp (matrix + 2 branches) and Baneco (matrix + 1 branch)
  const ADMIN_FARMA = '20000000-0000-0000-0000-000000000001';
  const SOLI1_FARMA = '20000000-0000-0000-0000-000000000002';
  const ADMIN_BANECO = '20000000-0000-0000-0000-000000000003';
  const INVITEE_NEW = '20000000-0000-0000-0000-000000000004';
  const INVITEE_EXISTING = '20000000-0000-0000-0000-000000000005';

  const FARMA_ROOT = '10000000-0000-0000-0000-000000000001';
  const FARMA_BR1 = '10000000-0000-0000-0000-000000000011';
  const FARMA_BR2 = '10000000-0000-0000-0000-000000000012';
  const BANECO_ROOT = '10000000-0000-0000-0000-000000000002';
  const BANECO_BR1 = '10000000-0000-0000-0000-000000000021';

  const CU_ADMIN_FARMA = '30000000-0000-0000-0000-000000000001';
  const CU_SOLI1_FARMA = '30000000-0000-0000-0000-000000000002';
  const CU_ADMIN_BANECO = '30000000-0000-0000-0000-000000000003';

  psql(`
    INSERT INTO public.companies (id, business_name, parent_company_id, status) VALUES
      ('${FARMA_ROOT}', 'Farmacorp Matriz', NULL, 'active'),
      ('${FARMA_BR1}', 'Farmacorp Norte', '${FARMA_ROOT}', 'active'),
      ('${FARMA_BR2}', 'Farmacorp Sur', '${FARMA_ROOT}', 'active'),
      ('${BANECO_ROOT}', 'Baneco Matriz', NULL, 'active'),
      ('${BANECO_BR1}', 'Baneco Centro', '${BANECO_ROOT}', 'active');
    INSERT INTO auth.users (id, email) VALUES
      ('${ADMIN_FARMA}', 'admin@farma.bo'),
      ('${SOLI1_FARMA}', 'soli1@farma.bo'),
      ('${ADMIN_BANECO}', 'admin@baneco.bo'),
      ('${INVITEE_NEW}', 'nuevo@farma.bo'),
      ('${INVITEE_EXISTING}', 'existente@farma.bo');
    INSERT INTO public.profiles (id, full_name, phone, role, is_active) VALUES
      ('${ADMIN_FARMA}', 'Admin Farma', '70000001', 'CLIENT_USER', true),
      ('${SOLI1_FARMA}', 'Soli Uno', '70000002', 'CLIENT_USER', true),
      ('${ADMIN_BANECO}', 'Admin Baneco', '70000003', 'CLIENT_USER', true),
      ('${INVITEE_NEW}', 'nuevo', '00000000', 'CLIENT_USER', true),
      ('${INVITEE_EXISTING}', 'Nombre Real Previo', '79999999', 'CLIENT_USER', true);
    INSERT INTO public.customers (id, full_name, phone, email, company_id, root_company_id, user_id) VALUES
      ('50000000-0000-0000-0000-000000000001', 'Admin Farma', '70000001', 'admin@farma.bo', '${FARMA_ROOT}', '${FARMA_ROOT}', '${ADMIN_FARMA}'),
      ('50000000-0000-0000-0000-000000000002', 'Soli Uno', '70000002', 'soli1@farma.bo', '${FARMA_ROOT}', '${FARMA_ROOT}', '${SOLI1_FARMA}'),
      ('50000000-0000-0000-0000-000000000003', 'Admin Baneco', '70000003', 'admin@baneco.bo', '${BANECO_ROOT}', '${BANECO_ROOT}', '${ADMIN_BANECO}');
    INSERT INTO public.company_users (id, company_id, root_company_id, profile_id, customer_id, corporate_role, is_active) VALUES
      ('${CU_ADMIN_FARMA}', '${FARMA_ROOT}', '${FARMA_ROOT}', '${ADMIN_FARMA}', '50000000-0000-0000-0000-000000000001', 'PRIMARY_ADMIN', true),
      ('${CU_SOLI1_FARMA}', '${FARMA_ROOT}', '${FARMA_ROOT}', '${SOLI1_FARMA}', '50000000-0000-0000-0000-000000000002', 'REQUESTER', true),
      ('${CU_ADMIN_BANECO}', '${BANECO_ROOT}', '${BANECO_ROOT}', '${ADMIN_BANECO}', '50000000-0000-0000-0000-000000000003', 'PRIMARY_ADMIN', true);
    INSERT INTO public.rides (id, ride_code, company_id, root_company_id_snapshot, customer_id) VALUES
      ('70000000-0000-0000-0000-000000000001', 'TK-SOLI1', '${FARMA_ROOT}', '${FARMA_ROOT}', '50000000-0000-0000-0000-000000000002');
  `);

  // 1 & 5. PRIMARY_ADMIN edits REQUESTER + assigns multiple branches
  psqlAs(ADMIN_FARMA, `SELECT public.update_company_requester_atomic('${CU_SOLI1_FARMA}', 'Soli Uno Editado', '71234567', ARRAY['${FARMA_BR1}'::uuid, '${FARMA_BR2}'::uuid], true, 'Alta de sucursales');`);
  const listedJson = psqlAs(ADMIN_FARMA, `SELECT public.get_company_users_and_invitations_atomic()::text;`).split('\n').filter((l) => l.startsWith('{')).pop();
  const listed = JSON.parse(listedJson);
  const soliMember = listed.members.find((m) => m.id === CU_SOLI1_FARMA);
  assert.equal(soliMember.full_name, 'Soli Uno Editado');
  assert.equal(soliMember.phone, '71234567');
  assert.equal(soliMember.email, 'soli1@farma.bo');
  assert.equal(soliMember.branches.length, 2);

  // 2. REQUESTER cannot edit members
  expectFailAs(SOLI1_FARMA, `SELECT public.update_company_requester_atomic('${CU_SOLI1_FARMA}', 'Hack', '700', ARRAY[]::uuid[], true, NULL);`, 'PRIMARY_ADMIN_REQUIRED');

  // 3. PRIMARY_ADMIN cannot edit self or another PRIMARY_ADMIN
  expectFailAs(ADMIN_FARMA, `SELECT public.update_company_requester_atomic('${CU_ADMIN_FARMA}', 'Self', '700', ARRAY[]::uuid[], true, NULL);`, 'SELF_MODIFICATION_FORBIDDEN');
  expectFailAs(ADMIN_FARMA, `SELECT public.update_company_requester_atomic('${CU_ADMIN_BANECO}', 'OtherAdmin', '700', ARRAY[]::uuid[], true, NULL);`, 'CROSS_COMPANY_ACCESS_DENIED');

  // 4. Cannot assign branches from another root company
  expectFailAs(ADMIN_FARMA, `SELECT public.update_company_requester_atomic('${CU_SOLI1_FARMA}', 'Soli Uno Editado', '71234567', ARRAY['${BANECO_BR1}'::uuid], true, NULL);`, 'INVALID_BRANCH_FOR_COMPANY');

  // 6 & 7. Revocation preserves history & reassignment creates new ACTIVE row
  psqlAs(ADMIN_FARMA, `SELECT public.update_company_requester_atomic('${CU_SOLI1_FARMA}', 'Soli Uno Editado', '71234567', ARRAY['${FARMA_BR1}'::uuid], true, 'Quitar Sur');`);
  const br2Revoked = psql(`SELECT count(*) FROM public.company_user_branches WHERE company_user_id='${CU_SOLI1_FARMA}' AND branch_company_id='${FARMA_BR2}' AND status='REVOKED';`);
  assert.equal(br2Revoked, '1');

  psqlAs(ADMIN_FARMA, `SELECT public.update_company_requester_atomic('${CU_SOLI1_FARMA}', 'Soli Uno Editado', '71234567', ARRAY['${FARMA_BR1}'::uuid, '${FARMA_BR2}'::uuid], true, 'Reasignar Sur');`);
  const br2Total = psql(`SELECT count(*) FROM public.company_user_branches WHERE company_user_id='${CU_SOLI1_FARMA}' AND branch_company_id='${FARMA_BR2}';`);
  const br2Active = psql(`SELECT count(*) FROM public.company_user_branches WHERE company_user_id='${CU_SOLI1_FARMA}' AND branch_company_id='${FARMA_BR2}' AND status='ACTIVE';`);
  assert.equal(br2Total, '2');
  assert.equal(br2Active, '1');

  // 8. Deactivation revokes effective corporate access while preserving global profile.is_active
  psqlAs(ADMIN_FARMA, `SELECT public.update_company_requester_atomic('${CU_SOLI1_FARMA}', 'Soli Uno Editado', '71234567', ARRAY['${FARMA_BR1}'::uuid], false, 'Baja temporal');`);
  const soliRidesWhenInactive = psqlAs(SOLI1_FARMA, `SELECT count(*) FROM public.rides;`).split('\n').filter((l) => /^\d+$/.test(l)).pop();
  assert.equal(soliRidesWhenInactive, '0');
  const globalProfileActive = psql(`SELECT is_active FROM public.profiles WHERE id='${SOLI1_FARMA}';`);
  assert.equal(globalProfileActive, 't');

  // 9. Reactivation restores corporate access and branch permissions
  psqlAs(ADMIN_FARMA, `SELECT public.update_company_requester_atomic('${CU_SOLI1_FARMA}', 'Soli Uno Editado', '71234567', ARRAY['${FARMA_BR1}'::uuid], true, 'Reactivación');`);
  const soliRidesWhenActive = psqlAs(SOLI1_FARMA, `SELECT count(*) FROM public.rides;`).split('\n').filter((l) => /^\d+$/.test(l)).pop();
  assert.equal(soliRidesWhenActive, '1');

  const auditActions = psql(`SELECT string_agg(action, ',' ORDER BY audit_seq) FROM public.user_lifecycle_audit_log WHERE target_profile_id='${SOLI1_FARMA}';`);
  assert.ok(auditActions.includes('DEACTIVATED') && auditActions.includes('REACTIVATED'));

  // 10 & 11. Invitation preserves optional name/phone, 72h TTL, propagates without overwriting existing profiles
  const invNewJson = psqlAs(ADMIN_FARMA, `SELECT public.create_company_invitation_atomic('nuevo@farma.bo', 'REQUESTER', ARRAY['${FARMA_BR1}'::uuid], 'Carlos Nuevo', '75551234')::text;`).split('\n').filter((l) => l.startsWith('{')).pop();
  const invNew = JSON.parse(invNewJson);
  assert.equal(invNew.invited_full_name, 'Carlos Nuevo');
  assert.equal(invNew.invited_phone, '75551234');
  const ttlHours = psql(`SELECT round(extract(epoch from (expires_at - created_at))/3600) FROM public.company_invitations WHERE id='${invNew.id}';`);
  assert.equal(ttlHours, '72');

  psqlAs(INVITEE_NEW, `SELECT public.accept_company_invitation_atomic('${invNew.raw_token}');`);
  const newProfileRow = psql(`SELECT full_name || '|' || phone FROM public.profiles WHERE id='${INVITEE_NEW}';`);
  assert.equal(newProfileRow, 'Carlos Nuevo|75551234');

  const invExistJson = psqlAs(ADMIN_FARMA, `SELECT public.create_company_invitation_atomic('existente@farma.bo', 'REQUESTER', ARRAY['${FARMA_BR2}'::uuid], 'Nombre Sobrescrito', '70000000')::text;`).split('\n').filter((l) => l.startsWith('{')).pop();
  const invExist = JSON.parse(invExistJson);
  psqlAs(INVITEE_EXISTING, `SELECT public.accept_company_invitation_atomic('${invExist.raw_token}');`);
  const existProfileRow = psql(`SELECT full_name || '|' || phone FROM public.profiles WHERE id='${INVITEE_EXISTING}';`);
  assert.equal(existProfileRow, 'Nombre Real Previo|79999999');

  // 12. Baneco users & company untouched
  const banecoCheck = psql(`SELECT full_name || '|' || phone FROM public.profiles WHERE id='${ADMIN_BANECO}';`);
  assert.equal(banecoCheck, 'Admin Baneco|70000003');

  // Verify rollback cleanly drops 4E-1 additions
  psql(fs.readFileSync(RB_4E1, 'utf8'));
  const hasFnAfterRb = psql(`SELECT count(*) FROM pg_proc WHERE proname='update_company_requester_atomic';`);
  assert.equal(hasFnAfterRb, '0');

  console.log('PG17 PASS [BLOCK 4E-1 12/12 scenarios + rollback verified]');
} finally {
  try { runDocker(['rm', '-f', CONTAINER]); } catch {}
}
