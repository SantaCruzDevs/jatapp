import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');

// 1. Verificar ausencia total de consumidores de confirm_ride_fare_atomic / confirmRideFare en app, lib, components
for (const dir of ['app', 'lib', 'components']) {
  const fullDir = path.join(APP_DIR, dir);
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (/\.(ts|tsx|js|mjs)$/.test(entry.name)) {
        const txt = fs.readFileSync(p, 'utf8');
        assert.equal(txt.includes('confirm_ride_fare_atomic'), false, `confirm_ride_fare_atomic still referenced in ${p}`);
        assert.equal(txt.includes('confirmRideFare'), false, `confirmRideFare still referenced in ${p}`);
      }
    }
  };
  walk(fullDir);
}

// 2. Verificar contratos de quote-response/route.ts
const quoteRespSrc = fs.readFileSync(
  path.join(APP_DIR, 'app', 'api', 'company', 'rides', '[id]', 'quote-response', 'route.ts'),
  'utf8'
);
assert.ok(quoteRespSrc.includes('requireActiveApiUser'));
assert.ok(quoteRespSrc.includes('assertPasswordChangeNotRequired'));
assert.ok(quoteRespSrc.includes("activeCheck.ctx.role !== 'CLIENT_USER'"));
assert.ok(quoteRespSrc.includes('getUserScopedSupabaseClient'));
assert.ok(quoteRespSrc.includes("respond_corporate_ride_quote_atomic"));
assert.ok(!quoteRespSrc.includes('service_role') || quoteRespSrc.includes('Never uses service_role'));
assert.ok(quoteRespSrc.includes('410'));
assert.ok(quoteRespSrc.includes('409'));
assert.ok(quoteRespSrc.includes('404'));
assert.ok(quoteRespSrc.includes('403'));
assert.ok(quoteRespSrc.includes("private, no-store"));

// 3. Verificar contratos de active-sync/route.ts
const activeSyncSrc = fs.readFileSync(
  path.join(APP_DIR, 'app', 'api', 'company', 'rides', 'active-sync', 'route.ts'),
  'utf8'
);
assert.ok(activeSyncSrc.includes('requireActiveApiUser'));
assert.ok(activeSyncSrc.includes('assertPasswordChangeNotRequired'));
assert.ok(activeSyncSrc.includes("activeCheck.ctx.role !== 'CLIENT_USER'"));
assert.ok(activeSyncSrc.includes('getUserScopedSupabaseClient'));
assert.ok(activeSyncSrc.includes('get_corporate_active_rides_sync'));
assert.ok(!activeSyncSrc.includes('getCorporatePortalContext') || activeSyncSrc.includes('Skips getCorporatePortalContext'));
assert.ok(activeSyncSrc.includes("private, no-store"));
assert.ok(activeSyncSrc.includes('304'));

// 4. Verificar Kanban operations/page.tsx y CompanyRidesList.tsx
const opsSrc = fs.readFileSync(path.join(APP_DIR, 'app', '(dashboard)', 'operations', 'page.tsx'), 'utf8');
assert.ok(opsSrc.includes('quoteRideFare'));
assert.ok(opsSrc.includes("ride.fare_status !== 'confirmed'"));
assert.ok(opsSrc.includes("'quoted'"));
assert.ok(opsSrc.includes("'expired'"));

const listSrc = fs.readFileSync(path.join(APP_DIR, 'components', 'corporate', 'CompanyRidesList.tsx'), 'utf8');
assert.ok(listSrc.includes('/quote-response'));
assert.ok(listSrc.includes("'ACCEPT'"));
assert.ok(listSrc.includes("'REJECT'"));

console.log('F08_B4B_WEBAPP_CONTRACTS_PASS');
