# FASE 03 — BLOQUE 4 — REALTIME Y RESINCRONIZACIÓN FLUTTER
## Reporte de Discovery Técnico (`READ-ONLY`)

- **Fecha:** `2026-12-18`
- **Modalidad:** Exclusivamente lectura y análisis (`0` cambios de código, migraciones, Supabase, Firebase o Vercel).
- **Baseline de código:** Rama `staging` @ `730145024b192d4bbbfb7b2302a4b662de8b5731` + implementación local de `apps/jat-driver` (FASE 01 + BLOQUE 1 + BLOQUE 3 cerrados en `PASS`).
- **Entorno de referencia:** Supabase Staging (`sfasatzcowqwrtgsbagh`, `84/84` migraciones) + `supabase_realtime` (`20261215000005_f03_d_realtime_rides_publication.sql`, `82/82`).
- **Dictamen final:** **`READY FOR DESIGN`**

---

## 1. Resumen Ejecutivo

La infraestructura servidor de **Supabase Realtime** para `public.rides` ya se encuentra publicada, endurecida por RLS (`rides_select_policy`) y validada en vivo en Supabase Staging (`82/82`, `FASE03_FUNCTIONAL_VALIDATION_REPORT.md` §Bloque D). Sin embargo, el cliente Flutter `apps/jat-driver` actualmente **no tiene ninguna suscripción Realtime**, ni repositorio de cola activa de carreras, ni observador de ciclo de vida (`AppLifecycleState.resumed`), ni manejo de reconexiones o resincronización tras pérdida de red o renovación de JWT.

Actualmente `apps/jat-driver` solo cuenta con:
- `SupabaseBootstrap.initialize()` (`supabase_flutter ^2.18.5`) con `autoRefreshToken: true`.
- `SupabaseRideDetailRepository.fetchAssignedRideById(rideId)` para la pantalla puente `RideDetailScreen` (`/rides/:rideId`).
- `NotificationController` (BLOQUE 3 FCM) que recibe notificaciones push informativas y navega a `/rides/:rideId`.

**Conclusión:** El proyecto está **`READY FOR DESIGN`** para implementar **BLOQUE 4** en `apps/jat-driver` sin requerir migraciones SQL adicionales en Supabase Staging, respetando `D-055`, `D-056`, `D-060`, `D-062` y el límite conocido `RT-F02-02` (reasignación fuera de RLS compensada mediante FCM + resync contra `public.rides`).

---

## 2. Estado Real de la Implementación

| Componente | Estado Actual en `apps/jat-driver` | Brecha para BLOQUE 4 |
| :--- | :--- | :--- |
| **Cliente Supabase (`SupabaseBootstrap`)** | Inicializado con `SecureSupabaseLocalStorage` y `autoRefreshToken: true` | Falta sincronización explícita de `realtime.setAuth` tras `tokenRefreshed` si el socket Realtime está abierto |
| **Auth & Sesión (`AuthController`)** | `restoreSession`, `signIn`, `signOut`, `tokenRefreshed`, `isJwtIssuedBeforeCutoff` | Falta notificar/detener canales Realtime antes de `signOut` y aislar sesiones al cambiar de identidad |
| **FCM (`NotificationController`)** | `getToken`, `onTokenRefresh`, `onMessage`, `onMessageOpenedApp`, `getInitialMessage`, `PersistentEventDeduplicator` | Falta disparar señal de resync de carreras cuando llega un evento FCM (`RIDE_ASSIGNED`, `RIDE_REASSIGNED_AWAY`, `RIDE_CANCELLED`, `SURCHARGE_RESOLVED`) |
| **Carreras (`SupabaseRideDetailRepository`)** | Solo `fetchAssignedRideById(rideId)` (`id, status, pickup_address, destination_address, payment_method, total_fare, created_at`) | Falta repositorio/controlador para la cola activa del conductor (`driver_id` + `status IN ('assigned', 'ontheway')`) y detalle reactivo |
| **Supabase Realtime (`RealtimeChannel`)** | **Inexistente** (`0` canales, `0` suscripciones `postgres_changes`) | Implementar `RideRealtimeService` con filtro por `driver_id`, manejo de estado de canal, reconexión y limpieza |
| **Ciclo de vida / Red** | **Inexistente** (`0` `WidgetsBindingObserver`, `0` listeners de conectividad) | Implementar resync en `AppLifecycleState.resumed` y al recuperar conectividad/canal `SUBSCRIBED` |

---

## 3. Archivos y Componentes Inspeccionados

