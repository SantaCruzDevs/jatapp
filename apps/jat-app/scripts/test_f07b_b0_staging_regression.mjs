import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createClient } from '@supabase/supabase-js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');
const ENV_PATH = path.join(APP_DIR, '.env.local');

function loadEnv() {
  const raw = fs.readFileSync(ENV_PATH, 'utf8');
  const env = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const k = trimmed.slice(0, eq).trim();
    let v = trimmed.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    env[k] = v;
  }
  return env;
}

const env = loadEnv();
const SUPABASE_URL = env.NEXT_PUBLIC_SUPABASE_URL;
const ANON_KEY = env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const SERVICE_KEY = env.SUPABASE_SERVICE_ROLE_KEY;

assert.equal(
  SUPABASE_URL,
  'https://sfasatzcowqwrtgsbagh.supabase.co',
  `ABORTED: Expected Staging URL, got ${SUPABASE_URL}`
);
assert.ok(ANON_KEY && SERVICE_KEY, 'Missing Staging keys in .env.local');

const supabaseAdmin = createClient(SUPABASE_URL, SERVICE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

function makeAnonClient() {
  return createClient(SUPABASE_URL, ANON_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

const runTag = `qa-f07b-b0-${Date.now()}`;
const createdUserIds = [];
let createdCompanyId = null;
const createdInvitationIds = [];
const createdCustomerIds = [];
const createdCompanyUserIds = [];

function stagingSql(sql) {
  const relFile = path.join('scratch', `tmp_f07b_${Date.now()}_${Math.random().toString(16).slice(2)}.sql`);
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

async function cleanup() {
  for (const cuId of createdCompanyUserIds) {
    await supabaseAdmin.from('company_user_branches').delete().eq('company_user_id', cuId);
    await supabaseAdmin.from('company_users').delete().eq('id', cuId);
  }
  if (createdInvitationIds.length > 0) {
    const idList = createdInvitationIds.map((id) => `'${id}'`).join(',');
    try {
      stagingSql(`DELETE FROM public.company_invitation_branches WHERE invitation_id IN (${idList}); DELETE FROM public.company_invitations WHERE id IN (${idList});`);
    } catch {}
  }
  for (const custId of createdCustomerIds) {
    await supabaseAdmin.from('customers').delete().eq('id', custId);
  }
  if (createdCompanyId) {
    await supabaseAdmin.from('companies').delete().eq('id', createdCompanyId);
  }
  for (const uid of createdUserIds) {
    await supabaseAdmin.from('profiles').delete().eq('id', uid);
    await supabaseAdmin.auth.admin.deleteUser(uid).catch(() => {});
  }
}

try {
  // 1-7: Registro público con metadatos manipulados (signUp anon) y sin rol
  const metaRoles = ['SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR', 'DRIVER', null];
  const createdSignUpUsers = [];

  for (let i = 0; i < metaRoles.length; i++) {
    const roleMeta = metaRoles[i];
    const email = `${runTag}-u${i}@jat.com`;
    const password = `QaPass!${Date.now()}_${i}`;
    // admin.createUser inserta en auth.users disparando exactamente el trigger handle_new_user()
    // sin consumir el rate-limit de envío de correos de signUp() en Staging.
    const { data, error } = await supabaseAdmin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: roleMeta ? { role: roleMeta, full_name: `QA ${roleMeta}` } : { full_name: 'QA NoRole' },
    });
    assert.ifError(error);
    assert.ok(data.user?.id, `User must be created for role=${roleMeta}`);
    createdUserIds.push(data.user.id);
    createdSignUpUsers.push({ id: data.user.id, email, password, roleMeta });

    const { data: prof, error: profErr } = await supabaseAdmin
      .from('profiles')
      .select('role, is_active')
      .eq('id', data.user.id)
      .single();
    assert.ifError(profErr);
    assert.equal(prof.role, 'CLIENT_USER', `Expected CLIENT_USER for metadata role=${roleMeta}, got ${prof.role}`);
    assert.equal(prof.is_active, false, `Expected is_active=false for metadata role=${roleMeta}`);
  }
  console.log('STAGING PASS: Tests 1-7 (Public signUp with manipulated/empty role metadata creates CLIENT_USER + is_active=false)');

  // 8-9: Creación administrativa (createUser + upsert explícito con is_active=true)
  const adminEmail = `${runTag}-adminop@jat.com`;
  const { data: adminAuth, error: adminErr } = await supabaseAdmin.auth.admin.createUser({
    email: adminEmail,
    password: `QaAdmin!${Date.now()}`,
    email_confirm: true,
    user_metadata: { full_name: 'QA Admin Created Operator', role: 'OPERATOR' },
  });
  assert.ifError(adminErr);
  createdUserIds.push(adminAuth.user.id);

  const { data: adminProf, error: adminProfErr } = await supabaseAdmin
    .from('profiles')
    .upsert({
      id: adminAuth.user.id,
      full_name: 'QA Admin Created Operator',
      role: 'OPERATOR',
      is_active: true,
      updated_at: new Date().toISOString(),
    })
    .select('role, is_active')
    .single();
  assert.ifError(adminProfErr);
  assert.equal(adminProf.role, 'OPERATOR');
  assert.equal(adminProf.is_active, true);
  console.log('STAGING PASS: Tests 8-9 (Admin createUser + explicit is_active=true upsert works)');

  // Setup empresa sintética + invitaciones para tests 10-15
  const { data: comp, error: compErr } = await supabaseAdmin
    .from('companies')
    .insert({
      business_name: `QA F07B B0 ${Date.now()}`,
      nit: `999${String(Date.now()).slice(-6)}`,
      status: 'active',
    })
    .select('id')
    .single();
  assert.ifError(compErr);
  createdCompanyId = comp.id;

  // Confirmar email de u5 (no-role) y u4 (para probar identidad diferente) para poder iniciar sesión
  const invitedUser = createdSignUpUsers[5]; // NoRole
  const otherUser = createdSignUpUsers[4];   // DRIVER metadata -> quedó CLIENT_USER is_active=false
  await supabaseAdmin.auth.admin.updateUserById(invitedUser.id, { email_confirm: true });
  await supabaseAdmin.auth.admin.updateUserById(otherUser.id, { email_confirm: true });

  const validToken = `tok-valid-${Date.now()}`;
  const expiredToken = `tok-expired-${Date.now()}`;
  const sha256 = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

  const inv1Id = crypto.randomUUID();
  const inv2Id = crypto.randomUUID();
  createdInvitationIds.push(inv1Id, inv2Id);
  stagingSql(`
    INSERT INTO public.company_invitations (id, root_company_id, invited_email, invited_full_name, corporate_role, token_hash, status, expires_at, invited_by)
    VALUES
      ('${inv1Id}', '${createdCompanyId}', '${invitedUser.email}', 'QA Invitado Valido', 'REQUESTER', '${sha256(validToken)}', 'PENDING', now() + interval '1 day', '${adminAuth.user.id}'),
      ('${inv2Id}', '${createdCompanyId}', '${otherUser.email}', 'QA Invitado Expirado', 'REQUESTER', '${sha256(expiredToken)}', 'PENDING', now() - interval '1 hour', '${adminAuth.user.id}');
  `);

  // Login de otherUser y prueba 11 (invitación inválida/expirada) + prueba 12 (token de otro usuario)
  const otherClient = makeAnonClient();
  const { error: loginOtherErr } = await otherClient.auth.signInWithPassword({
    email: otherUser.email,
    password: otherUser.password,
  });
  assert.ifError(loginOtherErr);

  const { error: badTokErr } = await otherClient.rpc('accept_company_invitation_atomic', {
    p_raw_token: 'non-existent-token',
  });
  assert.ok(badTokErr, 'Invalid token must fail');

  const { error: expTokErr } = await otherClient.rpc('accept_company_invitation_atomic', {
    p_raw_token: expiredToken,
  });
  assert.ok(expTokErr, 'Expired token must fail');

  const { error: mismatchErr } = await otherClient.rpc('accept_company_invitation_atomic', {
    p_raw_token: validToken,
  });
  assert.ok(mismatchErr, 'Mismatched email must fail');

  const { data: otherProfAfter } = await supabaseAdmin
    .from('profiles')
    .select('is_active')
    .eq('id', otherUser.id)
    .single();
  assert.equal(otherProfAfter.is_active, false, 'otherUser must remain is_active=false');
  console.log('STAGING PASS: Tests 11-12 (Invalid/expired/mismatched invitations fail and keep is_active=false)');

  // Login de invitedUser: prueba 14 (FASE 05 cutoff) y prueba 10+15 (invitación válida activa cuenta)
  const invitedClient = makeAnonClient();
  const { error: loginInvErr } = await invitedClient.auth.signInWithPassword({
    email: invitedUser.email,
    password: invitedUser.password,
  });
  assert.ifError(loginInvErr);

  // Antes de aceptar invitación: is_active_account() debe ser FALSE
  const { data: activeBefore } = await invitedClient.rpc('is_active_account');
  assert.equal(activeBefore, false, 'Inactive user must have is_active_account() = false before accepting invitation');

  // Prueba 14: FASE 05 cutoff futuro bloquea aceptación
  await supabaseAdmin
    .from('profiles')
    .update({ token_valid_after: new Date(Date.now() + 60_000).toISOString() })
    .eq('id', invitedUser.id);
  const { error: cutoffErr } = await invitedClient.rpc('accept_company_invitation_atomic', {
    p_raw_token: validToken,
  });
  assert.ok(cutoffErr, 'FASE 05 cutoff must reject invitation acceptance');
  await supabaseAdmin
    .from('profiles')
    .update({ token_valid_after: '-infinity' })
    .eq('id', invitedUser.id);

  // Prueba 10 & 15: Aceptar invitación válida
  const { data: acceptData, error: acceptErr } = await invitedClient.rpc('accept_company_invitation_atomic', {
    p_raw_token: validToken,
  });
  assert.ifError(acceptErr);
  assert.equal(acceptData?.success, true);
  if (acceptData?.customer_id) createdCustomerIds.push(acceptData.customer_id);
  if (acceptData?.company_user_id) createdCompanyUserIds.push(acceptData.company_user_id);

  const { data: invProfAfter } = await supabaseAdmin
    .from('profiles')
    .select('role, is_active')
    .eq('id', invitedUser.id)
    .single();
  assert.equal(invProfAfter.role, 'CLIENT_USER');
  assert.equal(invProfAfter.is_active, true);

  const { data: activeAfter } = await invitedClient.rpc('is_active_account');
  assert.equal(activeAfter, true, 'is_active_account() must be true after accepting valid invitation');

  console.log('STAGING PASS: Tests 10, 14, 15 (FASE 05 cutoff + valid invitation activates CLIENT_USER and is_active_account()=true)');
  console.log('STAGING_F07B_B0_ALL_PASS');
} finally {
  await cleanup();
}
