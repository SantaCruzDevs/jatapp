# FASE03_BLOQUE_C_DISCOVERY_REPORT.md
## Auditoría RLS, Privilegios Efectivos y Diseño — FASE 03 / BLOQUE C

- **Fecha:** `2026-12-15`
- **Rama y HEAD:** `staging` @ `77868b5b1b03df3a11934d1570a26f8d3124f59c` (BLOQUE A `STAGING_BLOQUE_A_PASS`, BLOQUE B `FASE03_BLOQUE_B_STAGING_PASS` + `WEB_PASS_ANDROID_PENDING`)
- **Ambiente auditado (`BEGIN READ ONLY`):** Supabase Staging **`sfasatzcowqwrtgsbagh`** (`79/79` migraciones). Producción (`kttrzfwgccsukwkgogox`) excluida.
- **Estado:** **`FASE03_BLOQUE_C_DISCOVERY_COMPLETE`** (solo lectura y diseño; cero cambios en código, migraciones o BD).

---

## 1. Hallazgos Confirmados y Severidad

| ID | Tabla | Severidad | Hallazgo confirmado en Staging (`sfasatzcowqwrtgsbagh`) |
| :--- | :--- | :---: | :--- |
| **`SEC-F02-04`** | `public.ride_timeline` | **ALTA** | `authenticated` tiene `SELECT, INSERT, UPDATE, DELETE = true`. `ride_timeline_insert_policy` permite `INSERT` directo de `DRIVER` (carreras asignadas) y `CLIENT_USER`/`REQUESTER` (carreras `created_by = auth.uid()`), incluso aceptando **`actor_id IS NULL`** (suplantación de eventos del sistema; viola `D-060`). Además `SUPERVISOR` falta en `ride_timeline_select_policy` y `ride_timeline_insert_policy`. |
| **`SEC-F02-05`** | `public.driver_settlement_items` | **BAJA** *(Defensa en profundidad)* | `authenticated` tiene únicamente `SELECT = true` (`INSERT/UPDATE/DELETE = false`), pero Staging conserva 3 políticas residuales de escritura (`driver_settlement_items_insert_policy`, `update_policy`, `delete_policy`, `roles = {public}`) que `20260911000003` debía eliminar. |
| **`OBS-C-01`** | `public.ride_timeline` | **MEDIA** | `authenticated` conserva `GRANT UPDATE, DELETE` en tabla aunque ningún consumidor de `apps/jat-app` actualiza o elimina filas de `ride_timeline`. Revocar `UPDATE, DELETE` refuerza inmutabilidad de auditoría. |
| **`OBS-C-02`** | `public.driver_settlements` | **BAJA** *(Informativa)* | `authenticated` conserva `INSERT, UPDATE, DELETE` (solo `SUPERADMIN/ADMIN` en RLS) por métodos legacy en `driver-settlements.ts:737,776`; `SELECT` está correctamente aislado (`SUPERADMIN/ADMIN/SUPERVISOR` o `driver_id` propio). No se modifica en BLOQUE C para no romper flujos legacy sin auditoría aparte. |

---

## 2. Matriz de Privilegios Efectivos y RLS Actuales (Staging)

