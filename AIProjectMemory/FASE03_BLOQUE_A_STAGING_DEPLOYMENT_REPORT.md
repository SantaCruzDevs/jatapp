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
| **`DRIVER`** (JWT real en memoria, `driver_id` válido) | **`403`** | `42501` | `Permiso denegado: rol no autorizado para reactivar motoquero.` | **PASS** |
| **`OPERATOR`** (JWT real en memoria, `driver_id` válido) | **`403`** | `42501` | `Permiso denegado: rol no autorizado para reactivar motoquero.` | **PASS** |
| **`service_role`** (`p_driver_id` inexistente) | **`400`** | `P0001` | `Motoquero no encontrado.` *(superó auth sin escribir)* | **PASS** |

---

## 4. Estado de Aplicación WebApp, Vercel Preview y Bloqueos

- **Commit publicado en `origin/staging`:** `f9fc45b0dbee106384242ae5f00e245e5b56df31` (`feat(security): complete phase 03 block A hardening`, 12 archivos, incluye `apps/jat-app/lib/services/drivers.ts`).
- **Vercel Preview (`dpl_5eZsqdk88wBy7BYuUVp8fjyqwz4u`):**
  - Estado **`Ready` (`Latest`)**, entorno **`Preview`** (no Production), rama `staging`, commit `f9fc45b0dbee106384242ae5f00e245e5b56df31`.
  - Variables configuradas en Preview (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`; *Reveal Value* requirió 2FA, pero el tráfico de red en runtime confirmó exclusivamente `sfasatzcowqwrtgsbagh.supabase.co` y `0` solicitudes a `kttrzfwgccsukwkgogox`).
- **E2E `SUPERADMIN` en `/drivers` (`https://jatapp-git-staging-daniel-murichis-projects.vercel.app/drivers`):**
  - `GET /drivers` → HTTP **`200`**, `0` errores de consola, `0` errores de página, `0` HTTP `500`, `deploymentId=dpl_5eZsqdk88wBy7BYuUVp8fjyqwz4u` confirmado.
  - **Prueba funcional controlada (`Moto 20`):**
    - **Conductor seleccionado:** `id = 650ff093-f5a4-4c06-89e7-7f64c4932b6d` (`profile_id = 0af5b492-3d2d-448c-b7c9-f449ebc4c22b`, `Moto 20`, placa `QA-M20`, `movil_number = 20`, `status = 'available'`, `0` carreras activas).
    - **Preparación temporal:** `status` pasado temporalmente a `'baja'` sin tocar `profiles` (`bajaCount = 1`, `availableCount = 19`).
    - **Ejecución UI + RPC (`SUPERADMIN`):** Clic en *"Reactivar Motoquero"* → confirmación → `POST https://sfasatzcowqwrtgsbagh.supabase.co/rest/v1/rpc/reactivate_driver` devolvió HTTP **`200`** (`status = "available"`, `movil_number = 20`), sin fallback `PATCH /rest/v1/drivers`; banner UI `"El motoquero Moto 20 fue reactivado exitosamente con el Móvil #20."`.
    - **Restauración y verificación final:** `Moto 20` volvió a `status = 'available'`, `movil_number = 20` (`available = 20`, `baja = 0`); `profiles.is_active = true`, `token_valid_after = '-infinity'`, `must_change_password = false` intactos; traza `PROFILE_UPDATED` (`driver_operational_reactivation`) registrada en `user_lifecycle_audit_log`.
- **Rollback disponible:** Probado previamente en PostgreSQL 17 local (`DB_RB`: `F03_BLOQUE_A_PG17_ALL_PASS`), restaurando definición histórica sin reabrir `PUBLIC`, `anon` ni `authenticated`.
- **Incidencias:** Ninguna en base de datos, Preview ni en `SUPERADMIN`.

---

## 5. Dictamen Final

**`STAGING_BLOQUE_A_PASS`**
- Base de datos Staging (`sfasatzcowqwrtgsbagh` `78/78`), HTTP real (`anon=401`, `DRIVER=403`, `OPERATOR=403`, `service_role=400`), deployment Vercel Preview (`dpl_5eZsqdk88wBy7BYuUVp8fjyqwz4u` → `sfasatzcowqwrtgsbagh`) y flujo E2E completo de reactivación en `/drivers` con `SUPERADMIN` **100% verificados y aprobados**.
