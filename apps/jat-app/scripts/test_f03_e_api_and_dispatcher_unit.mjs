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
const deviceTokensSrc = fs.readFileSync(path.join(APP_DIR, 'app/api/mobile/device-tokens/route.ts'), 'utf8');
assert.match(deviceTokensSrc, /requireActiveApiUser\('api\/mobile\/device-tokens:POST', req\)/);
assert.match(deviceTokensSrc, /requireActiveApiUser\('api\/mobile\/device-tokens:DELETE', req\)/);
assert.match(deviceTokensSrc, /auth\.ctx\.role !== 'DRIVER'/);
assert.match(deviceTokensSrc, /normalizedPlatform !== 'android'/);
assert.match(deviceTokensSrc, /register_device_token_atomic/);
assert.match(deviceTokensSrc, /deactivate_device_token_atomic/);

const flushSrc = fs.readFileSync(path.join(APP_DIR, 'app/api/notifications/flush/route.ts'), 'utf8');
assert.match(flushSrc, /isSameOriginRequest\(req\)/);
assert.match(flushSrc, /CENTRAL_ROLES = new Set\(\['SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR'\]\)/);
assert.match(flushSrc, /FLUSH_COOLDOWN_MS = 2000/);
assert.match(flushSrc, /Math\.min\(Math\.floor\(requested\), 25\)/);

const cronSrc = fs.readFileSync(path.join(APP_DIR, 'app/api/cron/notifications-dispatch/route.ts'), 'utf8');
assert.match(cronSrc, /isValidCronSecret\(authHeader, cronSecret\)/);
assert.match(cronSrc, /createValidatedAdminClient/);

const vercelJson = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'vercel.json'), 'utf8'));
assert.ok(Array.isArray(vercelJson.crons) && vercelJson.crons.some((c) => c.path === '/api/cron/notifications-dispatch' && c.schedule === '0 4 * * *'));

const authSrc = fs.readFileSync(path.join(APP_DIR, 'lib/auth/require-active-user.ts'), 'utf8');
assert.match(authSrc, /hasBearer = \/\^Bearer\\s\+\/i\.test\(authHeader\)/);
assert.match(authSrc, /supabaseAdmin\.auth\.getUser\(bearerToken\)/);

console.log('UNIT PASS [Bloque E API route & D-055 Dual Transport source contracts]');

