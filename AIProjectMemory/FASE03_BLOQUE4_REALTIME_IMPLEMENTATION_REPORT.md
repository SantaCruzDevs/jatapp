# FASE 03 — BLOQUE 4 — REALTIME Y RESINCRONIZACIÓN FLUTTER
## Reporte de Implementación

- **Fecha:** `2026-12-18`
- **Documento rector:** [FASE03_BLOQUE4_REALTIME_TECHNICAL_DESIGN.md](FASE03_BLOQUE4_REALTIME_TECHNICAL_DESIGN.md)
- **Alcance:** Exclusivamente `apps/jat-driver` (modo lectura, `0` cambios en `apps/jat-app`, `apps/jat-demo`, migraciones SQL, Supabase, Firebase o Vercel).
- **Estado:** **Implementado y validado en estática, unitarias/integración (`37/37`), APK debug y conexión Realtime en vivo en `emulator-5554` (`SUBSCRIBED` + `app_resumed`); pendiente únicamente E2E en vivo con mutación controlada de carreras en Staging para cierre `CLOSED PASS`.**

---

## 1. Archivos Creados y Modificados (`apps/jat-driver`)

| Archivo | Acción | Descripción |
| :--- | :---: | :--- |
| `lib/features/rides/data/supabase_ride_repository.dart` | Modificado | Extendido `DriverRideSummary` (`rideCode`, `driverId`, `surchargeStatus`, `surchargeAmount`, `updatedAt`) y agregado `fetchActiveRides({required String driverId})` sobre `public.rides` (`status IN ('assigned', 'ontheway')`) bajo JWT/RLS; compatibilidad de `fetchAssignedRideById` preservada. |
| `lib/features/rides/data/ride_realtime_service.dart` | **Creado** | `SupabaseRideRealtimeService` con canal único `driver-rides:$driverId` sobre `public.rides` (`driver_id=eq.$driverId`), manejo de estados (`connecting`, `subscribed`, `reconnecting`, `error`, `disconnected`), `updateAuth()` vía `realtime.setAuth()` y limpieza determinística vía `removeChannel()`. |
| `lib/features/rides/application/driver_rides_controller.dart` | **Creado** | `DriverRidesController` (`Notifier<DriverRidesState>`) con resync inicial, coalescing `_inFlightSync`, debounce `300ms`, protección anti-stale por `_syncEpoch` y `driverId`, fallback polling `45s` solo en foreground cuando no está `subscribed`, puente desde `NotificationController.lastSignal` y limpieza total en logout/cambio de identidad. |
| `lib/app/app.dart` | Modificado | Integrado `WidgetsBindingObserver` (`AppLifecycleState.resumed` → `onAppResumed()`, `paused`/`detached` → `onAppPaused()`) e inicialización de `driverRidesControllerProvider`. |
| `lib/features/home/presentation/driver_home_screen.dart` | Modificado | UI de solo lectura con indicador discreto de conexión (`En vivo` / `Conectando en vivo...` / `Reconectando...` / `Sin conexión en vivo (respaldo activo)`), banner de error con `Reintentar` preservando última lista válida, lista de carreras activas con acceso a `/rides/:id`, `RefreshIndicator` y estado `"Sin carreras asignadas"`. |
| `lib/features/rides/presentation/ride_detail_screen.dart` | Modificado | Listener sobre `driverRidesControllerProvider.select((s) => s.lastSyncedAt)` para recargar automáticamente el detalle desde el backend ante cambios/cancelaciones/reasignaciones. |
| `test/router_and_fcm_navigation_test.dart` | Modificado | Agregado `fetchActiveRides` en `_FakeRideRepo` para compatibilidad de la interfaz `RideDetailRepository`. |
| `test/rides_realtime_and_resync_test.dart` | **Creado** | Suite de pruebas unitarias, integración (`ProviderContainer`) y widget (`DriverHomeScreen` + `RideDetailScreen`) cubriendo los 16 casos del diseño. |

