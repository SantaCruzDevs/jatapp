import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const appRoot = path.resolve(__dirname, '..');

function loadTs(relPath) {
  const full = path.join(appRoot, relPath);
  const src = fs.readFileSync(full, 'utf8');
  const js = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  const fn = new Function('exports', 'require', 'module', '__filename', '__dirname', js);
  fn(
    mod.exports,
    (id) => {
      if (id === '@/lib/supabase/env-guard' || id === '../lib/supabase/env-guard') {
        return loadTs('lib/supabase/env-guard.ts');
      }
      if (id === '@/types/database.types') return {};
      return {};
    },
    mod,
    full,
    path.dirname(full)
  );
  return mod.exports;
}

const rbac = loadTs('lib/rbac/user-management.ts');
const envGuard = loadTs('lib/supabase/env-guard.ts');
const migSql = fs.readFileSync(
  path.join(appRoot, 'supabase/migrations/20261202000001_rbac_users_lifecycle_hardening.sql'),
  'utf8'
);
const rbSql = fs.readFileSync(
  path.join(appRoot, 'supabase/migrations/rollback/20261202000001_rbac_users_lifecycle_hardening_rollback.sql'),
  'utf8'
);
const routeUsers = fs.readFileSync(path.join(appRoot, 'app/api/admin/users/route.ts'), 'utf8');
const routeUserId = fs.readFileSync(path.join(appRoot, 'app/api/admin/users/[userId]/route.ts'), 'utf8');
const routePerms = fs.readFileSync(path.join(appRoot, 'app/api/admin/permissions/route.ts'), 'utf8');
const middlewareSrc = fs.readFileSync(path.join(appRoot, 'middleware.ts'), 'utf8');
const authSrc = fs.readFileSync(path.join(appRoot, 'lib/services/auth.ts'), 'utf8');

const results = [];
function runCase(id, name, fn) {
  try {
    fn();
    results.push({ id, name, status: 'PASS' });
    console.log(`[PASS] ${id}: ${name}`);
  } catch (err) {
    results.push({ id, name, status: 'FAIL', error: err.message });
    console.error(`[FAIL] ${id}: ${name} -> ${err.message}`);
    process.exitCode = 1;
  }
}

// 1. ADMIN no puede crear ADMIN
runCase('RBAC-01', 'ADMIN no puede crear ADMIN', () => {
  assert.equal(rbac.canAssignTargetRole('ADMIN', 'ADMIN').allowed, false);
  assert.match(migSql, /OLD\.role = 'ADMIN' OR NEW\.role = 'ADMIN'/);
});

// 2. ADMIN no puede crear SUPERADMIN
runCase('RBAC-02', 'ADMIN no puede crear SUPERADMIN', () => {
  assert.equal(rbac.canAssignTargetRole('ADMIN', 'SUPERADMIN').allowed, false);
  assert.equal(rbac.canAssignTargetRole('SUPERADMIN', 'SUPERADMIN').allowed, false);
});

// 3. SUPERVISOR puede crear OPERATOR
runCase('RBAC-03', 'SUPERVISOR puede crear OPERATOR', () => {
  assert.equal(rbac.canAssignTargetRole('SUPERVISOR', 'OPERATOR').allowed, true);
});

// 4. SUPERVISOR puede crear DRIVER
runCase('RBAC-04', 'SUPERVISOR puede crear DRIVER', () => {
  assert.equal(rbac.canAssignTargetRole('SUPERVISOR', 'DRIVER').allowed, true);
});

// 5. SUPERVISOR puede crear CLIENT_USER
runCase('RBAC-05', 'SUPERVISOR puede crear CLIENT_USER', () => {
  assert.equal(rbac.canAssignTargetRole('SUPERVISOR', 'CLIENT_USER').allowed, true);
});

// 6. SUPERVISOR no puede crear ADMIN ni SUPERVISOR
runCase('RBAC-06', 'SUPERVISOR no puede crear ADMIN ni SUPERVISOR', () => {
  assert.equal(rbac.canAssignTargetRole('SUPERVISOR', 'ADMIN').allowed, false);
  assert.equal(rbac.canAssignTargetRole('SUPERVISOR', 'SUPERVISOR').allowed, false);
});

