# FASE02B_ANDROID_SECURITY_COMMUNICATION_AUDIT.md
## Cierre de FASE 01 y Auditoría Técnica de Seguridad y Comunicación (`apps/jat-driver` ↔ Backend JATapp)

- **Fecha:** `2026-12-15`
- **Modalidad:** Exclusivamente `READ-ONLY` sobre código, migraciones y documentación (sin cambios de código, migraciones, RLS, BD, despliegues ni commits/push).
- **Baseline Git:** `staging` @ `51c99b1e0130ed35354d25461beb31ffcc080e7d` + cambios locales de `FASE 03 BLOQUE E` (`FASE03_BLOQUE_E_LOCAL_PASS`) y `apps/jat-driver` (`FASE 01`).
- **Entorno de referencia:** Supabase Staging **`sfasatzcowqwrtgsbagh`** (`82/82` migraciones hasta `20261215000005`); Producción **`kttrzfwgccsukwkgogox`** y `apps/jat-demo` intactos.

---

## 1. Resumen Ejecutivo

### 1.1 Cierre Documental de FASE 01 (`apps/jat-driver`)
Se completaron las pruebas funcionales manuales en **Android Emulator API 37** contra **STAGING** con el usuario de prueba **`Moto 1`** (rol `DRIVER`, autenticación Supabase Auth):

| ID | Prueba | Resultado |
| :--- | :--- | :---: |
| `AUTH-M01` | Inicio de sesión con usuario `DRIVER` de Staging | **PASS** |
| `AUTH-M02` | Cerrar y reabrir aplicación con sesión activa | **PASS** |
| `AUTH-M03` | Restauración automática de sesión | **PASS** |
| `AUTH-M04` | Cerrar sesión desde la aplicación | **PASS** |
| `AUTH-M05` | Retorno a pantalla de login después del logout | **PASS** |
| `AUTH-M06` | Cerrar y reabrir aplicación con sesión cerrada | **PASS** |
| `AUTH-M07` | Permanencia en login sin sesión activa | **PASS** |

- **Resultado general FASE 01:** **`7/7 PASS`** (sumado a `flutter analyze` `0` issues, `flutter test` `14/14` y `flutter build apk --debug` OK).
- **Alcance exacto de la evidencia:** `AUTH-M01` corresponde a la autenticación previamente validada; **no se realizaron** pruebas manuales adicionales de expiración ni de renovación automática de tokens en el emulador.

### 1.2 Dictamen de Preparación FASE 02-B
El núcleo de seguridad PostgreSQL para `DRIVER` (RLS en `rides`, `ride_timeline`, `drivers`, `profiles`, `driver_settlement_items` y RPCs `reactivate_driver`, `set_driver_availability_atomic`, `update_ride_status_atomic`, `request_ride_surcharge_atomic`) está **implementado y verificado en Staging (`82/82`)**. Sin embargo, antes de habilitar módulos operativos en `apps/jat-driver`, existen **brechas de comunicación y despliegue** que deben cerrarse en orden:
1. **FCM (`BLOQUE E`)** está implementado y validado localmente (`FASE03_BLOQUE_E_LOCAL_PASS`), pero **no desplegado en Staging** ni integrado en Flutter (`firebase_messaging` / `google-services.json`).
2. **Dual Transport Auth (`D-055`)** funciona en Flutter vía Supabase Auth directo (`email + password`) y en `requireActiveApiUser` (`Bearer`), pero **`/api/auth/login` (`H-A01`)** y **`/api/auth/force-password-change` (`H-A03`)** siguen emitiendo/leyendo solo cookies SSR.
3. **Realtime en Flutter** aún **no está implementado** en `apps/jat-driver` (en Staging `public.rides` sí está publicada en `supabase_realtime` desde `BLOQUE D`).
4. **Expiración/renovación/revocación de tokens en vivo en Android** está implementada en código (`AuthController` + `isJwtIssuedBeforeCutoff`), pero **no verificada en runtime en emulador/Staging**.

