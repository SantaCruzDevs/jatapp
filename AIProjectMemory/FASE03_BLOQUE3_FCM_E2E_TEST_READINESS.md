# FASE03_BLOQUE3_FCM_E2E_TEST_READINESS.md
## Preparación Técnica E2E — Recepción FCM en Android (`FASE 03 — BLOQUE 3`)

- **Fecha:** `2026-12-18`
- **Baseline Git:** `staging` @ `730145024b192d4bbbfb7b2302a4b662de8b5731`
- **Estado del bloque:** `IMPLEMENTED — STATIC/UNIT/BUILD PASS — LIVE E2E FCM PENDING` *(no cerrado; no avanzar a BLOQUE 4)*
- **Cuenta QA validada en Staging (`sfasatzcowqwrtgsbagh`):**
  - Correo: `moto1@jat.com` · `profile_id`: `8d67a7a2-39f6-49cb-947e-a64749534737` · `driver_id`: `d696443d-81e6-4063-a6e6-8965aca79e74` · `Móvil #1` (`DRIVER` activo)
  - Registro verificado en `public.user_device_tokens`: `id = 210535ea-6acb-4982-b658-f7d1d8b582f8`, `platform = android`, `is_active = true`, `token_len = 142`.

---

## 1. Arquitectura Real de Recepción FCM

### 1.1 Flujo Backend → Firebase → Android (`apps/jat-app` → `apps/jat-driver`)
1. **Emisión (`apps/jat-app/lib/services/fcm-dispatcher.ts`):**
   - `claim_notification_outbox_batch` reclama filas `PENDING`/`FAILED` de `public.notification_outbox` con `lock_token` (`lease 120s`).
   - Lee `public.user_device_tokens` donde `profile_id = target_profile_id AND is_active = true`.
   - Construye `FcmSendPayload` con `android.priority = 'high'`, `notification: { title, body }` genérico sin PII, y `data: Record<string, string>` conteniendo `event_key`, `event_type` (`RIDE_ASSIGNED` | `RIDE_REASSIGNED_AWAY` | `RIDE_CANCELLED` | `SURCHARGE_RESOLVED`) y los campos stringificados de `payload` (`ride_id`, etc.).
   - Envía vía `firebase-admin` (`getMessaging().send(...)`) y marca resultado con `mark_notification_outbox_result`.
2. **Recepción en Flutter (`apps/jat-driver`):**
   - **Inicialización (`main.dart:36-40` + `firebase_push_gateway.dart:39-80`):** `NotificationController.initializePushListeners()` inicializa `FirebasePushGateway` (`Firebase.initializeApp()`, `FirebaseMessaging.onBackgroundMessage(firebaseMessagingBackgroundHandler)`, `FlutterLocalNotificationsPlugin`, canal `jat_driver_rides_channel` con `Importance.high` y `AndroidManifest.xml` con `POST_NOTIFICATIONS` + `default_notification_channel_id`), suscribe `onForegroundMessage`, `onMessageOpenedApp`, `onTokenRefresh` y consulta `getInitialMessage()`.
   - **Foreground (`FirebaseMessaging.onMessage` → `NotificationController._handleForeground`):** parsea `DriverPushSignal.tryFromMap(message.data)`, valida `PersistentEventDeduplicator.markIfNew(signal.eventKey)` (`SecureKeyValueStore`, clave `'jat_driver.fcm.seen_events.v1'`, `maxEntries = 100`) y, solo si es nuevo, muestra notificación local vía `FlutterLocalNotificationsPlugin.show(...)` con `payload: jsonEncode(data)`.
   - **Background (`firebaseMessagingBackgroundHandler` + `FirebaseMessaging.onMessageOpenedApp`):** el handler `@pragma('vm:entry-point')` asegura inicialización de Firebase en isolate background; al tocar la notificación del sistema (o la notificación local en foreground vía puente `_openedController`), `_handleOpenedMessage()` fija `pendingRideId = signal.rideId` **sin** consultar `PersistentEventDeduplicator` (separando alerta visual de intención de navegación).
   - **Terminated (`FirebaseMessaging.instance.getInitialMessage()`):** al abrir la app desde cerrada tocando la notificación, `initializePushListeners()` captura `getInitialMessage()` y fija `pendingRideId`; `GoRouter` (`router.dart:21-38`) espera en `/splash` mientras `AuthStatus` es `initial`/`loading`, y al pasar a `AuthStatus.authenticated` redirige a `/rides/$pendingRideId`.
   - **Destino (`/rides/:rideId` → `RideDetailScreen`):** consume `pendingRideId` y consulta `public.rides` por `id` usando el `SupabaseClient` autenticado del `DRIVER` (RLS `rides_select_policy` como fuente de verdad).

