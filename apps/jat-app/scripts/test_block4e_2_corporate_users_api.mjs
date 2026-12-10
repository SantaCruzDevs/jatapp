import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');

// 1. Compile and test lib/i18n/corporate-labels.ts
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jat-4e2-'));
try {
  execFileSync(
    process.platform === 'win32' ? 'npx.cmd' : 'npx',
    ['tsc', 'lib/i18n/corporate-labels.ts', '--outDir', tmpDir, '--module', 'commonjs', '--target', 'es2022', '--esModuleInterop'],
    { cwd: APP_DIR, stdio: 'pipe', shell: process.platform === 'win32' }
  );
  const labels = await import('file://' + path.join(tmpDir, 'corporate-labels.js').replace(/\\/g, '/'));

  assert.equal(labels.getCorporateRoleLabel('REQUESTER'), 'Solicitante');
  assert.equal(labels.getCorporateRoleLabel('PRIMARY_ADMIN'), 'Administrador principal');
  assert.equal(labels.getPlatformRoleLabel('CLIENT_USER'), 'Usuario corporativo');
  assert.equal(labels.getPlatformRoleLabel('DRIVER'), 'Motoquero');
  assert.equal(labels.getInvitationStatusLabel('PENDING'), 'Pendiente');
  assert.equal(labels.getInvitationStatusLabel('ACCEPTED'), 'Aceptada');
  assert.equal(labels.getInvitationStatusLabel('REVOKED'), 'Revocada');
  assert.equal(labels.getInvitationStatusLabel('EXPIRED'), 'Vencida');
  assert.equal(labels.getAccountStatusLabel(true), 'Activo');
  assert.equal(labels.getAccountStatusLabel(false), 'Inactivo');
  console.log('UNIT PASS [corporate-labels.ts centralized Spanish labels]');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

// 2. Contract & security checks on API routes and services
const serviceSrc = fs.readFileSync(path.join(APP_DIR, 'lib/services/company-invitations.ts'), 'utf8');
const patchRouteSrc = fs.readFileSync(path.join(APP_DIR, 'app/api/company/users/[id]/route.ts'), 'utf8');
const invRouteSrc = fs.readFileSync(path.join(APP_DIR, 'app/api/company/invitations/route.ts'), 'utf8');
const mig4e1Src = fs.readFileSync(path.join(APP_DIR, 'supabase/migrations/20261210000001_block4e_1_corporate_users_management.sql'), 'utf8');

// No service_role bypass in service or routes
for (const [name, src] of [
  ['company-invitations.ts', serviceSrc],
  ['api/company/users/[id]/route.ts', patchRouteSrc],
  ['api/company/invitations/route.ts', invRouteSrc],
]) {
  assert.equal(src.includes('service_role'), false, `${name} must NEVER use service_role`);
  assert.equal(src.includes('getAdminClient'), false, `${name} must NEVER use getAdminClient`);
}

// PATCH /api/company/users/[id] auth, validation & RPC invocation
assert.equal(patchRouteSrc.includes("requireActiveApiUser('api/company/users/[id]')"), true);
assert.equal(patchRouteSrc.includes('assertPasswordChangeNotRequired'), true);
assert.equal(patchRouteSrc.includes('UUID_REGEX.test(companyUserId)'), true);
assert.equal(patchRouteSrc.includes("typeof body.is_active !== 'boolean'"), true);
assert.equal(patchRouteSrc.includes('!Array.isArray(rawBranchIds)'), true);
assert.equal(patchRouteSrc.includes('updateCompanyRequester'), true);

// POST /api/company/invitations optional full_name & phone
assert.equal(invRouteSrc.includes('invited_full_name'), true);
assert.equal(invRouteSrc.includes('invited_phone'), true);
assert.equal(invRouteSrc.includes('invitedFullName'), true);
assert.equal(invRouteSrc.includes('invitedPhone'), true);

// Exact SQL RPC signature alignment
assert.equal(serviceSrc.includes("'update_company_requester_atomic'"), true);
for (const param of ['p_company_user_id', 'p_full_name', 'p_phone', 'p_branch_ids', 'p_is_active', 'p_reason']) {
  assert.equal(serviceSrc.includes(param) && mig4e1Src.includes(param), true, `Missing SQL param ${param}`);
}
for (const param of ['p_invited_email', 'p_corporate_role', 'p_branch_ids', 'p_invited_full_name', 'p_invited_phone']) {
  assert.equal(serviceSrc.includes(param) && mig4e1Src.includes(param), true, `Missing SQL invitation param ${param}`);
}

// Error sanitization: mapCorporateRpcError handles all RPC error tokens without leaking raw SQL
assert.equal(serviceSrc.includes('mapCorporateRpcError'), true);
for (const token of [
  'UNAUTHORIZED',
  'PRIMARY_ADMIN_REQUIRED',
  'CROSS_COMPANY_ACCESS_DENIED',
  'SELF_MODIFICATION_FORBIDDEN',
  'TARGET_MUST_BE_REQUESTER',
  'COMPANY_USER_NOT_FOUND',
  'FULL_NAME_REQUIRED',
  'INVALID_BRANCH_FOR_COMPANY',
  'MULTIPLE_ACTIVE_MEMBERSHIPS',
]) {
  assert.equal(serviceSrc.includes(token), true, `mapCorporateRpcError must handle ${token}`);
}
assert.equal(serviceSrc.includes('error: error.message'), false, 'Must NEVER return raw SQL error.message to client');
assert.equal(serviceSrc.includes('rpcErr?.message'), false, 'Must NEVER return raw rpcErr.message to client');

console.log('UNIT PASS [BLOCK 4E-2 PATCH /api/company/users/[id], POST /api/company/invitations, RPC alignment & sanitized errors]');