// 2. Compile & unit test require-active-user helpers + fcm-dispatcher
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jat-f03e-'));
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
    files: [
      path.join(APP_DIR, 'lib/auth/require-active-user.ts'),
      path.join(APP_DIR, 'lib/supabase/cookie-options.ts'),
      path.join(APP_DIR, 'lib/services/fcm-dispatcher.ts'),
    ],
  }));

  execFileSync(
    process.platform === 'win32' ? 'npx.cmd' : 'npx',
    ['tsc', '-p', tsconfigTmp],
    { cwd: APP_DIR, stdio: 'pipe', shell: process.platform === 'win32' }
  );

  // Stub '@/...' path resolution for compiled CJS
  const Module = require('node:module');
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

  const { decodeJwtIatSeconds, isTokenIssuedBeforeCutoff } = require(path.join(tmpDir, 'dist/lib/auth/require-active-user.js'));
  const { isSameOriginRequest } = require(path.join(tmpDir, 'dist/lib/supabase/cookie-options.js'));
  const { dispatchNotificationOutboxBatch, isFirebaseAdminConfigured, isValidCronSecret } = require(path.join(tmpDir, 'dist/lib/services/fcm-dispatcher.js'));

  // Test CRON_SECRET timingSafeEqual helper
  assert.equal(isValidCronSecret('Bearer super-secret-123', 'super-secret-123'), true);
  assert.equal(isValidCronSecret('Bearer super-secret-999', 'super-secret-123'), false);
  assert.equal(isValidCronSecret('Bearer short', 'super-secret-123'), false);
  assert.equal(isValidCronSecret(null, 'super-secret-123'), false);
  assert.equal(isValidCronSecret('Bearer super-secret-123', undefined), false);

  // Test CSRF isSameOriginRequest helper
  assert.equal(isSameOriginRequest(new Request('https://jatapp.vercel.app/api/notifications/flush', {
    method: 'POST',
    headers: { host: 'jatapp.vercel.app', origin: 'https://jatapp.vercel.app' },
  })), true);
  assert.equal(isSameOriginRequest(new Request('https://jatapp.vercel.app/api/notifications/flush', {
    method: 'POST',
    headers: { host: 'jatapp.vercel.app', origin: 'https://evil.example' },
  })), false);
  assert.equal(isSameOriginRequest(new Request('https://jatapp.vercel.app/api/notifications/flush', {
    method: 'POST',
    headers: { host: 'jatapp.vercel.app' },
  })), false);

  // Test JWT helpers
  const payloadB64 = Buffer.from(JSON.stringify({ sub: 'u1', iat: 1700000100 })).toString('base64url');
  const fakeJwt = `hdr.${payloadB64}.sig`;
  assert.equal(decodeJwtIatSeconds(fakeJwt), 1700000100);
  assert.equal(isTokenIssuedBeforeCutoff(1700000050, '2023-11-14T22:15:00.000Z'), true);
  assert.equal(isTokenIssuedBeforeCutoff(1700000200, '2023-11-14T22:15:00.000Z'), false);
  assert.equal(isTokenIssuedBeforeCutoff(null, '2023-11-14T22:15:00.000Z'), true);

  // Test unconfigured Firebase returns configured: false without claiming
  const prevProj = process.env.FIREBASE_PROJECT_ID;
  const prevEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const prevKey = process.env.FIREBASE_PRIVATE_KEY;
  const prevJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  delete process.env.FIREBASE_PROJECT_ID;
  delete process.env.FIREBASE_CLIENT_EMAIL;
  delete process.env.FIREBASE_PRIVATE_KEY;
  delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;

  assert.equal(isFirebaseAdminConfigured(), false);
  process.env.FIREBASE_PROJECT_ID = 'proj-test';
  process.env.FIREBASE_CLIENT_EMAIL = 'not-an-email';
  process.env.FIREBASE_PRIVATE_KEY = 'invalid-key';
  assert.equal(isFirebaseAdminConfigured(), false, 'Malformed Firebase credentials must be rejected');
  delete process.env.FIREBASE_PROJECT_ID;
  delete process.env.FIREBASE_CLIENT_EMAIL;
  delete process.env.FIREBASE_PRIVATE_KEY;
  let claimCalled = false;
  const unconfiguredRes = await dispatchNotificationOutboxBatch({
    rpc: async () => { claimCalled = true; return { data: [], error: null }; },
  });
  assert.equal(unconfiguredRes.configured, false);
  assert.equal(claimCalled, false, 'Must not claim outbox rows when Firebase is not configured');

  if (prevProj) process.env.FIREBASE_PROJECT_ID = prevProj;
  if (prevEmail) process.env.FIREBASE_CLIENT_EMAIL = prevEmail;
  if (prevKey) process.env.FIREBASE_PRIVATE_KEY = prevKey;
  if (prevJson) process.env.FIREBASE_SERVICE_ACCOUNT_JSON = prevJson;

  // Test dispatcher with mocked Supabase & mocked FCM (success, unregistered token, transient failure)
  const markCalls = [];
  const deactivatedIds = [];
  const sentMessages = [];

  const mockSupabase = {
    rpc: async (fn, args) => {
      if (fn === 'claim_notification_outbox_batch') {
        assert.ok(args.p_batch_size <= 25);
        return {
          data: [
            {
              id: 'ev-1',
              event_key: 'ride_assigned:r1:d1:100:1',
              target_profile_id: 'prof-1',
              event_type: 'RIDE_ASSIGNED',
              payload: { ride_id: 'r1', driver_id: 'd1' },
              attempt_count: 0,
              max_attempts: 5,
              lock_token: 'lock-1',
              created_at: new Date().toISOString(),
            },
            {
              id: 'ev-2',
              event_key: 'ride_cancelled:r2:d2:101:2',
              target_profile_id: 'prof-2',
              event_type: 'RIDE_CANCELLED',
              payload: { ride_id: 'r2', driver_id: 'd2' },
              attempt_count: 1,
              max_attempts: 5,
              lock_token: 'lock-1',
              created_at: new Date().toISOString(),
            },
          ],
          error: null,
        };
      }
      if (fn === 'mark_notification_outbox_result') {
        markCalls.push(args);
        return { data: { updated: true }, error: null };
      }
      throw new Error(`Unexpected RPC: ${fn}`);
    },
    from: (table) => {
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: (_col, val) => ({
              maybeSingle: async () => ({
                data: { id: val, is_active: true, token_valid_after: null },
                error: null,
              }),
            }),
          }),
        };
      }
      assert.equal(table, 'user_device_tokens');
      return {
        select: () => ({
          eq: (_col, val) => ({
            eq: async () => {
              if (val === 'prof-1') {
                return {
                  data: [
                    { id: 'tok-valid', fcm_token: 'fcm-valid-1' },
                    { id: 'tok-dead', fcm_token: 'fcm-dead-1' },
                  ],
                  error: null,
                };
              }
              return {
                data: [{ id: 'tok-fail', fcm_token: 'fcm-fail-1' }],
                error: null,
              };
            },
          }),
        }),
        update: () => ({
          eq: async (_col, id) => {
            deactivatedIds.push(id);
            return { error: null };
          },
        }),
      };
    },
  };

  const dispatchRes = await dispatchNotificationOutboxBatch(mockSupabase, {
    batchSize: 50,
    lockToken: 'lock-1',
    sendMessage: async (msg) => {
      if (msg.token === 'fcm-dead-1') {
        const err = new Error('Not registered');
        err.code = 'messaging/registration-token-not-registered';
        throw err;
      }
      if (msg.token === 'fcm-fail-1') {
        throw new Error('FCM 503 temporary');
      }
      sentMessages.push(msg);
    },
  });

  assert.equal(dispatchRes.ok, true);
  assert.equal(dispatchRes.claimed, 2);
  assert.equal(dispatchRes.sent, 1);
  assert.equal(dispatchRes.failed, 1);
  assert.equal(dispatchRes.deactivatedTokens, 1);
  assert.deepEqual(deactivatedIds, ['tok-dead']);
  assert.equal(sentMessages.length, 1);
  assert.equal(sentMessages[0].data.event_key, 'ride_assigned:r1:d1:100:1');
  assert.equal(markCalls[0].p_id, 'ev-1');
  assert.equal(markCalls[0].p_success, true);
  assert.equal(markCalls[1].p_id, 'ev-2');
  assert.equal(markCalls[1].p_success, false);

  console.log('UNIT PASS [Bloque E JWT helpers & FCM dispatcher mock tests]');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