---

## 2. Escenarios Implementados vs. Pendientes

- **Implementados y verificados (`PASS`):**
  - `flutter analyze` (`0`), `flutter test` (`31/31` incluyendo mocks de `onMessage`, `onMessageOpenedApp`, `getInitialMessage`, deduplicación `event_key`, separación alerta/navegación y `pendingRideId`).
  - Compilación Android Staging (`google-services.json` `motojat-staging`, `POST_NOTIFICATIONS`, canal `jat_driver_rides_channel`).
  - E2E real en `emulator-5554` contra BFF `:3100` + Staging: obtención de FCM Registration Token (`len=142`), `POST /api/mobile/device-tokens` `200`, persistencia en `user_device_tokens`, `DELETE` en logout (`is_active=false`) y reactivación en re-login (`is_active=true`).
- **Pendientes de ejecución E2E en vivo en `emulator-5554`:**
  - Entrega real de mensajes FCM desde `motojat-staging` en estados **foreground**, **background** y **terminated**.
  - Deduplicación en vivo de `event_key` repetido en foreground.
  - Navegación en vivo hacia `/rides/:rideId` tras tap en background/terminated y consulta real a `public.rides` bajo RLS.
- **Observación de observabilidad (no bloqueante):** `NotificationController._handleForeground` y `_handleOpenedMessage` no emiten líneas `[JAT-FCM]` en Logcat actualmente; la verificación foreground se realiza visualmente (banner/bandeja local) y en background/terminated mediante navegación a `/rides/:rideId` (o inspeccionando `SecureKeyValueStore` / UI).

---

## 3. Cómo Preparar una Prueba Controlada (`Foreground`, `Background`, `Terminated`)

### Opción recomendada sin mutar `public.rides`: Evento sintético en `notification_outbox` + `dispatchNotificationOutboxBatch` (o envío directo Firebase Admin)
Dado que `public.notification_outbox.payload` es `JSONB` sin clave foránea sobre `public.rides`:
- **Vía A — `notification_outbox` + `fcm-dispatcher.ts` (más realista):**
  1. Insertar vía `service_role` una fila sintética efímera en `public.notification_outbox` para `target_profile_id = 8d67a7a2-39f6-49cb-947e-a64749534737`, `event_type = 'RIDE_ASSIGNED'`, `event_key = 'qa_fcm_b3_<run>_1'`, `payload = { "ride_id": "<ride_id_qa>", "status": "assigned" }`.
  2. Ejecutar en memoria un runner Node puntual que cargue `D:\Secure\MotoJAT\Firebase\Staging\motojat-staging-firebase-admin.json` y llame a `dispatchNotificationOutboxBatch(supabaseAdmin)` contra Staging (`sfasatzcowqwrtgsbagh`).
  3. Al concluir, eliminar la fila `qa_fcm_b3_*` de `notification_outbox` y verificar `notification_outbox = 0`.
- **Vía B — Envío directo Firebase Admin (cero escrituras en BD):**
  - Leer el `fcm_token` activo de `moto1@jat.com` en memoria y enviar vía `firebase-admin` usando exactamente el formato de `fcm-dispatcher.ts` (`android.priority = 'high'`, `notification` genérico sin PII, `data: { event_key, event_type, ride_id }`).

### Cómo probar navegación a una carrera sin afectar datos reales
1. **Validación segura / negativa (sin tocar `public.rides`):** usar un `ride_id` UUID sintético inexistente (ej. `00000000-0000-4000-8000-000000000001`). Al tocar la notificación, `RideDetailScreen` navega a `/rides/00000000-0000-4000-8000-000000000001`, consulta `public.rides` bajo RLS y muestra `"Carrera no encontrada o no asignada a tu cuenta."` (demuestra navegación, consumo de `pendingRideId` y consulta real al backend sin exponer datos ajenos).
2. **Validación positiva (si existe carrera previa de `moto1@jat.com` en Staging):** verificar previamente en modo `READ-ONLY` si `driver_id = d696443d-81e6-4063-a6e6-8965aca79e74` posee alguna carrera en `public.rides`; de existir, reutilizar su `id` sin modificarla. Si no existe ninguna, mantener únicamente la prueba segura con UUID sintético (o solicitar autorización aparte si se desea una carrera de prueba).

