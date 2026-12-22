# FASE 03 — Arquitectura Objetivo Realtime, GPS y Control de Costos (JATapp)

**Fecha:** 2026-12-21  
**Estado:** `DESIGN PROPOSAL — PENDIENTE DE APROBACIÓN`  
**Modalidad:** Auditoría técnica, evaluación comparativa y diseño arquitectónico (`READ-ONLY` sobre código, SQL, RLS, Supabase y Vercel)  
**Baseline Git:** `730145024b192d4bbbfb7b2302a4b662de8b5731` (`staging`)  

---

## 1. Resumen Ejecutivo

La auditoría integral del repositorio (`apps/jat-app` y `apps/jat-driver`), las decisiones vigentes (`D-013`, `D-039`, `D-040`, `D-054`, `D-055`, `D-056`, `D-060`, `D-062`) y la documentación oficial vigente de Supabase y Vercel confirman que el consumo elevado en Vercel Preview (`134.000` invocaciones `/api/supabase/[...path]`, `26.000` respuestas `4XX` en `/api/supabase/realtime/v1/websocket` y `~191.000` llamadas externas a Staging) se origina en la combinación de **WebSockets rechazados con `403` en el proxy BFF**, **polling ininterrumpido sin pausa en pestañas ocultas** y **duplicación `2x` de llamadas por petición en el proxy**.

Al contrastar las propuestas arquitectónicas externas (Claude y Gemini) contra la implementación real de JATapp, se validan sus pilares centrales (**canales privados, separación de GPS efímero, gestor único con backoff/circuit breaker/suspensión en segundo plano y migración por fases**), pero **se descartan o modifican 4 supuestos críticos que contradicen el código o la seguridad vigente**:
1. **Conexión directa del navegador Web a Supabase Realtime sin adaptador de auth:** Bajo `D-055`, las cookies `sb-*` son `HttpOnly` y `createClient()` usa `persistSession: false` precisamente para que el navegador **no** posea `access_token` en memoria. Conectar directamente el navegador Web sin un mecanismo de token acotado o sin SSE rompería `is_active_account()` / RLS o debilitaría `D-055`.
2. **`auth_epoch` no existe:** El repositorio implementa revocación mediante `profiles.token_valid_after`, `ban_duration: '876000h'` y `is_active_account()`, no `auth_epoch`. Además, `POST /api/auth/force-password-change` actualmente no actualiza `token_valid_after`.
3. **Canal `company:{company_id}:rides` único viola `D-039`:** En JATapp, `PRIMARY_ADMIN` ve toda la matriz (`root_company_id_snapshot`), pero `REQUESTER` solo puede ver sus propias carreras (`customer_id`) y `LEGACY_SHARED` ve `0` carreras. Un canal por empresa filtraría carreras de terceros a `REQUESTER`.
4. **Publicación directa del cliente DRIVER a `central:drivers:geo` permite spoofing:** La RLS de `realtime.messages` evalúa el tópico (`realtime.topic()`), no el cuerpo JSON del payload Broadcast; permitir `INSERT` directo de conductores en un canal central permitiría suplantar otro `driver_id`.

**Arquitectura Objetivo Recomendada:** **Arquitectura Híbrida Controlada por Transporte y Rol** basada en **Supabase Broadcast privado** (alimentado por triggers/servidor y RPCs/endpoints validados, reemplazando `postgres_changes` en escala), manteniendo **conexión directa en Flutter Android** (que ya posee Bearer JWT nativo por `D-055`) y **puente SSE acotado o token Realtime scoped** para WebApp Central, con **gestor único de conexiones/timers**, **suspensión obligatoria en `document.hidden`**, **GPS separado de la tabla `rides` con throttling por estado/distancia** y **kill switches + límites técnicos reales**.

---

## 2. Estado Actual Comprobado (Hechos Verificados en Código)

### 2.1 Qué está implementado y operativo
- **WebApp Auth `HttpOnly` (`D-055`, `D-040`):**
  - `apps/jat-app/lib/supabase/cookie-options.ts` (`L22-67`): cookies `sb-*` con `httpOnly: true`, `sameSite: 'lax'`, `secure` en HTTPS, y validación CSRF `isSameOriginRequest`.
  - `apps/jat-app/lib/supabase/client.ts` (`L21-28`): cliente navegador apunta a `${window.location.origin}/api/supabase` con `persistSession: false`, `autoRefreshToken: false`, `detectSessionInUrl: false`.
  - `apps/jat-app/app/api/supabase/[...path]/route.ts` (`L10-44, L80-103`): proxy BFF que permite solo `rest/v1/`, `storage/v1/`, `functions/v1/`, `auth/v1/user`, `auth/v1/recover`; rechaza `realtime/v1/websocket` con `403`. Ejecuta `getUser()` + `fetch(upstreamUrl)` por cada request.
  - `apps/jat-app/lib/auth/require-active-user.ts` (`L23-179`): valida Dual Transport (`cookie` o `Bearer`), `profiles.is_active`, rol válido y `token_valid_after` (`iat >= cutoff`).
  - `apps/jat-app/middleware.ts` (`L152-243`): valida `user`, `token_valid_after`, `is_active` y `must_change_password` en navegación SSR.
  - `apps/jat-app/app/api/auth/force-password-change/route.ts` (`L13-179`): soporta Dual Transport (`Bearer` y cookie), valida contraseña actual y limpia `must_change_password = false` **(observación: no incrementa `token_valid_after`)**.
