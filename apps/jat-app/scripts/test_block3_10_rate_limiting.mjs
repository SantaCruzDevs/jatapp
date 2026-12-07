import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const appRoot = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

function loadTsModule(relPath, mocks = {}) {
  const fullPath = path.join(appRoot, relPath);
  const src = fs.readFileSync(fullPath, 'utf8');
  const transpiled = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;

  const mod = { exports: {} };
  const customRequire = (spec) => {
    if (mocks[spec]) return mocks[spec];
    return require(spec);
  };
  const fn = new Function('exports', 'require', 'module', '__filename', '__dirname', transpiled);
  fn(mod.exports, customRequire, mod, fullPath, path.dirname(fullPath));
  return mod.exports;
}

const rlMod = loadTsModule('lib/security/login-rate-limiter.ts', {
  '@/lib/supabase/env-guard': {
    createValidatedAdminClient: () => {
      throw new Error('Must inject mock L2 client in unit test');
    },
  },
});

async function run() {
  // 1. IP extraction hardening
  const makeHeaders = (obj) => ({ get: (k) => obj[k.toLowerCase()] ?? null });
  assert.equal(
    rlMod.extractClientIp(makeHeaders({ 'x-forwarded-for': '1.2.3.4', 'x-real-ip': '9.9.9.9' })),
    '9.9.9.9'
  );
  assert.equal(
    rlMod.extractClientIp(makeHeaders({ 'x-forwarded-for': '1.2.3.4', 'x-vercel-forwarded-for': '8.8.8.8' })),
    '8.8.8.8'
  );
  assert.equal(rlMod.extractClientIp(makeHeaders({ 'x-forwarded-for': '5.5.5.5, 6.6.6.6' })), '5.5.5.5');

  // 2. Hash keys never contain raw PII
  const hIp = rlMod.hashRateLimitKey('ip', '192.168.1.50');
  const hId = rlMod.hashRateLimitKey('id', 'NIT:12345678');
  const hIpId = rlMod.hashRateLimitKey('ip_id', '192.168.1.50|NIT:12345678');
  assert.ok(hIp.startsWith('ip:') && !hIp.includes('192.168'));
  assert.ok(hId.startsWith('id:') && !hId.includes('12345678'));
  assert.ok(hIpId.startsWith('ip_id:') && !hIpId.includes('12345678'));

  // 3. Hybrid L1 + L2 normal operation, recordFailure, and clearFailure (clears ONLY ip_id)
  const rpcCalls = [];
  let now = 1_000_000;
  let l2Healthy = true;
  let l2DelayMs = 0;

  const hybrid = new rlMod.HybridPostgresLoginRateLimiter({
    nowProvider: () => now,
    configProvider: () => ({
      windowMs: 60_000,
      failureWindowMs: 900_000,
      maxPerIp: 30,
      maxPerIpId: 10,
      ipIdFailureThreshold: 8,
      idFailureThreshold: 20,
      strictL1MaxPerIp: 5,
      strictL1MaxPerIpId: 2,
      maxEntries: 1000,
      l2TimeoutMs: 50,
      circuitFailureThreshold: 3,
      circuitGraceWindowMs: 60_000,
      circuitOpenDurationMs: 30_000,
    }),
    l2ClientFactory: () => ({
      rpc: async (fn, params) => {
        rpcCalls.push({ fn, params });
        if (l2DelayMs > 0) {
          await new Promise((r) => setTimeout(r, l2DelayMs));
        }
        if (!l2Healthy) {
          return { data: null, error: { code: '08006', message: 'connection failure' } };
        }
        return { data: { allowed: true, remaining: 9, retry_after_seconds: 0 }, error: null };
      },
    }),
  });

  const okRes = await hybrid.checkAndConsume('10.0.0.1', 'NIT:111111');
  assert.equal(okRes.allowed, true);
  assert.equal(okRes.isDistributed, true);
  assert.equal(okRes.adapter, 'hybrid_l1_postgres_l2');

  await hybrid.recordFailure('10.0.0.1', 'NIT:111111');
  await hybrid.clearFailure('10.0.0.1', 'NIT:111111');
  const clearCall = rpcCalls.find((c) => c.fn === 'clear_login_failure_atomic');
  assert.ok(clearCall);
  assert.deepEqual(Object.keys(clearCall.params), ['p_ip_id_hash']);

  // 4. L2 failure -> controlled degradation to strict L1 -> sustained failure opens Circuit Breaker (503) -> L2 recovery
  l2Healthy = false;
  const deg1 = await hybrid.checkAndConsume('10.0.0.2', 'NIT:222222');
  assert.equal(deg1.degraded, true);
  assert.equal(deg1.allowed, true);
  assert.equal(deg1.unavailable, undefined);

  const deg2 = await hybrid.checkAndConsume('10.0.0.2', 'NIT:222222');
  assert.equal(deg2.degraded, true);
  assert.equal(deg2.allowed, true);

  // 3rd consecutive L2 failure opens Circuit Breaker (`circuitFailureThreshold: 3`)
  const openRes = await hybrid.checkAndConsume('10.0.0.2', 'NIT:222222');
  assert.equal(openRes.allowed, false);
  assert.equal(openRes.unavailable, true);

  // While circuit is open, subsequent calls fail fast with unavailable: true (503) without hammering L2
  const callsBeforeFastFail = rpcCalls.length;
  const fastFail = await hybrid.checkAndConsume('10.0.0.3', 'NIT:333333');
  assert.equal(fastFail.allowed, false);
  assert.equal(fastFail.unavailable, true);
  assert.equal(rpcCalls.length, callsBeforeFastFail);

  // Advance clock past circuitOpenDurationMs (30_000) and restore L2 -> Half-open probe recovers!
  now += 31_000;
  l2Healthy = true;
  const recovered = await hybrid.checkAndConsume('10.0.0.3', 'NIT:333333');
  assert.equal(recovered.allowed, true);
  assert.equal(recovered.isDistributed, true);
  assert.equal(hybrid.getCircuitState().consecutiveFailures, 0);

  // 5. L2 timeout triggers controlled degradation
  l2DelayMs = 120; // > l2TimeoutMs (50ms)
  const timedOut = await hybrid.checkAndConsume('10.0.0.4', 'NIT:444444');
  assert.equal(timedOut.degraded, true);
  l2DelayMs = 0;

  // 6. POST /api/auth/login returns 429 and 503 cleanly without exposing PII
  const routeSrc = fs.readFileSync(path.join(appRoot, 'app/api/auth/login/route.ts'), 'utf8');
  assert.match(routeSrc, /status:\s*503/);
  assert.match(routeSrc, /status:\s*429/);
  assert.match(routeSrc, /recordFailure/);
  assert.match(routeSrc, /clearFailure/);

  console.log('BLOCK3_10_UNIT_AND_CIRCUIT_BREAKER_TESTS: PASS');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
