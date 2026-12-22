# FASE03_REMEDIATION_DESIGN.md
## Diseño Técnico Definitivo de Remediación — Seguridad, RPC, RLS, Realtime, FCM y Soporte Android Driver

- **Fecha:** `2026-12-15` *(revisado post-design review)*
- **Base verificada:** Supabase Staging `sfasatzcowqwrtgsbagh` (`STAGING_VERIFICATION_RESULTS_2026-12-15.md`), `SECURITY_DEEP_DIVE_DRIVER_FASE02.md`, `REALTIME_ARCHITECTURE_DISCOVERY.md`
- **Decisiones respetadas:** `D-055` (Dual Transport), `D-056` (Opción A asignación directa), `D-060` (seguridad PostgreSQL, sin `advance_ride_status`, sin `service_role` ni lógica financiera 80/20 en Flutter), preservación 80/20 y aislamiento `REQUESTER`/`DRIVER`.
- **Estado:**
  - **BLOQUE A (`SEC-F02-01`):** **COMPLETADO EN STAGING (`2026-12-15`, `78/78`, `STAGING_BLOQUE_A_PASS`)**.
  - **BLOQUE B (`SEC-F02-02`, `SEC-F02-03`, `NULL NOT IN`):** **COMPLETADO EN STAGING (`2026-12-15`, `79/79`, `FASE03_BLOQUE_B_STAGING_PASS` + `WEB_PASS_ANDROID_PENDING`, commit `77868b5`)**.
  - **BLOQUE C (`SEC-F02-04`, `SEC-F02-05`, `OBS-C-01`):** **DISCOVERY STAGING COMPLETADO (`FASE03_BLOQUE_C_DISCOVERY_COMPLETE` en `FASE03_BLOQUE_C_DISCOVERY_REPORT.md`; pendiente autorización de implementación local + PG17)**.
  - **BLOQUES D–F:** **SOLO DISEÑO** (pendientes de autorización; cero cambios en código, migraciones o Staging/Producción).

---

## 1. Clasificación de Hallazgos (Seguridad General vs Android Driver)

| Categoría | IDs | Alcance | ¿Bloquea iniciar Flutter? |
| :--- | :--- | :--- | :--- |
| **Vulnerabilidad confirmada (Seguridad general JATapp)** | `SEC-F02-01` (`reactivate_driver` sin auth/RBAC), `SEC-F02-02` (RPCs carrera sin `is_active_account`), `SEC-F02-04` (`ride_timeline_insert_policy` abierta a `DRIVER`) | Afecta WebApp + Móvil | **Bloquea exposición de piloto móvil**; Bloque A debe ejecutarse primero. |
| **Brecha de configuración (Seguridad general / Infra)** | `RT-F02-01` (`supabase_realtime` vacío en Staging), `SEC-F02-05` (`driver_settlement_items` políticas residuales) | Afecta WebApp (`/operations`, `/driver`) + Móvil | `RT-F02-01` no bloquea bootstrap Flutter, sí QA Realtime. |
| **Deficiencia arquitectónica** | `SEC-F02-03` (`COALESCE(..., 'OPERATOR')` en 2 RPCs), `RT-F02-02` (Driver A no recibe Realtime al reasignarse a Driver B) | Diseño RLS + Notificación | `SEC-F02-03` se corrige en Bloque B; `RT-F02-02` se resuelve con Transactional Outbox + FCM (Bloque E). |
| **Mejora necesaria exclusivamente para Android** | `D-055` Dual Transport (ya diseñado), Bloque E (FCM Outbox), Bloque F (`check_ride_ticket_eligible`, `get_driver_cash_summary`) | Solo cliente móvil (`apps/jat-driver`) | No bloquean iniciar proyecto Flutter, sí bloquean completar flujos del piloto. |
| **Requiere validación adicional** | `SEC-F02-06` (contrato cliente `'Ticket'`), `RT-F02-03` (`REPLICA IDENTITY DEFAULT` en runtime Staging), TTL GoTrue/FCM env | Runtime Staging | Validación en FASE 03/QA Staging. |

---

## 2. Diseño de Remediación de Seguridad (`BLOQUE A` y `BLOQUE B`)

