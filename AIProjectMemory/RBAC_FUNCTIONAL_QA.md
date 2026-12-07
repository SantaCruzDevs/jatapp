# RBAC_FUNCTIONAL_QA.md — QA Funcional RBAC en Supabase Staging (`JATapp`)

**Fecha:** 2026-12-03  
**Rama:** `staging` (`HEAD dc8d21e915e90b7c344f7f41cc21cf98e85d3186`)  
**Aplicación:** `apps/jat-app` (`npm run dev:staging` en `http://localhost:3000`)  
**Supabase Staging:** `sfasatzcowqwrtgsbagh` | **Production prohibida:** `kttrzfwgccsukwkgogox`  
**Manifiesto local (sin secretos en repo):** `scratch/qa_fixtures_manifest.json` (credenciales aisladas en `scratch/qa_fixtures_secrets.json`)

---

## 1. Inventario de Fixtures Materializados en Staging (`sfasatzcowqwrtgsbagh`)

*(Pre-snapshot previo a la provisión: `auth_users=35`, `profiles=35`, `drivers=20`, `companies=3`, `company_users=8`, `user_permissions=4`, `user_lifecycle_audit_log=0`. Cero colisiones.)*

| Correo Sintético | UUID | Rol | Tipo de Fixture | Estado actual |
|---|---|---|---|---|
| `qa.superadmin@qa-fixture.motojat.local` | `9af356b9-fa64-46d6-88df-8504375c4b61` | `SUPERADMIN` | `primary_rbac_role` | Activo |
| `qa.admin@qa-fixture.motojat.local` | `85e6a5f9-0f8a-4755-a93a-27a02200e975` | `ADMIN` | `primary_rbac_role` | Activo |
| `qa.supervisor@qa-fixture.motojat.local` | `3f0242ad-9850-4934-bc30-5889479abc37` | `SUPERVISOR` | `primary_rbac_role` | Activo |
| `qa.operator@qa-fixture.motojat.local` | `4dff4e5f-a62c-4c79-bbcf-d186832ddc66` | `OPERATOR` | `primary_rbac_role` | Activo |
| `qa.driver@qa-fixture.motojat.local` | `215af453-a23a-4c06-a41e-1d46f6b240bb` | `DRIVER` | `primary_rbac_role_with_driver` | Activo |
| `qa.client@qa-fixture.motojat.local` | `a3fc36ca-5540-4fd0-b96c-eab0bcd3d730` | `CLIENT_USER` | `primary_rbac_role_with_company` | Activo |
| `qa.subordinate@qa-fixture.motojat.local` | `b92aa541-1dd8-4972-acbb-559b29a2e5ae` | `OPERATOR` | `sacrificial_mutation_target` | Activo (`must_change_password=true` tras prueba de reset; `ban_duration: 'none'`) |

**Datos auxiliares creados:**
- `public.drivers`: `id = f75cb6c8-b99e-4cec-839c-84bc5a431fd6` (`profile_id = 215af453-...`, `movil_number = 21` asignado automáticamente por secuencia/default, `vehicle_plate = 'QA-9901'`).
- `public.companies`: `id = 481b1cca-e1eb-40e2-bdea-17342b9f44ba` (`business_name = 'QA Fixture Corp Staging'`, `nit = '999900001'`).
- `public.company_users`: `id = 250907e6-c607-45e5-b540-78eb5119bc36` (`company_id = 481b1cca-...`, `profile_id = a3fc36ca-...`).
- **Integridad previa conservada:** `probe.auth.staging@motojat.local` (`314a3e55-b0e1-492e-aa21-2bd60a98876b`) activo y objetos `_tmp_*` intactos.

---

## 2. Matriz de Casos Ejecutados en Vivo (6 Roles + `anon`)

