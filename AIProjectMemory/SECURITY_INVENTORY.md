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
| **Rutas API (`apps/jat-app/app/api/**/route.ts`)** | **19** archivos (23 handlers HTTP) + **1** callback (`/auth/callback`) | `VERIFIED` / `M-01` pendiente | `PENDING` (deploy preview) | **17/17** rutas API autenticadas validan `is_active` y `token_valid_after` vía `requireActiveApiUser()`. `/api/auth/login` (pública) implementa cookies SSR y anti-enumeración (`M-03`), con rate limiter distribuido (`M-01`) pendiente. `/api/cron/backup` usa `CRON_SECRET`. |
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
| `/api/company/rides` | `app/api/company/rides/route.ts` | `GET`, `POST` | Cookie + `requireActiveApiUser` | `CLIENT_USER` vinculado a `company_users` | **Sí** (`GET`, `POST`) | Parcial (`GET` llama `getCompanyRides()` con `getAdminClient()` / `service_role`; `POST` usa `createCorporateRide()` con `service_role` en insert) | Parcial (bypass en `GET`) | `company_users`, `rides`, RPCs corporativas | `RISK` (ver §7) |
| `/api/admin/settings` | `app/api/admin/settings/route.ts` | `GET`, `POST` | Cookie + `requireActiveApiUser` (`SEC-INV-01`, `SEC-INV-02`) | `GET`: usuario activo con JWT válido; `POST`: `SUPERADMIN` | **Sí** (`GET`, `POST`) | Sí (`GET` via `supabaseAdmin`) | `POST` vía RPC `supabaseServer` | `user_permissions`, `system_settings`, RPC `save_admin_system_settings_atomic` | `VERIFIED` |
| `/api/admin/backups` | `app/api/admin/backups/route.ts` | `GET` | `assertBackupAccess()` -> `requireActiveApiUser` | `SUPERADMIN`, `ADMIN` (si `ALLOW_ADMIN_BACKUP=true`) | **Sí** (vía `assertBackupAccess`) | Sí (`supabaseAdmin`) | No | `system_backups`, `system_settings` | `VERIFIED` |
| `/api/admin/backups/create` | `app/api/admin/backups/create/route.ts` | `POST` | `assertBackupAccess()` -> `requireActiveApiUser` | `SUPERADMIN`, `ADMIN` (si habilitado) | **Sí** (vía `assertBackupAccess`) | Sí (`supabaseAdmin`) | No | `system_backups`, `system_settings` | `VERIFIED` |
| `/api/admin/backups/download` | `app/api/admin/backups/download/route.ts` | `GET` | `assertBackupAccess()` -> `requireActiveApiUser` | `SUPERADMIN`, `ADMIN` (si habilitado) | **Sí** (vía `assertBackupAccess`) | Sí (`supabaseAdmin`) | No | `system_backups`, Storage `system-backups` | `VERIFIED` |
| `/api/admin/backups/settings` | `app/api/admin/backups/settings/route.ts` | `GET`, `POST` | `GET`: `assertBackupAccess()`; `POST`: `requireActiveApiUser` | `GET`: `SUPERADMIN`/`ADMIN`; `POST`: `SUPERADMIN` | **Sí** (`GET`, `POST`) | Sí (`supabaseAdmin`) | No | `system_settings` | `VERIFIED` |
| `/api/admin/backups/toggle-permanent` | `app/api/admin/backups/toggle-permanent/route.ts` | `POST` | Cookie + `requireActiveApiUser` | `SUPERADMIN` | **Sí** (`POST`) | Sí (`supabaseAdmin`) | No | `system_backups` | `VERIFIED` |
| `/api/admin/exports/gestion` | `app/api/admin/exports/gestion/route.ts` | `POST` | `assertBackupAccess()` -> `requireActiveApiUser` | `SUPERADMIN`, `ADMIN` (si habilitado) | **Sí** (vía `assertBackupAccess`) | Sí (`supabaseAdmin`) | No | `system_backups`, tablas operativas | `VERIFIED` |
| `/api/admin/companies/[companyId]/credentials` | `app/api/admin/companies/[companyId]/credentials/route.ts` | `GET`, `POST` | Cookie + `requireActiveApiUser` | `GET`: `SUPERADMIN`/`ADMIN`/`SUPERVISOR`; `POST`: `SUPERADMIN`/`ADMIN` | **Sí** (`GET`, `POST`) | Sí (`supabaseAdmin`) | Parcial (`companies` vía `supabaseServer`) | `company_users`, `profiles`, `companies` | `VERIFIED` |
| `/api/auth/login` | `app/api/auth/login/route.ts` | `POST` | Público (rate limit `M-01` + `resolveLoginAliasServerSide`) | Público (login dual NIT/correo) | `NOT_APPLICABLE` (emite sesión SSR) | Sí (`corporate-identity.ts`) | No | `profile_login_aliases`, `profiles`, `companies`, `company_users`, Auth GoTrue | `PARTIAL` (`M-03` y cookies SSR verificados en local; `M-01` distribuido pendiente) |
| `/api/auth/force-password-change` | `app/api/auth/force-password-change/route.ts` | `POST` | Cookie + `requireActiveApiUser` | Usuario activo con `must_change_password = true` | **Sí** (`POST`) | Sí (`supabaseAdmin`) | No | `profiles`, Auth GoTrue | `VERIFIED` |
| `/api/companies/send-liquidation-email` | `app/api/companies/send-liquidation-email/route.ts` | `POST` | `requireActiveApiUser` + `assertPasswordChangeNotRequired` + RPC `get_user_role()` | **Actual:** `SUPERADMIN`, `ADMIN`, `SUPERVISOR`, cualquier `CLIENT_USER` (su empresa). **Objetivo (`D-048`):** exclusivo `PRIMARY_ADMIN` + internos autorizados | **Sí** (`POST`) | No (`supabaseServer`) | Sí | `company_users`, `companies`, `company_payments`, RPC `get_user_role` | `RISK` (endpoint/JWT verificados; control `PRIMARY_ADMIN` `D-048` **no implementado**) |
| `/api/companies/send-statement-email` | `app/api/companies/send-statement-email/route.ts` | `POST` | `requireActiveApiUser` + `assertPasswordChangeNotRequired` + RPC `get_user_role()` | **Actual:** `SUPERADMIN`, `ADMIN`, `SUPERVISOR`, cualquier `CLIENT_USER` (su empresa). **Objetivo (`D-048`):** exclusivo `PRIMARY_ADMIN` + internos autorizados | **Sí** (`POST`) | No (`supabaseServer`) | Sí | `company_users`, `companies`, RPC `get_user_role` | `RISK` (endpoint/JWT verificados; control `PRIMARY_ADMIN` `D-048` **no implementado**) |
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
| `SEC-INV-01` | `GET /api/admin/settings` sin `is_active` ni `token_valid_after` | `VERIFIED` | `VERIFIED` (deploy `d5ae4aa` en Vercel Preview) | `RBAC-28`, `tsc --noEmit`, `lint`, `next build`, deploy `d5ae4aa` |
| `SEC-INV-02` | Rutas API sin comprobación explícita de `token_valid_after` | `VERIFIED` | `VERIFIED` (deploy `d5ae4aa` en Vercel Preview) | `RBAC-29`, `assertBackupAccess()` + `requireActiveApiUser()` en las 17 rutas de usuario, deploy `d5ae4aa` |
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