### 2.1 Mecanismo Común `SECURITY DEFINER` y `service_role`
Reutilizar **`public.is_active_account()`** y **`public.get_user_role()`** (`20261202000001` / `20261202000002`), sin duplicar lógica de `iat` vs `token_valid_after`.
**Prohibido** usar `current_user = 'postgres'` como condición de autorización dentro de funciones `SECURITY DEFINER` (dentro de una función `SECURITY DEFINER` propiedad de `postgres`, `current_user` siempre evalúa a `'postgres'`).

Toda RPC endurecida debe clasificar el contexto de invocación exactamente en estas **4 ramas**:
1. **Usuario autenticado (`auth.uid() IS NOT NULL`):** Exigir `public.is_active_account() IS TRUE` y `public.get_user_role() IN (<roles_permitidos>)`; si falla, `RAISE EXCEPTION ... USING ERRCODE = '42501'`.
2. **Backend `service_role` (`auth.uid() IS NULL AND auth.role() = 'service_role'`):** Permitido **únicamente** en `reactivate_driver` (BLOQUE A). En las **4 RPCs de BLOQUE B** (`assign_ride_driver_atomic`, `update_ride_status_atomic`, `request_ride_surcharge_atomic`, `create_driver_settlement_atomic`), por principio de **mínimo privilegio** (sin consumidores `service_role` existentes), se **revoca `EXECUTE` a `service_role`** y se rechaza `auth.uid() IS NULL` con `42501`. Si en el futuro se requiere automatización de servidor, deberá diseñarse un contrato explícito de identidad de sistema, autorización y auditoría.
3. **`anon` (`auth.role() = 'anon'` o sin JWT):** Rechazo doble (`REVOKE EXECUTE FROM PUBLIC, anon` + rechazo `42501` en cuerpo).
4. **Contexto no reconocido (cualquier otro estado, p. ej. `auth.uid() IS NULL` con `auth.role() IS DISTINCT FROM 'service_role'`):** Rechazo fail-closed (`RAISE EXCEPTION ... USING ERRCODE = '42501'`).

### 2.2 Remediación de `public.reactivate_driver(p_driver_id UUID)` (`BLOQUE A`)
- **Uso legítimo verificado:** Exclusivamente desde `/drivers` (`middleware.ts:325` + `drivers/page.tsx:798`: **`SUPERADMIN`, `ADMIN`, `SUPERVISOR`**; `OPERATOR` no accede ni reactiva bajas).
- **Independencia operativa vs cuenta:** La reactivación operativa del registro (`drivers.status: 'baja' → 'available'`) es **totalmente independiente** de la reactivación de la cuenta de usuario (`profiles.is_active: FALSE → TRUE`). Reactivar `drivers` no habilita `profiles.is_active` ni modifica `token_valid_after`.
- **ACL y PostgREST:**
  - `REVOKE ALL ON FUNCTION public.reactivate_driver(UUID) FROM PUBLIC, anon;`
  - `GRANT EXECUTE ON FUNCTION public.reactivate_driver(UUID) TO authenticated, service_role;`
- **Autorización interna (`SECURITY DEFINER`, `SET search_path = public, pg_temp`):**
  - Rama 1 (usuario): `auth.uid() IS NOT NULL` → exigir `public.is_active_account() IS TRUE` y `public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR')`.
  - Rama 2 (backend): `auth.uid() IS NULL AND auth.role() = 'service_role'` → permitido.
  - Ramas 3 y 4 (`anon` / no reconocido): `RAISE EXCEPTION 'Permiso denegado...' USING ERRCODE = '42501'`.
- **Prevención de escalamiento y cliente (`lib/services/drivers.ts:218-256`):**
  - `reactivate_driver` solo muta `public.drivers`, nunca `public.profiles`.
  - Si `v_driver.profile_id IS NOT NULL`, registrar traza de reactivación operativa sin romper el `CHECK` de `user_lifecycle_audit_log`.
  - En `lib/services/drivers.ts`, el fallback client-side **no** debe ejecutarse ante errores `42501` o de regla de negocio.
