# FASE 03 — QA2 RW: Preparación de Pruebas de Aislamiento y Reasignación (`DRIVER A → DRIVER B`)

**Fecha:** 2026-12-21  
**Entorno:** Supabase Staging (`sfasatzcowqwrtgsbagh`)  
**Rama / HEAD:** `staging` / `730145024b192d4bbbfb7b2302a4b662de8b5731`  
**Estado:** `READINESS COMPLETE — PENDIENTE DE AUTORIZACIÓN EXPRESA PARA EJECUTAR`  

---

## 1. Datos Revalidados en Supabase Staging (`sfasatzcowqwrtgsbagh`)

Consultas `READ-ONLY` ejecutadas el `2026-12-21`:

- **DRIVER A (`Móvil #1`):**
  - `drivers.id`: `d696443d-81e6-4063-a6e6-8965aca79e74`
  - `profile_id`: `8d67a7a2-39f6-49cb-947e-a64749534737`
  - `status`: `available`
- **DRIVER B (`Móvil #2`):**
  - `drivers.id`: `6a6a8792-540b-47a2-b901-1073395f444d`
  - `profile_id`: `29cfee42-0d66-4393-8459-47c3a388e450`
  - `status`: `available`
- **Carreras activas (`pending`, `assigned`, `ontheway`):** `0` filas (`[]`). Sin interferencias ni carreras previas reutilizables.
- **Tokens FCM activos (`user_device_tokens`):** `1` registro activo en `Móvil #2` (`id = 210535ea-6acb-4982-b658-f7d1d8b582f8`, `profile_id = 29cfee42-0d66-4393-8459-47c3a388e450`, `platform = android`, `is_active = true`).
- **`notification_outbox`:** `2` filas preexistentes `PENDING` del `2026-12-18` (`a887451a-62fe-4005-a71b-5c30bdea9dac` y `8f751c2e-23a0-4e85-8f4c-cf843d6499d5`), que **deben preservarse intactas**.

---

## 2. Triggers y RPCs Identificados

### Triggers en `public.rides`
- `trg_enqueue_ride_fcm_outbox` (`AFTER INSERT OR UPDATE ON public.rides`, función `fn_enqueue_ride_fcm_outbox()`, migración `20261215000006`): encola eventos en `public.notification_outbox` (`delivery_status = 'PENDING'`, `payload` JSONB con `ride_id`) al asignar (`RIDE_ASSIGNED`) o reasignar (`RIDE_REASSIGNED_AWAY`).

### RPCs de asignación y reasignación
1. **`public.assign_ride_driver_atomic(p_ride_id UUID, p_driver_id UUID)`** (`20261215000002:24-169`):
   - Autorizada a `SUPERADMIN`, `ADMIN`, `SUPERVISOR`, `OPERATOR` autenticados (`is_active_account() = TRUE`).
   - Pasa `rides.status` de `'pending'` a `'assigned'`, fija `drivers.status = 'busy'` e inserta en `ride_timeline`.
2. **`public.reassign_ride_driver_atomic(p_ride_id UUID, p_new_driver_id UUID, p_reason_category VARCHAR, p_reason_detail TEXT DEFAULT NULL)`** (`20261215000003:21-276`):
   - Autorizada a `SUPERADMIN`, `ADMIN`, `SUPERVISOR` u `OPERATOR` con permiso `rides.reassign` (`is_active_account() = TRUE`).
   - Mueve `rides.driver_id` de `A` a `B`, libera a `A` a `'available'`, fija `B` en `'busy'`, inserta en `ride_reassignments` y `ride_timeline` (si `p_reason_category = 'OTRO'`, exige `p_reason_detail`).

---

## 3. Seguridad y Prevención de Push FCM Real (`Móvil #2`)

