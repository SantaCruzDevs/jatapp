import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(process.cwd(), 'apps/jat-app');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

// 1. SQL migration & rollback checks
const sql = read('supabase/migrations/20261209000003_block4a_3_company_invitations_lifecycle.sql');
for (const fn of [
  'create_company_invitation_atomic',
  'revoke_company_invitation_atomic',
  'accept_company_invitation_atomic',
  'FOR UPDATE',
  'pg_advisory_xact_lock(2026112501)',
  "interval '72 hours'",
]) {
  assert.equal(sql.includes(fn), true, `Missing ${fn} in BLOCK 4A-3 migration`);
}
const rb = read('supabase/migrations/rollback/20261209000003_block4a_3_company_invitations_lifecycle_rollback.sql');
assert.equal(rb.includes('DROP FUNCTION IF EXISTS public.accept_company_invitation_atomic'), true);

// 2. API routes & service checks
const invRoute = read('app/api/company/invitations/route.ts');
assert.equal(invRoute.includes('requireActiveApiUser'), true);
assert.equal(invRoute.includes("corporateRole !== 'PRIMARY_ADMIN' && corporateRole !== 'REQUESTER'"), true);

const revRoute = read('app/api/company/invitations/[id]/route.ts');
assert.equal(revRoute.includes('revokeCompanyInvitation'), true);

const accRoute = read('app/api/auth/accept-invitation/route.ts');
assert.equal(accRoute.includes('INVITATION_COOKIE_NAME'), true);
assert.equal(accRoute.includes("rpc('accept_company_invitation_atomic'"), true);

// 3. UI checks
const usersClient = read('app/(company)/company/users/CompanyUsersClient.tsx');
assert.equal(usersClient.includes('/api/company/invitations'), true);
assert.equal(usersClient.includes('handleRevoke'), true);

const acceptPage = read('app/auth/accept-invitation/page.tsx');
assert.equal(acceptPage.includes('/api/auth/accept-invitation'), true);
assert.equal(acceptPage.includes('window.location.hash'), true);

console.log('ALL_BLOCK4A_3_STATIC_CHECKS=PASS');
