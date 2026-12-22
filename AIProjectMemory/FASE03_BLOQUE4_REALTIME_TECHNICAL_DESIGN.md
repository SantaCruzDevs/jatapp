# FASE 03 — BLOQUE 4 — REALTIME Y RESINCRONIZACIÓN FLUTTER
## Diseño Técnico (`TECHNICAL DESIGN`)

- **Fecha:** `2026-12-18`
- **Estado:** Diseño técnico (`IMPLEMENTATION` aún NO autorizada).
- **Base aprobada:** [DECISIONS.md](DECISIONS.md) (`D-055`, `D-056`, `D-060`, `D-062`), [FASE03_BLOQUE4_REALTIME_DISCOVERY_REPORT.md](FASE03_BLOQUE4_REALTIME_DISCOVERY_REPORT.md) y [FASE03_BLOQUE3_FCM05_E2E_REPORT.md](FASE03_BLOQUE3_FCM05_E2E_REPORT.md).
- **Dictamen final:** **`READY FOR IMPLEMENTATION`**

---

## 1. Resumen Ejecutivo

Este documento define el diseño técnico completo para habilitar **Supabase Realtime** y **resincronización resiliente** de carreras en `apps/jat-driver`. La solución reutiliza la infraestructura ya desplegada en Supabase Staging (`public.rides` publicada en `supabase_realtime` `82/82` con `REPLICA IDENTITY DEFAULT` y `rides_select_policy`) y extiende `apps/jat-driver` de forma modular en modo **solo lectura** (`D-056`, `D-060`), manteniendo Supabase como única fuente de verdad y FCM como disparador informativo.

---

## 2. Decisión Funcional Aprobada

**Incluido en BLOQUE 4:**
- Lista de carreras activas (`assigned`, `ontheway`) asignadas al `DRIVER` autenticado en `DriverHomeScreen`.
- Actualización automática mediante Supabase Realtime (`postgres_changes` sobre `public.rides`).
- Resincronización automática tras reconexión, al volver del segundo plano (`AppLifecycleState.resumed`) y tras señales FCM relevantes.
- Acceso al detalle de cada carrera (`/rides/:rideId`, `RideDetailScreen` reactivo).
- Eliminación visual de carreras reasignadas o canceladas tras resincronización.
- Funcionamiento exclusivamente de lectura.

**Fuera de alcance (reservado para BLOQUE 5 o posteriores):**
- Cambiar estados de carreras (`assigned` → `ontheway` → `completed` / `cancelled`), iniciar/finalizar carreras, gestionar recargos, aceptar/rechazar asignaciones, modificar datos de carreras, mapas/GPS y ofertas de carreras.

---

## 3. Arquitectura Propuesta

Se reutilizan y extienden los componentes existentes en `apps/jat-driver`:

1. **`DriverRidesRepository` (evolución de `SupabaseRideDetailRepository` en `supabase_ride_repository.dart`):**
   - Mantiene `fetchAssignedRideById(String rideId)` para compatibilidad con `RideDetailScreen` y agrega `fetchActiveRides(String driverId)` consultando `public.rides` bajo JWT/RLS del `DRIVER`.
   - Prohibido usar `SUPABASE_SERVICE_ROLE_KEY` o saltarse `rides_select_policy`.
2. **`RideRealtimeService` (`lib/features/rides/data/ride_realtime_service.dart`):**
   - Encapsula un único `RealtimeChannel` por identidad `driverId` (`driver-rides:$driverId`), suscrito a `public.rides` (`PostgresChangeEvent.all`) con filtro `driver_id=eq.$driverId`.
   - Emite eventos tipados (`RideRealtimeEvent`) y estado de conexión (`RealtimeConnectionStatus`) hacia `DriverRidesController`.
   - Garantiza limpieza determinística vía `_client.removeChannel(channel)` y evita canales duplicados.
3. **`DriverRidesController` (`lib/features/rides/application/driver_rides_controller.dart`):**
   - `Notifier<DriverRidesState>` en Riverpod que coordina la lista reactiva, el canal Realtime, el coalescing/debounce de `syncNow()`, el fallback polling moderado cuando Realtime no está suscrito, y el aislamiento estricto por `driverId`.
   - Escucha `authControllerProvider` (inicio/cierre/cambio de identidad/renovación de token) y `notificationControllerProvider.select((s) => s.lastSignal)` (puente FCM → resync).
4. **`AppLifecycleSyncObserver` (en `app.dart` o widget raíz autenticado):**
   - Implementa `WidgetsBindingObserver` y al recibir `AppLifecycleState.resumed` invoca `DriverRidesController.onAppResumed()` (con ventana mínima de coalescing para evitar ráfagas).

