import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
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
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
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

function stagingSql(sql) {
  const relFile = path.join('scratch', `tmp_b2_${Date.now()}_${Math.random().toString(16).slice(2)}.sql`);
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

async function getBearer(email, password) {
  const { data, error } = await supabaseAnon.auth.signInWithPassword({ email, password });
  assert.ifError(error);
  assert.ok(data.session?.access_token);
  return data.session.access_token;
}

async function api(urlPath, { method = 'GET', body, token } = {}) {
  const headers = { Origin: BASE_URL };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE_URL}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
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
  throw new Error('Server not ready on :3105');
}

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);

const runTag = `qa-b2-${Date.now()}`;
const createdUserIds = [];
const uploadedPaths = [];

async function cleanup() {
  if (uploadedPaths.length > 0) {
    await supabaseAdmin.storage.from('driver-onboarding-docs').remove(uploadedPaths).catch(() => {});
  }
  if (createdUserIds.length > 0) {
    const uList = createdUserIds.map((id) => `'${id}'`).join(',');
    try {
      stagingSql(`
        DELETE FROM public.user_lifecycle_audit_log WHERE actor_profile_id IN (${uList}) OR target_profile_id IN (${uList});
        DELETE FROM public.driver_registration_requests WHERE user_id IN (${uList});
        DELETE FROM public.drivers WHERE profile_id IN (${uList});
        DELETE FROM public.profiles WHERE id IN (${uList});
        DELETE FROM auth.users WHERE id IN (${uList});
      `);
    } catch {}
  }
}

