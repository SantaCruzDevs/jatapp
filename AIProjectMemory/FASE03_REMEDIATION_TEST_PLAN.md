# FASE03_REMEDIATION_TEST_PLAN.md
## Plan de Pruebas y Criterios de Aceptación — Remediación FASE 03

- **Fecha:** `2026-12-15` *(revisado post-design review)*
- **Alineación:** Cubre los Bloques **A–F** de [FASE03_REMEDIATION_DESIGN.md](FASE03_REMEDIATION_DESIGN.md).
- **Entornos:** PostgreSQL 17 local desechable (`DB` + `DB_RB` restauradas desde esquema Staging) → Unit/Static (`tsc`, `eslint`, `next build`) → QA controlado en Supabase Staging `sfasatzcowqwrtgsbagh` (Producción `kttrzfwgccsukwkgogox` prohibida).

---

## 1. Matriz de Pruebas por Bloque

### Bloque A — Critical Security Hardening (`reactivate_driver`)
- **Pruebas SQL (PG17):**
  - `anon` invocando `reactivate_driver(uuid)` → rechazo `42501`.
  - Contexto no reconocido (`auth.uid() IS NULL` y `auth.role() <> 'service_role'`) → rechazo `42501`.
  - `DRIVER`, `CLIENT_USER`, `OPERATOR` autenticados → rechazo `42501`.
  - `ADMIN`/`SUPERVISOR` desactivado (`is_active = FALSE` o `iat < token_valid_after`) → rechazo `42501`.
  - `SUPERADMIN`, `ADMIN`, `SUPERVISOR` activos y `service_role` (`auth.uid() IS NULL AND auth.role() = 'service_role'`) → éxito preservando `movil_number` previo o asignando menor entero libre.
  - **Independencia operativa vs cuenta:** Reactivar un `drivers` con `profiles.is_active = FALSE` mantiene `profiles.is_active = FALSE` y `token_valid_after` intacto (el conductor sigue bloqueado para login/RPCs).
- **Pruebas HTTP con JWT reales (Staging):**
  - `POST /rest/v1/rpc/reactivate_driver` con `anon` (`2026-12-15`): **`401` (`42501` `permission denied`) — PASS**.
  - `POST /rest/v1/rpc/reactivate_driver` con `service_role` (UUID inexistente, `2026-12-15`): **`400` (`P0001` `Motoquero no encontrado.`) — PASS**.
  - `POST /rest/v1/rpc/reactivate_driver` con JWT real `DRIVER` / `SUPERADMIN` y flujo WebApp `/drivers` (`drivers.ts` local): **PENDIENTE** (requiere credenciales de prueba/sesión y deploy Preview de `drivers.ts`).
- **Resultados ejecutados (`2026-12-15`):**
  - PG17 local (`DB` + `DB_RB`, `test_f03_a_reactivate_driver_hardening.mjs`): **`F03_BLOQUE_A_PG17_ALL_PASS`**.
  - Estática (`tsc`, `lint`, `next build`): **PASS** (`0` errores).
  - Staging SQL (`sfasatzcowqwrtgsbagh`, `7/7` pruebas con `ROLLBACK` + verificación `proacl`/`proowner`/`proconfig`): **PASS** (dictamen global: `STAGING_BLOQUE_A_PARTIAL`).
- **Criterios de aceptación:** `exec_anon = false`, validación `is_active_account()` + rol, `drivers.ts` fallback no enmascara errores `42501`.
- **Rollback funcional seguro (`DB_RB`):**
  - Verificar que `pg_get_functiondef` coincide con la definición funcional de `20261006000000:64-131`, `proowner` = `postgres` y `proconfig` contiene `search_path=public, pg_temp`.
  - Verificar que `anon` **no** puede ejecutar `reactivate_driver`: `has_function_privilege('anon', 'public.reactivate_driver(uuid)', 'EXECUTE') = false`.
  - Verificar que `authenticated` **no** puede ejecutar `reactivate_driver` sobre la definición histórica: `has_function_privilege('authenticated', 'public.reactivate_driver(uuid)', 'EXECUTE') = false`.
  - Verificar que `service_role` **sí** conserva ejecución: `has_function_privilege('service_role', 'public.reactivate_driver(uuid)', 'EXECUTE') = true`.
  - Verificar en `pg_proc.proacl` que `PUBLIC` **no** conserva `EXECUTE` (ausencia de entrada `=X/` para `grantee = 0`/`PUBLIC`, `anon` y `authenticated`).
  - Verificar mediante prueba de ejecución que un usuario `authenticated` sin privilegios (`DRIVER`, `CLIENT_USER` u `OPERATOR`) **no** puede invocar `reactivate_driver` (rechazo `42501` / `permission denied for function`).
  - **Restauración histórica exacta:** No forma parte de la prueba estándar `DB_RB`; documentada solo como procedimiento excepcional con advertencia explícita de reapertura de `SEC-F02-01`.