- **Seguridad PostgreSQL (`D-054`, `D-060`, `D-061`, `D-063`):**
  - `is_active_account()` (`20261202000002:20-93`): `SECURITY DEFINER`, verifica `auth.uid()`, `is_active = TRUE` y `iat >= date_trunc('second', token_valid_after)`.
  - `rides_select_policy` (`20261210000002:101-125`): separa `CENTRAL`, `DRIVER` (`driver_id` propio, sin `pending` global), `PRIMARY_ADMIN` (`root_company_id_snapshot`) y `REQUESTER` (`customer_id` propio); `LEGACY_SHARED` recibe `0` filas.
  - `ride_timeline` (`20261215000004:20-53`): `SELECT`/`INSERT` restringidos (sin triggers propios; inserción vía RPCs atómicas).
  - Publicación `supabase_realtime` (`20261215000005:1-26`): publica **únicamente `public.rides`** (`REPLICA IDENTITY DEFAULT`).
- **Realtime Actual:**
  - **Web Central (`/operations`, `apps/jat-app/app/(dashboard)/operations/page.tsx:509-612`):** `EventSource('/api/realtime/rides')` → servidor Next.js (`app/api/realtime/rides/route.ts:15-114`) abre WebSocket `postgres_changes` con `auth.ctx.accessToken` y heartbeat de `25.000 ms`.
  - **Web Driver (`/driver`, `apps/jat-app/app/(dashboard)/driver/page.tsx:310-361`):** intenta suscribirse vía `createClient()` (`/api/supabase`) a `postgres_changes` en `public.rides`.
  - **Flutter Android (`apps/jat-driver`):** `SupabaseBootstrap` (`supabase_bootstrap.dart:10-22`) usa `FlutterSecureStorage` + `autoRefreshToken: true`; `SupabaseRideRealtimeService` (`ride_realtime_service.dart:99-168`) conecta **directamente** a Supabase Realtime (`driver-rides:$driverId` con filtro `driver_id=eq.$driverId`) y actualiza token vía `_client.realtime.setAuth(accessToken)`.
  - **Portal Corporativo (`app/(company)/*`) y Balance Driver (`driver/balance/page.tsx`):** **0** suscripciones Realtime y **0** polling automático.
- **FCM Push (`D-062`):** Implementado en `notification_outbox` + trigger `trg_enqueue_ride_fcm_outbox` (`20261215000006:590-594`), `fcm-dispatcher.ts` y `apps/jat-driver` (`NotificationController`, `FirebasePushGateway`, deduplicación por `event_key`).

### 2.2 Qué está parcialmente implementado o roto
- **Web `/driver` Realtime (`driver/page.tsx:310-361`):** Roto en Preview/Web por pasar por `/api/supabase` (`403` en bucle) y por `persistSession: false` (`getSession()` devuelve `null`). Fuerza polling permanente cada `10.000 ms`.
- **Polling en `/operations` y `/driver`:** `setInterval` (`10 s` / `60 s`) nunca se detiene cuando Realtime está sano ni cuando `document.hidden === true`. Además, `/operations` consulta `user_permissions` dos veces por ciclo y reinicia `EventSource` al cambiar `searchQuery` (`L495, L612`).
- **Healthcheck global (`lib/offline/status.ts:109-122`):** `setInterval(..., 15000)` sin cleanup ni pausa en segundo plano.
- **Logout móvil (`supabase_auth_gateway.dart:192-206`):** usa `SignOutScope.local` (no revoca globalmente en GoTrue).

### 2.3 Qué NO existe en el repositorio (documentado o propuesta nueva)
- **Módulo GPS / Mapas (`D-013`):** **No implementado.** Cero paquetes de geolocalización en `apps/jat-driver/pubspec.yaml`, cero permisos `ACCESS_FINE_LOCATION` en `AndroidManifest.xml`, cero columnas de coordenadas en `public.rides` o `drivers`.
- **`auth_epoch`:** **No existe** en SQL, TypeScript ni Dart.
- **Canales Broadcast privados (`realtime.messages` RLS) y `realtime.broadcast_changes()`:** **No implementados.**
- **Circuit breaker, feature flags/kill switches Realtime y reconciliación delta:** **No implementados** en Web (en Flutter existe debounce `300 ms`, epoch anti-stale y fallback `45 s`).

---

## 3. Diagnóstico Técnico Integrado

