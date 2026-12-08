# NEXT_SESSION.md — Punto de Retoma Inmediato

- **Última actualización:** `2026-12-08T18:24:00-04:00`
- **Hash completo de `HEAD`:** `88b74523a2421ddd8335f5dab0b5e2198a75bb6a`
- **Rama actual:** `staging` (`origin/staging` sincronizada en `88b7452`)
- **Entorno verificado:** Supabase Staging (`sfasatzcowqwrtgsbagh`) + Vercel Preview (`https://jatapp-git-staging-daniel-murichis-projects.vercel.app`)
- **Production (`kttrzfwgccsukwkgogox`) y `apps/jat-demo`:** Intactos (`D-030`).

---

## 1. Estado Actual Consolidado

1. **Bloque `D-040` / `D-041` + `SEC-INV-01..04` + `DEF-QA-02` (`VERIFIED` en Staging y Vercel Preview):**
   - Migraciones aplicadas en Staging (`sfasatzcowqwrtgsbagh`): `20261202000001`, `20261202000002`, `20261203000001` (`DEF-QA-02`).
   - Deployment Vercel Preview `d5ae4aa`: `success` (`2026-12-04T19:53:17Z`).
   - **QA-01** (`apps/jat-app/scripts/test_qa01_admin_create_route.mjs`): prueba aislada sobre handler real `POST /api/admin/users` + `lib/rbac/user-management.ts` → `ADMIN -> ADMIN` (`403` PASS), `ADMIN -> SUPERADMIN` (`403` PASS), `createUserCalls = 0`, `fromCalls = 0`, sin red ni BD.
   - **QA-02** (`CREATED`, `audit_seq = 5`, `Antonio Rios` `SUPERVISOR`) y **QA-03** (`ROLE_CHANGED`, `audit_seq = 6`, `Maite Campos` `ADMIN -> SUPERVISOR`).
2. **Investigación Custom Access Token Hook (`B2–B7`):**
   - Completada en Staging (`_tmp_custom_access_token_hook_probe` restaurado a `v5.1`, objetos `_tmp_*` conservados).
   - Revisión en `AIProjectMemory/SESSION_REVOCATION_ARCHITECTURE_REVIEW.md` y `AIProjectMemory/D042_D045_APPROVAL_REVIEW.md` (`D-042`–`D-045` aún `PENDIENTE`).
3. **Formalización Arquitectónica Corporativa (`BRAIN_FORMALIZATION` `2026-12-06`):**
   - Formalizadas en `AIProjectMemory/DECISIONS.md`: `D-018` (`Parcial`), `D-033` (híbrida), `D-038` (confinamiento `LEGACY_SHARED`), `D-039` (aislamiento `REQUESTER` + Variante 5a + `corporate_tickets`), `D-046` (`/company/account` y `/company/users` sin `/company/admin`), `D-047` (`PRIMARY_ADMIN`) y `D-048` (exclusividad financiera).
   - Permanecen como **propuestas pendientes de aprobación formal** en `AIProjectMemory/ARCHITECTURAL_PROPOSALS.md`: Motor Geográfico/Tarifario y Motor de Asignación Automática.
   - Bloqueo de seguridad prioritario registrado en `AIProjectMemory/SECURITY_INVENTORY.md` §7.
