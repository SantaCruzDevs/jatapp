# FASE03_BLOQUE3_FCM_FLUTTER_DISCOVERY_REPORT.md
## Auditoría Diferencial y Diseño — `FASE 03 — BLOQUE 3: FCM FLUTTER / ANDROID DRIVER`

- **Fecha:** `2026-12-18`
- **Baseline Git:** `staging` @ `730145024b192d4bbbfb7b2302a4b662de8b5731`
- **Prerrequisitos cerrados:** `FASE 03 BLOQUE 1` (`CLOSED — PASS`) · `FASE 03 BLOQUE 2` (`CLOSED — PASS`, Staging `83/83`, Preview E2E `ExitCode=0`, bypass revocado)
- **Modalidad:** `DISCOVERY` + `AUDITORÍA DIFERENCIAL` + `IMPACT` + `DESIGN` (`READ-ONLY` sobre código; sin cambios en `apps/jat-driver`, `apps/jat-app`, Supabase, Firebase, Vercel ni `apps/jat-demo`)
- **Alcance preservado:** Respeta `D-055`, `D-056` y `D-060`. Sin ofertas/aceptación/rechazo de carreras, sin mapas/GPS y sin incluir `DRIVER SELF-REGISTRATION & ONBOARDING` (registrado en [ROADMAP.md](ROADMAP.md) posterior a BLOQUE 5).

---

## 1. Estado Real de Firebase Messaging en Flutter (`apps/jat-driver`)

- **SDK y dependencias (`pubspec.yaml`):** Flutter SDK `^3.14.3` con `supabase_flutter: ^2.18.5`, `flutter_secure_storage: ^11.2.0`, `flutter_riverpod: ^3.5.0`, `go_router: ^18.2.1`, `http: ^1.7.0`. **No existen** `firebase_core`, `firebase_messaging` ni `flutter_local_notifications`.
- **Configuración Android (`android/`):**
  - `applicationId`: `bo.motojat.jat_driver` (`android/app/build.gradle.kts:19`), `AGP 9.3.1`, Kotlin `2.4.20`.
  - **Ausente** `android/app/google-services.json` en el repositorio (el archivo Staging `motojat-staging` permanece fuera del repo).
  - **Ausentes** el plugin `com.google.gms.google-services` en `settings.gradle.kts` / `app/build.gradle.kts`, el permiso `POST_NOTIFICATIONS` (obligatorio en Android 13+ / API 33..37) y el canal de notificaciones por defecto en `AndroidManifest.xml`.
- **Código Dart (`lib/`):** Existen contratos y cliente HTTP base de BLOQUE 2 (`fcm_contract.dart` y `bff_device_token_registrar.dart`), pero **no están cableados** a `main.dart`, `AuthController`, `router.dart` ni a ningún SDK de Firebase.

---

## 2. Inventario de Componentes Existentes (`apps/jat-driver`)

| Archivo | Rol actual | Estado para BLOQUE 3 |
| :--- | :--- | :--- |
| `lib/features/notifications/domain/fcm_contract.dart` | Define `DriverPushEventType`, `DriverPushSignal`, `DeviceTokenRegistrar` y `PersistentEventDeduplicator` (`maxEntries = 100`, clave `'jat_driver.fcm.seen_events.v1'`). | Reutilizable; falta parser `fromFcmData(...)` para `SNAKE_CASE` del backend. |
| `lib/features/notifications/data/bff_device_token_registrar.dart` | Implementa `POST` y `DELETE /api/mobile/device-tokens` con `Authorization: Bearer <access_token>` y `platform: 'android'`. | Reutilizable; agregar `.timeout(...)` en llamadas HTTP para no bloquear `signOut()`. |
| `lib/features/auth/application/auth_controller.dart` | Gestiona `AuthStatus` (`initial`, `loading`, `unauthenticated`, `mustChangePassword`, `authenticated`) y refresh de tokens. | Requiere hooks post-autenticación (registro FCM) y pre-`signOut` (desactivación FCM). |
| `lib/core/storage/secure_session_storage.dart` | `FlutterSecureKeyValueStore` (`SecureKeyValueStore`) y `SecureSessionStorage`. | Reutilizable para persistir `last_registered_fcm_token` y `PersistentEventDeduplicator`. |
| `lib/app/router.dart` | `GoRouter` con rutas `/splash`, `/login`, `/must-change-password`, `/home`. | Requiere ruta destino de notificación (`/rides/:rideId` o enlace diferido tras `/splash`). |
| `lib/features/home/presentation/driver_home_screen.dart` | Pantalla base autenticada (`D-056`). | Sin banners/listeners de eventos FCM ni navegación a detalle de carrera. |

