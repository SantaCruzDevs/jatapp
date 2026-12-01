import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const migPath = path.join(root, 'supabase/migrations/20261125000003_profile_login_aliases.sql');
const rbPath = path.join(root, 'supabase/migrations/rollback/20261125000003_profile_login_aliases_rollback.sql');

const migSql = fs.readFileSync(migPath, 'utf8');
const rbSql = fs.readFileSync(rbPath, 'utf8');

// 1. Structural assertions on migration
assert.match(migSql, /CREATE TABLE IF NOT EXISTS public\.profile_login_aliases/);
assert.match(migSql, /CHECK \(alias_type IN \('NIT', 'EMAIL', 'LEGACY_SYNTHETIC'\)\)/);
assert.match(migSql, /public\.normalize_company_nit\(NEW\.alias_value\)/);
assert.match(migSql, /CREATE UNIQUE INDEX IF NOT EXISTS uq_profile_login_aliases_active_norm/);
assert.match(migSql, /WHERE is_active = TRUE/);
assert.match(migSql, /ENABLE ROW LEVEL SECURITY/);
assert.match(migSql, /REVOKE ALL ON TABLE public\.profile_login_aliases FROM PUBLIC, anon, authenticated/);
assert.match(migSql, /GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public\.profile_login_aliases TO service_role/);

// 2. Ensure NO backfill or unrelated table mutations in Checkpoint 1
assert.doesNotMatch(migSql, /INSERT INTO public\.profile_login_aliases/i);
assert.doesNotMatch(migSql, /ALTER TABLE public\.company_users/i);
assert.doesNotMatch(migSql, /ALTER TABLE public\.profiles/i);

// 3. Rollback completeness & strict scope
assert.match(rbSql, /DROP POLICY IF EXISTS profile_login_aliases_service_role_all ON public\.profile_login_aliases;/);
assert.match(rbSql, /DROP TRIGGER IF EXISTS trg_normalize_profile_login_alias ON public\.profile_login_aliases;/);
assert.match(rbSql, /DROP TABLE IF EXISTS public\.profile_login_aliases;/);
assert.match(rbSql, /DROP FUNCTION IF EXISTS public\.normalize_profile_login_alias\(\);/);
assert.doesNotMatch(rbSql, /DROP TABLE IF EXISTS public\.(profiles|companies|company_users|rides)/i);

console.log('BLOCK3_CP1_STRUCTURAL_TESTS: PASS');