---

## 4. Datos y Autorizaciones Necesarios

1. **Autorización expresa del usuario** para ejecutar envíos FCM sintéticos de QA contra `motojat-staging` únicamente hacia el `profile_id` de `moto1@jat.com` (`8d67a7a2-39f6-49cb-947e-a64749534737`), y (si se usa Vía A) inserción y limpieza controlada de filas `qa_fcm_b3_*` en `public.notification_outbox`.
2. **Credenciales en memoria (sin copiar al repo):** `D:\Secure\MotoJAT\Firebase\Staging\motojat-staging-firebase-admin.json` + `.env.local` de Staging (`sfasatzcowqwrtgsbagh`).
3. **Emulador:** `emulator-5554` (`Android 17 API 37`) con `apps/jat-driver` autenticada como `moto1@jat.com` (`is_active = true` en `user_device_tokens`) y BFF `:3100` activo (Staging) si se re-prueba logout/login.

---

## 5. Riesgos y Medidas de Aislamiento

- **Envío accidental a otros conductores:** restringir consulta/envío exclusivamente al `profile_id` `8d67a7a2-39f6-49cb-947e-a64749534737` y confirmar `notification_outbox = 0` antes y después.
- **Uso accidental de Producción:** validar URI exacta `sfasatzcowqwrtgsbagh.supabase.co` y `project_id === 'motojat-staging'` antes de cualquier operación.
- **Exposición de secretos/tokens:** nunca imprimir `fcm_token` completo, `private_key` ni JWTs en consola o reportes.
- **Re-disparo con `event_key` duplicado en foreground:** usar `event_key` distinto para `FCM-01`, `FCM-02`, `FCM-03` y `FCM-05`, y repetir exactamente el mismo `event_key` solo en `FCM-04`.

---

## 6. Matriz de Pruebas (`FCM-01` a `FCM-05`)

| ID | Escenario | Precondición | Acción controlada | Resultado esperado (`PASS`) |
| :--- | :--- | :--- | :--- | :--- |
| **FCM-01** | Recepción **foreground** (`RIDE_ASSIGNED`) | App abierta en `/home` como `moto1@jat.com` | Enviar push sintético con `event_key = qa_fcm_fg_1` | Aparece notificación local en canal `jat_driver_rides_channel` sin crash; al tocarla navega a `/rides/:rideId`. |
| **FCM-02** | Recepción **background** y tap | App en segundo plano (`Home` de Android) | Enviar push sintético con `event_key = qa_fcm_bg_1` y tocar notificación | Android muestra notificación en bandeja; al tocarla, la app abre `/rides/:rideId` y consulta `public.rides` en Supabase. |
| **FCM-03** | Recepción **terminated** y tap | App cerrada (`am force-stop bo.motojat.jat_driver`) | Enviar push sintético con `event_key = qa_fcm_term_1` y tocar notificación | La app inicia (`/splash` → `restoreSession()` → `authenticated`) y navega automáticamente a `/rides/:rideId` sin perder `pendingRideId`. |
| **FCM-04** | **Deduplicación** `event_key` en foreground | App abierta en `/home` | Reenviar push con el mismo `event_key` de `FCM-01` (`qa_fcm_fg_1`) | `PersistentEventDeduplicator` suprime la segunda notificación local (no se muestra banner duplicado); si el usuario toca la existente, la navegación sigue funcionando. |
| **FCM-05** | **Autorización y fuente de verdad** (`RideDetailScreen`) | Navegación a `/rides/<uuid-inexistente-o-ajeno>` | Abrir ruta desde notificación con `ride_id` sintético no asignado a `moto1@jat.com` | `RideDetailScreen` consulta `public.rides` bajo RLS y muestra `"Carrera no encontrada o no asignada a tu cuenta."` (cero datos filtrados del payload FCM). |

---