| ID | Rol | Acción | Esperado | Observado | Evidencia | Estado |
|---|---|---|---|---|---|---|
| `RBAC-QA-01` | `SUPERADMIN` (`qa.superadmin`) | `GET /api/admin/users`, `/admin/settings`, auto-desactivación y auto-degradación | Ve los 6 roles, `/admin/settings` `200`, auto-mutación `403` | `GET /api/admin/users` `200` (6 roles), `/admin/settings` `200`, `self_deactivate` `403`, `self_demote` `403` | `qa_run_all_roles.mjs` | **`PASS`** |
| `RBAC-QA-02` | `ADMIN` (`qa.admin`) | `GET /api/admin/users`, crear `ADMIN`/`SUPERADMIN`, `POST /api/admin/settings`, asignar `*_CFG:*` | Oculta `ADMIN`/`SUPERADMIN`; todo intento privilegiado `403`/`400` | Visible `["CLIENT_USER","DRIVER","OPERATOR","SUPERVISOR"]`; `create_admin` `403`, `create_superadmin` `403`, `post_settings` `403`, `SYS_CFG:TEST` `400` | `qa_run_all_roles.mjs` | **`PASS`** |
| `RBAC-QA-03` | `SUPERVISOR` (`qa.supervisor` + `qa.subordinate`) | Alcance global en operativos, crear `ADMIN`, y mutaciones sobre `qa.subordinate` (`edit_profile`, `deactivate`, login bloqueado, `reactivate`, `reset_password`) | Solo ve `OPERATOR`/`DRIVER`/`CLIENT_USER`; crear `ADMIN` `403`; mutaciones `200` con `audit_seq` | Visible `["CLIENT_USER","DRIVER","OPERATOR"]`; `create_admin` `403`; `edit_profile` `200` (`audit_seq=1`), `deactivate` `200` (`audit_seq=2`, login bloqueado), `reactivate` `200` (`audit_seq=3`), `reset_password` `200` (`audit_seq=4`, `must_change_password=true`) | `qa_run_all_roles.mjs` | **`PASS`** |
| `RBAC-QA-04A` | `OPERATOR` (`qa.operator`) | Navegación `/operations`, bloqueo `/admin/users`, API `/api/admin/users` y RLS `profiles` | `/operations` `200`; `/admin/users` `307`; API `403`; `profiles` solo propio | `/operations` `200`, `/admin/users` `307 -> /operations`, `/api/admin/users` `403`, `profiles` `count=1` (`only_own=true`) | `qa_run_all_roles.mjs` | **`PASS`** |
| `RBAC-QA-04B` | `OPERATOR` (`qa.operator`) | Invocar RPC `get_driver_display_names()` | Retorna `driver_id`, `movil_number`, `full_name` | Falló inicialmente (`42804`); **tras aplicar `20261203000001`** retorna `21` filas (`p_search='QA Fixture Driver'` → `1` fila) con claves `["driver_id","full_name","movil_number"]` | `qa_run_all_roles.mjs` → `def_qa_02_execute.mjs` | **`PASS`** *(Corregido vía `DEF-QA-02`)* |
| `RBAC-QA-05` | `DRIVER` (`qa.driver`) | `/driver`, bloqueo `/admin/users` y `/operations`, `/api/admin/users`, RLS `drivers` y RPC `get_driver_display_names` | `/driver` `200`; `/admin/users` y `/operations` `307`; API `403`; `drivers` solo propio; RPC denegada | `/driver` `200`, `/admin/users` `307`, `/operations` `307`, `/api/admin/users` `403`, `drivers` `count=1` (`only_own=true`), RPC denegada (`42501`) | `qa_run_all_roles.mjs` | **`PASS`** |
| `RBAC-QA-06` | `anon` | Acceso sin cookie a `/api/admin/users`, `/api/admin/settings`, `/admin/users` | API `401`; página `307 -> /login` | `401`, `401`, `307 -> /login` | `qa_client_live.mjs` | **`PASS`** |
| `RBAC-QA-07` | `CLIENT_USER` (`probe.auth` + `qa.client`) | Acceso SSR a rutas admin/ops/driver vs `/company/rides` | Restringidas `307 -> /company/account`; `/company/rides` `200` | `307` en 6 rutas restringidas; `/company/rides` `200` | `qa_client_live.mjs` + `qa_run_all_roles.mjs` | **`PASS`** |
| `RBAC-QA-08` | `CLIENT_USER` | APIs admin (`users`, `settings` POST, `backups`) | HTTP `403` | Todas devolvieron `403` | `qa_client_live.mjs` | **`PASS`** |
| `RBAC-QA-09` | `CLIENT_USER` | `GET /api/admin/permissions` sin `profile_id` | HTTP `403` | Devolvió `400` (`"Se requiere el parámetro profile_id."`) antes de validar rol | `qa_client_live.mjs` | **`FAIL`** *(Baja)* |
| `RBAC-QA-10` | `CLIENT_USER` (`qa.client` + `probe.auth`) | RLS `companies`, `profiles`, `drivers`, `driver_settlements`, `user_lifecycle_audit_log`, RPC `get_driver_display_names` | `qa.client` ve solo `QA Fixture Corp Staging` (`1`); `probe.auth` ve `0` empresas; `drivers`/`settlements` `0`; `audit_log` y RPC denegados | `qa.client` `companies=1` (`481b1cca-...`); `probe.auth` `companies=0`, `drivers=0`, `settlements=0`, `audit_log` `permission denied`, RPC `42501` | `qa_run_all_roles.mjs` + `qa_client_live.mjs` | **`PASS`** |