---

## 4. Diagramas de Flujo (Mermaid)

### 4.1 Ciclo de Vida, Realtime, FCM y Resincronización

```mermaid
flowchart TD
    Auth["authControllerProvider (authenticated / driverId)"] -->|"Inicia o cambia driverId"| Init["DriverRidesController: syncNow(initial) + connectRealtime(driverId)"]
    Auth -->|"unauthenticated / signOut"| Clear["disconnectRealtime() + limpiar estado en memoria"]
    RT["RideRealtimeService (public.rides, driver_id=eq.driverId)"] -->|"SUBSCRIBED"| SyncRT["syncNow(reconnected) + detener fallback polling"]
    RT -->|"INSERT / UPDATE / DELETE"| Debounce["Coalescing 300ms -> syncNow(realtimeEvent)"]
    RT -->|"CHANNEL_ERROR / TIMED_OUT / CLOSED"| Poll["Activar fallback polling (45s en foreground)"]
    FCM["NotificationController.lastSignal"] -->|"RIDE_ASSIGNED / REASSIGNED_AWAY / CANCELLED / SURCHARGE_RESOLVED"| SyncFCM["syncNow(fcmSignal)"]
    Life["WidgetsBindingObserver (resumed)"] -->|"Ventana minima >= 2s"| SyncLife["syncNow(appResumed) + verificar canal"]
    Init --> Repo["DriverRidesRepository.fetchActiveRides() (RLS)"]
    SyncRT --> Repo
    Debounce --> Repo
    Poll --> Repo
    SyncFCM --> Repo
    SyncLife --> Repo
    Repo --> State["DriverRidesState (rides ordenadas por created_at)"]
```

### 4.2 Escenario Crítico de Reasignación con Desconexión (`RT-F02-02`)

```mermaid
sequenceDiagram
    participant C as Central
    participant DB as Supabase (public.rides + RLS)
    participant DA as DRIVER A (Offline -> Online)
    participant DB_B as DRIVER B (Online)

    Note over DB,DA: Carrera R1 asignada a DRIVER A
    DA--xDB: Perdida temporal de Internet
    C->>DB: reassign_ride_driver_atomic(R1, DRIVER B)
    DB-->>DB_B: Realtime UPDATE (R1, NEW.driver_id = B)
    DB-->>DA: 0 eventos Realtime (RT-F02-02: NEW no cumple RLS de A)
    Note over DA: DRIVER A recupera conexion
    DA->>DB: Realtime SUBSCRIBED / AppLifecycleState.resumed
    DA->>DB: syncNow() -> SELECT public.rides (status IN assigned, ontheway)
    DB-->>DA: Lista sin R1
    Note over DA: R1 desaparece de DriverHomeScreen y RideDetailScreen
```

---

## 5. Contratos de Componentes

- **`DriverRideSummary` (extensión backward-compatible en `supabase_ride_repository.dart`):**
  - Campos actuales preservados: `id`, `status`, `pickupAddress`, `destinationAddress`, `paymentMethod`, `totalFare`, `createdAt`.
  - Campos adicionales de lectura segura (`nullable`/default): `rideCode` (`ride_code`), `driverId` (`driver_id`), `surchargeStatus` (`surcharge_status`), `surchargeAmount` (`surcharge_amount`), `updatedAt` (`updated_at`).
- **`DriverRidesRepository` (interface + implementación `SupabaseRideDetailRepository`):**
  - `Future<List<DriverRideSummary>> fetchActiveRides({required String driverId})`
  - `Future<DriverRideSummary?> fetchAssignedRideById(String rideId)` *(preservado)*
  - `SELECT`: `id, ride_code, driver_id, status, pickup_address, destination_address, payment_method, total_fare, surcharge_status, surcharge_amount, created_at, updated_at`
  - Filtro: `.eq('driver_id', driverId).inFilter('status', ['assigned', 'ontheway']).order('created_at', ascending: true)`
- **`RideRealtimeService` (interface abstracta para testabilidad unitaria + implementación Supabase):**
  - `Stream<RideRealtimeConnectionStatus> get connectionStatusStream`
  - `Stream<RideRealtimeChangeEvent> get changeEvents`
  - `Future<void> connect({required String driverId, String? accessToken})`
  - `Future<void> updateAuth(String accessToken)`
  - `Future<void> disconnect()`

---

## 6. Modelo de Estado (`DriverRidesState`)

- **Estados reales verificados en `apps/jat-app/types/database.types.ts:3,162`:**
  - `RideStatus = 'pending' | 'assigned' | 'ontheway' | 'completed' | 'cancelled'`
  - `SurchargeStatus = 'pending' | 'approved' | 'rejected' | null`
