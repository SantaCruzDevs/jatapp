# FASE 07B — BLOQUE 0: AUDITORÍA TÉCNICA DE CIERRE (READ-ONLY)

- **Fecha:** `2026-12-22`
- **Modalidad:** `READ-ONLY` (cero modificaciones de código, SQL, RLS, rollback, configuraciones o datos)
- **Rama / HEAD:** `staging` · `b51bcb5c7ab2be3c79db2cdc2b1c2ee020d430cc`
- **Entorno verificado:** Supabase Staging (`sfasatzcowqwrtgsbagh`) — Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo` intactos.
- **Dictamen Final:** **`PASS WITH OBSERVATIONS`**

---

## 1. Resumen Ejecutivo

La auditoría técnica independiente del **Bloque 0 de FASE 07B** confirma que el hardening de identidad implementado en `public.handle_new_user()`, `public.protect_profile_security_columns()`, `public.accept_company_invitation_atomic(TEXT)` y los endpoints administrativos/invitación de `apps/jat-app` es **técnicamente sólido, fail-closed y compatible con FASE 05 y `D-063`**.

No se encontraron vulnerabilidades de escalación de privilegios ni regresiones en RLS o triggers. Se emite **`PASS WITH OBSERVATIONS`** debido a:
1. Presencia de **6 registros residuales** (`QA F07B B0 ...`) en `public.companies` en Staging dejados por el script de prueba.
2. Ausencia de prueba HTTP directa contra los 3 Route Handlers Next.js modificados y de `signUp()` `anon` directo (bloqueado por `over_email_send_rate_limit` 429 en Staging, cubierto vía `admin.createUser` sobre el mismo trigger).

---

## 2. Estado Git

- **Rama:** `staging`
- **HEAD:** `b51bcb5c7ab2be3c79db2cdc2b1c2ee020d430cc`
- **Archivos funcionales modificados en `apps/` (`5`):**
  - `apps/jat-app/app/api/admin/users/route.ts` (`+1`)
  - `apps/jat-app/app/api/admin/companies/[companyId]/credentials/route.ts` (`+1`)
  - `apps/jat-app/app/api/auth/accept-invitation/route.ts` (`+114/-6`)
  - `apps/jat-driver/lib/app/router.dart` (`+8/-8`)
  - `apps/jat-driver/lib/features/shell/presentation/driver_shell_screen.dart` (`+9/-9`)
- **Migración y pruebas nuevas (untracked):**
  - `apps/jat-app/supabase/migrations/20261222000002_f07b_b0_identity_hardening.sql`
  - `apps/jat-app/supabase/migrations/rollback/20261222000002_f07b_b0_identity_hardening_rollback.sql`
  - `apps/jat-app/scripts/test_f07b_b0_identity_hardening.mjs`
  - `apps/jat-app/scripts/test_f07b_b0_staging_regression.mjs`
- Todos los cambios previos y archivos untracked se encuentran preservados.

---

## 3. Archivos Auditados

- Migraciones: `20261222000002_f07b_b0_identity_hardening.sql` y su rollback exacto.
- Backend: `app/api/admin/users/route.ts`, `app/api/admin/companies/[companyId]/credentials/route.ts`, `app/api/auth/accept-invitation/route.ts`, `lib/auth/require-active-user.ts`.
- SQL en vivo (Staging `sfasatzcowqwrtgsbagh` `READ-ONLY`): `handle_new_user()`, `protect_profile_security_columns()`, `enforce_profile_update_security()`, `accept_company_invitation_atomic(TEXT)`, `is_active_account()`, `is_session_valid_for_cutoff()`, y `pg_policies` de `public.profiles`.
- Pruebas y documentación: `test_f07b_b0_identity_hardening.mjs`, `test_f07b_b0_staging_regression.mjs`, `FASE07B_BLOCK0_IMPLEMENTATION_REPORT.md`, `DECISIONS.md`, `FASE07B_IMPLEMENTATION_PLAN.md`.

---

## 4. Evaluación de `public.handle_new_user()`

Verificado en Staging (`prosecdef = true`, `owner = postgres`, `search_path = pg_catalog, public, pg_temp`, `acl = {postgres=X,service_role=X}`):
1. Ignora completamente `raw_user_meta_data->>'role'`.
2. Inserta siempre `role = 'CLIENT_USER'` e `is_active = FALSE`.
3. Solo lee `full_name` / `name` / `email` con fallback `'Usuario JAT'`; no toca columnas de seguridad ni privilegios.
4. `ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name` preserva `role` e `is_active` si el perfil ya existe.
5. **Vías alternativas:** `profiles_insert_policy` y `profiles_update_policy` bloquean `INSERT`/`UPDATE` no autorizados por RLS; `protect_profile_security_columns()` y `enforce_profile_update_security()` bloquean alteración de columnas de seguridad o roles por `authenticated`.

---

## 5. Evaluación de Creación Administrativa

1. **`POST /api/admin/users`:** Mantiene `requireActiveApiUser()`, `canAccessUserManagement(activeRole)`, `canAssignTargetRole()` y `D-063` en Mode A y Mode B (`complete_driver_profile`). Mode A ahora incluye explícitamente `is_active: true` en el `upsert` a `public.profiles`.
2. **`POST /api/admin/companies/[companyId]/credentials`:** Mantiene validaciones de `PRIMARY_ADMIN` y ahora incluye explícitamente `is_active: true` en el `upsert` a `public.profiles`.
3. **Ventana entre `createUser()` y `upsert`:** Durante los milisegundos entre `auth.admin.createUser()` y `profiles.upsert()`, `handle_new_user()` deja el perfil en `is_active = FALSE` (**fail-closed**). Si `upsert` falla, `auth.admin.deleteUser()` revierte la cuenta.
4. **Auto-elevación:** Bloqueada tanto en BFF (`canAssignTargetRole`) como en trigger `enforce_profile_update_security()` (`OLD.id = auth.uid()`).

---

## 6. Evaluación de Invitaciones Corporativas (`accept_company_invitation_atomic`)

1. **Token y vigencia:** Valida token no vacío, hash SHA-256 (`extensions.digest`), `FOR UPDATE` sobre `company_invitations`, y estados `REVOKED` / `ACCEPTED` / `EXPIRED` (`expires_at <= clock_timestamp()`).
2. **Correspondencia de identidad:** Valida `lower(btrim(v_inv.invited_email)) = v_user_email` (`42501 INVITATION_EMAIL_MISMATCH`).
3. **Prevención de reutilización / carreras:** Bloqueo de fila `FOR UPDATE` en `profiles` y `company_invitations` + `pg_advisory_xact_lock(2026112501)` evita doble aceptación concurrente.
4. **Activación condicionada:** Solo tras superar **todas** las validaciones anteriores activa `is_active = TRUE` mediante `pg_catalog.set_config('jat.allow_invitation_activation', '1', true)` y lo resetea a `'0'` inmediatamente después.
5. **Protección contra bajas administrativas:** Rechaza `42501 UNAUTHORIZED` si `v_is_active IS NOT TRUE AND (v_deactivated_at IS NOT NULL OR v_deactivation_reason IS NOT NULL)`.
6. **Nota sobre auditoría:** `accept_company_invitation_atomic` registra `accepted_by`, `accepted_at` y `status = 'ACCEPTED'` en `company_invitations` (comportamiento histórico preservado; no escribe en `user_lifecycle_audit_log`).

---

## 7. Compatibilidad con FASE 05

- `requireActiveApiUser()` (`apps/jat-app/lib/auth/require-active-user.ts`) no fue relajado: mantiene `is_active !== false`, `token_valid_after`, `session_id` e `is_session_valid_for_cutoff()`.
- `accept_company_invitation_atomic` y `POST /api/auth/accept-invitation` replican la validación exacta de `iat` y `session_id` contra `token_valid_after` y `auth.sessions.created_at`.
- `is_active_account()` y `is_session_valid_for_cutoff()` permanecen intactos en Staging (`prosecdef = true`).
- Cuentas inactivas continúan bloqueadas en PostgREST (`is_active_account() = FALSE`), BFF y logout global.

---

## 8. Auditoría RLS y Privilegios (Verificada en Staging)

- `handle_new_user`: `prosecdef = true`, `search_path = pg_catalog, public, pg_temp`, `acl = {postgres=X,service_role=X}` (`PUBLIC` y `anon` y `authenticated` revocados).
- `accept_company_invitation_atomic`: `prosecdef = true`, `search_path = pg_catalog, public, extensions`, `acl = {postgres=X,authenticated=X}` (`PUBLIC` y `anon` revocados).
- `protect_profile_security_columns`: `prosecdef = false`, `search_path = public, pg_temp`. Aunque `jat.allow_invitation_activation = '1'` es una variable de sesión, el trigger exige **además** `current_user IN ('postgres', 'supabase_admin')`, `OLD.is_active IS FALSE`, `OLD.deactivated_at IS NULL` y `NEW.role = 'CLIENT_USER'`, haciendo imposible su explotación directa por `authenticated` o `anon`.
- Políticas RLS de `profiles` (`profiles_select_policy`, `profiles_update_policy`, `profiles_insert_policy`, `profiles_delete_policy`): intactas y protegidas por `is_active_account()`.

---

## 9. Evaluación de Migración y Rollback

- **Orden e idempotencia:** `CREATE OR REPLACE FUNCTION` + `REVOKE/GRANT` explícitos; aplicada limpiamente en Staging después de `20261222000001`.
- **Registros existentes:** No altera filas existentes en `public.profiles` (`39` usuarios / `39` perfiles / `21` drivers intactos).
- **Rollback (`20261222000002_f07b_b0_identity_hardening_rollback.sql`):** Restaura las 3 funciones (`handle_new_user`, `protect_profile_security_columns`, `accept_company_invitation_atomic`) a su estado previo sin pérdida de datos. **Advertencia:** revertirlo reintroduce la lectura de `raw_user_meta_data->>'role'` en `handle_new_user()`, por lo que no debe revertirse si existe registro público habilitado.

---

## 10. Evaluación de Pruebas

- **`test_f07b_b0_identity_hardening.mjs` (PG17 `DB` + `DB_RB`):** Verifica con precisión los 15 casos en PostgreSQL 17 aislado y valida el rollback en `DB_RB` (`F07B_B0_PG17_ALL_PASS`).
- **`test_f07b_b0_staging_regression.mjs` (Staging `sfasatzcowqwrtgsbagh`):**
  - **Lo que sí validó realmente:** `handle_new_user()` en Staging frente a 6 variantes de `user_metadata` vía `auth.admin.createUser`, `upsert` administrativo `is_active = true`, `accept_company_invitation_atomic` (invitación válida, expirada, inexistente, email distinto, FASE 05 `token_valid_after`, `is_active_account()` antes/después) con limpieza total de usuarios (`qa_residual = 0`).
  - **Limitaciones detectadas:**
    1. `auth.signUp()` directo desde cliente `anon` no pudo completarse por `over_email_send_rate_limit` (429) en GoTrue Staging.
    2. Dejó **6 filas residuales** en `public.companies` (`QA F07B B0 ...`) de ejecuciones abortadas y/o fallo de borrado en `companies`.
    3. No ejecutó peticiones HTTP contra los Route Handlers Next.js (`/api/auth/accept-invitation`, `/api/admin/users`, `/api/admin/companies/[companyId]/credentials`).

---

## 11. Hallazgos Confirmados

| ID | Severidad | Descripción |
| :--- | :---: | :--- |
| **AUD-B0-01** | **MEDIO** | Existen **6 empresas sintéticas residuales** (`QA F07B B0 ...`) en `public.companies` en Staging (`sfasatzcowqwrtgsbagh`) de las corridas de `test_f07b_b0_staging_regression.mjs`. (`auth.users`, `profiles` y `drivers` están limpios: `39/39/21`, `qa_residual = 0`). |
| **AUD-B0-02** | **BAJO** | No se ejecutó prueba HTTP end-to-end contra `POST /api/auth/accept-invitation`, `POST /api/admin/users` (Mode A) y `POST /api/admin/companies/[companyId]/credentials` después de los cambios; su validación actual se basa en `tsc`/`eslint` (`0`) y pruebas directas del RPC/trigger en PG17 y Staging. |
| **AUD-B0-03** | **INFO** | `auth.signUp()` `anon` directo quedó pendiente en Staging por límite de envío de emails (`429`); el trigger `handle_new_user()` sí fue verificado vía `admin.createUser` (mismo `AFTER INSERT ON auth.users`). |

---

## 12. Riesgos y Escenarios No Cubiertos

- Flujo HTTP completo de `/auth/accept-invitation` con cookie `HttpOnly` (`jat_invitation_token`) para un usuario `is_active = false`.
- Limpieza automática en `test_f07b_b0_staging_regression.mjs` cuando `companies` tiene restricciones o errores previos de ejecución.

---

## 13. Correcciones Recomendadas (Sin Implementar)

1. Con autorización de escritura en Staging, eliminar las 6 filas residuales `QA F07B B0 ...` en `public.companies` (y corregir `cleanup()` en `test_f07b_b0_staging_regression.mjs` para verificar `error` al borrar `companies`).
2. Ejecutar una prueba HTTP controlada en Next.js local/Preview contra `POST /api/auth/accept-invitation` (usuario `is_active = false` + cookie de invitación) y `POST /api/admin/users` (Mode A).

---

## 14. Matriz de Resultados

| Área / Control | Resultado | Evidencia |
| :--- | :---: | :--- |
| A. `handle_new_user()` (ignora metadata, `CLIENT_USER`, `is_active=false`) | **PASS** | Staging `pg_proc` + PG17 + Staging tests 1–7 |
| B. Creación administrativa (`/api/admin/users`, `credentials`, `D-063`) | **PASS** | Código verificado + `tsc`/`eslint` `0` + Staging tests 8–9 |
| C. Invitaciones corporativas (`accept_company_invitation_atomic`) | **PASS** | PG17 + Staging RPC tests 10–13 |
| D. Compatibilidad FASE 05 (`token_valid_after`, `session_id`) | **PASS** | `requireActiveApiUser` intacto + PG17 + Staging test 14 |
| E. Privilegios SQL y RLS (`GRANT`/`REVOKE`, `SECURITY DEFINER`, `search_path`) | **PASS** | Inspección `pg_proc` y `pg_policies` en Staging |
| F. Migración y Rollback | **PASS** | Aplicada en Staging + PG17 `DB_RB` |
| G. Evidencia de pruebas y limpieza Staging | **PASS WITH OBSERVATIONS** | **Actualización cierre (`2026-12-22`, [FASE07B_BLOCK0_CLOSURE_REPORT.md](FASE07B_BLOCK0_CLOSURE_REPORT.md)):** `6` empresas `QA F07B B0` eliminadas (`0` residuos, `39/39/21` intacto) y pruebas HTTP `B1`/`B2`/`B3` (`HTTP_F07B_B0_ALL_PASS`). Pendiente `auth.signUp()` `anon` directo por `429`. |

---

## 15. Dictamen Final

**`PASS WITH OBSERVATIONS`**

El **Bloque 0 de FASE 07B** cumple con los objetivos de seguridad e integridad y **no presenta fallos críticos**. Se recomienda limpiar las 6 empresas sintéticas residuales en Staging y ejecutar la prueba HTTP de `/api/auth/accept-invitation` antes o al inicio de la validación E2E del Bloque 1, esperando nueva autorización expresa del usuario para continuar.