### Bloque B — RPC Authorization (`assign`, `update_status`, `request_surcharge`, `set_availability`, `sync_offline`, `create_settlement`)
- **Pruebas SQL (PG17) por RPC:**
  1. **`set_driver_availability_atomic`:** Rechaza `anon`, `service_role` (`auth.uid() IS NULL`), no-`DRIVER`, `DRIVER` inactivo/revocado, `status = 'baja'`, o con carreras activas; permite `DRIVER` activo propio (`available ↔ offline`).
  2. **`assign_ride_driver_atomic`:** Rechaza (`42501` / `permission denied`) `anon`, **`service_role` (`exec_service_role = false` y `auth.uid() IS NULL`)**, `DRIVER`, `CLIENT_USER`, `OPERATOR` inactivo/revocado, perfil faltante o `role IS NULL` (sin fallback `'OPERATOR'`), contexto no reconocido; permite `SUPERADMIN..OPERATOR` activos; valida cupo (`< 2`).
  3. **`update_ride_status_atomic`:** Rechaza (`42501` / `permission denied`) `anon`, **`service_role` (`exec_service_role = false` y `auth.uid() IS NULL`)**, `CLIENT_USER`, `DRIVER` inactivo/revocado, perfil faltante/`role NULL`, `DRIVER` sobre carrera ajena, `assigned → completed`, `→ cancelled` por `DRIVER`, doble `ontheway`; permite `SUPERADMIN..OPERATOR` activos y `DRIVER` activo propio (`assigned → ontheway → completed`).
  4. **`request_ride_surcharge_atomic`:** Rechaza (`42501` / `permission denied`) `anon`, **`service_role` (`exec_service_role = false` y `auth.uid() IS NULL`)**, no-`DRIVER`, `DRIVER` inactivo/revocado, carrera ajena, `surcharge_status IS NOT NULL`, monto `<= 0` o `> 5000`; permite `DRIVER` activo en carrera propia.
  5. **`sync_offline_ride_atomic`:** Rechaza `service_role` (`exec_service_role = f`), `DRIVER`/`CLIENT_USER`, `OPERATOR` inactivo/revocado; valida `ride_offline_origins`, `p_expected_revision`, `p_local_seq` monotónico y replay idempotente.
  6. **`create_driver_settlement_atomic`:** Rechaza (`42501` / `permission denied`) `anon`, **`service_role` (`exec_service_role = false` y `auth.uid() IS NULL`, protege `created_by`/`settled_by`)**, `DRIVER`, `CLIENT_USER`, `OPERATOR`, `SUPERVISOR` inactivo/revocado (`get_user_role() IS NULL`, verificando cierre de bug `NULL NOT IN`), perfil ausente y contexto no reconocido; permite `SUPERADMIN | ADMIN | SUPERVISOR` activos; **comprueba conservación exacta de la fórmula financiera 80/20, redondeo por carrera e idempotencia**.
  - **Rollback seguro (`DB_RB` Bloque B — aislado en PG17):** Tras aplicar migración y rollback, verificar definiciones históricas exactas, `OWNER TO postgres`, `search_path` original, `has_function_privilege('anon', ..., 'EXECUTE') = false`, **`has_function_privilege('authenticated', ..., 'EXECUTE') = false`**, **`has_function_privilege('service_role', ..., 'EXECUTE') = false`**, ausencia de `PUBLIC` en `proacl`, y validar procedimiento *forward-fix*.