---

## 6. Cierre QA RBAC / FASE 3A (2026-12-04 — Preview `d5ae4aa`)

- **Deploy verificado:** `d5ae4aa8ac818a1f8eddeb2f9b313122335974d5` en `https://jatapp-git-staging-daniel-murichis-projects.vercel.app` (`success`), alineado con Staging (`20261202000001`, `20261202000002`, `20261203000001`).
- **Validaciones ejecutadas:** `QA-01` (`test_qa01_admin_create_route.mjs` aislado: `ADMIN -> ADMIN/SUPERADMIN = 403`, `createUserCalls=0`, `fromCalls=0`; no es petición HTTP remota contra Vercel), `QA-02` (`CREATED`, `audit_seq=5`, `Antonio Rios`), `QA-03` (`ROLE_CHANGED`, `audit_seq=6`, `Maite Campos` `ADMIN -> SUPERVISOR`) y `DEF-QA-02` (`get_driver_display_names()` en Staging).
- **Pendientes:** `DEF-QA-01` (`GET /api/admin/permissions` sin `profile_id` → `400` antes de `403`) y aprobación humana de `D-042`–`D-045`.

---

## 7. Bloqueo de Seguridad Prioritario: Aislamiento de Carreras y Tickets por Solicitante (`2026-12-06`)

> **ESTADO:** `RISK` / **BLOQUEO CRÍTICO** — El portal de solicitantes (`/company/users`, `REQUESTER`) **NO** debe habilitarse hasta resolver este aislamiento en Block 4A. **La separación por empresa (`company_id`) no sustituye el aislamiento por solicitante.**

Hallazgos verificados en el código actual (`d5ae4aa`):

1. **Servicio administrativo (`apps/jat-app/lib/services/corporate-rides.ts`):** `getCompanyRides(companyId)` usa `getAdminClient()` (`service_role`, bypass de RLS) y filtra únicamente `.eq('company_id', companyId)`. Asimismo, `createRide()` en `lib/services/rides.ts` (Central) inserta en `rides` con `company_id` sin pasar por `createCorporateRide()`.
2. **API (`apps/jat-app/app/api/company/rides/route.ts`):** `GET /api/company/rides` llama a `getCompanyRides(context.company.id)` sin verificar sub-rol corporativo ni filtrar por `REQUESTER` / `customer_id`, exponiendo todas las carreras de la empresa a cualquier `CLIENT_USER` vinculado.
3. **Endpoints financieros (`/api/companies/send-liquidation-email`, `/api/companies/send-statement-email`, `/company/reports`):**
   - **Verificación de existencia/JWT:** Los endpoints existen y validan `requireActiveApiUser` + `assertPasswordChangeNotRequired` + pertenencia a `company_users`.
   - **Brecha de autorización (`RISK` / pendiente de corrección):** Actualmente **cualquier `CLIENT_USER`** vinculado a la empresa puede acceder a ellos.
   - **Estado objetivo (`D-048`, todavía NO implementado):** Acceso exclusivo de `PRIMARY_ADMIN` y roles administrativos internos autorizados de MotoJAT (`SUPERADMIN`, `ADMIN`, `SUPERVISOR`), denegando explícitamente a `REQUESTER` y `LEGACY_SHARED`.