---

## 3. Defectos Identificados (Sin Corregir en Esta Fase)

| ID | Prioridad | Descripción | Archivo / Evidencia |
|---|---|---|---|
| **DEF-QA-02** | **Alta** | `public.get_driver_display_names()` falla en Staging al invocarse (`"structure of query does not match function result type"` / SQLSTATE `42804`), porque `profiles.full_name` es `VARCHAR` y la función declara `full_name TEXT` sin cast `p.full_name::text`. Afecta a `OPERATOR`/`ADMIN` en `rides.ts` y `tickets.ts`. | `20261202000001_rbac_users_lifecycle_hardening.sql` L151 & L174 |
| **DEF-QA-01** | **Baja** | `GET /api/admin/permissions` valida `if (!profileId)` (`400`) antes de comprobar el rol (`403`). | `apps/jat-app/app/api/admin/permissions/route.ts` L25–39 |

---

## 4. Procedimiento de Desactivación Reversible (No Ejecutado — Fixtures Conservados para Revisión)

Cuando finalice la revisión manual, para desactivar los 7 fixtures sin borrar historial de auditoría (`user_lifecycle_audit_log`), ejecutar con `service_role` exclusivamente sobre los 7 UUIDs de `qa_fixtures_manifest.json` (solo Staging `sfasatzcowqwrtgsbagh`):
1. `admin.auth.admin.updateUserById(uid, { ban_duration: '876000h' })` para cada uno de los 7 UUIDs.
2. `admin.from('profiles').update({ is_active: false, token_valid_after: new Date().toISOString(), deactivation_reason: 'QA RBAC cleanup' }).in('id', fixtureUuids)`.
3. Verificar que `probe.auth.staging@motojat.local` y cuentas reales permanecen intactos.

---

## 5. `BRAIN_CHECKPOINT` (7 Preguntas)

1. **¿Qué queríamos probar?** La matriz RBAC completa de los 6 roles (`SUPERADMIN`, `ADMIN`, `SUPERVISOR`, `OPERATOR`, `DRIVER`, `CLIENT_USER`) + `anon` en Staging (`sfasatzcowqwrtgsbagh`) usando fixtures sintéticos aislados sin tocar cuentas reales.
2. **¿Qué creíamos inicialmente?** Que todas las funciones recién migradas (`SEC-INV-04`) operarían sin errores de tipos en Staging al probarlas desde los 6 roles.
3. **¿Qué hicimos?** Materializamos 7 cuentas sintéticas `@qa-fixture.motojat.local` + auxiliares (`drivers` `QA-9901` y `QA Fixture Corp Staging`), ejecutamos pruebas SSR/API/RLS en vivo para todos los roles y ejecutamos mutaciones de ciclo de vida únicamente sobre `qa.subordinate`.
4. **¿Qué evidencia obtuvimos?** `SUPERADMIN`, `ADMIN`, `SUPERVISOR`, `DRIVER`, `CLIENT_USER` y `anon` pasaron todas sus reglas (`audit_seq` `1..4` en `user_lifecycle_audit_log`, aislamiento total de `companies` y `drivers`); `OPERATOR` pasó rutas/API/`profiles` pero falló en `get_driver_display_names()` (`42804`).
5. **¿Qué descubrimos?** Un defecto real de prioridad **Alta** (`DEF-QA-02`: desajuste `VARCHAR` vs `TEXT` en `get_driver_display_names()`) y confirmamos `DEF-QA-01` (orden `400` vs `403` en `GET /api/admin/permissions`).
6. **¿Qué decisiones quedaron establecidas y cuáles siguen pendientes?** Fixtures conservados activos para revisión manual; queda **pendiente** autorizar la corrección de `DEF-QA-02` (migración correctiva con `p.full_name::text`) y `DEF-QA-01`, así como la desactivación o limpieza posterior de los fixtures.
7. **¿Qué queda por hacer?** Corregir `DEF-QA-02` tras autorización humana, revalidar `OPERATOR` (`RBAC-QA-04B`), y aprobar `D-042`–`D-045`.