// 7. SUPERVISOR no puede consultar perfiles ni emails de ADMIN/SUPERADMIN
runCase('RBAC-07', 'SUPERVISOR no puede consultar perfiles ni emails de ADMIN/SUPERADMIN', () => {
  const vis = rbac.getVisibleRolesForActor('SUPERVISOR');
  assert.deepEqual(vis, ['OPERATOR', 'DRIVER', 'CLIENT_USER']);
  assert.match(routeUsers, /getVisibleRolesForActor\(activeRole\)/);
  assert.match(routeUsers, /allowedIds\.has\(u\.id\)/);
});

// 8. SUPERVISOR puede restablecer contraseñas de usuarios autorizados
runCase('RBAC-08', 'SUPERVISOR puede restablecer contraseñas de operativos subordinados', () => {
  for (const targetRole of ['OPERATOR', 'DRIVER', 'CLIENT_USER']) {
    assert.equal(
      rbac.canManageTargetUser({
        actorRole: 'SUPERVISOR',
        actorId: 'sup-1',
        targetRole,
        targetId: 'op-1',
        action: 'reset_password',
      }).allowed,
      true
    );
  }
  assert.match(routeUserId, /action === 'reset_password'/);
});

// 9. SUPERVISOR no puede restablecer contraseñas de cuentas superiores
runCase('RBAC-09', 'SUPERVISOR no puede restablecer contraseñas de ADMIN/SUPERADMIN/SUPERVISOR', () => {
  for (const targetRole of ['SUPERADMIN', 'ADMIN', 'SUPERVISOR']) {
    assert.equal(
      rbac.canManageTargetUser({
        actorRole: 'SUPERVISOR',
        actorId: 'sup-1',
        targetRole,
        targetId: 'other-1',
        action: 'reset_password',
      }).allowed,
      false
    );
  }
});

// 10. SUPERVISOR puede desactivar y reactivar usuarios autorizados
runCase('RBAC-10', 'SUPERVISOR puede desactivar y reactivar operativos subordinados', () => {
  assert.equal(
    rbac.canManageTargetUser({
      actorRole: 'SUPERVISOR',
      actorId: 'sup-1',
      targetRole: 'DRIVER',
      targetId: 'drv-1',
      action: 'deactivate',
    }).allowed,
    true
  );
  assert.equal(
    rbac.canManageTargetUser({
      actorRole: 'SUPERVISOR',
      actorId: 'sup-1',
      targetRole: 'DRIVER',
      targetId: 'drv-1',
      action: 'reactivate',
    }).allowed,
    true
  );
});

// 11. Usuario desactivado no puede iniciar sesión (Auth ban + middleware + auth.ts)
runCase('RBAC-11', 'Usuario desactivado bloqueado en Auth, middleware y login', () => {
  assert.match(routeUserId, /ban_duration:\s*'876000h'/);
  assert.match(middlewareSrc, /profileData\.is_active === false/);
  assert.match(authSrc, /profile\?\.is_active === false/);
});

