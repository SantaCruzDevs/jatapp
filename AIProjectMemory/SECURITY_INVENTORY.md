# SECURITY_INVENTORY.md — Inventario Global de Superficie de Acceso (JATapp)

**Fecha de auditoría y remediación:** 2026-12-02 (re-verificación fail-closed: 2026-12-03)  
**Rama auditada:** `staging` (`HEAD` local `dc8d21e915e90b7c344f7f41cc21cf98e85d3186` + cambios locales pendientes de commit)  
**Estado de BD Staging (`sfasatzcowqwrtgsbagh`):** `PENDING` — las migraciones `20261202000001_rbac_users_lifecycle_hardening.sql` y `20261202000002_sec_inv_03_rls_and_jwt_cutoff_hardening.sql` están listas localmente y aún **no** han sido aplicadas en remoto.  
**Leyenda de estado:**
- `VERIFIED`: Control verificado localmente en código/SQL y pruebas automatizadas.
- `PENDING`: Implementado y verificado localmente, pendiente de aplicación remota en Staging (`sfasatzcowqwrtgsbagh`).
- `RISK`: Brecha o exposición abierta.
- `NOT_APPLICABLE`: No aplica (endpoint de cron por secreto o callback PKCE público).

---

## 1. Resumen Ejecutivo

| Superficie | Total Inventariado | Estado Local | Estado Remoto (Staging) | Hallazgos Clave |
|---|---:|---|---|---|
| **Rutas API (`apps/jat-app/app/api/**/route.ts`)** | **18** archivos (22 handlers HTTP) + **1** callback (`/auth/callback`) | `VERIFIED` | `PENDING` (deploy preview) | **17/17** rutas API de usuario (directo o vía `assertBackupAccess()`) validan cuenta activa (`is_active`) y corte JWT (`token_valid_after`) mediante `requireActiveApiUser()`. `/api/cron/backup` usa `CRON_SECRET`. |
| **Tablas `public` (`supabase/migrations`)** | **38** tablas | `VERIFIED` | `VERIFIED` / `PENDING` | Todas las **38** tablas `public` tienen `ENABLE ROW LEVEL SECURITY`. |
| **Vistas `public`** | **0** vistas | `NOT_APPLICABLE` | `NOT_APPLICABLE` | No existen `CREATE VIEW` en las migraciones. |
| **Funciones / RPCs `public`** | **85** funciones | `VERIFIED` | `PENDING` | `is_active_account()` endurecida en `20261202000002` para validar `is_active = TRUE` **y** `iat >= token_valid_after` vía `request.jwt.claims`. |
| **Triggers** | **43** sentencias `CREATE TRIGGER` | `VERIFIED` | `PENDING` | Incluye `trg_enforce_profile_update_security` y `trg_protect_profile_security_columns` en `profiles`. |
| **Políticas RLS activas** | **91** políticas (incluye 4 en `storage.objects`) | `VERIFIED` | `PENDING` | **82** políticas usan `get_user_role()`/`has_permission()`/`is_active_account()`/`FALSE`/`service_role`; las **11** políticas heredadas con ramas `auth.uid()` quedaron envueltas con `public.is_active_account() AND (...)` en `20261202000002`. |

---

## 2. Inventario Completo de Rutas API (`apps/jat-app/app/api`)

