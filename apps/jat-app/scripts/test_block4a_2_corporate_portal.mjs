import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(process.cwd(), 'apps/jat-app');

function read(relPath) {
  return fs.readFileSync(path.join(root, relPath), 'utf8');
}

// 1. Prioridad 1: corporate-rides.ts & route.ts (no service_role, uses create_corporate_ride_atomic & RLS)
const corpRides = read('lib/services/corporate-rides.ts');
assert.equal(corpRides.includes('SUPABASE_SERVICE_ROLE_KEY'), false, 'corporate-rides.ts must not reference SUPABASE_SERVICE_ROLE_KEY');
assert.equal(corpRides.includes('createAdminClient'), false, 'corporate-rides.ts must not use createAdminClient');
assert.equal(corpRides.includes('getAdminClient'), false, 'corporate-rides.ts must not define getAdminClient');
assert.equal(corpRides.includes("rpc('create_corporate_ride_atomic'"), true, 'corporate-rides.ts must call create_corporate_ride_atomic');
assert.equal(corpRides.includes("corporateRole === 'LEGACY_SHARED'"), true, 'corporate-rides.ts must block LEGACY_SHARED');

const corpRidesRoute = read('app/api/company/rides/route.ts');
assert.equal(corpRidesRoute.includes('getCorporatePortalContext'), true, 'route.ts must resolve corporate context');
assert.equal(corpRidesRoute.includes('getCompanyRides(context.rootCompanyId)'), true, 'GET /api/company/rides must pass rootCompanyId');
console.log('TEST_P1_CORPORATE_RIDES=PASS');

// 2. Prioridad 2: tickets.ts (uses corporate_tickets_requester_v, no settlement_id)
const ticketsSrc = read('lib/services/tickets.ts');
assert.equal(ticketsSrc.includes(".from('corporate_tickets')"), false, 'tickets.ts must not query corporate_tickets directly');
assert.equal(ticketsSrc.includes(".from('corporate_tickets_requester_v')"), true, 'tickets.ts must query corporate_tickets_requester_v');
const ticketsNoComments = ticketsSrc.replace(/\/\/.*$/gm, '');
assert.equal(ticketsNoComments.includes('settlement_id'), false, 'tickets.ts must not reference settlement_id in code');
console.log('TEST_P2_TICKETS=PASS');

// 3. Prioridad 3: company-account.ts & company/account/page.tsx (D-048 PRIMARY_ADMIN guard)
const accountSvc = read('lib/services/company-account.ts');
assert.equal(accountSvc.includes('assertFinancialAccountAccess'), true, 'company-account.ts must enforce assertFinancialAccountAccess');
assert.equal(accountSvc.includes("membership.corporate_role !== 'PRIMARY_ADMIN'"), true, 'company-account.ts must restrict financial data to PRIMARY_ADMIN');
const accountPage = read('app/(company)/company/account/page.tsx');
assert.equal(accountPage.includes("corporate_role === 'LEGACY_SHARED'"), true, 'company/account/page.tsx must block LEGACY_SHARED');
assert.equal(accountPage.includes('isPrimaryAdmin'), true, 'company/account/page.tsx must gate /company/users link to PRIMARY_ADMIN');
console.log('TEST_P3_COMPANY_ACCOUNT=PASS');

// 4. Prioridad 4: company/users & H-35 invitation flow (#token= + HttpOnly cookie)
const usersPage = read('app/(company)/company/users/page.tsx');
assert.equal(usersPage.includes("linkData.corporate_role !== 'PRIMARY_ADMIN'"), true, 'company/users/page.tsx must restrict access to PRIMARY_ADMIN');
const invApi = read('app/api/auth/invitation-session/route.ts');
assert.equal(invApi.includes('httpOnly: true'), true, 'invitation-session API must set httpOnly cookie');
const invPage = read('app/auth/accept-invitation/page.tsx');
assert.equal(invPage.includes('window.location.hash'), true, 'accept-invitation must read fragment #token=');
assert.equal(invPage.includes('window.history.replaceState'), true, 'accept-invitation must strip fragment from URL');
console.log('TEST_P4_USERS_AND_INVITATIONS=PASS');

// 5. Prioridad 5: offline-sync.ts & offline/db.ts (V20 25-arg RPC)
const offlineSync = read('lib/services/offline-sync.ts');
for (const param of ['p_operation_id', 'p_device_id', 'p_local_seq', 'p_expected_revision', 'p_idempotency_key']) {
  assert.equal(offlineSync.includes(param), true, `offline-sync.ts must pass ${param}`);
}
const offlineDb = read('lib/offline/db.ts');
assert.equal(offlineDb.includes('getOrCreateOfflineDeviceId'), true, 'offline/db.ts must export getOrCreateOfflineDeviceId');
assert.equal(offlineDb.includes('getNextLocalSeq'), true, 'offline/db.ts must export getNextLocalSeq');
console.log('TEST_P5_OFFLINE_V20=PASS');

console.log('ALL_BLOCK4A_2_CORPORATE_PORTAL_CHECKS=PASS');
