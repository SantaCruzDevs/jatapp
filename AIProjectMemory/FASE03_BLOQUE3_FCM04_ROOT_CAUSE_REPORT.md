# FASE03_BLOQUE3_FCM04_ROOT_CAUSE_REPORT.md
## Análisis de Causa Raíz — `FCM-04` (`Tap / Initial Message`, `FASE 03 — BLOQUE 3`)

- **Fecha:** `2026-12-18`
- **Baseline Git:** `staging` @ `730145024b192d4bbbfb7b2302a4b662de8b5731`
- **Estado del bloque:** `IMPLEMENTED — STATIC/UNIT/BUILD PASS — LIVE E2E FCM PENDING` *(no cerrado; no avanzar a BLOQUE 4)*
- **Modalidad:** `READ-ONLY — ROOT CAUSE ANALYSIS` (sin cambios de código, dependencias, Supabase ni envíos FCM)

---

## 1. Flujo Esperado vs. Flujo Real Observado

### Flujo esperado (Tap desde `TERMINATED`)
1. Usuario toca notificación `FCM-03` (`ride_id = 00000000-0000-4000-8000-000000000103`).
2. Android lanza `MainActivity` con el `Intent` de FCM (`FlutterFirebaseMessagingPlugin.onAttachedToActivity` guarda `initialMessage`).
3. `NotificationController.initializePushListeners()` recupera `getInitialMessage()` y fija `pendingRideId = '00000000-0000-4000-8000-000000000103'`.
4. `AuthController.restoreSession()` restaura la sesión de `moto1@jat.com` (`AuthStatus.authenticated`).
5. `GoRouter` redirige `/splash` → `/rides/00000000-0000-4000-8000-000000000103`.
6. `RideDetailScreen` consume `pendingRideId`, consulta `public.rides` en Supabase (RLS) y muestra `"Carrera no encontrada o no asignada a tu cuenta."` (comportamiento seguro ante recurso sintético inexistente).

### Flujo real observado (`emulator-5554`)
1. `ActivityTaskManager` lanzó `bo.motojat.jat_driver/.MainActivity` (`10:08:11.885`, `realCallingUid=10199`) y `Displayed` (`10:08:16.620`).
2. `NotificationController.initializePushListeners()` completó (`10:08:14.893` → `10:08:17.406`), `restoreSession()` autenticó a Lionel Messi (`#1`, `DRIVER`) y registró token (`200 OK` a las `10:08:21.386`).
3. **Resultado visible:** la app terminó mostrando `DriverHomeScreen` (`/home`), **no** `RideDetailScreen` (`/rides/00000000-0000-4000-8000-000000000103`).

---

## 2. Archivos y Funciones Implicados

- `apps/jat-driver/lib/app/router.dart:11-57` (`appRouterProvider`, `GoRouter(initialLocation: '/splash', redirect: ...)`)
- `apps/jat-driver/lib/app/app.dart:15-33` (`JatDriverApp.initState()`, `ref.watch(appRouterProvider)`)
- `apps/jat-driver/lib/features/rides/presentation/ride_detail_screen.dart:18-26` (`RideDetailScreen.initState()`, `consumePendingRideId()`)
- `apps/jat-driver/lib/features/notifications/application/notification_controller.dart:118-138, 200-206, 288-295` (`initializePushListeners`, `consumePendingRideId`, `_handleOpenedMessage`)
- `apps/jat-driver/lib/main.dart:36-40` (`unawaited(initializePushListeners())` antes de `runApp()`)
- `apps/jat-driver/lib/features/notifications/data/firebase_push_gateway.dart:98-112` (`onMessageOpenedApp`, `getInitialMessage`)
- `firebase_messaging-17.2.0/.../FlutterFirebaseMessagingPlugin.java:141-156, 349-366` (`onAttachedToActivity`, `getInitialMessage`)

---

## 3. Causa Raíz Confirmada y Hallazgos Secundarios

