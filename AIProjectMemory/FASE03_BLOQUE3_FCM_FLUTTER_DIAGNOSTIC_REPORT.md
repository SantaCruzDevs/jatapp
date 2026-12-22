# FASE03_BLOQUE3_FCM_FLUTTER_DIAGNOSTIC_REPORT.md
## Auditoría Técnica y Diagnóstico FCM — `apps/jat-driver` (`FASE 03 — BLOQUE 3`)

- **Fecha:** `2026-12-18`
- **Baseline Git:** `staging` @ `730145024b192d4bbbfb7b2302a4b662de8b5731`
- **Estado actual del bloque:** `IMPLEMENTED — UNIT/ANALYZE/APK/FIREBASE_INIT PASS — LIVE E2E FCM PENDING` *(no se declara `CLOSED — PASS`)*
- **Modalidad:** Auditoría técnica estrictamente `READ-ONLY` (sin cambios de código, Gradle, Manifest, Firebase, Supabase ni ejecución de endpoints).

---

## 1. Resumen Ejecutivo

La ausencia de generación de token FCM y de registro en `/api/mobile/device-tokens` se explica por **tres causas raíz confirmadas**:

1. **Incompatibilidad de API en `firebase_messaging: 17.2.0` (`CONFIRMADO` — CRÍTICA):** `FirebasePushGateway.getToken()` (`firebase_push_gateway.dart:90-94`) invoca `_fcm.register()` y retorna `null`, y `onTokenRefresh` (`L97`) escucha `_fcm.onRegistered`. Según el código fuente oficial de `firebase_messaging-17.2.0/lib/src/messaging.dart:183-198`, en Android `register()`/`onRegistered` corresponden al registro por **Firebase Installation ID (FID)** —que viene **deshabilitado por defecto** en Android salvo que se declare `firebase_messaging_installation_id_enabled=true` en `AndroidManifest.xml`, y además emite un **FID**, no el **FCM registration token** clásico que espera `firebase-admin` (`fcm-dispatcher.ts:127`). En consecuencia, `FirebaseMessaging.instance.getToken()` nunca se ejecuta en runtime.
2. **Arranque previo sin `--dart-define` obligatorios (`CONFIRMADO` — CRÍTICA):** El error de `To Send(2).txt` (`FormatException: Faltan variables --dart-define: SUPABASE_URL y SUPABASE_ANON_KEY son obligatorias` en `env_config.dart:57`, `main.dart:19`) aborta `main()` antes de `runApp()`, impidiendo alcanzar `AuthStatus.authenticated` y ejecutar `NotificationController.syncForAuthenticatedSession()`. Asimismo, `BFF_BASE_URL` vacío en `--dart-define` falla en tiempo de registro (`bff_device_token_registrar.dart:21-25`).
3. **Ausencia de observabilidad (`CONFIRMADO` — ALTA):** `NotificationController` captura errores únicamente en `state.lastError` (`notification_controller.dart:109, 170, 219`) sin emitir `debugPrint`/`developer.log`, por lo que los fallos de `_fcm.register()` o de `BFF_BASE_URL` no dejan rastro en Logcat.

---

## 2. Estado de Configuración Flutter (`EnvConfig` y `main.dart`)

- **Archivo:** `apps/jat-driver/lib/core/config/env_config.dart:29-95` y `apps/jat-driver/lib/main.dart:11-45`.
- **Variables `--dart-define`:**
  - `JAT_ENV` (opcional, default `'staging'`).
  - `SUPABASE_URL` (obligatoria, HTTPS fuera de `local`, bloqueo estricto contra `kttrzfwgccsukwkgogox` en builds `staging`/`local`).
  - `SUPABASE_ANON_KEY` (obligatoria).
  - `BFF_BASE_URL` (opcional en `EnvConfig` con default `''`, **obligatoria en runtime** para `BffDeviceTokenRegistrar`).
- **Diferencia entre APK compilado y `flutter run`:** `flutter build apk --debug --dart-define=...` embebe las constantes en el binario; ejecutar `flutter run` sin `--dart-define` reemplaza el binario en `emulator-5554` con cadenas vacías, disparando la `FormatException` de `env_config.dart:57` en `main.dart:19`.

---

## 3. Estado de Inicialización Firebase

- **Evidencia nativa (`CONFIRMADO`):** `FirebaseInitProvider: FirebaseApp initialization successful` confirma que el archivo `apps/jat-driver/android/app/google-services.json` (`motojat-staging`, package `bo.motojat.jat_driver`) y `com.google.gms.google-services: 4.4.2` inicializan correctamente **Firebase Core** en Android.
- **Implicación real:** Firebase Core inicializado **NO** garantiza que `FirebaseMessaging` en Dart esté obteniendo tokens. `FirebasePushGateway.initialize()` (`firebase_push_gateway.dart:35-72`) inicializa `Firebase.apps` y el canal `jat_driver_rides_channel`, pero la obtención de token depende de `syncForAuthenticatedSession()` → `_gateway.getToken()`.

