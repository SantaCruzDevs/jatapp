# FASE 03 — BLOQUE 3 — REPORTE E2E `FCM-05` (DEDUPLICACIÓN PERSISTENTE)

- **Fecha:** `2026-12-18`
- **Ambiente:** Supabase Staging (`sfasatzcowqwrtgsbagh`) + Firebase Staging (`motojat-staging`) + Emulador `emulator-5554` (`bo.motojat.jat_driver`) + BFF local `:3100`
- **Usuario receptor:** Lionel Messi (`moto1@jat.com`, `DRIVER`, Móvil `#1`, `profile_id = 8d67a7a2-39f6-49cb-947e-a64749534737`, `1` dispositivo Android activo)
- **Baseline de código:** `HEAD` `730145024b192d4bbbfb7b2302a4b662de8b5731` + cambios locales de `apps/jat-driver` (sin modificaciones de código durante la prueba)
- **Veredicto global `FCM-05`:** **`PASS` (`FCM-05A PASS`, `FCM-05B PASS`, `FCM-05C PASS`)**

---

## 1. Preflight Obligatorio (`8/8 PASS`)

- Emulador conectado: `emulator-5554` (`device`).
- App en foreground: `PID=32067`, `topResumedActivity = bo.motojat.jat_driver/.MainActivity`.
- Sesión autenticada en UI: `#1 Lionel Messi · Rol: DRIVER · Estado: available · STAGING`.
- Supabase Staging (`sfasatzcowqwrtgsbagh.supabase.co`): `role = DRIVER`, `is_active = true`, `1` token Android activo (`len = 142`).
- Firebase Staging: `motojat-staging` (envío directo vía Firebase Admin SDK; `0` uso de `notification_outbox`, `/api/notifications/flush`, CRON o carreras reales).
- Estadística inicial de notificaciones Android (`dumpsys notification --noredact`, `key='bo.motojat.jat_driver'`):
  - `numEnqueuedByApp=5`, `numPostedByApp=5`, `numUpdatedByApp=0`, `numRemovedByApp=0`.

---

## 2. Resultados Detallados

### `FCM-05A` — Supresión de `event_key` duplicado en foreground (`PASS`)

1. **Entrega 1 (`FCM-05A-1`):**
   - `sentAt`: `2026-12-18T14:59:50.934Z`
   - `event_key`: `qa_fcm_05a_88c427bf-0e02-463b-b17f-442aa8e66106`
   - `ride_id`: `dcb75e2e-3db2-41f4-aa44-e363c1cd4b4e`
   - `messageId`: `projects/motojat-staging/messages/0:1797605992425109%ea557519ea557519`
   - **Evidencia Android (`---AFTER_05A_1---`):** `numEnqueuedByApp=6`, `numPostedByApp=6`, `numUpdatedByApp=0`, `numRemovedByApp=0`. Logcat `RingtonePlayer`: `12-18 10:59:52.996 D/RingtonePlayer( 1083): play uri=content://settings/system/notification_sound` (`player.start piid:143`).
   - **Resultado:** Primera entrega presentada normalmente (`+1`).

2. **Entrega 2 (`FCM-05A-2`, mismo `event_key`, distinto `ride_id`):**
   - `sentAt`: `2026-12-18T14:59:55.662Z`
   - `event_key`: `qa_fcm_05a_88c427bf-0e02-463b-b17f-442aa8e66106`
   - `ride_id`: `9f90df01-c76b-42f0-b8ac-c0fe466e194a`
   - `messageId`: `projects/motojat-staging/messages/0:1797605997045291%ea557519ea557519`
   - **Evidencia Logcat:** `12-18 10:59:57.223 D/FLTFireMsgReceiver(32067): broadcast received for message` (el proceso `32067` recibió el segundo mensaje FCM).
   - **Evidencia Android (`---AFTER_05A_2---`):** `numEnqueuedByApp=6`, `numPostedByApp=6`, `numUpdatedByApp=0`, `numRemovedByApp=0` (sin incremento ni actualización) y **0** reproducciones de `RingtonePlayer`.
   - **Resultado:** **`PASS`** — `PersistentEventDeduplicator.markIfNew` suprimió la segunda presentación sin invocar `showLocalNotification`.

---

### `FCM-05B` — Presentación normal con `event_key` distinto en foreground (`PASS`)