- **Rollback específico Bloque A (diferenciación obligatoria):**
  - **Rollback funcional seguro (por defecto):** Restaura la definición SQL funcional previa de `20261006000000:64-131`, propietario `postgres` y `SET search_path = public, pg_temp`, **sin** volver a conceder `EXECUTE` a `PUBLIC`, `anon` ni `authenticated`:
    - `PUBLIC`: **DENEGADO**
    - `anon`: **DENEGADO**
    - `authenticated`: **DENEGADO**
    - `service_role`: **PERMITIDO**
    - Sentencias de privilegios:
      - `REVOKE ALL ON FUNCTION public.reactivate_driver(UUID) FROM PUBLIC, anon, authenticated;`
      - `GRANT EXECUTE ON FUNCTION public.reactivate_driver(UUID) TO service_role;`
    - **Condición obligatoria para `authenticated`:** La definición histórica (`20261006000000:64-131`) no valida internamente `auth.uid()`, `is_active_account()` ni el rol del invocador. Por ello, **no se debe conceder `EXECUTE` a `authenticated`** sobre dicha definición. Si tras un rollback se requiere habilitar `authenticated`, primero debe desplegarse una definición funcional que implemente validación de identidad, cuenta activa y RBAC.
    - **Verificación de catálogo post-rollback:** `proowner` = `postgres`, `proconfig` contiene `search_path=public, pg_temp`, `proacl` no contiene entradas para `PUBLIC` (`=X/...`), `anon` ni `authenticated`; `has_function_privilege('anon', 'public.reactivate_driver(uuid)', 'EXECUTE') = false`, `has_function_privilege('authenticated', 'public.reactivate_driver(uuid)', 'EXECUTE') = false` y `has_function_privilege('service_role', 'public.reactivate_driver(uuid)', 'EXECUTE') = true`.
  - **Restauración histórica exacta (procedimiento excepcional separado):** Únicamente mediante script/procedimiento manual excepcional fuera del rollback estándar si se requiriera paridad histórica literal (`PUBLIC:EXECUTE`, `postgres:EXECUTE`). **ADVERTENCIA CRÍTICA:** reestablecer `PUBLIC:EXECUTE` (o conceder `authenticated` sobre la definición histórica sin controles internos) **reabre la vulnerabilidad `SEC-F02-01`** y deja `reactivate_driver` expuesta vía PostgREST.

### 2.3 Endurecimiento de RPCs (`BLOQUE B`)

| RPC | Admite `service_role` (`auth.uid() IS NULL`) | Auth & Activo (`is_active_account`) | Roles Permitidos (`auth.uid() NOT NULL`) | Ownership / Estado | `EXECUTE` |
| :--- | :---: | :--- | :--- | :--- | :--- |
| **`set_driver_availability_atomic`** | **No** *(rechaza `auth.uid() IS NULL`)* | Ya implementado (`auth.uid()` + `is_active_account()`) | `DRIVER` | `drivers.profile_id = auth.uid()` `FOR UPDATE`; `!= baja`; 0 activas | `authenticated, service_role` |
| **`assign_ride_driver_atomic`** | **No** *(rechaza `service_role` y `auth.uid() IS NULL`; `REVOKE service_role`)* | **Agregar** `is_active_account()` | `SUPERADMIN, ADMIN, SUPERVISOR, OPERATOR` *(quitar `COALESCE(..., 'OPERATOR')`)* | `rides` `pending`; `drivers` `!= baja/offline`, cupo `< 2` | `authenticated` |
| **`update_ride_status_atomic`** | **No** *(rechaza `service_role` y `auth.uid() IS NULL`; `REVOKE service_role`)* | **Agregar** `is_active_account()` | Central + `DRIVER` *(quitar `COALESCE(..., 'OPERATOR')`; rechazar `CLIENT_USER`)* | Si `DRIVER`: `driver_id` propio; no `assigned->completed`; no `cancelled`; 1 `ontheway` | `authenticated` |
| **`request_ride_surcharge_atomic`** | **No** *(rechaza `service_role` y `auth.uid() IS NULL`; `REVOKE service_role`)* | **Agregar** `auth.uid() IS NOT NULL` + `is_active_account()` | `DRIVER` | `driver_id` propio; `assigned`/`ontheway`; `surcharge_status IS NULL` | `authenticated` |
| **`sync_offline_ride_atomic`** | **No** (`exec_service_role = f`) | Ya implementado (`is_active_account()`) | `SUPERADMIN..OPERATOR` | `ride_offline_origins` + `p_expected_revision` + `p_local_seq` | `authenticated` |
| **`create_driver_settlement_atomic`** | **No** *(rechaza `service_role` y `auth.uid() IS NULL`; `REVOKE service_role`)* | **Corregir** `NULL NOT IN` + `is_active_account()` vía `get_user_role()` | `SUPERADMIN, ADMIN, SUPERVISOR` | Central liquida `completed` `is_settled=false` (80/20 + idempotencia intactos) | `authenticated` |