---

## 6. Propuesta de Corrección `DEF-QA-02` (`20261203000001` — Pendiente de Autorización)

- **Causa raíz confirmada:** `20260904000000_initial_schema.sql` (L29) y `20260907000001_rbac_and_customers.sql` (L65) definen `public.profiles.full_name VARCHAR(255) NOT NULL`, mientras `20261202000001_rbac_users_lifecycle_hardening.sql` (L151, L174) declara `RETURNS TABLE (driver_id UUID, movil_number INT, full_name TEXT)` retornando `p.full_name` sin cast, provocando SQLSTATE `42804` (`"structure of query does not match function result type"`).
- **Archivos propuestos (sin aplicar a Supabase):**
  - Migración correctiva: `apps/jat-app/supabase/migrations/20261203000001_fix_get_driver_display_names_return_type.sql` (`p.full_name::text`, preservando `SECURITY DEFINER`, `STABLE`, `SET search_path = public, pg_temp`, `REVOKE`/`GRANT` y autorización `('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')`).
  - Rollback: `apps/jat-app/supabase/migrations/rollback/20261203000001_fix_get_driver_display_names_return_type_rollback.sql` (restaura la firma/cuerpo de `20261202000001` de forma atómica).
  - Prueba local: `apps/jat-app/scripts/test_def_qa_02_migration.mjs`.
- **Análisis de rollback:** `CREATE OR REPLACE FUNCTION` dentro de `BEGIN; ... COMMIT;` es reversible de forma instantánea y no destructiva sin alterar datos ni tablas; no toca `20261202000001` histórica.
- **Pruebas requeridas tras autorización y aplicación en Staging:**
  1. Retorno de columnas y tipos (`driver_id UUID`, `movil_number INT`, `full_name TEXT`) desde `OPERATOR` y `ADMIN`.
  2. Confirmación funcional con `qa.operator` y `qa.admin` (incluyendo búsqueda `p_search`).
  3. Confirmación de denegación `42501` para `qa.driver` (`DRIVER`) y `qa.client` (`CLIENT_USER`).

### `BRAIN_CHECKPOINT` — `DEF-QA-02` (7 Preguntas)

1. **¿Qué queríamos probar?** Confirmar la causa exacta del fallo `42804` en `public.get_driver_display_names()` y preparar una migración correctiva segura sin alterar la migración histórica ni tocar Supabase.
2. **¿Qué creíamos inicialmente?** Que `p.full_name` (`VARCHAR(255)`) era la causa del desajuste contra `full_name TEXT` en `RETURNS TABLE`.
3. **¿Qué hicimos?** Inspeccionamos `20260904000000`, `20260907000001`, `20261202000001`, `rides.ts` y `tickets.ts`, y creamos `20261203000001_fix_get_driver_display_names_return_type.sql`, su rollback y `test_def_qa_02_migration.mjs`.
4. **¿Qué evidencia obtuvimos?** Confirmado `full_name VARCHAR(255)` en esquema inicial frente a `full_name TEXT` en `RETURNS TABLE`; `test_def_qa_02_migration.mjs` (`5/5`), `test_rbac_users_normalization.mjs` (`31/31`) y `tsc --noEmit` (`exit 0`) pasaron localmente.
5. **¿Qué descubrimos?** Que el cast explícito `p.full_name::text` resuelve `42804` manteniendo intactos permisos, RLS y compatibilidad con `rides.ts` y `tickets.ts`.
6. **¿Qué decisiones quedaron establecidas y cuáles siguen pendientes?** Migración y rollback preparados localmente sin tocar `20261202000001`; queda **PENDIENTE** la autorización humana para aplicar `20261203000001` en Staging (`sfasatzcowqwrtgsbagh`) y ejecutar la revalidación en vivo.
7. **¿Qué queda por hacer?** Solicitar autorización humana para aplicar `20261203000001` en Staging y revalidar `RBAC-QA-04B` (`OPERATOR`, `ADMIN`, `DRIVER`, `CLIENT_USER`).