1. **Por qué Vercel Preview consumió 134k invocaciones y 191k llamadas externas:**  
   `/driver` en Web intenta abrir WebSocket contra `/api/supabase/realtime/v1/websocket` (`403` inmediato en `~13 ms`, `26.000` hits), cae permanentemente a polling de `10 s`, y tanto `/driver` como `/operations` siguen ejecutando `setInterval` con pestañas ocultas. Cada request REST permitido en el proxy BFF realiza `getUser()` + `fetch()` (`2x` llamadas a Supabase Staging).
2. **Por qué `postgres_changes` no escala para el futuro ni para SSE en Vercel:**  
   Según la arquitectura oficial de Supabase, `postgres_changes` procesa el WAL en **un solo hilo** para preservar orden y evalúa RLS por cada suscriptor (`N × escrituras`). Con `1.000` motoqueros + operadores, una ráfaga de mutaciones en `public.rides` satura la CPU de PostgreSQL en ese hilo único.
3. **Por qué SSE en Vercel tiene techo operativo:**  
   Bajo Vercel Fluid Compute, el límite `maxDuration` es **300 s (5 min) en Hobby** y **800 s en Pro** (1.800 s beta). Vercel cierra el stream al alcanzar `maxDuration`, forzando reconexión del `EventSource`, manteniendo memoria provisionada durante todo el stream y consumiendo **1 conexión WebSocket en Supabase por cada pestaña abierta**.

---

## 4. Comparación de Transportes

| Criterio | A. Supabase Postgres Changes | B. Supabase Broadcast Privado (`realtime.broadcast_changes` / server) | C. SSE desde Vercel (`/api/realtime/rides`) | D. Arquitectura Híbrida (Recomendada) |
|---|---|---|---|---|
| **Latencia** | Media-baja (depende de WAL + evaluación RLS single-thread) | **Muy baja** (fan-out en clúster Elixir sin RLS por evento) | Media (salto extra Supabase → Vercel → Browser) | **Muy baja en móvil** (directo); baja-media en Web |
| **Consumo de mensajes** | `1` mensaje por evento × cada suscriptor que pasa RLS | `1` envío + `1` por cada suscriptor conectado al tópico | `1` mensaje Supabase por cada pestaña SSE abierta (si usa `postgres_changes`) | **Óptimo**: solo suscriptores del tópico específico reciben el evento |
| **CPU PostgreSQL** | **Alto en escala** (hilo único + RLS por suscriptor en cada `INSERT/UPDATE`) | **Bajo** (sin RLS por suscriptor; RLS solo al suscribirse al canal) | Alto si el backend Vercel escucha `postgres_changes` por cada usuario | **Bajo** (Broadcast por trigger/servidor + `SELECT` inicial/delta por REST) |
| **Conexiones** | `1` WS por cliente a Supabase | `1` WS por cliente a Supabase | `1` HTTP stream a Vercel + `1` WS a Supabase **por pestaña** | Flutter directo (`1` WS/app); Web Central (`1` SSE/tab o WS directo scoped) |
| **Fan-out** | Limitado (~3.000 suscriptores máx. recomendado por Supabase) | **Masivo** (decenas de miles; escala horizontalmente) | Limitado por `maxDuration` Vercel (300s Hobby / 800s Pro) y memoria | Controlado por particionamiento de tópicos (`driver:{id}`, `central:kanban`) |
| **Seguridad** | Alta (RLS por fila en cada cambio) | **Alta** si se restringe `realtime.messages` (`SELECT`/`INSERT`) + triggers server-side | **Muy alta** para `HttpOnly` (browser nunca ve JWT) | **Alta sin romper `D-055`**: Flutter usa Bearer; Web conserva `HttpOnly` |
| **Complejidad** | Baja | Media (requiere políticas en `realtime.messages` y triggers/emisores) | Media-baja | Media (unifica eventos de negocio y separa GPS) |
| **Recuperación ante cortes** | Re-fetch manual/polling | Re-fetch delta (`updated_at > lastSync`) al reconectar | Reconexión automática `EventSource` cada `<=300s` + re-fetch | Reconciliación delta obligatoria al reconectar + fallback acotado |
| **Costos potenciales** | Riesgo de CPU DB + mensajes por eventos globales sin filtro | Predecible si se evita broadcast masivo de GPS | Consumo de memoria provisionada Vercel + reconexiones cada 5 min | **Más predecible y controlable** en Vercel y Supabase |
| **Escalabilidad (10 → 1.000 drivers)** | Aceptable en 10–100; se degrada en 500–1.000 si hay alta frecuencia | **Excelente** de 10 a 1.000+ | Aceptable solo para Central (`5–20` operadores), **inviable** para 1.000 drivers | **Escala limpiamente** de 10 a 1.000+ motoqueros |

---

## 5. Arquitectura Objetivo Recomendada

