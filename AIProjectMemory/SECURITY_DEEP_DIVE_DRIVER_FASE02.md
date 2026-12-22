# SECURITY_DEEP_DIVE_DRIVER_FASE02.md
## Investigación Dirigida de Seguridad y Autorización — Android Driver (`FASE 02`)

- **Fecha:** `2026-12-15`
- **Project Reference Staging verificado:** `sfasatzcowqwrtgsbagh` (evidencia en `STAGING_VERIFICATION_RESULTS_2026-12-15.md`)
- **Alcance:** Investigación `READ-ONLY` de Prioridades 1, 2 y 3 (sin modificaciones a código, SQL, Staging ni Producción).

---

## 1. Prioridad 1 — `public.reactivate_driver(p_driver_id UUID)`

### Ficha Técnica (Local vs Staging)
- **Definición SQL Staging (`V4-03`):** Idéntica 1:1 a `apps/jat-app/supabase/migrations/20261006000000_movil_reuse_and_baja_status.sql:64-131`.
- **Firma y retorno:** `public.reactivate_driver(p_driver_id uuid) RETURNS public.drivers`
- **Owner y modo:** `owner = postgres`, `SECURITY DEFINER`, `SET search_path TO 'public', 'pg_temp'`.
- **ACL explícita y `EXECUTE` efectivo (`V4-02`):** `PUBLIC:EXECUTE, postgres:EXECUTE` → **`exec_anon = true`, `exec_authenticated = true`, `exec_service_role = true`**.
- **Exposición PostgREST:** El esquema `public` es el esquema API por defecto de Supabase PostgREST (`/rest/v1/rpc/reactivate_driver`). Tanto `anon` como cualquier `authenticated` (`DRIVER`, `CLIENT_USER`, `OPERATOR`) pueden invocarla directamente vía HTTP REST.
- **Operaciones y efectos secundarios:**
  - Adquiere `pg_advisory_xact_lock(987654321)`.
  - Bloquea `public.drivers WHERE id = p_driver_id FOR UPDATE` y exige `status = 'baja'`.
  - Recupera `movil_number` previo si está libre entre `status != 'baja'`, o asigna el menor entero positivo libre (`>= 1`).
  - Ejecuta `UPDATE public.drivers SET status = 'available', movil_number = v_next_movil, updated_at = now()`.
  - Dispara únicamente `trg_drivers_updated_at` (`BEFORE UPDATE`, `update_updated_at_column()`). **No modifica `public.profiles`**, no registra auditoría y no tiene validaciones indirectas en triggers.
- **Uso en cliente (`lib/services/drivers.ts:193-257`):** `reactivateDriver(driverId)` invoca `supabase.rpc('reactivate_driver', ...)` y mantiene un fallback client-side sujeto a `drivers_update_policy`.

### Hallazgo `SEC-F02-01` (`CONFIRMED_VULNERABILITY` — Severidad: **CRÍTICA**)
- **Descripción:** `reactivate_driver(uuid)` es `SECURITY DEFINER` (bypass RLS como `postgres`), posee `PUBLIC:EXECUTE` (`anon` y `authenticated` habilitados) y carece por completo de verificación de `auth.uid()`, `is_active_account()`, `token_valid_after` o rol (`SUPERADMIN | ADMIN | SUPERVISOR`).
- **Impacto / Riesgo:** Un usuario anónimo (`anon`) o cualquier usuario autenticado (`DRIVER`, `CLIENT_USER`, `OPERATOR`), incluso con cuenta desactivada, puede reactivar a cualquier motoquero en estado `'baja'`, reactivar su `movil_number` o reasignarle otro número operativo.
- **Corrección recomendada:** `REVOKE ALL ON FUNCTION public.reactivate_driver(UUID) FROM PUBLIC, anon; GRANT EXECUTE ON FUNCTION public.reactivate_driver(UUID) TO authenticated, service_role;` + validar al inicio `auth.uid() IS NOT NULL`, `public.is_active_account() IS TRUE` y `public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR')`.
- **Pruebas necesarias:** Suite PG17 + prueba negativa HTTP/SQL verificando rechazo `42501` para `anon`, `DRIVER`, `CLIENT_USER`, `OPERATOR` y usuario `ADMIN` desactivado, y éxito para `ADMIN`/`SUPERVISOR` activos.
- **Migración requerida:** Sí (FASE 03 — hardening SQL).