---

## 7. Ejecución `DEF-QA-02` en Staging (`20261203000001` — `VERIFIED`)

- **Preflight y respaldo:** confirmado destino `sfasatzcowqwrtgsbagh`, `already_applied = false`, firma previa sin cast; respaldo guardado en `scratch/def_qa_02_pre_backup.sql`.
- **Aplicación e historial:** aplicada `20261203000001_fix_get_driver_display_names_return_type.sql` (`BEGIN; ... COMMIT;`) y registrada en `supabase_migrations.schema_migrations` (`20261203000001 | fix_get_driver_display_names_return_type`).
- **Verificación de firma y privilegios:** `TABLE(driver_id uuid, movil_number integer, full_name text)`, `SECURITY DEFINER`, `STABLE`, `search_path=public, pg_temp`, `PUBLIC=f`, `anon=f`, `authenticated=t`, `service_role=t`.
- **Pruebas por rol en vivo (`def_qa_02_execute.mjs`):**
  - `OPERATOR` (sin filtro y con `p_search='QA Fixture Driver'`): **PASS** (`21` filas / `1` fila, claves `["driver_id","full_name","movil_number"]`).
  - `ADMIN`: **PASS** (`21` filas).
  - `SUPERVISOR`: **PASS** (`21` filas).
  - `DRIVER`: **PASS** (denegado `42501`: `"Permiso denegado para consultar nombres de motoqueros."`).
  - `CLIENT_USER`: **PASS** (denegado `42501`: `"Permiso denegado para consultar nombres de motoqueros."`).

### `BRAIN_CHECKPOINT` — Ejecución `DEF-QA-02` (7 Preguntas)

1. **¿Qué queríamos probar?** Que `20261203000001_fix_get_driver_display_names_return_type.sql` corrige el error `42804` en Staging (`sfasatzcowqwrtgsbagh`) manteniendo intactos permisos y denegaciones por rol.
2. **¿Qué creíamos inicialmente?** Que añadir `p.full_name::text` resolvería el desajuste contra `RETURNS TABLE (... full_name TEXT)` sin afectar consumidores ni RLS.
3. **¿Qué hicimos?** Verificamos preflight, respaldamos la definición previa, aplicamos `20261203000001`, registramos la versión en `schema_migrations` y ejecutamos la RPC con los 5 roles fixture en vivo.
4. **¿Qué evidencia obtuvimos?** `OPERATOR`, `ADMIN` y `SUPERVISOR` obtuvieron `21` filas (`1` con `p_search`) con exactamente 3 columnas (`driver_id`, `movil_number`, `full_name`), mientras `DRIVER` y `CLIENT_USER` recibieron `42501`.
5. **¿Qué descubrimos?** `DEF-QA-02` quedó resuelto en Staging sin modificar fixtures ni cuentas reales.
6. **¿Qué decisiones quedaron establecidas y cuáles siguen pendientes?** `20261203000001` aplicada y verificada en Staging; siguen pendientes `DEF-QA-01` (baja prioridad), la decisión sobre desactivar/conservar los 7 fixtures y la aprobación de `D-042`–`D-045`.
7. **¿Qué queda por hacer?** Continuar con la revisión humana de `D-042`–`D-045` o desactivar los fixtures QA cuando se autorice.

---

## 8. Cierre QA RBAC / FASE 3A (2026-12-04 — Vercel Preview `d5ae4aa`)

- **Commit desplegado en Vercel Preview (`https://jatapp-git-staging-daniel-murichis-projects.vercel.app`):** `d5ae4aa8ac818a1f8eddeb2f9b313122335974d5` (`d5ae4aa`), build/deployment `success` (`2026-12-04T19:53:17Z`).
- **Validación funcional manual en UI Preview (`ADMIN`):**
  - El selector de «Nuevo usuario» muestra exclusivamente `SUPERVISOR`, `OPERATOR`, `DRIVER` y `CLIENT_USER` (`ADMIN` y `SUPERADMIN` no aparecen).
  - Creado manualmente `Antonio Rios` (`SUPERVISOR`, `f89849b7-5c98-4602-bb37-93c053babbb6`), inicio de sesión exitoso.
  - `Maite Campos` (`a9ae6627-94a4-4428-9f94-e82cb63f0c87`) corregida de `ADMIN` a `SUPERVISOR`.