| Tabla | RLS | `anon` (S/I/U/D) | `authenticated` (S/I/U/D) | Aislamiento por rol (`SELECT`) | Estado |
| :--- | :---: | :---: | :---: | :--- | :--- |
| **`ride_timeline`** | `true` | `f/f/f/f` | **`t/t/t/t`** | Central (`SUPERADMIN/ADMIN/OPERATOR`, falta `SUPERVISOR`), `actor_id`, `rides.created_by`, `DRIVER` propio | **NEEDS_FIX (`SEC-F02-04`, `OBS-C-01`)** |
| **`driver_settlement_items`** | `true` | `f/f/f/f` | `t/f/f/f` | `SUPERADMIN/ADMIN/SUPERVISOR` o `driver_id` propio *(3 políticas write residuales)* | **NEEDS_CLEANUP (`SEC-F02-05`)** |
| **`rides`** | `true` | `f/f/f/f` | `t/t/t/f` | Central (`SUPERADMIN..OPERATOR`), `DRIVER` propio, `CLIENT_USER` (`PRIMARY_ADMIN` matriz / `REQUESTER` `customer_id`) | **COMPLIANT (`D-048`, `D-051`, `D-053`)** |
| **`corporate_tickets`** | `true` | `f/f/f/f` | `SELECT` columnar (`sin settlement_id`) | Central (`SUPERADMIN..OPERATOR`), `PRIMARY_ADMIN` matriz, `REQUESTER` propio (`D-053`); `DRIVER` bloqueado | **COMPLIANT (`D-053`)** |
| **`ride_financial_events`** | `true` | `f/f/f/f` | `t/f/f/f` | Solo `SUPERADMIN/ADMIN/SUPERVISOR` (`get_user_role()`) | **COMPLIANT** |
| **`driver_obligation_events`** | `true` | `f/f/f/f` | `t/f/f/f` | Solo `SUPERADMIN/ADMIN/SUPERVISOR` (`get_user_role()`) | **COMPLIANT** |
| **`driver_settlements`** | `true` | `f/f/f/f` | `t/t/t/t` | `SUPERADMIN/ADMIN/SUPERVISOR` o `driver_id` propio (`DRIVER` bloqueado en escrituras) | **COMPLIANT (`SELECT`) / `OBS-C-02`** |

---

## 3. Consumidores Reales (`apps/jat-app`) y Compatibilidad `SECURITY DEFINER`

### 3.1 Auditoría completa de `addTimelineEvent`
- Definida únicamente en `apps/jat-app/lib/services/ride-timeline.ts:40` (`addTimelineEvent`), invocada **exclusivamente en 3 sitios** de `apps/jat-app/lib/services/rides.ts` (cliente navegador `createClient()`, sin llamadas backend/Route Handlers/Server Actions/Edge Functions):
  1. `rides.ts:239` (`createRide`): `actor_id: userId` (`authData.user?.id || null` en `L182-183`), `status_from: null`, `status_to: 'pending'`, `'Carrera Creada'`, ejecutado por Central (`SUPERADMIN | ADMIN | SUPERVISOR | OPERATOR`).
  2. `rides.ts:391` (`approveSurcharge`): `actor_id: userId` (`L357-358`), `status_from/to: currentRide.status`, `'Sobrecargo Aprobado'`, Central.
  3. `rides.ts:450` (`rejectSurcharge`): `actor_id: userId` (`L410-411`), `status_from/to: currentRide.status`, `'Sobrecargo Rechazado'`, Central.
- **Resultado:** `0` eventos legítimos de sistema dependen de `actor_id = NULL`; `userId` solo sería `null` si la sesión no está autenticada (debe fallar cerrado con `42501`).

### 3.2 Compatibilidad RLS + `SECURITY DEFINER` en SQL Writers de `ride_timeline`
- `public.ride_timeline` en Staging tiene `relrowsecurity = true`, **`relforcerowsecurity = false`** y `owner = postgres` (`rolbypassrls = true`).
- Todas las RPCs que insertan en `public.ride_timeline` son **`SECURITY DEFINER`, `OWNER postgres`**, con `search_path` explícito y **`actor_id = v_user_id` (`auth.uid()`)**:
  - `assign_ride_driver_atomic` (`20261215000002:139`, `public, pg_temp`)
  - `update_ride_status_atomic` (`20261215000002:385`, `public, pg_temp`) — cubre `DRIVER`
  - `request_ride_surcharge_atomic` (`20261215000002:514`, `public, pg_temp`) — cubre `DRIVER`
  - `reassign_ride_driver_atomic` (`20261116120000:581`, `public, pg_temp, auth`)
  - `confirm_ride_fare_atomic` (`20261027000002:91`, `public, pg_temp, auth`)
  - `assign_corporate_favorite_driver_atomic` (`20261027000002:255,286,324,372`, `public, pg_temp, auth`) — cubre `CLIENT_USER`
  - `sync_offline_ride_atomic` (`20260924000001:178`, `public, pg_temp`)
- Como `relforcerowsecurity = false`, todas estas RPCs omiten `ride_timeline_insert_policy` sin error y escriben con `actor_id = auth.uid()`.