4. **Implementación Local y Validación `BLOCK 3` / `3.6` / `3.7` / `3.10` / `3.10.1` (`2026-12-06`, solo local; Staging/Producción intactos):**
   - **`BLOCK 3`:** Resolución server-side de alias (`lib/services/corporate-identity.ts`), login SSR (`POST /api/auth/login`), eliminación de normalización client-side (`lib/services/auth.ts`), gestión de credenciales híbrida (`credentials/route.ts`).
   - **`BLOCK 3.6`:** Hardening `M-02` (`SQLSTATE 23505 -> 409`), `M-03` (anti-enumeración `401` en login público manteniendo `409` en gestión admin), `M-04` (modal habilitado sin NIT), interfaz `M-01` (`lib/security/login-rate-limiter.ts`), y prueba **real** de concurrencia/rollback en PostgreSQL 16 local (`PASS`).
   - **`BLOCK 3.7`:** Integración HTTP **real** local (Next.js + GoTrue `v2.197.0` + PostgREST `v12.2.3` + PostgreSQL 16): cookies SSR reales, login dual NIT/correo hacia mismo `profile_id`, fallback técnico → correo real conservando `auth.users.id`, `LEGACY_SYNTHETIC`, anti-enumeración, revocación por `token_valid_after`, `is_active = false` y logout GoTrue (`PASS`).
   - **`BLOCK 3.10` (M-01 Local):** Implementada arquitectura híbrida L1 In-Memory + L2 PostgreSQL (`LOGGED` `public.auth_login_rate_limits` + 3 RPCs atómicas en `20261206000001_auth_login_rate_limits.sql` + rollback) con Circuit Breaker local por instancia (`503` ante fallo sostenido L2). Verificado en PostgreSQL 16 real (concurrencia paralela 20x = `10` permitidas / `10` bloqueadas, rollback limpio), `test_block3_10_rate_limiting.mjs` (`PASS`), `test_block3_identity_and_login.mjs` (`13/13 PASS`), `test_block3_cp1_profile_login_aliases.mjs` (`PASS`), `tsc --noEmit` (`PASS`), `npm run lint` (`0` errores) y `npm run build` (`PASS`).
   - **`BLOCK 3.10.1` (Integración HTTP Real M-01):** Validado flujo completo `Next.js dev → POST /api/auth/login → HybridPostgresLoginRateLimiter → PostgREST → PostgreSQL 16` + GoTrue en entorno Docker aislado (`ALL_BLOCK3_10_1_HTTP_INTEGRATION_TESTS: PASS`: flujo normal, límites `ip`/`ip_id`/`id`, backoff progresivo, recuperación tras ventana, limpieza selectiva de `ip_id`, timeout L2 + caída real de PostgREST → `503` + recuperación automática, anti-spoofing `X-Forwarded-For`, rechazo `anon`/`authenticated`, compatibilidad `BLOCK 3`). Prueba adicional de independencia entre dos instancias de `HybridPostgresLoginRateLimiter` (`TWO_INSTANCE_INDEPENDENCE_TEST: PASS`).
   - **Limitaciones registradas (`BLOCK 3.11`):** La integración HTTP real usó `next dev` (no `next start`, porque `next build` inlina `NEXT_PUBLIC_SUPABASE_URL` de `.env.local`); `next dev` modificó localmente `apps/jat-app/next-env.d.ts` y `apps/jat-app/tsconfig.json` (pendientes de restauración antes de commit). `M-01` está validado localmente, **NO verificado en Staging ni Producción**.
   - **`BLOCK 3.14` (Controlled Cleanup & Local Validation — COMPLETADO):** Restaurados únicamente `apps/jat-app/next-env.d.ts` y `apps/jat-app/tsconfig.json` a `HEAD` (`d5ae4aa`), eliminando los artefactos de `next dev` (`./.next/dev/types/*` y `.next/dev/dev/types/**/*.ts`). Validado completamente con `pnpm exec next typegen` (`PASS`, sin re-ensuciar archivos), `pnpm exec tsc --noEmit` (`PASS`), `pnpm run lint` (`0` errores, `5` warnings preexistentes), `test_block3_cp1_profile_login_aliases.mjs` (`PASS`), `test_block3_identity_and_login.mjs` (`13/13 PASS`), `test_block3_10_rate_limiting.mjs` (`PASS`) y `pnpm run build` (`PASS`, `31/31` páginas, `.env.local` verificado con URL activa de Staging y `kttrzfwgccsukwkgogox` bloqueado por `env-guard`).
   - **Pendientes para `BLOCK 3.15`:** (1) separación en commits limpios (`BLOCK 3–3.10.1`, `CP2D QA tooling`, `AIProjectMemory/`); (2) consulta de solo lectura autorizada en Supabase Staging (`schema_migrations`, `to_regclass`, duplicados NIT) para definir Escenario A vs B antes de aplicar `20261206000001`.

---

## 2. Bloqueo Crítico de Seguridad

- **Aislamiento de carreras por solicitante (`REQUESTER`):** El portal de solicitantes (`/company/users`) **NO debe habilitarse** antes de corregir el aislamiento de datos (`D-039` + `company_users` sub-roles + `GET /api/company/rides` / `getCompanyRides` que hoy usa `service_role` + `rides_select_policy`). **La separación por empresa no sustituye el aislamiento por solicitante.**

---

## 3. Siguiente Etapa Acordada (Implementación / Despliegue Prohibido Hasta Autorización Independiente)

> **IMPORTANTE:** `BLOCK 4A` y `BLOCK 4B` permanecen **sin iniciar**. Ninguna acción sobre Staging o Producción está autorizada sin orden expresa.

1. **M-01 (`BLOCK 3.10` / `3.10.1`) validado localmente; pendiente validación controlada en Staging** tras autorización expresa para aplicar migraciones (`20261125000001..03`, `20261206000001`) y desplegar en rama `staging` / Vercel Preview.
2. **Preparar validación controlada en Staging**, con autorización independiente (considerando las 3 empresas con >1 `company_users` detectadas en `BLOCK3_PRECHECK` que devolverán `409 CONFLICT` hasta conciliación).
3. **Evaluar posteriormente `BLOCK 4A`** (membresías multi-sucursal, aislamiento `REQUESTER` y seguridad RLS/tickets) y luego **`BLOCK 4B`** (portales corporativos, invitaciones y navegación).
4. **Etapas posteriores pendientes de aprobación/autorización:** Motor geográfico/tarifario (`D-011`, `D-013`, `D-021`–`D-024`, previa decisión `D-031`), integración Kanban, motor de asignación automática (`SUPERADMIN` 2 switches) y QA integral E2E.

---

## 4. Otros Pendientes Vigentes

