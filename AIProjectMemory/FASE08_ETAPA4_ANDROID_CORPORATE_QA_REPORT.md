# FASE 08 — ETAPA 4: QA FUNCIONAL ANDROID CORPORATIVO — JATapp Mobile

- **Fecha:** `2026-12-26`
- **Rama / HEAD:** `staging` @ `e732a2ac94f345bace19b8d49f7a88453fb1ae77` (con cambios locales de Etapa 3 en `apps/jat-driver`)
- **Entorno objetivo:** Staging (`https://staging.motojat.santacruzdevs.com` / Supabase `sfasatzcowqwrtgsbagh`)
- **Modalidad:** `READ-ONLY` (sin modificaciones de código, BD, usuarios ni datos en Staging; Producción intacta)
- **Dictamen Final:** **`READY WITH BLOCKERS`** *(APK Staging y entorno Android `emulator-5554` validados sin defectos bloqueantes; ejecución en vivo de FASE C bloqueada únicamente por ausencia de credenciales QA autorizadas de `PRIMARY_ADMIN`, `REQUESTER` y `DRIVER` sin permiso para crear o restablecer usuarios en esta etapa).*

---

## 1. FASE A — Auditoría del APK y Entorno Android (`PASS`)

| Verificación | Resultado | Evidencia |
|---|---|---|
| Existencia del APK | **PASS** | `apps/jat-driver/build/app/outputs/flutter-apk/app-debug.apk` (`254,253,963` bytes, `2026-12-26 15:53:27`) |
| SHA-256 del APK | **PASS** | `88FEA2D49FC9A8A491FB26B40513DDC0E5C3FE69A2B9575603FAA74E2A4D58BC` |
| `applicationId` / Variant | **PASS** | `bo.motojat.jat_driver`, `versionCode=1`, `versionName=1.0.0`, `application-debuggable`, `MainActivity` |
| Endpoint Supabase en APK | **PASS** | `sfasatzcowqwrtgsbagh.supabase.co` presente en `assets/flutter_assets/kernel_blob.bin` (`HAS_STAGING_SUPA=True`) |
| Endpoint BFF en APK | **PASS** | `staging.motojat.santacruzdevs.com` presente en `kernel_blob.bin` (`HAS_STAGING_BFF=True`) |
| Ausencia de Producción | **PASS** | `PROD_URL_PRESENT=False` (`kttrzfwgccsukwkgogox.supabase.co` ausente; el ref solo existe en la constante de validación `_prodRef` de `EnvConfig`) |
| `adb` y Android SDK | **PASS** | `D:\Android\Sdk\platform-tools\adb.exe` (v1.0.41 / `37.0.3-16887417`), `emulator.exe` (`Medium_Phone_API_37.0`), `aapt2.exe` (`36.0.0`) |
| Estado de `emulator-5554` | **PASS** | Conectado (`device`, `emu64xa`), `sys.boot_completed=1`, `MemTotal=6064420 kB`, `MemAvailable=4211812 kB` |

---

## 2. FASE B — Instalación y Arranque (`PASS`)

- **Instalación:** `adb -s emulator-5554 install -r apps/jat-driver/build/app/outputs/flutter-apk/app-debug.apk` → `Performing Streamed Install` / `Success`.
- **Arranque:** `am start -W -n bo.motojat.jat_driver/.MainActivity` → proceso PID `10892` activo, sin cierres inesperados ni errores `AndroidRuntime` / `FATAL`.
- **Logs relevantes (`logcat`):**
  - `Using the Impeller rendering backend (OpenGLES).`
  - `supabase.supabase_flutter: INFO: ***** Supabase init completed *****`
  - `[JAT-FCM] Firebase.initializeApp() completado.` / `FirebasePushGateway inicializado (canal=jat_driver_rides_channel).`
  - `[JAT-FCM] Listeners FCM inicializados correctamente.`
  - `Invalid Refresh Token: Refresh Token Not Found` (token residual previo en emulador) manejado limpiamente mediante `[JAT-FCM] Desactivación en logout omitida: sin token registrado o sin sesión.` y transición a `LoginScreen`.
