# FASE 03 — Plan de Implementación de Fase 1 (Sin Modificaciones Aún)

**Fecha:** 2026-12-21  
**Estado:** `PREPARED — PENDIENTE DE AUTORIZACIÓN DE IMPLEMENTACIÓN`  
**Alcance:** Exclusivamente `apps/jat-app` (4 archivos objetivo). Sin cambios en SQL, RLS, autenticación `D-055`, Flutter ni `apps/jat-demo`.  

---

## 1. Principios y Restricciones de Fase 1

- **No** deshabilitar Realtime ni reemplazarlo por polling permanente.
- **No** exponer tokens `HttpOnly` al JS del navegador (`D-055` intacto).
- **No** modificar RLS, privilegios SQL, `token_valid_after`, contratos móviles ni FCM (`D-062`).
- **No** crear canales Broadcast nuevos todavía (pertenece a Fases 2–3).

---

## 2. Detalle Técnico por Componente

### 2.1 `apps/jat-app/app/api/realtime/rides/route.ts`

1. **Problema actual:** Solo permite `CENTRAL_ROLES` (`SUPERADMIN`, `ADMIN`, `SUPERVISOR`, `OPERATOR`, `L6, L20-26`), devolviendo `403` si un `DRIVER` intenta usar el puente SSE. Por eso `/driver` Web intentó conectarse directamente vía `/api/supabase`.
2. **Causa técnica:** El endpoint no contempla el rol `DRIVER` ni filtra la suscripción `postgres_changes` por `driver_id` del conductor autenticado.
3. **Cambio mínimo necesario:**
   - Permitir `DRIVER` además de `CENTRAL_ROLES` en `GET /api/realtime/rides` (`403` para `CLIENT_USER` o roles no permitidos).
   - Si `auth.ctx.role === 'DRIVER'`:
     - Resolver `driver` (`id, status`) desde `public.drivers` donde `profile_id = auth.ctx.userId`; si no existe o `driver.status === 'baja'`, responder `403`.
     - Suscribir usando **exclusivamente** `ANON_KEY` + `realtimeClient.realtime.setAuth(auth.ctx.accessToken)` (nunca `SERVICE_ROLE_KEY`), confiando la autorización real a `rides_select_policy` (RLS) y añadiendo `filter: 'driver_id=eq.' + driver.id` solo como optimización.
     - Como defensa en profundidad antes de `send()`, si `auth.ctx.role === 'DRIVER'` y `payload.new?.driver_id && payload.new.driver_id !== driver.id`, descartar el frame; enviar únicamente campos operativos mínimos de la carrera (nunca tokens ni metadatos de sesión).
   - Mantener `CENTRAL_ROLES` sin filtro `driver_id`.
4. **Comportamiento esperado:** Central recibe eventos SSE de todas las carreras; `DRIVER` Web recibe eventos SSE únicamente de sus carreras asignadas sin exponer `access_token` al navegador (`D-055`).
5. **Riesgo funcional:** Bajo `REPLICA IDENTITY DEFAULT` y `rides_select_policy`, si Central reasigna una carrera de `DRIVER A` a `DRIVER B`, RLS impide que `DRIVER A` reciba el evento `UPDATE` (ver Revisión B §4.2). **Mitigación en Fase 1:** reconciliación acotada en `driver/page.tsx` únicamente mientras tenga carreras activas y pestaña visible; solución definitiva en Fase 3 (Broadcast privado `driver:{id}:inbox`).
6. **Prueba de regresión y negativas:**
   - Sin sesión → `401`.
   - `CLIENT_USER` → `403`.
   - `profiles.is_active = false` o `drivers.status = 'baja'` → `403`.
   - `OPERATOR` → `200` SSE.
   - Prueba negativa con 2 conductores (`DRIVER A` y `DRIVER B`): `DRIVER A` suscrito a `/api/realtime/rides` recibe `0` eventos SSE cuando se crea/asigna/actualiza una carrera de `DRIVER B`.
