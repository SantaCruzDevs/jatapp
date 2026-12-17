import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');

// 1. Migration & Rollback SQL contracts
const migSql = fs.readFileSync(
  path.join(APP_DIR, 'supabase/migrations/20261216000001_d063_driver_movil_number_assignment_and_edit.sql'),
  'utf8'
);
assert.match(migSql, /_next_available_movil_number/);
assert.match(migSql, /pg_advisory_xact_lock\(987654321\)/);
assert.match(migSql, /IF NEW\.movil_number IS NULL THEN/);
assert.match(migSql, /trg_protect_driver_movil_update/);
assert.match(migSql, /jat\.allow_driver_movil_update/);
assert.match(migSql, /update_driver_movil_number_atomic/);
assert.match(migSql, /'SUPERADMIN', 'ADMIN', 'SUPERVISOR'/);
assert.match(migSql, /r\.status IN \('assigned', 'ontheway'\)/);
assert.match(migSql, /'driver_movil_update'/);
assert.match(migSql, /REVOKE ALL ON FUNCTION public\.update_driver_movil_number_atomic.*FROM PUBLIC, anon, service_role/);
assert.match(migSql, /GRANT EXECUTE ON FUNCTION public\.update_driver_movil_number_atomic.*TO authenticated/);

const rbSql = fs.readFileSync(
  path.join(APP_DIR, 'supabase/migrations/rollback/20261216000001_d063_driver_movil_number_assignment_and_edit_rollback.sql'),
  'utf8'
);
assert.match(rbSql, /DROP TRIGGER IF EXISTS trg_protect_driver_movil_update/);
assert.match(rbSql, /DROP FUNCTION IF EXISTS public\.update_driver_movil_number_atomic/);
assert.match(rbSql, /DROP FUNCTION IF EXISTS public\._next_available_movil_number/);

// 2. API routes contracts
const usersPostSrc = fs.readFileSync(path.join(APP_DIR, 'app/api/admin/users/route.ts'), 'utf8');
assert.match(usersPostSrc, /movil_mode/);
assert.match(usersPostSrc, /isManualMovil/);
assert.match(usersPostSrc, /isManualCreateMovil/);

const userPatchSrc = fs.readFileSync(path.join(APP_DIR, 'app/api/admin/users/[userId]/route.ts'), 'utf8');
assert.match(userPatchSrc, /action === 'update_movil_number'/);
assert.match(userPatchSrc, /update_driver_movil_number_atomic/);
assert.match(userPatchSrc, /targetProfile\.role !== 'DRIVER'/);

// 3. UI & Services contracts
const usersSvcSrc = fs.readFileSync(path.join(APP_DIR, 'lib/services/users.ts'), 'utf8');
assert.match(usersSvcSrc, /export async function updateDriverMovilNumber/);
assert.match(usersSvcSrc, /movil_mode\?: 'auto' \| 'manual'/);

const usersPageSrc = fs.readFileSync(path.join(APP_DIR, 'app/(dashboard)/admin/users/page.tsx'), 'utf8');
assert.match(usersPageSrc, /createMovilMode/);
assert.match(usersPageSrc, /completeMovilMode/);
assert.match(usersPageSrc, /editMovilNumber/);
assert.match(usersPageSrc, /updateDriverMovilNumber\(/);

console.log('UNIT PASS [D-063 SQL, API, service, and UI contracts]');