## 7. Criterios Objetivos de PASS / FAIL

- **`PASS`:** `FCM-01` a `FCM-05` ejecutadas con evidencia verificable en `emulator-5554`, `notification_outbox = 0` tras limpieza, `0` envíos a otros conductores, `0` cambios en `public.rides`, `0` peticiones a Producción y `0` secretos/tokens completos expuestos.
- **`FAIL`:** notificación no recibida en alguno de los 3 estados, pérdida de `pendingRideId` en `terminated`, duplicación de alerta en foreground ante mismo `event_key`, exposición de datos de carrera ajena o fallo de limpieza en `notification_outbox`.

---

## 8. Evidencia de Ejecución Controlada — `FCM-01` (`2026-12-18`)

- **Resultado `FCM-01`:** **`PASS`** *(pendientes `FCM-02` a `FCM-05`; BLOQUE 3 permanece abierto)*.
- **Verificación previa Staging (`sfasatzcowqwrtgsbagh.supabase.co`):** `moto1@jat.com` (`8d67a7a2-39f6-49cb-947e-a64749534737`) activo (`role = DRIVER`), exactamente `1` dispositivo Android activo (`id = 210535ea-6acb-4982-b658-f7d1d8b582f8`, `token_len = 142`).
- **Envío directo Firebase Admin (`motojat-staging`, sin outbox/flush/cron):**
  - Timestamp: `2026-12-18T13:43:53.344Z`
  - `Message ID`: `projects/motojat-staging/messages/0:1797601434928523%ea557519ea557519`
  - Payload: `event_type = RIDE_ASSIGNED`, `event_key = qa_fcm_01_56f409aa-a82f-4992-84a7-91e1ef6c9517`, `ride_id = 00000000-0000-4000-8000-000000000101` (sintético, sin PII).
- **Distinción verificada de entrega:**
  1. **Aceptado por Firebase:** `Message ID` emitido por `motojat-staging`.
  2. **Recibido por Android (`emulator-5554`):** Logcat `09:43:46.846 D/FLTFireMsgReceiver(27445): broadcast received for message`.
  3. **Procesado y presentado por Flutter en foreground:** `dumpsys notification` confirma `NotificationRecord(pkg=bo.motojat.jat_driver id=526204912 channel=jat_driver_rides_channel importance=4 seen=true numPostedByApp=1)` con `android.title = "JATapp — Notificación de prueba"` y `android.text = "Prueba FCM-01: recepción en primer plano."`.

---

## 9. Evidencia de Ejecución Controlada — `FCM-02` (`2026-12-18`)

- **Resultado `FCM-02`:** **`PASS`** *(pendientes `FCM-03` a `FCM-05`; BLOQUE 3 permanece abierto)*.
- **Estado de la app:** en segundo plano (`PidBefore=27445`, `PidAfter=27445`, `topResumedActivity = com.android.vending` antes y después del envío; no se abrió la app).
- **Envío directo Firebase Admin (`motojat-staging`, sin outbox/flush/cron):**
  - Timestamp: `2026-12-18T13:46:41.931Z`
  - `Message ID`: `projects/motojat-staging/messages/0:1797601603199921%ea557519ea557519`
  - Payload: `event_type = RIDE_ASSIGNED`, `event_key = qa_fcm_02_3e46cdf6-1954-4917-849e-1de4b13606b0`, `ride_id = 00000000-0000-4000-8000-000000000102` (sintético, sin PII).
- **Distinción verificada de entrega:**
  1. **ACCEPTED (Firebase):** `Message ID` emitido por `motojat-staging`.
  2. **RECEIVED (Android en background):** Logcat `09:46:35.193 D/FLTFireMsgReceiver(27445): broadcast received for message` y `09:46:36.459 I/FLTFireMsgService(27445): FlutterFirebaseMessagingBackgroundService started!`.
  3. **DISPLAYED (Android panel de notificaciones):** `dumpsys notification` confirma `NotificationRecord(pkg=bo.motojat.jat_driver tag=FCM-Notification:127416264 channel=jat_driver_rides_channel importance=4 seen=true numPostedByApp=2)` con `android.title = "JATapp — Notificación de prueba"` y `android.text = "Prueba FCM-02: recepción en segundo plano."`.

---

