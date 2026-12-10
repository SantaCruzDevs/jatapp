import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');
const MIG_4A1 = path.join(APP_DIR, 'supabase', 'migrations', '20261209000001_block4a_corporate_memberships_and_invitations.sql');
const MIG_4A2 = path.join(APP_DIR, 'supabase', 'migrations', '20261209000002_block4a_corporate_isolation_and_offline_v20.sql');

// 1. Static & Option A security contract checks
const corpRidesSrc = fs.readFileSync(path.join(APP_DIR, 'lib/services/corporate-rides.ts'), 'utf8');
const ticketPageSrc = fs.readFileSync(path.join(APP_DIR, 'app/(company)/company/rides/[id]/ticket/page.tsx'), 'utf8');
const ticketViewSrc = fs.readFileSync(path.join(APP_DIR, 'components/corporate/CorporateDigitalTicketView.tsx'), 'utf8');
const ridesListSrc = fs.readFileSync(path.join(APP_DIR, 'components/corporate/CompanyRidesList.tsx'), 'utf8');
const sidebarSrc = fs.readFileSync(path.join(APP_DIR, 'components/layout/Sidebar.tsx'), 'utf8');

const fnStart = corpRidesSrc.indexOf('export async function getCorporateRideDigitalTicket');
assert.ok(fnStart !== -1, 'getCorporateRideDigitalTicket must exist');
const fnBody = corpRidesSrc.slice(fnStart);

const fnCodeOnly = fnBody.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
assert.equal(fnCodeOnly.includes('RIDE_UUID_REGEX.test(cleanId)'), true, 'Must validate UUID before querying');
assert.equal(fnCodeOnly.includes('service_role'), false, 'Must NEVER use service_role');
assert.equal(fnCodeOnly.includes('system_settings'), false, 'Must NEVER query system_settings from CLIENT_USER');
assert.equal(fnCodeOnly.includes('settlement_id'), false, 'Must NEVER query or expose settlement_id');
assert.equal(fnCodeOnly.includes("from('drivers')"), false, 'Must NOT query drivers table under Option A');
assert.equal(fnCodeOnly.includes("from('profiles')"), false, 'Must NOT query profiles table under Option A');
assert.equal(fnCodeOnly.includes("from('corporate_tickets_requester_v')"), true, 'Must query corporate_tickets_requester_v');
assert.equal(fnCodeOnly.includes(".eq('root_company_id_snapshot', rootCompanyId)"), true, 'Must scope ride query by rootCompanyId');
assert.equal(fnCodeOnly.includes('CORPORATE_RIDE_SELECT'), true, 'getCorporateRideDigitalTicket must use explicit CORPORATE_RIDE_SELECT projection');
assert.equal(/\*\s*,/.test(fnCodeOnly), false, 'getCorporateRideDigitalTicket must NOT use select(*)');

// Route & 404 handling
assert.equal(ticketPageSrc.includes('notFound()'), true, 'Ticket route must return 404 via notFound() on missing/unauthorized/invalid ID');
assert.equal(ticketPageSrc.includes('<div className="print:hidden">'), true, 'Topbar must be hidden on print');

// Print controls & Option A driver rules
assert.equal(ticketViewSrc.includes('window.print()'), true, 'Must provide print action');
assert.equal(ticketViewSrc.includes('href="/company/rides"'), true, 'Must link back to /company/rides');
assert.equal(ticketViewSrc.includes('Pendiente de Asignación'), true, 'Option A rule 1: null driver_id');
assert.equal(ticketViewSrc.includes('Móvil asignado (Central)'), true, 'Option A rule 2: non-null driver_id without RLS driver details');
assert.equal(ticketViewSrc.includes('Móvil #{ticket.driver_movil}'), true, 'Option A rule 3: authorized driver details');
assert.equal(sidebarSrc.includes('print:hidden'), true, 'Sidebar must be hidden on print');