> **Hallazgo crítico `BLOQUE B` (`create_driver_settlement_atomic` — `20261123000002:201`):** `IF v_user_role NOT IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR')` omite el rechazo cuando `get_user_role()` retorna `NULL` (cuenta inactiva, JWT revocado, perfil ausente o `service_role`), porque `NULL NOT IN (...)` evalúa a `UNKNOWN` en SQL. Debe reemplazarse por validación explícita con `v_user_role IS NULL OR v_user_role NOT IN (...)` y `ERRCODE = '42501'`. **Rollback seguro Bloque B (validado solo en PG17 `DB_RB`):** restaura definiciones de `20261009120001`, `20261125000002`, `20261029000001` y `20261123000002` con `REVOKE ALL FROM PUBLIC, anon, authenticated, service_role;` (sin reabrir permisos vulnerables; deja temporalmente indisponibles despacho, estados, recargos y liquidaciones hasta aplicar *forward-fix*).

### 2.4 Endurecimiento de RPCs escritoras adicionales (`BLOQUE B2` — previo a `BLOQUE C`)

| RPC | Admite `service_role` | Auth & Activo (`is_active_account`) | Roles Permitidos (`auth.uid() NOT NULL`) | Ownership / Alcance | `EXECUTE` |
| :--- | :---: | :--- | :--- | :--- | :--- |
| **`reassign_ride_driver_atomic`** | **No** (`42501`, `REVOKE service_role`) | **Agregar** `auth.uid()` + `is_active_account()` | `SUPERADMIN, ADMIN` o `SUPERVISOR, OPERATOR` con `rides.reassign` *(quitar fallback `NULL -> OPERATOR`)* | Central (locks deterministas de carrera y conductores) | `authenticated` |
| **`confirm_ride_fare_atomic`** | **No** (`42501`, `REVOKE service_role`) | **Agregar** `auth.uid()` + `is_active_account()` | `SUPERADMIN, ADMIN, SUPERVISOR, OPERATOR` | Central (`status != cancelled`, `pending_confirmation`) | `authenticated` |
| **`assign_corporate_favorite_driver_atomic`** | **No** (`42501`, `REVOKE service_role`) | **Agregar** `auth.uid()` + `is_active_account()` | Allowlist: `SUPERADMIN..OPERATOR`, `CLIENT_USER` *(elimina `ELSE` abierto)* | Si `CLIENT_USER`: `company_users.is_active=TRUE`, `root_company_id`, `corporate_role IN ('PRIMARY_ADMIN','REQUESTER')` (rechaza `LEGACY_SHARED`); si `REQUESTER`: `customer_id` propio + `company_user_branches` en sucursales | `authenticated` |

> **Rollback `BLOQUE B2` (`DB_RB`):** `20261215000003_f03_b2_rpc_authorization_hardening_rollback.sql` (`285B5956...`) restaura 1:1 las definiciones históricas (`20261116120000`, `20261027000002`), `OWNER TO postgres`, `search_path = public, pg_temp, auth` y los ACL previos (`authenticated` y `service_role`). *(Rollback de emergencia documentado por separado: `REVOKE ALL ... FROM PUBLIC, anon, authenticated, service_role;`.)* Validado localmente: **`FASE03_BLOQUE_B2_LOCAL_PG17_PASS`** (`FASE03_BLOQUE_B2_IMPLEMENTATION_REPORT.md`).

---

## 3. Diseño de RLS y `ride_timeline` (`BLOQUE C`)