// 12. OPERATOR no puede consultar globalmente perfiles (restringido a id = auth.uid() y usa RPC mínima)
runCase('RBAC-12', 'OPERATOR no puede consultar globalmente perfiles ni filas DRIVER en profiles', () => {
  assert.deepEqual(rbac.getVisibleRolesForActor('OPERATOR'), []);
  assert.doesNotMatch(migSql, /OPERATOR' AND role = 'DRIVER'/);
  assert.match(migSql, /CREATE OR REPLACE FUNCTION public\.get_driver_display_names/);
});

// 13. OPERATOR no puede administrar usuarios
runCase('RBAC-13', 'OPERATOR no puede administrar usuarios', () => {
  assert.equal(rbac.canAccessUserManagement('OPERATOR'), false);
  assert.equal(
    rbac.canManageTargetUser({
      actorRole: 'OPERATOR',
      actorId: 'op-1',
      targetRole: 'DRIVER',
      targetId: 'drv-1',
      action: 'edit_profile',
    }).allowed,
    false
  );
});

// 14. SUPERVISOR no puede asignar permisos granulares
runCase('RBAC-14', 'SUPERVISOR no puede asignar permisos granulares', () => {
  assert.match(routePerms, /\!\['SUPERADMIN', 'ADMIN'\]\.includes\(requesterRole\)/);
  assert.match(middlewareSrc, /pathname\.startsWith\('\/admin\/permissions'\) && !\['SUPERADMIN', 'ADMIN'\]\.includes\(role\)/);
});

// 15. ADMIN no puede modificar claves protegidas *_CFG:*
runCase('RBAC-15', 'ADMIN no puede modificar claves protegidas *_CFG:*', () => {
  assert.match(routePerms, /isSystemConfigKey\(permission_key\)/);
});

// 16. SUPERADMIN no puede ser eliminado ni degradado
runCase('RBAC-16', 'SUPERADMIN no puede ser eliminado, degradado ni desactivado', () => {
  assert.equal(
    rbac.canManageTargetUser({
      actorRole: 'ADMIN',
      actorId: 'adm-1',
      targetRole: 'SUPERADMIN',
      targetId: 'sa-1',
      action: 'change_role',
    }).allowed,
    false
  );
  assert.equal(
    rbac.canManageTargetUser({
      actorRole: 'SUPERADMIN',
      actorId: 'sa-1',
      targetRole: 'SUPERADMIN',
      targetId: 'sa-1',
      action: 'deactivate',
    }).allowed,
    false
  );
  assert.match(migSql, /FOR DELETE USING \(FALSE\)/);
  assert.match(migSql, /OLD\.role = 'SUPERADMIN' AND NEW\.is_active IS FALSE/);
});

// 17. Consultas operativas mantienen nombres vía RPC mínima get_driver_display_names y rollback válido
runCase('RBAC-17', 'Consultas operativas usan RPC mínima get_driver_display_names y rollback SQL presente', () => {
  assert.match(migSql, /get_driver_display_names/);
  assert.match(rbSql, /DROP FUNCTION IF EXISTS public\.get_driver_display_names/);
});

// 18. Portal empresarial CLIENT_USER no tiene acceso administrativo
runCase('RBAC-18', 'CLIENT_USER sin acceso a usuarios y mantenido en portal /company', () => {
  assert.equal(rbac.canAccessUserManagement('CLIENT_USER'), false);
  assert.match(middlewareSrc, /pathname\.startsWith\('\/company'\)/);
});

// 19. Aislamiento absoluto de Production
runCase('RBAC-19', 'Aislamiento absoluto de Production en env-guard', () => {
  assert.throws(
    () => envGuard.assertSafeSupabaseUrl('https://kttrzfwgccsukwkgogox.supabase.co', 'rbac-test'),
    /BLOQUEADO/
  );
});

const catalog = loadTs('lib/permissions/catalog.ts');
const authHelperSrc = fs.readFileSync(path.join(appRoot, 'lib/auth/require-active-user.ts'), 'utf8');
const ridesSrc = fs.readFileSync(path.join(appRoot, 'lib/services/rides.ts'), 'utf8');
const ticketsSrc = fs.readFileSync(path.join(appRoot, 'lib/services/tickets.ts'), 'utf8');

// 20. Semántica granular: clave inexistente en catálogo -> SUPERVISOR permitido por defecto
runCase('RBAC-20', 'Clave no registrada en catálogo permite SUPERVISOR por defecto', () => {
  const res = catalog.evaluateSupervisorPermission({
    permissionKey: 'future.new_feature.access',
    grantedKeys: [],
    structuralAllowed: true,
  });
  assert.equal(res.allowed, true);
});

// 21. Semántica granular: clave en catálogo no activada -> SUPERVISOR denegado
runCase('RBAC-21', 'Clave en catálogo no activada deniega SUPERVISOR por defecto', () => {
  const res = catalog.evaluateSupervisorPermission({
    permissionKey: 'financial_balances.view',
    grantedKeys: [],
    structuralAllowed: true,
  });
  assert.equal(res.allowed, false);
});

// 22. Semántica granular: clave activada por ADMIN -> SUPERVISOR permitido, y al desactivar -> denegado
runCase('RBAC-22', 'Clave activada habilita SUPERVISOR y al desactivar vuelve a denegar', () => {
  const enabled = catalog.evaluateSupervisorPermission({
    permissionKey: 'tickets.cancel',
    grantedKeys: ['tickets.cancel'],
    structuralAllowed: true,
  });
  assert.equal(enabled.allowed, true);

  const disabled = catalog.evaluateSupervisorPermission({
    permissionKey: 'tickets.cancel',
    grantedKeys: [],
    structuralAllowed: true,
  });
  assert.equal(disabled.allowed, false);
});

// 23. Precedencia: prohibición estructural prevalece sobre cualquier permiso granular
runCase('RBAC-23', 'Prohibición estructural prevalece sobre permisos granulares', () => {
  const res = catalog.evaluateSupervisorPermission({
    permissionKey: 'tickets.cancel',
    grantedKeys: ['tickets.cancel'],
    structuralAllowed: false,
  });
  assert.equal(res.allowed, false);
});

// 24. Auditoría CREATED, bloqueo FOR UPDATE, token_valid_after y no uso de signOut(uuid)
runCase('RBAC-24', 'Auditoría CREATED, FOR UPDATE, token_valid_after y sin signOut(uuid)', () => {
  assert.match(migSql, /'CREATED'/);
  assert.match(migSql, /FOR UPDATE/);
  assert.match(migSql, /audit_seq BIGINT GENERATED ALWAYS AS IDENTITY/);
  assert.match(routeUsers, /action:\s*'CREATED'/);
  assert.doesNotMatch(routeUserId, /auth\.admin\.signOut/);
  assert.match(authHelperSrc, /isTokenIssuedBeforeCutoff/);
});

// 25. DRIVER exposure corregida en rides.ts / tickets.ts y rollback no destructivo
runCase('RBAC-25', 'rides.ts y tickets.ts usan get_driver_display_names y rollback no hace DROP TABLE/COLUMN', () => {
  assert.match(ridesSrc, /rpc\('get_driver_display_names'/);
  assert.match(ticketsSrc, /rpc\('get_driver_display_names'/);
  assert.doesNotMatch(migSql, /OPERATOR' AND role = 'DRIVER'/);
  assert.doesNotMatch(rbSql, /DROP TABLE IF EXISTS public\.user_lifecycle_audit_log/);
  assert.doesNotMatch(rbSql, /DROP COLUMN IF EXISTS is_active/);
});

// 26. handleSaveProfile solo envía campos modificados (dirty fields)
runCase('RBAC-26', 'handleSaveProfile envía solo campos modificados (nombre, teléfono o ambos)', () => {
  const usersPageSrc = fs.readFileSync(
    path.join(appRoot, 'app/(dashboard)/admin/users/page.tsx'),
    'utf8'
  );
  assert.match(usersPageSrc, /const profilePayload:\s*\{\s*full_name\?:\s*string;\s*phone\?:\s*string \| null\s*\}\s*=\s*\{\};/);
  assert.match(usersPageSrc, /if\s*\(editName\s*!==\s*editingProfile\.full_name\)\s*\{\s*profilePayload\.full_name\s*=\s*editName;/);
  assert.match(usersPageSrc, /if\s*\(editPhone\s*!==\s*\(editingProfile\.phone\s*\|\|\s*''\)\)\s*\{\s*profilePayload\.phone\s*=\s*editPhone\s*\|\|\s*null;/);
  assert.match(usersPageSrc, /if\s*\(Object\.keys\(profilePayload\)\.length\s*>\s*0\)\s*\{\s*await updateProfile\(editingProfile\.id,\s*profilePayload\);/);

  // Simular lógica exacta de dirty-fields para nombre solo, teléfono solo, ambos y sin cambios
  const buildPayload = (editingProfile, editName, editPhone) => {
    const p = {};
    if (editName !== editingProfile.full_name) p.full_name = editName;
    if (editPhone !== (editingProfile.phone || '')) p.phone = editPhone || null;
    return p;
  };
  const orig = { full_name: 'Ana Perez', phone: '70011122' };
  assert.deepEqual(buildPayload(orig, 'Ana Maria Perez', '70011122'), { full_name: 'Ana Maria Perez' });
  assert.deepEqual(buildPayload(orig, 'Ana Perez', '70099988'), { phone: '70099988' });
  assert.deepEqual(buildPayload(orig, 'Ana Maria Perez', ''), { full_name: 'Ana Maria Perez', phone: null });
  assert.deepEqual(buildPayload(orig, 'Ana Perez', '70011122'), {});
});

// 27. GET y POST /api/company/rides protegidos con requireActiveApiUser + cutoff JWT
runCase('RBAC-27', 'GET y POST /api/company/rides exigen requireActiveApiUser y token_valid_after', () => {
  const companyRidesSrc = fs.readFileSync(
    path.join(appRoot, 'app/api/company/rides/route.ts'),
    'utf8'
  );
  const matches = companyRidesSrc.match(/requireActiveApiUser\('api\/company\/rides'\)/g) || [];
  assert.equal(matches.length, 2, 'Tanto POST como GET deben invocar requireActiveApiUser');
  const postIdx = companyRidesSrc.indexOf('export async function POST');
  const getIdx = companyRidesSrc.indexOf('export async function GET');
  assert.ok(postIdx !== -1 && getIdx !== -1);
  assert.ok(companyRidesSrc.indexOf("requireActiveApiUser('api/company/rides')", getIdx) > getIdx);

  // Verificar rechazo de JWT anterior a token_valid_after
  const { decodeJwtIatSeconds, isTokenIssuedBeforeCutoff } = loadTs('lib/auth/require-active-user.ts');
  const makeJwt = (iat) => {
    const hdr = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const pay = Buffer.from(JSON.stringify({ sub: 'u1', iat })).toString('base64url');
    return `${hdr}.${pay}.sig`;
  };
  const oldJwt = makeJwt(1733184000); // 2024-12-03T00:00:00Z
  const newJwt = makeJwt(1733184120); // +120s
  const oldIat = decodeJwtIatSeconds(oldJwt);
  const newIat = decodeJwtIatSeconds(newJwt);
  assert.equal(oldIat, 1733184000);
  assert.equal(isTokenIssuedBeforeCutoff(oldIat, '2024-12-03T00:01:00Z'), true);
  assert.equal(isTokenIssuedBeforeCutoff(newIat, '2024-12-03T00:01:00Z'), false);
  // Precisión temporal: token_valid_after con fracción (.500Z) no rechaza JWT del mismo segundo entero
  assert.equal(isTokenIssuedBeforeCutoff(1796299200, '2026-12-03T12:00:00.500Z'), false);
  assert.equal(isTokenIssuedBeforeCutoff(1796299199, '2026-12-03T12:00:00.500Z'), true);
});

// 28. SEC-INV-01: GET y POST /api/admin/settings protegidos con requireActiveApiUser
runCase('RBAC-28', 'SEC-INV-01: GET y POST /api/admin/settings exigen requireActiveApiUser', () => {
  const settingsSrc = fs.readFileSync(
    path.join(appRoot, 'app/api/admin/settings/route.ts'),
    'utf8'
  );
  const matches = settingsSrc.match(/requireActiveApiUser\('api\/admin\/settings'\)/g) || [];
  assert.equal(matches.length, 2, 'GET y POST /api/admin/settings deben invocar requireActiveApiUser');
  assert.doesNotMatch(settingsSrc, /createAdminClient/);
});

// 29. SEC-INV-02: Todas las rutas API autenticadas por usuario validan is_active y token_valid_after
runCase('RBAC-29', 'SEC-INV-02: Todas las rutas API de usuario exigen requireActiveApiUser (directo o vía assertBackupAccess)', () => {
  const backupAccessSrc = fs.readFileSync(path.join(appRoot, 'lib/services/backup-access.ts'), 'utf8');
  assert.match(backupAccessSrc, /requireActiveApiUser\('lib\/services\/backup-access'\)/);

  const directRoutes = [
    'app/api/admin/backups/settings/route.ts',
    'app/api/admin/backups/toggle-permanent/route.ts',
    'app/api/admin/companies/[companyId]/credentials/route.ts',
    'app/api/admin/permissions/route.ts',
    'app/api/admin/settings/route.ts',
    'app/api/admin/users/route.ts',
    'app/api/admin/users/[userId]/route.ts',
    'app/api/auth/force-password-change/route.ts',
    'app/api/companies/send-liquidation-email/route.ts',
    'app/api/companies/send-statement-email/route.ts',
    'app/api/company/rides/route.ts',
    'app/api/tickets/send-email/route.ts',
    'app/api/tickets/send-whatsapp/route.ts',
  ];
  for (const rel of directRoutes) {
    const src = fs.readFileSync(path.join(appRoot, rel), 'utf8');
    assert.match(src, /requireActiveApiUser\(/, `Falta requireActiveApiUser en ${rel}`);
  }
});

// 30. SEC-INV-03: Migración 20261202000002 y rollback endurecen is_active_account() y 11 políticas RLS
runCase('RBAC-30', 'SEC-INV-03: Migración 20261202000002 valida JWT iat y protege las 11 políticas RLS heredadas', () => {
  const mig2 = fs.readFileSync(
    path.join(appRoot, 'supabase/migrations/20261202000002_sec_inv_03_rls_and_jwt_cutoff_hardening.sql'),
    'utf8'
  );
  const rb2 = fs.readFileSync(
    path.join(appRoot, 'supabase/migrations/rollback/20261202000002_sec_inv_03_rls_and_jwt_cutoff_hardening_rollback.sql'),
    'utf8'
  );
  assert.match(mig2, /BEGIN;/);
  assert.match(mig2, /COMMIT;/);
  assert.match(rb2, /BEGIN;/);
  assert.match(rb2, /COMMIT;/);
  assert.match(mig2, /SET search_path = public, pg_temp/);
  assert.match(mig2, /v_token_valid_after IS NULL/);
  assert.match(mig2, /request\.jwt\.claims/);
  assert.match(mig2, /v_iat_ts < date_trunc\('second', v_token_valid_after\)/);
  for (const pol of [
    'companies_select_policy',
    'company_users_select_policy',
    'customers_select_policy',
    'driver_settlement_items_select_policy',
    'driver_settlements_select_policy',
    'drivers_select_policy',
    'drivers_update_policy',
    'rides_select_policy',
    'ride_timeline_select_policy',
    'ride_timeline_insert_policy',
    'user_permissions_select_policy',
  ]) {
    assert.match(mig2, new RegExp(`CREATE POLICY ${pol}[\\s\\S]*?public\\.is_active_account\\(\\)\\s+AND`), `Falta is_active_account() en ${pol}`);
    assert.match(rb2, new RegExp(`CREATE POLICY ${pol}`), `Falta rollback de ${pol}`);
  }
});

// 31. Corporate credentials reset_password usa apply_user_lifecycle_mutation (sin signOut(uuid))
runCase('RBAC-31', 'credentials/route.ts reset_password usa apply_user_lifecycle_mutation y no signOut(uuid)', () => {
  const credSrc = fs.readFileSync(
    path.join(appRoot, 'app/api/admin/companies/[companyId]/credentials/route.ts'),
    'utf8'
  );
  assert.match(credSrc, /rpc\('apply_user_lifecycle_mutation'/);
  assert.match(credSrc, /p_action:\s*'PASSWORD_RESET'/);
  assert.doesNotMatch(credSrc, /auth\.admin\.signOut/);
});

console.log(`RBAC_TEST_SUMMARY|total=${results.length}|pass=${results.filter((r) => r.status === 'PASS').length}`);