| Ruta HTTP | Archivo | Métodos | Auth / Secreto | Roles Permitidos | `requireActiveApiUser` | `service_role` | Depende de RLS | Tablas / RPCs | Estado |
|---|---|---|---|---|---|---|---|---|---|
| `/api/admin/users` | `app/api/admin/users/route.ts` | `GET`, `POST` | Cookie + `requireActiveApiUser` | `SUPERADMIN`, `ADMIN`, `SUPERVISOR` | **Sí** (`GET`, `POST`) | Sí (`supabaseAdmin`) | No (scoped en servidor) | `profiles`, `drivers`, `company_users`, `user_lifecycle_audit_log` | `VERIFIED` |
| `/api/admin/users/[userId]` | `app/api/admin/users/[userId]/route.ts` | `PATCH`, `DELETE` | Cookie + `requireActiveApiUser` | `SUPERADMIN`, `ADMIN`, `SUPERVISOR` (`PATCH`); `405` (`DELETE`) | **Sí** (`PATCH`, `DELETE`) | Sí (`supabaseAdmin`) | No (RPC `SECURITY DEFINER` + lock `FOR UPDATE`) | `profiles`, RPC `apply_user_lifecycle_mutation` | `VERIFIED` |
| `/api/admin/permissions` | `app/api/admin/permissions/route.ts` | `GET`, `POST`, `DELETE` | Cookie + `requireActiveApiUser` | `SUPERADMIN`, `ADMIN` | **Sí** (`GET`, `POST`, `DELETE`) | Sí (`supabaseAdmin`) | No | `user_permissions`, `profiles` | `VERIFIED` |
| `/api/company/rides` | `app/api/company/rides/route.ts` | `GET`, `POST` | Cookie + `requireActiveApiUser` | `CLIENT_USER` vinculado a `company_users` | **Sí** (`GET`, `POST`) | No (`createServerClient` + servicio portal) | Sí (`supabase` server) | `company_users`, `rides`, RPCs corporativas | `VERIFIED` |
| `/api/admin/settings` | `app/api/admin/settings/route.ts` | `GET`, `POST` | Cookie + `requireActiveApiUser` (`SEC-INV-01`, `SEC-INV-02`) | `GET`: usuario activo con JWT válido; `POST`: `SUPERADMIN` | **Sí** (`GET`, `POST`) | Sí (`GET` via `supabaseAdmin`) | `POST` vía RPC `supabaseServer` | `user_permissions`, `system_settings`, RPC `save_admin_system_settings_atomic` | `VERIFIED` |
| `/api/admin/backups` | `app/api/admin/backups/route.ts` | `GET` | `assertBackupAccess()` -> `requireActiveApiUser` | `SUPERADMIN`, `ADMIN` (si `ALLOW_ADMIN_BACKUP=true`) | **Sí** (vía `assertBackupAccess`) | Sí (`supabaseAdmin`) | No | `system_backups`, `system_settings` | `VERIFIED` |
| `/api/admin/backups/create` | `app/api/admin/backups/create/route.ts` | `POST` | `assertBackupAccess()` -> `requireActiveApiUser` | `SUPERADMIN`, `ADMIN` (si habilitado) | **Sí** (vía `assertBackupAccess`) | Sí (`supabaseAdmin`) | No | `system_backups`, `system_settings` | `VERIFIED` |
| `/api/admin/backups/download` | `app/api/admin/backups/download/route.ts` | `GET` | `assertBackupAccess()` -> `requireActiveApiUser` | `SUPERADMIN`, `ADMIN` (si habilitado) | **Sí** (vía `assertBackupAccess`) | Sí (`supabaseAdmin`) | No | `system_backups`, Storage `system-backups` | `VERIFIED` |
| `/api/admin/backups/settings` | `app/api/admin/backups/settings/route.ts` | `GET`, `POST` | `GET`: `assertBackupAccess()`; `POST`: `requireActiveApiUser` | `GET`: `SUPERADMIN`/`ADMIN`; `POST`: `SUPERADMIN` | **Sí** (`GET`, `POST`) | Sí (`supabaseAdmin`) | No | `system_settings` | `VERIFIED` |
| `/api/admin/backups/toggle-permanent` | `app/api/admin/backups/toggle-permanent/route.ts` | `POST` | Cookie + `requireActiveApiUser` | `SUPERADMIN` | **Sí** (`POST`) | Sí (`supabaseAdmin`) | No | `system_backups` | `VERIFIED` |
| `/api/admin/exports/gestion` | `app/api/admin/exports/gestion/route.ts` | `POST` | `assertBackupAccess()` -> `requireActiveApiUser` | `SUPERADMIN`, `ADMIN` (si habilitado) | **Sí** (vía `assertBackupAccess`) | Sí (`supabaseAdmin`) | No | `system_backups`, tablas operativas | `VERIFIED` |
| `/api/admin/companies/[companyId]/credentials` | `app/api/admin/companies/[companyId]/credentials/route.ts` | `GET`, `POST` | Cookie + `requireActiveApiUser` | `GET`: `SUPERADMIN`/`ADMIN`/`SUPERVISOR`; `POST`: `SUPERADMIN`/`ADMIN` | **Sí** (`GET`, `POST`) | Sí (`supabaseAdmin`) | Parcial (`companies` vía `supabaseServer`) | `company_users`, `profiles`, `companies` | `VERIFIED` |
| `/api/auth/force-password-change` | `app/api/auth/force-password-change/route.ts` | `POST` | Cookie + `requireActiveApiUser` | Usuario activo con `must_change_password = true` | **Sí** (`POST`) | Sí (`supabaseAdmin`) | No | `profiles`, Auth GoTrue | `VERIFIED` |
| `/api/companies/send-liquidation-email` | `app/api/companies/send-liquidation-email/route.ts` | `POST` | `requireActiveApiUser` + `assertPasswordChangeNotRequired` + RPC `get_user_role()` | `SUPERADMIN`, `ADMIN`, `SUPERVISOR`, `CLIENT_USER` (su empresa) | **Sí** (`POST`) | No (`supabaseServer`) | Sí | `company_users`, `companies`, `company_payments`, RPC `get_user_role` | `VERIFIED` |
| `/api/companies/send-statement-email` | `app/api/companies/send-statement-email/route.ts` | `POST` | `requireActiveApiUser` + `assertPasswordChangeNotRequired` + RPC `get_user_role()` | `SUPERADMIN`, `ADMIN`, `SUPERVISOR`, `CLIENT_USER` (su empresa) | **Sí** (`POST`) | No (`supabaseServer`) | Sí | `company_users`, `companies`, RPC `get_user_role` | `VERIFIED` |
| `/api/tickets/send-email` | `app/api/tickets/send-email/route.ts` | `POST` | `requireActiveApiUser` + `assertPasswordChangeNotRequired` | `SUPERADMIN`, `ADMIN`, `SUPERVISOR`, `OPERATOR` | **Sí** (`POST`) | No (`supabaseServer`) | Sí | `ticket_deliveries` | `VERIFIED` |
| `/api/tickets/send-whatsapp` | `app/api/tickets/send-whatsapp/route.ts` | `POST` | `requireActiveApiUser` + `assertPasswordChangeNotRequired` | `SUPERADMIN`, `ADMIN`, `SUPERVISOR`, `OPERATOR` | **Sí** (`POST`) | No (`supabaseServer`) | Sí | `ticket_deliveries` | `VERIFIED` |
| `/api/cron/backup` | `app/api/cron/backup/route.ts` | `POST` | `Authorization: Bearer $CRON_SECRET` | Sistema / Cron | `NOT_APPLICABLE` | Sí (`supabaseAdmin`) | No | `system_settings`, `system_backups` | `VERIFIED` |
| `/auth/callback` (fuera de `/api`) | `app/auth/callback/route.ts` | `GET` | Código PKCE de Supabase Auth | Público (flujo Auth) | `NOT_APPLICABLE` | No | No | Auth GoTrue | `NOT_APPLICABLE` |