7. **Criterio de aceptación:** `DRIVER` Web establece conexión SSE `200` sin errores `403` en `/api/supabase/realtime/v1/websocket`.
8. **Rollback:** Revertir `app/api/realtime/rides/route.ts` al estado de `7301450`.

---

### 2.2 `apps/jat-app/app/(dashboard)/driver/page.tsx`

1. **Problema actual:**
   - `L310-361`: usa `createClient()` (`/api/supabase`) para suscribirse a `postgres_changes`, generando `26.000` peticiones `403` en `/api/supabase/realtime/v1/websocket` y dejando `isRealtimeSubscribed = false`.
   - `L294-307`: ejecuta `setInterval(..., 10000)` de forma permanente incluso con la pestaña oculta (`document.hidden === true`).
2. **Causa técnica:** El proxy `/api/supabase/[...path]` bloquea WebSockets y `persistSession: false` impide `getSession()` en el navegador. Además, el `setInterval` carece de comprobación de `document.hidden` y no se detiene cuando Realtime está sano.
3. **Cambio mínimo necesario:**
   - Reemplazar la suscripción `supabase.channel(...)` en `L310-361` por un controlador SSE único (`eventSourceRef`) conectado a `/api/realtime/rides` únicamente cuando `document.visibilityState === 'visible'` (cerrándolo al ocultarse la pestaña y en unmount).
   - Al regresar a `visible`: reabrir SSE (si no existe `eventSourceRef.current`) y ejecutar **una sola reconciliación** (`loadDriverData(true)`) en `SUBSCRIBED` (con guard de in-flight / debounce `>= 1000 ms` para no duplicar entre `visibilitychange` y `SUBSCRIBED`).
   - Política de polling:
     - Pestaña oculta (`document.hidden === true`): **0** polling y **0** SSE.
     - Pestaña visible + SSE `SUBSCRIBED` + `assignedRidesQueue.length === 0`: **0** polling periódico.
     - Pestaña visible + SSE `SUBSCRIBED` + `assignedRidesQueue.length > 0`: reconciliación lenta acotada cada `45.000 ms` **solo** para detectar salida por reasignación (debido a `rides_select_policy` + `REPLICA IDENTITY DEFAULT`, ver §4.2).
     - Pestaña visible + SSE caído (`!isRealtimeSubscribed`): fallback cada `45.000–60.000 ms`.
4. **Comportamiento esperado:** `0` peticiones a `/api/supabase/realtime/v1/websocket`; `0` peticiones cuando la pestaña está oculta; actualización en tiempo real vía SSE mientras está visible.
5. **Riesgo funcional:** Pérdida temporal de visibilidad inmediata si la pestaña estuvo oculta o si `postgres_changes` filtrado omite salida por reasignación. **Mitigación:** `visibilitychange` recarga inmediatamente al volver al frente y `loadDriverData` reconcilia el estado real desde DB.
6. **Prueba de regresión:** Abrir `/driver` en Chrome (`moto1@jat.com` en Staging/local): confirmar `EventSource /api/realtime/rides` en `200`, `0` requests a `/api/supabase/realtime/v1/websocket`, `0` requests REST durante 2 min con pestaña oculta, y actualización al volver visible.
7. **Criterio de aceptación:** `WebSocket 403 = 0` y `Polling en segundo plano = 0`.
8. **Rollback:** Revertir `app/(dashboard)/driver/page.tsx` al estado de `7301450`.

---

### 2.3 `apps/jat-app/app/(dashboard)/operations/page.tsx`

1. **Problema actual:**
   - `L498-507`: `setInterval` (`60 s` conectado / `10 s` desconectado) nunca se pausa cuando `isRealtimeSubscribed === true` ni cuando `document.hidden === true`.
   - `L509-612`: `useEffect` de `EventSource('/api/realtime/rides')` depende de `[loadData, loadSettings]` (`L612`), y `loadData` depende de `[searchQuery]` (`L495`). Cada tecla en el buscador cierra y reabre el stream SSE.
   - `L387`, `L87-94`, `L525`, `L602`: `getDispatchSettings()` (`user_permissions`) se llama dentro de `loadData` **y también** en `loadSettings()` justo antes de `loadData(true)` en `SUBSCRIBED` y `visibilitychange`, duplicando consultas.