- **Pruebas HTTP con JWT reales (Staging):** Invocar `/rest/v1/rpc/update_ride_status_atomic`, `assign_ride_driver_atomic`, `request_ride_surcharge_atomic` y `create_driver_settlement_atomic` con `anon`, **`service_role` (rechazo `401`/`403` `42501`)**, JWT `DRIVER`/`OPERATOR` según matriz y validar rechazo tras desactivación (`is_active = false` / `iat < token_valid_after`) *(pendiente de despliegue a Staging)*.
- **Resultados ejecutados localmente (`2026-12-15`):**
  - PG17 local (`DB` + `DB_RB`, `test_f03_b_rpc_authorization_hardening.mjs`): **`FASE03_BLOQUE_B_LOCAL_PG17_PASS`** (4 RPCs endurecidas + concurrencia `assign` + idempotencia y 80/20 `create_driver_settlement_atomic` + regresiones `set_driver_availability_atomic`/`sync_offline_ride_atomic` + rollback seguro 1:1 con `exec_anon=false`, `exec_authenticated=false`, `exec_service_role=false`).

### Bloque B2 — Endurecimiento de RPCs escritoras (`reassign_ride_driver_atomic`, `confirm_ride_fare_atomic`, `assign_corporate_favorite_driver_atomic`)
- **Pruebas SQL obligatorias (PG17 `DB` + `DB_RB`):**
  1. **`reassign_ride_driver_atomic`:** Permite `SUPERADMIN`, `ADMIN` y `SUPERVISOR`/`OPERATOR` con `rides.reassign` activos (conserva liberación móvil previo, `ride_reassignments` y `ride_timeline`). Rechaza (`42501`) `SUPERVISOR`/`OPERATOR` sin `rides.reassign`, `DRIVER`, `CLIENT_USER`, usuario sin perfil/rol (sin fallback `OPERATOR`), cuenta `is_active = false`, JWT revocado (`iat < token_valid_after`), `service_role` y `anon`.
  2. **`confirm_ride_fare_atomic`:** Permite `SUPERADMIN..OPERATOR` activos (conserva recálculo `total_fare` y `ride_timeline`). Rechaza (`42501`) `DRIVER`, `CLIENT_USER`, sin rol, cuenta inactiva, JWT revocado, `service_role` y `anon`.
  3. **`assign_corporate_favorite_driver_atomic`:** Permite `SUPERADMIN..OPERATOR`, `CLIENT_USER` `PRIMARY_ADMIN` (matriz y sucursal propia) y `CLIENT_USER` `REQUESTER` (carrera propia en matriz y sucursal asignada `ACTIVE`), conservando `fare_pending`, `driver_unavailable`, `capacity_full` y `ride_timeline`. Rechaza (`42501`) `CLIENT_USER` de empresa ajena, membresía `company_users.is_active = false`, `LEGACY_SHARED`, `REQUESTER` sobre carrera de otro `customer_id` o sucursal sin asignación `ACTIVE`, `DRIVER`, sin rol, cuenta inactiva, JWT revocado, `service_role` y `anon`.
  4. **ACL y Rollback exacto (`DB_RB`):** En `DB`, `exec_authenticated = true` y `exec_anon = exec_service_role = pub_exec = false`; tras rollback en `DB_RB`, restauración 1:1 de definiciones históricas, `owner`, `search_path` y ACL previos (`exec_anon = false`, `exec_authenticated = true`, `exec_service_role = true`, `pub_exec = false`).
- **Resultados ejecutados localmente (`2026-12-15`):**
  - PG17 local (`DB` + `DB_RB`, `test_f03_b2_rpc_authorization_hardening.mjs`): **`FASE03_BLOQUE_B2_LOCAL_PG17_PASS`** + `tsc` (`0`), `eslint` (`0` errores), `next build` (`0`).