- `sentAt`: `2026-12-18T15:00:00.224Z`
- `event_key`: `qa_fcm_05b_4454efbf-6722-4c2f-9d80-eb228f8126bf`
- `ride_id`: `aadf1a97-6274-4672-b813-7e5f2e1db840`
- `messageId`: `projects/motojat-staging/messages/0:1797606001913098%ea557519ea557519`
- **Evidencia Android (`---AFTER_05B---`):** `numEnqueuedByApp=7`, `numPostedByApp=8`, `numUpdatedByApp=0`, `numRemovedByApp=0`. Logcat `RingtonePlayer`: `12-18 11:00:02.298 D/RingtonePlayer( 1083): play uri=content://settings/system/notification_sound` (`player.start piid:151`).
- **Resultado:** **`PASS`** — Nuevo `event_key` aceptado y mostrado normalmente.

---

### `FCM-05C` — Persistencia de deduplicación tras cierre y reapertura normal (`PASS`)

- **Reinicio controlado:** El usuario cerró JAT Driver normalmente (Recientes, sin *Force Stop* y sin borrar datos ni `FlutterSecureStorage`) y la reabrió en foreground con Lionel Messi (`moto1@jat.com`).
- **Verificación de nuevo proceso en foreground:** `PID=742` (distinto de `32067`), `topResumedActivity = bo.motojat.jat_driver/.MainActivity`, `HAS_LIONEL=True`.
- **Baseline previo (`---BEFORE_05C---`):** `numEnqueuedByApp=7`, `numPostedByApp=8`, `numUpdatedByApp=0`, `numRemovedByApp=0`.
- **Envío (`FCM-05C`, reutilizando el `event_key` de `FCM-05A`):**
  - `sentAt`: `2026-12-18T15:04:07.115Z`
  - `event_key`: `qa_fcm_05a_88c427bf-0e02-463b-b17f-442aa8e66106`
  - `ride_id`: `7eb75c2a-dd54-4856-b67c-69250d317dc3`
  - `messageId`: `projects/motojat-staging/messages/0:1797606247928277%ea557519ea557519`
- **Evidencia Logcat:** `12-18 11:04:08.183 D/FLTFireMsgReceiver(  742): broadcast received for message` (el nuevo proceso `742` recibió el mensaje FCM).
- **Evidencia Android (`---AFTER_05C---`):** `numEnqueuedByApp=7`, `numPostedByApp=8`, `numUpdatedByApp=0`, `numRemovedByApp=0` (sin incremento ni actualización) y **0** reproducciones de `RingtonePlayer`.
- **Resultado:** **`PASS`** — El historial persistido en `FlutterSecureStorage` (`jat_driver.fcm.seen_events.v1`, capacidad `maxEntries = 100`) sobrevivió al reinicio y bloqueó el `event_key` repetido.

---

## 3. Limitación Arquitectónica Documentada

- La deduplicación persistente (`PersistentEventDeduplicator`) protege el flujo **foreground** de Flutter (`NotificationController._handleForeground` → `markIfNew(signal.eventKey)` antes de `showLocalNotification`).
- Cuando la aplicación está en **background** o **terminated** y el mensaje FCM incluye bloque `notification` (como ocurre actualmente en el dispatcher), el sistema operativo Android presenta el banner directamente en la bandeja del sistema antes de ejecutar Dart; en esos estados, `markIfNew` no intercepta la visualización del SO.
- **No** se realizaron cambios de código, configuración, migraciones ni mutaciones en Supabase Staging/Producción.

---

## 4. Conclusión de FASE 03 — BLOQUE 3

Con `FCM-05A`, `FCM-05B` y `FCM-05C` en **`PASS`**, se completan todas las pruebas E2E en vivo de **FASE 03 — BLOQUE 3 (FCM Flutter / Android Driver)**:
- Registro, logout y reactivación de token FCM en Staging: **`PASS`**
- `FCM-01` Foreground: **`PASS`**
- `FCM-02` Background: **`PASS`**
- `FCM-03` Terminated: **`PASS`**
- `FCM-04A` Background tap (`/rides/:rideId`): **`PASS`**
- `FCM-04B` Terminated tap (`/rides/:rideId`): **`PASS`**
- `FCM-05A/B/C` Deduplicación persistente: **`PASS`**

Estado de **FASE 03 — BLOQUE 3**: **`CLOSED — PASS`**.