4. **RLS (`20261202000002_sec_inv_03_rls_and_jwt_cutoff_hardening.sql` y `20260913000000`):**
   - `rides_select_policy` permite a todo `CLIENT_USER` consultar cualquier carrera de su `company_id` sin aplicar el filtro personal de `D-039` (`rides.customer_id = active_membership.customer_id` + `root_company_id_snapshot`, Variante 5a, prohibido `created_by = auth.uid()` como bypass).
   - `corporate_tickets_select_policy` (`20260913000000`) permite independientemente a cualquier `CLIENT_USER` leer todos los `corporate_tickets` de su `company_id`, requiriendo endurecimiento paralelo vía `ride_id -> rides` (`D-039`).
   - `company_users_select_policy` restringe a `profile_id = auth.uid()`, y `public.company_users` aún no tiene `root_company_id`, `corporate_role` (`PRIMARY_ADMIN` / `REQUESTER` / `LEGACY_SHARED`), `is_active` ni `customer_id` canónico único por persona y matriz (`customers(user_id, company_id) WHERE user_id IS NOT NULL`).
   - Se requiere trigger `BEFORE INSERT` en `public.rides` para poblar `root_company_id_snapshot` en toda creación corporativa (portal y Central) e inmutabilidad `BEFORE UPDATE`.
5. **Enrutamiento y layout (`middleware.ts`, `app/(company)/layout.tsx`, `Sidebar.tsx`, `app/page.tsx`, `login/page.tsx`, `force-password-change/page.tsx`):** Tratan `CLIENT_USER` de forma plana y redirigen a `/company/account` sin separar `PRIMARY_ADMIN` vs `REQUESTER` (`D-046`–`D-048`).
6. **Referencia de diseño y decisiones formalizadas:** `AIProjectMemory/DECISIONS.md` (`D-018`, `D-033`, `D-038`, `D-039`, `D-046`–`D-048`, aún **`No implementada`** / **`Parcial`**) y `AIProjectMemory/CORPORATE_NAVIGATION_ARCHITECTURE_PROPOSAL.md`.

---

## 8. Consolidación `BLOCK 3` / `3.6` / `3.7` — Identidad Híbrida y Login Server-Side (`2026-12-06`, Entorno Local)

- **Implementación local completada:** `lib/services/corporate-identity.ts`, `app/api/auth/login/route.ts`, `lib/security/login-rate-limiter.ts`, `lib/services/auth.ts`, `app/api/admin/companies/[companyId]/credentials/route.ts`, `CorporateCredentialsModal.tsx`, y excepción HTTP estrictamente local en `lib/supabase/env-guard.ts` (`127.0.0.1`/`localhost`, solo server-side, `!isAuthorizedProductionDeployment()`, `JATAPP_ALLOW_LOCAL_HTTP_SUPABASE === 'true'`).
- **Evidencia real ejecutada (sin mocks):**
  - **PostgreSQL 16 real (`BLOCK 3.6`):** trigger `trg_normalize_profile_login_alias`, colisión concurrente `SQLSTATE 23505` en `uq_profile_login_aliases_active_norm` → `409 CONFLICT`, idempotencia y rollback de `20261125000003`.
  - **Next.js + GoTrue `v2.197.0` + PostgREST `v12.2.3` + PostgreSQL 16 (`BLOCK 3.7`):** cookies SSR reales `sb-*`, acceso a rutas protegidas, login dual NIT/correo real hacia mismo `profile_id`, fallback `@internal.motojat.com` → actualización a correo real conservando `auth.users.id`, preservación `LEGACY_SYNTHETIC`, anti-enumeración `401` (`M-03`) vs `409` admin (`D-035`), revocación por `token_valid_after`, `is_active = false` y logout GoTrue.
- **Pruebas estructurales y unitarias:** `test_block3_cp1_profile_login_aliases.mjs` (estática), `test_block3_identity_and_login.mjs` (unitaria con mocks + estática, `13/13`), `tsc --noEmit`, `npm run lint` (`0` errores) y `npm run build` (`PASS`).
- **Pendientes explícitos (NO cerrados):** `M-01` (rate limiter distribuido en Redis/Upstash o BD), validación controlada en Staging, certificación de Producción y pruebas E2E en navegador real.