| ID | Tipo | Alcance / Registro | Evidencia | Resultado |
|---|---|---|---|---|
| **QA-01** | **Automatizada (aislada)** | Handler real `POST /api/admin/users` + `lib/rbac/user-management.ts` en `apps/jat-app/scripts/test_qa01_admin_create_route.mjs` | `ADMIN -> ADMIN` (`403`), `ADMIN -> SUPERADMIN` (`403`), `createUserCalls = 0`, `fromCalls = 0`, `globalThis.fetch` bloqueado, sin red/BD. *Nota: prueba aislada local, no petición HTTP remota contra Vercel.* | **`PASS`** |
| **QA-02** | **Manual + Auditoría BD** | Creación `SUPERVISOR` `Antonio Rios` (`f89849b7-5c98-4602-bb37-93c053babbb6`) | `user_lifecycle_audit_log`: `action = CREATED`, `audit_seq = 5`, `id = 08ffc39c-bab7-4694-b590-6f946480c221`, actor `a2e6c88f-0c24-4d3d-8427-d01c357e6144`, `2026-12-04T20:01:35.783094+00:00`. | **`PASS`** |
| **QA-03** | **Manual + Auditoría BD** | Cambio de rol `Maite Campos` (`a9ae6627-94a4-4428-9f94-e82cb63f0c87`) | `user_lifecycle_audit_log`: `action = ROLE_CHANGED`, `audit_seq = 6`, `id = 1deb7ca8-e65d-49fd-9bf4-6f6ceb375474`, `ADMIN -> SUPERVISOR`, actor `744256ef-fea4-42a2-a2cd-59adb84acae3`, `2026-12-04T20:02:48.740565+00:00`; perfil actual `role = SUPERVISOR`, `is_active = true`. | **`PASS`** |

### `BRAIN_CHECKPOINT` — Cierre QA RBAC / FASE 3A (7 Preguntas)

1. **¿Qué queríamos probar?** Que Vercel Preview (`d5ae4aa`) ejecuta las reglas RBAC `D-040`/`D-041` bloqueando `ADMIN -> ADMIN/SUPERADMIN`, ocultando esos roles en UI y registrando auditoría `CREATED` y `ROLE_CHANGED`.
2. **¿Qué creíamos inicialmente?** Que tras publicar `d5ae4aa` en `origin/staging`, la UI y el backend de Preview reflejarían el comportamiento ya validado localmente.
3. **¿Qué hicimos?** Verificamos el deployment `d5ae4aa`, validamos el selector UI en Preview como `qa.admin`, implementamos y ejecutamos la prueba de integración aislada `QA-01`, y consolidamos las evidencias manuales `QA-02` y `QA-03`.
4. **¿Qué evidencia obtuvimos?** `d5ae4aa` `success` en Vercel, UI sin opciones `ADMIN`/`SUPERADMIN`, `QA-01` `2/2 PASS` (`403`, `createUserCalls=0`, `fromCalls=0`), `QA-02` (`audit_seq=5`), y `QA-03` (`audit_seq=6`).
5. **¿Qué descubrimos?** La protección RBAC de `D-040`/`D-041` opera de extremo a extremo en Staging y Vercel Preview; `QA-01` acredita el handler real de forma aislada (no HTTP remoto contra Vercel por Vercel SSO).
6. **¿Qué decisiones tomamos?** Ninguna decisión nueva aprobada; `D-040` y `D-041` pasan a verificadas en Staging/Preview y `D-042`–`D-045` permanecen `PENDIENTE`.
7. **¿Qué queda pendiente?** Aprobación e implementación de `D-042`–`D-045` (revocación de `refresh_token`), corrección opcional de `DEF-QA-01` (`GET /api/admin/permissions`), gestión de los 18 archivos locales aún sin commit (tooling QA/docs) y limpieza/desactivación posterior de fixtures QA cuando se autorice.