---

## 2. Validaciones Ejecutadas

1. **Análisis estático:**
   - `flutter analyze` → **`No issues found!`** (`3.4s`).
2. **Pruebas unitarias, integración y widget (`flutter test`):**
   - **`37/37 PASS`** (`auth_and_session_test.dart`, `env_config_test.dart`, `notifications_fcm_test.dart`, `router_and_fcm_navigation_test.dart`, `rides_realtime_and_resync_test.dart`).
   - Cubre los 16 escenarios del diseño: carga inicial, `INSERT`/`UPDATE`, reasignación hacia/fuera del driver (`RT-F02-02` vía FCM), cancelación, finalización, cambio de estado/recargo, pérdida/recuperación de conexión, fallback polling `45s`, `AppLifecycleState.resumed` con throttle `2s`, `restoreSession`, `tokenRefreshed` sin duplicar canal, `signOut` con limpieza inmediata, cambio de identidad sin fugas y coalescing/anti-stale.
3. **Compilación APK Debug (Staging):**
   - `flutter build apk --debug` (`JAT_ENV=staging`, `SUPABASE_URL=https://sfasatzcowqwrtgsbagh.supabase.co`, `BFF_BASE_URL=http://10.0.2.2:3100`) → **`PASS`** (`26.4s`, `build\app\outputs\flutter-apk\app-debug.apk`).
4. **Verificación en vivo en `emulator-5554` (solo lectura contra Staging, sin crear carreras):**
   - `adb install -r` → `Success`.
   - Arranque autenticado (`Lionel Messi`, `DRIVER`):
     - `[JAT-RT] Suscribiendo canal Realtime driver-rides:d696443d-81e6-4063-a6e6-8965aca79e74 sobre public.rides...`
     - `[JAT-RT] Resync (initial) OK: 0 carreras activas.`
     - `[JAT-RT] Canal Realtime SUBSCRIBED (driver-rides:d696443d-81e6-4063-a6e6-8965aca79e74).`
     - `[JAT-RT] Resync (realtime_subscribed) OK: 0 carreras activas.`
     - UI (`uiautomator`): `Lionel Messi`, `En vivo`, `Mis Carreras Asignadas`, `Sin carreras asignadas` (`True`).
     - Regresión BLOQUE 3 FCM: `[JAT-FCM] Registro FCM en BFF completado (200 OK).`
   - Transición background → foreground (`KEYCODE_HOME` + `am start`):
     - `[JAT-RT] Resync (app_resumed) OK: 0 carreras activas.`
     - `[JAT-RT] Canal Realtime SUBSCRIBED (driver-rides:d696443d-81e6-4063-a6e6-8965aca79e74).` (sin duplicación de canales).

---

## 3. Problemas Encontrados y Soluciones

- **Deadlock en `testWidgets` por `Future.delayed(Duration.zero)` dentro de `FakeAsync`:** Se resolvió ejecutando las operaciones asíncronas de Riverpod mediante `tester.runAsync(...)` seguido de `tester.pump()`.
- **Restricción de Staging sin mutación de carreras:** Al no crear ni reasignar carreras reales en Staging durante esta sesión, los escenarios E2E en vivo con mutación de carreras (asignación en vivo, `RT-F02-02` offline, cancelación y cambio entre 2 cuentas en `emulator-5554`) quedan validados por pruebas unitarias/integración (`37/37`) y **pendientes de ejecución E2E controlada en vivo** para emitir el cierre `CLOSED PASS`.

---

## 4. Restricciones Verificadas

- `apps/jat-app`, `apps/jat-demo`, migraciones SQL, Supabase Producción/Staging, Firebase y Vercel: **intactos (`0` cambios)**.
- `0` dependencias nuevas en `pubspec.yaml`.
- `0` secretos o tokens expuestos en logs o documentación.
- `0` commits ni push realizados.
