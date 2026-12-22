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

// 1. Source contract checks
const fpcSrc = fs.readFileSync(path.join(APP_DIR, 'app/api/auth/force-password-change/route.ts'), 'utf8');
assert.match(fpcSrc, /requireActiveApiUser\('api\/auth\/force-password-change', request\)/);
assert.match(fpcSrc, /activeCheck\.ctx\.transport === 'cookie'/, 'createServerClient must remain scoped exclusively to cookie transport');
assert.match(fpcSrc, /isolatedAuthClient\.auth\.signInWithPassword/, 'bearer transport must keep using isolatedAuthClient');
assert.match(fpcSrc, /supabaseAdmin\.auth\.admin\.getUserById\(userId\)/);

const loginSrc = fs.readFileSync(path.join(APP_DIR, 'app/api/auth/login/route.ts'), 'utf8');
assert.doesNotMatch(loginSrc, /access_token/, 'H-A01 must remain untouched and out of scope');

// 2. Compile & execute POST handler with controlled mocks
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jat-b1-fpc-'));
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
      strictNullChecks: true,
      outDir: path.join(tmpDir, 'dist'),
      baseUrl: APP_DIR,
      paths: { '@/*': ['*'] },
    },
    files: [
      path.join(APP_DIR, 'app/api/auth/force-password-change/route.ts'),
      path.join(APP_DIR, 'lib/auth/require-active-user.ts'),
    ],
  }));

  execFileSync(
    process.platform === 'win32' ? 'npx.cmd' : 'npx',
    ['tsc', '-p', tsconfigTmp],
    { cwd: APP_DIR, stdio: 'pipe', shell: process.platform === 'win32' }
  );

  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://sfasatzcowqwrtgsbagh.supabase.co';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-test-key';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-test-key';

  function makeJwt(iat, sessionId = '11111111-1111-1111-1111-111111111111') {
    const b64 = Buffer.from(JSON.stringify({ sub: 'drv-1', iat, session_id: sessionId })).toString('base64url');
    return `hdr.${b64}.sig`;
  }

  const state = {
    cookieJwt: null,
    cookieUser: null,
    bearerValid: true,
    profile: {
      id: 'drv-1',
      full_name: 'Moto Uno',
      role: 'DRIVER',
      is_active: true,
      must_change_password: true,
      token_valid_after: '2026-12-01T00:00:00.000Z',
    },
    updatedProfilePayload: null,
  };

  const mockAdminClient = {
    auth: {
      getUser: async (token) => {
        if (state.bearerValid && token) {
          return { data: { user: { id: 'drv-1', email: 'moto1@motojat.bo' } }, error: null };
        }
        return { data: { user: null }, error: { message: 'Invalid token' } };
      },
      admin: {
        getUserById: async (uid) => ({
          data: { user: { id: uid, email: 'moto1@motojat.bo', user_metadata: {} } },
          error: null,
        }),
        updateUserById: async () => ({ error: null }),
        signOut: async () => ({ error: null }),
      },
      signInWithPassword: async ({ password }) => {
        if (password === 'TempPass#123') {
          return { data: { user: { id: 'drv-1' } }, error: null };
        }
        if (password === 'NewStrong!Password99') {
          const nextIat = Math.floor(Date.parse('2026-12-10T00:00:05.000Z') / 1000);
          return { data: { user: { id: 'drv-1' }, session: { access_token: makeJwt(nextIat) } }, error: null };
        }
        return { data: { user: null }, error: { message: 'Invalid' } };
      },
    },
    rpc: async (fnName, params) => {
      if (fnName === 'is_session_valid_for_cutoff') {
        const cutoffSec = Math.floor(Date.parse(state.profile.token_valid_after) / 1000);
        const valid =
          Boolean(params?.p_session_id) &&
          typeof params?.p_iat_epoch === 'number' &&
          params.p_iat_epoch >= cutoffSec;
        return { data: valid, error: null };
      }
      return { data: null, error: null };
    },
    from: (table) => {
      assert.equal(table, 'profiles');
      return {
        select: () => ({
          eq: () => ({
            single: async () => ({ data: state.profile, error: null }),
          }),
        }),
        update: (payload) => {
          state.updatedProfilePayload = payload;
          return { eq: async () => ({ error: null }) };
        },
      };
    },
  };

  const Module = require('node:module');
  const origLoad = Module._load;
  const origResolve = Module._resolveFilename;

  Module._resolveFilename = function (request, parent, isMain, options) {
    if (request.startsWith('@/')) {
      const mapped = path.join(tmpDir, 'dist', request.slice(2));
      if (fs.existsSync(mapped + '.js')) return mapped + '.js';
      return path.join(APP_DIR, request.slice(2));
    }
    if (!request.startsWith('.') && !path.isAbsolute(request)) {
      return origResolve.call(this, request, parent, isMain, {
        ...options,
        paths: [...(options?.paths || []), path.join(APP_DIR, 'node_modules')],
      });
    }
    return origResolve.call(this, request, parent, isMain, options);
  };

  Module._load = function (request, parent, isMain) {
    if (request === '@/lib/supabase/server') {
      return {
        createClient: async () => ({
          auth: {
            getUser: async () => ({ data: { user: state.cookieUser }, error: state.cookieUser ? null : { message: 'No session' } }),
            getSession: async () => ({ data: { session: state.cookieJwt ? { access_token: state.cookieJwt } : null } }),
            signInWithPassword: async ({ password }) => mockAdminClient.auth.signInWithPassword({ password }),
          },
        }),
      };
    }
    if (request === '@/lib/supabase/env-guard') {
      return {
        assertSafeSupabaseUrl: (u) => u,
        createValidatedAdminClient: () => mockAdminClient,
      };
    }
    if (request === '@supabase/supabase-js') {
      return { createClient: () => mockAdminClient };
    }
    return origLoad.call(this, request, parent, isMain);
  };

  const { POST } = require(path.join(tmpDir, 'dist/app/api/auth/force-password-change/route.js'));
  const { NextRequest } = require('next/server');

  function makeReq(body, headers = {}) {
    return new NextRequest('https://staging.example.com/api/auth/force-password-change', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  }

  const validIat = Math.floor(Date.parse('2026-12-10T00:00:00.000Z') / 1000);
  const revokedIat = Math.floor(Date.parse('2026-11-20T00:00:00.000Z') / 1000);

  // Case 1: Valid Bearer
  state.updatedProfilePayload = null;
  let res = await POST(makeReq(
    { currentPassword: 'TempPass#123', newPassword: 'NewStrong!Password99' },
    { Authorization: `Bearer ${makeJwt(validIat)}` }
  ));
  assert.equal(res.status, 200);
  assert.equal(state.updatedProfilePayload?.must_change_password, false);

  // Case 2: Valid Web Cookie (without Bearer)
  state.cookieUser = { id: 'drv-1', email: 'moto1@motojat.bo' };
  state.cookieJwt = makeJwt(validIat);
  state.updatedProfilePayload = null;
  res = await POST(makeReq({ currentPassword: 'TempPass#123', newPassword: 'NewStrong!Password99' }));
  assert.equal(res.status, 200);
  assert.equal(state.updatedProfilePayload?.must_change_password, false);

  // Case 3: Unauthenticated
  state.cookieUser = null;
  state.cookieJwt = null;
  res = await POST(makeReq({ currentPassword: 'TempPass#123', newPassword: 'NewStrong!Password99' }));
  assert.equal(res.status, 401);

  // Case 4: Revoked JWT (iat < token_valid_after)
  res = await POST(makeReq(
    { currentPassword: 'TempPass#123', newPassword: 'NewStrong!Password99' },
    { Authorization: `Bearer ${makeJwt(revokedIat)}` }
  ));
  assert.equal(res.status, 401);

  // Case 5: Inactive account
  state.profile.is_active = false;
  res = await POST(makeReq(
    { currentPassword: 'TempPass#123', newPassword: 'NewStrong!Password99' },
    { Authorization: `Bearer ${makeJwt(validIat)}` }
  ));
  assert.equal(res.status, 403);
  state.profile.is_active = true;

  // Case 6: must_change_password = false
  state.profile.must_change_password = false;
  res = await POST(makeReq(
    { currentPassword: 'TempPass#123', newPassword: 'NewStrong!Password99' },
    { Authorization: `Bearer ${makeJwt(validIat)}` }
  ));
  assert.equal(res.status, 400);
  state.profile.must_change_password = true;

  // Case 7: Weak password failing complexity
  res = await POST(makeReq(
    { currentPassword: 'TempPass#123', newPassword: '123' },
    { Authorization: `Bearer ${makeJwt(validIat)}` }
  ));
  assert.equal(res.status, 400);

  console.log('UNIT PASS [BLOQUE 1 force-password-change Dual Transport: 7/7 scenarios]');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