1. **Decisiones `D-042` a `D-045` (`PENDIENTE` de aprobación humana):** revocación definitiva de `refresh_token` (`D042_D045_APPROVAL_REVIEW.md`).
2. **Decisiones históricas pendientes:** `D-017`, `D-019` (`Ticket` en rutas sin tarifario fijo), `D-031` (proveedores geográficos), `D-032` (auto-asignación favoritos post-cotización manual). *(Nota: `D-018` quedó formalizada el `2026-12-06`).*
3. **Defecto menor `DEF-QA-01`:** `GET /api/admin/permissions` sin `profile_id` devuelve `400` antes de `403`.
4. **Mantenimiento de workspace y fixtures:** decidir limpieza de los 7 fixtures `@qa-fixture.motojat.local` en Staging y archivos locales de tooling QA aún sin commit.

---

## BLOCK 3.15A — SUPABASE STAGING READ-ONLY VERIFICATION

- **Fecha y hora de consulta:** `2026-12-06T15:56:00-04:00`
- **Project ref verificado:** `sfasatzcowqwrtgsbagh` (vía `DATABASE_URL` de `.env.staging`, sesión `default_transaction_read_only=on`; Producción `kttrzfwgccsukwkgogox` no tocada).
- **Historial real de migraciones (`supabase_migrations.schema_migrations >= '20261124000000'`):**
  - `20261124000001` (`save_admin_system_settings_atomic`) — **APLICADA**
  - `20261124000002` (`global_closing_fase_c1`) — **APLICADA**
  - `20261125000001` (`corporate_hierarchy_and_identity`) — **APLICADA**
  - `20261125000002` (`canonical_contracts_and_tariffs_resolution`) — **APLICADA**
  - `20261125000003` (`profile_login_aliases`) — **APLICADA**
  - `20261202000001` (`rbac_users_lifecycle_hardening`) — **APLICADA**
  - `20261202000002` (`sec_inv_03_rls_and_jwt_cutoff_hardening`) — **APLICADA**
  - `20261203000001` (`fix_get_driver_display_names_return_type`) — **APLICADA**
  - `20261206000001` (`auth_login_rate_limits`) — **NO APLICADA**
- **Existencia de objetos:**
  - Existen `public.companies` (con columnas de jerarquía), `public.company_users` (`id, company_id, profile_id, created_at` — sin `is_active`), `public.profiles` (`is_active`, `token_valid_after`, `must_change_password`), `public.profile_login_aliases` (`3` filas `NIT`), `normalize_company_nit(text)`, `set_company_parent_atomic`, `resolve_effective_company_contract`, `resolve_effective_corporate_fare`, `update_ride_status_atomic`, `normalize_profile_login_alias` y triggers asociados.
  - No existe `public.auth_login_rate_limits` ni sus 3 RPCs (`BLOCK 3.10`).
- **NIT duplicados:** `0` filas (sin duplicados normalizados).
- **Empresas multiusuario (`public.company_users`):** `3` empresas con `>1` usuario (`9c7072ec-d6da-45fb-9da0-70bc07373a7a`: `3`, `960337ac-6730-4833-8cac-5013596470d9`: `3`, `f0ed91c3-5580-43ff-ab24-0d7123556b1e`: `2`).
- **Inconsistencias / hallazgos:**
  - `ENVIRONMENTS.md` y `ROADMAP.md` estaban desactualizados respecto a `20261125000001`–`03` (que **sí** están aplicadas en Staging).
  - `apps/jat-app/supabase/.temp/project-ref` local apunta a `kttrzfwgccsukwkgogox` (Producción): **riesgo crítico** si se ejecutara `supabase db push` sin verificar/re-vincular.
- **Escenario:** **ESCENARIO A** (las tres `20261125*` ya están aplicadas y consistentes).
- **Recomendación técnica y pendientes para `BLOCK 3.15B`:**
  - Aplicar únicamente `20261206000001_auth_login_rate_limits.sql` en Staging (`sfasatzcowqwrtgsbagh`) tras autorización expresa, evitando usar `supabase` CLI vinculado a `.temp/project-ref` de Producción; conciliar/decidir manejo de las `3` empresas multiusuario (`409`); preparar commits aislados y despliegue en Vercel Preview.

---

## BLOCK 3.15B — MIGRATION REVIEW & DEPLOYMENT PREPARATION

- **Resultado de auditoría:** **APROBADO CON OBSERVACIONES** (migración `20261206000001_auth_login_rate_limits.sql` y rollback listos técnicamente; despliegue sujeto a autorización expresa y procedimiento seguro sin Supabase CLI).
- **Auditoría SQL, RLS, Privilegios y RPCs:**
  - Tabla `LOGGED` `public.auth_login_rate_limits` (`bucket_key PK`, `scope CHECK ('ip','ip_id','id')`, índice `idx_auth_login_rate_limits_expires_at`, limpieza oportunista `LIMIT 100` sobre expirados).
  - RLS habilitado con política exclusiva `auth_login_rate_limits_service_role_all` para `service_role`; `REVOKE ALL` para `PUBLIC, anon, authenticated` en tabla y las 3 RPCs `SECURITY DEFINER` (`SET search_path = public, pg_temp`, nombres cualificados `public.auth_login_rate_limits`, sin SQL dinámico).
  - Atomicidad garantizada mediante `INSERT ... ON CONFLICT (bucket_key) DO UPDATE`.