- **ProjectBrain:**
  - `AIProjectMemory/DECISIONS.md` (`D-055`, `D-056`, `D-060`, `D-061`, `D-062`, `D-063`)
  - `AIProjectMemory/NEXT_SESSION.md`, `HANDOFF_PACKET.md`, `IMPLEMENTATION_INVENTORY.md`
  - `AIProjectMemory/REALTIME_ARCHITECTURE_DISCOVERY.md` (`RT-F02-01..03`)
  - `AIProjectMemory/FASE03_IMPLEMENTATION_PLAN.md` (§Bloque 4)
  - `AIProjectMemory/FASE03_FUNCTIONAL_VALIDATION_REPORT.md` (§Bloque D)
  - `AIProjectMemory/FASE03_BLOQUE3_FCM05_E2E_REPORT.md`
- **Flutter (`apps/jat-driver`):**
  - `pubspec.yaml` (`supabase_flutter: ^2.18.5`, `flutter_riverpod: ^3.5.0`, `go_router: ^18.2.1`)
  - `lib/core/network/supabase_bootstrap.dart`
  - `lib/app/app.dart`, `lib/app/router.dart`
  - `lib/features/auth/domain/driver_session.dart` (`DriverProfileInfo.driverId`)
  - `lib/features/auth/application/auth_controller.dart`
  - `lib/features/notifications/domain/fcm_contract.dart`, `application/notification_controller.dart`
  - `lib/features/rides/data/supabase_ride_repository.dart`, `presentation/ride_detail_screen.dart`
  - `lib/features/home/presentation/driver_home_screen.dart`
- **Backend / Migraciones (`apps/jat-app`):**
  - `supabase/migrations/20261215000005_f03_d_realtime_rides_publication.sql`
  - `supabase/migrations/20261210000002_block1_identity_hardening.sql` (`rides_select_policy`)
  - `supabase/migrations/20261215000006_f03_e_fcm_transactional_outbox.sql` (`trg_enqueue_ride_fcm_outbox`)
  - `app/(dashboard)/driver/page.tsx` (referencia Web de cola activa, `postgres_changes`, `Case A`/`Case B`, polling adaptativo y `visibilitychange`)
  - `lib/services/rides.ts`

---

## 4. Contratos Existentes (Carreras y Driver)

1. **Identificación del conductor y carreras asignadas:**
   - `DriverProfileInfo` (`driver_session.dart:24`) ya resuelve y expone `driverId` (`public.drivers.id`) junto con `profileId` (`auth.uid()`).
   - En Web (`driver/page.tsx:137-139`), la cola activa del conductor consulta `public.rides` con `.eq('driver_id', drv.id).in('status', ['assigned', 'ontheway']).order('created_at', { ascending: true })`.
2. **Columnas actuales en `DriverRideSummary` (`supabase_ride_repository.dart:58-60`):**
   - `id`, `status`, `pickup_address`, `destination_address`, `payment_method`, `total_fare`, `created_at`.
   - Para detalle completo y recargos, el esquema de `rides` también incluye `surcharge_status`, `surcharge_amount`, `ride_code`, `driver_id`, `updated_at`, además de relaciones `customers` / `companies` (verificado en `driver/page.tsx:115-136` y `rides.ts:375`).
3. **Aislamiento RLS (`rides_select_policy` en `20261210000002:102-125`):**
   - Un `DRIVER` activo (`is_active_account()`) solo puede leer filas donde `driver_id IN (SELECT d.id FROM public.drivers d WHERE d.profile_id = auth.uid())`.
   - No tiene acceso a carreras `pending` ni a carreras asignadas a otros conductores.
4. **Transiciones y eventos de negocio (`20261215000006:462-578` + `driver/page.tsx:178-262`):**
   - **Asignación / nueva carrera:** `status IN ('assigned', 'ontheway')` con `driver_id = myDriverId` (dispara `RIDE_ASSIGNED` en FCM outbox + evento Realtime `INSERT`/`UPDATE` visible por Driver).
   - **Reasignación a otro conductor (`A -> B`):** `NEW.driver_id` cambia a Driver B. Driver B recibe el evento Realtime; **Driver A NO recibe el evento `UPDATE` por Realtime** (`RT-F02-02`) porque `NEW` deja de cumplir `rides_select_policy`. El outbox emite `RIDE_REASSIGNED_AWAY` por FCM hacia Driver A.
   - **Cancelación:** `NEW.status = 'cancelled'`. `NEW.driver_id` sigue apuntando a Driver A (o permanece legible bajo `rides_select_policy`), por lo que Driver A sí recibe el `UPDATE` en Realtime y además `RIDE_CANCELLED` por FCM.
   - **Cambio de estado:** `assigned` → `ontheway` → `completed` / `cancelled` (vía `update_ride_status_atomic`).
   - **Resolución de recargo:** `surcharge_status` pasa de `'pending'` a `'approved'` o `'rejected'` manteniendo `status IN ('assigned', 'ontheway')`; dispara `UPDATE` en `public.rides` (visible por Realtime) y `SURCHARGE_RESOLVED` en FCM.