- **Hallazgo crítico en `apps/jat-app/lib/services/rides.ts` (`L251, L287, L511`):** Las funciones cliente `assignRide()` y `reassignRide()` invocadas por la UI `/operations` ejecutan automáticamente `triggerNotificationFlushBestEffort()` (`POST /api/notifications/flush`), lo cual enviaría un push FCM real al token activo de `Móvil #2`.
- **Cómo evitarlo sin modificar código ni configuración global:**
  1. Ejecutar `assign_ride_driver_atomic` y `reassign_ride_driver_atomic` **directamente vía PostgREST RPC autenticado** (`/rest/v1/rpc/assign_ride_driver_atomic` y `/rest/v1/rpc/reassign_ride_driver_atomic` con JWT `ADMIN`/`OPERATOR`), **no** desde los botones de la UI `/operations`. Esto dispara exactamente los mismos eventos PostgreSQL/Realtime (`public.rides`) y triggers de BD, sin invocar `/api/notifications/flush`.
  2. El cron `/api/cron/notifications-dispatch` en `vercel.json` corre una vez al día (`0 4 * * *` UTC); limpiando las filas `notification_outbox` de la carrera sintética inmediatamente al terminar la prueba, ningún worker procesará los eventos QA2.
  3. No tocar `user_device_tokens` ni eliminar las 2 filas preexistentes de `notification_outbox`.

---

## 4. Secuencia Exacta de Ejecución (Cuando se Autorice)

1. **Pre-check:** Abrir dos clientes SSE `/api/realtime/rides` autenticados: uno como `DRIVER A` (`Móvil #1`) y otro como `DRIVER B` (`Móvil #2`) (en navegador/HTTP y/o `/driver`), verificando `0` carreras activas y `status = 'available'`.
2. **Crear carrera sintética `QA2-PHASE1`:** Insertar `1` carrera `pending` identificada en `notes`/`requester_person` como `QA2-PHASE1-ISOLATION` (anotando `<qa_ride_id>`).
3. **Asignar a DRIVER A (`QA2-02`):** Invocar `assign_ride_driver_atomic(p_ride_id: <qa_ride_id>, p_driver_id: 'd696443d-81e6-4063-a6e6-8965aca79e74')` con JWT `ADMIN`.
   - Verificar que `DRIVER A` recibe el evento SSE (`driver_id = d696443d-...`) y `DRIVER B` recibe **`0`** eventos.
4. **Polling residual (`QA2-04B`):** Con la carrera asignada a `DRIVER A` y pestaña visible en `/driver`, observar Network `~95 s` para confirmar el intervalo residual de `~45 s` (2 reconciliaciones, nunca `10 s`).
5. **Reasignar `DRIVER A → DRIVER B` (`QA2-03`):** Invocar `reassign_ride_driver_atomic(p_ride_id: <qa_ride_id>, p_new_driver_id: '6a6a8792-540b-47a2-b901-1073395f444d', p_reason_category: 'OTRO', p_reason_detail: 'QA2-PHASE1 isolation test')` con JWT `ADMIN`.
   - Verificar que `DRIVER B` recibe inmediatamente la carrera vía SSE (`driver_id = 6a6a8792-...`).
   - Verificar que `DRIVER A` recibe `0` eventos de `DRIVER B` y elimina la carrera de su UI en `<= 45 s` (o inmediato al reconectar SSE) sin duplicaciones ni filtraciones.
6. **Restauración inmediata (§5)** y verificación de conteos finales.

---

## 5. Plan de Restauración Verificable

1. Eliminar **únicamente** las filas de `public.notification_outbox` donde `payload->>'ride_id' = <qa_ride_id>` (preservando las 2 filas preexistentes `a887451a...` y `8f751c2e...`).
2. Eliminar filas de `public.ride_reassignments` donde `ride_id = <qa_ride_id>`.
3. Eliminar filas de `public.ride_timeline` donde `ride_id = <qa_ride_id>`.
4. Eliminar la carrera sintética `public.rides` donde `id = <qa_ride_id>`.
5. Verificar en Staging: `ACTIVE_RIDES = []`, `Móvil #1` (`d696443d-...`) = `available`, `Móvil #2` (`6a6a8792-...`) = `available`, `user_device_tokens` intacto y `notification_outbox` con las mismas `2` filas preexistentes.

**Efectos secundarios no reversibles:** La secuencia numérica de `ride_code` (`SJ-YYMM-XXXXXX`) avanza en `1` unidad al crear la carrera sintética (inocuo en Staging).

---

## 6. Acciones que Requieren Autorización Expresa

- Crear `1` carrera sintética `QA2-PHASE1` en `public.rides` (Staging).
- Ejecutar `assign_ride_driver_atomic` (→ `Móvil #1`) y `reassign_ride_driver_atomic` (`Móvil #1` → `Móvil #2`).
- Eliminar exclusivamente los registros sintéticos generados (`notification_outbox` del `<qa_ride_id>`, `ride_reassignments`, `ride_timeline`, `rides`).