- **`ride_timeline_insert_policy` (`D-060`):**
  - Reemplazar por `FOR INSERT TO authenticated` con `WITH CHECK`:
    ```sql
    public.is_active_account()
    AND public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')
    AND actor_id = auth.uid()
    ```
  - `DRIVER` y `CLIENT_USER`/`REQUESTER` quedan bloqueados para `INSERT`/`UPDATE`/`DELETE` directo (`42501`); solo leen sus carreras vía `ride_timeline_select_policy`.
  - **Compatibilidad RLS + `SECURITY DEFINER`:** `public.ride_timeline` tiene `relrowsecurity = true` y **`relforcerowsecurity = false`** (`owner = postgres` con `BYPASSRLS`). Las RPCs escritoras (`assign_ride_driver_atomic`, `update_ride_status_atomic`, `request_ride_surcharge_atomic`, `reassign_ride_driver_atomic`, `confirm_ride_fare_atomic`, `assign_corporate_favorite_driver_atomic`) son `SECURITY DEFINER`, `OWNER postgres`, con `search_path` explícito y `actor_id = v_user_id` (`auth.uid()`). (`sync_offline_ride_atomic` v20 `20261209000002` ya no inserta en `ride_timeline`). **Hallazgo bloqueante (`BLOCKED_BY_AUTHORIZATION_FINDINGS`):** `reassign_ride_driver_atomic`, `confirm_ride_fare_atomic` y `assign_corporate_favorite_driver_atomic` omiten `is_active_account()`, mantienen `GRANT EXECUTE TO service_role`, y las dos primeras/tercera presentan respectivamente fallback `NULL -> 'OPERATOR'` y rama `ELSE` sin allowlist; deben endurecerse antes de o junto con BLOQUE C.
  - **Auditoría `addTimelineEvent` (`rides.ts:239,391,450`):** `addTimelineEvent` (`ride-timeline.ts:40`) es invocado exclusivamente en navegador por Central (`SUPERADMIN..OPERATOR`) en `createRide` (`L239`), `approveSurcharge` (`L391`) y `rejectSurcharge` (`L450`), siempre con `actor_id: userId` (`auth.uid()`). Existen **`0` consumidores backend** y **`0` eventos de sistema** dependientes de `actor_id = NULL`.
  - **`SELECT` sin recursión:** `ride_timeline_select_policy` usa `EXISTS (SELECT 1 FROM public.rides r WHERE r.id = ride_timeline.ride_id)` bajo `SECURITY INVOKER`; `rides_select_policy` (y `insert`/`update`/`delete`) no referencian `ride_timeline` (`0` riesgo de recursión).
- **`driver_settlement_items`:** `DROP POLICY IF EXISTS` sobre `driver_settlement_items_insert_policy`, `driver_settlement_items_update_policy` y `driver_settlement_items_delete_policy` (`{public}`), manteniendo `GRANT SELECT` exclusivo a `authenticated`.
- **Implementación y validación local (`BLOQUE C` — `2026-12-15`):** `20261215000004_f03_c_rls_and_data_access_hardening.sql` (`6C0252FC...`) + rollback exacto (`960DCDE9...`) validados en PG17 (`FASE03_BLOQUE_C_LOCAL_PG17_PASS`, `DB_RB` 1:1 exacto) y `tsc`/`eslint`/`next build` (`PASS`), ver `FASE03_BLOQUE_C_IMPLEMENTATION_REPORT.md`.

---

## 4. Diseño de Realtime (`BLOQUE D`)

### 4.1 Intervalos Reales Verificados y Matriz de Suscripciones
- **`/operations` (`app/(dashboard)/operations/page.tsx:503-511`):** `intervalMs = isRealtimeSubscribed ? 60000 : 10000` (`60s` conectado / `10s` desconectado) + `visibilitychange`.
- **`/driver` (`app/(dashboard)/driver/page.tsx:285-299`):** `intervalMs = isRealtimeSubscribed ? 60000 : 10000` (`60s` conectado / `10s` desconectado) + `visibilitychange`.

| Componente | Tabla | Evento | Roles | Información Permitida | Fallback |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Central (`/operations`)** | `public.rides` | `INSERT, UPDATE, DELETE` | `SUPERADMIN..OPERATOR` | Todas las carreras (`rides_select_policy`) | `60s` / `10s` + `visibilitychange` |
| **Central (`/operations`)** | `public.user_permissions` | **No publicar** | `SUPERADMIN..OPERATOR` | Config operativa | `loadSettings()` al montar y `visibilitychange` |
| **Android Driver / Web (`/driver`)** | `public.rides` | `INSERT, UPDATE` | `DRIVER` | Solo `driver_id` propio (`rides_select_policy`) | `60s` / `10s` + `resumed` + **FCM** |
| **Cliente / Empresa** | Ninguna en v1 | — | `CLIENT_USER` | Aislado por RLS | Recarga bajo demanda |