### 3.3 Revisión `SELECT` (Cero Recursión) y `driver_settlement_items`
- **`ride_timeline_select_policy`:** `EXISTS (SELECT 1 FROM public.rides r WHERE r.id = ride_timeline.ride_id)` es seguro y **no produce recursión**, porque `rides_select_policy`, `rides_insert_policy`, `rides_update_policy` y `rides_delete_policy` (`20261210000002:102` y Staging `pg_policies`) **no consultan `ride_timeline`**.
- **`driver_settlement_items`:** `lib/services/driver-settlements.ts:802,810`: exclusivamente `SELECT` (incluye relación `ride:rides(...)`). Escrituras ejecutadas vía `create_driver_settlement_atomic` (`SECURITY DEFINER`).

---

## 4. Diseño de Migración y Rollback Seguro (BLOQUE C)

### 4.1 Migración propuesta (`20261215000003_f03_c_rls_and_data_access_hardening.sql`)
1. **`public.ride_timeline`:**
   - `REVOKE ALL ON TABLE public.ride_timeline FROM PUBLIC, anon;`
   - `REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE public.ride_timeline FROM authenticated;`
   - `GRANT SELECT, INSERT ON TABLE public.ride_timeline TO authenticated;`
   - `DROP POLICY IF EXISTS ride_timeline_insert_policy ON public.ride_timeline;`
   - `CREATE POLICY ride_timeline_insert_policy ON public.ride_timeline FOR INSERT TO authenticated WITH CHECK (public.is_active_account() AND public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR') AND actor_id = auth.uid());`
   - `DROP POLICY IF EXISTS ride_timeline_select_policy ON public.ride_timeline;`
   - `CREATE POLICY ride_timeline_select_policy ON public.ride_timeline FOR SELECT TO authenticated USING (public.is_active_account() AND (public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR') OR EXISTS (SELECT 1 FROM public.rides r WHERE r.id = ride_timeline.ride_id)));` *(aprovecha `rides_select_policy` bajo `SECURITY INVOKER` para aislar `DRIVER` a su `driver_id` y `CLIENT_USER`/`REQUESTER` a su ámbito `D-048`/`D-051`/`D-053`)*.
   - `DROP POLICY IF EXISTS ride_timeline_update_policy ON public.ride_timeline;` y `DROP POLICY IF EXISTS ride_timeline_delete_policy ON public.ride_timeline;` (coherente con revocación de `UPDATE`/`DELETE` a `authenticated`).
2. **`public.driver_settlement_items`:**
   - `DROP POLICY IF EXISTS driver_settlement_items_insert_policy ON public.driver_settlement_items;`
   - `DROP POLICY IF EXISTS driver_settlement_items_update_policy ON public.driver_settlement_items;`
   - `DROP POLICY IF EXISTS driver_settlement_items_delete_policy ON public.driver_settlement_items;`
   - Reafirmar `REVOKE ALL ON TABLE public.driver_settlement_items FROM PUBLIC, anon; REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE public.driver_settlement_items FROM authenticated; GRANT SELECT ON TABLE public.driver_settlement_items TO authenticated;` y `driver_settlement_items_select_policy` `TO authenticated`.

### 4.2 Rollback seguro (`DB_RB`)
- Restaura políticas y privilegios previos **sin reabrir `INSERT` de `DRIVER`/`CLIENT_USER`/`actor_id IS NULL` en `ride_timeline`** (mantiene `actor_id = auth.uid()` y roles Central si se revierte, o documenta procedimiento excepcional).

---

## 5. Decisiones Preservadas y Plan de Pruebas

- **Decisiones respetadas 100%:** `D-048` (exclusividad financiera), `D-053` (`corporate_tickets.amount` sin `settlement_id` para `REQUESTER`), `D-055` (contrato Android), `D-056` (asignación directa) y `D-060` (sin escritura directa de `DRIVER` en `ride_timeline`).
- **Pruebas PG17 (`DB` + `DB_RB`):** `SUPERADMIN`, `ADMIN`, `SUPERVISOR`, `OPERATOR`, `DRIVER`, `CLIENT_USER`, `REQUESTER`, `anon`, `service_role`, cuenta inactiva, JWT revocado, perfil inexistente; carrera propia vs ajena; liquidación propia vs ajena; joins `ride_timeline → profiles` y `driver_settlement_items → rides`; privilegios columnares `corporate_tickets`; escritura indirecta `DRIVER` vía `update_ride_status_atomic` y `request_ride_surcharge_atomic`; regresión BLOQUES A y B.