- **Carreras activas para `DRIVER`:** exclusivamente `'assigned'` y `'ontheway'`.
  - `'pending'`: no asignada, bloqueada por `rides_select_policy`.
  - `'completed'` y `'cancelled'`: terminales; al detectarse en resync salen de la cola activa (y si el conductor está viendo `RideDetailScreen` de esa carrera, muestra el estado actualizado `'cancelled'`/`'completed'` si sigue legible bajo RLS o el mensaje protegido si fue reasignada).
  - **Reasignada fuera del conductor:** `SELECT` deja de devolverla → desaparece de la lista activa inmediatamente tras `syncNow()`.
  - **Recargo resuelto:** `surcharge_status` cambia a `'approved'`/`'rejected'` manteniendo `status IN ('assigned', 'ontheway')` → `syncNow()` actualiza el monto/estado en lista y detalle.
- **Campos de `DriverRidesState`:**
  - `activeDriverId` (`String?`)
  - `rides` (`List<DriverRideSummary>`)
  - `isInitialLoading` (`bool`)
  - `isSyncing` (`bool`)
  - `connectionStatus` (`RealtimeConnectionStatus`: `disconnected`, `connecting`, `subscribed`, `reconnecting`, `error`)
  - `lastSyncedAt` (`DateTime?`)
  - `errorMessage` (`String?`)

---

## 7. Estrategia de Sincronización

1. **Fuente de verdad:** Supabase `SELECT` (`fetchActiveRides`). Realtime y FCM **nunca** escriben ni consolidan estado definitivo sin respaldo de consulta cuando haya duda; en eventos Realtime se aplica coalescing (`300ms`) y se ejecuta `syncNow()` para garantizar consistencia completa (incluyendo orden y recargos).
2. **Coalescing de solicitudes concurrentes:**
   - Si ya existe un `Future<void>? _inFlightSync` en curso, nuevas llamadas a `syncNow()` marcan `_pendingResync = true` y esperan o encadenan **una única** re-consulta al terminar, evitando tormentas de `SELECT` cuando `SUBSCRIBED`, `resumed` y FCM coinciden.
   - Protección contra respuestas viejas (stale): capturar `final requestEpoch = ++_syncEpoch` y `final requestDriverId = _activeDriverId`; si al resolver cambió `driverId` o `requestEpoch < _syncEpoch` (tras un logout/reset), descartar el resultado.

---

## 8. Manejo de Reconexión y Fallback

| Disparador | Acción | Intervalo / Control |
| :--- | :--- | :--- |
| **Login / `restoreSession` (`authenticated`)** | `syncNow(initial)` + `connect(driverId)` | Inmediato (1 vez por sesión) |
| **Canal Realtime pasa a `subscribed`** | `syncNow(channelSubscribed)` + cancelar timer polling | Inmediato |
| **Evento Realtime (`INSERT`/`UPDATE`/`DELETE`)** | Debounce `300ms` → `syncNow(realtimeEvent)` | Máx. 1 consulta por ráfaga |
| **Evento FCM (`DriverPushSignal`)** | `syncNow(fcmSignal)` | Inmediato (coalescido) |
| **`AppLifecycleState.resumed`** | `syncNow(appResumed)` + verificar canal si estaba caído | Throttle mínimo `2s` entre reanudaciones |
| **Canal caído (`error`/`timedOut`/`closed`)** | Activar `Timer.periodic(45s)` solo en foreground mientras no esté `subscribed` | `45s` (bajo consumo batería/red); se detiene al pasar a `subscribed` o `paused`/`signOut` |

---

## 9. Manejo de Identidad y Seguridad

1. **`tokenRefreshed` (`AuthSessionEventType.tokenRefreshed`):** `AuthController` actualiza `AuthState.authenticated(updated)`; `DriverRidesController` detecta mismo `driverId` con nuevo `accessToken` y llama `rideRealtimeService.updateAuth(accessToken)` (`_client.realtime.setAuth(accessToken)`), sin recrear ni duplicar el canal.
2. **Logout / Cuenta inactiva / Sesión revocada:** Al pasar `authControllerProvider` fuera de `AuthStatus.authenticated`, `DriverRidesController` ejecuta inmediatamente `disconnect()` (`removeChannel`), incrementa `_syncEpoch`, limpia `rides = []` y resetea `activeDriverId = null`.
3. **Cambio de identidad (`driverA` → `driverB`):** Si `newDriverId != previousDriverId`, primero desconecta el canal anterior y limpia `rides`, luego inicia sesión limpia para `newDriverId`. Ninguna carrera de `driverA` puede quedar visible.