// "Ver ticket" button present on all rides regardless of payment method
assert.equal(ridesListSrc.includes('href={`/company/rides/${ride.id}/ticket`}'), true, 'CompanyRidesList must link each ride to /company/rides/[id]/ticket');
assert.equal(ridesListSrc.includes('<span>Ver ticket</span>'), true, 'CompanyRidesList must display Ver ticket button');

console.log('UNIT PASS [BLOCK 4B-2 Option A security, print controls, 404 handling & Ver ticket button]');

// 2. PG17 RLS isolation test for cash / QR / Ticket rides & manipulated IDs
const CONTAINER = 'jatapp_b4b2_test_pg17';
const DB = 'jatapp_b4b2_test';
const PASS = 'pg17_b4b2_local_only';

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
    CREATE EXTENSION IF NOT EXISTS pgcrypto;
    CREATE SCHEMA IF NOT EXISTS auth;
    DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE service_role NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT NULLIF(btrim(COALESCE(current_setting('request.jwt.claims', true)::jsonb ->> 'sub', '')), '')::uuid;
    $$;
    CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
      SELECT COALESCE(NULLIF(btrim(COALESCE(current_setting('request.jwt.claims', true)::jsonb ->> 'role', '')), ''), current_user::text);
    $$;
    CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, raw_user_meta_data jsonb DEFAULT '{}'::jsonb, created_at timestamptz DEFAULT now());
    CREATE TABLE public.companies (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_name text NOT NULL, trade_name text, nit text, address text, email text, status text NOT NULL DEFAULT 'active', parent_company_id uuid REFERENCES public.companies(id), primary_contact_customer_id uuid, uses_ticket_contract boolean DEFAULT false, tax_mode text DEFAULT 'SIN_FACTURA', reports_enabled boolean DEFAULT true, updated_at timestamptz DEFAULT now());
    CREATE TABLE public.profiles (id uuid PRIMARY KEY REFERENCES auth.users(id), full_name text, role varchar NOT NULL, is_active boolean DEFAULT true, token_valid_after timestamptz DEFAULT '2026-01-01T00:00:00Z'::timestamptz, created_at timestamptz DEFAULT now());
    CREATE TABLE public.customers (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), full_name text NOT NULL, phone text DEFAULT '70000000', email text, company_id uuid REFERENCES public.companies(id), user_id uuid REFERENCES auth.users(id), CONSTRAINT uq_customers_id_company UNIQUE (id, company_id));
    ALTER TABLE public.companies ADD CONSTRAINT fk_companies_primary_contact FOREIGN KEY (primary_contact_customer_id, id) REFERENCES public.customers(id, company_id);
    CREATE TABLE public.company_users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES public.companies(id), profile_id uuid NOT NULL REFERENCES public.profiles(id), created_at timestamptz DEFAULT now(), UNIQUE (company_id, profile_id));
    CREATE TABLE public.profile_login_aliases (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), profile_id uuid REFERENCES public.profiles(id), company_id uuid REFERENCES public.companies(id), alias_type text, alias_value text, is_active boolean DEFAULT true);
    CREATE TABLE public.drivers (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), profile_id uuid REFERENCES public.profiles(id), status text DEFAULT 'available', is_active boolean DEFAULT true);
    CREATE TABLE public.driver_settlements (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), driver_id uuid REFERENCES public.drivers(id), status text DEFAULT 'open');
    CREATE TABLE public.rides (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), ride_code text NOT NULL, company_id uuid REFERENCES public.companies(id), customer_id uuid REFERENCES public.customers(id), driver_id uuid REFERENCES public.drivers(id), pickup_address text DEFAULT 'O', destination_address text DEFAULT 'D', status text DEFAULT 'completed', fare_status text DEFAULT 'confirmed', initial_fare numeric(10,2) DEFAULT 30, wait_time_minutes int DEFAULT 0, wait_time_cost numeric(10,2) DEFAULT 0, total_fare numeric(10,2) DEFAULT 30, payment_method text DEFAULT 'Efectivo', requester_person text, requester_phone text, requester_company text, created_by uuid REFERENCES public.profiles(id), created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
    CREATE TABLE public.corporate_tickets (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), ride_id uuid NOT NULL UNIQUE REFERENCES public.rides(id), driver_id uuid REFERENCES public.drivers(id), settlement_id uuid REFERENCES public.driver_settlements(id), amount numeric(10,2) DEFAULT 0, ticket_code text NOT NULL, status text DEFAULT 'pending', created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
    CREATE TABLE public.company_settlements (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid REFERENCES public.companies(id), created_at timestamptz DEFAULT now());
    CREATE TABLE public.user_lifecycle_audit_log (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_profile_id uuid, target_profile_id uuid, action text, created_at timestamptz DEFAULT now());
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

  psql(`
    INSERT INTO public.companies (id, business_name, status) VALUES
      ('10000000-0000-0000-0000-000000000001', 'Farmacorp', 'active'),
      ('10000000-0000-0000-0000-000000000002', 'Baneco', 'active');
    INSERT INTO auth.users (id, email) VALUES
      ('20000000-0000-0000-0000-000000000001', 'admin@farma.bo'),
      ('20000000-0000-0000-0000-000000000002', 'soli1@farma.bo'),
      ('20000000-0000-0000-0000-000000000003', 'soli2@farma.bo'),
      ('20000000-0000-0000-0000-000000000004', 'admin@baneco.bo'),
      ('20000000-0000-0000-0000-000000000005', 'drv@jat.bo');
    INSERT INTO public.profiles (id, full_name, role, is_active) VALUES
      ('20000000-0000-0000-0000-000000000001', 'Admin Farma', 'CLIENT_USER', true),
      ('20000000-0000-0000-0000-000000000002', 'Soli 1', 'CLIENT_USER', true),
      ('20000000-0000-0000-0000-000000000003', 'Soli 2', 'CLIENT_USER', true),
      ('20000000-0000-0000-0000-000000000004', 'Admin Baneco', 'CLIENT_USER', true),
      ('20000000-0000-0000-0000-000000000005', 'Driver 1', 'DRIVER', true);
    INSERT INTO public.customers (id, full_name, company_id, root_company_id, user_id) VALUES
      ('50000000-0000-0000-0000-000000000001', 'Admin Farma', '10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001'),
      ('50000000-0000-0000-0000-000000000002', 'Soli 1', '10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000002'),
      ('50000000-0000-0000-0000-000000000003', 'Soli 2', '10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000003'),
      ('50000000-0000-0000-0000-000000000004', 'Admin Baneco', '10000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000004');
    INSERT INTO public.company_users (company_id, root_company_id, profile_id, customer_id, corporate_role, is_active) VALUES
      ('10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', '50000000-0000-0000-0000-000000000001', 'PRIMARY_ADMIN', true),
      ('10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000002', '50000000-0000-0000-0000-000000000002', 'REQUESTER', true),
      ('10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000003', '50000000-0000-0000-0000-000000000003', 'REQUESTER', true),
      ('10000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000004', '50000000-0000-0000-0000-000000000004', 'PRIMARY_ADMIN', true);
    INSERT INTO public.drivers (id, profile_id) VALUES ('60000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000005');
    INSERT INTO public.rides (id, ride_code, company_id, root_company_id_snapshot, customer_id, driver_id, payment_method, requester_company) VALUES
      ('70000000-0000-0000-0000-000000000001', 'JAT-CASH', '10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '50000000-0000-0000-0000-000000000002', NULL, 'Efectivo', 'Farmacorp'),
      ('70000000-0000-0000-0000-000000000002', 'JAT-QR', '10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '50000000-0000-0000-0000-000000000002', '60000000-0000-0000-0000-000000000001', 'QR', 'Farmacorp'),
      ('70000000-0000-0000-0000-000000000003', 'JAT-TICKET', '10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '50000000-0000-0000-0000-000000000002', '60000000-0000-0000-0000-000000000001', 'Ticket', 'Farmacorp'),
      ('70000000-0000-0000-0000-000000000004', 'JAT-SOLI2', '10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '50000000-0000-0000-0000-000000000003', NULL, 'Efectivo', 'Farmacorp'),
      ('70000000-0000-0000-0000-000000000005', 'JAT-BANECO', '10000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000002', '50000000-0000-0000-0000-000000000004', NULL, 'Ticket', 'Baneco');
    INSERT INTO public.corporate_tickets (id, ride_id, driver_id, amount, ticket_code, status) VALUES
      ('80000000-0000-0000-0000-000000000001', '70000000-0000-0000-0000-000000000003', '60000000-0000-0000-0000-000000000001', 30, 'TK-TICKET-1', 'pending'),
      ('80000000-0000-0000-0000-000000000002', '70000000-0000-0000-0000-000000000005', NULL, 30, 'TK-BANECO-1', 'pending');
  `);

  // Soli 1 can read own Efectivo, QR (both without corporate_tickets), and Ticket (with corporate_tickets_requester_v)
  const soli1Own = psql(`BEGIN; SELECT set_config('request.jwt.claims','{"sub":"20000000-0000-0000-0000-000000000002","role":"authenticated"}',true); SET LOCAL ROLE authenticated; SELECT count(*) FROM public.rides WHERE id IN ('70000000-0000-0000-0000-000000000001','70000000-0000-0000-0000-000000000002','70000000-0000-0000-0000-000000000003') AND root_company_id_snapshot='10000000-0000-0000-0000-000000000001'; ROLLBACK;`).split('\n').filter((l) => /^\d+$/.test(l)).pop();
  assert.equal(soli1Own, '3');

  // Manipulated ID: Soli 1 cannot read Soli 2's ride (same company) or Baneco's ride
  const soli1Manip = psql(`BEGIN; SELECT set_config('request.jwt.claims','{"sub":"20000000-0000-0000-0000-000000000002","role":"authenticated"}',true); SET LOCAL ROLE authenticated; SELECT count(*) FROM public.rides WHERE id IN ('70000000-0000-0000-0000-000000000004','70000000-0000-0000-0000-000000000005'); ROLLBACK;`).split('\n').filter((l) => /^\d+$/.test(l)).pop();
  assert.equal(soli1Manip, '0');

  // Manipulated ID: PRIMARY_ADMIN Farmacorp can read Soli 2's ride (4 total in Farmacorp) but NOT Baneco's ride
  const adminFarmaManip = psql(`BEGIN; SELECT set_config('request.jwt.claims','{"sub":"20000000-0000-0000-0000-000000000001","role":"authenticated"}',true); SET LOCAL ROLE authenticated; SELECT count(*) FROM public.rides WHERE id='70000000-0000-0000-0000-000000000005'; ROLLBACK;`).split('\n').filter((l) => /^\d+$/.test(l)).pop();
  assert.equal(adminFarmaManip, '0');

  // corporate_tickets_requester_v returns ticket for Soli 1's Ticket ride, 0 for Baneco's
  const soli1CorpTicket = psql(`BEGIN; SELECT set_config('request.jwt.claims','{"sub":"20000000-0000-0000-0000-000000000002","role":"authenticated"}',true); SET LOCAL ROLE authenticated; SELECT count(*) FROM public.corporate_tickets_requester_v WHERE ride_id='70000000-0000-0000-0000-000000000003'; ROLLBACK;`).split('\n').filter((l) => /^\d+$/.test(l)).pop();
  assert.equal(soli1CorpTicket, '1');

  const soli1BanecoTicket = psql(`BEGIN; SELECT set_config('request.jwt.claims','{"sub":"20000000-0000-0000-0000-000000000002","role":"authenticated"}',true); SET LOCAL ROLE authenticated; SELECT count(*) FROM public.corporate_tickets_requester_v WHERE ride_id='70000000-0000-0000-0000-000000000005'; ROLLBACK;`).split('\n').filter((l) => /^\d+$/.test(l)).pop();
  assert.equal(soli1BanecoTicket, '0');

  console.log('PG17 PASS [BLOCK 4B-2 Efectivo/QR/Ticket access, manipulated ID 404 isolation & corporate_tickets_requester_v]');
} finally {
  try { runDocker(['rm', '-f', CONTAINER]); } catch {}
}