---

## 5. Hallazgos de Supabase Realtime

1. **Publicación habilitada (`20261215000005`):** `public.rides` está en `supabase_realtime` en Staging (`82/82`) con `REPLICA IDENTITY DEFAULT` (`old` solo contiene `id` en `UPDATE`/`DELETE`). `drivers`, `ride_timeline` y `user_permissions` no están publicadas.
2. **Validación en vivo previa (`FASE03_FUNCTIONAL_VALIDATION_REPORT.md` §Bloque D):** Probado con 3 JWT reales (`OPERATOR`, `DRIVER A`, `DRIVER B`) sobre WebSocket en Staging: `DRIVER B` recibió `3` eventos al recibir asignación, `DRIVER A` recibió `0` eventos al perder la carrera por reasignación (`RT-F02-02`).
3. **Filtro por `driver_id`:** Es técnicamente viable suscribirse a `postgres_changes` en `public.rides` con filtro `PostgresChangeFilter(type: PostgresChangeFilterType.eq, column: 'driver_id', value: driverId)` además del enforcement obligatorio por RLS.
4. **Eventos `DELETE`:** Las operaciones de Central no eliminan filas de `rides` (usan `status = 'cancelled'` y audit timeline). Sin embargo, contemplar `DELETE` defensivamente (filtrando por `oldRecord['id']`) es inocuo con `REPLICA IDENTITY DEFAULT`.
5. **Limitación crítica (`RT-F02-02`):** Debido a que PostgreSQL/Realtime evalúa `SELECT` RLS sobre la tupla `NEW` en `UPDATE`, la **salida** de una carrera por reasignación (`A -> B`) nunca llegará por `postgres_changes` a Driver A. Requiere obligatoriamente **FCM (`RIDE_REASSIGNED_AWAY`) + resync periódico / en `resumed`**.

---

## 6. Brechas Identificadas

1. **Ausencia total de capa Realtime en Flutter:** No existe `RideRealtimeService` ni manejo de `RealtimeChannel` en `apps/jat-driver`.
2. **Sin repositorio/controlador de cola activa:** `SupabaseRideDetailRepository` solo consulta un `rideId` puntual; falta `fetchActiveRides()` (lista ordenada de carreras `assigned`/`ontheway` del `driverId` actual) y estado reactivo compartido entre `DriverHomeScreen` y `RideDetailScreen`.
3. **Sin observador de ciclo de vida (`WidgetsBindingObserver`):** Al volver de segundo plano, la app no resincroniza carreras ni verifica estado del canal WebSocket.
4. **Sin puente FCM → Resync de carreras:** `NotificationController` no notifica a un controlador de carreras cuando recibe `RIDE_ASSIGNED`, `RIDE_REASSIGNED_AWAY`, `RIDE_CANCELLED` o `SURCHARGE_RESOLVED`.
5. **Sincronización de JWT en Realtime:** Aunque `supabase_flutter` actualiza internamente el token cuando `autoRefreshToken` opera, tras `restoreSession()` o `tokenRefreshed` debe garantizarse que el canal activo no quede con credenciales vencidas ni suscrito bajo una identidad previa.

---

## 7. Riesgos Técnicos y de Seguridad

| Riesgo | Impacto | Mitigación |
| :--- | :--- | :--- |
| **Falsos negativos en reasignación (`RT-F02-02`)** | Driver A ve en UI una carrera que ya fue asignada a Driver B | Tratar FCM `RIDE_REASSIGNED_AWAY` como gatillo de resync inmediato + resync en `AppLifecycleState.resumed` + fallback polling moderado si el canal no está `subscribed` |
| **Suscripciones duplicadas o fuga de identidad** | Eventos de un conductor anterior o doble procesamiento tras logout/login | Identificar el canal por `driverId`, cancelar/desuscribir (`removeChannel`) sincrónicamente en `signOut()` y cuando cambie `driverId` |
| **Eventos fuera de orden / payloads parciales** | Estado desactualizado en UI | Usar Realtime y FCM como **señales** y reconciliar contra `SELECT` en `public.rides` (con `debounce`/coalescing de ~300ms para evitar ráfagas) |
| **Tormenta de consultas (`resumed` + `SUBSCRIBED` + FCM simultáneos)** | Múltiples `SELECT` redundantes al despertar la app | Coalescer peticiones en vuelo (`_inFlightSync`) y ventana mínima de deduplicación de resync (`coalesce/debounce`) |
| **Confianza en payload sin RLS** | Violación `D-060` | Nunca mutar estado ni autorizar acceso desde FCM; toda fuente de verdad viene de `public.rides` bajo JWT del `DRIVER` |