1. **Separación por plano de cliente (respetando `D-055`):**
   - **Flutter Android (`apps/jat-driver`):** Conexión **directa** a Supabase Realtime (`wss://<project>.supabase.co/realtime/v1/websocket`) usando su Bearer JWT (`_client.realtime.setAuth`), suscribiéndose a canales Broadcast privados (`driver:{driver_id}:inbox` y `ride:{ride_id}` activo). **Cero tráfico Realtime pasa por Vercel.**
   - **WebApp Central (`apps/jat-app` — `/operations`, `/driver` Web):**
     - **Corto plazo (Fases 1–3):** Mantener el patrón BFF SSE (`/api/realtime/rides` para Central y un canal equivalente o unificado para `/driver` Web) **migrado internamente de `postgres_changes` a Broadcast privado**, eliminando `createClient()` WebSocket en `/driver/page.tsx` (que hoy causa los `26.000` `403`). Esto preserva al 100% `HttpOnly` (`D-055`) mientras Central tenga `<= 30` pestañas concurrentes.
     - **Mediano plazo (si Web supera 50 pestañas concurrentes o requiere mapa GPS fluido):** Evaluar un endpoint BFF `GET /api/realtime/token` que emita un **JWT efímero exclusivo de Realtime** (o enmienda explícita a `D-055`) para conectar el navegador directamente a Supabase Realtime sin pasar streams por Vercel.
2. **Reemplazo progresivo de `postgres_changes` por Broadcast privado:**
   - Triggers `SECURITY DEFINER` en PostgreSQL (`realtime.broadcast_changes` o `realtime.send`) emiten eventos livianos (ID, estado, versión/timestamp) hacia tópicos particionados.
   - Los clientes hacen **fetch delta** vía REST/RPC cuando reciben un evento relevante o recuperan conexión.
3. **Gestor único de conexiones y timers (`RealtimeConnectionManager`):**
   - Un único coordinador por cliente controla ciclo de vida, backoff exponencial con jitter, circuit breaker, pausa inmediata en `document.hidden` / `AppLifecycleState.paused`, deduplicación de suscripciones y polling de emergencia acotado.

---

## 6. Diseño de Canales y Autorizaciones (`realtime.messages` RLS)

> **Regla base de Supabase:** `realtime.messages` ya tiene RLS habilitado por defecto (no ejecutar `ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY` en migraciones). Desactivar *"Allow public access"* en Realtime Settings de Supabase. **Ningún cliente debe tener permiso `INSERT` en canales de eventos de negocio** (solo PostgreSQL triggers / `service_role`).

| Tópico Propuesto | Veredicto | Roles Autorizados (`SELECT`) | Emisor (`INSERT`) | Condición RLS / Validación Requerida |
|---|---|---|---|---|
| `central:kanban` | **APROBADO** | `SUPERADMIN`, `ADMIN`, `SUPERVISOR`, `OPERATOR` | **Solo DB Trigger / `service_role`** | `is_active_account() AND get_user_role() IN ('SUPERADMIN','ADMIN','SUPERVISOR','OPERATOR')` |
| `central:drivers:geo` | **MODIFICADO** | Solo Central (`SUPERADMIN`..`OPERATOR`) | **Solo Servidor / RPC validada** *(PROHIBIDO `INSERT` directo desde `DRIVER`)* | Bloquear `CLIENT_USER` y `DRIVER` en `SELECT` (impide mapa global a clientes/pares). Prohibir `INSERT` directo de drivers porque RLS valida tópico, no `driver_id` dentro del JSON (riesgo de spoofing). |
| `company:{company_id}:rides` | **RECHAZADO / DIVIDIDO** | `company:{root_company_id}:rides` → **Solo `PRIMARY_ADMIN`** + Central.<br>`customer:{customer_id}:rides` → **`REQUESTER`** (solo sus propias carreras). | **Solo DB Trigger / `service_role`** | Un canal único por `company_id` **viola `D-039`** (expondría carreras de otros solicitantes a `REQUESTER`). `LEGACY_SHARED` excluido (`0` carreras en `rides_select_policy`). Validar `company_users.is_active = TRUE` y `root_company_id`. *(No implementar hasta autorizar Realtime en Portal Corporativo.)* |
| `ride:{ride_id}` | **APROBADO (con baja en reasignación)** | Central, `DRIVER` asignado, `PRIMARY_ADMIN` de matriz, `REQUESTER` dueño | **Solo DB Trigger / `service_role`** | `is_active_account()` + `EXISTS (SELECT 1 FROM public.rides r WHERE r.id = <ride_id> ...)` aplicando las mismas reglas que `rides_select_policy`. Ante reasignación, emitir evento de retiro en `driver:{old_driver_id}:inbox` para desuscribir al driver anterior. |
| `driver:{driver_id}:inbox` | **APROBADO** | Solo el `DRIVER` dueño (`drivers.profile_id = auth.uid()`) | **Solo DB Trigger / `service_role`** | `is_active_account() AND get_user_role() = 'DRIVER' AND EXISTS (SELECT 1 FROM public.drivers d WHERE d.id = <driver_id> AND d.profile_id = auth.uid() AND d.status <> 'baja')`. |

---

## 7. Contrato de Autenticación (WebApp y Android)

