# FASE 03 — AUDITORÍA DE ARQUITECTURA Y COSTOS (PREPARACIÓN DE FASE 2)

- **Fecha:** `2026-12-21`
- **Modalidad:** `READ-ONLY` (auditoría técnica, económica y de seguridad; **sin implementación**)
- **Baseline verificado:** Rama `staging` @ `e07aee79c0a82c53e203a135dee656905de30ae5` (`origin/staging` sincronizada) · Preview `dpl_GXWURKqWLx7ANTFAFKmrkmHk7JnG` (`● Ready`) · `apps/jat-demo` intacta
- **Referencia histórica contrastada:** `AIProjectMemory/FASE03_REALTIME_TARGET_ARCHITECTURE.md` (elaborada sobre `7301450`, anterior a Fase 1 `00449f4` y SSE cleanup fix `e07aee7`)

---

## 1. Auditoría A — Estado Actual Real vs. Diagnóstico Anterior

### 1.1 Clasificación de Hallazgos (`e07aee7`)

| Área / Hallazgo | Estado actual | Evidencia verificada en código (`e07aee7`) |
|---|---|---|
| **WebSocket `403` en `/driver` Web** | **RESUELTO** | `driver/page.tsx` migrado a `EventSource('/api/realtime/rides')`; `0` llamadas a `/api/supabase/realtime/v1/websocket` en Preview QA. |
| **Error `PGRST201` (`HTTP 300`) en `/driver`** | **RESUELTO** | `driver/page.tsx:132` desambiguado con `company:companies!rides_company_id_fkey`. |
| **Polling en segundo plano (`document.hidden`)** | **RESUELTO** | `operations/page.tsx:547-581`, `driver/page.tsx:318-360` y `lib/offline/status.ts` pausan timers en `hidden` y reconcilian `1x` al volver a `visible`. |
| **Recreación de SSE al cambiar `searchQuery`** | **RESUELTO** | `operations/page.tsx:584-747` desacopló `EventSource` de `searchQuery`. |
| **Doble carga inicial (`OBS-P1-01/02`) y recursión `cleanup()`** | **RESUELTO** | `hasInitialLoadedRef` / `needsReconcileOnSubscribeRef` en Web + `cleaningUp` y `channel = null` previo en `route.ts` (`11/11` lifecycle `PASS`, `0` errores en `vercel logs`). |
| **Costo por ciclo de `loadData()` en `/operations`** | **PARCIALMENTE RESUELTO** | `loadData()` (`operations/page.tsx:371-495`) aún ejecuta **5–6 queries proxied** vía `/api/supabase/[...path]` (`rides`, `ride_timeline`, `drivers`, `companies`, `user_permissions` `DISPATCH_CFG`, más `drivers`/`rpc/get_driver_display_names` si hay búsqueda) **+ 2 BFF** (`/api/auth/me` y `/api/admin/permissions`). Cada query proxied ejecuta `getUser()` + `getSession()` + `fetch(upstream)` (`route.ts:83-105`), sumando **7–8 llamadas `auth.getUser()`** por cada `loadData()`. |
| **Disparos múltiples de `searchQuery` en `/operations`** | **PENDIENTE** | `<input onChange>` (`operations/page.tsx:1714-1715`) **no tiene debounce**. `loadData` depende de `[searchQuery]` y `pendingSearchSyncRef` encola un ciclo extra al terminar el vuelo actual (observado en Preview QA B3: `4` ciclos = `33` requests al escribir 2 términos). |
| **Scan sin filtro a `corporate_tickets` en `/driver` Web** | **PENDIENTE** | `getDriverCashSummary(drv.id, 'today')` (`lib/services/driver-settlements.ts:604`) ejecuta `supabase.from('corporate_tickets').select('ride_id, status')` **sin filtro**, explicando tráfico elevado a `corporate_tickets` en `/driver` Web (`loadDriverData()` hace `1` `/api/auth/me` + `4` queries proxied). |
| **Doble consulta `profiles` en `/api/auth/me`** | **PENDIENTE** | `app/api/auth/me/route.ts:5,10-16` llama `requireActiveApiUser` (`1 getUser()` + `1 profiles`) y luego hace un **2.º `SELECT` a `profiles`**. |
| **`token_valid_after` omitido en `force-password-change`** | **PENDIENTE** | `app/api/auth/force-password-change/route.ts:147-151` actualiza `must_change_password = false` sin actualizar `token_valid_after`. |
| **Flutter Android (`apps/jat-driver`)** | **PARCIALMENTE RESUELTO** | `SupabaseRideRealtimeService` (`ride_realtime_service.dart`) conecta directo a Supabase Realtime con `driver_id=eq.$driverId` y `setAuth()`, con fallback `45 s` solo en foreground si no está `subscribed`. **Pendiente:** `signOut()` usa `SignOutScope.local` (`supabase_auth_gateway.dart:201-207`) y `_executeSync` (`driver_rides_controller.dart:318-329`) no dispara `signOut()` automático ante `401`/`42501`. |
| **Migración `postgres_changes` → Broadcast privado & GPS** | **PENDIENTE** | `public.rides` sigue usando `postgres_changes` (`20261215000005`); `realtime.messages` RLS y GPS (`D-013`) no están implementados. |