- **Compatibilidad TypeScript / SQL (`login-rate-limiter.ts` + `route.ts`):**
  - Coinciden `ip=30`, `ip_id=10`, `windowMs=60000`, `failureWindowMs=900000`, backoff `ip_id` (`8->60s`, `12->300s`, `16->900s`), `id` global (`20->60s`, `30->300s`), `l2TimeoutMs=1500`, Circuit Breaker (`5` fallos/`60s`, abierto `30s`, `503` + `Retry-After`), L1 estricto (`5` IP, `3` IP+ID) y limpieza selectiva de `ip_id` tras login exitoso.
  - **Observación menor (BAJO):** umbrales `12` y `16` están fijos en SQL mientras `p_ip_id_threshold` (`8`) es parametrizable.
- **Rollback (`20261206000001_auth_login_rate_limits_rollback.sql`):** Completo y en orden seguro (`DROP FUNCTION` x3 → `DROP POLICY` → `DROP INDEX` → `DROP TABLE`). Si se ejecuta con datos activos, elimina contadores históricos de rate limit sin afectar otras tablas.
- **Estado Staging (`sfasatzcowqwrtgsbagh`, PostgreSQL `17.12`) y riesgo `project-ref`:**
  - Roles `anon`, `authenticated`, `service_role` (`rolbypassrls = t`), `authenticator`, `postgres` verificados; `auth_login_rate_limits` y las 3 RPCs aún no existen.
  - **Hallazgo CRÍTICO de operación:** `apps/jat-app/supabase/.temp/project-ref` apunta a Producción (`kttrzfwgccsukwkgogox`). Prohibido usar `supabase db push` mientras exista ese vínculo; aplicar exclusivamente vía `psql` con `DATABASE_URL` de `.env.staging` verificado + registro en `supabase_migrations.schema_migrations` (solo tras autorización).
- **Empresas multiusuario (`3` empresas en `company_users`):**
  - Las `3` (`960337ac...`: 3, `9c7072ec...`: 3, `f0ed91c3...`: 2) tienen `CLIENT_USER` y `is_active = TRUE` en `profiles`, y cada una ya posee `1` alias activo en `profile_login_aliases` (`active_alias_count = 1`), por lo que `/api/auth/login` por NIT resuelve vía `alias_nit`, mientras gestión administrativa puede devolver `409` si intenta auto-gestionar credenciales con múltiples candidatos (`D-035`). La migración `20261206000001` no altera este comportamiento.
- **Matriz de pruebas e inventario Git:** Preparados para ejecución futura tras autorización; commits deben separar `BLOCK 3–3.10.1`, `AIProjectMemory/` y `CP2D QA tooling`.

---

## BLOCK 3.15C — FINAL SQL CORRECTNESS & MIGRATION SAFETY AUDIT

- **Verificación `DELETE LIMIT`:** La migración **no** usa `DELETE ... LIMIT 100` directo; implementa subconsulta válida PostgreSQL 17 (`WHERE bucket_key IN (SELECT bucket_key FROM public.auth_login_rate_limits WHERE expires_at < v_now LIMIT 100)`). Validada transaccionalmente en **PostgreSQL 17** (`PG17_TX_AND_CLEANUP_PASS`: borra 100 de 120 expiradas y preserva bloqueos activos).
  - **Hallazgo MEDIO (race teórico bajo `READ COMMITTED`):** Si una transacción concurrente refresca `expires_at` de una fila ya expirada justo entre la subconsulta y el `DELETE` externo, el `DELETE` externo no re-evalúa `AND expires_at < v_now` ni usa `FOR UPDATE SKIP LOCKED`. No bloquea Staging, pero se deja documentada la mejora opcional (`AND expires_at < v_now` / `FOR UPDATE SKIP LOCKED`).
- **`SECURITY DEFINER` y `search_path`:** En Staging (`nspacl` de `public`), solo `pg_database_owner` tiene `CREATE`; `anon` y `authenticated` solo tienen `USAGE` y no pueden invocar las 3 RPCs. `SET search_path = public, pg_temp` (con `pg_temp` al final y tablas cualificadas `public.auth_login_rate_limits`) es seguro en este contexto; mejora opcional futura (`BAJO`): `SET search_path = pg_catalog, public` o `''` con cualificación explícita.
- **Historial `supabase_migrations.schema_migrations`:** Columnas reales en Staging: `version text NOT NULL`, `statements text[]`, `name text`. Como `apps/jat-app/supabase/.temp/project-ref` apunta a Producción (`kttrzfwgccsukwkgogox`), no usar Supabase CLI; al autorizarse `BLOCK 3.16`, ejecutar la migración en transacción única (`BEGIN; ... INSERT INTO supabase_migrations.schema_migrations(version, name) VALUES ('20261206000001', 'auth_login_rate_limits') ON CONFLICT (version) DO NOTHING; COMMIT;`) vía `psql` directo a `DATABASE_URL` de `.env.staging`.
- **Rollback y transacciones:** Tanto la migración como el rollback son 100% transaccionales (`BEGIN; ... COMMIT;` verificado en PG17, `PG17_ROLLBACK_EXIT=0`).
- **Recomendación:** **LISTO PARA AUTORIZACIÓN DE APLICACIÓN EN STAGING** (`20261206000001_auth_login_rate_limits.sql` únicamente vía `psql` a `sfasatzcowqwrtgsbagh`).