1. **WebApp (`apps/jat-app`):**
   - Mantiene cookies `HttpOnly` (`sb-*`) sin exponer `access_token` a JS (`D-055`).
   - En arquitectura SSE (Fases 1–3), `/api/realtime/rides` valida `requireActiveApiUser()` al abrir la conexión (verificando `is_active`, rol y `token_valid_after`).
   - Cuando `access_token` se renueva vía `/api/supabase/[...path]` (`cookieMap` + `pendingCookies`), las nuevas cookies se persisten en `NextResponse`.
2. **Flutter Android (`apps/jat-driver`):**
   - Renovación automática vía `SupabaseAuthGateway.sessionEvents` (`onAuthStateChange` → `tokenRefreshed`), guardando tokens en `FlutterSecureStorage`, re-validando `validateActiveDriverAccount` (`is_active`, `must_change_password`, `token_valid_after`, `status != 'baja'`) y propagando `_client.realtime.setAuth(accessToken)` sin destruir canales (`ride_realtime_service.dart:164-168`).
3. **Tokens vencidos y `must_change_password`:**
   - Si `must_change_password = TRUE`, Flutter bloquea navegación a `/home` (`router.dart:49-52`), omite registro FCM (`notification_controller.dart:159`) y **no debe conectar `DriverRidesController` a Realtime** hasta completar `force-password-change`.
   - **Brecha detectada a corregir en migración:** `POST /api/auth/force-password-change` (`route.ts:149-167`) debe actualizar `token_valid_after = clock_timestamp()` al cambiar contraseña para invalidar sesiones previas en otros dispositivos.
   - En Flutter, si `DriverRidesController` recibe error `401` / `42501` (`SessionRevokedException` / `AccountInactiveException`), debe disparar `AuthController.signOut()` automáticamente (hoy solo guarda `errorMessage` en `driver_rides_controller.dart:318-329`).
4. **Desactivación y revocación de sesiones (`token_valid_after` + `ban_duration`):**
   - `apply_user_lifecycle_mutation('DEACTIVATED' | 'PASSWORD_RESET')` fija `token_valid_after = clock_timestamp()` y `users/[userId]/route.ts` aplica `ban_duration: '876000h'`.
   - **Limitación conocida de RLS en WebSockets abiertos:** `realtime.messages` RLS se evalúa al suscribirse (`JOIN`), no en cada mensaje ya conectado. Para revocación inmediata en tiempo real:
     - El servidor/trigger al desactivar o resetear contraseña emite un evento de control `SESSION_REVOKED` al canal `driver:{driver_id}:inbox` (y cierra el stream SSE en Web en el siguiente ciclo/verificación).
     - Todo fetch posterior (REST/RPC) queda bloqueado instantáneamente por `is_active_account()`.
     - Cambiar `auth_epoch` **no es necesario** si se mantiene `token_valid_after` + `SESSION_REVOKED` + `is_active_account()` en `realtime.messages`.

---

## 8. Diseño de GPS y Control de Consumo

### 8.1 Separación estricta en 5 flujos independientes
1. **Eventos de carrera:** cambios de estado (`assigned`, `ontheway`, `completed`, `cancelled`), recargos (`Broadcast` privado + `rides` DB).
2. **Eventos de despacho:** nuevas carreras `pending`, reasignaciones en `central:kanban` (`Broadcast` privado).
3. **Ubicaciones GPS:** flujo efímero de alta frecuencia separado de `public.rides` (`driver_live_locations` / memoria en servidor o Broadcast validado; **nunca** `UPDATE public.rides` por cada punto GPS).
4. **Presencia / disponibilidad:** `available` / `offline` / `busy` gestionado en `public.drivers` vía `set_driver_availability_atomic` (no usar Supabase Presence de alto churn para 1.000 drivers).
5. **Notificaciones push (FCM):** únicamente para despertar/alertar en asignación, reasignación, cancelación y resolución de recargo (`D-062`).

### 8.2 Límites propuestos para GPS (cuando se autorice Fase 4)
- **Frecuencia por estado operativo:**
  - `offline` / `baja`: **0 Hz** (GPS apagado).
  - `available` (sin carrera activa): cada **30–60 s** o **>= 100 m** de desplazamiento (modo ahorro).
  - `assigned` / `ontheway` (carrera activa): cada **5–10 s** o **>= 25–50 m** de desplazamiento (solo si hay movimiento > 10 m, evitando envíos estando detenido).
- **Destinatarios y fan-out:**
  - Solo Central (`central:drivers:geo`, típicamente `2–10` operadores activos) y opcionalmente el cliente/carrera en `ride:{ride_id}` cuando `status IN ('assigned', 'ontheway')`.
  - **Batching / Throttling en servidor:** Agrupar actualizaciones hacia `central:drivers:geo` en ticks de **2–5 s** en lugar de retransmitir cada ping individual de cada motoquero (reduce fan-out drásticamente).
- **Snapshots y retención:**
  - Guardar última posición conocida (`UPSERT` por `driver_id` en tabla `driver_last_location` solo cada `30–60 s` o al cambiar estado, **no** historial crudo infinito en PostgreSQL desde día 1). Si se requiere traza histórica de ruta por carrera, guardar puntos comprimidos/muestreados con retención acotada (ej. 30–90 días).