---

## 2. Auditoría B — Evaluación de Broadcast Privado

1. **Beneficios reales y carga movida:** `postgres_changes` procesa el WAL en un **único hilo** y evalúa RLS por cada suscriptor en cada `INSERT/UPDATE`. Broadcast privado traslada el fan-out al clúster Elixir de Supabase Realtime (sin RLS por evento; RLS solo al hacer `JOIN` en `realtime.messages`), reduciendo CPU de PostgreSQL cuando superen ~100–200 conductores o ráfagas de despacho.
2. **RLS y riesgos de triggers `SECURITY DEFINER`:**
   - `realtime.messages` ya tiene RLS habilitado; desactivar acceso público en Supabase Realtime.
   - Triggers `SECURITY DEFINER` (`SET search_path = public, pg_temp`) deben emitir **únicamente payloads mínimos** (`id`, `status`, `driver_id`, `updated_at`) sin datos personales/financieros de terceros, y los clientes deben hacer fetch REST/RPC protegido por `rides_select_policy` para hidratar detalles.
3. **Evaluación de tópicos propuestos (`D-039`, `D-055`):**
   - `central:kanban`: **APROBADO** (`SELECT` solo `CENTRAL`; `INSERT` solo trigger/`service_role`).
   - `driver:{driver_id}:inbox`: **APROBADO** (`SELECT` solo `DRIVER` dueño `drivers.profile_id = auth.uid()` y `status <> 'baja'`; `INSERT` solo trigger/`service_role`).
   - `ride:{ride_id}`: **APROBADO con baja en reasignación** (`SELECT` vía `rides_select_policy`; al reasignar, emitir evento de retiro en `driver:{old_driver_id}:inbox`).
   - `central:drivers:geo`: **APROBADO SOLO CON EMISIÓN SERVER-SIDE** (`SELECT` solo `CENTRAL`; **PROHIBIDO `INSERT` directo desde `DRIVER`** para evitar spoofing de `driver_id` en el JSON).
   - `company:{root_company_id}:rides` y `customer:{customer_id}:rides`: **POSPUESTOS / DIVIDIDOS**. Un canal único por empresa viola `D-039` (filtraría carreras entre `REQUESTER`). Si a futuro se habilita Realtime corporativo: `company:{root_company_id}:rides` solo para `PRIMARY_ADMIN` y `customer:{customer_id}:rides` solo para `REQUESTER` (`LEGACY_SHARED` excluido).
4. **Migración gradual y reversible:** Dual-publish controlado por feature flag (`realtime_transport = 'postgres_changes' | 'broadcast'`) y pruebas `PG17` + Staging antes de apagar `postgres_changes`.

---

## 3. Auditoría C — Autenticación y Seguridad

