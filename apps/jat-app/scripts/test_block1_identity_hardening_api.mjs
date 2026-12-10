import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');

function walkTsFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkTsFiles(fullPath));
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

// 1. A5: Zero references to user_metadata.role / user_metadata?.role across app/, lib/, components/, middleware.ts
const codeFiles = [
  ...walkTsFiles(path.join(APP_DIR, 'app')),
  ...walkTsFiles(path.join(APP_DIR, 'lib')),
  ...walkTsFiles(path.join(APP_DIR, 'components')),
  path.join(APP_DIR, 'middleware.ts'),
];
for (const f of codeFiles) {
  const src = fs.readFileSync(f, 'utf8');
  assert.equal(
    /user_metadata\??\.role/.test(src),
    false,
    `A5 violation: user_metadata.role found in ${path.relative(APP_DIR, f)}`
  );
}
console.log('UNIT PASS [A5: 0 user_metadata.role fallbacks across app/lib/components/middleware]');

// 2. Compile & unit test A4 (corporate-guard.ts) and A6 (require-active-user.ts helpers)
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jat-b1-'));
try {
  const tsconfigTmp = path.join(tmpDir, 'tsconfig.json');
  fs.writeFileSync(tsconfigTmp, JSON.stringify({
    compilerOptions: {
      target: 'es2022',
      module: 'commonjs',
      moduleResolution: 'node',
      esModuleInterop: true,
      skipLibCheck: true,
      outDir: tmpDir,
      baseUrl: APP_DIR,
      paths: { '@/*': ['./*'] },
    },
    files: [
      path.join(APP_DIR, 'lib/auth/corporate-guard.ts'),
      path.join(APP_DIR, 'lib/auth/require-active-user.ts'),
    ],
  }));
  execFileSync(
    process.platform === 'win32' ? 'npx.cmd' : 'npx',
    ['tsc', '-p', tsconfigTmp],
    { cwd: APP_DIR, stdio: 'pipe', shell: process.platform === 'win32' }
  );

  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const Module = req('node:module');
  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'next/server') {
      return {
        NextResponse: {
          json(body, init) { return { status: init?.status ?? 200, body }; },
        },
      };
    }
    if (request === '@/lib/supabase/server' || request === '@/lib/supabase/env-guard') {
      return {};
    }
    return origLoad.apply(this, arguments);
  };
  let corpGuard;
  let reqActive;
  try {
    corpGuard = req(path.join(tmpDir, 'lib/auth/corporate-guard.js'));
    reqActive = req(path.join(tmpDir, 'lib/auth/require-active-user.js'));
  } finally {
    Module._load = origLoad;
  }

  // A6 cutoff tests
  assert.equal(reqActive.isTokenIssuedBeforeCutoff(1700000000, '-infinity'), false);
  assert.equal(reqActive.isTokenIssuedBeforeCutoff(null, '2026-12-10T00:00:00Z'), true); // Fail-closed when iat missing
  assert.equal(reqActive.isTokenIssuedBeforeCutoff(1700000000, '2026-12-10T00:00:00Z'), true); // Old token rejected
  assert.equal(reqActive.isTokenIssuedBeforeCutoff(1800000000, '2026-12-10T00:00:00Z'), false); // New token allowed
  assert.equal(reqActive.isTokenIssuedBeforeCutoff(1800000000, 'not-a-date'), true); // Fail-closed on corrupt cutoff

  // A4 corporate-guard tests with mock Supabase client
  function makeMockSupabase({ memberships = [], memErr = null, branch = null, branchErr = null }) {
    return {
      from(table) {
        if (table === 'company_users') {
          return {
            select() { return this; },
            eq() { return this; },
            then(resolve) { return Promise.resolve({ data: memberships, error: memErr }).then(resolve); },
          };
        }
        if (table === 'companies') {
          return {
            select() { return this; },
            eq() { return this; },
            maybeSingle() { return Promise.resolve({ data: branch, error: branchErr }); },
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    };
  }

  const ROOT_A = '11111111-1111-4111-8111-111111111111';
  const BRANCH_A1 = '11111111-1111-4111-8111-111111111112';
  const ROOT_B = '22222222-2222-4222-8222-222222222222';

  // PRIMARY_ADMIN on own root company -> ok
  let r = await corpGuard.assertPrimaryAdminForCompany(
    makeMockSupabase({ memberships: [{ id: 'm1', company_id: ROOT_A, root_company_id: ROOT_A, corporate_role: 'PRIMARY_ADMIN', is_active: true }] }),
    'u1',
    'CLIENT_USER',
    ROOT_A
  );
  assert.equal(r.ok, true);

  // PRIMARY_ADMIN on active child branch -> ok
  r = await corpGuard.assertPrimaryAdminForCompany(
    makeMockSupabase({
      memberships: [{ id: 'm1', company_id: ROOT_A, root_company_id: ROOT_A, corporate_role: 'PRIMARY_ADMIN', is_active: true }],
      branch: { id: BRANCH_A1, parent_company_id: ROOT_A, status: 'active' },
    }),
    'u1',
    'CLIENT_USER',
    BRANCH_A1
  );
  assert.equal(r.ok, true);

  // PRIMARY_ADMIN on another corporation -> 403
  r = await corpGuard.assertPrimaryAdminForCompany(
    makeMockSupabase({
      memberships: [{ id: 'm1', company_id: ROOT_A, root_company_id: ROOT_A, corporate_role: 'PRIMARY_ADMIN', is_active: true }],
      branch: { id: ROOT_B, parent_company_id: null, status: 'active' },
    }),
    'u1',
    'CLIENT_USER',
    ROOT_B
  );
  assert.equal(r.ok, false);
  assert.equal(r.status, 403);

  // REQUESTER -> 403
  r = await corpGuard.assertPrimaryAdminForCompany(
    makeMockSupabase({ memberships: [{ id: 'm2', company_id: ROOT_A, root_company_id: ROOT_A, corporate_role: 'REQUESTER', is_active: true }] }),
    'u2',
    'CLIENT_USER',
    ROOT_A
  );
  assert.equal(r.ok, false);
  assert.equal(r.status, 403);

  // Inactive membership -> 403
  r = await corpGuard.assertPrimaryAdminForCompany(
    makeMockSupabase({ memberships: [] }),
    'u3',
    'CLIENT_USER',
    ROOT_A
  );
  assert.equal(r.ok, false);
  assert.equal(r.status, 403);

  // DB error -> 503
  r = await corpGuard.assertPrimaryAdminForCompany(
    makeMockSupabase({ memErr: { message: 'connection reset' } }),
    'u1',
    'CLIENT_USER',
    ROOT_A
  );
  assert.equal(r.ok, false);
  assert.equal(r.status, 503);

  console.log('UNIT PASS [A4 corporate-guard & A6 fail-closed cutoff verified]');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

// 3. Contract checks on API routes & services
const settingsSrc = fs.readFileSync(path.join(APP_DIR, 'app/api/admin/settings/route.ts'), 'utf8');
assert.equal(settingsSrc.includes("const allowedReadRoles: UserRole[] = ['SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR'];"), true);
assert.equal(settingsSrc.includes('status: 403'), true);

const liqSrc = fs.readFileSync(path.join(APP_DIR, 'app/api/companies/send-liquidation-email/route.ts'), 'utf8');
const stmtSrc = fs.readFileSync(path.join(APP_DIR, 'app/api/companies/send-statement-email/route.ts'), 'utf8');
assert.equal(liqSrc.includes('assertPrimaryAdminForCompany'), true);
assert.equal(stmtSrc.includes('assertPrimaryAdminForCompany'), true);

const reqActiveSrc = fs.readFileSync(path.join(APP_DIR, 'lib/auth/require-active-user.ts'), 'utf8');
assert.equal(reqActiveSrc.includes('is_active: true, token_valid_after: null'), false, 'A6: legacy fallback must be removed');
assert.equal(reqActiveSrc.includes('status: 503'), true, 'A6: DB error must return 503');

const driversSrc = fs.readFileSync(path.join(APP_DIR, 'lib/services/drivers.ts'), 'utf8');
assert.equal(driversSrc.includes("supabase.rpc('set_driver_availability_atomic'"), true);

console.log('UNIT PASS [A1/A3/A4/A6 route & service contracts verified]');