- **Reintentos GPS:** Sin cola offline acumulativa de puntos viejos; descartar posiciones obsoletas (`> 30 s`), enviar solo la última válida.

### 8.3 Proyección de mensajes Realtime (fórmulas y supuestos)

> **Nota:** Las cifras siguientes son **proyecciones paramétricas** basadas en el conteo oficial de Supabase (`1` mensaje por envío + `1` por cada suscriptor que recibe) y **requieren validación empírica en Fase 0/4**.

**Fórmulas:**
- **Eventos de carrera (Broadcast):** $\text{Msg}_{\text{rides}} = \text{Carreras/día} \times \text{Eventos/carrera} \times (1 + \text{Operadores}_{\text{Central}} + \text{Driver}_{\text{asignado}})$
- **GPS directo sin batching vs con batching:**
  - Sin batching: $\text{Pings/día} \times (1 + \text{Suscriptores}_{\text{Central}})$
  - Con batching en servidor cada `3 s` (1 snapshot agregado enviado a Central): $\text{Ticks activos/día} \times (1 + \text{Suscriptores}_{\text{Central}})$

**Escenarios simulados** *(Supuestos: jornada 10 h/día, 26 días/mes; 15 carreras/driver/día; 5 eventos/carrera; 5 operadores en Central; 50% tiempo en carrera activa a 1 ping/10 s y 50% disponible a 1 ping/60 s = ~2.100 pings/driver/día)*:

| Motoqueros | Conexiones Pico Est. (Drivers + 5 Central) | Msg Eventos Carrera / mes | Msg GPS sin batching (5 Central) / mes | Msg GPS **con batching 3s** (5 Central) / mes |
|---:|---:|---:|---:|---:|
| **10** | 15 | ~136.500 | ~3,28 M | ~1,87 M *(1 tick/3s × 10h × 26d × 6)* |
| **50** | 55 | ~682.500 | ~16,38 M | ~1,87 M *(el fan-out Central es constante)* |
| **100** | 105 | ~1,37 M | ~32,76 M | ~1,87 M |
| **500** | 505 *(supera 500 de Pro)* | ~6,83 M | ~163,80 M | ~1,87 M |
| **1.000** | 1.005 *(supera Pro)* | ~13,65 M | ~327,60 M | ~1,87 M |

*Observación clave:* Sin batching o throttling, el GPS de 100+ motoqueros multiplica por `10x–200x` el consumo de mensajes frente a los eventos de carrera. Con batching en servidor hacia Central, el fan-out hacia el mapa de Central deja de crecer linealmente con $N$ motoqueros.

---

## 9. Modelo Económico (Precios Oficiales Vigentes y Límites)

### 9.1 Precios de referencia verificados (Supabase & Vercel)
- **Supabase Free:** `2 M` mensajes Realtime/mes, `200` conexiones pico concurrentes.
- **Supabase Pro / Team:** `5 M` mensajes Realtime/mes incluidos, `500` conexiones pico incluidas; excedentes **$2.50 / 1 M mensajes**, **$10 / 1.000 conexiones pico**, **$0.09 / GB** network egress adicional.
- **Vercel Fluid Compute:** Factura **Active CPU time** + **Provisioned Memory** (no factura tiempo idle completo como CPU activo) + invocaciones. Límites `maxDuration`: **300 s (Hobby)** / **800 s estándar (Pro/Enterprise)**.

### 9.2 Estimación de costos mensuales Realtime (solo excedentes Realtime Supabase, sin GPS sin batching)
- **10–100 motoqueros (con eventos de carrera + GPS batching):** `~3,24 M` mensajes/mes y `<= 105` conexiones → **dentro de la cuota incluida de Supabase Pro** (`5 M` mensajes, `500` conexiones).
- **500 motoqueros (eventos + GPS batching):** `~8,7 M` mensajes/mes (`+4 M` excedente ≈ **$10/mes**) + `505` conexiones (`+1k` bloque ≈ **$10/mes**) → **~$20/mes** en excedentes Realtime *(más compute DB/egress según carga)*.
- **1.000 motoqueros (eventos + GPS batching):** `~15,5 M` mensajes/mes (`+11 M` excedente ≈ **$27.50/mes**) + `1.005` conexiones (`+1k` bloque ≈ **$10/mes**) → **~$37.50/mes** en excedentes Realtime.
- *(Contraste sin control)*: 1.000 motoqueros enviando GPS cada 10 s sin batching a 5 operadores (`~327 M` mensajes/mes) costarían **>$800/mes** solo en mensajes Realtime, además de saturar HTTP/DB si usara REST.

---

## 10. Protecciones Contra Consumo Descontrolado

1. **Gestor único de conexiones y timers (`RealtimeConnectionManager`):**
   - Prohibido crear `setInterval` o `.channel()` ad-hoc dentro de componentes UI. Un único coordinador garantiza máximo `1` suscripción por tópico y `1` timer de respaldo por pantalla.
