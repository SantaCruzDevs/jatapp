import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');
const ENV_PATH = path.join(APP_DIR, '.env.local');
const BASE_URL = 'http://127.0.0.1:3105';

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
assert.equal(env.NEXT_PUBLIC_SUPABASE_URL, 'https://sfasatzcowqwrtgsbagh.supabase.co');

const supabaseAdmin = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});
const supabaseAnon = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

async function loginViaSupabaseSsrCookie(jar, email, password) {
  const { data, error } = await supabaseAnon.auth.signInWithPassword({ email, password });
  assert.ifError(error);
  assert.ok(data.session, 'Supabase session must exist');
  const cookieVal = `base64-${Buffer.from(JSON.stringify(data.session)).toString('base64url')}`;
  jar.cookies.set('sb-sfasatzcowqwrtgsbagh-auth-token', cookieVal);
}

function stagingSql(sql) {
  const relFile = path.join('scratch', `tmp_http_${Date.now()}_${Math.random().toString(16).slice(2)}.sql`);
  const absFile = path.join(APP_DIR, relFile);
  fs.mkdirSync(path.dirname(absFile), { recursive: true });
  fs.writeFileSync(absFile, sql, 'utf8');
  try {
    return execFileSync(
      'npx',
      ['supabase', 'db', 'query', '--remote=sfasatzcowqwrtgsbagh', '--yes', '-f', relFile],
      { cwd: APP_DIR, encoding: 'utf8', shell: process.platform === 'win32', stdio: ['pipe', 'pipe', 'pipe'] }
    );
  } finally {
    try { fs.unlinkSync(absFile); } catch {}
  }
}

class CookieJar {
  constructor() {
    this.cookies = new Map();
  }
  capture(res) {
    const setCookies = typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);
    for (const sc of setCookies) {
      if (!sc) continue;
      const firstPart = sc.split(';')[0];
      const eq = firstPart.indexOf('=');
      if (eq === -1) continue;
      const name = firstPart.slice(0, eq).trim();
      const val = firstPart.slice(eq + 1).trim();
      if (!val) this.cookies.delete(name);
      else this.cookies.set(name, val);
    }
  }
  header() {
    return Array.from(this.cookies.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
  }
}