---

## 2. Prioridad 2 — Matriz Comparativa de RPCs (`SECURITY DEFINER`)

Todas las funciones inspeccionadas coinciden 1:1 entre migraciones locales y el catálogo desplegado en Staging (`V4-02`, `V4-03`, `owner = postgres`, `SECURITY DEFINER = true`, `search_path` fijo en `proconfig`):

| RPC | `EXECUTE` (`anon`/`auth`/`srv`) | `auth.uid()` | `is_active_account()` | `token_valid_after` | Rol Validado | Ownership / Estado Carrera | Efectos Secundarios y Triggers |
| :--- | :---: | :---: | :---: | :---: | :--- | :--- | :--- |
| **`set_driver_availability_atomic`** (`20261210000002:21-85`) | `f / t / t` | Sí | **Sí** | **Sí** *(vía `is_active_account`)* | `get_user_role() = 'DRIVER'` | `drivers.profile_id = auth.uid()` `FOR UPDATE`; `status != 'baja'`; 0 rides `assigned`/`ontheway` | `UPDATE drivers` → `trg_drivers_updated_at` |
| **`sync_offline_ride_atomic`** (`20261209000002:338-551`) | `f / t / f` | Sí | **Sí** | **Sí** *(vía `is_active_account`)* | `get_user_role()` ∈ `SUPERADMIN..OPERATOR` | `ride_offline_origins` + `p_expected_revision` + `p_local_seq`; no restringe `actor_id` en update | `INSERT`/`UPDATE rides`, `ride_offline_*` → `trg_rides_updated_at`, `trg_assign_ride_code`, `trg_capture_ride_financial_event`, etc. |
| **`create_driver_settlement_atomic`** (`20261123000002:157-360`) | `f / t / t` | Implícito *(vía `get_user_role`)* | **Indirecto** *(vía `get_user_role`)* | **Indirecto** *(vía `get_user_role`)* | `get_user_role()` ∈ `SUPERADMIN, ADMIN, SUPERVISOR` | Central puede liquidar cualquier `p_driver_id`; `rides FOR UPDATE` (`completed`, `is_settled=false`) | `INSERT driver_settlements` → `trg_capture_driver_obligation_event`; `INSERT driver_settlement_items`; `UPDATE rides`, `corporate_tickets` |
| **`assign_ride_driver_atomic`** (`20261009120001:11-164`) | `f / t / t` | Sí | **NO** | **NO** | Lee `profiles.role` directo (`COALESCE(..., 'OPERATOR')`!) | `rides FOR UPDATE` (`pending`); `drivers FOR UPDATE` (`!= baja/offline`, cupo < 2) | `UPDATE rides`, `UPDATE drivers`, `INSERT ride_timeline` → `trg_rides_updated_at`, `trg_au_rides_bump_offline_revision`, `trg_drivers_updated_at` |
| **`update_ride_status_atomic`** (`20261125000002:371-603`) | `f / t / t` | Sí | **NO** | **NO** | Lee `profiles.role` directo (`COALESCE(..., 'OPERATOR')`!); bloquea `CLIENT_USER` | Si `DRIVER`: `driver_id` propio, bloquea `assigned->completed` y `cancelled`; 1 `ontheway`; fare/surcharge/ticket | `UPDATE rides`, `INSERT corporate_tickets`, `UPDATE drivers`, `INSERT ride_timeline` → triggers de `rides`, `drivers`, `corporate_tickets` |
| **`request_ride_surcharge_atomic`** (`20261029000001:116-254`) | `f / t / t` | Sí | **NO** | **NO** | Lee `profiles.role` directo (`= 'DRIVER'`) | `driver_id` propio; `assigned`/`ontheway`; `surcharge_status IS NULL`; `0 < amount <= 5000` | `UPDATE rides`, `INSERT ride_timeline` → `trg_rides_updated_at`, `trg_au_rides_bump_offline_revision` |

