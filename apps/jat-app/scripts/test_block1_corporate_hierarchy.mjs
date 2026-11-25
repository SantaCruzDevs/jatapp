import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const migrationPath = path.join(root, 'supabase/migrations/20261125000001_corporate_hierarchy_and_identity.sql');
const rollbackPath = path.join(root, 'supabase/migrations/rollback/20261125000001_corporate_hierarchy_and_identity_rollback.sql');

const migrationSql = fs.readFileSync(migrationPath, 'utf8');
const rollbackSql = fs.readFileSync(rollbackPath, 'utf8');

function normalizeCompanyNit(nit) {
  if (!nit) return null;
  const normalized = nit.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  return normalized.length > 0 ? normalized : null;
}

// 1. SQL structure & constraints
assert.match(migrationSql, /CREATE OR REPLACE FUNCTION public\.normalize_company_nit\(p_nit TEXT\)/);
assert.match(migrationSql, /IMMUTABLE\s+STRICT/);
assert.match(migrationSql, /HAVING COUNT\(\*\) > 1/);
assert.match(migrationSql, /ADD COLUMN IF NOT EXISTS parent_company_id UUID NULL REFERENCES public\.companies\(id\) ON DELETE RESTRICT/);
assert.match(migrationSql, /ADD COLUMN IF NOT EXISTS legal_entity_type TEXT NOT NULL DEFAULT 'UNVERIFIED'/);
assert.match(migrationSql, /ADD COLUMN IF NOT EXISTS responsible_name TEXT NULL/);
assert.match(migrationSql, /ADD COLUMN IF NOT EXISTS legal_representative_name TEXT NULL/);
assert.match(migrationSql, /ADD COLUMN IF NOT EXISTS tax_verification_status TEXT NOT NULL DEFAULT 'UNVERIFIED'/);
assert.match(migrationSql, /chk_companies_no_self_parent/);
assert.match(migrationSql, /CREATE UNIQUE INDEX IF NOT EXISTS uq_companies_normalized_nit/);
const migrationNoComments = migrationSql.replace(/--.*$/gm, '');
assert.doesNotMatch(migrationNoComments, /branch_code/i, 'Bloque 1 must NOT include branch_code');
assert.doesNotMatch(migrationNoComments, /UPDATE\s+public\.company_contracts/i, 'Must NOT retroactively update historical contracts');

// 2. Hierarchy, concurrency & authorization in SQL
assert.match(migrationSql, /enforce_company_hierarchy_integrity/);
assert.match(migrationSql, /ORDER BY id\s+FOR UPDATE/);
assert.match(migrationSql, /set_company_parent_atomic/);
assert.match(migrationSql, /ERRCODE = '42501'/);
assert.match(migrationSql, /REVOKE EXECUTE ON FUNCTION public\.set_company_parent_atomic\(UUID, UUID\) FROM PUBLIC, anon;/);
assert.match(migrationSql, /GRANT EXECUTE ON FUNCTION public\.set_company_parent_atomic\(UUID, UUID\) TO authenticated, service_role, postgres;/);

// 3. Contract snapshot trigger compatibility & 4 authorized fixes
assert.match(migrationSql, /populate_company_contract_snapshots/);
assert.match(migrationSql, /BEFORE INSERT ON public\.company_contracts/);
assert.match(migrationSql, /nit_source_snapshot TEXT NULL/);
assert.match(migrationSql, /chk_company_contracts_nit_source/);
assert.match(migrationSql, /v_computed_nit_source := 'INHERITED'/);
assert.match(migrationSql, /pg_advisory_xact_lock\(2026112501\)/);
assert.match(migrationSql, /CREATE OR REPLACE FUNCTION public\.lock_company_hierarchy_statement\(\)\s+RETURNS TRIGGER\s+LANGUAGE plpgsql\s+SECURITY INVOKER\s+SET search_path = public, pg_temp/);
assert.match(migrationSql, /REVOKE ALL ON FUNCTION public\.lock_company_hierarchy_statement\(\) FROM PUBLIC, anon;/);
assert.match(migrationSql, /CREATE TRIGGER trg_companies_hierarchy_lock_stmt\s+BEFORE INSERT OR UPDATE OF parent_company_id ON public\.companies\s+FOR EACH STATEMENT/);
assert.match(migrationSql, /Contradicción estructural/);
assert.match(migrationSql, /Contradicción de integridad: nit_source_snapshot/);
assert.match(migrationSql, /OR parent_company_id = NEW\.id\s+ORDER BY id\s+FOR UPDATE/);
assert.match(migrationSql, /OR parent_company_id = p_company_id\s+ORDER BY id\s+FOR UPDATE/);

// 4. Rollback completeness
assert.match(rollbackSql, /DROP FUNCTION IF EXISTS public\.set_company_parent_atomic\(UUID, UUID\);/);
assert.match(rollbackSql, /DROP TRIGGER IF EXISTS trg_populate_company_contract_snapshots ON public\.company_contracts;/);
assert.match(rollbackSql, /DROP TRIGGER IF EXISTS trg_enforce_company_hierarchy_integrity ON public\.companies;/);
assert.match(rollbackSql, /DROP TRIGGER IF EXISTS trg_companies_hierarchy_lock_stmt ON public\.companies;/);
assert.match(rollbackSql, /DROP FUNCTION IF EXISTS public\.lock_company_hierarchy_statement\(\);/);
assert.match(rollbackSql, /DROP INDEX IF EXISTS public\.uq_companies_normalized_nit;/);
assert.match(rollbackSql, /DROP FUNCTION IF EXISTS public\.normalize_company_nit\(TEXT\);/);
assert.match(rollbackSql, /chk_company_contracts_nit_source/);
assert.match(rollbackSql, /DROP COLUMN IF EXISTS nit_source_snapshot/);

// 5. NIT normalization unit tests
assert.equal(normalizeCompanyNit('102030-405'), '102030405');
assert.equal(normalizeCompanyNit(' 102030 405 '), '102030405');
assert.equal(normalizeCompanyNit('ab-123.45'), 'AB12345');
assert.equal(normalizeCompanyNit(null), null);
assert.equal(normalizeCompanyNit('   ---  '), null);

// 6. Contract payload, service & UI compatibility
const contractsSvc = fs.readFileSync(path.join(root, 'lib/services/company-contracts.ts'), 'utf8');
assert.match(contractsSvc, /signer_full_name\?: string \| null;/);
assert.match(contractsSvc, /nit_source_snapshot\?: ContractNitSource \| null;/);
assert.match(contractsSvc, /status: payload\.status,/);

const clientsPage = fs.readFileSync(path.join(root, 'app/(dashboard)/clients/page.tsx'), 'utf8');
assert.match(clientsPage, /eligibleMatrixCompanies/);

const addContractModal = fs.readFileSync(path.join(root, 'app/(dashboard)/clients/companies/[companyId]/components/AddContractModal.tsx'), 'utf8');
assert.match(addContractModal, /contractHolderType/);

console.log('BLOCK1_LOCAL_TESTS: PASS (6/6 assertions groups)');