2. **Causa técnica:** Dependencias inestables en el `useEffect` del `EventSource`, ausencia de `ref` para `loadData`/`loadSettings`, ausencia de control `document.hidden`, y llamadas redundantes a `getDispatchSettings()`.
3. **Cambio mínimo necesario:**
   - Usar `useRef` (`loadDataRef`, `loadSettingsRef`) y `eventSourceRef` dentro de un único `useEffect([])` para gestionar `EventSource('/api/realtime/rides')`: abrir solo si `document.visibilityState === 'visible'` y `eventSourceRef.current === null`; cerrar inmediatamente cuando `document.visibilityState === 'hidden'` y en unmount. Nunca re-crear al cambiar `searchQuery`.
   - Reconciliación única al recuperar visibilidad: `visibilitychange` → `'visible'` reabre SSE y deja que `SUBSCRIBED` ejecute **1 sola** llamada a `loadData(true)` (con fallback si `SUBSCRIBED` no llega en `2000 ms` y guard `inFlight` / `lastSyncAtRef`).
   - Pausar polling completamente mientras `isRealtimeSubscribed === true` o `document.hidden === true`; si `isRealtimeSubscribed === false` y `!document.hidden`, usar fallback controlado (`45.000–60.000 ms`).
   - Eliminar la llamada duplicada a `loadSettings()` cuando inmediatamente después se llama a `loadData(true)` (que ya invoca `getDispatchSettings()`), o cachear `getDispatchSettings()` con TTL en `settings.ts`.
4. **Comportamiento esperado:** Un único `EventSource` estable durante toda la sesión en `/operations`; búsqueda fluida sin reconexiones SSE; `0` tráfico en pestañas ocultas; reducción de consultas a `user_permissions`, `companies`, `drivers` y `rides`.
5. **Riesgo funcional:** Que cambios en `searchQuery` necesiten refrescar `getRides({ search })` sin reiniciar SSE. **Mitigación:** El `useEffect` de carga inicial/búsqueda (`loadData`) sigue respondiendo a `searchQuery` (con debounce de `300 ms`), separado del `useEffect([])` del `EventSource`.
6. **Prueba de regresión:** Escribir en el buscador de `/operations` → confirmar `0` reconexiones a `/api/realtime/rides`; ocultar pestaña 2 min → `0` peticiones REST; volver visible → `1` recarga limpia; verificar que Kanban sigue recibiendo nuevas carreras y cambios de estado en vivo.
7. **Criterio de aceptación:** `Reconexiones SSE por búsqueda = 0`, `Polling en segundo plano = 0`, `Consultas duplicadas user_permissions = 0`.
8. **Rollback:** Revertir `app/(dashboard)/operations/page.tsx` al estado de `7301450`.

---

### 2.4 `apps/jat-app/lib/offline/status.ts`

1. **Problema actual:** `L109-122` registra un `setInterval(..., 15000)` global a nivel de módulo que ejecuta `GET ${supabaseUrl}/auth/v1/health` indefinidamente en cualquier página (incluido `/login`, `/operations`, `/driver`, Portal Corporativo), incluso con `document.hidden === true`, y sin mecanismo de limpieza.
2. **Causa técnica:** El `setInterval` se ejecuta al importar el módulo sin verificar `document.hidden` ni si existen suscriptores activos (`listeners.size > 0`).
3. **Cambio mínimo necesario:**
   - Ejecutar el healthcheck periódico únicamente cuando `listeners.size > 0` **y** `document.visibilityState === 'visible'` (o `typeof document === 'undefined'`).
   - Espaciar el intervalo saludable a `60.000 ms` (manteniendo `15.000 ms` solo cuando `isContingencyMode === true` y la pestaña esté visible) y verificar en `visibilitychange` cuando la pestaña vuelve a `visible` si está en modo contingencia.
