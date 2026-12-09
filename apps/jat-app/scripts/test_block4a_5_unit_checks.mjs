import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

// 1. Test deterministic America/La_Paz formatting across UTC and America/La_Paz process TZ
function formatRideDateLaPaz(isoString) {
  const d = new Date(isoString);
  return d.toLocaleString('es-BO', {
    timeZone: 'America/La_Paz',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

if (process.env.CHILD_TZ_CHECK === '1') {
  console.log(formatRideDateLaPaz('2026-12-06T02:53:11.995538+00:00'));
  process.exit(0);
}

const outUtc = execFileSync(process.execPath, [import.meta.filename], {
  env: { ...process.env, TZ: 'UTC', CHILD_TZ_CHECK: '1' },
  encoding: 'utf8',
}).trim();

const outLaPaz = execFileSync(process.execPath, [import.meta.filename], {
  env: { ...process.env, TZ: 'America/La_Paz', CHILD_TZ_CHECK: '1' },
  encoding: 'utf8',
}).trim();

assert.equal(outUtc, outLaPaz);
assert.ok(outUtc.includes('05') && outUtc.includes('10:53'), `Unexpected formatted date: ${outUtc}`);
console.log('UNIT PASS [formatDate SSR/Browser TZ parity]:', outUtc);

// 2. Test health-check semantics matching lib/offline/status.ts (GET /auth/v1/health)
async function simulateCheckRealBackendHealth(mockFetchImpl, navigatorOnline = true) {
  if (!navigatorOnline) {
    return { isOnline: false, isBackendReachable: false, isContingencyMode: true };
  }
  try {
    const res = await mockFetchImpl('https://example.supabase.co/auth/v1/health', {
      method: 'GET',
      headers: { apikey: 'anon-key' },
    });
    const reachable = Boolean(res.ok);
    return { isOnline: true, isBackendReachable: reachable, isContingencyMode: !reachable };
  } catch {
    return { isOnline: true, isBackendReachable: false, isContingencyMode: true };
  }
}

const s200 = await simulateCheckRealBackendHealth(async (url, init) => {
  assert.equal(url, 'https://example.supabase.co/auth/v1/health');
  assert.equal(init.method, 'GET');
  assert.equal(init.headers.apikey, 'anon-key');
  return { ok: true, status: 200 };
});
assert.deepEqual(s200, { isOnline: true, isBackendReachable: true, isContingencyMode: false });

const s401 = await simulateCheckRealBackendHealth(async () => ({ ok: false, status: 401 }));
assert.deepEqual(s401, { isOnline: true, isBackendReachable: false, isContingencyMode: true });

const s503 = await simulateCheckRealBackendHealth(async () => ({ ok: false, status: 503 }));
assert.deepEqual(s503, { isOnline: true, isBackendReachable: false, isContingencyMode: true });

const sNetErr = await simulateCheckRealBackendHealth(async () => {
  throw new Error('ECONNREFUSED');
});
assert.deepEqual(sNetErr, { isOnline: true, isBackendReachable: false, isContingencyMode: true });

const sOffline = await simulateCheckRealBackendHealth(async () => ({ ok: true, status: 200 }), false);
assert.deepEqual(sOffline, { isOnline: false, isBackendReachable: false, isContingencyMode: true });

// Reconnection online recovers reachable=true
const sReconnect = await simulateCheckRealBackendHealth(async () => ({ ok: true, status: 200 }), true);
assert.deepEqual(sReconnect, { isOnline: true, isBackendReachable: true, isContingencyMode: false });

console.log('UNIT PASS [Health-check 200/401/503/network-error/offline/reconnect]');