### Causa Raíz Primaria (`CONFIRMADO`): Recreación destructiva de `GoRouter` en `appRouterProvider` (`router.dart:11-39`)
En `apps/jat-driver/lib/app/router.dart:11-18`:
```dart
final appRouterProvider = Provider<GoRouter>((ref) {
  final authState = ref.watch(authControllerProvider);
  final pendingRideId = ref.watch(
    notificationControllerProvider.select((s) => s.pendingRideId),
  );

  return GoRouter(
    initialLocation: '/splash',
    redirect: (context, state) { ... }
```
`appRouterProvider` utiliza `ref.watch(...)` para **crear una nueva instancia de `GoRouter` con `initialLocation: '/splash'`** cada vez que cambia `authState` o `pendingRideId` (en lugar de usar una única instancia de `GoRouter` con `refreshListenable`).

**Por qué destruye la navegación a `/rides/:rideId`:**
1. Cuando `pendingRideId` está establecido y `AuthStatus == authenticated`, `GoRouter` redirige a `/rides/$pendingRideId`.
2. Al montarse `RideDetailScreen`, su `initState()` (`ride_detail_screen.dart:21-23`) ejecuta `consumePendingRideId()`, cambiando `pendingRideId` a `null`.
3. Ese cambio en `pendingRideId` invalida `appRouterProvider`, que **destruye el `GoRouter` actual y crea uno nuevo con `initialLocation: '/splash'`**.
4. En el nuevo `GoRouter`, `redirect` evalúa `loc == '/splash'` con `AuthStatus == authenticated` y `pendingRideId == null`, redirigiendo inmediatamente a **`'/home'` (`DriverHomeScreen`)** y descartando `RideDetailScreen`.

### Impacto en `background` (`onMessageOpenedApp`) y `foreground` (tap local) (`CONFIRMADO`)
El mismo defecto en `appRouterProvider` afecta también a `onMessageOpenedApp` desde **background** y al tap sobre notificación local en **foreground**: en cuanto `RideDetailScreen` consume `pendingRideId`, `appRouterProvider` reconstruye `GoRouter(initialLocation: '/splash')` y devuelve al usuario a `/home`.

### Causas Secundarias / Riesgos de Carrera y Observabilidad (`CONFIRMADO`)
1. **Carrera potencial `main.dart` vs `onAttachedToActivity`:** `main.dart:36-40` invoca `initializePushListeners()` antes de `runApp()`. En `FlutterFirebaseMessagingPlugin.java:361-363`, si `mainActivity == null` cuando se ejecuta `getInitialMessage()`, el plugin retorna `null`. Invocar `initializePushListeners()` tras montar `JatDriverApp` (o después de `runApp()` en `initState` junto a `restoreSession()`) garantiza que `MainActivity` ya esté adjunta.
2. **Falta de observabilidad en tap/apertura:** `_handleOpenedMessage()` y `getInitialMessage()` en `NotificationController` no emiten logs `[JAT-FCM]`, impidiendo distinguir en Logcat si `getInitialMessage()` retornó mensaje o `null`.

---

## 4. Diferencias entre `TERMINATED` y `BACKGROUND`

| Aspecto | `TERMINATED` | `BACKGROUND` |
| :--- | :--- | :--- |
| Fuente del evento en plugin nativo | `onAttachedToActivity` (`shouldNotifyStream = false`) → `getInitialMessage()` | `onNewIntent` (`shouldNotifyStream = true`) → `Messaging#onMessageOpenedApp` |
| Estado de `AuthStatus` al abrir | Inicia en `initial` / `loading` (`/splash`) hasta completar `restoreSession()` | Ya está en `authenticated` (si la sesión sigue vigente) |
| Efecto del bug en `appRouterProvider` | `consumePendingRideId()` recrea `GoRouter('/splash')` → cae en `/home` | `consumePendingRideId()` recrea `GoRouter('/splash')` → cae en `/home` |

