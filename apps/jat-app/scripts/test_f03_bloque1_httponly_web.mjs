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

// 1. Source contracts: zero browser token reads / realtime setAuth in client code
const authSvcSrc = fs.readFileSync(path.join(APP_DIR, 'lib/services/auth.ts'), 'utf8');
assert.doesNotMatch(authSvcSrc, /auth\.getSession\(/, 'auth.ts must not call browser auth.getSession()');
assert.doesNotMatch(authSvcSrc, /auth\.signOut\(/, 'auth.ts must call /api/auth/logout instead of browser auth.signOut()');
assert.match(authSvcSrc, /fetch\('\/api\/auth\/logout'/);

const opsSrc = fs.readFileSync(path.join(APP_DIR, 'app/(dashboard)/operations/page.tsx'), 'utf8');
assert.doesNotMatch(opsSrc, /realtime\.setAuth/, 'operations/page.tsx must not expose access_token to browser realtime.setAuth');
assert.match(opsSrc, /new EventSource\('\/api\/realtime\/rides'\)/);

const clientSrc = fs.readFileSync(path.join(APP_DIR, 'lib/supabase/client.ts'), 'utf8');
assert.match(clientSrc, /persistSession:\s*false/);
assert.match(clientSrc, /\/api\/supabase/);

console.log('UNIT PASS [Zero browser token exposure source contracts]');

// 2. Compile & unit test cookie-options, logout, and supabase proxy
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jat-httponly-'));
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
      path.join(APP_DIR, 'lib/supabase/cookie-options.ts'),
      path.join(APP_DIR, 'app/api/auth/logout/route.ts'),
      path.join(APP_DIR, 'app/api/supabase/[...path]/route.ts'),
    ],
  }));

  execFileSync(
    process.platform === 'win32' ? 'npx.cmd' : 'npx',
    ['tsc', '-p', tsconfigTmp],
    { cwd: APP_DIR, stdio: 'pipe', shell: process.platform === 'win32' }
  );

  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://sfasatzcowqwrtgsbagh.supabase.co';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-staging-key';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-staging-test-key';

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

  let signOutCalled = false;
  Module._load = function (request, parent, isMain) {
    if (request === '@/lib/supabase/server') {
      return {
        createClient: async () => ({
          auth: {
            getUser: async () => ({ data: { user: null }, error: { message: 'No session' } }),
            signOut: async () => { signOutCalled = true; },
          },
        }),
      };
    }
    if (request === 'next/headers') {
      return {
        cookies: async () => ({
          getAll: () => [{ name: 'sb-sfasatzcowqwrtgsbagh-auth-token', value: 'secret' }],
        }),
      };
    }
    if (request === '@supabase/ssr') {
      return {
        createServerClient: (_url, _key, opts) => ({
          auth: {
            getUser: async () => ({ data: { user: { id: 'u-1' } }, error: null }),
            getSession: async () => {
              opts.cookies.setAll([
                { name: 'sb-sfasatzcowqwrtgsbagh-auth-token', value: 'refreshed', options: { path: '/' } },
              ]);
              return { data: { session: { access_token: 'server-jwt-123' } } };
            },
          },
        }),
      };
    }
    return origLoad.call(this, request, parent, isMain);
  };

  const { withHttpOnlyCookieOptions, isSameOriginRequest, isHttpsEnvironment } = require(
    path.join(tmpDir, 'dist/lib/supabase/cookie-options.js')
  );
  const { POST: logoutPOST } = require(path.join(tmpDir, 'dist/app/api/auth/logout/route.js'));
  const { GET: proxyGET, POST: proxyPOST } = require(path.join(tmpDir, 'dist/app/api/supabase/[...path]/route.js'));
  const { NextRequest } = require('next/server');

  // Test cookie options
  const httpsCookie = withHttpOnlyCookieOptions({ sameSite: 'lax' }, true);
  assert.equal(httpsCookie.httpOnly, true);
  assert.equal(httpsCookie.secure, true);
  assert.equal(httpsCookie.sameSite, 'lax');
  assert.equal(isHttpsEnvironment('http://127.0.0.1:3100/login'), false);
  assert.equal(isHttpsEnvironment('https://staging.example.com/login'), true);

  // Test CSRF same-origin check
  assert.equal(
    isSameOriginRequest(new NextRequest('https://app.example.com/api/auth/logout', {
      method: 'POST',
      headers: { host: 'app.example.com', origin: 'https://evil.example.com' },
    })),
    false
  );
  assert.equal(
    isSameOriginRequest(new NextRequest('https://app.example.com/api/auth/logout', {
      method: 'POST',
      headers: { host: 'app.example.com', origin: 'https://app.example.com' },
    })),
    true
  );

  // Test logout clears sb-* cookies with HttpOnly + maxAge=0
  const logoutRes = await logoutPOST(new NextRequest('https://app.example.com/api/auth/logout', {
    method: 'POST',
    headers: { host: 'app.example.com', origin: 'https://app.example.com' },
  }));
  assert.equal(logoutRes.status, 200);
  assert.equal(signOutCalled, true);
  const setCookieHeader = logoutRes.headers.get('set-cookie') || '';
  assert.match(setCookieHeader, /sb-sfasatzcowqwrtgsbagh-auth-token=;/);
  assert.match(setCookieHeader, /HttpOnly/i);
  assert.match(setCookieHeader, /Max-Age=0/i);

  // Test proxy blocks /auth/v1/token and cross-origin CSRF
  const blockedTokenRes = await proxyPOST(
    new NextRequest('https://app.example.com/api/supabase/auth/v1/token', {
      method: 'POST',
      headers: { host: 'app.example.com', origin: 'https://app.example.com' },
    }),
    { params: Promise.resolve({ path: ['auth', 'v1', 'token'] }) }
  );
  assert.equal(blockedTokenRes.status, 403);

  const csrfBlockedRes = await proxyPOST(
    new NextRequest('https://app.example.com/api/supabase/rest/v1/rides', {
      method: 'POST',
      headers: { host: 'app.example.com', origin: 'https://evil.com' },
    }),
    { params: Promise.resolve({ path: ['rest', 'v1', 'rides'] }) }
  );
  assert.equal(csrfBlockedRes.status, 403);

  // Test proxy attaches server access_token on allowed rest/v1/* and sets HttpOnly on refreshed cookie
  const origFetch = globalThis.fetch;
  let capturedAuthHeader = null;
  globalThis.fetch = async (_url, init) => {
    capturedAuthHeader = init.headers.get('Authorization');
    return new Response(JSON.stringify([{ id: 'r1' }]), {
      status: 200,
      headers: { 'content-type': 'application/json', 'set-cookie': 'upstream=ignored' },
    });
  };
  try {
    const okRes = await proxyGET(
      new NextRequest('https://app.example.com/api/supabase/rest/v1/rides?select=id', {
        method: 'GET',
        headers: { host: 'app.example.com' },
      }),
      { params: Promise.resolve({ path: ['rest', 'v1', 'rides'] }) }
    );
    assert.equal(okRes.status, 200);
    assert.equal(capturedAuthHeader, 'Bearer server-jwt-123');
    const proxyCookie = okRes.headers.get('set-cookie') || '';
    assert.match(proxyCookie, /HttpOnly/i);
    assert.doesNotMatch(proxyCookie, /upstream=ignored/);
  } finally {
    globalThis.fetch = origFetch;
  }

  console.log('UNIT PASS [HttpOnly cookie-options, logout, CSRF & Supabase BFF proxy]');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