---

## 8. Arquitectura Propuesta (sin código todavía)

1. **`DriverRidesRepository` (extensión o evolución de `supabase_ride_repository.dart`):**
   - `fetchActiveRides()` → `SELECT` en `public.rides` filtrado por `.inFilter('status', ['assigned', 'ontheway']).order('created_at', ascending: true)` (reforzado por RLS y opcionalmente `.eq('driver_id', driverId)`).
   - `fetchRideById(String rideId)` → conserva el contrato actual de `RideDetailRepository`.
2. **`RideRealtimeService` (en `lib/features/rides/data/ride_realtime_service.dart`):**
   - Administra un único `RealtimeChannel` (`driver-rides-$driverId`) escuchando `PostgresChangeEvent.all` en `schema: 'public'`, `table: 'rides'`, filtrado por `driver_id=eq.$driverId`.
   - Expone stream de estado de conexión (`connected`, `connecting`, `disconnected`, `error`) y stream de eventos de cambio (`RideRealtimeSignal`).
   - Implementa `dispose()` / `disconnect()` usando `_client.removeChannel(channel)` para limpieza determinística.
3. **`DriverRidesController` (Notifier de Riverpod):**
   - Observa `authControllerProvider`: al entrar en `AuthStatus.authenticated`, realiza **resync inicial** y abre `RideRealtimeService`; al salir de `authenticated` (logout, revocación, expiración), detiene el canal y limpia el estado en memoria inmediatamente.
   - Escucha `WidgetsBindingObserver` (`AppLifecycleState.resumed`) → resync automático.
   - Escucha eventos de `RideRealtimeService` → actualiza o dispara resync coalescido contra `DriverRidesRepository`.
   - Escucha señales de `NotificationController` (cuando llega cualquier `DriverPushSignal` en foreground o al abrir desde tap) → dispara resync inmediato.
   - Fallback polling moderado (p. ej. cada `30–60s` solo si el canal Realtime está desconectado/en error y la app está en foreground).

---

## 9. Matriz de Escenarios (A–J)

| Escenario | Comportamiento Esperado | Mecanismo Principal |
| :--- | :--- | :--- |
| **A. App abierta y conexión estable** | Cambios en `rides` propios llegan en `< 1-2s` | Realtime `postgres_changes` + resync coalescido |
| **B. Pérdida temporal de Internet** | Estado de conexión pasa a `disconnected`; UI conserva último snapshot indicando estado offline | Callback de estado `RealtimeSubscribeStatus` (`channelError`/`timedOut`/`closed`) |
| **C. Reconexión tras desconexión** | Al pasar a `subscribed`, ejecuta **resync obligatorio** para recuperar cambios perdidos durante el corte | Callback `subscribed` → `DriverRidesController.syncNow()` |
| **D. App suspendida en segundo plano** | Al volver a `AppLifecycleState.resumed`, verifica canal y ejecuta **resync obligatorio** | `WidgetsBindingObserver` |
| **E. App terminada y abierta después** | `restoreSession()` → `AuthStatus.authenticated` → resync inicial + apertura de canal Realtime | `DriverRidesController` en arranque autenticado |
| **F. Cambio de conductor asignado (`A -> B`)** | Driver B recibe Realtime + FCM; Driver A recibe FCM `RIDE_REASSIGNED_AWAY` (por `RT-F02-02`), resincroniza y retira la carrera de su cola | FCM + `syncNow()` (+ `resumed`) |
| **G. Cancelación de carrera** | Driver recibe `UPDATE` (`status='cancelled'`) por Realtime y/o FCM `RIDE_CANCELLED`, resincroniza y retira de cola activa | Realtime + FCM + `syncNow()` |
| **H. Cambio de estado estando desconectado** | No depende de eventos perdidos; al reconectar (`C`) o reanudar (`D`), el `SELECT` reconstruye el estado exacto | `syncNow()` contra `public.rides` |
| **I. Token de autenticación renovado** | `AuthController` actualiza token; `supabase.realtime.setAuth(newAccessToken)` mantiene el socket autorizado sin duplicar canales | `AuthSessionEventType.tokenRefreshed` |
| **J. Logout y login con otra cuenta** | `signOut` cierra `removeChannel` y limpia memoria antes de borrar tokens; nuevo login crea canal aislado para el nuevo `driverId` | `DriverRidesController` reactivo a `authControllerProvider` |