---

## 2. Estado Detallado por Área Auditada

### Área A — Autenticación Móvil (`D-055`)

| Subcomponente | Estado | Evidencia Real |
| :--- | :--- | :--- |
| Login `email + password` vía Supabase Auth (`GoTrue`) | **Implementado y verificado** | `apps/jat-driver/lib/features/auth/data/supabase_auth_gateway.dart` (`signInWithPassword`); QA manual `AUTH-M01` (`Moto 1`, Staging). |
| Persistencia segura de `access_token` y `refresh_token` | **Implementado y verificado** | `apps/jat-driver/lib/core/storage/secure_session_storage.dart` (`FlutterSecureStorage` + `SecureSupabaseLocalStorage`); QA `AUTH-M02..07` + `flutter test`. |
| Restauración de sesión al reabrir app | **Implementado y verificado** | `AuthController.restoreSession()` (`auth_controller.dart`); QA `AUTH-M02`, `AUTH-M03`. |
| Logout y limpieza de almacenamiento seguro | **Implementado y verificado** | `AuthController.signOut()` + `SecureSessionStorage.clearAll()`; QA `AUTH-M04..07`. |
| Validación de cuenta activa, rol `DRIVER`, `drivers.status != 'baja'` y corte `iat < token_valid_after` | **Implementado pero no verificado en runtime Android** | `SupabaseAuthGateway.validateActiveDriverAccount()` (`supabase_auth_gateway.dart`) y `isJwtIssuedBeforeCutoff()` (`driver_session.dart`); probado solo con unit tests mock (`auth_and_session_test.dart`). |
| Renovación automática (`tokenRefreshed`) y manejo de expiración/revocación en vivo | **Implementado pero no verificado en runtime Android** | `SupabaseBootstrap` (`autoRefreshToken: true`) + `AuthController._handleSessionEvent()`; **no probado** en emulador con expiración real de JWT ni con `deactivate` administrativo en Staging. |
| Dual Transport en `requireActiveApiUser` (`Authorization: Bearer`) | **Implementado y verificado localmente** | `apps/jat-app/lib/auth/require-active-user.ts` (adaptado en `BLOQUE E`, validado en `test_f03_e_api_and_dispatcher_unit.mjs`); **no desplegado en Vercel Preview**. |
| Dual Transport JSON en `/api/auth/login` (`H-A01`: NIT/alias) | **Pendiente / No implementado** | `apps/jat-app/app/api/auth/login/route.ts:163-177` solo devuelve perfil + cookies SSR; no entrega `access_token`/`refresh_token` en JSON. |
| Dual Transport `Bearer` en `/api/auth/force-password-change` (`H-A03`) | **Pendiente / No implementado** | `apps/jat-app/app/api/auth/force-password-change/route.ts:16,21-28` llama `requireActiveApiUser` sin `request` y vuelve a llamar `createServerClient().auth.getUser()` (solo cookies). |

### Área B — Seguridad y Autorización (`DRIVER` RLS, RPCs y Protección Directa)