---

## 5. Corrección Técnica Propuesta (Sin Implementar)

1. **`app/router.dart`:**
   - Mantener **una única instancia** de `GoRouter` (`initialLocation: '/splash'`) usando `refreshListenable` (un `ChangeNotifier` que escuche cambios de `authControllerProvider` y `notificationControllerProvider.select((s) => s.pendingRideId)` sin recrear `GoRouter`), disponiendo el `GoRouter` y el `Listenable` en `ref.onDispose`.
   - En `redirect`:
     - Preservar `pendingRideId` mientras `AuthStatus` sea `initial`, `loading` o `mustChangePassword` (no limpiarlo durante `/splash`).
     - Cuando `AuthStatus == authenticated` y `pendingRideId != null`, si `loc != '/rides/$pendingRideId'`, redirigir a `'/rides/$pendingRideId'`.
     - Cuando `AuthStatus == authenticated` y `pendingRideId == null`: permitir tanto `'/home'` como `loc.startsWith('/rides/')` (así, cuando `RideDetailScreen` consuma `pendingRideId`, permanecerá en `/rides/:rideId` y nunca será expulsado a `/home`).
2. **`app/app.dart` y `main.dart`:**
   - Mover `initializePushListeners()` a `JatDriverApp.initState()` (junto con `restoreSession()`), asegurando que `MainActivity` esté adjunta antes de llamar `getInitialMessage()`.
3. **`NotificationController` (`notification_controller.dart`):**
   - Añadir logs `[JAT-FCM]` seguros en `getInitialMessage()` (resultado presente/nulo), `_handleOpenedMessage()` (`event_type`, `ride_id`, `event_key` sin tokens/PII) y `consumePendingRideId()`.
4. **Preservación de seguridad y contratos:**
   - Mantener `PersistentEventDeduplicator` separado de `_handleOpenedMessage()`.
   - Mantener `RideDetailScreen` consultando `public.rides` por `id` con RLS (`rides_select_policy`) como única fuente de verdad, mostrando `"Carrera no encontrada o no asignada a tu cuenta."` ante UUID inexistente o ajeno.

---

## 6. Riesgos de Regresión y Pruebas Necesarias

- **Riesgos:** bucles de redirección entre `/splash`, `/login`, `/must-change-password`, `/home` y `/rides/:rideId`; pérdida de deep-link si el usuario debe pasar primero por `/must-change-password` (se preserva `pendingRideId` hasta alcanzar `authenticated`).
- **Pruebas unitarias/widget requeridas tras corregir:**
  1. Test de `GoRouter` (`appRouterProvider`): `AuthStatus.initial` → `authenticated` con `pendingRideId` navega a `/rides/:rideId` y **permanece** en `/rides/:rideId` después de `consumePendingRideId()`.
  2. Test de `GoRouter`: `authenticated` con `pendingRideId` desde `/home` (simulando `onMessageOpenedApp` en background) navega a `/rides/:rideId` y no vuelve a `/home` al consumir.
  3. Test de `GoRouter`: `mustChangePassword` conserva `pendingRideId` sin permitir `/rides/:rideId` hasta completar cambio de contraseña.
- **Pruebas E2E requeridas en `emulator-5554`:**
  - Repetir `FCM-03` + tap (`TERMINATED` → `getInitialMessage()` → `/rides/00000000-0000-4000-8000-000000000103` mostrando `"Carrera no encontrada o no asignada a tu cuenta."`), y validar tap desde `BACKGROUND` (`onMessageOpenedApp`) y `FOREGROUND` (notificación local).

---

## 7. Resolución Implementada (`2026-12-18`)

