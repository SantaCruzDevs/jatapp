# STAGING_RECOVERY_AUDIT.md — Auditoría y Recuperación Local de Staging (`JATapp`)

**Fecha:** 2026-12-03  
**Rama:** `staging` (`HEAD dc8d21e915e90b7c344f7f41cc21cf98e85d3186`)  
**Aplicación:** `apps/jat-app` (`apps/jat-demo` intacto)  
**Staging autorizado:** `sfasatzcowqwrtgsbagh` | **Production prohibida:** `kttrzfwgccsukwkgogox`

---

## 1. Mapa de Entornos (Fase 1)

| Archivo / Origen | Proyecto Supabase | Uso real | Estado pre-auditoría | Estado post-corrección |
|---|---|---|---|---|
| `apps/jat-app/.env.local` | `sfasatzcowqwrtgsbagh` (Staging) | `next build` / `next start` / `next dev` | OK | OK (sin cambios) |
| `apps/jat-app/.env.development.local` | `sfasatzcowqwrtgsbagh` (Staging) | `next dev` y scripts QA | **Tenía BOM UTF-8 (`\uFEFF`)** corrompiendo clave 1 | **Corregido** (BOM eliminado con respaldo previo) |
| `apps/jat-app/.env.staging` | `sfasatzcowqwrtgsbagh` (Staging) | `dev:staging` y `qa-env-guard.ts` | **`DATABASE_URL` empezaba con `ostgresql://`** | **Corregido** (`postgresql://`, respaldo previo) |
| `apps/jat-app/.env.example` | `sfasatzcowqwrtgsbagh` (placeholder) | Plantilla | OK | OK |
| `client.ts` / `server.ts` / `middleware.ts` | Vía `assertSafeSupabaseUrl` | Browser y Server SSR | Fail-closed (sin placeholders) | OK (sin cambios) |
| `vercel.json` (raíz) | N/A | Rewrite a `apps/jat-demo` si root=raíz; Vercel `jat-app` usa Root Directory `apps/jat-app` | Informativo | OK (sin cambios) |

---

## 2. Hallazgos, Riesgos y Correcciones Aplicadas (Fases 2 y 3)

1. **BOM UTF-8 en `apps/jat-app/.env.development.local` (Riesgo Alto para scripts QA):**
   - *Hallazgo:* el archivo iniciaba con `\uFEFF`, provocando que `parseEnvFile` leyera la primera clave como `\uFEFFNEXT_PUBLIC_SUPABASE_URL` y dejara `NEXT_PUBLIC_SUPABASE_URL` indefinida en scripts como `test_auth_flow.ts`, `test_operations_mandatory_fields.ts` y `test_operations_tarifario.ts`.
   - *Corrección:* respaldado en `env_backup_phase3/.env.development.local.bak` (fuera del repo) y eliminado el BOM. Además se endureció `apps/jat-app/scripts/qa-env-guard.ts` con `.replace(/^\uFEFF/, '')`.
2. **Esquema `DATABASE_URL` roto en `apps/jat-app/.env.staging` (Riesgo Medio):**
   - *Hallazgo:* `DATABASE_URL` tenía el prefijo `ostgresql://` en lugar de `postgresql://`.
   - *Corrección:* respaldado en `env_backup_phase3/.env.staging.bak` y corregido a `postgresql://` (apuntando exclusivamente a `sfasatzcowqwrtgsbagh`).
3. **`apps/jat-app/scripts/run-dev-staging.mjs` roto en ESM (Riesgo Alto para arranque `dev:staging`):**
   - *Hallazgo:* usaba `__dirname` en un módulo `.mjs`, causando `ReferenceError: __dirname is not defined`.
   - *Corrección:* reemplazado con `fileURLToPath(import.meta.url)` y `path.dirname(...)`.
4. **Scripts QA y artefactos antiguos:**
   - `test_auth_flow.ts`, `test_operations_mandatory_fields.ts`, `test_operations_tarifario.ts`, `check_profiles.ts` y `test_sec05_e2e_flow.ts` ya usan `assertSafeSupabaseUrl` (no apuntan a Production), aunque leen `.env.development.local` manualmente en vez de `loadStagingQaEnv()`.
   - `scripts/etapa1_results.json` es un registro histórico antiguo que menciona `kttrzfwgccsukwkgogox` (solo archivo de log JSON, no ejecutable).
