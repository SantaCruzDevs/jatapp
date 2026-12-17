import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

// 1. Verify /api/auth/me contract
const authMeSrc = fs.readFileSync(path.join(APP_DIR, 'app/api/auth/me/route.ts'), 'utf8');
assert.match(authMeSrc, /requireActiveApiUser\('api\/auth\/me', request\)/);
assert.match(authMeSrc, /'Cache-Control': 'no-store'/);
assert.doesNotMatch(authMeSrc, /access_token|refresh_token/);

// 2. Verify client auth helper uses /api/auth/me (not browser supabase.auth.getUser)
const authSvcSrc = fs.readFileSync(path.join(APP_DIR, 'lib/services/auth.ts'), 'utf8');
assert.match(authSvcSrc, /fetch\('\/api\/auth\/me'/);
assert.match(authSvcSrc, /credentials: 'include'/);
assert.doesNotMatch(authSvcSrc, /supabase\.auth\.getUser/);

// 3. Verify updated browser callers no longer depend on supabase.auth.getUser()
const updatedFiles = [
  'app/(dashboard)/admin/users/page.tsx',
  'app/(dashboard)/admin/settings/page.tsx',
  'app/(dashboard)/operations/page.tsx',
  'app/(dashboard)/admin/companies/[companyId]/account/page.tsx',
  'lib/services/rides.ts',
  'lib/services/settings.ts',
  'lib/services/driver-settlements.ts',
  'lib/services/company-account.ts',
  'lib/services/companies.ts',
  'lib/services/company-contracts.ts',
  'lib/services/executive-reports.ts',
];

for (const rel of updatedFiles) {
  const src = fs.readFileSync(path.join(APP_DIR, rel), 'utf8');
  assert.doesNotMatch(src, /supabase\.auth\.getUser\(/, `${rel} must not call supabase.auth.getUser()`);
}

// 3b. Verify cookie refresh overlay & driver session/profile error separation
const serverSrc = fs.readFileSync(path.join(APP_DIR, 'lib/supabase/server.ts'), 'utf8');
assert.match(serverSrc, /cookieMap\.set\(name, value\)/);
const proxySrc = fs.readFileSync(path.join(APP_DIR, 'app/api/supabase/[...path]/route.ts'), 'utf8');
assert.match(proxySrc, /cookieMap\.set\(c\.name, c\.value\)/);
const driversSvcSrc = fs.readFileSync(path.join(APP_DIR, 'lib/services/drivers.ts'), 'utf8');
assert.match(driversSvcSrc, /\.eq\('profile_id', profileId\)\s*\.maybeSingle\(\)/);
const driverPageSrc = fs.readFileSync(path.join(APP_DIR, 'app/(dashboard)/driver/page.tsx'), 'utf8');
assert.match(driverPageSrc, /setSessionVerified\(false\)/);
assert.match(driverPageSrc, /!sessionVerified/);
const driverBalSrc = fs.readFileSync(path.join(APP_DIR, 'app/(dashboard)/driver/balance/page.tsx'), 'utf8');
assert.match(driverBalSrc, /setSessionVerified\(false\)/);
assert.match(driverBalSrc, /!sessionVerified/);

console.log('UNIT PASS [GET /api/auth/me & HttpOnly browser callers]');

// 4. Compile & test RBAC matrix (SUPERADMIN, ADMIN, immutable SUPERADMIN, null)
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jat-auth-me-'));
try {
  const tsconfigTmp = path.join(tmpDir, 'tsconfig.json');
  fs.writeFileSync(tsconfigTmp, JSON.stringify({
    compilerOptions: {
      target: 'es2022',
      module: 'commonjs',
      moduleResolution: 'node',
      esModuleInterop: true,
      skipLibCheck: true,
      strict: false,
      outDir: path.join(tmpDir, 'dist'),
      baseUrl: APP_DIR,
      paths: { '@/*': ['*'] },
    },
    files: [path.join(APP_DIR, 'lib/rbac/user-management.ts')],
  }));

  execFileSync(
    process.platform === 'win32' ? 'npx.cmd' : 'npx',
    ['tsc', '-p', tsconfigTmp],
    { cwd: APP_DIR, stdio: 'pipe', shell: process.platform === 'win32' }
  );

  const { canManageTargetUser } = require(path.join(tmpDir, 'dist/lib/rbac/user-management.js'));

  // SUPERADMIN capabilities
  assert.equal(canManageTargetUser({ actorRole: 'SUPERADMIN', actorId: 'sa-1', targetRole: 'ADMIN', targetId: 'adm-1', action: 'edit_profile' }).allowed, true);
  assert.equal(canManageTargetUser({ actorRole: 'SUPERADMIN', actorId: 'sa-1', targetRole: 'DRIVER', targetId: 'drv-1', action: 'edit_profile' }).allowed, true);
  assert.equal(canManageTargetUser({ actorRole: 'SUPERADMIN', actorId: 'sa-1', targetRole: 'OPERATOR', targetId: 'op-1', action: 'reset_password' }).allowed, true);
  assert.equal(canManageTargetUser({ actorRole: 'SUPERADMIN', actorId: 'sa-1', targetRole: 'SUPERADMIN', targetId: 'sa-2', action: 'edit_profile' }).allowed, false);
  assert.equal(canManageTargetUser({ actorRole: 'SUPERADMIN', actorId: 'sa-1', targetRole: 'SUPERADMIN', targetId: 'sa-1', action: 'edit_profile' }).allowed, true);

  // ADMIN restrictions
  assert.equal(canManageTargetUser({ actorRole: 'ADMIN', actorId: 'adm-1', targetRole: 'DRIVER', targetId: 'drv-1', action: 'edit_profile' }).allowed, true);
  assert.equal(canManageTargetUser({ actorRole: 'ADMIN', actorId: 'adm-1', targetRole: 'OPERATOR', targetId: 'op-1', action: 'edit_profile' }).allowed, true);
  assert.equal(canManageTargetUser({ actorRole: 'ADMIN', actorId: 'adm-1', targetRole: 'ADMIN', targetId: 'adm-2', action: 'edit_profile' }).allowed, false);
  assert.equal(canManageTargetUser({ actorRole: 'ADMIN', actorId: 'adm-1', targetRole: 'SUPERADMIN', targetId: 'sa-1', action: 'edit_profile' }).allowed, false);

  // Unauthenticated / null role
  assert.equal(canManageTargetUser({ actorRole: null, actorId: null, targetRole: 'DRIVER', targetId: 'drv-1', action: 'edit_profile' }).allowed, false);

  console.log('UNIT PASS [RBAC matrix for SUPERADMIN, ADMIN, immutable SUPERADMIN, and null role]');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