4. **Comportamiento esperado:** Cero pings a `/auth/v1/health` en pestañas ocultas o sin suscriptores; detección inmediata ante eventos `online`/`offline` del navegador y recuperación controlada si cae conectividad.
5. **Riesgo funcional:** Retraso de hasta `60 s` en detectar una caída silenciosa de backend sin evento `offline` del navegador mientras la app está sana. **Mitigación:** Los errores reales de red en `fetch` o `EventSource` continúan reflejándose en UI y `online`/`offline` disparan `checkRealBackendHealth()` de inmediato.
6. **Prueba de regresión:** Verificar `OfflineBanner` desconectando red en DevTools → aparece banner offline; reconectar → desaparece; ocultar pestaña 2 min → `0` peticiones a `/auth/v1/health`.
7. **Criterio de aceptación:** `0` peticiones `/auth/v1/health` con `document.hidden === true`.
8. **Rollback:** Revertir `lib/offline/status.ts` al estado de `7301450`.

---

## 3. Análisis Económico Comparativo (Baseline vs Objetivo Fase 1)

> **Nota:** Las metas siguientes son objetivos técnicos de validación para medir después de desplegar Fase 1 en Preview/Staging, no garantías previas ni cifras prometidas.

| Indicador | Baseline (`2026-12-17..19`) | Objetivo Fase 1 |
|---|---:|---|
| Invocaciones BFF (`/api/supabase/[...path]`) | `134.000` | **Reducir** significativamente (meta de validación arquitectónica: reducción `> 85%` en sesiones equivalentes) |
| WebSocket `403` (`/api/supabase/realtime/v1/websocket`) | `26.000` | **`0`** |
| Polling en segundo plano (`document.hidden = true`) | Activo (`10 s` / `60 s` / `15 s`) | **`0`** |
| Reconexiones SSE por búsqueda (`searchQuery`) | `1` por cada cambio | **`0`** |
| Consultas duplicadas (`getDispatchSettings` / `user_permissions`) | Duplicadas en `SUBSCRIBED` y `visibilitychange` | **Eliminar** duplicación |
| Active CPU (Vercel) | `30 ms` avg en `26.000` hits `403` + resto BFF | **Reducir** (eliminando CPU de `26k` `403` y polling ocioso) |
| Llamadas externas Supabase Staging | `~191.000` | **Reducir** proporcionalmente al eliminar polling ocioso y duplicado |

---

## 4. Revisiones Técnicas Previas a Autorización (A, B y C)

### 4.1 Revisión A — Ciclo de vida SSE en segundo plano (`/operations` y `/driver`)
1. **Cierre en segundo plano (`document.hidden === true`):** **Sí.** Cuando `document.visibilityState === 'hidden'`, tanto `/operations` como `/driver` deben cerrar `EventSource('/api/realtime/rides')` (`eventSourceRef.current.close(); eventSourceRef.current = null;`) además de detener todo `setInterval`. Esto evita mantener streams Vercel abiertos (Provisioned Memory + reconexiones cada 300s) y conexiones WebSocket en Supabase para pestañas inactivas.
2. **Prevención de conexiones duplicadas al recuperar visibilidad:** Un único `eventSourceRef` + `openSse()` / `closeSse()` dentro de un `useEffect([])` garantiza que `openSse()` solo cree `new EventSource('/api/realtime/rides')` si `eventSourceRef.current === null` y `document.visibilityState === 'visible'`.
3. **Reconciliación única al regresar a primer plano:** Al pasar a `visible`, `openSse()` abre la conexión y **la reconciliación (`loadData(true)` / `loadDriverData(true)`) se ejecuta una sola vez** al recibir `status: 'SUBSCRIBED'` (protegida con `inFlight` + `lastSyncAtRef` para evitar doble ejecución si `SUBSCRIBED` y un timer de respaldo de `2.000 ms` coinciden).
4. **Garantía de consistencia en `/operations` y `/driver`:** Cualquier carrera creada, asignada, reasignada o cancelada mientras la pestaña estuvo oculta se recupera íntegra en la reconciliación de `SUBSCRIBED` al volver a primer plano.

