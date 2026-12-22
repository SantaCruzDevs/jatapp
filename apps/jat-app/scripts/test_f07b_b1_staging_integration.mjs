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
const makeAnon = () => createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

function stagingSql(sql) {
  const relFile = path.join('scratch', `tmp_b1_${Date.now()}_${Math.random().toString(16).slice(2)}.sql`);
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

// 1x1 PNG válido mínimo
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);

const runTag = `qa-b1-${Date.now()}`;
const createdUserIds = [];
const uploadedPaths = [];
const createdRequestIds = [];

async function cleanup() {
  if (uploadedPaths.length > 0) {
    await supabaseAdmin.storage.from('driver-onboarding-docs').remove(uploadedPaths).catch(() => {});
  }
  if (createdRequestIds.length > 0) {
    const rList = createdRequestIds.map((id) => `'${id}'`).join(',');
    try { stagingSql(`DELETE FROM public.driver_registration_requests WHERE id IN (${rList});`); } catch {}
  }
  if (createdUserIds.length > 0) {
    const uList = createdUserIds.map((id) => `'${id}'`).join(',');
    try {
      stagingSql(`
        DELETE FROM public.user_lifecycle_audit_log WHERE actor_profile_id IN (${uList}) OR target_profile_id IN (${uList});
        DELETE FROM public.drivers WHERE profile_id IN (${uList});
        DELETE FROM public.profiles WHERE id IN (${uList});
        DELETE FROM auth.users WHERE id IN (${uList});
      `);
    } catch {}
  }
}