---

## BLOCK 3.15D — FINAL HARDENING BEFORE STAGING AUTHORIZATION

- **Correcciones implementadas en `20261206000001_auth_login_rate_limits.sql`:**
  1. Limpieza oportunista en `check_login_rate_limit_atomic` endurecida con `ORDER BY expires_at ASC LIMIT 100 FOR UPDATE SKIP LOCKED` y `AND expires_at < v_now` en el `DELETE` exterior.
  2. `SET search_path = pg_catalog, public` en las 3 RPCs `SECURITY DEFINER`.
- **Evidencia de pruebas PostgreSQL 17 (`postgres:17-alpine` aislado, desechado):**
  - Migración y rollback ejecutados transaccionalmente (`BEGIN; ... COMMIT;`), `PG17_RESIDUAL_OBJECTS: tables=0 functions=0`.
  - `PG17_HARDENED_SCHEMA_AND_CLEANUP_PASS`: `search_path=pg_catalog, public` verificado en las 3 RPCs, ACLs efectivos (`anon`/`authenticated` denegados, `service_role` habilitado), limpieza limitada a 100 filas preservando bloqueos activos.
  - `PG17_CONCURRENCY_PASS`: 20 llamadas paralelas sobre misma cubeta (`10` permitidas, `10` bloqueadas, `attempts = 20`).
- **Verificación READ-ONLY de `supabase_migrations.schema_migrations` en Staging (`sfasatzcowqwrtgsbagh`):**
  - `schema_migrations_pkey` (`PRIMARY KEY (version)`, `UNIQUE INDEX` sobre `version`): `ON CONFLICT (version)` es 100% válido.
  - Registro `20261206000001`: `0 rows` (no aplicada). **Confirmado explícitamente que Staging NO fue modificado.**
- **Pendiente para `BLOCK 3.16`:** Autorización expresa del usuario para aplicar `20261206000001_auth_login_rate_limits.sql` vía `psql` a `sfasatzcowqwrtgsbagh` (sin usar Supabase CLI) y preparar commits/despliegue Preview.

---

## BLOCK 3.16 — CONTROLLED STAGING MIGRATION (COMPLETADA)

- **Migración aplicada en Supabase Staging (`sfasatzcowqwrtgsbagh`):** `20261206000001_auth_login_rate_limits.sql` ejecutada dentro de transacción única `BEGIN; ... COMMIT;` vía `psql` directo usando `.env.staging` (`STAGING_MIGRATION_EXIT=0`, `SCHEMA_MIGRATIONS_INSERT_OK: rows=1`).
- **Evidencia de identidad y recuperación previa:** `db=postgres`, `PostgreSQL 17.12`, `wal_level=logical`, `pg_stat_archiver` (`archived_count=769`, `failed_count=0`).
- **Verificación posterior (`POST_VERIFY_EXIT=0`):**
  - Tabla `public.auth_login_rate_limits` (`LOGGED`, `relrowsecurity=t`), índices `auth_login_rate_limits_pkey` e `idx_auth_login_rate_limits_expires_at`, política `auth_login_rate_limits_service_role_all` (`{service_role}`).
  - Las 3 RPCs (`check_login_rate_limit_atomic`, `record_login_failure_atomic`, `clear_login_failure_atomic`) con `SECURITY DEFINER` y `search_path=pg_catalog, public`.
  - Privilegios efectivos: `anon` y `authenticated` = `false` en tabla y 3 RPCs; `service_role` = `true`.
  - Registro `20261206000001 | auth_login_rate_limits` confirmado en `supabase_migrations.schema_migrations`.
  - Prueba funcional controlada (`STAGING_RPC_SMOKE_TEST_PASS`) ejecutada en Staging dentro de `BEGIN; ... ROLLBACK;` (`rows_after_rollback = 0`).
- **Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo`:** Intactos.
- **Pendiente:** Preparar commits aislados en `staging`, despliegue en Vercel Preview y smoke tests HTTP/E2E en Staging tras autorización expresa.

---

## BLOCK 3.17 — STAGING LOGIN & DISTRIBUTED RATE LIMITING INTEGRATION

- **Estado:** Integración real ejecutada entre **2 instancias locales `next start` (`127.0.0.1:3015` y `3016`, build de producción)** → `POST /api/auth/login` → `HybridPostgresLoginRateLimiter` → **PostgREST Staging (`https://sfasatzcowqwrtgsbagh.supabase.co`)** → **PostgreSQL `17.12` Staging**. *(Vercel Preview `https://jatapp-git-staging-daniel-murichis-projects.vercel.app` sigue en `d5ae4aa`, `GET /api/auth/login -> 302`, sin push de `BLOCK 3–3.10.1` aún).*
- **Resultados `PASS` en Staging real (identificadores sintéticos `b317-*`):**
  - Disponibilidad PostgREST (`200` `service_role`, `401` `anon`) y visibilidad OpenAPI de las 3 RPCs confirmadas.
  - `STAGING_A_B_BACKOFF_AND_PERSISTENCE`: `8` fallos (`401` anti-enumeración) alternando instancias A/B → fila Staging `8|true` (`blocked_until IS NOT NULL`) → 9.º intento HTTP `429` con `Retry-After`.
  - `STAGING_IP_LIMIT_30`: `30` intentos alternando A/B → 31.º intento `429`.
  - `STAGING_GLOBAL_ID_LIMIT_20`: `20` fallos desde `20` IPs distintas alternando A/B → IP 21 `429`.
  - `STAGING_HEADER_ANTI_SPOOFING`: `X-Forwarded-For` rotado no evade `x-real-ip` (`429`).
  - `STAGING_CONCURRENT_A_B`: `12` solicitudes paralelas entre A/B → `10` `401`, `2` `429`.
  - Limpieza sintética verificada: `PRECHECK 0/115` → `deleted=111, remaining=0` en `public.auth_login_rate_limits`.