---

## 3. Matriz Implementado / Pendiente

| Capacidad | Estado | Brecha / Trabajo requerido |
| :--- | :---: | :--- |
| Contrato `DeviceTokenRegistrar` + `BffDeviceTokenRegistrar` | **Implementado (parcial)** | Agregar timeout HTTP y provider Riverpod. |
| `PersistentEventDeduplicator` (`event_key`) | **Implementado (sin cablear)** | Integrar en flujo foreground/alerta sin bloquear tap de navegación. |
| `google-services.json` + plugin Gradle `google-services` | **Pendiente** | Configurar `bo.motojat.jat_driver` (`motojat-staging`) sin subir secretos si aplica política `.gitignore`. |
| `POST_NOTIFICATIONS` + canal Android + `requestPermission()` | **Pendiente** | Declarar en `AndroidManifest.xml`, crear canal `NotificationChannel` y solicitar en runtime (API 33+). |
| Inicialización `Firebase.initializeApp()` + background handler | **Pendiente** | Top-level `@pragma('vm:entry-point')` en `main.dart` / servicio dedicado. |
| Obtención, persistencia y `onTokenRefresh` de FCM token | **Pendiente** | Obtener `getToken()`, registrar en login/restore y escuchar `onTokenRefresh`. |
| Desactivación de token en `signOut()` / revocación | **Pendiente** | Llamar `DELETE /api/mobile/device-tokens` **antes** de limpiar sesión/tokens locales. |
| Parser de payload backend (`RIDE_ASSIGNED`, etc.) | **Pendiente** | Mapear `event_type` `SNAKE_CASE` + `ride_id` + `event_key` a `DriverPushSignal`. |
| Recepción foreground, background y terminated | **Pendiente** | `onMessage`, `onMessageOpenedApp` y `getInitialMessage()`. |
| Navegación al detalle de carrera desde notificación | **Pendiente** | Preservar `pendingRideId` durante `/splash` → `authenticated` y abrir ruta de detalle/resumen. |

---

## 4. Contratos con Backend Existente (Verificados)

- **Registro / Revocación (`apps/jat-app/app/api/mobile/device-tokens/route.ts`):**
  - `POST /api/mobile/device-tokens`: requiere `Authorization: Bearer <access_token>` de usuario `DRIVER` activo (`requireActiveApiUser`, `401` si inválido/revocado, `403` si rol != `DRIVER`). Body JSON: `{ fcm_token (min 10), platform: 'android', device_id? }`. Respuesta `200 { success: true, data }`.
  - `DELETE /api/mobile/device-tokens`: requiere `Authorization: Bearer <access_token>` de usuario `DRIVER` activo. Body JSON: `{ fcm_token }`. Respuesta `200 { success: true, data: { deactivated: boolean } }`.
- **Payload FCM (`apps/jat-app/lib/services/fcm-dispatcher.ts`):**
  - `android.priority = 'high'`, `notification: { title, body }` genérico sin PII/NIT/montos/direcciones, y `data: Record<string, string>` con:
    - `event_key`: identificador único del evento.
    - `event_type`: `'RIDE_ASSIGNED' | 'RIDE_REASSIGNED_AWAY' | 'RIDE_CANCELLED' | 'SURCHARGE_RESOLVED'`.
    - Campos de `event.payload` stringificados (`ride_id`, `status`, etc.).