---

## 3. Políticas RLS Endurecidas en `20261202000002` (`SEC-INV-03`)

- **`public.is_active_account()` (estrictamente FAIL-CLOSED):** con `SET search_path = public, pg_temp` y envoltura transaccional `BEGIN; ... COMMIT;`, retorna `FALSE` ante `auth.uid() IS NULL`, perfil inexistente, `is_active IS NOT TRUE`, `token_valid_after IS NULL`, JSON malformado en `request.jwt.claims`, claim `iat` ausente, vacío o no numérico, error de conversión a `timestamptz`, o `iat < token_valid_after`. Solo retorna `TRUE` cuando todas las validaciones son satisfactorias. `get_user_role()` y `has_permission()` delegan en `is_active_account()`.
- **Nota de conteo (9 ítems iniciales → 11 políticas modificadas):** en el inventario inicial se listaron 9 ítems agrupando por tabla/caso (`drivers_select_policy` + `drivers_update_policy` y `ride_timeline_select_policy` + `ride_timeline_insert_policy`). Al desagregar por política individual en `20261202000002`, se envolvieron con `public.is_active_account() AND (...)` las **11** políticas heredadas con ramas `auth.uid()`:
  1. `companies_select_policy` (`public.companies`)
  2. `company_users_select_policy` (`public.company_users`)
  3. `customers_select_policy` (`public.customers`)
  4. `driver_settlement_items_select_policy` (`public.driver_settlement_items`)
  5. `driver_settlements_select_policy` (`public.driver_settlements`)
  6. `drivers_select_policy` (`public.drivers`)
  7. `drivers_update_policy` (`public.drivers`)
  8. `rides_select_policy` (`public.rides`)
  9. `ride_timeline_select_policy` (`public.ride_timeline`)
  10. `ride_timeline_insert_policy` (`public.ride_timeline`)
  11. `user_permissions_select_policy` (`public.user_permissions`)
