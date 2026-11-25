import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const migPath = path.join(root, 'supabase/migrations/20261125000002_canonical_contracts_and_tariffs_resolution.sql');
const rbPath = path.join(root, 'supabase/migrations/rollback/20261125000002_canonical_contracts_and_tariffs_resolution_rollback.sql');

const migSql = fs.readFileSync(migPath, 'utf8');
const rbSql = fs.readFileSync(rbPath, 'utf8');

// 1. Canonical SQL resolvers & update_ride_status_atomic integration
assert.match(migSql, /_resolve_effective_company_contract_internal/);
assert.match(migSql, /IF v_parent_id IS NULL AND NOT COALESCE\(v_company\.uses_ticket_contract, FALSE\)/);
assert.match(migSql, /FROM public\._resolve_effective_company_contract_internal\(v_ride\.company_id, v_today, 0\)/);
assert.match(migSql, /_resolve_effective_company_destinations_internal/);
assert.match(migSql, /ORDER BY CASE WHEN combined\.tariff_source = 'OWN' THEN 0 ELSE 1 END, combined\.label ASC/);
assert.match(migSql, /resolve_effective_company_destinations/);
assert.match(migSql, /resolve_effective_corporate_fare/);
assert.match(migSql, /Inconsistencia contractual/);
assert.match(migSql, /America\/La_Paz/);

// 2. Rollback completeness
assert.match(rbSql, /DROP FUNCTION IF EXISTS public\.resolve_effective_corporate_fare\(UUID, TEXT, TEXT, UUID\);/);
assert.match(rbSql, /DROP FUNCTION IF EXISTS public\.resolve_effective_company_destinations\(UUID\);/);
assert.match(rbSql, /DROP FUNCTION IF EXISTS public\._resolve_effective_company_destinations_internal\(UUID\);/);
assert.match(rbSql, /CREATE OR REPLACE FUNCTION public\.update_ride_status_atomic/);
assert.match(rbSql, /CREATE OR REPLACE FUNCTION public\._resolve_effective_company_contract_internal/);

// 3. Services & Portal pages unified (no direct UTC date or destructive client contract mutation)
const contractsSvc = fs.readFileSync(path.join(root, 'lib/services/company-contracts.ts'), 'utf8');
assert.match(contractsSvc, /resolve_effective_company_contract/);
assert.doesNotMatch(contractsSvc, /status: 'expired'/);

const ticketsSvc = fs.readFileSync(path.join(root, 'lib/services/tickets.ts'), 'utf8');
assert.match(ticketsSvc, /resolveEffectiveCompanyContract/);

const corpRidesSvc = fs.readFileSync(path.join(root, 'lib/services/corporate-rides.ts'), 'utf8');
assert.match(corpRidesSvc, /resolve_effective_company_contract/);
assert.match(corpRidesSvc, /resolve_effective_company_destinations/);
assert.match(corpRidesSvc, /resolve_effective_corporate_fare/);
assert.match(corpRidesSvc, /canonical_destination_address/);

const accountPage = fs.readFileSync(path.join(root, 'app/(company)/company/account/page.tsx'), 'utf8');
assert.match(accountPage, /resolve_effective_company_contract/);
const ticketsPage = fs.readFileSync(path.join(root, 'app/(company)/company/tickets/page.tsx'), 'utf8');
assert.match(ticketsPage, /resolve_effective_company_contract/);

console.log('BLOCK2_STRUCTURAL_TESTS: PASS (3/3 groups)');