- **Fuente de verdad:** FCM es `at-least-once` e informativo; al recibir o abrir una notificación, Flutter debe consultar/resincronizar `public.rides` en Supabase (no mutar estado desde el payload FCM).

---

## 5. Riesgos Técnicos

1. **Orden de `signOut()` (`AuthController`):** si se ejecuta `_gateway.signOut()` o `_storage.clearAll()` antes de `deactivateToken()`, el `DELETE /api/mobile/device-tokens` perderá el `accessToken` válido y dejará el token activo en BD hasta que Firebase devuelva `UNREGISTERED`.
2. **Pérdida de deep-link en `terminated`:** `router.dart` redirige cualquier ruta a `/splash` mientras `AuthStatus` es `initial`/`loading` y luego fuerza `/home` al pasar a `authenticated`. Un `getInitialMessage()` debe almacenarse en un estado pendiente y consumirse una sola vez cuando `AuthStatus == authenticated`.
3. **Colisión de deduplicación entre isolate background y tap:** si el background handler marca `event_key` en `PersistentEventDeduplicator` y el tap (`onMessageOpenedApp`) consulta el mismo deduplicador antes de navegar, el tap ignoraría la navegación. Debe separarse deduplicación de *notificación/sonido local* de la *intención de navegación* del usuario.
4. **Permiso `POST_NOTIFICATIONS` denegado en Android 13+ (API 37):** un rechazo del usuario no debe bloquear login ni romper `AuthController`; el registro del token puede seguir best-effort con indicador de estado de permisos.
5. **Bloqueo de `signOut()` sin red:** `BffDeviceTokenRegistrar` carece de timeout; un timeout corto (p. ej. `5s`) y manejo best-effort evitan atrapar al conductor en sesión si pierde red al salir.
6. **Seguridad de credenciales:** `google-services.json` (solo cliente Android Staging `motojat-staging`) nunca debe incluir ni convivir con `motojat-staging-firebase-admin.json`.

---

## 6. Propuesta de Arquitectura (`apps/jat-driver`)

- **Capa Dominio (`features/notifications/domain/`):**
  - Extender `fcm_contract.dart` con `DriverPushSignal.tryFromMap(Map<String, dynamic>)` que mapee `RIDE_ASSIGNED`, `RIDE_REASSIGNED_AWAY`, `RIDE_CANCELLED`, `SURCHARGE_RESOLVED` y valide `event_key` / `ride_id`.
- **Capa Datos (`features/notifications/data/`):**
  - `BffDeviceTokenRegistrar` con timeout configurable (`5–8s`) y persistencia del último token registrado (`last_fcm_token`) en `SecureKeyValueStore`.
  - `FirebasePushGateway` (wrapper sobre `FirebaseMessaging` + `FlutterLocalNotificationsPlugin` para canal Android en foreground) + handler top-level en background.
- **Capa Aplicación (`features/notifications/application/`):**
  - `NotificationController` (`NotifierProvider`) que escucha cambios de `authControllerProvider`:
    - Al pasar a `authenticated` (no `mustChangePassword`): solicita permiso `POST_NOTIFICATIONS`, obtiene `fcmToken`, registra en `/api/mobile/device-tokens` y suscribe `onTokenRefresh`.
    - En `foreground` (`onMessage`): valida `DriverPushSignal`, deduplica por `event_key` vía `PersistentEventDeduplicator` y muestra alerta local + emite evento de resincronización.
    - Al abrir (`onMessageOpenedApp` / `getInitialMessage`): guarda `pendingRideId` en `PendingNavigationController` y navega en cuanto `AuthStatus == authenticated`.
  - `AuthController.signOut()`: ejecuta `deactivateToken` (best-effort con timeout) **antes** de `_gateway.signOut()` y `_storage.clearAll()`, limpiando `last_fcm_token`.