- **Migraciones y rollbacks:**
  - `20261202000001_rbac_users_lifecycle_hardening.sql` + `rollback/20261202000001_rbac_users_lifecycle_hardening_rollback.sql`
  - `20261202000002_sec_inv_03_rls_and_jwt_cutoff_hardening.sql` + `rollback/20261202000002_sec_inv_03_rls_and_jwt_cutoff_hardening_rollback.sql` (orden obligatorio de reversión: `000002_rollback` → `000001_rollback`).

---

## 4. Estado de Hallazgos y Validaciones (2026-12-03)

| ID | Hallazgo | Estado Local | Estado Staging Remoto | Evidencia de Verificación |
|---|---|---|---|---|
| `SEC-INV-01` | `GET /api/admin/settings` sin `is_active` ni `token_valid_after` | `VERIFIED` | `PENDING` (deploy) | `RBAC-28`, `tsc --noEmit`, `lint`, `next build` |
| `SEC-INV-02` | Rutas API sin comprobación explícita de `token_valid_after` | `VERIFIED` | `PENDING` (deploy) | `RBAC-29`, `assertBackupAccess()` + `requireActiveApiUser()` en las 17 rutas de usuario |
| `SEC-INV-03` | Políticas RLS heredadas con ramas `OR ... auth.uid()` y corte JWT fail-closed en PostgREST/RPC | `VERIFIED` | `VERIFIED` (`20261202000002` aplicada en Staging) | PG17 local (`11/11` + rollbacks) + Staging remoto (`is_active_account_strict = true`, `11/11` políticas envueltas, `5/5` escenarios fail-closed en vivo) |
| `SEC-INV-04` | Aplicación remota de `20261202000001` y `20261202000002` en Staging (`sfasatzcowqwrtgsbagh`) | `NOT_APPLICABLE` | `VERIFIED` (aplicada 2026-12-03) | Preflight + backup (`23,574` bytes) + aplicación ordenada `000001`→`000002` + registro en `supabase_migrations.schema_migrations` + login real usuario de prueba + `_tmp_*` intactos |

---

## 5. `BRAIN_CHECKPOINT` — `SEC-INV-04` Aplicada en Staging (`2026-12-03`)

1. **¿Qué queríamos probar?** Que `20261202000001_rbac_users_lifecycle_hardening.sql` y `20261202000002_sec_inv_03_rls_and_jwt_cutoff_hardening.sql` se aplican limpiamente en Staging (`sfasatzcowqwrtgsbagh`), son compatibles con el esquema y las cuentas existentes, y activan `is_active_account()` fail-closed sin romper autenticación legítima ni objetos `_tmp_*`.
2. **¿Qué creíamos inicialmente?** Que el esquema de Staging cumplía las dependencias (`9` tablas, `0` usuarios sin perfil) y que ambas migraciones aplicarían en orden `000001`→`000002`.
3. **¿Qué hicimos?** Ejecutamos preflight (`sfasatzcowqwrtgsbagh`, PG `17.12`, `0` `auth.users` sin perfil, `2` admins), respaldamos funciones y políticas previas (`sec_inv_04_pre_backup.sql`, `23,574` bytes), aplicamos `000001` y `000002`, registramos `(version, name)` en `supabase_migrations.schema_migrations` en el formato exacto del proyecto, y validamos escenarios `is_active_account()`, login en vivo del usuario de prueba e integridad de `_tmp_*`.
4. **¿Qué evidencia obtuvimos?** `profiles` con las `7` columnas, `user_lifecycle_audit_log` con RLS, `5` RPCs/funciones creadas, `is_active_account_strict = true`, `11/11` políticas heredadas envueltas, `5/5` escenarios `is_active_account()` (`valid_active = true`, `missing_iat = false`, `malformed_json = false`, `non_numeric_iat = false`, `no_uid = false`), login real HTTP `200` con lectura RLS de perfil (`is_active = true`, `token_valid_after = -infinity`), y los `4` objetos `_tmp_*` + Hook `v5.1` intactos.
5. **¿Qué descubrimos?** Staging quedó alineado con el código local de `apps/jat-app` sin pérdida de acceso para cuentas existentes ni alteración de Production (`kttrzfwgccsukwkgogox`).
6. **¿Qué decisiones quedaron establecidas y cuáles siguen pendientes?** `SEC-INV-04` quedó aplicada y verificada en Staging; siguen **`PENDIENTE`** de aprobación humana `D-042`–`D-045` (revocación definitiva de `refresh_token` / `auth_epoch`) y el despliegue futuro autorizado a Vercel/Production.
7. **¿Qué queda por hacer?** Continuar QA funcional local contra Staging, y cuando se autorice, aprobar e implementar `D-042`–`D-045`.