try {
  // Crear ADMIN sintético y Aspirante sintético
  const admEmail = `${runTag}-adm@jat.com`;
  const admPass = `QaAdm!${Date.now()}`;
  const { data: admAuth, error: e1 } = await supabaseAdmin.auth.admin.createUser({
    email: admEmail, password: admPass, email_confirm: true, user_metadata: { full_name: 'QA B1 Admin' },
  });
  assert.ifError(e1);
  createdUserIds.push(admAuth.user.id);
  await supabaseAdmin.from('profiles').upsert({ id: admAuth.user.id, full_name: 'QA B1 Admin', role: 'ADMIN', is_active: true });

  const appEmail = `${runTag}-app@jat.com`;
  const appPass = `QaApp!${Date.now()}`;
  const { data: appAuth, error: e2 } = await supabaseAdmin.auth.admin.createUser({
    email: appEmail, password: appPass, email_confirm: true, user_metadata: { full_name: 'QA B1 Aspirante', role: 'DRIVER' },
  });
  assert.ifError(e2);
  createdUserIds.push(appAuth.user.id);

  // Verificar que handle_new_user lo dejó CLIENT_USER + is_active=false
  const { data: appProf } = await supabaseAdmin.from('profiles').select('role, is_active').eq('id', appAuth.user.id).single();
  assert.equal(appProf.role, 'CLIENT_USER');
  assert.equal(appProf.is_active, false);

  const admClient = makeAnon();
  await admClient.auth.signInWithPassword({ email: admEmail, password: admPass });

  const appClient = makeAnon();
  await appClient.auth.signInWithPassword({ email: appEmail, password: appPass });

  // 1. Storage privado: MIME inválido rechazado, PNG válido vía Signed Upload URL aceptado, URL pública bloqueada
  const badPath = `${appAuth.user.id}/bad.txt`;
  const { error: badMimeErr } = await supabaseAdmin.storage.from('driver-onboarding-docs').upload(badPath, Buffer.from('hello'), { contentType: 'text/plain' });
  assert.ok(badMimeErr, 'text/plain must be rejected by bucket MIME restriction');

  const req1Id = crypto.randomUUID();
  createdRequestIds.push(req1Id);
  const drvPath1 = `${appAuth.user.id}/${req1Id}/driver_photo.png`;
  const motoPath1 = `${appAuth.user.id}/${req1Id}/moto_photo.png`;

  const { data: signedUp1, error: su1Err } = await supabaseAdmin.storage.from('driver-onboarding-docs').createSignedUploadUrl(drvPath1);
  assert.ifError(su1Err);
  const up1 = await fetch(signedUp1.signedUrl, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: TINY_PNG });
  assert.equal(up1.status, 200);
  uploadedPaths.push(drvPath1);

  const { data: signedUp2, error: su2Err } = await supabaseAdmin.storage.from('driver-onboarding-docs').createSignedUploadUrl(motoPath1);
  assert.ifError(su2Err);
  const up2 = await fetch(signedUp2.signedUrl, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: TINY_PNG });
  assert.equal(up2.status, 200);
  uploadedPaths.push(motoPath1);

  // Verificar que URL pública NO descarga el archivo (bucket privado)
  const { data: pubUrl } = supabaseAdmin.storage.from('driver-onboarding-docs').getPublicUrl(drvPath1);
  const pubFetch = await fetch(pubUrl.publicUrl);
  assert.notEqual(pubFetch.status, 200, 'Private bucket must not serve public URLs');

  // Verificar que Signed Read URL sí descarga el archivo
  const { data: signedRead, error: srErr } = await supabaseAdmin.storage.from('driver-onboarding-docs').createSignedUrl(drvPath1, 60);
  assert.ifError(srErr);
  const srFetch = await fetch(signedRead.signedUrl);
  assert.equal(srFetch.status, 200);
  console.log('STAGING PASS: Private Storage bucket driver-onboarding-docs (MIME check, Signed Upload/Read, public URL blocked)');

  // 2. Crear borrador, enviar, rechazar, reenviar (attempt 2), aprobar atómicamente con D-063 + offline + Equipetrol
  const uniquePlate = `QA-${String(Date.now()).slice(-5)}`;
  const uniqueCi = `CI${String(Date.now()).slice(-7)}`;
  stagingSql(`
    INSERT INTO public.driver_registration_requests (
      id, user_id, attempt_number, status, full_name, national_id, birth_date, phone, blood_type,
      driver_photo_path, moto_photo_path, moto_brand, moto_model, moto_displacement_cc, moto_plate,
      emergency_contact_name, emergency_contact_phone, emergency_contact_relation
    ) VALUES (
      '${req1Id}', '${appAuth.user.id}', 1, 'DRAFT', 'QA B1 Aspirante', '${uniqueCi}', '1994-03-15', '70012345', 'O+',
      '${drvPath1}', '${motoPath1}', 'Honda', 'CB125', 125, '${uniquePlate}',
      'Ana QA', '70054321', 'Madre'
    );
  `);

  const { data: sub1, error: sub1Err } = await appClient.rpc('submit_driver_registration_request', { p_request_id: req1Id });
  assert.ifError(sub1Err);
  assert.equal(sub1?.status, 'PENDING');

  const { data: rej1, error: rej1Err } = await admClient.rpc('reject_driver_registration_request', {
    p_request_id: req1Id,
    p_reason: 'Prueba de rechazo Staging para validar reenvío D-066.',
  });
  assert.ifError(rej1Err);
  assert.equal(rej1?.status, 'REJECTED');

  // Intento 2
  const req2Id = crypto.randomUUID();
  createdRequestIds.push(req2Id);
  const drvPath2 = `${appAuth.user.id}/${req2Id}/driver_photo.png`;
  const motoPath2 = `${appAuth.user.id}/${req2Id}/moto_photo.png`;
  await supabaseAdmin.storage.from('driver-onboarding-docs').upload(drvPath2, TINY_PNG, { contentType: 'image/png' });
  await supabaseAdmin.storage.from('driver-onboarding-docs').upload(motoPath2, TINY_PNG, { contentType: 'image/png' });
  uploadedPaths.push(drvPath2, motoPath2);

  stagingSql(`
    INSERT INTO public.driver_registration_requests (
      id, user_id, attempt_number, previous_request_id, status, full_name, national_id, birth_date, phone, blood_type,
      driver_photo_path, moto_photo_path, moto_brand, moto_model, moto_displacement_cc, moto_plate,
      emergency_contact_name, emergency_contact_phone, emergency_contact_relation
    ) VALUES (
      '${req2Id}', '${appAuth.user.id}', 2, '${req1Id}', 'DRAFT', 'QA B1 Aspirante', '${uniqueCi}', '1994-03-15', '70012345', 'O+',
      '${drvPath2}', '${motoPath2}', 'Honda', 'CB125', 125, '${uniquePlate}',
      'Ana QA', '70054321', 'Madre'
    );
  `);

  const { error: sub2Err } = await appClient.rpc('submit_driver_registration_request', { p_request_id: req2Id });
  assert.ifError(sub2Err);

  // Zona vacía rechazada
  const { error: noZoneErr } = await admClient.rpc('approve_driver_registration_request', {
    p_request_id: req2Id, p_zone: '', p_movil_mode: 'auto', p_movil_number: null,
  });
  assert.ok(noZoneErr, 'Empty zone must be rejected');

  // Aprobación atómica válida
  const { data: appRes, error: appErr } = await admClient.rpc('approve_driver_registration_request', {
    p_request_id: req2Id, p_zone: 'Equipetrol', p_movil_mode: 'auto', p_movil_number: null,
  });
  assert.ifError(appErr);
  assert.equal(appRes?.success, true);
  assert.equal(appRes?.driver_status, 'offline');
  assert.equal(appRes?.zone, 'Equipetrol');
  assert.ok(Number.isInteger(appRes?.movil_number));

  // Doble aprobación rechazada
  const { error: dblErr } = await admClient.rpc('approve_driver_registration_request', {
    p_request_id: req2Id, p_zone: 'Equipetrol', p_movil_mode: 'auto', p_movil_number: null,
  });
  assert.ok(dblErr, 'Double approval must fail');

  console.log('STAGING PASS: Full onboarding RPC lifecycle (submit -> reject -> resubmit -> approve atomic D-063/offline/zone -> double-approve blocked)');
  console.log('STAGING_F07B_B1_ALL_PASS');
} finally {
  await cleanup();
}