---

## 10. Matriz de Pruebas Propuesta

| Tipo | Casos Cubiertos | Validación |
| :--- | :--- | :--- |
| **Unitarias (`flutter test`)** | Coalescing/debounce de `syncNow`, limpieza de cola en `signOut`, aislamiento por cambio de `driverId`, manejo de eventos fuera de orden, disparo de resync por señal FCM y `AppLifecycleState.resumed`, estados de conexión | Mocks de `DriverRidesRepository` y `RideRealtimeService` (sin red) |
| **Integración (`flutter test`)** | Integración `AuthController` + `NotificationController` + `DriverRidesController` + `RideDetailScreen` ante `tokenRefreshed`, `signOut` y `pendingRideId` | Riverpod `ProviderContainer` con gateways falsos |
| **E2E en vivo (`emulator-5554` + Staging)** | **1.** Nueva carrera asignada (`assigned`) · **2.** Carrera reasignada al DRIVER · **3.** Carrera reasignada fuera del DRIVER (`RT-F02-02`) · **4.** Carrera cancelada · **5.** Cambio de estado (`ontheway`/`completed`) y recargo resuelto · **6.** Reconexión tras perder Internet · **7.** Regreso desde segundo plano · **8.** Reapertura tras app terminada · **9.** Renovación de sesión · **10.** Logout/login con otra identidad | Verificación en UI + logs `[JAT-RT]` + `sfasatzcowqwrtgsbagh` |

---

## 11. Dependencias y Bloqueos

- **Bloqueos:** **Ninguno** para iniciar el diseño e implementación de lectura/sincronización Realtime en BLOQUE 4 (`public.rides` ya está en `supabase_realtime` en Staging `82/82`).
- **Separación con BLOQUE 5:** Las acciones de escritura operativa del conductor (iniciar/completar carrera, solicitar recargo, disponibilidad) pertenecen a **FASE 03 — BLOQUE 5**; BLOQUE 4 se enfoca en **suscripción Realtime, cola activa de lectura, detalle reactivo y resincronización**.

---

## 12. Plan de Implementación por Etapas

1. **Etapa 1 (Diseño detallado):** Definir contratos exactos de `DriverRideSummary`, `DriverRidesRepository`, `RideRealtimeService` y `DriverRidesController`.
2. **Etapa 2 (Capa de datos y Realtime):** Implementar `DriverRidesRepository` + `RideRealtimeService` con manejo de estados de canal y limpieza en `dispose`.
3. **Etapa 3 (Orquestación, Lifecycle y FCM bridge):** Implementar `DriverRidesController`, conectar `WidgetsBindingObserver`, puente desde `NotificationController`, `realtime.setAuth` en `tokenRefreshed`, y actualizar `DriverHomeScreen`/`RideDetailScreen` para reflejar la cola/detalle en vivo.
4. **Etapa 4 (Pruebas):** Ejecutar `flutter analyze`, `flutter test` (unitarias + integración) y matriz E2E 1–10 en `emulator-5554` contra Supabase Staging.

---

## 13. Criterios de Aceptación

- `0` canales duplicados tras `resumed`, reconexiones o `tokenRefreshed`.
- Limpieza total de suscripciones y cola al hacer `signOut` o cambiar de cuenta.
- Escenarios A–J verificados sin depender de FCM para mostrar cambios cuando hay Realtime, y sin depender de Realtime para detectar reasignación fuera de RLS (`RT-F02-02`).
- `flutter analyze` (`0` issues), `flutter test` (`100% PASS`) y matriz E2E 1–10 en Staging (`PASS`).

---

## 14. Dictamen Final

**`READY FOR DESIGN`** — Todas las piezas de servidor están verificadas en Staging (`84/84`, `supabase_realtime` en `public.rides`) y la arquitectura de `apps/jat-driver` es limpia y modular para incorporar `RideRealtimeService` y `DriverRidesController`.

*(Borrador de decisión operativa para confirmar en Diseño, sin alterar decisiones aprobadas: confirmar si `DriverHomeScreen` mostrará en BLOQUE 4 la lista de carreras asignadas en modo lectura + acceso a detalle, dejando los botones de mutación de estado/recargo para BLOQUE 5).*