---

## 4. Análisis de Obtención del Token FCM

Respuestas expresas sobre el código auditado:

1. **¿Se invoca realmente `getToken()`?** **No.** `FirebasePushGateway.getToken()` (`firebase_push_gateway.dart:90-94`) llama a `await _fcm.register(); return null;` (API FID), no a `_fcm.getToken()`.
2. **¿En qué método?** En `NotificationController.syncForAuthenticatedSession()` (`notification_controller.dart:157`) vía `_gateway.getToken()`, y en `_handleTokenRefresh()` vía `_gateway.onTokenRefresh` (que apunta a `_fcm.onRegistered`).
3. **¿En qué momento del ciclo de vida?** Únicamente tras completarse autenticación efectiva (`AuthController.restoreSession`, `signIn`, `completeForcedPasswordChange` o `_handleSessionEvent(tokenRefreshed)`).
4. **¿Antes o después de autenticar al DRIVER?** **Después** de autenticar al `DRIVER` (`auth_controller.dart:76-82, 106-112`).
5. **¿Existe alguna condición que impida su ejecución?** Sí:
   - Arranque sin `--dart-define` (`FormatException` antes de `runApp()`).
   - Sesión no autenticada o en `mustChangePassword == true` (`notification_controller.dart:128-133`).
   - Falla de `_fcm.register()` en Android porque `firebase_messaging_installation_id_enabled` está desactivado por defecto (`firebase_messaging-17.2.0/lib/src/messaging.dart:188-198`).
6. **¿Qué sucede si `getToken()` devuelve `null` o lanza excepción?** Si devuelve `null`, `syncForAuthenticatedSession` omite el registro (`L159`). Si lanza excepción, el `catch (e)` de `L168-172` la guarda en `state.lastError` silenciosamente sin log ni notificación.
7. **¿Existe algún mecanismo de reintento?** **No** (más allá del stream `onTokenRefresh` / `onRegistered`, que tampoco emite tokens FCM clásicos bajo el diseño actual).

---

## 5. Análisis de `NotificationController`

- **Inicialización (`main.dart:36-40`):** `initializePushListeners()` se lanza con `unawaited(...)` al arranque para capturar `getInitialMessage()` y adjuntar listeners.
- **Exclusión de `mustChangePassword`:** Correcta (`notification_controller.dart:128-133`, no registra dispositivo mientras deba cambiar contraseña).
- **Desactivación en `signOut()`:** Correcta en orden (`auth_controller.dart:123-128`), ejecuta `deactivateOnSignOut(accessToken: accessToken)` **antes** de `_gateway.signOut()` y `_storage.clearAll()`, con timeout de `6s` y `try/catch` para no bloquear logout sin red.
- **Bloqueo principal:** La dependencia sobre `_gateway.getToken()` (`_fcm.register()`) y `onTokenRefresh` (`_fcm.onRegistered`) impide que `_registerTokenIfAllowed()` llegue a invocar a `DeviceTokenRegistrar`.

---

## 6. Análisis del Registro en Backend (`BffDeviceTokenRegistrar`)

- **Archivo:** `apps/jat-driver/lib/features/notifications/data/bff_device_token_registrar.dart:11-85`.
- **Contrato HTTP:** `POST` y `DELETE ${env.bffBaseUrl}/api/mobile/device-tokens` con `Authorization: Bearer $accessToken`, `Content-Type: application/json`, `platform: 'android'`, timeout `6s`.
- **Manejo de errores:** `401` → `SessionRevokedException`; otros no-2xx → `NetworkOrServerException`.
- **Dependencia de entorno:** Si `BFF_BASE_URL` está vacío (`env_config.dart:53`), `_endpointUri()` (`bff_device_token_registrar.dart:21-25`) lanza `NetworkOrServerException`.

---

## 7. Evidencias Concretas con Rutas y Líneas

- `apps/jat-driver/lib/core/config/env_config.dart:52-60`: validación obligatoria de `SUPABASE_URL`/`SUPABASE_ANON_KEY` y default vacío de `BFF_BASE_URL`.
- `apps/jat-driver/lib/main.dart:14-40`: `EnvConfig.fromDartDefines()` y `initializePushListeners()`.
- `apps/jat-driver/lib/features/notifications/data/firebase_push_gateway.dart:90-98`: uso de `_fcm.register()` + `return null` y `_fcm.onRegistered`.
- `PubCache firebase_messaging-17.2.0/lib/src/messaging.dart:183-258`: `register()`/`onRegistered` usan FID (desactivado por defecto en Android) y `getToken()`/`onTokenRefresh` son el API de FCM token.
- `apps/jat-driver/android/app/src/main/AndroidManifest.xml:1-45`: sin `firebase_messaging_installation_id_enabled` (correcto para usar FCM token clásico).
- `apps/jat-driver/lib/features/notifications/application/notification_controller.dart:108-110, 127-172, 207-221`: captura silenciosa en `state.lastError` sin logs.
- `apps/jat-driver/lib/features/auth/application/auth_controller.dart:76-82, 106-112, 122-131`: disparo post-auth y `deactivateOnSignOut` pre-`signOut`.
- `apps/jat-driver/lib/features/notifications/data/bff_device_token_registrar.dart:20-84`: construcción de petición BFF y timeout `6s`.