- **Entorno visual:** Captura [qa_f08_e4_login2.png](file:///C:/Users/Murichi/.gemini/antigravity/brain/ad14f20f-202e-4b97-9d62-e15171d8ccde/qa_f08_e4_login2.png) confirma badge **`AMBIENTE: STAGING`**.
- **Observación visual menor (no bloqueante):** `LoginScreen` y `_SplashScreen` todavía muestran el texto `"JAT Driver"` (pendiente de la tarea independiente de alineación de nomenclatura a **JATapp Mobile**).

---

## 3. FASE C — QA Funcional de Solo Lectura (`BLOCKED` por credenciales)

> **Regla cumplida:** No se inventaron credenciales, no se restablecieron contraseñas y no se crearon ni modificaron usuarios en Staging. Ninguna prueba no ejecutada en vivo se marca como `PASS`.

| Bloque | Escenarios | Estado en Vivo (`emulator-5554`) | Motivo / Referencia |
|---|---|---|---|
| **Autenticación** | Login, identificación de perfil, restauración y cierre/reapertura | **BLOCKED** | Sin credenciales QA activas de `PRIMARY_ADMIN`, `REQUESTER` o `DRIVER` disponibles en esta sesión *(cubierto a nivel unitario/widget en `105/105 PASS`)* |
| **PRIMARY_ADMIN y REQUESTER** | Aterrizaje `/company/request`, navegación 3 pestañas, contexto, destinos contractuales, favoritos (`is_eligible_now`), `Mis carreras`, detalle, comprobante digital | **BLOCKED** | Requiere sesión autenticada en Staging |
| **Sincronización (`active-sync`)** | Intervalo `12s`, ausencia de concurrencia, background/foreground, `401`/`403` | **BLOCKED** | Requiere sesión autenticada en Staging |
| **DRIVER** | Flujo existente intacto | **BLOCKED** | Sin credenciales `DRIVER` autorizadas en esta sesión |

---

## 4. FASE D — Matriz de Escenarios Transaccionales Pendientes (Para Próxima Etapa Autorizada)

Requisitos previos para ejecutar **FASE C (en vivo) + FASE D** en Staging con datos sintéticos controlados y limpieza posterior:
- **Actores sintéticos autorizados:** `1` empresa QA (con `ticket_allowed = true`, `favorite_drivers_enabled = true`, `1` destino contractual activo y `1` motoquero favorito asignado), `1` usuario `PRIMARY_ADMIN`, `1` usuario `REQUESTER` (de la misma empresa), `1` cuenta `DRIVER` activa disponible (para favorito/despacho), `1` usuario `OPERATOR`/`ADMIN` en WebApp `/operations` (para cotizar y despachar).

| ID | Escenario | Actor Principal | Precondición | Resultado Esperado |
|---|---|---|---|---|
| **T-01** | Crear carrera contractual | `PRIMARY_ADMIN` / `REQUESTER` | Destino contractual cargado desde `/api/company/context` | Preview con tarifa contractual, creación `POST /api/company/rides` (`fare_status = confirmed`), aparece en `Mis carreras` |
| **T-02** | Crear carrera fuera del tarifario | `PRIMARY_ADMIN` / `REQUESTER` | Modo `Destino libre` seleccionado | Creación con `fare_status = pending_confirmation`, estado en detalle `"Esperando cotización de Central"` |
| **T-03** | Seleccionar motoquero favorito | `PRIMARY_ADMIN` | `favoriteDriversEnabled = true` y favorito `is_eligible_now = true` | Solo muestra elegibles; en destino libre muestra aviso `"Reserva temporal de 10 minutos"` |
| **T-04** | Verificar reserva temporal de 10 min | `PRIMARY_ADMIN` + Central | Carrera fuera de tarifario creada con favorito | `activeReservation.status = ACTIVE` con countdown en `CorporateRideDetailScreen` y bloqueo de reasignación en Central |
| **T-05** | Aceptar cotización | `PRIMARY_ADMIN` / `REQUESTER` | Central cotizó vía WebApp (`fare_status = quoted`) | `active-sync` (`12s`) actualiza carrera; botón `Aceptar cotización` responde `200`, asigna favorito si reserva vigente (`assigned`) o pasa a despacho |
| **T-06** | Rechazar cotización | `PRIMARY_ADMIN` / `REQUESTER` | Cotización `PENDING` visible en detalle | Diálogo con motivo opcional; botón `Confirmar rechazo` cancela carrera y libera reserva |
| **T-07** | Expiración de cotización | `PRIMARY_ADMIN` | `activeQuote.expires_at` vencido | Temporizador llega a `00:00`, intento tardío recibe `410 QUOTE_EXPIRED` y UI muestra mensaje controlado sin crash |
| **T-08** | Expiración de reserva | `PRIMARY_ADMIN` | `reservation_expires_at` vencido antes de aceptar | Al aceptar cotización, `reservationOutcome = EXPIRED`, se conserva aceptación económica y carrera queda pendiente de asignación manual |
| **T-09** | Pérdida de elegibilidad del motoquero | `PRIMARY_ADMIN` | Favorito cambia a no disponible/ocupado antes de aceptar | `reservationOutcome = UNAVAILABLE_AT_ACCEPT`, carrera no falla y queda para asignación manual |
| **T-10** | Asignación manual posterior por Central | `OPERATOR` + `PRIMARY_ADMIN` | Carrera en estado aceptado sin móvil (`T-08`/`T-09`) | Central asigna móvil en Kanban `/operations`; `active-sync` refleja `driver.movilNumber` y estado `assigned` en Android |