---

## 10. Diseño de Interfaz (`DriverHomeScreen` y `RideDetailScreen`)

- **`DriverHomeScreen` (solo lectura):**
  - Header existente con ficha del conductor (`#movil`, nombre, rol, estado, chip de entorno).
  - Indicador discreto de conexión Realtime (`En vivo` verde cuando `subscribed`, `Reconectando...` ámbar cuando `connecting`/`reconnecting`, `Sin conexión en vivo (respaldo activo)` gris/rojo si `disconnected`/`error`).
  - Estado inicial de carga: `CircularProgressIndicator` centrado solo cuando `isInitialLoading == true` y `rides.isEmpty` (evita parpadeos durante `isSyncing` en segundo plano).
  - Lista de carreras activas: tarjetas compactas con `rideCode`/estado, origen, destino, método de pago/tarifa y `InkWell`/`onTap` hacia `/rides/${ride.id}`.
  - Estado vacío: tarjeta informativa `"Sin carreras asignadas"` con botón discreto de actualización manual (`RefreshIndicator` + icono).
  - Error temporal: banner/tarjeta con mensaje amigable y botón `"Reintentar"` sin borrar la última lista válida si ya existía.
- **`RideDetailScreen`:**
  - Escucha cambios de `driverRidesControllerProvider` (cuando la carrera activa cambia o desaparece por cancelación/reasignación, refresca automáticamente su vista desde el backend sin esperar tap manual).

---

## 11. Matriz de Pruebas (Unitarias, Integración y E2E)

| # | Caso | Unitaria | Integración (`ProviderContainer`) | E2E (`emulator-5554` + Staging) |
| :---: | :--- | :---: | :---: | :---: |
| 1 | Carga inicial de carreras | Mock repo `fetchActiveRides` | `auth` authenticated → carga inicial | App abre autenticada y muestra cola real |
| 2 | Nueva asignación | Stream evento → `syncNow` | Realtime mock `INSERT` → lista UI | Central asigna carrera → aparece `< 2s` |
| 3 | Reasignación hacia el DRIVER | Stream `UPDATE` → `syncNow` | Realtime + FCM `RIDE_ASSIGNED` | Central reasigna a Moto 1 → aparece |
| 4 | Reasignación fuera del DRIVER (`RT-F02-02`) | FCM `RIDE_REASSIGNED_AWAY` → `syncNow` | `lastSignal` dispara `syncNow` | Central reasigna `A -> B` → desaparece en A |
| 5 | Cancelación | `UPDATE cancelled` → sale de cola | Realtime/FCM → lista vacía | Central cancela → desaparece en app |
| 6 | Finalización | `UPDATE completed` → sale de cola | `fetchActiveRides` excluye `completed` | Carrera completada → desaparece de activas |
| 7 | Cambio de estado (`assigned`→`ontheway` / recargo) | `syncNow` actualiza ítem | Lista y detalle reflejan nuevo estado | Estado/recargo actualizado en vivo |
| 8 | Pérdida de conexión | Estado `disconnected` + polling `45s` | Timer solo activo si no `subscribed` | Modo avión / corte red → indicador cambia |
| 9 | Recuperación de conexión | `subscribed` → `syncNow` + stop polling | Recupera cambio perdido offline | Restaura red → resync recupera cambios |
| 10 | Regreso desde segundo plano | `onAppResumed` con throttle `2s` | `WidgetsBindingObserver` → `syncNow` | Background → cambio en Central → foreground |
| 11 | Reapertura de app terminada | `restoreSession` → `syncNow` | Arranque frío autenticado | Cerrar app → asignar → abrir → visible |
| 12 | Renovación de sesión (`tokenRefreshed`) | `updateAuth` llamado sin nuevo canal | `AuthSessionEventType.tokenRefreshed` | Refresh JWT mantiene Realtime vivo |
| 13 | Logout | `disconnect()` + `rides=[]` | `signOut` limpia estado y canal | Logout → `0` eventos y pantalla login |
| 14 | Login con otra identidad | Cambio `driverId` resetea estado | `driverA` → `driverB` aislado | Login con otro driver → solo sus carreras |
| 15 | Prevención de canales duplicados | `connect` idempotente mismo `driverId` | Múltiples `resumed`/`tokenRefreshed` | Logcat `[JAT-RT]` muestra 1 solo canal |
| 16 | Prevención de consultas concurrentes | Coalescing `_inFlightSync` + epoch | `subscribed` + `resumed` + FCM juntos | Máx. 1–2 `SELECT` ordenados en ráfaga |