- **Resultados `PASS` locales (validación técnica y resiliencia):**
  - `test_block3_cp1_profile_login_aliases.mjs` (`PASS`), `test_block3_identity_and_login.mjs` (`13/13 PASS`), `test_block3_10_rate_limiting.mjs` (`PASS`), `pnpm exec tsc --noEmit` (`0`), `pnpm run lint` (`0` errores, `5` warnings), `pnpm run build` (`0`). Resiliencia (timeout L2, Circuit Breaker `503`, recuperación) validada localmente en `BLOCK 3.10.1` / unit tests.
- **`NOT TESTED` en Staging remoto (por restricciones):** login válido/cookies SSR/rutas protegidas/logout (sin cuenta de prueba autorizada sin alterar usuarios) y caída inducida de PostgREST en Staging.
- **Pendiente para `BLOCK 3.18`:** autorización expresa para commits aislados en `staging`, push y validación smoke/E2E sobre Vercel Preview.

---

## BLOCK 3.18 — CONTROLLED GIT PREPARATION & VERCEL PREVIEW READINESS

- **Auditoría Git:** Rama `staging`, `HEAD` `d5ae4aa8ac818a1f8eddeb2f9b313122335974d5`, `git diff --cached` vacío, `36` entradas exactas (`13 M`, `23 ??`), `next-env.d.ts` y `tsconfig.json` limpios.
- **Clasificación completa (`A`–`G`):**
  - **A (Implementación BLOCK 3, 7 archivos):** `app/api/auth/login/route.ts`, `lib/services/corporate-identity.ts`, `lib/security/login-rate-limiter.ts`, `lib/services/auth.ts`, `lib/supabase/env-guard.ts`, `app/api/admin/companies/[companyId]/credentials/route.ts`, `CorporateCredentialsModal.tsx`.
  - **B (Migración + rollback BLOCK 3.10, ya aplicada en Staging):** `20261206000001_auth_login_rate_limits.sql` y `rollback/20261206000001_auth_login_rate_limits_rollback.sql` *(NO re-aplicar en Staging)*.
  - **C (Pruebas BLOCK 3, 2 archivos):** `scripts/test_block3_identity_and_login.mjs`, `scripts/test_block3_10_rate_limiting.mjs`.
  - **D (ProjectBrain `AIProjectMemory/`, 12 archivos):** `4 M` + `8 ??`.
  - **E (CP2D QA tooling & docs, 11 archivos):** `package.json`, `.env.example`, `docs/CP2D/ENV_STRATEGY.md`, `scripts/qa-env-guard.ts`, `run-dev-staging.mjs`, `test_capacity_qa.ts`, `test_etapa1_validation.ts`, `test_reassignment_qa.ts`, `test_def_qa_02_migration.mjs`, `test_qa01_admin_create_route.mjs`, `test_rbac_users_normalization.mjs`.
  - **F (Preexistentes ajenos, 2 archivos):** `apps/jat-app/AGENTS.md`, `apps/jat-app/CLAUDE.md`.
  - **G (Generados/temporales):** `0` en Git.
- **Secuencia propuesta de commits (sin ejecutar):**
  1. `feat(auth): implement hybrid corporate identity and SSR login (BLOCK 3)` (Grupo A, sin dependencias externas).
  2. `feat(db): add distributed login rate limits migration and rollback (BLOCK 3.10)` (Grupo B, ya aplicada en Staging).
  3. `test(auth): add BLOCK 3 identity, login and distributed rate limiting unit tests` (Grupo C).
  4. `chore(qa): isolate CP2D staging QA tooling and env guards` (Grupo E, opcional separado — `test_*_qa.ts` dependen de `qa-env-guard.ts`).
  5. `docs(memory): sync AIProjectMemory through BLOCK 3.18` (Grupo D; Grupo F opcional).
- **Vercel Preview Readiness:** `env-guard.ts` es 100% compatible con Preview (`VERCEL_ENV=preview` bloquea Producción `kttrzfwgccsukwkgogox` y permite `sfasatzcowqwrtgsbagh` HTTPS); push a `staging` despliega Preview sin afectar Producción.
- **Recomendación:** **LISTO PARA AUTORIZACIÓN DE COMMIT/PUSH** *(hacia `staging` / Vercel Preview, sin ejecutar hasta autorización expresa).*

