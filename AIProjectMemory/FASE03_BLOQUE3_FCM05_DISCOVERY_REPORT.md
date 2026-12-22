# FASE03_BLOQUE3_FCM05_DISCOVERY_REPORT.md
## Auditoría Técnica y Preparación E2E — Deduplicación FCM (`FCM-05`, `FASE 03 — BLOQUE 3`)

- **Fecha:** `2026-12-18`
- **Baseline Git:** `staging` @ `730145024b192d4bbbfb7b2302a4b662de8b5731`
- **Modalidad:** `READ-ONLY` (sin cambios de código, pruebas, Firebase, Supabase ni envíos FCM)

---

## 1. Arquitectura Comprobada de Deduplicación

- **Deduplicador:** `PersistentEventDeduplicator` (`apps/jat-driver/lib/features/notifications/domain/fcm_contract.dart:99-129`).
- **Almacenamiento persistente:** `FlutterSecureKeyValueStore` (`lib/core/storage/secure_session_storage.dart:13-28`), respaldado por `FlutterSecureStorage` (Android Keystore + EncryptedSharedPreferences), bajo la clave constante `'jat_driver.fcm.seen_events.v1'`.
- **Integración en controlador:** `NotificationController._handleForeground()` (`lib/features/notifications/application/notification_controller.dart:288-311`) instancia `PersistentEventDeduplicator(_keyStore)`, invoca `markIfNew(signal.eventKey)` y únicamente muestra notificación local (`_gateway.showLocalNotification(...)` con `id = signal.eventKey.hashCode & 0x7fffffff`) cuando `markIfNew` retorna `true`.
- **Separación de navegación:** `NotificationController._handleOpenedMessage()` (`L314-327`), `onMessageOpenedApp` y `getInitialMessage()` **no** consultan `PersistentEventDeduplicator`, preservando `pendingRideId` independientemente de si el `event_key` ya fue visto.

---

## 2. Respuestas Técnicas (A–H)

- **A. ¿Dónde se almacena cada `event_key`?** En `FlutterSecureStorage` bajo la clave `'jat_driver.fcm.seen_events.v1'`, como un array JSON de hasta `maxEntries = 100` strings (`fcm_contract.dart:102-127`).
- **B. ¿Sobrevive al cierre y reinicio de la aplicación?** **Sí.** `FlutterSecureStorage` persiste cifrado en disco en Android y sobrevive al cierre, reinicio de proceso y `adb install -r` (y no es borrado por `SecureSessionStorage.clearAll()` en logout).
- **C. ¿Qué sucede cuando llega dos veces el mismo `event_key`?** La 1.ª recepción en foreground agrega el `event_key` y retorna `true` → `showLocalNotification(...)`. La 2.ª recepción retorna `false` → `_handleForeground()` retorna sin actualizar `lastSignal` ni invocar `showLocalNotification(...)`.
- **D. ¿La segunda recepción evita una segunda notificación visible?** **Sí en foreground**, donde Flutter controla la presentación mediante `flutter_local_notifications`.
- **E. ¿Un `event_key` diferente se procesa normalmente?** **Sí.** Retorna `true`, se persiste en `'jat_driver.fcm.seen_events.v1'` y muestra una nueva notificación local con su propio `id` derivado de `eventKey.hashCode & 0x7fffffff`.
- **F. ¿Qué sucede si el mismo `event_key` llega tras reiniciar la app?** Al arrancar, `markIfNew` lee `'jat_driver.fcm.seen_events.v1'`, encuentra el `event_key` persistido, retorna `false` y suprime la notificación local duplicada en foreground.
- **G. ¿Puede bloquear `pendingRideId`, `onMessageOpenedApp` o `getInitialMessage()`?** **No.** Ninguno de los flujos de apertura/navegación consulta el deduplicador.
- **H. ¿Existe limitación en background/terminated en Android?** **Sí (limitación arquitectónica confirmada):**
  1. Cuando el mensaje FCM incluye el objeto `notification: { title, body }` (como envía `fcm-dispatcher.ts:129`), Android/Play Services muestra la notificación del sistema directamente en la bandeja en **background** y **terminated** sin pasar por `PersistentEventDeduplicator` (`firebaseMessagingBackgroundHandler` en `firebase_push_gateway.dart:21-26` solo inicializa Firebase). Por tanto, la deduplicación visual de `PersistentEventDeduplicator` aplica al flujo **foreground**.
  2. **Observación de observabilidad y concurrencia (sin bloquear E2E):** `_handleForeground()` no emite logs `[JAT-FCM]` al suprimir duplicados; además, `markIfNew()` realiza `read` → `write` asíncrono sin lock en memoria, por lo que en `FCM-05A` conviene separar los dos envíos por ~2 segundos.

---

## 3. Matriz de Pruebas E2E Preparada (`FCM-05`)

- **Transporte:** Firebase Admin SDK directo contra `motojat-staging` hacia el token activo de `moto1@jat.com` (sin outbox, sin `flush`, sin cron, sin modificar carreras; `event_type = RIDE_ASSIGNED`, `ride_id` sintético, sin PII).
- **Verificación objetiva en `emulator-5554`:** `dumpsys notification --noredact` (conteo de `NotificationRecord` activos y `numPostedByApp` para `bo.motojat.jat_driver` en canal `jat_driver_rides_channel`) + `logcat` (`FLTFireMsgReceiver` confirmando recepción de ambos broadcasts en Android).

| Caso | Escenario | Precondición | Acción controlada | Criterio `PASS` |
| :--- | :--- | :--- | :--- | :--- |
| **FCM-05A** | Mismo `event_key` en **foreground** (`x2`) | App abierta en `/home` como `moto1@jat.com`; bandeja limpia | Enviar 2 mensajes con idéntico `event_key = qa_fcm_05a_<uuid>` (separados ~2s) | `FLTFireMsgReceiver` recibe 2 broadcasts, pero `dumpsys notification` registra **solo `1` notificación** para `qa_fcm_05a_<uuid>`. |
| **FCM-05B** | `event_key` **diferente** en **foreground** | App abierta en `/home` | Enviar 1 mensaje con nuevo `event_key = qa_fcm_05b_<uuid>` | Se presenta normalmente la nueva notificación (`dumpsys notification` incrementa en `+1`). |
| **FCM-05C** | Mismo `event_key` tras **reinicio de app** | Cerrar app normalmente (swipe up, sin Force Stop), reabrir en `/home` | Reenviar 1 mensaje en foreground con `event_key = qa_fcm_05a_<uuid>` | La app persiste `'jat_driver.fcm.seen_events.v1'` tras el reinicio y **no** presenta nueva notificación local (`0` incremento en `dumpsys notification`). |

---

## 4. Prerrequisitos y Dictamen

- **Prerrequisitos:** `moto1@jat.com` activo (`1` dispositivo Android en `user_device_tokens`), `emulator-5554` con app en foreground, autorización expresa para los 4 envíos sintéticos de `FCM-05A/B/C` contra `motojat-staging`.
- **Dictamen:** **`READY FOR FCM-05 E2E`** *(en alcance foreground, documentando la limitación conocida de mensajes `notification` del sistema en background/terminated).*