**Criterios de aceptación medibles:**
- `0` canales duplicados en Logcat `[JAT-RT]` tras reconexiones, `resumed` y `tokenRefreshed`.
- `0` fugas de datos entre sesiones tras `signOut` y cambio de cuenta.
- Escenario `RT-F02-02` (reasignación offline) resuelto en `<= 1` ciclo de resync al reconectar o volver a foreground.
- `flutter analyze` (`0` issues) y `flutter test` (`100% PASS`).

---

## 12. Análisis de Impacto por Archivo

| Archivo | Acción | Propósito |
| :--- | :--- | :--- |
| `lib/features/rides/data/supabase_ride_repository.dart` | Modificar | Ampliar `DriverRideSummary` y agregar `fetchActiveRides` en `RideDetailRepository`/`SupabaseRideDetailRepository` |
| `lib/features/rides/data/ride_realtime_service.dart` | **Crear** | Servicio de canal Realtime `public.rides` por `driverId` con `setAuth` y `removeChannel` |
| `lib/features/rides/application/driver_rides_controller.dart` | **Crear** | Estado reactivo, coalescing, fallback polling `45s`, puente Auth/FCM/Lifecycle |
| `lib/app/app.dart` | Modificar | Registrar `WidgetsBindingObserver` (`AppLifecycleState.resumed`) y activar `driverRidesControllerProvider` |
| `lib/features/home/presentation/driver_home_screen.dart` | Modificar | Mostrar indicador de conexión, lista de carreras activas (solo lectura) y navegación a `/rides/:id` |
| `lib/features/rides/presentation/ride_detail_screen.dart` | Modificar | Reaccionar a cambios de `driverRidesControllerProvider` para refrescar detalle automáticamente |
| `test/rides_realtime_and_resync_test.dart` | **Crear** | Pruebas unitarias y de integración (`ProviderContainer`) de los 16 casos |

- **Dependencias nuevas:** **Ninguna** (`supabase_flutter ^2.18.5`, `flutter_riverpod ^3.5.0`, `go_router ^18.2.1` ya están en `pubspec.yaml`).
- **Impacto sobre BLOQUE 3 FCM:** **Ninguno regresivo** (`NotificationController` mantiene intactos sus contratos; `DriverRidesController` solo observa `lastSignal`).
- **Impacto sobre backend / migraciones:** **0 migraciones** y **0 cambios en `apps/jat-app`**.

---

## 13. Riesgos y Mitigaciones

- **Riesgo:** Reasignación mientras está offline (`RT-F02-02`) → **Mitigación:** resync obligatorio en `subscribed`, `resumed`, FCM `RIDE_REASSIGNED_AWAY` y polling `45s` solo si el canal está caído.
- **Riesgo:** Exceso de consultas al despertar la app → **Mitigación:** coalescing `_inFlightSync` + debounce `300ms` + throttle `2s` en `resumed`.
- **Riesgo:** Consumo de batería por polling → **Mitigación:** `Timer.periodic(45s)` únicamente cuando el canal Realtime NO está `subscribed` y la app está en foreground.
- **Riesgo:** Respuesta tardía de una sesión anterior → **Mitigación:** validación de `_syncEpoch` y `_activeDriverId` antes de aplicar `state`.

---

## 14. Plan de Implementación Incremental

1. **Paso 1:** Extender `DriverRideSummary` y `RideDetailRepository` (`fetchActiveRides`) en `supabase_ride_repository.dart`.
2. **Paso 2:** Implementar `RideRealtimeService` + pruebas unitarias de ciclo de vida de canal.
3. **Paso 3:** Implementar `DriverRidesController` (Auth + FCM + coalescing + fallback polling) + pruebas de integración en `ProviderContainer`.
4. **Paso 4:** Integrar `WidgetsBindingObserver` en `app.dart` y actualizar UI solo lectura en `DriverHomeScreen` y `RideDetailScreen`.
5. **Paso 5:** Validar `flutter analyze`, `flutter test`, `flutter build apk --debug` y ejecutar matriz E2E en `emulator-5554` contra Supabase Staging.

---

## 15. Decisiones Pendientes de Aprobación

**Ninguna bloqueante.** Todas las decisiones funcionales y arquitectónicas requeridas (`D-055`, `D-056`, `D-060`, `D-062` y alcance solo lectura de BLOQUE 4) ya están aprobadas.

---

## 16. Dictamen Final

**`READY FOR IMPLEMENTATION`** — El diseño técnico está completo, alineado con el esquema real de Supabase Staging (`84/84`) y listo para recibir autorización expresa de implementación en `apps/jat-driver`.