---

## BLOCK 3.19 — CONTROLLED COMMITS & PUSH TO STAGING (COMPLETADO)

- **Commits aislados creados y pusheados a `origin/staging` (`d5ae4aa..88b7452`):**
  1. `1a024345796ce9321b3e9d91533d7da3163ea9d9` — `feat(auth): implement hybrid corporate identity and distributed login protection` (`7` archivos: `app/api/auth/login/route.ts`, `lib/services/corporate-identity.ts`, `lib/security/login-rate-limiter.ts`, `lib/services/auth.ts`, `lib/supabase/env-guard.ts`, `app/api/admin/companies/[companyId]/credentials/route.ts`, `CorporateCredentialsModal.tsx`).
  2. `5a23739093f8da564778861fa9bfed8a414bbb2d` — `feat(db): add distributed login rate limiting migration` (`2` archivos: `20261206000001_auth_login_rate_limits.sql` + rollback).
  3. `6179199696c4010f76f591070f1f56617b72a23e` — `test(auth): add identity login and rate limiting coverage` (`2` archivos: `test_block3_identity_and_login.mjs`, `test_block3_10_rate_limiting.mjs`).
  4. `87a0406e1b0236fecb386b2c065d2460e12493a9` — `docs(memory): document BLOCK 3 authentication implementation` (`12` archivos de `AIProjectMemory/`).
  5. `88b74523a2421ddd8335f5dab0b5e2198a75bb6a` — `chore(qa): isolate staging QA tooling` (`11` archivos `CP2D`).
- **Validaciones pre-push (`VAL_EXITS: t1=0 t2=0 t3=0 tsc=0 lint=0 build=0`):** todas `PASS` (`0` errores).
- **Post-push:** `origin/staging` = `88b74523a2421ddd8335f5dab0b5e2198a75bb6a`; `origin/main` intacto (`098b442edfa260dc060b7362eab6ad4f80b40d29`); Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo` intactos; working tree restante tras el push únicamente `apps/jat-app/AGENTS.md` y `apps/jat-app/CLAUDE.md` (más este registro en `NEXT_SESSION.md`).
- **Vercel Preview:** URL `https://jatapp-git-staging-daniel-murichis-projects.vercel.app` protegida por Vercel SSO (`401 vercel_auth_callback`), sin `vercel` CLI local; verificación visual/dashboard y smoke tests en Preview pendientes tras acceso autenticado en Vercel.

---

## BLOCK 3.20.1 — CORPORATE IDENTITY CONFLICT INVESTIGATION (FARMACORP)

- **Causa raíz confirmada (solo lectura en Staging `sfasatzcowqwrtgsbagh`):**
  - `Farmacorp` (`company_id = 960337ac-6730-4833-8cac-5013596470d9`, `NIT = 123456789`, `email = admin@farmacorp.bo`) tiene **3 usuarios legítimos** en `public.company_users` con `profiles.role = 'CLIENT_USER'`:
    1. `2ecf7ed5-6ef1-438a-80df-3e60810cc10a` (`Admin Farmacorp`, `admin@farmacorp.bo`, con alias `NIT` activo `ccdaa467...`).
    2. `5cbe9853-7eb3-4ae2-8c6c-d93e41b22593` (`Solicitante Farmacorp 1`, `solifarma1@farmacorp.bo`, sin alias).
    3. `6d359936-313f-4b60-8d52-0747abfb5ec0` (`Solicitante Farmacorp 2`, `solifarma2@farmacorp.bo`, sin alias).
  - No son duplicados accidentales ni cuentas `LEGACY_SYNTHETIC`: corresponden a 1 administrador corporativo (`PRIMARY_ADMIN` lógico) + 2 solicitantes (`REQUESTER` lógicos).
  - `resolveDeterministicCorporateProfile()` en `app/api/admin/companies/[companyId]/credentials/route.ts` cuenta todos los `CLIENT_USER` de `company_users` sin consultar `profile_login_aliases` ni existir aún `corporate_role` (`BLOCK 4A`), devolviendo `409 MULTIPLE_CORPORATE_ACCOUNTS_CONFLICT`.
- **Pendiente de decisión/autorización del usuario (sin cambios aplicados):**
  - NO desactivar ni borrar a `Solicitante Farmacorp 1` / `2`.
  - Evaluar autorización para: (a) ajuste en `resolveDeterministicCorporateProfile()` para resolver unívocamente por alias `NIT` activo único en `profile_login_aliases` antes de emitir `409`, y/o (b) implementar `corporate_role` (`PRIMARY_ADMIN` vs `REQUESTER`) en `BLOCK 4A` (`D-018` / `D-047`).

---

## BLOCK 3.20.2 + BLOCK 4A — ARCHITECTURE AUDIT & IMPLEMENTATION PLAN