---

## 6. Auditoría Individual de las 7 Funciones `SECURITY DEFINER` (Verificación Staging `sfasatzcowqwrtgsbagh`)

| Función | `auth.uid()` | `is_active_account()` / `token_valid_after` | Rol / Permisos | Propiedad / Alcance | `actor_id` | `EXECUTE` (`PUB/anon/auth/svc`) | Dictamen |
| :--- | :---: | :---: | :--- | :--- | :---: | :---: | :--- |
| `assign_ride_driver_atomic` (`20261215000002`) | `42501` | Sí (`is_active_account()`) | `SUPERADMIN..OPERATOR` (`42501`) | `pending`, driver `!= baja/offline`, cupo `< 2` | `v_user_id` | `f / f / t / f` | **OK** |
| `update_ride_status_atomic` (`20261215000002`) | `42501` | Sí (`is_active_account()`) | Central + `DRIVER` (rechaza `CLIENT_USER`) | Si `DRIVER`: `driver_id` propio (`42501`) | `v_user_id` | `f / f / t / f` | **OK** |
| `request_ride_surcharge_atomic` (`20261215000002`) | `42501` | Sí (`is_active_account()`) | Solo `DRIVER` (`42501`) | `driver_id` propio (`42501`), `assigned/ontheway` | `v_user_id` | `f / f / t / f` | **OK** |
| `reassign_ride_driver_atomic` (`20261116120000`) | JSON false | **NO** | **Fallback `NULL -> OPERATOR`** (`L393-395`) + `SUPERADMIN/ADMIN` o `rides.reassign` | Central (driver/ride lock) | `v_user_id` | `f / f / t / t` | **HALLAZGO** |
| `confirm_ride_fare_atomic` (`20261027000002`) | JSON false | **NO** | `SUPERADMIN..OPERATOR` | Central (`pending_confirmation`) | `v_user_id` | `f / f / t / t` | **HALLAZGO** |
| `assign_corporate_favorite_driver_atomic` (`20261027000002`) | JSON false | **NO** | Rechaza `NULL`/`DRIVER`; **`ELSE` sin allowlist** | `CLIENT_USER`: `company_users`; `ELSE` sin filtro | `v_user_id` | `f / f / t / t` | **HALLAZGO** |
| `sync_offline_ride_atomic` (`20261209000002`) | `42501` | Sí (`is_active_account()`) | `SUPERADMIN..OPERATOR` (`42501`) | `ride_offline_origins` + `actor_id = v_user_id` | N/A *(no inserta `ride_timeline`)* | `f / f / t / f` | **OK** |

### Conclusión de Cierre de Diseño BLOQUE C: **`BLOCKED_BY_AUTHORIZATION_FINDINGS`**
- `ride_timeline_insert_policy` **no rompe** los 3 consumidores de `addTimelineEvent` (`rides.ts:239,391,450`) ni las 7 RPCs (todas `OWNER postgres`, `relforcerowsecurity = false`, `BYPASSRLS`).
- **Bloqueante detectado:** `reassign_ride_driver_atomic`, `confirm_ride_fare_atomic` y `assign_corporate_favorite_driver_atomic` ejecutan como `SECURITY DEFINER` (`postgres` con `BYPASSRLS`) sin validar `public.is_active_account()` (permiten cuentas desactivadas `is_active = false` y JWT revocados `iat < token_valid_after`), además de presentar fallback `NULL -> 'OPERATOR'` (`reassign_ride_driver_atomic:393-395`), ausencia de allowlist explícita en la rama `ELSE` (`assign_corporate_favorite_driver_atomic:205`) y `GRANT EXECUTE TO service_role` innecesario. Deben endurecerse antes de o junto con BLOQUE C.