| Propuesta | Problema que resuelve | Riesgo actual | Cambio requerido | Impacto / Pruebas / Rollback |
|---|---|---|---|---|
| **`token_valid_after` en `force-password-change`** | Sesiones previas en otros dispositivos siguen válidas tras cambio forzado de contraseña. | Alto si hubo compromiso de cuenta. | Actualizar `token_valid_after = clock_timestamp()` en `force-password-change/route.ts:147-151`. | Usuarios en otros dispositivos deberán re-autenticar. Prueba: JWT previo → `401`/`42501`. Rollback: revertir línea en `route.ts`. |
| **Auto-`signOut` en Flutter ante `401`/`42501`** | Un driver revocado en caliente queda viendo error genérico en `DriverRidesController` hasta reiniciar/refrescar. | Medio (UX inconsistente en revocación). | Mapear error en `driver_rides_controller.dart` y disparar `authControllerProvider.notifier.signOut()`. | Sin impacto en usuarios válidos. Prueba: unit test + Staging revocación. Rollback: revertir handler. |
| **`SignOutScope.global` en Flutter (`signOut`)** | Cerrar sesión en Android no revoca refresh tokens en GoTrue si hubiera otra sesión. | Bajo-Medio (tokens previos siguen hasta expirar o `token_valid_after`). | Intentar `SignOutScope.global` con fallback a `local` en `supabase_auth_gateway.dart:201-207`. | Puede fallar offline (de ahí el fallback `local`). Prueba: `auth_and_session_test.dart`. Rollback: volver a `local`. |
| **Políticas RLS en `realtime.messages`** | Necesario antes de habilitar cualquier canal Broadcast privado. | Bloqueante para Broadcast; sin riesgo mientras Broadcast no esté activo. | Migración SQL con políticas `SELECT` estrictas por rol/propiedad y `0` políticas `INSERT` para `authenticated`. | Validar en `PG17` + Staging negativo (`DRIVER A` vs `B`, `CLIENT_USER`, inactivo). Rollback: `DROP POLICY` en `realtime.messages`. |
| **Anti-spoofing GPS** | Evitar que un driver envíe coordenadas falsas a nombre de otro `driver_id`. | Crítico cuando exista GPS. | Ingesta vía RPC/endpoint autenticado que derive `driver_id` desde `auth.uid()`, nunca desde el payload cliente. | Sin impacto actual (GPS no existe). Rollback: desactivar flag `gps_telemetry_enabled`. |
| **`SESSION_REVOKED` en WebSockets abiertos** | RLS en `realtime.messages` solo evalúa al suscribirse (`JOIN`). | Ventana hasta expiración/revalidación. | Emitir `SESSION_REVOKED` en `driver:{id}:inbox` al desactivar/resetear + `is_active_account()` en REST/RPC. | Ya operativo en Web SSE (~100 s + `403` inmediato en REST). |

---

## 4. Auditoría D — Economía y Escalabilidad

### 4.1 Tarifas y Límites Oficiales Verificados (`2026-12-21`)
- **Supabase (Pro `$25/mes` base, Team `$599/mes` base):** `5 M` mensajes Realtime/mes y `500` conexiones concurrentes pico incluidas (Free: `2 M` mensajes, `200` conexiones). Excedentes: **`$2.50 / 1 M` mensajes**, **`$10.00 / 1.000` conexiones pico** (límite duro configurable hasta `10.000` sin Spend Cap), **`$0.09 / GB`** egress adicional. *Fuente: Supabase Realtime Quotas & Pricing (`supabase.com`).*
- **Vercel (Hobby `$0`, Pro `$20/seat/mes` con `$20` crédito):** Modelo **Fluid Compute** — Active CPU (`4 h` Hobby; `$0.128/CPU-h` Pro on-demand), Provisioned Memory (`360 GB-h` Hobby; `$0.0106/GB-h` Pro), Function Invocations (`1 M` Hobby; `$0.60/1 M` Pro), Fast Data Transfer (`100 GB` Hobby; `1 TB` Pro, `$0.15/GB` extra). *Fuente: Vercel Pricing & Fluid Compute (`vercel.com`).*

### 4.2 Proyecciones por Escala (Separando Medición vs. Estimación)

- **Datos medidos actualmente (`e07aee7` en Preview):**
  - `loadData()` en `/operations`: **7–8 `auth.getUser()` + 7–8 invocaciones Vercel** por ciclo; **4 ciclos (`33` requests)** ante cambios rápidos en `searchQuery` sin debounce.
  - `loadDriverData()` en `/driver`: **5 `auth.getUser()`** por ciclo + scan sin filtro a `corporate_tickets`.
  - SSE `/api/realtime/rides`: `0` errores y `0` `RangeError` en `vercel logs` (`dpl_GXWURKqWLx7ANTFAFKmrkmHk7JnG`).
- **Supuestos de proyección:** Jornada `10 h/día`, `26 días/mes`, `15 carreras/driver/día`, `5 eventos/carrera`, `5 operadores` en Central, GPS (cuando exista) `50%` en carrera (`1 ping/10 s`) y `50%` disponible (`1 ping/60 s`) = `~2.100 pings/driver/día`. Broadcast cuenta `1` envío + `1` por receptor.

| Motoqueros | Conexiones Pico Est. | Msg Eventos Carrera / mes (Broadcast) | Msg GPS sin batching (5 Central) / mes | Msg GPS **con batching 3s** (5 Central) / mes | Excedente Realtime Est. Supabase Pro *(con batching GPS)* |
|---:|---:|---:|---:|---:|---|
| **10** | 15 | ~136.500 | ~3,28 M | ~1,87 M | **$0/mes** *(dentro de 5M y 500 conn)* |
| **50** | 55 | ~682.500 | ~16,38 M | ~1,87 M | **$0/mes** *(dentro de 5M y 500 conn)* |
| **100** | 105 | ~1,37 M | ~32,76 M | ~1,87 M | **$0/mes** *(dentro de 5M y 500 conn)* |
| **500** | 505 | ~6,83 M | ~163,80 M | ~1,87 M | **~$20/mes** *(+4M msg ≈ $10 + 1k conn $10)* |
| **1.000** | 1.005 | ~13,65 M | ~327,60 M | ~1,87 M | **~$37,50/mes** *(+11M msg ≈ $27,50 + 1k conn $10)* |