| Subcomponente | Estado | Evidencia Real |
| :--- | :--- | :--- |
| Aislamiento `rides` para `DRIVER` | **Implementado y verificado** | `rides_select_policy` (`20261210000002`, `BLOQUE B/C/D`); solo carreras con `driver_id` propio (`A2` eliminó acceso a `pending` globales). |
| Aislamiento `ride_timeline` (`SELECT` propio, escritura bloqueada) | **Implementado y verificado** | `20261215000004_f03_c_rls_and_data_access_hardening.sql:20-53` (`REVOKE UPDATE/DELETE`, `INSERT` solo Central activa + `actor_id = auth.uid()`); validado en Staging (`task-8229`). |
| Aislamiento `driver_settlement_items` | **Implementado y verificado** | `20261215000004:58-85` (`SELECT` propio; `REVOKE` escritura); validado en Staging (`STAGING_E_AND_F_SQL_PASS`). |
| Protección de `profiles` (9 cols sensibles + `role`) | **Implementado y verificado** | `protect_profile_security_columns()` y `enforce_profile_update_security()` (`20261202000001`). **Riesgo menor:** `profiles_update_policy` permite auto-edición de `full_name`, `phone`, `avatar_url` sin `GRANT UPDATE(col)` explícito (`H-B03`, marcado `NEEDS_VALIDATION`). |
| RPCs operativas de `DRIVER` (`set_driver_availability_atomic`, `update_ride_status_atomic`, `request_ride_surcharge_atomic`) | **Implementado y verificado** | `20261210000002:21-80` y `20261215000002` (`auth.uid()`, `is_active_account()`, `get_user_role() = 'DRIVER'`, rechazo `service_role`, `42501`); validado en PG17 y Staging (`FASE03_FUNCTIONAL_VALIDATION_PASS`). |
| Revisión `reactivate_driver(uuid)` | **Implementado y verificado** | `20261215000001_f03_a_reactivate_driver_hardening.sql:17-55`; `REVOKE PUBLIC, anon`, `GRANT authenticated, service_role`; exige `SUPERADMIN/ADMIN/SUPERVISOR` + `is_active_account()`; `DRIVER` y `OPERATOR` reciben `403` (`42501`) en Staging (`STAGING_BLOQUE_A_PASS`). |
| RPCs soporte Android (`check_ride_ticket_eligible`, `get_driver_cash_summary`) | **No implementado (`BLOQUE F`)** | Documentado en `ANDROID_DRIVER_AND_ONBOARDING_DISCOVERY.md` (`H-E02`, `H-F01/H-F02`). |

### Área C — Supabase Realtime

| Subcomponente | Estado | Evidencia Real |
| :--- | :--- | :--- |
| Publicación `supabase_realtime` acotada a `public.rides` (`REPLICA IDENTITY DEFAULT`) | **Implementado y verificado en Staging** | `20261215000005_f03_d_realtime_rides_publication.sql` (`82/82`); validado en Staging (`task-8229`, `RT-F02-02`: `Driver A` recibe `0` eventos al reasignar a `Driver B`). |
| Suscripción Realtime en `apps/jat-driver` | **No implementado** | `apps/jat-driver` no contiene aún cliente/suscripción `RealtimeChannel` para `public.rides`. |
| Recuperación tras desconexiones y reconciliación con backend (`D-056`) | **No implementado** | Pendiente implementar resync (`SELECT` sobre `public.rides` bajo RLS) al reconectar WebSocket o recibir señal FCM. |
| **Brecha conocida `RT-F02-02`:** `Driver A` desplazado en reasignación | **Identificado y cubierto por diseño (`BLOQUE E`)** | RLS impide a `Driver A` recibir el evento `UPDATE` Realtime cuando `driver_id` cambia a `Driver B`; se mitiga con `RIDE_REASSIGNED_AWAY` vía FCM (`BLOQUE E`) + resync desde `public.rides`. |

### Área D — Firebase Cloud Messaging (FCM)

