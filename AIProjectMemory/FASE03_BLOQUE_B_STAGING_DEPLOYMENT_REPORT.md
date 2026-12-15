# FASE03_BLOQUE_B_STAGING_DEPLOYMENT_REPORT.md
## Informe de Despliegue Controlado en Staging — FASE 03 / BLOQUE B

- **Fecha y hora de aplicación:** `2026-12-15T16:32:54Z` (`2026-12-15 12:32:54-04:00`)
- **Project ID destino:** Supabase Staging **`sfasatzcowqwrtgsbagh`** (`PostgreSQL 17.12`)
- **Producción (`kttrzfwgccsukwkgogox`):** **NO TOCADA / EXCLUIDA ABSOLUTAMENTE**
- **Migración aplicada:** `apps/jat-app/supabase/migrations/20261215000002_f03_b_rpc_authorization_hardening.sql`
  - **SHA-256:** `B404839D2E8E404F735EC7DF46603D69E68112C224F1F62668D7F0E9BA557CD0`
  - **Historial de migraciones:** **`79/79`** (`20261215000002` registrada como `f03_b_rpc_authorization_hardening`).
- **Rollback disponible (no ejecutado en Staging):** `apps/jat-app/supabase/migrations/rollback/20261215000002_f03_b_rpc_authorization_hardening_rollback.sql`
  - **SHA-256:** `CB244E47611DFF4FB8FBFEB74A4FA716C84653AC9D5ABDEA7C9281F5F7197B5F`
  - **Checkpoint lógico previo:** `apps/jat-app/scratch/backups/staging_pre_f03_b_rpcs_checkpoint.sql`

---

## 1. Estado Posterior y ACL Efectivos (`pg_proc` en Staging)

| RPC | `owner` | `SECURITY DEFINER` | `search_path` | `proacl` | `authenticated` | `anon` | `service_role` | `PUBLIC` |
| :--- | :---: | :---: | :--- | :--- | :---: | :---: | :---: | :---: |
| `assign_ride_driver_atomic` | `postgres` | `true` | `public, pg_temp` | `{postgres=X/postgres,authenticated=X/postgres}` | **Sí** | **No** | **No** | **No** |
| `update_ride_status_atomic` | `postgres` | `true` | `public, pg_temp` | `{postgres=X/postgres,authenticated=X/postgres}` | **Sí** | **No** | **No** | **No** |
| `request_ride_surcharge_atomic` | `postgres` | `true` | `public, pg_temp` | `{postgres=X/postgres,authenticated=X/postgres}` | **Sí** | **No** | **No** | **No** |
| `create_driver_settlement_atomic` | `postgres` | `true` | `public, pg_temp` | `{postgres=X/postgres,authenticated=X/postgres}` | **Sí** | **No** | **No** | **No** |
| `reactivate_driver` *(BLOQUE A)* | `postgres` | `true` | `public, pg_temp` | `{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}` | **Sí** | **No** | **Sí** | **No** |

Confirmado en las 4 RPCs de BLOQUE B: `is_active_account()`, `get_user_role()`, validación `token_valid_after`, rechazo `auth.uid() IS NULL`, ausencia de fallback `NULL → OPERATOR`, ausencia de `NULL NOT IN` y ausencia de `current_user = 'postgres'`.

---

## 2. Pruebas SQL y Funcionales en Staging (`BEGIN; ... ROLLBACK;`)

Sin alterar datos operativos ni la cuenta legítima `SUPERADMIN`:
- **Seguridad negativa (`ALL_PASS`):** rechazo (`42501` / `permission denied`) en las 4 RPCs para `anon`, `service_role`, cuenta inactiva, JWT revocado (`iat < token_valid_after`), perfil ausente, `CLIENT_USER` y `DRIVER` sobre carrera ajena.
- **Despacho (`assign_ride_driver_atomic`):** asignación `OPERATOR` (`SJ-2612-000083`), preasignación `ADMIN` (`SJ-2612-000084`, `is_preassignment = true`), bloqueo por capacidad máxima (`< 2`).
- **Estados (`update_ride_status_atomic`):** transición `assigned → ontheway` por `DRIVER` asignado (`success = true`).
- **Recargos (`request_ride_surcharge_atomic`):** solicitud `15.00` con motivo (`success = true`) y bloqueo de duplicado `pending` (`success = false`).
- **Liquidaciones (`create_driver_settlement_atomic`):** cuadre 80/20 con tarifas impares (`33.33 + 17.77 = 51.10`, `driver_base_share = 40.88`, `central_commission_amount = 10.22`), replay idempotente idéntico, `created_by` y `settled_by` = `SUPERVISOR`.
- **Regresión BLOQUE A:** `reactivate_driver` ejecutada con `SUPERADMIN` (`status = available`).

---

## 3. Pruebas HTTP Reales (`sfasatzcowqwrtgsbagh.supabase.co` — `15/15 PASS`)

- **`anon` (`ANON_KEY`):** HTTP **`401`** (`42501`, `permission denied`) en las 4 RPCs.
- **`service_role` (`SERVICE_ROLE_KEY`):** HTTP **`403`** (`42501`, `permission denied`) en las 4 RPCs (mínimo privilegio verificado).
- **`DRIVER` (JWT real en memoria):** HTTP **`403`** (`42501`) en `assign_ride_driver_atomic`, `create_driver_settlement_atomic`, `update_ride_status_atomic` (carrera ajena), `request_ride_surcharge_atomic` (carrera ajena) y `reactivate_driver` (BLOQUE A).
- **`OPERATOR` (JWT real en memoria):** HTTP **`403`** (`42501`) en `request_ride_surcharge_atomic` y `create_driver_settlement_atomic`.

---

## 4. Dictamen Final

**`FASE03_BLOQUE_B_STAGING_PASS`**
- Las 4 RPCs de BLOQUE B quedan endurecidas, desplegadas y verificadas en Supabase Staging (`79/79`), manteniendo intactos Producción (`kttrzfwgccsukwkgogox`), `apps/jat-demo` y BLOQUE A.
