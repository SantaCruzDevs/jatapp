import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');
const COMPANY_APP_DIR = path.join(APP_DIR, 'app', '(company)');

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

const companyUsersClientPath = path.join(COMPANY_APP_DIR, 'company', 'users', 'CompanyUsersClient.tsx');
const companyUsersPagePath = path.join(COMPANY_APP_DIR, 'company', 'users', 'page.tsx');
const companyAccountPagePath = path.join(COMPANY_APP_DIR, 'company', 'account', 'page.tsx');
const companyRidesPagePath = path.join(COMPANY_APP_DIR, 'company', 'rides', 'page.tsx');
const companyTicketsPagePath = path.join(COMPANY_APP_DIR, 'company', 'tickets', 'page.tsx');

const clientSrc = fs.readFileSync(companyUsersClientPath, 'utf8');
const usersPageSrc = fs.readFileSync(companyUsersPagePath, 'utf8');
const accountPageSrc = fs.readFileSync(companyAccountPagePath, 'utf8');
const ridesPageSrc = fs.readFileSync(companyRidesPagePath, 'utf8');
const ticketsPageSrc = fs.readFileSync(companyTicketsPagePath, 'utf8');

// 1. Centralized labels usage
assert.equal(clientSrc.includes("from '@/lib/i18n/corporate-labels'"), true, 'CompanyUsersClient must import corporate-labels');
assert.equal(clientSrc.includes('getCorporateRoleLabel('), true);
assert.equal(clientSrc.includes('getInvitationStatusLabel('), true);
assert.equal(clientSrc.includes('getAccountStatusLabel('), true);
assert.equal(usersPageSrc.includes("from '@/lib/i18n/corporate-labels'"), true, 'users/page.tsx must import corporate-labels');
assert.equal(usersPageSrc.includes('getCorporateRoleLabel('), true);
assert.equal(accountPageSrc.includes("from '@/lib/i18n/corporate-labels'"), true, 'account/page.tsx must import corporate-labels');
assert.equal(accountPageSrc.includes('getPlatformRoleLabel('), true);
assert.equal(accountPageSrc.includes('getCorporateRoleLabel('), true);

// 2. REQUESTER-only edit modal & protections
assert.equal(clientSrc.includes("m.corporate_role === 'REQUESTER'"), true, 'Edit button must be restricted to REQUESTER');
assert.equal(clientSrc.includes('Editar'), true);
assert.equal(clientSrc.includes("if (member.corporate_role !== 'REQUESTER') return;"), true, 'openEditModal must guard against non-REQUESTER');
assert.equal(clientSrc.includes('readOnly'), true, 'Email field in edit modal must be readOnly');
assert.equal(clientSrc.includes('disabled'), true, 'Email field in edit modal must be disabled');
assert.equal(clientSrc.includes('editFullName'), true);
assert.equal(clientSrc.includes('editPhone'), true);
assert.equal(clientSrc.includes('editBranchIds'), true);
assert.equal(clientSrc.includes('editIsActive'), true);
assert.equal(clientSrc.includes('editReason'), true);
assert.equal(clientSrc.includes('confirmingSave'), true, 'Edit modal must have a confirmation step');
assert.equal(clientSrc.includes('if (savingEdit) return;'), true, 'Edit modal must prevent double submit');
assert.equal(clientSrc.includes('fetch(`/api/company/users/${editingMember.id}`'), true);
assert.equal(clientSrc.includes("method: 'PATCH'"), true);
assert.equal(clientSrc.includes('await refreshList()'), true);

// 3. Expanded invitation form (optional name & phone, multi-branch, 72h TTL)
assert.equal(clientSrc.includes('invitedFullName'), true);
assert.equal(clientSrc.includes('invitedPhone'), true);
assert.equal(clientSrc.includes('invited_full_name:'), true);
assert.equal(clientSrc.includes('invited_phone:'), true);
assert.equal(clientSrc.includes('branch_ids:'), true);
assert.equal(clientSrc.includes('72 horas'), true, '72h TTL text must be preserved');
assert.equal(clientSrc.includes('Matriz'), true, 'Must distinguish Matriz vs Sucursal');
assert.equal(clientSrc.includes('Sucursal'), true, 'Must distinguish Matriz vs Sucursal');

// 4. REQUESTER server-side redirect on /company/users
assert.equal(usersPageSrc.includes("redirect('/company/account')"), true, '/company/users must redirect non-PRIMARY_ADMIN to /company/account');

// 5. No visible technical terms across all app/(company)/ files
const forbiddenVisiblePatterns = [
  { label: '(PRIMARY_ADMIN)', regex: /\(PRIMARY_ADMIN\)/ },
  { label: '(REQUESTER)', regex: /\(REQUESTER\)/ },
  { label: '(CLIENT_USER)', regex: /\(CLIENT_USER\)/ },
  { label: 'Aislamiento RLS', regex: /Aislamiento RLS/i },
  { label: 'Seguridad RLS', regex: /Seguridad RLS/i },
  { label: 'corporate_tickets_select_policy', regex: /corporate_tickets_select_policy/ },
  { label: 'Raw JSX >PRIMARY_ADMIN<', regex: />\s*PRIMARY_ADMIN\s*</ },
  { label: 'Raw JSX >REQUESTER<', regex: />\s*REQUESTER\s*</ },
  { label: 'Raw JSX >CLIENT_USER<', regex: />\s*CLIENT_USER\s*</ },
  { label: 'Raw JSX >PENDING<', regex: />\s*PENDING\s*</ },
  { label: 'Raw JSX >ACCEPTED<', regex: />\s*ACCEPTED\s*</ },
  { label: 'Raw JSX >REVOKED<', regex: />\s*REVOKED\s*</ },
  { label: 'Raw JSX >EXPIRED<', regex: />\s*EXPIRED\s*</ },
];

const companyFiles = walkTsFiles(COMPANY_APP_DIR);
assert.ok(companyFiles.length >= 6, 'Expected at least 6 files in app/(company)/');

for (const filePath of companyFiles) {
  const rel = path.relative(APP_DIR, filePath);
  const src = fs.readFileSync(filePath, 'utf8');
  for (const { label, regex } of forbiddenVisiblePatterns) {
    assert.equal(regex.test(src), false, `Found forbidden visible technical term "${label}" in ${rel}`);
  }
}

assert.equal(ridesPageSrc.includes('Historial Privado'), true);
assert.equal(ticketsPageSrc.includes('Seguridad y Privacidad'), true);
assert.equal(accountPageSrc.includes('Acceso Privado'), true);

console.log(`UNIT PASS [BLOCK 4E-3 UI contracts & zero visible technical terms across ${companyFiles.length} app/(company) files]`);