- **Estado del bloque:** **`IMPLEMENTED — LIVE E2E PENDING`** *(no se declara `FCM-04 PASS` ni `CLOSED — PASS` hasta revalidar en `emulator-5554`).*
- **Cambios realizados (`apps/jat-driver/`):**
  - [router.dart](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-driver/lib/app/router.dart): `appRouterProvider` mantiene una única instancia `GoRouter` mediante `_RouterRefreshNotifier` (`refreshListenable`) escuchando `authControllerProvider` y `pendingRideId`; `redirect` preserva `pendingRideId` durante `/splash` y `mustChangePassword`, redirige a `/rides/$pendingRideId` al autenticar y mantiene activa cualquier ruta `/rides/:rideId` tras consumir `pendingRideId`.
  - [main.dart](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-driver/lib/main.dart) y [app.dart](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-driver/lib/app/app.dart): `initializePushListeners()` movido a `JatDriverApp.initState()` (junto a `restoreSession()`) para garantizar `MainActivity` adjunta antes de `getInitialMessage()`.
  - [notification_controller.dart](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-driver/lib/features/notifications/application/notification_controller.dart) y [ride_detail_screen.dart](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-driver/lib/features/rides/presentation/ride_detail_screen.dart): instrumentación `[JAT-FCM]` en `getInitialMessage()`, `onMessageOpenedApp`, `_handleOpenedMessage()`, `consumePendingRideId()`, redirección `GoRouter` y montaje de `RideDetailScreen` (sin tokens/PII).
  - [router_and_fcm_navigation_test.dart](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-driver/test/router_and_fcm_navigation_test.dart): widget/unit test cubriendo estabilidad de `GoRouter`, preservación en `/splash` y `mustChangePassword`, consumo sin destrucción de ruta, `getInitialMessage()`, `onMessageOpenedApp`, deduplicación y UUID inexistente controlado.
- **Resultados locales:** `flutter analyze` (`0` issues), `flutter test` (`32/32 PASS`), `flutter build apk --debug` (`PASS`, `20.7s`, sin instalar). Pendiente revalidación E2E en `emulator-5554`.

---

## 8. Revalidación E2E en Vivo — `FCM-04A` y `FCM-04B` (`2026-12-18`) — **`PASS`**

- **`FCM-04A` (Background → `onMessageOpenedApp` → `/rides/:rideId`):** **`PASS`**
  - `ride_id`: `9cb56e75-7fec-4b3e-8859-938ff3638d52` · `event_key`: `qa_fcm_04a_a441282c-3062-4882-8c6d-48158135be87`
  - Firebase `Message ID`: `projects/motojat-staging/messages/0:1797604251473469%ea557519ea557519`
  - Logs `[JAT-FCM]`: `onMessageOpenedApp` → `_handleOpenedMessage()` → `GoRouter: /home -> /rides/9cb56e75-...` → `RideDetailScreen montado` → `pendingRideId consumido`. Permaneció en `Detalle de Carrera` mostrando `"Carrera no encontrada o no asignada a tu cuenta."`.
- **`FCM-04B` (Terminated → `getInitialMessage()` → `/rides/:rideId`):** **`PASS`**
  - `ride_id`: `53f48961-ce89-4ba2-bee4-171913d9f6cd` · `event_key`: `qa_fcm_04b_18f4244b-63aa-442c-b187-b09ddd99b588`
  - Firebase `Message ID`: `projects/motojat-staging/messages/0:1797605288695705%ea557519ea557519`
  - Logs `[JAT-FCM]`: `Invocando getInitialMessage()...` → `mensaje presente` → `_handleOpenedMessage()` → `pendingRideId asignado` → `GoRouter: /splash -> /rides/53f48961-...` → `RideDetailScreen montado` → `pendingRideId consumido` → `Registro FCM en BFF completado (200 OK)`. Permaneció en `Detalle de Carrera` mostrando `"Carrera no encontrada o no asignada a tu cuenta."` (confirmado con captura y `uiautomator`).
- **Pendiente para cerrar BLOQUE 3:** `FCM-05` (deduplicación persistente `event_key` en vivo).
