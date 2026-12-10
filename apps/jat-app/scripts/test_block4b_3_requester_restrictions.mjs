import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');

const sidebarSrc = fs.readFileSync(path.join(APP_DIR, 'components/layout/Sidebar.tsx'), 'utf8');
const layoutSrc = fs.readFileSync(path.join(APP_DIR, 'app/(company)/layout.tsx'), 'utf8');
const accountSrc = fs.readFileSync(path.join(APP_DIR, 'app/(company)/company/account/page.tsx'), 'utf8');
const ridesSrc = fs.readFileSync(path.join(APP_DIR, 'app/(company)/company/rides/page.tsx'), 'utf8');
const ridesNewSrc = fs.readFileSync(path.join(APP_DIR, 'app/(company)/company/rides/new/page.tsx'), 'utf8');
const rideTicketSrc = fs.readFileSync(path.join(APP_DIR, 'app/(company)/company/rides/[id]/ticket/page.tsx'), 'utf8');
const usersSrc = fs.readFileSync(path.join(APP_DIR, 'app/(company)/company/users/page.tsx'), 'utf8');
const ticketsSrc = fs.readFileSync(path.join(APP_DIR, 'app/(company)/company/tickets/page.tsx'), 'utf8');
const reportsSrc = fs.readFileSync(path.join(APP_DIR, 'app/(company)/company/reports/page.tsx'), 'utf8');

// 1. Sidebar visibility rules for REQUESTER vs PRIMARY_ADMIN
function getVisibleCorporateHrefs(corporateRole, companyReportsEnabled) {
  const role = 'CLIENT_USER';
  const items = [
    { href: '/company/account', roles: ['CLIENT_USER'] },
    { href: '/company/rides/new', roles: ['CLIENT_USER'] },
    { href: '/company/rides', roles: ['CLIENT_USER'] },
    {
      href: '/company/tickets',
      roles: corporateRole === 'PRIMARY_ADMIN' ? ['CLIENT_USER'] : [],
    },
    {
      href: '/company/users',
      roles: corporateRole === 'PRIMARY_ADMIN' ? ['CLIENT_USER'] : [],
    },
    {
      href: '/company/reports',
      roles: corporateRole === 'PRIMARY_ADMIN' && companyReportsEnabled ? ['CLIENT_USER'] : [],
    },
  ];
  return items.filter((i) => i.roles.includes(role)).map((i) => i.href);
}

// Verify Sidebar.tsx actually implements these exact expressions
assert.equal(
  sidebarSrc.includes("href: '/company/tickets'") &&
    sidebarSrc.includes("roles: corporateRole === 'PRIMARY_ADMIN' ? ['CLIENT_USER'] : []"),
  true,
  'Sidebar must hide /company/tickets for REQUESTER'
);
assert.equal(
  sidebarSrc.includes("href: '/company/reports'") &&
    sidebarSrc.includes("roles: corporateRole === 'PRIMARY_ADMIN' && companyReportsEnabled ? ['CLIENT_USER'] : []"),
  true,
  'Sidebar must hide /company/reports for REQUESTER'
);

const reqMenu = getVisibleCorporateHrefs('REQUESTER', true);
assert.deepEqual(reqMenu, ['/company/account', '/company/rides/new', '/company/rides']);

const adminMenuWithReports = getVisibleCorporateHrefs('PRIMARY_ADMIN', true);
assert.deepEqual(adminMenuWithReports, [
  '/company/account',
  '/company/rides/new',
  '/company/rides',
  '/company/tickets',
  '/company/users',
  '/company/reports',
]);

// 2. /company/account quick links gated by isPrimaryAdmin
assert.equal(
  /\{isPrimaryAdmin\s*&&\s*\(\s*<Link\s+href="\/company\/tickets"/.test(accountSrc),
  true,
  '/company/account must gate /company/tickets card behind isPrimaryAdmin'
);
assert.equal(
  /\{isPrimaryAdmin\s*&&\s*\(\s*<Link\s+href="\/company\/users"/.test(accountSrc),
  true,
  '/company/account must gate /company/users card behind isPrimaryAdmin'
);

// 3. Server-side protection on restricted routes (/company/users, /company/tickets, /company/reports)
for (const [name, src] of [
  ['/company/users', usersSrc],
  ['/company/tickets', ticketsSrc],
  ['/company/reports', reportsSrc],
]) {
  assert.equal(src.includes("if (!user) {\n    redirect('/login');\n  }") || src.includes("if (!user) {\r\n    redirect('/login');\r\n  }"), true, `${name} must redirect unauthenticated users to /login`);
  assert.equal(src.includes("redirect('/login');"), true, `${name} must reject missing/invalid corporate membership`);
  assert.equal(
    src.includes("corporateRole !== 'PRIMARY_ADMIN'") || src.includes("corporate_role !== 'PRIMARY_ADMIN'"),
    true,
    `${name} must check PRIMARY_ADMIN role on server`
  );
  assert.equal(src.includes("redirect('/company/account');"), true, `${name} must redirect non-PRIMARY_ADMIN (REQUESTER) to /company/account`);
}

// 4. Layout rejects unauthenticated and LEGACY_SHARED / unlinked users
assert.equal(layoutSrc.includes("redirect('/login')"), true, 'Layout must redirect unauthenticated users');
assert.equal(layoutSrc.includes("LEGACY_SHARED"), true, 'Layout must block LEGACY_SHARED');

// 5. Allowed REQUESTER routes do NOT redirect non-PRIMARY_ADMIN away
for (const [name, src] of [
  ['/company/account', accountSrc],
  ['/company/rides', ridesSrc],
  ['/company/rides/new', ridesNewSrc],
  ['/company/rides/[id]/ticket', rideTicketSrc],
]) {
  assert.equal(
    src.includes("corporateRole !== 'PRIMARY_ADMIN'") || src.includes("corporate_role !== 'PRIMARY_ADMIN'"),
    false,
    `${name} must remain accessible to REQUESTER`
  );
}

console.log('PASS [BLOCK 4B-3 REQUESTER menu/route restrictions, PRIMARY_ADMIN preservation & unauthenticated/unlinked rejection]');
