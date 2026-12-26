import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');
const ENV_PATH = path.join(APP_DIR, '.env.local');
const BASE_URL = process.env.F08_TEST_BASE_URL || 'http://127.0.0.1:3106';

function loadEnv() {
  const raw = fs.readFileSync(ENV_PATH, 'utf8');
  const env = {};
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq === -1) continue;
    const k = t.slice(0, eq).trim();
    let v = t.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    env[k] = v;
  }
  return env;
}

const env = loadEnv();
assert.equal(
  env.NEXT_PUBLIC_SUPABASE_URL,
  'https://sfasatzcowqwrtgsbagh.supabase.co',
  'SOLO se permite ejecutar contra Supabase Staging (sfasatzcowqwrtgsbagh).'
);

const supabaseAdmin = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});
const supabaseAnon = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

function stagingSql(sql) {
  const relFile = path.join(
    'scratch',
    `tmp_f08_b2_${Date.now()}_${Math.random().toString(16).slice(2)}.sql`
  );
  const absFile = path.join(APP_DIR, relFile);
  fs.mkdirSync(path.dirname(absFile), { recursive: true });
  fs.writeFileSync(absFile, sql, 'utf8');
  try {
    return execFileSync(
      'npx',
      ['supabase', 'db', 'query', '--remote=sfasatzcowqwrtgsbagh', '--yes', '-f', relFile],
      {
        cwd: APP_DIR,
        encoding: 'utf8',
        shell: process.platform === 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
      }
    );
  } finally {
    try {
      fs.unlinkSync(absFile);
    } catch {}
  }
}

async function signInBearer(email, password) {
  const { data, error } = await supabaseAnon.auth.signInWithPassword({ email, password });
  assert.ifError(error);
  assert.ok(data.session?.access_token, `No access_token for ${email}`);
  return data.session;
}

async function loginCookieHeader(email, password) {
  const res = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(res.status, 200, `Cookie login failed for ${email}`);
  const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  const cookieHeader = setCookies.map((c) => c.split(';')[0]).join('; ');
  assert.ok(cookieHeader.includes('sb-'), 'Expected sb-* session cookie');
  return cookieHeader;
}