| Subcomponente | Estado | Evidencia Real |
| :--- | :--- | :--- |
| Outbox transaccional (`user_device_tokens`, `notification_outbox`, `trg_enqueue_ride_fcm_outbox`, RPCs `claim`/`mark`/`register`/`deactivate`) | **Implementado y verificado localmente (NO en Staging)** | `20261215000006_f03_e_fcm_transactional_outbox.sql` + `test_f03_e_fcm_transactional_outbox.mjs` (`F03_BLOQUE_E_PG17_ALL_PASS`); **pendiente aplicar en Staging (`82/82`)**. |
| Dispatcher servidor (`firebase-admin`) y endpoints (`/api/mobile/device-tokens`, `/api/notifications/flush`, `/api/cron/notifications-dispatch`) | **Implementado y verificado localmente (NO desplegado)** | `fcm-dispatcher.ts` + 3 rutas en `apps/jat-app/app/api/`; validado con unit mocks y `next build` (`38/38`); **sin push a `origin/staging` ni variables `FIREBASE_*` / `CRON_SECRET` en Vercel Preview**. |
| Seguridad del registro de tokens (`platform = 'android'` piloto, `auth.uid()`, RLS `SELECT` propio) | **Implementado y verificado localmente** | `register_device_token_atomic` rechaza `ios`/`anon`/`service_role` y cuentas inactivas; `user_device_tokens` bloquea escritura directa (`PG17` `PASS`). |
| Contratos Flutter (`PersistentEventDeduplicator`, `BffDeviceTokenRegistrar`) | **Implementado y verificado por unit tests** | `apps/jat-driver/lib/features/notifications/` (`14/14` tests); `BffDeviceTokenRegistrar` sin pruebas HTTP reales contra Preview aún. |
| Integración nativa Android (`firebase_messaging`, `firebase_core`, `google-services.json`, `onTokenRefresh`, foreground/background handlers) | **No implementado** | Ausente en `apps/jat-driver/pubspec.yaml` y `apps/jat-driver/android/`. |
| Entrega real end-to-end de notificaciones push | **Pendiente** | Bloqueada hasta desplegar `BLOQUE E` en Staging/Preview, provisionar credenciales Firebase y cablear `firebase_messaging` en `apps/jat-driver`. |

---

## 3. Hallazgos Clasificados por Severidad

| ID | Severidad | Área | Hallazgo | Estado |
| :--- | :---: | :---: | :--- | :--- |
| **`F02B-CRIT-01`** | **ALTA** | FCM / Realtime | **`BLOQUE E` no desplegado en Staging/Preview y `firebase_messaging` ausente en Flutter:** Sin FCM activo, un conductor desplazado por reasignación (`RT-F02-02`) o con la app en background no recibe aviso de asignación/reasignación. | Implementado local (`BLOQUE E`), no desplegado; Flutter pendiente. |
| **`F02B-HIGH-01`** | **ALTA** | Auth (`D-055`) | **`/api/auth/force-password-change` (`H-A03`) solo acepta cookies SSR:** Un `DRIVER` con `must_change_password = true` queda bloqueado en `MustChangePasswordScreen` sin poder completar el cambio desde Android. | Pendiente en `apps/jat-app`. |
| **`F02B-MED-01`** | **MEDIA** | Auth (`D-055`) | **Expiración, refresh y revocación en vivo no probados en emulador:** `AuthController` implementa manejo de `tokenRefreshed`, `sessionExpired` y `token_valid_after`, pero falta validación runtime en Android contra Staging. | Implementado, no verificado en runtime. |
| **`F02B-MED-02`** | **MEDIA** | Auth (`D-055`) | **`/api/auth/login` (`H-A01`) no retorna tokens JSON:** Limita el login móvil a correo electrónico directo en GoTrue; impide login por alias/NIT desde Flutter si algún conductor lo requiere. | Pendiente en `apps/jat-app`. |
| **`F02B-MED-03`** | **MEDIA** | Realtime | **Suscripción Realtime y resync tras reconexión no implementados en `apps/jat-driver`:** Necesarios para FASE 02 operativa. | No implementado. |
| **`F02B-MED-04`** | **MEDIA** | Negocio (`BLOQUE F`) | **Faltan RPCs `check_ride_ticket_eligible` y `get_driver_cash_summary`:** Requeridas antes de habilitar cierre de carreras Ticket y balance 80/20 en Android. | No implementado (`BLOQUE F`). |
| **`F02B-LOW-01`** | **BAJA** | RLS (`H-B03`) | **`profiles_update_policy` sin `GRANT UPDATE(col)` explícito:** Aunque los triggers protegen las 9 columnas sensibles + `role`, conviene validar privilegios columnares en Staging (`V3-04`). | Riesgo mitigado por triggers; pendiente verificación formal. |

---

## 4. Dependencias entre Componentes y Riesgos para el Piloto Android