2. **Backoff exponencial + Jitter:**
   - Reconexiones: `1s → 2s → 4s → 8s → 16s → 30s` (tope `60s`) con jitter aleatorio `±25%` para evitar tormentas sincronizadas (*thundering herd*) tras microcortes.
3. **Circuit Breaker:**
   - Si ocurren `>= 5` fallos consecutivos de handshake/auth (ej. `401`, `403`, `42501`), abrir el circuito: **detener reintentos WebSocket/SSE**, pasar a estado degradado con reintento lento (`5 min`) o manual, y si el código es `401`/`42501`, forzar verificación/cierre de sesión. (Esto habría detenido en segundos las `26.000` llamadas `403` del incidente.)
4. **Suspensión en segundo plano (`document.hidden` / `AppLifecycleState`):**
   - Al ocultarse la pestaña Web (`visibilitychange`), pausar inmediatamente todo `setInterval` de polling y `lib/offline/status.ts`. Al volver a visible, ejecutar **1 sola reconciliación delta** si pasaron `> 15 s`.
5. **Límites duros de polling y rate limiting:**
   - Polling de respaldo **apagado** (`0` requests) mientras Realtime/SSE esté en estado `SUBSCRIBED`; fallback máximo `1` request cada `45–60 s` solo cuando Realtime esté caído y la pestaña esté visible.
   - Eliminar doble consulta a `user_permissions` en `operations/page.tsx` y cachear catálogos estables (`companies`) con TTL o recarga por evento.
6. **Feature Flags y Kill Switches (configurables sin redeploy en BD/env):**
   - `realtime_web_enabled`, `realtime_driver_enabled`, `gps_telemetry_enabled`, `gps_interval_seconds`, `polling_fallback_enabled`. Permiten degradar selectivamente ante picos anómalos.
7. **Alertas de presupuesto vs Límites técnicos efectivos:**
   - Las alertas de facturación (Vercel Spend Management / Supabase Spend Cap) son **reactivas y con retraso**; los límites técnicos efectivos son el **Circuit Breaker en cliente**, el **rate limit en BFF**, el **throttling/batching de GPS** y la **eliminación de `403` en bucle**.

---

## 11. Plan de Migración en Fases Pequeñas y Verificables

| Fase | Objetivo | Archivos Afectados (Est.) | Dependencias | Riesgos | Pruebas / Aceptación | Rollback |
|---|---|---|---|---|---|---|
| **Fase 0: Preparación y medición** | Instrumentar métricas base (conteo reqs `/api/supabase/*`, estado Realtime, reconexiones) y definir feature flags. | `apps/jat-app/lib/observability/*` (nuevo), `AIProjectMemory/` | Ninguna | Bajo (solo lectura/métricas) | Baseline medido en Staging/Preview durante 24h sin errores | Desactivar logs/flags |
| **Fase 1: Corrección transporte WebSocket y Polling** | Eliminar WS `403` en `driver/page.tsx`, unificar/arreglar SSE `/driver`, pausar timers en `document.hidden`, desacoplar `searchQuery` de `EventSource`, quitar doble `user_permissions`, controlar `lib/offline/status.ts`. | `driver/page.tsx`, `operations/page.tsx`, `api/realtime/rides/route.ts`, `lib/offline/status.ts` | Fase 0 | Medio (regresión UI `/operations` o `/driver`) | `0` reqs `/api/supabase/realtime/v1/websocket`; `0` reqs con `document.hidden=true`; `0` reconexiones SSE al buscar | Revertir PR/commit en `staging` |
| **Fase 2: Auth Realtime y Canales Privados** | Crear políticas RLS en `realtime.messages`, desactivar acceso público Realtime, añadir `token_valid_after = clock_timestamp()` en `force-password-change`, auto-signOut ante `401/42501` en Flutter. | Migración SQL `realtime.messages`, `force-password-change/route.ts`, `driver_rides_controller.dart` | Fase 1 | Alto (bloqueo accidental de canales si RLS falla) | Pruebas `PG17` + Staging: usuario inactivo/revocado/ajeno rechazado; `REQUESTER` aislado | Rollback SQL de políticas + reactivar flag |
| **Fase 3: Migración Kanban y DRIVER a Broadcast Privado** | Triggers `realtime.broadcast_changes` en `public.rides`; migrar Flutter `RideRealtimeService` y puente SSE de `postgres_changes` a Broadcast (`central:kanban`, `driver:{id}:inbox`, `ride:{id}`) + reconciliación delta. | Migración SQL triggers, `ride_realtime_service.dart`, `api/realtime/rides/route.ts`, `operations/page.tsx` | Fase 2 | Medio (desincronización si falla trigger o delta) | E2E `QA-01..06` en `emulator-5554` y Chrome `/operations` `PASS` sin `postgres_changes` | Conmutar flag a `postgres_changes` |
| **Fase 4: GPS Controlado (cuando negocio autorice)** | Tabla/endpoint de última ubicación + throttling por estado/distancia + batching a `central:drivers:geo` + permisos Android. | `apps/jat-driver` (`geolocator`), migración GPS, `operations/page.tsx` | Fase 3 + aprobación `D-013` | Alto (batería móvil y volumen de mensajes) | Simulación 100 drivers; verificar batching y `0 Hz` en `offline` | `gps_telemetry_enabled = false` |
| **Fase 5: Eliminación de polling innecesario y optimización** | Apagar polling periódico cuando Realtime está `SUBSCRIBED`; dejar solo reconciliación al reconectar / `visibilitychange`. | `RealtimeConnectionManager` Web y Flutter | Fase 3 | Bajo-Medio (si hay pérdida silenciosa de eventos) | 1h de uso continuo con `0` polls periódicos en estado sano | Reactivar `polling_fallback_enabled` |
| **Fase 6: Validación de carga, seguridad y economía** | Pruebas de carga (simulación 100–1.000 drivers), auditoría RLS/penetración en canales y verificación de cuotas Supabase/Vercel. | Scripts de carga en `scratch/` | Fases 1–5 | N/A | Cumplir criterios de §12 antes de Producción | Congelar rollout a Producción |