---

## 8. Causa Raíz Identificada / Hipótesis

- **Causa raíz primaria (`CONFIRMADO`):** `FirebasePushGateway` sustituyó `FirebaseMessaging.instance.getToken()` / `onTokenRefresh` por `_fcm.register()` / `_fcm.onRegistered` (para eliminar advertencias `@Deprecated` de `firebase_messaging 17.2.0`), lo cual en Android apunta al flujo FID deshabilitado por defecto y nunca genera ni emite un FCM registration token.
- **Causa secundaria en ejecución previa (`CONFIRMADO`):** Ejecución previa en emulador sin `--dart-define` (`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `BFF_BASE_URL`), abortando en `env_config.dart:57`.
- **Causa agravante (`CONFIRMADO`):** Ausencia de logs seguros en `NotificationController` y `FirebasePushGateway`, ocultando excepciones en `state.lastError`.

---

## 9. Matriz de Hallazgos

| ID | Clasificación | Severidad | Ubicación | Descripción |
| :--- | :---: | :---: | :--- | :--- |
| **DIAG-01** | **CONFIRMADO** | **Crítica** | `firebase_push_gateway.dart:90-98` | Usa `_fcm.register()` (`return null`) y `_fcm.onRegistered` (FID desactivado en Android) en lugar de `_fcm.getToken()` y `_fcm.onTokenRefresh` (FCM token). |
| **DIAG-02** | **CONFIRMADO** | **Crítica** | `env_config.dart:56-60`, `main.dart:19` | Arranque sin `--dart-define` aborta `main()` con `FormatException` antes de autenticar y registrar FCM. |
| **DIAG-03** | **CONFIRMADO** | **Alta** | `notification_controller.dart:109, 170, 219` | Errores de permisos, token y BFF se guardan solo en `state.lastError` sin `debugPrint`/`developer.log`. |
| **DIAG-04** | **CONFIRMADO** | **Media** | `env_config.dart:52-54`, `bff_device_token_registrar.dart:21-25` | `BFF_BASE_URL` vacío permite arrancar la app, pero aborta silenciosamente el registro `/api/mobile/device-tokens`. |
| **DIAG-05** | **NO VERIFICADO** | **Media** | Emulador `emulator-5554` / Play Services | Recepción real de FCM push y registro HTTP vivo contra BFF `:3100` / Preview (pendiente corregir `DIAG-01` + ejecutar con `--dart-define` y BFF activo). |
| **DIAG-06** | **DESCARTADO** | **N/A** | `google-services.json`, Gradle, `AndroidManifest.xml` | Inicialización nativa de Firebase Core (`FirebaseInitProvider: FirebaseApp initialization successful`) descartada como causa raíz. |

---

## 10. Plan de Corrección Recomendado (Sin Implementar)

1. **En `FirebasePushGateway` (`firebase_push_gateway.dart:90-98`):** restaurar `getToken()` → `_fcm.getToken()` y `onTokenRefresh` → `_fcm.onTokenRefresh` (ignorando el `@Deprecated` de `17.2.0` con `// ignore: deprecated_member_use` debidamente justificado, ya que `register()`/`onRegistered` usan FID y no token FCM clásico para `firebase-admin`).
2. **Observabilidad segura (`NotificationController` y `FirebasePushGateway`):** añadir logs estructurados (vía `debugPrint` / `developer.log` con prefijo `[JAT-FCM]`) para los hitos:
   - Firebase Messaging inicializado.
   - Resultado de permiso `POST_NOTIFICATIONS` (`granted=true/false`).
   - Solicitud de token iniciada y token obtenido **únicamente con longitud y huella parcial** (p. ej. `len=..., prefix=...`, **nunca** el token completo).
   - Inicio de registro HTTP, éxito `200`, rechazo (`401`/`403`/`4xx`) o error de conectividad/timeout (`BFF_BASE_URL` sin exponer Bearer).
3. **Reintento controlado (opcional):** si `getToken()` falla por red transitoria o retorna `null` en arranque inicial, permitir un reintento acotado (o botón/trigger en `DriverHomeScreen` al reanudar app) sin bloquear login.

---

## 11. Procedimiento de Pruebas Controladas (Post-Autorización de Fix)

1. Aplicar corrección de `DIAG-01` + observabilidad `DIAG-03` y correr `flutter analyze` + `flutter test`.
2. Levantar BFF local en `:3100` conectado exclusivamente a Supabase Staging (`sfasatzcowqwrtgsbagh`).
3. Ejecutar Flutter en `emulator-5554` con `--dart-define` completos (ver comando en el cierre).
4. Iniciar sesión con cuenta `DRIVER` QA autorizada (`mustChangePassword == false`).
5. Verificar en Logcat `[JAT-FCM]` obtención de token (solo longitud/prefijo), `POST /api/mobile/device-tokens` `200` y fila activa en `user_device_tokens`.
6. Probar `signOut()` y confirmar `DELETE /api/mobile/device-tokens` (`is_active = false`), seguido de limpieza de registros QA en Staging.

---

## 12. Criterios para Considerar Validado el Registro FCM

1. `flutter analyze` (`0` issues) y `flutter test` (`100% PASS`).
2. Logs `[JAT-FCM]` en `emulator-5554` mostrando: permiso resuelto, token obtenido (solo huella/longitud), `POST /api/mobile/device-tokens` `200` y `DELETE` `200` en `signOut()`.
3. Verificación en Supabase Staging (`user_device_tokens`) de fila activa vinculada al `profile_id` del `DRIVER` QA tras login y desactivación (`is_active = false`) tras logout.
4. Pruebas foreground, background y terminated con navegación a `/rides/:rideId` ejecutadas y limpias.

---

## 13. Resolución Implementada (`DIAG-01` y `DIAG-03` — `2026-12-18`)

- **Estado del bloque:** **`IMPLEMENTED — STATIC/UNIT/BUILD PASS — LIVE E2E FCM PENDING`** *(no se declara `CLOSED — PASS` hasta demostrar en emulador la obtención del FCM Registration Token y su registro real en Supabase Staging vía BFF).*
- **Causa corregida (`DIAG-01`):** `FirebasePushGateway` (`firebase_push_gateway.dart`) reemplazó `_fcm.register()` / `_fcm.onRegistered` (flujo FID deshabilitado en Android) por `_fcm.getToken()` / `_fcm.onTokenRefresh` (FCM Registration Token clásico compatible con `firebase-admin`), con anotación `// ignore: deprecated_member_use` justificada técnicamente para `firebase_messaging 17.2.0`.
- **Observabilidad y resiliencia (`DIAG-03`):**
  - Instrumentación `[JAT-FCM]` (solo en modo no-release vía `kReleaseMode` o logger inyectable en pruebas) en `FirebasePushGateway`, `BffDeviceTokenRegistrar` y `NotificationController` cubriendo inicialización, permisos, solicitud/obtención/nulo/error de token (únicamente presencia y longitud, nunca token completo ni credenciales), inicio/resultado/error/timeout HTTP del BFF, `onTokenRefresh` y desactivación en `signOut()`.
  - Reintento acotado (máximo 2 intentos) para `getToken()` ante `null`/error transitorio y para `registerAndroidToken()` ante `TimeoutException`/conectividad (sin reintentar `SessionRevokedException` `401`, sin duplicar registros idénticos en la misma sesión, sin bloquear login/UI/logout).
- **Archivos modificados:**
  - `apps/jat-driver/lib/features/notifications/data/firebase_push_gateway.dart`
  - `apps/jat-driver/lib/features/notifications/data/bff_device_token_registrar.dart`
  - `apps/jat-driver/lib/features/notifications/application/notification_controller.dart`
  - `apps/jat-driver/test/notifications_fcm_test.dart`
- **Pruebas y resultados:**
  - `flutter analyze`: **`PASS`** (`No issues found!`).
  - `flutter test`: **`PASS`** (`31/31` pruebas pasando, incluyendo token válido, `null`, error en `getToken()`, `onTokenRefresh`, HTTP `401`/`403`, `TimeoutException`, logout ante fallo de red, deduplicación, `pendingRideId` y ausencia de exposición de tokens en logs).
  - `flutter build apk --debug` (`JAT_ENV=staging`, `sfasatzcowqwrtgsbagh.supabase.co`, `BFF_BASE_URL=http://10.0.2.2:3100`): **`PASS`** (`29.7s`, sin instalar ni iniciar E2E).
- **Limitaciones pendientes y riesgos residuales:**
  - Pendiente ejecución en vivo en `emulator-5554` con BFF `:3100` (Staging) y cuenta `DRIVER` QA para confirmar obtención real de FCM Registration Token en Play Services API 37, registro `200` en `user_device_tokens`, `DELETE` en logout y entrega foreground/background/terminated.