### Dependencias Críticas
1. **Desbloqueo de `MustChangePasswordScreen`:** `apps/jat-driver` (`MustChangePasswordScreen`) → requiere `H-A03` (`force-password-change` con `Authorization: Bearer`) en `apps/jat-app`.
2. **Push FCM completo:** `20261215000006` en Staging + variables `FIREBASE_*`/`CRON_SECRET` en Vercel Preview + `apps/jat-app` (`BLOQUE E`) → `BffDeviceTokenRegistrar` + `firebase_messaging` + `google-services.json` en `apps/jat-driver`.
3. **Flujo operativo de carreras (FASE 02):** `public.rides` en `supabase_realtime` (ya en Staging) + `update_ride_status_atomic`/`request_ride_surcharge_atomic` (ya en Staging) + `check_ride_ticket_eligible` (`BLOQUE F`).

### Riesgos para el Piloto Android
1. **Conductor con contraseña temporal bloqueado:** Sin `H-A03`, cualquier cuenta nueva con `must_change_password = true` no podrá salir de `MustChangePasswordScreen` desde el teléfono.
2. **Pérdida silenciosa de asignaciones en background (`RT-F02-02`):** Sin `BLOQUE E` desplegado y `firebase_messaging` integrado, el piloto dependerá de que la app esté abierta en primer plano con Realtime activo.
3. **Tokens revocados sin prueba E2E móvil:** Si se da de baja (`is_active = false` / `token_valid_after`) a un conductor con sesión abierta en Android, el corte está codificado pero no probado aún en dispositivo real.

---

## 5. Plan de Remediación Recomendado (Sin Implementar)

1. **Paso 1 (Backend `BLOQUE E` → Staging):** Solicitar autorización para commit/push de `BLOQUE E`, aplicar `20261215000006_f03_e_fcm_transactional_outbox.sql` en Supabase Staging (`sfasatzcowqwrtgsbagh`) y configurar `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY` y `CRON_SECRET` en Vercel Preview.
2. **Paso 2 (Auth Dual Transport `H-A03` y opcional `H-A01`):** Adaptar `/api/auth/force-password-change` para aceptar `req` en `requireActiveApiUser(..., req)` y evitar la segunda llamada cookie-only a `createServerClient().auth.getUser()`, habilitando el cambio de contraseña desde `apps/jat-driver`.
3. **Paso 3 (Pruebas Runtime Auth en Android Emulator):** Ejecutar pruebas manuales/automatizadas en Staging para: (a) expiración/refresh de `access_token`, (b) revocación vía `is_active = false` + `token_valid_after`, y (c) cambio de contraseña obligatorio.
4. **Paso 4 (Módulo Operativo Android + FCM + `BLOQUE F`):** Implementar `BLOQUE F` en backend y, en `apps/jat-driver`, integrar `RealtimeChannel` sobre `public.rides` (con resync ante reconexión) y `firebase_messaging` + `PersistentEventDeduplicator`.

---

## 6. Pruebas Necesarias para Validar las Correcciones

- **Auth Runtime Android (Staging):** Refresh automático tras expiración de `access_token`; rechazo inmediato (`SessionRevokedException` / `AccountInactiveException` + limpieza de `SecureSessionStorage`) al desactivar usuario en WebAdmin; flujo completo `must_change_password = true -> cambio -> home`.
- **FCM E2E (Staging + Emulator API 37):** `POST /api/mobile/device-tokens` con Bearer JWT (`200`), rechazo `platform = 'ios'` (`400`), asignación desde Central → push recibido en foreground y background/terminated, reasignación `Driver A -> Driver B` (`RIDE_REASSIGNED_AWAY` + `RIDE_ASSIGNED`), deduplicación de `event_key` duplicado y `DELETE` al cerrar sesión.
- **Realtime & Resync Android:** Recepción de nueva carrera asignada, desconexión simulada de red + reconexión con resync desde `public.rides` bajo RLS, y aislamiento verificado entre `Driver A` y `Driver B`.