### Hallazgos de Prioridad 2
- **`SEC-F02-02` (`CONFIRMED_VULNERABILITY` — Severidad: ALTA):** `assign_ride_driver_atomic`, `update_ride_status_atomic` y `request_ride_surcharge_atomic` **no invocan `is_active_account()` ni validan `token_valid_after`**. Como `deactivate` (`users/[userId]/route.ts`) no llama `auth.admin.signOut`, un `DRIVER` (o Central) desactivado con un `access_token` vigente puede seguir mutando carreras o solicitando recargos hasta que expire el JWT.
- **`SEC-F02-03` (`DESIGN_GAP` — Severidad: MEDIA):** `assign_ride_driver_atomic:43-45` y `update_ride_status_atomic:406-408` usan `COALESCE(v_user_role, 'OPERATOR')`, lo que ante una fila de `profiles` ausente o con `role NULL` degradaría hacia `'OPERATOR'` en lugar de fallar cerrado (`fail-closed`). Debe reemplazarse por `public.is_active_account()` + `public.get_user_role()` sin fallback permisivo.

---

## 3. Prioridad 3 — RLS, `ride_timeline` y `driver_settlement_items`

### `SEC-F02-04` — `ride_timeline_insert_policy` (`CONFIRMED_VULNERABILITY` — Severidad: ALTA)
- **Evidencia local (`20261202000002:233-246`) y Staging (`V2-02A`, `V3-03`):**
  - `authenticated` posee `GRANT INSERT` sobre `public.ride_timeline` (`V3-03`: `can_insert = true`).
  - `ride_timeline_insert_policy` permite `INSERT` cuando `(actor_id IS NULL OR actor_id = auth.uid())` y la carrera pertenece al `DRIVER` (`driver_id` propio).
  - `ride_timeline_select_policy` (`20261202000002:217-230`) sí aísla correctamente la lectura (no expone carreras ajenas), y `UPDATE`/`DELETE` están restringidos a `SUPERADMIN | ADMIN`.
- **Impacto / Riesgo:** Un `DRIVER` autenticado puede insertar eventos arbitrarios por PostgREST en sus carreras (incluso completadas) y usar `actor_id = NULL` para simular eventos del sistema. Contradice **`D-060`** (escrituras de `DRIVER` exclusivamente mediante RPCs autorizadas como `update_ride_status_atomic`).
- **Corrección recomendada:** Restringir `ride_timeline_insert_policy` exclusivamente a roles Central (`SUPERADMIN | ADMIN | SUPERVISOR | OPERATOR`, usados por `addTimelineEvent` en `lib/services/rides.ts:239,391,450`) y exigir `actor_id = auth.uid()` en inserciones directas de Central, manteniendo las inserciones de `DRIVER` exclusivamente dentro de `update_ride_status_atomic` y `request_ride_surcharge_atomic` (`SECURITY DEFINER`).
- **Pruebas necesarias:** PG17 verificando rechazo `42501` de `INSERT` directo en `ride_timeline` por `DRIVER` (con `actor_id = auth.uid()` y `actor_id = NULL`), mientras `update_ride_status_atomic` y `request_ride_surcharge_atomic` siguen insertando eventos correctamente.

### `SEC-F02-05` — Políticas residuales en `driver_settlement_items` (`CONFIRMED_CONFIGURATION_GAP` — Severidad: BAJA)
- **Evidencia local y Staging (`V2-02A`, `V3-03`):**
  - Staging conserva `driver_settlement_items_insert_policy`, `update_policy` y `delete_policy` (`roles = {public}`) de `20260911000001`/`000002` (presumiblemente porque el `DROP POLICY` de `20260911000003` no quedó aplicado en Staging).
  - **Impacto real mitigado por privilegios SQL (`V3-03`):** `anon` tiene `SELECT/INSERT/UPDATE/DELETE = false`, y `authenticated` tiene **`can_select = true`, `can_insert = false`, `can_update = false`, `can_delete = false`**. Ningún cliente `anon`/`authenticated` puede escribir en `driver_settlement_items`.
- **Corrección recomendada:** Limpiar en migración de hardening las tres políticas residuales (`DROP POLICY IF EXISTS`) para alinear Staging con `20260911000003` como defensa en profundidad.

### `SEC-F02-06` — Acceso de `DRIVER` a Datos Relacionados (`NEEDS_RUNTIME_VALIDATION`)
- **Evidencia (`V2-02A`, `ANDROID_DRIVER_AND_ONBOARDING_DISCOVERY.md`):** `companies`, `customers`, `company_contracts` y `corporate_tickets` bloquean `SELECT` a `DRIVER` por RLS (`isRideTicketEligible` retorna `false` en cliente). Requiere validación funcional en Staging junto con la nueva RPC booleana estrecha `check_ride_ticket_eligible` y `get_driver_cash_summary` en FASE 03.