- **Enrutamiento (`app/router.dart`):**
  - Incorporar ruta `/rides/:rideId` (vista de detalle de carrera consultando `public.rides` o vista puente mínima de estado/detalle autorizada para `BLOQUE 3`) y soporte de redirección post-`/splash` cuando exista `pendingRideId`.

---

## 7. Plan de Implementación por Etapas (Pendiente Autorización)

1. **Etapa 1 — Configuración Android y dependencias:** incorporar `firebase_core`, `firebase_messaging`, `flutter_local_notifications`; configurar `google-services.json` Staging, Gradle plugin y `AndroidManifest.xml` (`POST_NOTIFICATIONS`, canal por defecto, `INTERNET`).
2. **Etapa 2 — Contratos, parser y ciclo de vida del token:** `DriverPushSignal.tryFromMap`, timeout en `BffDeviceTokenRegistrar`, `NotificationController` (`getToken`, `onTokenRefresh`, registro post-auth y desactivación pre-`signOut`).
3. **Etapa 3 — Recepción (foreground/background/terminated), deduplicación y navegación:** `onMessage` + canal local deduplicado por `event_key`, `onMessageOpenedApp` + `getInitialMessage` + ruta `/rides/:rideId` en `GoRouter`.
4. **Etapa 4 — Pruebas unitarias y QA E2E en emulador (`emulator-5554`) contra Staging/Preview.**

---

## 8. Matriz de Pruebas Android

| ID | Escenario | Resultado esperado |
| :--- | :--- | :--- |
| **FCM-M01** | Login `DRIVER` en Android 13+ (API 37) con permiso concedido | Solicita `POST_NOTIFICATIONS`, obtiene FCM token y `POST /api/mobile/device-tokens` responde `200`; fila activa en `user_device_tokens`. |
| **FCM-M02** | Permiso `POST_NOTIFICATIONS` denegado | No bloquea login ni operación de la app; estado degradado informado sin crash. |
| **FCM-M03** | `onTokenRefresh` con sesión activa | Re-registra automáticamente el nuevo token en `/api/mobile/device-tokens` con el `Bearer` vigente. |
| **FCM-M04** | `signOut()` con conectividad / sin conectividad | Con red: `DELETE /api/mobile/device-tokens` (`200`, `is_active=false`) antes de limpiar sesión; sin red: timeout controlado sin impedir logout. |
| **FCM-M05** | Recepción en **foreground** (`RIDE_ASSIGNED`) | Muestra notificación local una sola vez; reenvío con mismo `event_key` es suprimido por `PersistentEventDeduplicator`. |
| **FCM-M06** | Recepción en **background** y tap en notificación | Abre la app autenticada y navega al detalle de `ride_id` leyendo `public.rides`. |
| **FCM-M07** | Recepción en **terminated** y tap en notificación | `getInitialMessage()` + `restoreSession()` → `/splash` → navega a detalle de `ride_id` sin perder deep-link. |
| **FCM-M08** | Payload sin PII y evento `RIDE_CANCELLED` / `SURCHARGE_RESOLVED` | Parsea `event_type` y resincroniza estado real desde backend. |

---

## 9. Dependencias y Prerrequisitos

- `FASE 03 BLOQUE 1` y `BLOQUE 2` cerrados (`PASS`).
- Archivo Android de Firebase Staging (`D:\Secure\MotoJAT\Firebase\Staging\google-services.json` para `bo.motojat.jat_driver`) disponible localmente sin versionar secretos privados indebidos.
- Emulador Android API 37 (`emulator-5554`) con Google Play Services operativo para pruebas FCM reales.
- Autorización expresa del usuario para iniciar implementación de BLOQUE 3.

---

## 10. Criterios de Aceptación del BLOQUE 3