### 4.2 Revisión B — Reasignación de carreras (`DRIVER A` → `DRIVER B`)
- **Comportamiento verificado en código/SQL:**
  - `public.rides` tiene `REPLICA IDENTITY DEFAULT` (`20261215000005:11`), por lo que en un `UPDATE` el WAL solo incluye `id` en `old_record`, **sin** `old_record.driver_id`.
  - `rides_select_policy` (`20261210000002:101-125`) evalúa la fila resultante (`new.driver_id`). Cuando Central reasigna de `DRIVER A` a `DRIVER B`, `new.driver_id = B`, por lo que **RLS bloquea el evento `UPDATE` hacia `DRIVER A`** (comportamiento confirmado en Staging `RT-F02-02`: `drvAEventsOnReassign = 0`).
  - **En Flutter (`apps/jat-driver`):** `DRIVER B` recibe `UPDATE` por Realtime de inmediato. `DRIVER A` recibe `0` eventos Realtime por diseño de seguridad, pero recibe la notificación **FCM `RIDE_REASSIGNED_AWAY`** (`trg_enqueue_ride_fcm_outbox` en `20261215000006:590-594`), que dispara `DriverRidesController.onFcmEvent()` → `sync()`, más reconciliación en `AppLifecycleState.resumed` y fallback de `45 s`.
  - **En Driver Web (`apps/jat-app/app/(dashboard)/driver/page.tsx`):** Al no recibir FCM en navegador, si Fase 1 apagara por completo el polling cuando `isRealtimeSubscribed === true`, `DRIVER A` (con pestaña visible) no vería la reasignación hasta cambiar de pestaña o intentar operar la carrera.
- **Solución mínima compatible con Fase 1 (sin tocar Flutter, RLS ni Broadcast):**
  - `DRIVER B` recibe la nueva asignación en tiempo real vía SSE (`postgres_changes`).
  - En `driver/page.tsx`, mantener polling = `0` cuando `assignedRidesQueue.length === 0` o `document.hidden === true`, y ejecutar una **reconciliación acotada cada `45.000 ms` únicamente cuando `assignedRidesQueue.length > 0` y `!document.hidden`** para detectar salida por reasignación.
  - **Riesgo residual documentado:** Latencia máxima de hasta `45 s` para que `DRIVER A` Web vea desaparecer una carrera reasignada mientras mantiene la pestaña abierta y activa (en Flutter es inmediato vía FCM). La eliminación total de este polling residual requiere Broadcast privado (`driver:{driver_id}:inbox`) en **Fase 3**.

### 4.3 Revisión C — Seguridad del SSE para `DRIVER` (`/api/realtime/rides/route.ts`)
1. **Autenticación:** `requireActiveApiUser('api/realtime/rides', request)` verifica cookie `HttpOnly` (o Bearer), `profiles.is_active`, rol válido y `token_valid_after`.
2. **Validación de rol:** Allowlist estricta `CENTRAL_ROLES` + `'DRIVER'`; cualquier otro rol (`CLIENT_USER`) recibe `403`.
3. **Resolución y estado del conductor:** Para `DRIVER`, consultar `public.drivers` por `profile_id = auth.ctx.userId`; si no existe ficha o `status === 'baja'`, responder `403`.
4. **JWT de usuario y RLS efectiva:** El cliente Realtime del endpoint usa `ANON_KEY` (prohibido `SERVICE_ROLE_KEY`) y `realtimeClient.realtime.setAuth(auth.ctx.accessToken)`. La autorización real la aplica PostgreSQL mediante `rides_select_policy` (`is_active_account()` + `drivers.profile_id = auth.uid()`); el filtro `driver_id=eq.${driver.id}` actúa solo como optimización.
5. **Payload mínimo y defensa en profundidad:** En `DRIVER`, descartar cualquier frame cuyo `new.driver_id` difiera de `driver.id` antes de encolar en el stream SSE y no incluir tokens ni metadatos internos.
6. **Pruebas negativas obligatorias:** (a) sin sesión → `401`; (b) `CLIENT_USER` → `403`; (c) usuario inactivo / conductor `baja` → `403`; (d) `DRIVER A` suscrito a `/api/realtime/rides` recibe `0` eventos SSE ante creación/asignación/actualización de carrera de `DRIVER B`.