try {
  await waitForServer();

  // Actores sintéticos: ADMIN, SUPERVISOR, OPERATOR, DRIVER activo, CLIENT_USER activo, Deactivated, Applicant1, Applicant2
  async function mkUser(suffix, role, isActive, extra = {}) {
    const email = `${runTag}-${suffix}@jat.com`;
    const password = `QaB2!${Date.now()}_${suffix}`;
    const { data, error } = await supabaseAdmin.auth.admin.createUser({
      email, password, email_confirm: true, user_metadata: { full_name: `QA ${suffix}` },
    });
    assert.ifError(error);
    createdUserIds.push(data.user.id);
    if (role !== 'CLIENT_USER' || isActive || Object.keys(extra).length > 0) {
      await supabaseAdmin.from('profiles').update({ role, is_active: isActive, ...extra }).eq('id', data.user.id);
    }
    const token = await getBearer(email, password);
    return { id: data.user.id, email, password, token };
  }

  const adm = await mkUser('adm', 'ADMIN', true);
  const sup = await mkUser('sup', 'SUPERVISOR', true);
  const op = await mkUser('op', 'OPERATOR', true);
  const drv = await mkUser('drv', 'DRIVER', true);
  const actClient = await mkUser('actcli', 'CLIENT_USER', true);
  const deact = await mkUser('deact', 'CLIENT_USER', false, {
    deactivated_at: new Date().toISOString(), deactivation_reason: 'QA Deactivated',
  });
  const app1 = await mkUser('app1', 'CLIENT_USER', false);
  const app2 = await mkUser('app2', 'CLIENT_USER', false);

  // 7.1 Seguridad BFF
  assert.equal((await api('/api/onboarding/driver/status')).status, 401);
  assert.equal((await api('/api/admin/driver-requests')).status, 401);
  assert.equal((await api('/api/onboarding/driver/status', { token: drv.token })).status, 403);
  assert.equal((await api('/api/onboarding/driver/status', { token: actClient.token })).status, 403);
  assert.equal((await api('/api/onboarding/driver/status', { token: deact.token })).status, 403);
  assert.equal((await api('/api/admin/driver-requests', { token: op.token })).status, 403);
  assert.equal((await api('/api/admin/driver-requests', { token: app1.token })).status, 403);
  assert.equal((await api('/api/admin/driver-requests', { token: sup.token })).status, 200);
  assert.equal((await api('/api/admin/driver-requests', { token: adm.token })).status, 200);

  // FASE 05: token_valid_after futuro revoca sesión del solicitante
  await supabaseAdmin.from('profiles').update({ token_valid_after: new Date(Date.now() + 60_000).toISOString() }).eq('id', app2.id);
  assert.equal((await api('/api/onboarding/driver/status', { token: app2.token })).status, 401);
  await supabaseAdmin.from('profiles').update({ token_valid_after: '-infinity' }).eq('id', app2.id);
  console.log('PASS: 7.1 BFF Security (401/403/RBAC/FASE05)');

  // 7.2 Flujo de solicitante
  const st0 = await api('/api/onboarding/driver/status', { token: app1.token });
  assert.equal(st0.status, 200);
  assert.equal(st0.json?.hasRequest, false);

  // Borrador incompleto permitido
  const d1 = await api('/api/onboarding/driver/draft', {
    method: 'PUT', token: app1.token, body: { full_name: 'Carlos QA B2' },
  });
  assert.equal(d1.status, 201);
  const req1Id = d1.json?.request?.id;
  assert.ok(req1Id);

  // Submit incompleto falla (422)
  assert.equal((await api('/api/onboarding/driver/submit', { method: 'POST', token: app1.token, body: { requestId: req1Id } })).status, 422);

  // Completar datos (sin fotos aún)
  const plate = `B2-${String(Date.now()).slice(-5)}`;
  const ci = `B2CI${String(Date.now()).slice(-6)}`;
  const d2 = await api('/api/onboarding/driver/draft', {
    method: 'PUT', token: app1.token,
    body: {
      full_name: 'Carlos QA B2', national_id: ci, birth_date: '1993-04-12', phone: '70123456',
      blood_type: 'O+', moto_brand: 'Yamaha', moto_model: 'FZ150', moto_displacement_cc: 150, moto_plate: plate,
      emergency_contact_name: 'Luis QA', emergency_contact_phone: '70654321', emergency_contact_relation: 'Hermano',
    },
  });
  assert.equal(d2.status, 200);

  // Upload URLs: MIME inválido bloqueado (400), >5MB bloqueado (400), válido permitido (200)
  assert.equal((await api('/api/onboarding/driver/upload-url', { method: 'POST', token: app1.token, body: { kind: 'driver_photo', contentType: 'text/plain', sizeBytes: 100 } })).status, 400);
  assert.equal((await api('/api/onboarding/driver/upload-url', { method: 'POST', token: app1.token, body: { kind: 'driver_photo', contentType: 'image/png', sizeBytes: 6_000_000 } })).status, 400);

  for (const kind of ['driver_photo', 'moto_photo']) {
    const upMeta = await api('/api/onboarding/driver/upload-url', {
      method: 'POST', token: app1.token, body: { kind, contentType: 'image/png', sizeBytes: TINY_PNG.length },
    });
    assert.equal(upMeta.status, 200);
    uploadedPaths.push(upMeta.json.path);
    const putRes = await fetch(upMeta.json.signedUrl, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: TINY_PNG });
    assert.equal(putRes.status, 200);
  }

  // Submit completo -> 200 PENDING
  const sub1 = await api('/api/onboarding/driver/submit', { method: 'POST', token: app1.token, body: { requestId: req1Id } });
  assert.equal(sub1.status, 200);
  assert.equal(sub1.json?.status, 'PENDING');

  // Intentar modificar solicitud enviada -> 409; reemplazar foto -> 409
  assert.equal((await api('/api/onboarding/driver/draft', { method: 'PUT', token: app1.token, body: { full_name: 'Hack' } })).status, 409);
  assert.equal((await api('/api/onboarding/driver/upload-url', { method: 'POST', token: app1.token, body: { kind: 'driver_photo', contentType: 'image/png', sizeBytes: 10 } })).status, 409);
  console.log('PASS: 7.2 Applicant Flow (status, draft, upload-url, submit, post-submit lock)');

  // 7.3 Flujo administrativo: listar, detalle + signed URLs, rechazar sin/con motivo, reenvío, aprobar sin zona / válido / doble
  const listRes = await api(`/api/admin/driver-requests?status=PENDING&search=${encodeURIComponent(ci)}`, { token: sup.token });
  assert.equal(listRes.status, 200);
  assert.equal(listRes.json?.requests?.length, 1);

  const detRes = await api(`/api/admin/driver-requests/${req1Id}`, { token: adm.token });
  assert.equal(detRes.status, 200);
  assert.ok(detRes.json?.attachments?.driverPhotoUrl && detRes.json?.attachments?.motoPhotoUrl);
  const imgCheck = await fetch(detRes.json.attachments.driverPhotoUrl);
  assert.equal(imgCheck.status, 200);

  // Rechazar sin motivo -> 400; rechazar con motivo -> 200
  assert.equal((await api(`/api/admin/driver-requests/${req1Id}/reject`, { method: 'POST', token: adm.token, body: { reason: 'corto' } })).status, 400);
  assert.equal((await api(`/api/admin/driver-requests/${req1Id}/reject`, { method: 'POST', token: adm.token, body: { reason: 'Placa poco visible en foto B2.' } })).status, 200);

  // Solicitante ve REJECTED y crea intento 2
  const stRej = await api('/api/onboarding/driver/status', { token: app1.token });
  assert.equal(stRej.json?.currentRequest?.status, 'REJECTED');
  const dRetry = await api('/api/onboarding/driver/draft', {
    method: 'PUT', token: app1.token,
    body: {
      full_name: 'Carlos QA B2', national_id: ci, birth_date: '1993-04-12', phone: '70123456',
      blood_type: 'O+', moto_brand: 'Yamaha', moto_model: 'FZ150', moto_displacement_cc: 150, moto_plate: plate,
      emergency_contact_name: 'Luis QA', emergency_contact_phone: '70654321', emergency_contact_relation: 'Hermano',
    },
  });
  assert.equal(dRetry.status, 201);
  assert.equal(dRetry.json?.request?.attempt_number, 2);
  const req2Id = dRetry.json.request.id;

  for (const kind of ['driver_photo', 'moto_photo']) {
    const upMeta = await api('/api/onboarding/driver/upload-url', {
      method: 'POST', token: app1.token, body: { kind, contentType: 'image/png', sizeBytes: TINY_PNG.length },
    });
    assert.equal(upMeta.status, 200);
    uploadedPaths.push(upMeta.json.path);
    await fetch(upMeta.json.signedUrl, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: TINY_PNG });
  }
  assert.equal((await api('/api/onboarding/driver/submit', { method: 'POST', token: app1.token, body: { requestId: req2Id } })).status, 200);

  // Aprobar sin zona / zona inválida -> 400; aprobar válido -> 200; doble aprobación -> 409
  assert.equal((await api(`/api/admin/driver-requests/${req2Id}/approve`, { method: 'POST', token: adm.token, body: { zone: '' } })).status, 400);
  assert.equal((await api(`/api/admin/driver-requests/${req2Id}/approve`, { method: 'POST', token: adm.token, body: { zone: 'A' } })).status, 400);
  const appOk = await api(`/api/admin/driver-requests/${req2Id}/approve`, {
    method: 'POST', token: sup.token, body: { zone: 'Equipetrol', movil_mode: 'auto' },
  });
  assert.equal(appOk.status, 200, `Approve failed: ${appOk.text}`);
  assert.equal(appOk.json?.driver_status, 'offline');
  assert.equal(appOk.json?.zone, 'Equipetrol');
  assert.equal((await api(`/api/admin/driver-requests/${req2Id}/approve`, { method: 'POST', token: adm.token, body: { zone: 'Equipetrol', movil_mode: 'auto' } })).status, 409);

  console.log('PASS: 7.3 Admin Flow (list, detail+signedURLs, reject, resubmit, approve+zone+D-063+offline, double-approve 409)');
  console.log('HTTP_F07B_B2_ALL_PASS');
} finally {
  await cleanup();
}