- **Publicación:** Incorporar únicamente `public.rides` en `supabase_realtime` (`REPLICA IDENTITY DEFAULT`); no publicar `user_permissions`, `drivers` ni `ride_timeline`, y retirar la suscripción `postgres_changes` sobre `user_permissions` en `operations/page.tsx:587-593` (conservando `loadSettings()` al montar, en `SUBSCRIBED` y en `visibilitychange`).
- **Implementación y validación local (`BLOQUE D` — `2026-12-15`):** `20261215000005_f03_d_realtime_rides_publication.sql` (`CEB5417D...`) + rollback idempotente (`E1E1B20B...`) + `operations/page.tsx` validados en PG17 (`FASE03_BLOQUE_D_LOCAL_PG17_PASS`, `DB_RB` 1:1 exacto, regresiones A/B/B2/C) y `tsc`/`eslint`/`next build` (`PASS`), ver `FASE03_BLOQUE_D_IMPLEMENTATION_REPORT.md`.
- **Reasignación `Driver A → Driver B`:** `Driver B` recibe `INSERT`/`UPDATE` por Realtime; `Driver A` **no** recibe Realtime por RLS sobre `NEW` y recibe notificación vía **FCM Outbox** (Bloque E).

---

## 5. Diseño de Notificaciones FCM con Transactional Outbox (`BLOQUE E`)

Sin colas externas (sin RabbitMQ/BullMQ); se implementa **Transactional Outbox** directamente en PostgreSQL + procesador en Next.js:

1. **Tabla `public.user_device_tokens`:** `id`, `profile_id` (FK `profiles`), `fcm_token` (`UNIQUE`), `platform` (`android | ios`), `device_id`, `is_active`, `last_seen_at`, `created_at`, `updated_at`.
2. **Tabla `public.notification_outbox`:**
   - `id UUID PK DEFAULT gen_random_uuid()`
   - `event_key TEXT NOT NULL UNIQUE` (idempotencia; ej. `ride_assigned:{ride_id}:{driver_id}:{ts}` o `ride_reassigned_away:{ride_id}:{old_driver_id}:{ts}`)
   - `target_profile_id UUID NOT NULL REFERENCES public.profiles(id)`
   - `event_type TEXT NOT NULL CHECK (event_type IN ('RIDE_ASSIGNED', 'RIDE_REASSIGNED_AWAY', 'RIDE_CANCELLED', 'SURCHARGE_RESOLVED'))`
   - `payload JSONB NOT NULL` (`ride_id`, `ride_code`, `event_key`)
   - `delivery_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (delivery_status IN ('PENDING', 'PROCESSING', 'SENT', 'FAILED', 'DEAD_LETTER'))`
   - `attempt_count INT NOT NULL DEFAULT 0`, `max_attempts INT NOT NULL DEFAULT 5`, `next_retry_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `locked_at TIMESTAMPTZ`, `last_error TEXT`, `sent_at TIMESTAMPTZ`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`.
3. **Ciclo de vida (diseño definitivo `FASE03_BLOQUE_E_FINAL_DESIGN_PASS`):**
   - **Registro transaccional sin alterar RPCs de negocio:** Trigger `AFTER INSERT OR UPDATE ON public.rides` (`trg_enqueue_ride_fcm_outbox`, `SECURITY DEFINER`, `OWNER postgres`) inserta en `notification_outbox` dentro de la **misma transacción** usando `event_key` con `txid_current()` + `nextval('public.notification_outbox_event_seq')` (sin pérdida en múltiples transiciones dentro de una misma TX), cubriendo `RIDE_ASSIGNED`, `RIDE_REASSIGNED_AWAY`, `RIDE_CANCELLED` y `SURCHARGE_RESOLVED`.
   - **Registro seguro de tokens (`user_device_tokens` + `D-055`):** `GRANT SELECT` exclusivo a `authenticated` (RLS `profile_id = auth.uid() AND is_active_account()`), mutaciones únicamente vía `register_device_token_atomic` / `deactivate_device_token_atomic` (`platform = 'android'` en piloto) y `/api/mobile/device-tokens` (`D-055` Bearer).
   - **Lease (`120s`) y procesamiento servidor:** `/api/notifications/flush` (Central `SUPERADMIN..OPERATOR` + cooldown) y `/api/cron/notifications-dispatch` (`CRON_SECRET`) reclaman lotes vía `claim_notification_outbox_batch` (`service_role` exclusivo, `FOR UPDATE SKIP LOCKED`, recupera `PROCESSING` con `locked_at < now() - 120s` y asigna `lock_token`), y `mark_notification_outbox_result` exige `lock_token` vigente.
   - **Entrega `at-least-once` y deduplicación en Android:** FCM no garantiza `exactly-once`; si el worker falla tras envío antes de marcar `SENT`, al vencer el lease de `120s` se reenvía y Android deduplica persistentemente por `data.event_key`, consultando `public.rides` como fuente de verdad. Ante `UNREGISTERED`, desactiva `user_device_tokens.is_active = FALSE`.