---

## 12. Pruebas y Criterios de Aceptación Globales

1. **Cero errores `403` WebSocket en BFF:** `0` invocaciones a `/api/supabase/realtime/v1/websocket` en Vercel logs.
2. **Cero polling en segundo plano:** Con pestaña oculta (`document.hidden = true`) durante 10 min, `0` peticiones a `/api/supabase/rest/v1/*` y `0` a `/auth/v1/health`.
3. **Aislamiento de seguridad (`PG17` + Staging):**
   - `DRIVER` A no puede suscribirse a `driver:{B}:inbox`, `central:kanban` ni `ride:{de_B}`.
   - `CLIENT_USER` (`PRIMARY_ADMIN` / `REQUESTER` / `LEGACY_SHARED`) no puede suscribirse a `central:drivers:geo` ni `central:kanban`.
   - `REQUESTER` no recibe eventos de carreras de otro `customer_id` de la misma empresa.
   - Usuario desactivado (`is_active = false`) o con `token_valid_after` actualizado no puede suscribirse y recibe `SESSION_REVOKED`.
4. **Circuit Breaker:** Ante 5 fallos `401`/`403` simulados, el cliente detiene reintentos en `< 15 s` sin generar tormentas de tráfico.
5. **Consumo acotado en Preview:** Reducción `> 85%` de invocaciones `/api/supabase/[...path]` en sesiones de prueba equivalentes respecto al baseline de 134k.

---

## 13. Riesgos Pendientes

1. **Reconexión SSE en Vercel Hobby (`300 s`):** Aunque SSE se optimice con Broadcast y sin `postgres_changes`, Vercel Hobby cierra streams a los 5 min; en sesiones largas de Central con >50 pestañas convendrá migrar Web a token Realtime scoped.
2. **Ventana entre revocación y expiración de JWT en WebSockets abiertos:** Mitigable con `SESSION_REVOKED` + `is_active_account()` en cada fetch, pero requiere probarse explícitamente en Fase 2.
3. **Consumo no explicado de `corporate_tickets` (`13.000` hits en Preview):** Al no haber polling en código para `corporate_tickets`, su origen en el período `2026-12-17..19` debe validarse en Fase 0 con logs de Vercel/Staging (posible tráfico de pruebas o scripts).
4. **Inexistencia actual de módulo GPS:** Los cálculos de GPS de la §8 son proyecciones previas a la definición de proveedor cartográfico (`D-013`).

---

## 14. Decisiones que Requieren Aprobación del Propietario (Propuestas `PENDIENTES`)

1. **Estrategia Web Realtime vs `D-055` (`HttpOnly`):** ¿Autoriza mantener puente SSE en Vercel para WebApp Central en Fases 1–3 (preservando `HttpOnly` estricto) y evaluar un token Realtime efímero solo si supera 50 pestañas concurrentes?
2. **Actualización de `token_valid_after` en `force-password-change`:** ¿Autoriza invalidar sesiones previas (`token_valid_after = clock_timestamp()`) al completar el cambio obligatorio de contraseña?
3. **SignOut global en Flutter:** ¿Autoriza cambiar `SignOutScope.local` a `SignOutScope.global` (o endpoint `/api/auth/logout` con Bearer) al cerrar sesión explícitamente en Android?
4. **División de canales corporativos (`D-039`):** ¿Aprueba descartar el canal único `company:{company_id}:rides` en favor de `company:{root_company_id}:rides` (solo `PRIMARY_ADMIN`) y `customer:{customer_id}:rides` (`REQUESTER`) cuando se habilite Realtime corporativo?
5. **Autorización para iniciar Fase 0 y Fase 1:** ¿Autoriza abrir implementación controlada de **Fase 0 (medición/flags)** y **Fase 1 (eliminar `403` WebSocket en `/driver` Web + pausar polling en `document.hidden` + desacoplar `searchQuery`)**?
