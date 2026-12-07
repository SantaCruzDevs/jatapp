import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const appRoot = path.resolve(__dirname, '..');

const migPath = path.join(appRoot, 'supabase/migrations/20261203000001_fix_get_driver_display_names_return_type.sql');
const rbPath = path.join(appRoot, 'supabase/migrations/rollback/20261203000001_fix_get_driver_display_names_return_type_rollback.sql');
const histPath = path.join(appRoot, 'supabase/migrations/20261202000001_rbac_users_lifecycle_hardening.sql');

const migSql = fs.readFileSync(migPath, 'utf8');
const rbSql = fs.readFileSync(rbPath, 'utf8');
const histSql = fs.readFileSync(histPath, 'utf8');

// 1. Historical migration untouched
assert.ok(histSql.includes('p.full_name\n  FROM public.drivers') || histSql.includes('p.full_name\r\n  FROM public.drivers'), 'Historical 20261202000001 must remain untouched');

// 2. Return columns and types match
assert.match(migSql, /RETURNS TABLE\s*\(\s*driver_id UUID,\s*movil_number INT,\s*full_name TEXT\s*\)/i);
assert.match(migSql, /d\.id AS driver_id,\s*d\.movil_number,\s*p\.full_name::text/i);

// 3. Security attributes & role authorization preserved
assert.match(migSql, /SECURITY DEFINER/);
assert.match(migSql, /STABLE/);
assert.match(migSql, /SET search_path = public, pg_temp/);
assert.match(migSql, /v_role NOT IN \('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR'\)/);
assert.match(migSql, /ERRCODE = '42501'/);
assert.match(migSql, /REVOKE EXECUTE ON FUNCTION public\.get_driver_display_names\(TEXT\) FROM PUBLIC, anon;/);
assert.match(migSql, /GRANT EXECUTE ON FUNCTION public\.get_driver_display_names\(TEXT\) TO authenticated, service_role, postgres;/);

// 4. Rollback restores exact prior definition
assert.match(rbSql, /RETURNS TABLE\s*\(\s*driver_id UUID,\s*movil_number INT,\s*full_name TEXT\s*\)/i);
assert.ok(!rbSql.includes('p.full_name::text'), 'Rollback must restore uncasted p.full_name');
assert.match(rbSql, /GRANT EXECUTE ON FUNCTION public\.get_driver_display_names\(TEXT\) TO authenticated, service_role, postgres;/);

// 5. Callers compatibility (rides.ts & tickets.ts)
const ridesTs = fs.readFileSync(path.join(appRoot, 'lib/services/rides.ts'), 'utf8');
const ticketsTs = fs.readFileSync(path.join(appRoot, 'lib/services/tickets.ts'), 'utf8');
assert.ok(ridesTs.includes("rpc('get_driver_display_names'"), 'rides.ts must call get_driver_display_names');
assert.ok(ticketsTs.includes("rpc('get_driver_display_names'"), 'tickets.ts must call get_driver_display_names');

console.log('DEF_QA_02_LOCAL_VALIDATION_PASS|checks=5');