- **BLOCK 3.20.2 (Propuesta técnica auditada, sin implementar):**
  - En `resolveDeterministicCorporateProfile()` (`app/api/admin/companies/[companyId]/credentials/route.ts`), cuando `clientCandidates.length > 1` y la empresa posee `normalizedNit`, consultar `profile_login_aliases` (`alias_type = 'NIT'`, `alias_normalized = normalizedNit`, `is_active = TRUE`, `company_id = companyId`) intersectado con `clientCandidates` activos (`profiles.is_active !== false`). Si hay exactamente `1` coincidencia verificada, resolver exclusivamente ese perfil administrativo; si hay `0` o `>1` coincidencias, conservar `409` (`D-035`). Diseñada matriz de `10` casos unitarios locales sin datos remotos.
- **BLOCK 4A (Auditoría real y plan por fases, sin implementar):**
  - **Estado real en Staging (`sfasatzcowqwrtgsbagh`):** `company_users` solo tiene `(id, company_id, profile_id, created_at)` sin `corporate_role`, `root_company_id`, `customer_id` ni `is_active`; no existen `company_user_branches`, `company_invitations` ni `rides.root_company_id_snapshot`. `/company/users` es actualmente una vista informativa estática y `/api/company/rides` aún filtra por `company_id` sin aislamiento por solicitante (`D-039`).
  - **Decisiones aprobadas aplicables:** `D-018`, `D-025`–`D-028`, `D-033`–`D-039`, `D-046`–`D-048`.
  - **Propuestas nuevas pendientes de aprobación humana:** (1) schema `company_users` + `company_user_branches` + `company_invitations` + `rides.root_company_id_snapshot` trigger/backfill; (2) RPCs transaccionales de invitación/aceptación/revocación y protección del último `PRIMARY_ADMIN` (`D-028`); (3) eliminación del bypass `service_role` en `getCompanyRides()` y RLS `rides`/`corporate_tickets` antes de habilitar UI `/company/users`.
  - **Próximos pasos:** (1) autorizar e implementar `BLOCK 3.20.2` para desbloquear Farmacorp; (2) revisar y aprobar el diseño por fases de `BLOCK 4A` (Fase 4A-1 Datos/RLS → Fase 4A-2 Aislamiento `rides`/`corporate_tickets` → Fase 4A-3 Invitaciones/Membresías/Sucursales API → Fase 4A-4 UI y navegación `D-046`).

---

## BLOCK 3.20.2 — IMPLEMENTACIÓN LOCAL CONTROLADA (COMPLETADA)

- **Cambio implementado (`apps/jat-app/lib/services/corporate-identity.ts` y `apps/jat-app/app/api/admin/companies/[companyId]/credentials/route.ts`):**
  - `resolveDeterministicCorporateProfile()` mantiene el comportamiento para `0` o `1` `CLIENT_USER`.
  - Con múltiples `CLIENT_USER`, exige `normalizedNit` válido, consulta `profile_login_aliases` (`alias_type = 'NIT'`, `alias_normalized = normalizedNit`, `company_id = companyId`, `is_active = true`), intersecta con perfiles `CLIENT_USER` activos (`is_active !== false`) de esa empresa y exige exactamente `1` coincidencia (validando `auth.users` y `D-033`/`D-038`). `0` o `>1` coincidencias conservan HTTP `409` (`D-035`); error de consulta falla cerrado (`500`). No modifica ni promueve solicitantes.
- **Evidencias locales (`B3202_EXITS: t0=0 t1=0 t2=0 t3=0 tsc=0 lint=0 build=0`):**
  - `scripts/test_block3_20_2_credentials_resolution.mjs`: **PASS (`10/10` escenarios)** (incluyendo Farmacorp con 2 solicitantes, duplicados, sin alias, admin/alias desactivados, NIT/empresa distinta, sin NIT, `LEGACY_SYNTHETIC` y fallo cerrado en error BD).
  - `test_block3_cp1_profile_login_aliases.mjs` (`PASS`), `test_block3_identity_and_login.mjs` (`13/13 PASS`), `test_block3_10_rate_limiting.mjs` (`PASS`), `tsc --noEmit` (`0`), `eslint` (`0` errores, `5` warnings preexistentes), `next build` (`0`, `31/31` páginas).
- **Diseño actualizado propuesto para `BLOCK 4A` *(PROPUESTA PENDIENTE DE APROBACIÓN, NO IMPLEMENTADA)*:**
  - Un `PRIMARY_ADMIN` por matriz, administración consolidada de solicitantes, asignación de cada `REQUESTER` a 1 o varias sucursales, credenciales independientes por `REQUESTER`, protección del último `PRIMARY_ADMIN` (`D-028`), desactivación lógica preservando historial, invitaciones transaccionales con `token_hash` (TTL 72h, `D-037`), **tabla relacional `company_invitation_branches` en evaluación en lugar de arrays de sucursales**, y aislamiento RLS obligatorio en `rides` y `corporate_tickets` (`D-039`) antes de abrir UI.
- **Decisiones pendientes y próximos pasos:**
  1. Autorizar commit y push de `BLOCK 3.20.2` (y actualización de `NEXT_SESSION.md`) a `origin/staging` para verificar Farmacorp en Vercel Preview.
  2. Aprobar formalmente el modelo relacional (`company_invitation_branches` + DDL) para iniciar `BLOCK 4A`.