async function main() {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const adminEmail = `qa_f08_admin_${suffix}@motojat.test`;
  const reqEmail = `qa_f08_req_${suffix}@motojat.test`;
  const driverEmail = `qa_f08_drv_${suffix}@motojat.test`;
  const password = `QaF08!${suffix}`;

  let companyId = null;
  let adminUserId = null;
  let reqUserId = null;
  let driverUserId = null;
  const createdRideIds = [];

  try {
    // 1. Create synthetic company
    const { data: comp, error: compErr } = await supabaseAdmin
      .from('companies')
      .insert({
        business_name: `QA F08 B2 S.R.L. ${suffix}`,
        trade_name: `QA F08 B2 ${suffix}`,
        nit: String(9000000000 + Math.floor(Math.random() * 900000000)),
        status: 'active',
        favorite_drivers_enabled: false,
      })
      .select('id')
      .single();
    assert.ifError(compErr);
    companyId = comp.id;

    // 2. Create PRIMARY_ADMIN user (active CLIENT_USER) + company_users + customer
    const { data: uAdmin, error: uAdminErr } = await supabaseAdmin.auth.admin.createUser({
      email: adminEmail,
      password,
      email_confirm: true,
      user_metadata: { full_name: 'QA F08 Admin' },
    });
    assert.ifError(uAdminErr);
    adminUserId = uAdmin.user.id;

    const { data: custAdmin, error: custAdminErr } = await supabaseAdmin
      .from('customers')
      .insert({
        company_id: companyId,
        root_company_id: companyId,
        full_name: 'QA F08 Admin',
        phone: '70000001',
        is_active: true,
      })
      .select('id')
      .single();
    assert.ifError(custAdminErr);

    stagingSql(`
      UPDATE public.profiles SET role = 'CLIENT_USER', is_active = true, must_change_password = false WHERE id = '${adminUserId}';
      INSERT INTO public.company_users (profile_id, company_id, root_company_id, customer_id, corporate_role, is_active)
      VALUES ('${adminUserId}', '${companyId}', '${companyId}', '${custAdmin.id}', 'PRIMARY_ADMIN', true);
    `);

    // 3. Create invited REQUESTER user (initially is_active = false, simulating new signUp/OAuth)
    const { data: uReq, error: uReqErr } = await supabaseAdmin.auth.admin.createUser({
      email: reqEmail,
      password,
      email_confirm: true,
      user_metadata: { full_name: 'QA F08 Requester' },
    });
    assert.ifError(uReqErr);
    reqUserId = uReq.user.id;

    // 4. Create synthetic DRIVER user to verify 403 isolation
    const { data: uDrv, error: uDrvErr } = await supabaseAdmin.auth.admin.createUser({
      email: driverEmail,
      password,
      email_confirm: true,
      user_metadata: { full_name: 'QA F08 Driver' },
    });
    assert.ifError(uDrvErr);
    driverUserId = uDrv.user.id;
    stagingSql(`
      UPDATE public.profiles SET role = 'DRIVER', is_active = true, must_change_password = false WHERE id = '${driverUserId}';
    `);

    // Sign in all actors
    const adminSession = await signInBearer(adminEmail, password);
    const reqSession = await signInBearer(reqEmail, password);
    const driverSession = await signInBearer(driverEmail, password);
    const adminCookie = await loginCookieHeader(adminEmail, password);

    // 5. PRIMARY_ADMIN creates an invitation via cookie (WebApp flow)
    const invCreateRes = await fetch(`${BASE_URL}/api/company/invitations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
      },
      body: JSON.stringify({
        invited_email: reqEmail,
        corporate_role: 'REQUESTER',
        invited_full_name: 'QA F08 Requester',
        invited_phone: '70000002',
      }),
    });
    const invCreateJson = await invCreateRes.json();
    assert.equal(invCreateRes.status, 201, `Invite create failed: ${JSON.stringify(invCreateJson)}`);
    const invitePath = invCreateJson.invitation?.invite_path || '';
    const rawInvToken = invitePath.includes('#token=') ? invitePath.split('#token=')[1] : '';
    assert.ok(rawInvToken, `Expected invite_path with #token= from createCompanyInvitation: ${JSON.stringify(invCreateJson)}`);

    // 6. Test Dual Transport conflict on accept-invitation (Bearer REQUESTER + Cookie ADMIN -> 401)
    const invConflictRes = await fetch(`${BASE_URL}/api/auth/accept-invitation`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${reqSession.access_token}`,
        Cookie: adminCookie,
      },
      body: JSON.stringify({ token: rawInvToken }),
    });
    const invConflictJson = await invConflictRes.json();
    assert.equal(invConflictRes.status, 401);
    assert.equal(invConflictJson.code, 'DUAL_TRANSPORT_IDENTITY_MISMATCH');

    // 7. Test accept-invitation with wrong user Bearer (DRIVER -> 403 INTERNAL_ROLE_CANNOT_ACCEPT_INVITATION)
    const invDriverRes = await fetch(`${BASE_URL}/api/auth/accept-invitation`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${driverSession.access_token}`,
      },
      body: JSON.stringify({ token: rawInvToken }),
    });
    assert.equal(invDriverRes.status, 403);

    // 8. REQUESTER accepts invitation via Bearer + JSON token -> 200
    const invAcceptRes = await fetch(`${BASE_URL}/api/auth/accept-invitation`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${reqSession.access_token}`,
      },
      body: JSON.stringify({ token: rawInvToken }),
    });
    const invAcceptJson = await invAcceptRes.json();
    assert.equal(invAcceptRes.status, 200, `Invite accept failed: ${JSON.stringify(invAcceptJson)}`);
    assert.equal(invAcceptJson.success, true);

    // 9. Anti-replay: second accept attempt -> 409 INVITATION_ALREADY_ACCEPTED
    const invReplayRes = await fetch(`${BASE_URL}/api/auth/accept-invitation`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${reqSession.access_token}`,
      },
      body: JSON.stringify({ token: rawInvToken }),
    });
    assert.equal(invReplayRes.status, 409);

    // 10. GET /api/company/context (Bearer) for ADMIN, REQUESTER, DRIVER, Unauth, Conflict
    const ctxUnauth = await fetch(`${BASE_URL}/api/company/context`);
    assert.equal(ctxUnauth.status, 401);

    const ctxDriver = await fetch(`${BASE_URL}/api/company/context`, {
      headers: { Authorization: `Bearer ${driverSession.access_token}` },
    });
    assert.equal(ctxDriver.status, 403);

    const ctxConflict = await fetch(`${BASE_URL}/api/company/context`, {
      headers: {
        Authorization: `Bearer ${reqSession.access_token}`,
        Cookie: adminCookie,
      },
    });
    assert.equal(ctxConflict.status, 401);

    const ctxAdminRes = await fetch(`${BASE_URL}/api/company/context`, {
      headers: { Authorization: `Bearer ${adminSession.access_token}` },
    });
    const ctxAdmin = await ctxAdminRes.json();
    assert.equal(ctxAdminRes.status, 200);
    assert.equal(ctxAdmin.corporateRole, 'PRIMARY_ADMIN');
    assert.equal(ctxAdmin.company.id, companyId);

    const ctxReqRes = await fetch(`${BASE_URL}/api/company/context`, {
      headers: { Authorization: `Bearer ${reqSession.access_token}` },
    });
    const ctxReq = await ctxReqRes.json();
    assert.equal(ctxReqRes.status, 200);
    assert.equal(ctxReq.corporateRole, 'REQUESTER');
    assert.equal(ctxReq.company.id, companyId);

    // 11. POST /api/company/rides (Bearer) by PRIMARY_ADMIN (Ride A) and REQUESTER (Ride B)
    const ridePayloadA = {
      pickup_address: 'Av. Cristo Redentor 100',
      destination_address: 'Equipetrol Calle 5',
      cargo_description: 'Sobre QA F08 Admin',
      recipient_name: 'Destinatario A',
      observations: 'Entregar en recepcion',
      payment_method: 'Efectivo',
    };
    const createARes = await fetch(`${BASE_URL}/api/company/rides`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminSession.access_token}`,
      },
      body: JSON.stringify(ridePayloadA),
    });
    const createAJson = await createARes.json();
    assert.equal(createARes.status, 200, `Create Ride A failed: ${JSON.stringify(createAJson)}`);
    const rideAId = createAJson.ride.id;
    createdRideIds.push(rideAId);

    const ridePayloadB = {
      pickup_address: 'Av. San Martin 200',
      destination_address: 'Las Palmas 400',
      cargo_description: 'Paquete QA F08 Requester',
      recipient_name: 'Destinatario B',
      observations: 'Llamar al llegar',
      payment_method: 'QR',
    };
    const createBRes = await fetch(`${BASE_URL}/api/company/rides`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${reqSession.access_token}`,
      },
      body: JSON.stringify(ridePayloadB),
    });
    const createBJson = await createBRes.json();
    assert.equal(createBRes.status, 200, `Create Ride B failed: ${JSON.stringify(createBJson)}`);
    const rideBId = createBJson.ride.id;
    createdRideIds.push(rideBId);

    // 12. GET /api/company/rides (Bearer) — Verify D-039 isolation
    const listAdminRes = await fetch(`${BASE_URL}/api/company/rides?page=1&pageSize=20`, {
      headers: { Authorization: `Bearer ${adminSession.access_token}` },
    });
    const listAdmin = await listAdminRes.json();
    assert.equal(listAdminRes.status, 200);
    const adminRideIds = new Set(listAdmin.rides.map((r) => r.id));
    assert.ok(adminRideIds.has(rideAId), 'PRIMARY_ADMIN must see Ride A');
    assert.ok(adminRideIds.has(rideBId), 'PRIMARY_ADMIN must see Ride B');

    const listReqRes = await fetch(`${BASE_URL}/api/company/rides?page=1&pageSize=20`, {
      headers: { Authorization: `Bearer ${reqSession.access_token}` },
    });
    const listReq = await listReqRes.json();
    assert.equal(listReqRes.status, 200);
    const reqRideIds = new Set(listReq.rides.map((r) => r.id));
    assert.ok(reqRideIds.has(rideBId), 'REQUESTER must see own Ride B');
    assert.equal(reqRideIds.has(rideAId), false, 'D-039 VIOLATION: REQUESTER must NOT see Ride A');

    // 13. GET /api/company/rides/[id] & /ticket (Bearer) — Verify D-039 & D-053
    const detReqOwnRes = await fetch(`${BASE_URL}/api/company/rides/${rideBId}`, {
      headers: { Authorization: `Bearer ${reqSession.access_token}` },
    });
    assert.equal(detReqOwnRes.status, 200);

    const detReqOtherRes = await fetch(`${BASE_URL}/api/company/rides/${rideAId}`, {
      headers: { Authorization: `Bearer ${reqSession.access_token}` },
    });
    assert.equal(detReqOtherRes.status, 404, 'REQUESTER must get 404 on Ride A detail');

    const detAdminOtherRes = await fetch(`${BASE_URL}/api/company/rides/${rideBId}`, {
      headers: { Authorization: `Bearer ${adminSession.access_token}` },
    });
    assert.equal(detAdminOtherRes.status, 200);

    const tktReqOwnRes = await fetch(`${BASE_URL}/api/company/rides/${rideBId}/ticket`, {
      headers: { Authorization: `Bearer ${reqSession.access_token}` },
    });
    const tktReqOwn = await tktReqOwnRes.json();
    assert.equal(tktReqOwnRes.status, 200);
    assert.equal(tktReqOwn.ticket.id, rideBId);
    assert.equal('settlement_id' in tktReqOwn.ticket, false, 'D-053: no settlement_id exposed');

    const tktReqOtherRes = await fetch(`${BASE_URL}/api/company/rides/${rideAId}/ticket`, {
      headers: { Authorization: `Bearer ${reqSession.access_token}` },
    });
    assert.equal(tktReqOtherRes.status, 404, 'REQUESTER must get 404 on Ride A ticket');

    console.log('F08_BLOQUE2_STAGING_INTEGRATION_ALL_PASS');
  } finally {
    // Cleanup synthetic records from Staging
    if (createdRideIds.length > 0) {
      const idList = createdRideIds.map((id) => `'${id}'`).join(',');
      try {
        stagingSql(`
          DELETE FROM public.ride_timeline WHERE ride_id IN (${idList});
          DELETE FROM public.rides WHERE id IN (${idList});
        `);
      } catch (e) {
        console.warn('Ride cleanup warning:', e.message);
      }
    }
    if (companyId) {
      try {
        stagingSql(`
          DELETE FROM public.company_invitation_branches WHERE invitation_id IN (SELECT id FROM public.company_invitations WHERE root_company_id = '${companyId}');
          DELETE FROM public.company_invitations WHERE root_company_id = '${companyId}';
          DELETE FROM public.company_user_branches WHERE company_user_id IN (SELECT id FROM public.company_users WHERE root_company_id = '${companyId}');
          DELETE FROM public.company_users WHERE root_company_id = '${companyId}';
          DELETE FROM public.customers WHERE company_id = '${companyId}' OR root_company_id = '${companyId}';
          DELETE FROM public.company_tax_mode_history WHERE company_id = '${companyId}';
          DELETE FROM public.companies WHERE id = '${companyId}';
        `);
      } catch (e) {
        console.warn('Company cleanup warning:', String(e.stderr || e.message));
      }
    }
    for (const uid of [reqUserId, adminUserId, driverUserId]) {
      if (!uid) continue;
      try {
        await supabaseAdmin.auth.admin.deleteUser(uid);
      } catch (e) {
        console.warn(`User cleanup warning (${uid}):`, e.message);
      }
    }
  }
}

main().catch((err) => {
  console.error('F08_BLOQUE2_STAGING_INTEGRATION_FAILED:', err);
  process.exit(1);
});