---

## 6. RPCs Complementarias para Android (`BLOQUE F`)

1. **`public.check_ride_ticket_eligible(p_ride_id UUID) RETURNS BOOLEAN`:** `SECURITY DEFINER`, `SET search_path = public, pg_temp`, exige `auth.uid() IS NOT NULL AND is_active_account()`, rol `DRIVER` (solo carrera propia) o Central, reutiliza `_resolve_effective_company_contract_internal` / `customers.uses_ticket_contract`, retorna solo `BOOLEAN`.
2. **`public.get_driver_cash_summary(p_period TEXT DEFAULT 'today', p_only_pending BOOLEAN DEFAULT FALSE) RETURNS JSONB`:** `SECURITY DEFINER`, `SET search_path = public, pg_temp`, exige `DRIVER` activo (`auth.uid()`), resuelve `driver_id` internamente, aplica redondeo por carrera `SUM(ROUND(total_fare * 0.80, 2))` idéntico a `create_driver_settlement_atomic`.

---

## 7. Plan de Ejecución y Rollback Transversal

Cada migración (Bloques **A–F**) debe incluir su script `*_rollback.sql` verificable en **PostgreSQL 17 local desechable (`DB_RB`)** restaurando explícitamente:
1. **Definiciones SQL** exactas de funciones modificadas/eliminadas (`pg_get_functiondef`).
2. **Propietario, `search_path`, ACL y `GRANT`/`REVOKE`** (`proacl`, `relacl`, `proowner`, `has_function_privilege`), aplicando **rollback funcional seguro** en Bloque A para no reintroducir `SEC-F02-01`.
3. **Políticas RLS** exactas (`pg_policies`: `USING`, `WITH CHECK`, `roles`).
4. **Publicaciones Realtime** (`ALTER PUBLICATION supabase_realtime DROP TABLE ...`).
5. **Triggers e índices** creados o modificados (`DROP TRIGGER`, `DROP INDEX`, restauración de triggers previos).

| Orden | Bloque | Migraciones / Archivos | Dependencias | Rollback |
| :---: | :---: | :--- | :--- | :--- |
| **1** | **A** | Migración A (`reactivate_driver`) + `lib/services/drivers.ts` | Ninguna | Rollback funcional seguro: fn `20261006000000`, owner, `search_path`, manteniendo `REVOKE PUBLIC, anon, authenticated` y `GRANT service_role` *(restauración histórica `PUBLIC:EXECUTE` solo excepcional)* |
| **2** | **B** | Migración B (`assign`, `update_status`, `request_surcharge`, `create_settlement`) | Bloque A | Rollback seguro (`DB_RB`): restaurar 4 fns, owners, `search_path` y `REVOKE PUBLIC, anon, authenticated, service_role` *(solo forward-fix)* |
| **3** | **C** | Migración C (`ride_timeline_insert_policy` + drop residual `driver_settlement_items`) | Bloque B | Restaurar políticas `20261202000002` y `20260911000002` |
| **4** | **D** | Migración D (`supabase_realtime` `public.rides`) + `operations/page.tsx` | Ninguna | `DROP TABLE public.rides` de `supabase_realtime` + restaurar `operations/page.tsx` |
| **5** | **E** | Migración E (`user_device_tokens`, `notification_outbox`) + BFF/Outbox worker | Bloques B, D, `D-055` | `DROP TABLE` outbox/tokens + revertir BFF |
| **6** | **F** | Migración F (`check_ride_ticket_eligible`, `get_driver_cash_summary`) | Bloque B | `DROP FUNCTION` de las 2 RPCs |