### Bloque C — RLS & Timeline (`ride_timeline` + `driver_settlement_items`)
- **Pruebas SQL obligatorias (PG17):**
  - Verificar `has_table_privilege` efectivo (`anon` sin escritura; `authenticated` con `SELECT, INSERT` en `ride_timeline` controlado por RLS; `authenticated` en `driver_settlement_items` solo `SELECT = true`) y `relforcerowsecurity = false` en `ride_timeline`.
  1. **`DRIVER` `INSERT` directo en `ride_timeline`** (con `actor_id = auth.uid()` y con `actor_id = NULL`) → rechazo `42501`.
  2. **`DRIVER` vía `update_ride_status_atomic`** (`SECURITY DEFINER`) → éxito e inserta fila en `ride_timeline` con `actor_id = auth.uid()`.
  3. **`DRIVER` vía `request_ride_surcharge_atomic`** (`SECURITY DEFINER`) → éxito e inserta fila en `ride_timeline` con `actor_id = auth.uid()`.
  4. **Central (`OPERATOR`/`SUPERVISOR`/`ADMIN`/`SUPERADMIN`) `INSERT` directo (`addTimelineEvent`)** con `actor_id = auth.uid()` → éxito; con `actor_id = NULL` o UUID ajeno → rechazo `42501`.
  5. **`CLIENT_USER` / `REQUESTER` `INSERT` directo en `ride_timeline`** (incluso en carrera propia) → rechazo `42501`.
  6. **`authenticated` `UPDATE` o `DELETE` en `ride_timeline`** → rechazo (`permission denied` `42501` por `REVOKE`).
  - **`SELECT` sin recursión en `ride_timeline`:** `DRIVER` ve solo carreras propias (`0` filas ajenas); `CLIENT_USER`/`REQUESTER` ve solo carreras de su empresa (`D-048`/`D-051`/`D-053`); `SUPERVISOR` ve todo (`0` errores de recursión).
  - `anon`/`authenticated` intentando `INSERT`/`UPDATE`/`DELETE` en `driver_settlement_items` → rechazo (`0` políticas de escritura).
  - **Aislamiento adicional (`D-048`, `D-053`):** `DRIVER` consultando `driver_settlement_items` ve solo sus liquidaciones; `REQUESTER` consultando `corporate_tickets` accede solo a columnas permitidas (`amount`, sin `settlement_id`); cuenta inactiva / JWT revocado / perfil inexistente rechazados.
- **Rollback (`DB_RB`):** Restauración 1:1 de políticas RLS (`8` políticas) y `GRANT` previos verificada en `pg_policies` y `has_table_privilege`.
- **Resultados ejecutados localmente (`2026-12-15`):**
  - PG17 local (`DB` + `DB_RB`, `test_f03_c_rls_and_data_access_hardening.mjs`): **`FASE03_BLOQUE_C_LOCAL_PG17_PASS`** (aislamiento `SELECT` sin recursión, `INSERT` Central, rechazo `DRIVER`/`CLIENT_USER`/`actor_id NULL`/ajeno/inactivo/revocado, RPCs `SECURITY DEFINER` operativas, `driver_settlement_items` solo `SELECT`, regresiones A/B/B2 y rollback 1:1) + `tsc`/`eslint`/`next build` (`0`).

### Bloque D — Realtime (`public.rides` y Reasignación `Driver A → Driver B`)
- **Resultados ejecutados localmente (`2026-12-15`):**
  - PG17 local (`DB` + `DB_RB`, `test_f03_d_realtime_rides_publication.mjs`): **`FASE03_BLOQUE_D_LOCAL_PG17_PASS`** (publicación idempotente exclusiva de `public.rides`, `relreplident = 'd'`, rollback `DB_RB` idempotente 1:1, regresiones A/B/B2/C) + `tsc`/`eslint`/`next build` (`0` tras ajuste en `operations/page.tsx`).
- **Pruebas de Integración en Staging (`V5-03` + Clientes — pendientes de despliegue):**
  - `pg_publication_tables` confirma `public.rides` en `supabase_realtime` (`user_permissions` fuera).
  - `/operations` (`60s` conectado / `10s` desconectado + `visibilitychange`) y `/driver` (`60s` / `10s` + `visibilitychange`) alcanzan `SUBSCRIBED`.
  - **Reasignación `Driver A → Driver B`:**
    1. Asignar carrera a `Driver A` → `Driver A` recibe `INSERT`/`UPDATE` en `< 2s`; `Driver B` recibe `0` eventos.
    2. Reasignar carrera a `Driver B` → `Driver B` recibe evento Realtime (`rides_select_policy` sobre `NEW`); **`Driver A` recibe `0` eventos Realtime** (comportamiento esperado por RLS sobre `NEW`) y recibe notificación vía Outbox/FCM (Bloque E) o refresca al reconectar/polling.
    3. Cancelar carrera asignada a `Driver A` → `Driver A` recibe `UPDATE` (`Case A`).