1. `flutter analyze` (`0` issues) y `flutter test` (`100% PASS`) incluyendo pruebas unitarias de `DriverPushSignal.tryFromMap`, deduplicación por `event_key`, `BffDeviceTokenRegistrar` y orden de desactivación en `signOut()`.
2. Registro y desactivación reales verificados desde `apps/jat-driver` en `emulator-5554` contra Supabase Staging y Vercel Preview / BFF autorizado.
3. Recepción verificada en **foreground**, **background** y **terminated**, con navegación al detalle de carrera (`ride_id`) y lectura desde backend como fuente de verdad.
4. Cero PII en payloads, cero exposición de `SUPABASE_SERVICE_ROLE_KEY` o Firebase Admin SDK en Flutter, y cumplimiento estricto de `D-055`, `D-056` y `D-060`.

---

## 11. Estado de Implementación y Pruebas BLOQUE 3 (`2026-12-18`)

- **Estado del bloque:** **`IMPLEMENTED — UNIT/ANALYZE/APK/FIREBASE_INIT PASS — LIVE E2E FCM PENDING`** *(no se declara `CLOSED — PASS` hasta completar la verificación E2E en vivo en emulador).*
- **Dependencias incorporadas (`pubspec.yaml`):** `firebase_core: ^5.3.0`, `firebase_messaging: ^17.2.0`, `flutter_local_notifications: ^23.2.0`.
- **Configuración Android:** `android/app/google-services.json` (`motojat-staging`, `bo.motojat.jat_driver`, excluido vía `.gitignore`), `com.google.gms.google-services` `4.4.2`, `compileSdk = 37`, `coreLibraryDesugaring` (`desugar_jdk_libs:2.1.4`), `POST_NOTIFICATIONS` + `INTERNET` + canal `jat_driver_rides_channel`.
- **Implementación Dart (`apps/jat-driver/lib/`):**
  - `DriverPushSignal.tryFromMap(...)` (`RIDE_ASSIGNED`, `RIDE_REASSIGNED_AWAY`, `RIDE_CANCELLED`, `SURCHARGE_RESOLVED`), `PushMessagingGateway`, `FirebasePushGateway` (handler background `@pragma('vm:entry-point')`, canal local Android, puente de tap en notificación local hacia navegación), `BffDeviceTokenRegistrar` (timeout `6s`), `NotificationController` (`syncForAuthenticatedSession` solo cuando `!mustChangePassword`, `onTokenRefresh`, `deactivateOnSignOut` previo a limpiar sesión sin bloquear logout ante error de red, deduplicación por `event_key` separada de `pendingRideId`), `AuthController` cableado, ruta `/rides/:rideId` y `RideDetailScreen` + `SupabaseRideDetailRepository` (consulta directa a `public.rides` con JWT `DRIVER` bajo RLS).
- **Resultados de verificación:**
  - `flutter analyze`: **`PASS`** (`No issues found!`).
  - `flutter test`: **`PASS`** (`28/28` en `auth_and_session_test.dart`, `env_config_test.dart` y `notifications_fcm_test.dart`).
  - `flutter build apk --debug` (`JAT_ENV=staging`, `sfasatzcowqwrtgsbagh.supabase.co`): **`PASS`** (`app-debug.apk` compilado en `62.5s`).
  - Emulador `emulator-5554` (`Android 17 API 37`): **`PASS`** en instalación (`Success`), arranque (`AppPid=5579`) e inicialización Firebase (`FirebaseInitProvider: FirebaseApp initialization successful`, `0` `FATAL EXCEPTION`).
  - Pruebas E2E en vivo en emulador (`FCM-M01..M08` contra `/api/mobile/device-tokens` y entrega real foreground/background/terminated con push Firebase Staging): **`BLOCKED`** (sin BFF `:3100` levantado, sin contraseña/sesión `DRIVER` en repo y sin bypass de Vercel Preview autorizado). No se enviaron notificaciones reales ni se crearon registros en Staging.