5. **Desfase remoto en Staging (`SEC-INV-04` — BLOQUEANTE PARA QA COMPLETO):**
   - GoTrue Staging responde HTTP `200` (`v2.199.0`), pero la inspección de solo lectura en PostgreSQL Staging confirmó que **`20261202000001_rbac_users_lifecycle_hardening.sql` y `20261202000002_sec_inv_03_rls_and_jwt_cutoff_hardening.sql` aún NO están aplicadas** (`apply_user_lifecycle_mutation = f`, `get_driver_display_names = f`, `token_valid_after = f`, `is_active = f`).
   - Por lo tanto, **no se declara Staging completamente listo para QA funcional de RBAC/ciclo de vida** hasta autorizar la aplicación de dichas migraciones.

---

## 3. Validación Ejecutada (Fase 4)

- `npx tsc --noEmit -p apps/jat-app/tsconfig.json`: **PASS** (`exit 0`).
- `npm --prefix apps/jat-app run lint`: **PASS** (`0` errores, `5` warnings preexistentes).
- `npm --prefix apps/jat-app run build`: **PASS** (`exit 0`, Turbopack, 30/30 páginas estáticas + rutas dinámicas; cargó `.env.local` hacia Staging).
- `node apps/jat-app/scripts/test_rbac_users_normalization.mjs`: **PASS (`31/31`)**, incluyendo `RBAC-19` (bloqueo de `kttrzfwgccsukwkgogox` en `env-guard`).
- Conectividad Staging verificada (`phase4_verify_env.mjs`): `dev_local_bom_fixed = true`, `staging_db_scheme_fixed = true`, `run_dev_staging_syntax_ok = true`, `staging_auth_health = 200`, `browser_client_anon_reachable = RLS_ACTIVE(42501)`, `server_client_service_role_ok = true`.

---

## 4. `BRAIN_CHECKPOINT` (7 Preguntas)

1. **¿Qué queríamos probar?** Si la configuración local de `apps/jat-app`, sus clientes browser/server, scripts de arranque y scripts QA estaban aislados de forma segura hacia Staging (`sfasatzcowqwrtgsbagh`) y listos para QA funcional.
2. **¿Qué creíamos inicialmente?** Que `.env.local`, `.env.staging`, `.env.development.local` y `dev:staging` ya funcionaban limpiamente tras el aislamiento `ENV-GUARD`.
3. **¿Qué hicimos?** Auditamos archivos `.env*`, `vercel.json`, `next.config.ts`, `client.ts`, `server.ts`, `env-guard.ts` y todos los scripts de `apps/jat-app/scripts/`, respaldamos y corregimos localmente el BOM de `.env.development.local`, el esquema `postgresql://` en `.env.staging`, `__dirname` en `run-dev-staging.mjs` y manejo de BOM en `qa-env-guard.ts`, y validamos `tsc`, `lint`, `build`, `RBAC 31/31` y conectividad Staging.
4. **¿Qué evidencia obtuvimos?** `tsc` `0`, `eslint` `0` errores, `next build` `0`, `RBAC 31/31`, GoTrue Staging HTTP `200`, lectura `profiles` con `service_role` exitosa en `sfasatzcowqwrtgsbagh` y confirmación en PostgreSQL Staging de que `20261202000001`/`000002` aún no están aplicadas (`f|f|f|f`).
5. **¿Qué descubrimos?** Tres fallos locales reales (BOM UTF-8 en `.env.development.local`, `ostgresql://` en `.env.staging`, `__dirname` ESM en `run-dev-staging.mjs`) y el bloqueo remoto pendiente `SEC-INV-04` (migraciones `20261202*` pendientes en Staging).
6. **¿Qué decisiones quedaron establecidas y cuáles siguen pendientes?** Se consolidó el aislamiento local sin tocar Production ni `apps/jat-demo`; sigue **PENDIENTE** la autorización para aplicar `20261202000001` y `20261202000002` en Staging (`SEC-INV-04`) y la aprobación de `D-042`–`D-045`.
7. **¿Qué queda por hacer?** Autorizar y aplicar `20261202000001`/`000002` en Staging, migrar los 5 scripts QA legacy a `qa-env-guard.ts` (opcional de limpieza) y ejecutar el QA funcional completo sobre Staging.