*Impacto crítico del proxy Vercel (`/api/supabase/[...path]`):* Mientras `loadData()` y `loadDriverData()` sigan disparando 5–8 llamadas REST individuales por ciclo (y 4 ciclos al buscar), el mayor costo inmediato en Vercel + Supabase Auth viene del **tráfico HTTP repetido** (invocaciones + `auth.getUser()`), no de SSE.

---

## 5. Auditoría E — Diseño GPS (Sin Implementar)

- **Aislamiento obligatorio:** Mapa global (`central:drivers:geo`) **exclusivo de Central**. Cliente/empresa solo puede ver al motoquero asignado mientras `status IN ('assigned', 'ontheway')` dentro de `ride:{ride_id}`.
- **Frecuencia y desplazamiento:** `offline`/`baja` = `0 Hz`; `available` = cada `30–60 s` o `>= 100 m`; `assigned`/`ontheway` = cada `5–10 s` o `>= 25–50 m` (suprimir envíos si desplazamiento `< 10 m`).
- **Batching y retención:** Agrupar hacia `central:drivers:geo` cada `2–5 s` en servidor; `UPSERT` a `driver_last_location` cada `30–60 s`; **no** usar `UPDATE public.rides` por punto GPS ni cola offline acumulativa (descartar puntos `> 30 s`).

---

## 6. Resultado Arquitectónico y Plan por Bloques

### Clasificación de Recomendaciones

- **AHORA (Fase 2A — Inmediato, alto ROI y bajo riesgo):**
  1. **Debounce en `searchQuery` (`300–400 ms`)** en `operations/page.tsx:1714-1715` y evitar recargar catálogos estáticos (`companies`, `drivers`, `auth/me`, `admin/permissions`) en cada búsqueda (solo consultar `rides` + `ride_timeline` cuando cambia el término).
  2. **Filtrar `corporate_tickets` en `getDriverCashSummary`** (`lib/services/driver-settlements.ts:604`) con `.in('ride_id', rideIds)` cuando `rideIds.length > 0` (y omitir la query si `rideIds.length === 0`), eliminando el scan completo de tabla.
  3. **Eliminar el 2.º `SELECT profiles`** en `app/api/auth/me/route.ts` reutilizando o ampliando el select de `requireActiveApiUser()`.
  4. **Actualizar `token_valid_after = clock_timestamp()`** en `app/api/auth/force-password-change/route.ts`.
  - *Rollback:* revertir commits independientes por archivo; cero migraciones SQL requeridas.

- **SIGUIENTE FASE (Fase 2B — Escala >100–200 drivers y robustez):**
  1. Políticas RLS en `realtime.messages` (`PG17` + Staging) + `SignOutScope.global` fallback y auto-`signOut` en `DriverRidesController` ante `401`/`42501`.
  2. Triggers `SECURITY DEFINER` + Broadcast privado (`central:kanban`, `driver:{id}:inbox`, `ride:{id}`) con flag reversible `realtime_transport`, manteniendo Flutter directo y Web SSE `HttpOnly`.

- **ESCALA FUTURA (Fase 3 / 4 — >500 drivers o mapa en vivo):**
  1. Módulo GPS (`D-013`) con ingesta autenticada, batching `2–5 s` hacia `central:drivers:geo` y `driver_last_location`.
  2. Token Realtime scoped para navegador Web solo si Central supera ~50 pestañas SSE simultáneas.

- **NO RECOMENDADO:**
  - Canal único `company:{company_id}:rides` (viola `D-039`).
  - `INSERT` directo de `DRIVER` a `central:drivers:geo` (riesgo de spoofing).
  - `auth_epoch` paralelo a `token_valid_after` (duplica mecanismo existente).
  - Guardar puntos GPS en `public.rides` o enviar GPS sin batching/throttling.

### Decisiones que Requieren Autorización Expresa del Usuario
1. Autorizar implementación de **Fase 2A** (`operations/page.tsx`, `driver-settlements.ts`, `api/auth/me/route.ts`, `api/auth/force-password-change/route.ts`).
2. Autorizar cambios en `apps/jat-driver` (`SignOutScope.global` fallback y auto-`signOut` ante `401`/`42501`).
3. Autorizar diseño/migración SQL de `realtime.messages` RLS y triggers Broadcast (**Fase 2B**).
4. Mantener GPS (`D-013`) pospuesto hasta Fase 3/4.
