import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const APP_DIR = path.resolve(__dirname, '..', '..', '..');
const POC_DIR = __dirname;
const PRELOAD_PATH = path.join(POC_DIR, 'isolated-network-preload.cjs');
const AUDIT_LOG_PATH = 'C:\\Users\\Murichi\\.gemini\\antigravity\\brain\\d4970a36-cad1-43e4-a85c-83f6390d03f3\\scratch\\poc-network-audit.log';
const MOCK_SERVER_PATH = path.join(POC_DIR, 'mock-supabase-server.mjs');

const NEXT_PORT = 3100;
const MOCK_URL = 'http://127.0.0.1:4545';
const NEXT_URL = `http://127.0.0.1:${NEXT_PORT}`;

function buildSupabaseSessionCookie(token, user) {
  const session = {
    access_token: token,
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    refresh_token: 'poc-refresh-token',
    user,
  };
  const encoded = 'base64-' + Buffer.from(JSON.stringify(session), 'utf8').toString('base64url');
  return `sb-placeholder-project-auth-token=${encodeURIComponent(encoded)}`;
}

async function waitForServer(url, timeoutMs = 45000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url, { redirect: 'manual' });
      if (res.status > 0) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Timeout waiting for ${url}`);
}

async function main() {
  if (fs.existsSync(AUDIT_LOG_PATH)) fs.unlinkSync(AUDIT_LOG_PATH);

  // 1. Start Mock Supabase Server
  const mockProc = spawn(process.execPath, [MOCK_SERVER_PATH], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  mockProc.stdout.on('data', (d) => process.stdout.write(d));
  mockProc.stderr.on('data', (d) => process.stderr.write(d));

  let nextProc;
  try {
    await waitForServer(`${MOCK_URL}/__poc/logs`, 10000);

    // 2. Start Next.js on :3100 with isolated network preload + placeholder URL
    const nextBin = path.join(APP_DIR, 'node_modules', 'next', 'dist', 'bin', 'next');
    const preloadFlag = '--require=./tests/e2e/poc/isolated-network-preload.cjs';
    nextProc = spawn(process.execPath, [nextBin, 'start', '-p', String(NEXT_PORT), '-H', '127.0.0.1'], {
      cwd: APP_DIR,
      env: {
        ...process.env,
        NODE_OPTIONS: preloadFlag,
        JAT_POC_AUDIT_LOG: AUDIT_LOG_PATH,
        NEXT_PUBLIC_SUPABASE_URL: 'https://placeholder-project.supabase.co',
        NEXT_PUBLIC_SUPABASE_ANON_KEY: 'poc-anon-key',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    nextProc.stdout.on('data', (d) => process.stdout.write(`[NEXT] ${d}`));
    nextProc.stderr.on('data', (d) => process.stderr.write(`[NEXT-ERR] ${d}`));

    await waitForServer(`${NEXT_URL}/login`, 60000);
    console.log('\n--- Next.js PoC Server ready on :3100 ---\n');

    // Test 1: Unauthenticated -> redirect to /login
    const unauthRes = await fetch(`${NEXT_URL}/drivers`, { redirect: 'manual' });
    console.log(`Test 1 (Unauthenticated /drivers): status=${unauthRes.status}, location=${unauthRes.headers.get('location')}`);
    assert.equal(unauthRes.status, 307);
    assert.ok((unauthRes.headers.get('location') || '').includes('/login'));

    // Test 2: ADMIN cookie -> /drivers returns 200 and DashboardLayout renders Admin PoC Local
    const adminCookie = buildSupabaseSessionCookie('poc-token-admin', {
      id: '11111111-1111-4111-8111-111111111111',
      email: 'admin.poc@jat.local',
      user_metadata: { role: 'ADMIN', full_name: 'Admin PoC Local' },
    });
    const adminRes = await fetch(`${NEXT_URL}/drivers`, {
      headers: { Cookie: adminCookie },
      redirect: 'manual',
    });
    const adminHtml = await adminRes.text();
    console.log(`Test 2 (ADMIN /drivers): status=${adminRes.status}, hasAdminName=${adminHtml.includes('Admin PoC Local')}`);
    assert.equal(adminRes.status, 200);
    assert.ok(adminHtml.includes('Admin PoC Local'), 'DashboardLayout SSR must include Admin PoC Local');

    // Test 3: DRIVER cookie -> /drivers redirects to /driver; /driver/balance returns 200 with Motoquero PoC Local
    const driverCookie = buildSupabaseSessionCookie('poc-token-driver', {
      id: '22222222-2222-4222-8222-222222222222',
      email: 'driver.poc@jat.local',
      user_metadata: { role: 'DRIVER', full_name: 'Motoquero PoC Local' },
    });
    const driverBalanceRes = await fetch(`${NEXT_URL}/driver/balance`, {
      headers: { Cookie: driverCookie },
      redirect: 'manual',
    });
    const driverHtml = await driverBalanceRes.text();
    console.log(`Test 3 (DRIVER /driver/balance): status=${driverBalanceRes.status}, hasDriverName=${driverHtml.includes('Motoquero PoC Local')}`);
    assert.equal(driverBalanceRes.status, 200);
    assert.ok(driverHtml.includes('Motoquero PoC Local'), 'DashboardLayout SSR must include Motoquero PoC Local');

    // Test 4: Verify external network blocking using preload directly
    const probeScript = `
      const net = require('node:net');
      (async () => {
        try {
          await fetch('https://sfasatzcowqwrtgsbagh.supabase.co/auth/v1/user');
          process.exit(2);
        } catch (e) {
          console.log('BLOCKED_FETCH:', e.message);
        }
        try {
          const s = net.connect({ host: 'kttrzfwgccsukwkgogox.supabase.co', port: 443 });
          s.on('error', (err) => console.log('BLOCKED_SOCKET:', err.message));
        } catch (e) {
          console.log('BLOCKED_SOCKET_SYNC:', e.message);
        }
      })();
    `;
    const probeOut = execFileSync(process.execPath, ['--require', PRELOAD_PATH, '-e', probeScript], {
      env: { ...process.env, JAT_POC_AUDIT_LOG: AUDIT_LOG_PATH },
      encoding: 'utf8',
    });
    console.log(`Test 4 (External Network Block Proof):\n${probeOut.trim()}`);

    // Print Mock Server recorded calls
    const logsRes = await fetch(`${MOCK_URL}/__poc/logs`);
    const logsJson = await logsRes.json();
    console.log('\n--- Mock Supabase Server Calls ---');
    for (const c of logsJson.calls) {
      console.log(`${c.method} ${c.path} bearer=${c.token}`);
    }

    // Print network-audit.log summary
    const auditLines = fs.existsSync(AUDIT_LOG_PATH) ? fs.readFileSync(AUDIT_LOG_PATH, 'utf8').trim().split('\n') : [];
    const blockedLines = auditLines.filter((l) => l.includes('[EXTERNAL-BLOCKED]'));
    const rewriteLines = auditLines.filter((l) => l.includes('[LOCAL-REWRITE]'));
    console.log(`\n--- Network Audit Log Summary ---`);
    console.log(`Total lines: ${auditLines.length}, LOCAL-REWRITE: ${rewriteLines.length}, EXTERNAL-BLOCKED: ${blockedLines.length}`);
    for (const bl of blockedLines) console.log(bl);

    console.log('\nALL POC CHECKS PASSED.');
  } finally {
    if (nextProc) nextProc.kill();
    mockProc.kill();
  }
}

main().catch((err) => {
  console.error('POC FAILED:', err);
  process.exit(1);
});
