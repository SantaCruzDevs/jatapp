# FASE03_BLOQUE_A_STAGING_DEPLOYMENT_REPORT.md
## Informe de Ejecución — FASE 03 / BLOQUE A (`SEC-F02-01`) en Supabase Staging

- **Fecha y hora de aplicación:** `2026-12-15T15:10:26Z` (`2026-12-15 11:10:26-04:00`)
- **Proyecto de destino:** Supabase Staging **`sfasatzcowqwrtgsbagh`** (`PostgreSQL 17.12`)
- **Producción (`kttrzfwgccsukwkgogox`):** **NO TOCADA / EXCLUIDA ABSOLUTAMENTE**
- **Migración aplicada:** `apps/jat-app/supabase/migrations/20261215000001_f03_a_reactivate_driver_hardening.sql`
  - **SHA-256:** `7B1F01DCD19D1787AF2571CAE7C2F83DB44A33A15EE0C48E66C934D0376AE3AA`
- **Rollback disponible:** `apps/jat-app/supabase/migrations/rollback/20261215000001_f03_a_reactivate_driver_hardening_rollback.sql`
  - **SHA-256:** `A8F2594420C7464648B93420F3BCBC63FAC0851DAC2561473CCA6210B3F50734`
  - **Checkpoint lógico previo:** `apps/jat-app/scratch/backups/staging_pre_f03_a_reactivate_driver_checkpoint.sql`

---

## 1. Estado Previo vs Posterior (`public.reactivate_driver(uuid)`)

| Atributo | Pre-migración (`77/77`) | Post-migración (`78/78`) |
| :--- | :--- | :--- |
| **`proowner`** | `postgres` | `postgres` |
| **`prosecdef`** | `true` | `true` |
| **`proconfig`** | `["search_path=public, pg_temp"]` | `["search_path=public, pg_temp"]` |
| **`proacl`** | `<NULL>` *(default `PUBLIC:EXECUTE`)* | `{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}` |
| **`exec_anon`** | `true` *(vulnerable `SEC-F02-01`)* | **`false`** |
| **`exec_authenticated`** | `true` *(sin validación interna)* | **`true`** *(validación interna de identidad, `is_active_account()` y rol)* |
| **`exec_service_role`** | `true` | **`true`** |
| **Migraciones aplicadas** | `77` (hasta `20261214000004`) | **`78`** (hasta `20261215000001`) |

---

## 2. Evidencia SQL y Funcional en Staging (`BEGIN; ... ROLLBACK;`)

Todas las pruebas funcionales en Staging se ejecutaron dentro de transacciones revertidas (`ROLLBACK`), sin modificar datos reales ni alterar la cuenta `SUPERADMIN` (`744256ef-fea4-42a2-a2cd-59adb84acae3`, `is_active = true`, `must_change_password = false`, `token_valid_after = -infinity`):

1. **`SUPERADMIN` activo + independencia de cuenta:** **PASS** (`drivers.status` cambió a `'available'`; `profiles.is_active = false`, `token_valid_after = 2026-12-01T00:00:00+00:00` y `must_change_password = true` permanecieron intactos).
2. **`DRIVER` activo:** **REJECTED_AS_EXPECTED** (`42501` / `Permiso denegado`).
3. **`CLIENT_USER` activo:** **REJECTED_AS_EXPECTED** (`42501` / `Permiso denegado`).
4. **`OPERATOR` activo:** **REJECTED_AS_EXPECTED** (`42501` / `Permiso denegado`).
5. **Cuenta inactiva (`is_active = false`):** **REJECTED_AS_EXPECTED** (`42501` / `Permiso denegado`).
6. **JWT revocado (`iat < token_valid_after`):** **REJECTED_AS_EXPECTED** (`42501` / `Permiso denegado`).
7. **Contexto `anon` (`SET LOCAL ROLE anon`):** **REJECTED_AS_EXPECTED** (`permission denied for function reactivate_driver`).

---

## 3. Evidencia HTTP Real (`sfasatzcowqwrtgsbagh.supabase.co`)

Endpoint probado: `POST https://sfasatzcowqwrtgsbagh.supabase.co/rest/v1/rpc/reactivate_driver`

| Rol / Contexto | Código HTTP | Código PG/PostgREST | Mensaje observado | Estado |
| :--- | :---: | :---: | :--- | :---: |
| **`anon`** (`ANON_KEY`) | **`401`** | `42501` | `permission denied for function reactivate_driver` | **PASS** |
| **`service_role`** (`p_driver_id` inexistente) | **`400`** | `P0001` | `Motoquero no encontrado.` *(superó auth sin escribir)* | **PASS** |
| **JWT `DRIVER` / `SUPERADMIN` HTTP real** | — | — | No ejecutado por ausencia de credenciales de usuario en `.env.staging` | **PENDIENTE** |

---

## 4. Estado de Aplicación WebApp y Rollback

- **WebApp (`apps/jat-app/lib/services/drivers.ts`):** El cambio que impide ejecutar el fallback client-side ante errores `42501` o de negocio está implementado y compilado localmente (`tsc`, `lint`, `next build` PASS), pero **pendiente de commit, push y despliegue en Vercel Preview**. La prueba E2E visual en `/drivers` queda pendiente hasta desplegar dicho cambio y contar con un conductor de prueba en estado `'baja'`.
- **Rollback disponible:** Probado previamente en PostgreSQL 17 local (`DB_RB`: `F03_BLOQUE_A_PG17_ALL_PASS`), restaurando definición histórica sin reabrir `PUBLIC`, `anon` ni `authenticated`.
- **Incidencias:** Ninguna en base de datos ni en `SUPERADMIN`.

---

## 5. Dictamen Final

**`STAGING_BLOQUE_A_PARTIAL`**
- Base de datos Staging (`sfasatzcowqwrtgsbagh`) endurecida y verificada (`78/78`, `SEC-F02-01` cerrada en SQL y HTTP `anon`).
- Pendiente únicamente integrar/desplegar `apps/jat-app/lib/services/drivers.ts` en Vercel Preview y completar la verificación HTTP/WebApp con sesión `SUPERADMIN` y `DRIVER`.