## 10. Evidencia de Ejecución Controlada — `FCM-04` (`Tap / Initial Message`, `2026-12-18`)

- **Contexto:** tras el tap del usuario sobre la notificación `FCM-03` (`ride_id = 00000000-0000-4000-8000-000000000103`), sin enviar nuevas notificaciones.
- **Evidencia observada en `emulator-5554`:**
  - `ActivityTaskManager`: `START u0 {act=android.intent.action.MAIN ... cmp=bo.motojat.jat_driver/.MainActivity (has extras)} ... (realCallingUid=10199)` → `Displayed bo.motojat.jat_driver/.MainActivity for user 0: +4s755ms` (`topResumedActivity = bo.motojat.jat_driver/.MainActivity`, `PID = 29161`).
  - Logcat `[JAT-FCM]` (`10:08:14–10:08:21`): inicializó listeners FCM, restauró sesión de `moto1@jat.com` y completó `POST /api/mobile/device-tokens` `200 OK`. Sin líneas `[JAT-FCM]` de `getInitialMessage()` / `onMessageOpenedApp` / `_handleOpenedMessage` (la función `_handleOpenedMessage` carece de log).
  - UI visible (`uiautomator dump`): `DriverHomeScreen` (`/home`: `JAT Driver`, `#1 Lionel Messi`, `Rol: DRIVER · Estado: available`, `STAGING`, `Despacho directo Central → Motoquero (D-056)`). **No** se abrió `RideDetailScreen` (`/rides/00000000-0000-4000-8000-000000000103`).
- **Clasificación por criterio:**
  - Apertura Android: **`PASS`**
  - Persistencia de sesión (`Lionel Messi`, `DRIVER`): **`PASS`**
  - Procesamiento de tap FCM (`getInitialMessage` / `onMessageOpenedApp`): **`FAIL`**
  - Extracción del payload (`event_key`, `event_type`, `ride_id`): **`FAIL`**
  - Recuperación de `pendingRideId`: **`FAIL`**
  - Navegación GoRouter a `/rides/:rideId`: **`FAIL`**
  - Manejo de carrera inexistente (`00000000-0000-4000-8000-000000000103`): **`FAIL`** *(no alcanzado al quedar en `/home`)*
- **Hallazgo técnico:** la app abrió correctamente y mantuvo la sesión, pero el tap desde `TERMINATED` no navegó a `/rides/:rideId`; se requiere diagnóstico puntual del flujo `getInitialMessage()` + `GoRouter` (y añadir logs `[JAT-FCM]` en `_handleOpenedMessage` / `getInitialMessage` cuando se autorice). BLOQUE 3 permanece abierto.
- **Actualización (`2026-12-18`):** causa raíz confirmada e implementada corrección en `router.dart` (`refreshListenable` en `GoRouter`), `app.dart`/`main.dart` e instrumentación `[JAT-FCM]` ([FASE03_BLOQUE3_FCM04_ROOT_CAUSE_REPORT.md](FASE03_BLOQUE3_FCM04_ROOT_CAUSE_REPORT.md) §7; `flutter analyze` `0`, `flutter test` `32/32`, `assembleDebug` `PASS`).
- **Revalidación E2E en vivo (`2026-12-18` — `FCM-04A` y `FCM-04B`):** **`PASS`** (`emulator-5554`, `motojat-staging`, `moto1@jat.com`):
  - **`FCM-04A` (Background):** `Message ID 0:1797604251473469%ea557519ea557519`, `ride_id = 9cb56e75-7fec-4b3e-8859-938ff3638d52` → `onMessageOpenedApp` → `/home -> /rides/9cb56e75-...` → `RideDetailScreen` permanece tras consumir `pendingRideId` y muestra estado controlado de carrera inexistente.
  - **`FCM-04B` (Terminated):** `Message ID 0:1797605288695705%ea557519ea557519`, `ride_id = 53f48961-ce89-4ba2-bee4-171913d9f6cd` (`stopped=false`, `PidBefore` vacío) → `getInitialMessage()` → `/splash -> /rides/53f48961-...` → `RideDetailScreen` permanece tras consumir `pendingRideId` y muestra estado controlado de carrera inexistente.
  - **Pendiente:** `FCM-05` (deduplicación `event_key` en vivo). BLOQUE 3 permanece abierto.