async function reqJson(urlPath, { method = 'GET', body, jar } = {}) {
  const headers = {
    Origin: BASE_URL,
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (jar) {
    const h = jar.header();
    if (h) headers.Cookie = h;
  }
  const res = await fetch(`${BASE_URL}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (jar) jar.capture(res);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
}

async function waitForServer() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${BASE_URL}/login`);
      if (r.status === 200) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('Local Next.js server did not become ready on :3105');
}

const runTag = `qa-http-b0-${Date.now()}`;
const createdUserIds = [];
const createdCompanyIds = [];
const createdInvitationIds = [];
const createdCustomerIds = [];
const createdCompanyUserIds = [];
const createdDriverIds = [];

async function cleanup() {
  for (const dId of createdDriverIds) {
    await supabaseAdmin.from('drivers').delete().eq('id', dId);
  }
  if (createdUserIds.length > 0) {
    const uidList = createdUserIds.map((id) => `'${id}'`).join(',');
    try {
      stagingSql(`DELETE FROM public.drivers WHERE profile_id IN (${uidList});`);
      stagingSql(`DELETE FROM public.profile_login_aliases WHERE profile_id IN (${uidList});`);
    } catch {}
  }
  for (const cuId of createdCompanyUserIds) {
    await supabaseAdmin.from('company_user_branches').delete().eq('company_user_id', cuId);
    await supabaseAdmin.from('company_users').delete().eq('id', cuId);
  }
  if (createdInvitationIds.length > 0) {
    const invList = createdInvitationIds.map((id) => `'${id}'`).join(',');
    try {
      stagingSql(`DELETE FROM public.company_invitation_branches WHERE invitation_id IN (${invList}); DELETE FROM public.company_invitations WHERE id IN (${invList});`);
    } catch {}
  }
  for (const custId of createdCustomerIds) {
    await supabaseAdmin.from('customers').delete().eq('id', custId);
  }
  if (createdCompanyIds.length > 0) {
    const cidList = createdCompanyIds.map((id) => `'${id}'`).join(',');
    try {
      stagingSql(`
        DELETE FROM public.company_users WHERE company_id IN (${cidList}) OR root_company_id IN (${cidList});
        DELETE FROM public.customers WHERE company_id IN (${cidList}) OR root_company_id IN (${cidList});
        DELETE FROM public.company_tax_mode_history WHERE company_id IN (${cidList});
        DELETE FROM public.companies WHERE id IN (${cidList});
      `);
    } catch {}
  }
  for (const uid of createdUserIds) {
    await supabaseAdmin.from('profiles').delete().eq('id', uid);
    await supabaseAdmin.auth.admin.deleteUser(uid).catch(() => {});
  }
}

try {
  await waitForServer();
  console.log('SERVER READY on :3105');

  const sha256 = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

  // Crear actores sintéticos en Staging
  const adminEmail = `${runTag}-admin@jat.com`;
  const adminPass = `QaAdm!${Date.now()}`;
  const { data: adminAuth, error: e1 } = await supabaseAdmin.auth.admin.createUser({
    email: adminEmail,
    password: adminPass,
    email_confirm: true,
    user_metadata: { full_name: 'QA HTTP Admin' },
  });
  assert.ifError(e1);
  createdUserIds.push(adminAuth.user.id);
  await supabaseAdmin.from('profiles').upsert({
    id: adminAuth.user.id,
    full_name: 'QA HTTP Admin',
    role: 'ADMIN',
    is_active: true,
    must_change_password: false,
  });

  const nonAdminEmail = `${runTag}-op@jat.com`;
  const nonAdminPass = `QaOp!${Date.now()}`;
  const { data: opAuth, error: e2 } = await supabaseAdmin.auth.admin.createUser({
    email: nonAdminEmail,
    password: nonAdminPass,
    email_confirm: true,
    user_metadata: { full_name: 'QA HTTP Operator' },
  });
  assert.ifError(e2);
  createdUserIds.push(opAuth.user.id);
  await supabaseAdmin.from('profiles').upsert({
    id: opAuth.user.id,
    full_name: 'QA HTTP Operator',
    role: 'OPERATOR',
    is_active: true,
    must_change_password: false,
  });

  // Usuario recién registrado (is_active=false por handle_new_user()) para B1
  const invUserEmail = `${runTag}-inv@jat.com`;
  const invUserPass = `QaInv!${Date.now()}`;
  const { data: invAuth, error: e3 } = await supabaseAdmin.auth.admin.createUser({
    email: invUserEmail,
    password: invUserPass,
    email_confirm: true,
    user_metadata: { full_name: 'QA HTTP Invited', role: 'DRIVER' },
  });
  assert.ifError(e3);
  createdUserIds.push(invAuth.user.id);

  // Otro usuario inactivo (para probar identidad diferente)
  const otherEmail = `${runTag}-other@jat.com`;
  const otherPass = `QaOth!${Date.now()}`;
  const { data: otherAuth, error: e4 } = await supabaseAdmin.auth.admin.createUser({
    email: otherEmail,
    password: otherPass,
    email_confirm: true,
    user_metadata: { full_name: 'QA HTTP Other' },
  });
  assert.ifError(e4);
  createdUserIds.push(otherAuth.user.id);

  // Usuario desactivado administrativamente
  const deactEmail = `${runTag}-deact@jat.com`;
  const deactPass = `QaDeact!${Date.now()}`;
  const { data: deactAuth, error: e5 } = await supabaseAdmin.auth.admin.createUser({
    email: deactEmail,
    password: deactPass,
    email_confirm: true,
    user_metadata: { full_name: 'QA HTTP Deact' },
  });
  assert.ifError(e5);
  createdUserIds.push(deactAuth.user.id);
  await supabaseAdmin.from('profiles').update({
    is_active: false,
    deactivated_at: new Date().toISOString(),
    deactivation_reason: 'QA Deactivated',
  }).eq('id', deactAuth.user.id);

  // Crear 2 empresas sintéticas (1 para B1, 1 para B3)
  const { data: compB1, error: c1Err } = await supabaseAdmin
    .from('companies')
    .insert({ business_name: `QA HTTP B1 ${Date.now()}`, nit: `888${String(Date.now()).slice(-6)}`, status: 'active' })
    .select('id')
    .single();
  assert.ifError(c1Err);
  createdCompanyIds.push(compB1.id);

  const { data: compB3, error: c3Err } = await supabaseAdmin
    .from('companies')
    .insert({
      business_name: `QA HTTP B3 ${Date.now()}`,
      nit: `777${String(Date.now()).slice(-6)}`,
      email: `${runTag}-corp@jat.com`,
      phone: '70001234',
      status: 'active',
    })
    .select('id')
    .single();
  assert.ifError(c3Err);
  createdCompanyIds.push(compB3.id);

  // Invitaciones sintéticas para B1
  const tokValid = `http-valid-${Date.now()}`;
  const tokExpired = `http-exp-${Date.now()}`;
  const tokDeact = `http-deact-${Date.now()}`;
  const inv1Id = crypto.randomUUID();
  const inv2Id = crypto.randomUUID();
  const inv3Id = crypto.randomUUID();
  createdInvitationIds.push(inv1Id, inv2Id, inv3Id);
  stagingSql(`
    INSERT INTO public.company_invitations (id, root_company_id, invited_email, invited_full_name, corporate_role, token_hash, status, expires_at, invited_by)
    VALUES
      ('${inv1Id}', '${compB1.id}', '${invUserEmail}', 'QA HTTP Invited', 'REQUESTER', '${sha256(tokValid)}', 'PENDING', now() + interval '1 day', '${adminAuth.user.id}'),
      ('${inv2Id}', '${compB1.id}', '${otherEmail}', 'QA HTTP Other', 'REQUESTER', '${sha256(tokExpired)}', 'PENDING', now() - interval '1 hour', '${adminAuth.user.id}'),
      ('${inv3Id}', '${compB1.id}', '${deactEmail}', 'QA HTTP Deact', 'REQUESTER', '${sha256(tokDeact)}', 'PENDING', now() + interval '1 day', '${adminAuth.user.id}');
  `);

  // ===========================================================================
  // B1: POST /api/auth/accept-invitation
  // ===========================================================================
  const b1NoAuth = await reqJson('/api/auth/accept-invitation', { method: 'POST' });
  assert.equal(b1NoAuth.status, 401, `B1 no-auth expected 401, got ${b1NoAuth.status}`);

  // Login de otherUser (is_active=false) vía sesión SSR Supabase para probar token inválido, vencido e identidad diferente
  const otherJar = new CookieJar();
  await loginViaSupabaseSsrCookie(otherJar, otherEmail, otherPass);

  const invRes1 = await reqJson('/api/auth/invitation-session', { method: 'POST', body: { token: crypto.randomBytes(32).toString('hex') }, jar: otherJar });
  assert.equal(invRes1.status, 200, `invitation-session failed: ${invRes1.text}`);
  const b1Invalid = await reqJson('/api/auth/accept-invitation', { method: 'POST', jar: otherJar });
  assert.equal(b1Invalid.status, 404, `B1 invalid token expected 404, got ${b1Invalid.status}: ${b1Invalid.text}`);

  await reqJson('/api/auth/invitation-session', { method: 'POST', body: { token: tokExpired }, jar: otherJar });
  const b1Expired = await reqJson('/api/auth/accept-invitation', { method: 'POST', jar: otherJar });
  assert.equal(b1Expired.status, 410, `B1 expired token expected 410, got ${b1Expired.status}: ${b1Expired.text}`);

  await reqJson('/api/auth/invitation-session', { method: 'POST', body: { token: tokValid }, jar: otherJar });
  const b1Mismatch = await reqJson('/api/auth/accept-invitation', { method: 'POST', jar: otherJar });
  assert.equal(b1Mismatch.status, 403, `B1 email mismatch expected 403, got ${b1Mismatch.status}: ${b1Mismatch.text}`);

  // Cuenta desactivada administrativamente
  const deactJar = new CookieJar();
  await loginViaSupabaseSsrCookie(deactJar, deactEmail, deactPass);
  await reqJson('/api/auth/invitation-session', { method: 'POST', body: { token: tokDeact }, jar: deactJar });
  const b1Deact = await reqJson('/api/auth/accept-invitation', { method: 'POST', jar: deactJar });
  assert.equal(b1Deact.status, 403, `B1 deactivated user expected 403, got ${b1Deact.status}: ${b1Deact.text}`);

  // Invitación válida con invUser (is_active=false antes, true después)
  const invJar = new CookieJar();
  await loginViaSupabaseSsrCookie(invJar, invUserEmail, invUserPass);

  const { data: profBeforeAccept } = await supabaseAdmin.from('profiles').select('is_active, role').eq('id', invAuth.user.id).single();
  assert.equal(profBeforeAccept.is_active, false);
  assert.equal(profBeforeAccept.role, 'CLIENT_USER');

  await reqJson('/api/auth/invitation-session', { method: 'POST', body: { token: tokValid }, jar: invJar });
  const b1Valid = await reqJson('/api/auth/accept-invitation', { method: 'POST', jar: invJar });
  assert.equal(b1Valid.status, 200, `B1 valid accept expected 200, got ${b1Valid.status}: ${b1Valid.text}`);
  assert.equal(b1Valid.json?.success, true);
  if (b1Valid.json?.acceptance?.customer_id) createdCustomerIds.push(b1Valid.json.acceptance.customer_id);
  if (b1Valid.json?.acceptance?.company_user_id) createdCompanyUserIds.push(b1Valid.json.acceptance.company_user_id);

  const { data: profAfterAccept } = await supabaseAdmin.from('profiles').select('is_active, role').eq('id', invAuth.user.id).single();
  assert.equal(profAfterAccept.is_active, true);
  assert.equal(profAfterAccept.role, 'CLIENT_USER');

  // Repetición de aceptación
  await reqJson('/api/auth/invitation-session', { method: 'POST', body: { token: tokValid }, jar: invJar });
  const b1Repeat = await reqJson('/api/auth/accept-invitation', { method: 'POST', jar: invJar });
  assert.equal(b1Repeat.status, 409, `B1 repeat accept expected 409, got ${b1Repeat.status}: ${b1Repeat.text}`);

  console.log('HTTP PASS: B1 (/api/auth/accept-invitation: 401, 404, 410, 403 mismatch, 403 deact, 200 valid + activation, 409 repeat)');

  // ===========================================================================
  // B2: POST /api/admin/users (Mode A)
  // ===========================================================================
  const b2NoAuth = await reqJson('/api/admin/users', { method: 'POST', body: {} });
  assert.equal(b2NoAuth.status, 401, `B2 no-auth expected 401, got ${b2NoAuth.status}`);

  const opJar = new CookieJar();
  const opLogin = await reqJson('/api/auth/login', {
    method: 'POST',
    body: { email: nonAdminEmail, password: nonAdminPass },
    jar: opJar,
  });
  assert.equal(opLogin.status, 200);

  const b2OpForbidden = await reqJson('/api/admin/users', {
    method: 'POST',
    body: { full_name: 'X', email: `${runTag}-nope@jat.com`, password: 'Password123!', role: 'CLIENT_USER' },
    jar: opJar,
  });
  assert.equal(b2OpForbidden.status, 403, `B2 non-admin expected 403, got ${b2OpForbidden.status}`);

  const adminJar = new CookieJar();
  const adminLogin = await reqJson('/api/auth/login', {
    method: 'POST',
    body: { email: adminEmail, password: adminPass },
    jar: adminJar,
  });
  assert.equal(adminLogin.status, 200);

  // ADMIN intenta crear ADMIN o SUPERADMIN (rol no permitido / sin autoescalamiento)
  const b2DisallowedRole = await reqJson('/api/admin/users', {
    method: 'POST',
    body: { full_name: 'Escalation', email: `${runTag}-esc@jat.com`, password: 'Password123!', role: 'ADMIN' },
    jar: adminJar,
  });
  assert.equal(b2DisallowedRole.status, 403, `B2 ADMIN creating ADMIN expected 403, got ${b2DisallowedRole.status}`);

  // ADMIN crea OPERATOR válido (debe quedar is_active=true)
  const createdOpEmail = `${runTag}-newop@jat.com`;
  const b2CreateOp = await reqJson('/api/admin/users', {
    method: 'POST',
    body: { full_name: 'QA New Operator', email: createdOpEmail, password: 'Password123!', role: 'OPERATOR' },
    jar: adminJar,
  });
  assert.equal(b2CreateOp.status, 200, `B2 create OPERATOR expected 200, got ${b2CreateOp.status}: ${b2CreateOp.text}`);
  const createdOpId = b2CreateOp.json?.user?.id;
  assert.ok(createdOpId);
  createdUserIds.push(createdOpId);
  assert.equal(b2CreateOp.json?.user?.role, 'OPERATOR');
  assert.equal(b2CreateOp.json?.user?.is_active, true);

  // ADMIN crea DRIVER válido con D-063 (movil_mode: 'auto')
  const createdDrvEmail = `${runTag}-newdrv@jat.com`;
  const b2CreateDrv = await reqJson('/api/admin/users', {
    method: 'POST',
    body: {
      full_name: 'QA New Driver',
      email: createdDrvEmail,
      password: 'Password123!',
      role: 'DRIVER',
      movil_mode: 'auto',
      vehicle_type: 'Moto',
      vehicle_plate: `QA-${String(Date.now()).slice(-4)}`,
      zone: 'Centro',
    },
    jar: adminJar,
  });
  assert.equal(b2CreateDrv.status, 200, `B2 create DRIVER expected 200, got ${b2CreateDrv.status}: ${b2CreateDrv.text}`);
  const createdDrvUid = b2CreateDrv.json?.user?.id;
  assert.ok(createdDrvUid);
  createdUserIds.push(createdDrvUid);
  assert.equal(b2CreateDrv.json?.user?.role, 'DRIVER');
  assert.equal(b2CreateDrv.json?.user?.is_active, true);
  assert.ok(Number.isInteger(b2CreateDrv.json?.driver?.movil_number), 'D-063 movil_number must be assigned');
  if (b2CreateDrv.json?.driver?.id) createdDriverIds.push(b2CreateDrv.json.driver.id);

  console.log('HTTP PASS: B2 (/api/admin/users Mode A: 401, 403 non-admin, 403 role escalation, 200 OPERATOR active, 200 DRIVER + D-063)');

  // ===========================================================================
  // B3: POST /api/admin/companies/[companyId]/credentials
  // ===========================================================================
  const b3NoAuth = await reqJson(`/api/admin/companies/${compB3.id}/credentials`, {
    method: 'POST',
    body: { action: 'create_account' },
  });
  assert.equal(b3NoAuth.status, 401, `B3 no-auth expected 401, got ${b3NoAuth.status}`);

  const b3Forbidden = await reqJson(`/api/admin/companies/${compB3.id}/credentials`, {
    method: 'POST',
    body: { action: 'create_account' },
    jar: opJar,
  });
  assert.equal(b3Forbidden.status, 403, `B3 non-admin expected 403, got ${b3Forbidden.status}`);

  const b3BadInput = await reqJson(`/api/admin/companies/${compB3.id}/credentials`, {
    method: 'POST',
    body: { action: 'invalid_action' },
    jar: adminJar,
  });
  assert.equal(b3BadInput.status, 400, `B3 bad action expected 400, got ${b3BadInput.status}`);

  const b3Valid = await reqJson(`/api/admin/companies/${compB3.id}/credentials`, {
    method: 'POST',
    body: { action: 'create_account' },
    jar: adminJar,
  });
  assert.equal(b3Valid.status, 200, `B3 create_account expected 200, got ${b3Valid.status}: ${b3Valid.text}`);
  const corpUid = b3Valid.json?.user_id || b3Valid.json?.profile_id;
  if (corpUid) createdUserIds.push(corpUid);

  // Verificar en BD que el perfil corporativo quedó CLIENT_USER + is_active=true
  const { data: corpUsers } = await supabaseAdmin
    .from('company_users')
    .select('id, profile_id, customer_id')
    .eq('company_id', compB3.id);
  assert.ok(corpUsers && corpUsers.length === 1, 'company_users row must exist');
  createdCompanyUserIds.push(corpUsers[0].id);
  if (corpUsers[0].customer_id) createdCustomerIds.push(corpUsers[0].customer_id);
  if (corpUsers[0].profile_id && !createdUserIds.includes(corpUsers[0].profile_id)) {
    createdUserIds.push(corpUsers[0].profile_id);
  }

  const { data: corpProf } = await supabaseAdmin
    .from('profiles')
    .select('role, is_active')
    .eq('id', corpUsers[0].profile_id)
    .single();
  assert.equal(corpProf.role, 'CLIENT_USER');
  assert.equal(corpProf.is_active, true);

  console.log('HTTP PASS: B3 (/api/admin/companies/[companyId]/credentials: 401, 403, 400, 200 + is_active=true)');
  console.log('HTTP_F07B_B0_ALL_PASS');
} finally {
  await cleanup();
}
