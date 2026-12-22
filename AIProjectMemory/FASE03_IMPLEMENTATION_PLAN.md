# FASE03_IMPLEMENTATION_PLAN.md
## Plan Técnico de Remediación y Ejecución Controlada para el Piloto Android (`apps/jat-driver` ↔ `apps/jat-app`)

- **Fecha:** `2026-12-15`
- **Base aprobada:** `AIProjectMemory/FASE02B_ANDROID_SECURITY_COMMUNICATION_AUDIT.md`
- **Modalidad:** Exclusivamente diseño/planificación (sin código, migraciones, secretos, despliegues ni commits/push).
- **Reglas obligatorias:** `D-055` (Dual Transport Auth), `D-056` (asignación directa Central → Driver, sin ofertas/aceptación/rechazo), `D-060` (`DRIVER` no escribe en `ride_timeline`, lógica financiera en PostgreSQL, sin `SUPABASE_SERVICE_ROLE_KEY` en Flutter), RLS como aislamiento, RPCs transaccionales, backend como fuente de verdad, FCM solo informativo, Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo` intactos.

---

## Separación por Entorno de Ejecución

| Capa / Entorno | Qué se ejecuta |
| :--- | :--- |
| **1. Local** | Desarrollo y pruebas unitarias/estáticas en `apps/jat-app` y `apps/jat-driver`, validaciones PostgreSQL 17 desechables (`DB` + `DB_RB`), `tsc`, `eslint`, `next build`, `flutter analyze`, `flutter test`, `flutter build apk --debug`. |
| **2. Supabase Staging (`sfasatzcowqwrtgsbagh`)** | Backup previo obligatorio, aplicación controlada de migraciones (`20261215000006` Bloque 2 / FCM y `20261215000007` Bloque 5 / RPCs Android), verificación de catálogo, RLS, ACL y pruebas SQL `ROLLBACK`. |
| **3. Vercel Preview (`staging`)** | Push selectivo a `origin/staging` tras validación local, configuración de secretos servidor (`FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`, `CRON_SECRET`) en Preview (nunca en Producción) y QA E2E con tráfico exclusivo a `sfasatzcowqwrtgsbagh`. |

---

## BLOQUE 1 — Autenticación Móvil (`D-055` / `H-A03` / `H-A01`)

### 1.1 Alcance
- **H-A03 (`force-password-change`):** Adaptar `POST /api/auth/force-password-change` para soportar `Authorization: Bearer <access_token>` en clientes móviles (`MustChangePasswordScreen` en `apps/jat-driver`) conservando cookies SSR en Web.
- **Evaluación de H-A01 (`login` NIT/alias):** Evaluar si el piloto requiere login por NIT/alias desde Android. En `DRIVER` las cuentas usan correo; si se habilita, `/api/auth/login` devolverá `access_token` y `refresh_token` en JSON **solo** cuando el cliente envíe cabecera explícita `x-jat-transport: mobile`, manteniendo cookies `HttpOnly` en Web y preservando `M-01` rate limiting, `is_active` y `must_change_password`.
- **Renovación, revocación e inactivos en Flutter:** Validar en runtime (`Android Emulator API 37` + Staging) renovación automática de `access_token`, rechazo inmediato ante `is_active = false` / `token_valid_after` (`isJwtIssuedBeforeCutoff`), y flujo completo `must_change_password = true -> cambio -> home`.

### 1.2 Archivos Afectados
- **Backend (`apps/jat-app`, Local → Vercel Preview):**
  - `apps/jat-app/app/api/auth/force-password-change/route.ts` (pasar `request` a `requireActiveApiUser('api/auth/force-password-change', request)`, eliminar la segunda llamada cookie-only `createServerClient().auth.getUser()`, obtener `email`/`user_metadata` vía `supabaseAdmin.auth.admin.getUserById(userId)`).
  - *(Opcional si se aprueba H-A01)* `apps/jat-app/app/api/auth/login/route.ts` (respuesta Dual Transport bajo `x-jat-transport: mobile`).
- **Flutter (`apps/jat-driver`, Local):**
  - `apps/jat-driver/lib/features/auth/presentation/must_change_password_screen.dart` (formulario contraseña actual + nueva contraseña invocando `POST /api/auth/force-password-change` con `Bearer access_token` + refresh de sesión).
  - `apps/jat-driver/lib/features/auth/data/bff_auth_service.dart` (cliente HTTP para `force-password-change`).

### 1.3 Dependencias y Migraciones
- **Dependencias:** `requireActiveApiUser` con Dual Transport (`Bearer`) ya implementado localmente en `apps/jat-app/lib/auth/require-active-user.ts` (despliegue en Preview requerido).
- **Migraciones necesarias:** Ninguna (`0` cambios SQL).

### 1.4 Riesgos y Mitigación
- *Riesgo:* Romper el flujo Web de `force-password-change` al retirar `createServerClient().auth.getUser()`.
  - *Mitigación:* `requireActiveApiUser` mantiene soporte de cookies cuando no hay cabecera `Bearer`; obtener datos del usuario vía `supabaseAdmin.auth.admin.getUserById(activeCheck.ctx.userId)`.

### 1.5 Pruebas, Criterios de Aceptación y Rollback
- **Unitarias:** Mock `Bearer` vs Cookie en `force-password-change`; validación complejidad de contraseña; `AuthController` refresco y corte `token_valid_after`.
- **Integración (Preview + Emulator Staging):** `DRIVER` con `must_change_password = true` cambia contraseña desde Android → entra a `/home`; usuario desactivado (`is_active = false`) con token vigente es expulsado (`SessionRevokedException` / `AccountInactiveException`).
- **Aceptación:** `0` regresiones en login Web; cambio de contraseña funcional en Android; revocación efectiva en runtime.
- **Rollback:** Revertir `force-password-change/route.ts` (y `login/route.ts` si aplicara) y redesplegar Preview sin tocar BD.

---

## BLOQUE 2 — Backend FCM (`FASE 03 BLOQUE E` → Staging + Preview)

### 2.1 Alcance
- Promover la implementación ya validada localmente (`FASE03_BLOQUE_E_LOCAL_PASS`) a **Supabase Staging** y **Vercel Preview**:
  - Migración `20261215000006_f03_e_fcm_transactional_outbox.sql` (`user_device_tokens`, `notification_outbox` con lease `120s` + `lock_token`, `notification_outbox_event_seq`, `trg_enqueue_ride_fcm_outbox`, `register_device_token_atomic` piloto `android`, `deactivate_device_token_atomic`, `claim_notification_outbox_batch`, `mark_notification_outbox_result`).
  - Dispatcher `firebase-admin` (`lib/services/fcm-dispatcher.ts`) y rutas `/api/mobile/device-tokens`, `/api/notifications/flush`, `/api/cron/notifications-dispatch`.

### 2.2 Archivos Afectados y Entornos
- **Local (ya implementado):** `20261215000006_f03_e_fcm_transactional_outbox.sql`, su rollback, `lib/auth/require-active-user.ts`, `lib/services/fcm-dispatcher.ts`, `lib/services/rides.ts`, rutas `/api/mobile/device-tokens`, `/api/notifications/flush`, `/api/cron/notifications-dispatch`.
- **Supabase Staging (`sfasatzcowqwrtgsbagh`):** Backup previo + aplicación de `20261215000006` (`83/83`).
- **Vercel Preview (`staging`):** Configurar `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY` (o `FIREBASE_SERVICE_ACCOUNT_JSON`) y `CRON_SECRET` en entorno **Preview** (prohibido tocar Production).

### 2.3 Dependencias y Migraciones
- **Dependencias:** `BLOQUES A–D` ya en Staging (`82/82`), proyecto Firebase creado y credenciales de cuenta de servicio disponibles.
- **Migración:** `20261215000006_f03_e_fcm_transactional_outbox.sql` (`4CC26630...`).

### 2.4 Riesgos y Mitigación
- *Riesgo:* Exposición accidental de credenciales Firebase o cron sin secreto.
  - *Mitigación:* Variables solo server-side en Vercel Preview; `CRON_SECRET` validado con `401` + `assertSafeSupabaseUrl()`.

### 2.5 Pruebas, Criterios de Aceptación y Rollback
- **Unitarias / PG17:** Ya superadas (`F03_BLOQUE_E_PG17_ALL_PASS`, `test_f03_e_api_and_dispatcher_unit.mjs`, `next build` `38/38`).
- **Integración Staging + Preview:** `ROLLBACK` SQL en `sfasatzcowqwrtgsbagh` verificando trigger/outbox/ACL; HTTP real `POST /api/mobile/device-tokens` (`DRIVER` Bearer → `200`, `ios` → `400`, `anon` → `401`), `POST /api/notifications/flush` (`OPERATOR` → `200`, `DRIVER` → `403`), `POST /api/cron/notifications-dispatch` (`CRON_SECRET` → `200`, inválido → `401`).
- **Aceptación:** Envío FCM real desde Preview hacia dispositivo/emulador de prueba y `0` errores en `notification_outbox`.
- **Rollback:** Ejecutar `rollback/20261215000006_f03_e_fcm_transactional_outbox_rollback.sql` (`C8ABAB17...`) en Staging y revertir commit de código en `staging`.

---

## BLOQUE 3 — FCM Nativo Flutter (`apps/jat-driver`)

### 3.1 Alcance
- Integrar `firebase_core` y `firebase_messaging` en `apps/jat-driver` (exclusivamente Android en piloto):
  - Inicialización Firebase en `main.dart` + `google-services.json` (entorno Staging/dev).
  - Obtención de token FCM al autenticar sesión válida (`AuthStatus.authenticated`), registro vía `BffDeviceTokenRegistrar.registerAndroidToken` (`POST /api/mobile/device-tokens` con `Bearer access_token`).
  - Listener `FirebaseMessaging.instance.onTokenRefresh` para re-registrar automáticamente.
  - Handlers `onMessage` (foreground) y `onBackgroundMessage` (background/terminated) filtrando por `PersistentEventDeduplicator` (`data.event_key`, `at-least-once`).
  - Desactivación best-effort (`BffDeviceTokenRegistrar.deactivateToken`) al ejecutar `signOut()` antes de limpiar `SecureSessionStorage`.

### 3.2 Archivos Afectados (Local: `apps/jat-driver`)
- `apps/jat-driver/pubspec.yaml` (`firebase_core`, `firebase_messaging`).
- `apps/jat-driver/android/app/build.gradle.kts` & `apps/jat-driver/android/settings.gradle.kts` (plugin `com.google.gms.google-services`) + `apps/jat-driver/android/app/google-services.json` (solo app Android de desarrollo/Staging).
- `apps/jat-driver/android/app/src/main/AndroidManifest.xml` (permiso `POST_NOTIFICATIONS` Android 13+).
- `apps/jat-driver/lib/features/notifications/application/push_notification_coordinator.dart` (orquestador registro, `onTokenRefresh`, deduplicación y señal de resync hacia Realtime/Rides).
- `apps/jat-driver/lib/features/auth/application/auth_controller.dart` (hook de registro tras login/restore y desactivación antes de `signOut`).

### 3.3 Dependencias, Migraciones y Riesgos
- **Dependencias:** **BLOQUE 2** operativo en Staging/Preview y `google-services.json` del proyecto Firebase.
- **Migraciones necesarias:** Ninguna.
- **Riesgos:** Duplicados `at-least-once` o token huérfano si falla la red en logout.
  - *Mitigación:* `PersistentEventDeduplicator` persiste `event_key` antes de notificar; en backend `ON CONFLICT (fcm_token)` transfiere propiedad y `UNREGISTERED` desactiva el token.

### 3.4 Pruebas, Criterios de Aceptación y Rollback
- **Unitarias:** Mock `PushNotificationCoordinator` verificando deduplicación `event_key`, registro al autenticar y desactivación al cerrar sesión.
- **Integración (Emulator API 37 + Preview + Staging):** Push recibido en foreground, background y app terminada al asignar/reasignar/cancelar desde Central; consulta inmediata a `public.rides` como fuente de verdad (`D-056`).
- **Rollback:** Deshabilitar inicialización FCM en `main.dart` o revertir commit en `apps/jat-driver`.

---

## BLOQUE 4 — Supabase Realtime (`apps/jat-driver`)

### 4.1 Alcance
- Suscripción en `apps/jat-driver` al canal `supabase_realtime` sobre `public.rides` (ya publicado en Staging `82/82` con `REPLICA IDENTITY DEFAULT`).
- Recepción en tiempo real de nuevas asignaciones (`RIDE_ASSIGNED`), cambios de estado y señal de resync ante reasignaciones (`RT-F02-02`) o reconexión de red (`SUBSCRIBED` / `AppLifecycleState.resumed`).
- Reconciliación obligatoria contra `SELECT` de `public.rides` bajo RLS (nunca confiar únicamente en el payload del evento).

### 4.2 Archivos Afectados (Local: `apps/jat-driver`)
- `apps/jat-driver/lib/features/rides/domain/driver_ride.dart` (modelo de lectura de `public.rides`).
- `apps/jat-driver/lib/features/rides/data/driver_rides_repository.dart` (`fetchMyActiveRides()` usando RLS de `public.rides` + suscripción `RealtimeChannel` filtrada por `driver_id=eq.<myDriverId>`).
- `apps/jat-driver/lib/features/rides/application/driver_rides_controller.dart` (manejo de estado, resync automático tras reconexión WebSocket, reanudación de app o señal FCM `RIDE_ASSIGNED` / `RIDE_REASSIGNED_AWAY` / `RIDE_CANCELLED`).

### 4.3 Dependencias, Migraciones y Riesgos
- **Dependencias:** `BLOQUE D` (ya en Staging `82/82`); **BLOQUE 3** recomendado para despertar/resincronizar ante `RT-F02-02` en background.
- **Migraciones necesarias:** Ninguna.
- **Riesgos:** Desconexión silenciosa en segundo plano en Android o eventos perdidos durante microcortes.
  - *Mitigación:* Resync completo `fetchMyActiveRides()` en cada transición `SUBSCRIBED`, al volver a foreground (`AppLifecycleState.resumed`) y al recibir cualquier notificación FCM.

### 4.4 Pruebas, Criterios de Aceptación y Rollback
- **Unitarias:** `DriverRidesController` ante eventos `INSERT`/`UPDATE`, reasignación fuera del conductor (desaparece tras resync) y reconexión.
- **Integración (Staging + Emulator):** `Driver A` ve nueva carrera asignada por Central en `< 2s`; al reasignar a `Driver B`, `Driver A` deja de verla tras resync y `Driver B` la recibe; `Driver A` nunca puede consultar carreras de `Driver B` por RLS.
- **Rollback:** Revertir archivos de `features/rides/` en `apps/jat-driver`.

---

## BLOQUE 5 — Operaciones del Conductor (`BLOQUE F` + Operaciones de Carrera)

### 5.1 Alcance
- **Backend (`BLOQUE F`, Local → Supabase Staging):**
  - Migración `20261215000007_f03_f_driver_support_rpcs.sql` creando exclusivamente:
    1. `public.check_ride_ticket_eligible(p_ride_id UUID) RETURNS BOOLEAN`: `SECURITY DEFINER`, `OWNER postgres`, `SET search_path = public, pg_temp`, exige `auth.uid() IS NOT NULL`, `is_active_account()`, rechaza `service_role`, valida que la carrera pertenezca al `DRIVER` autenticado (o Central) y reutiliza `_resolve_effective_company_contract_internal` / `customers.uses_ticket_contract`, retornando únicamente `BOOLEAN`.
    2. `public.get_driver_cash_summary(p_period TEXT DEFAULT 'today', p_only_pending BOOLEAN DEFAULT FALSE) RETURNS JSONB`: `SECURITY DEFINER`, `OWNER postgres`, `SET search_path = public, pg_temp`, exige `DRIVER` activo (`auth.uid()`), resuelve `driver_id` internamente y aplica redondeo por carrera `SUM(ROUND(total_fare * 0.80, 2))` idéntico a `create_driver_settlement_atomic` (cero cálculo 80/20 en Dart).
- **Flutter (`apps/jat-driver`, Local):**
  - Integración de operaciones autorizadas sobre carreras ya asignadas (`D-056`, sin ofertas/aceptación/rechazo y sin mapas/GPS):
    - Cambiar disponibilidad (`set_driver_availability_atomic`).
    - Avanzar estado de carrera (`update_ride_status_atomic`: `assigned -> ontheway -> completed`, consultando `check_ride_ticket_eligible` para habilitar método `'Ticket'`).
    - Solicitar recargo (`request_ride_surcharge_atomic`).
    - Consultar historial (`ride_timeline` solo lectura `D-060`) y resumen/balance 80/20 (`get_driver_cash_summary` + `driver_settlements` / `driver_settlement_items`).

### 5.2 Archivos Afectados
- **Backend (`apps/jat-app`, Local → Supabase Staging):**
  - `apps/jat-app/supabase/migrations/20261215000007_f03_f_driver_support_rpcs.sql`
  - `apps/jat-app/supabase/migrations/rollback/20261215000007_f03_f_driver_support_rpcs_rollback.sql`
  - `apps/jat-app/scripts/test_f03_f_driver_support_rpcs.mjs`
- **Flutter (`apps/jat-driver`, Local):**
  - `apps/jat-driver/lib/features/rides/data/driver_rides_repository.dart` (invocación de `set_driver_availability_atomic`, `update_ride_status_atomic`, `request_ride_surcharge_atomic`, `check_ride_ticket_eligible`, lectura `ride_timeline`).
  - `apps/jat-driver/lib/features/balance/` (repositorio y UI de resumen usando `get_driver_cash_summary` + snapshots `driver_settlements`).

### 5.3 Dependencias, Migraciones y Riesgos
- **Dependencias:** **BLOQUE B** y **BLOQUE C** (ya en Staging `82/82`) + **BLOQUE 4** (Realtime en Flutter).
- **Migración:** `20261215000007_f03_f_driver_support_rpcs.sql`.
- **Riesgos:** Divergencia de redondeo entre `get_driver_cash_summary` y `create_driver_settlement_atomic` o acceso a carreras ajenas vía `check_ride_ticket_eligible`.
  - *Mitigación:* Pruebas PG17 comparando centavo a centavo contra `create_driver_settlement_atomic` y validación estricta de `driver_id = <caller_driver_id>` con `42501`.

### 5.4 Pruebas, Criterios de Aceptación y Rollback
- **PG17 (`DB` + `DB_RB`):** `check_ride_ticket_eligible` devuelve `true/false` solo para carrera propia (rechaza `42501` en carrera ajena, `anon`, `service_role`, inactivo); `get_driver_cash_summary` coincide 1:1 con `create_driver_settlement_atomic`.
- **Flutter + Emulator (Staging):** Motoquero avanza carrera `assigned -> ontheway -> completed`, solicita recargo, visualiza `ride_timeline` (sin botones de edición directa) y consulta balance 80/20 sin cálculos locales.
- **Rollback:** Ejecutar `20261215000007_f03_f_driver_support_rpcs_rollback.sql` (`DROP FUNCTION`) en Staging y revertir `features/balance/` + acciones en `features/rides/` en `apps/jat-driver`.