- **Rollback (`DB_RB`):** `ALTER PUBLICATION supabase_realtime DROP TABLE public.rides` + restauración de `operations/page.tsx`.

### Bloque E — FCM (`user_device_tokens` + Transactional Outbox)
- **Pruebas SQL (PG17) y Unitarias (ver `FASE03_BLOQUE_E_FCM_DISCOVERY_REPORT.md`):**
  - Trigger `trg_enqueue_ride_fcm_outbox` sobre `public.rides` (`assign`, `reassign` -> `RIDE_ASSIGNED` + `RIDE_REASSIGNED_AWAY`, `cancel`, `surcharge_resolved`) inserta fila `PENDING` en `notification_outbox` dentro de la misma transacción; si la transacción hace `ROLLBACK`, **no** queda evento en `notification_outbox`.
  - `event_key` único previene duplicados (`ON CONFLICT (event_key) DO NOTHING`).
  - Worker servidor reclama con `FOR UPDATE SKIP LOCKED` y lease de `120s` (`locked_at` + `lock_token`), recupera eventos `PROCESSING` abandonados, rechaza `mark_notification_outbox_result` con `lock_token` expirado, ejecuta reintentos con `next_retry_at`, mueve a `DEAD_LETTER` tras `max_attempts`, desactiva tokens `UNREGISTERED`, y verifica `claim`/`mark` rechazando `authenticated`/`anon`, autorización Central en `/api/notifications/flush` y `CRON_SECRET` en `/api/cron/notifications-dispatch`.
- **Pruebas HTTP con JWT reales (`Bearer`) & Emulador API 37:** Registro/baja de token en `/api/mobile/device-tokens` rechazando `anon`/`is_active = false`/JWT revocado; recepción de push único (sin duplicados) en asignación, reasignación (`Driver A` y `Driver B`) y cancelación.
- **Rollback (`DB_RB`):** `DROP TABLE` de `notification_outbox` y `user_device_tokens` + limpieza de triggers/inserts en RPCs.

### Bloque F — Android Support RPCs (`check_ride_ticket_eligible`, `get_driver_cash_summary`)
- **Pruebas SQL (PG17) Positivas y Negativas:**
  - `check_ride_ticket_eligible(p_ride_id)`:
    - Positivas: `DRIVER` dueño con empresa habilitada (`true`), empresa sin Ticket (`false`), cliente particular con `uses_ticket_contract = true` (`true`).
    - Negativas: `DRIVER` intentando consultar carrera de otro conductor (`42501`), `DRIVER` desactivado (`42501`), `CLIENT_USER` (`42501`), `anon` (`42501`), `ride_id` inexistente (`P0404`/`false`). Confirmar que `DRIVER` sigue sin poder hacer `SELECT` en `companies`/`customers`.
  - `get_driver_cash_summary(p_period, p_only_pending)`:
    - Positivas: `'today'` en zona `America/La_Paz` vs `'all'`, `p_only_pending = true` (excluye carreras ya liquidadas en `driver_settlements` cerradas, incluye carreras de liquidaciones `voided`), montos impares comparando redondeo por carrera `SUM(ROUND(total_fare * 0.80, 2))` con `create_driver_settlement_atomic` (`diferencia = 0.00`).
    - Negativas: aislamiento estricto por `auth.uid()` (un `DRIVER` jamás ve montos de otro `DRIVER`), rechazo a `CLIENT_USER`, `OPERATOR`, `anon` y `DRIVER` desactivado.
- **Pruebas Estáticas:** `npx tsc --noEmit` (`0`), `npm run lint` (`0` errores), `npm run build` (`0`), `git diff --check` (`0`).
- **Rollback (`DB_RB`):** `DROP FUNCTION` de ambas RPCs verificando `0` objetos residuales.

---

## 2. Regla Transversal de Rollback Verificable
Toda migración de los Bloques **A–F** deberá probarse en PostgreSQL 17 local desechable (`DB_RB`) aplicando la migración y ejecutando su rollback para comprobar restauración exacta de: definiciones SQL, ACL/`GRANT` seguros (sin reabrir `PUBLIC:EXECUTE` ni `authenticated` sobre la definición histórica en Bloque A), políticas RLS, publicaciones Realtime, triggers e índices.
