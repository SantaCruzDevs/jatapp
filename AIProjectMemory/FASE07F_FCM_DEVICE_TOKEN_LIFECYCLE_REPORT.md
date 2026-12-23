# FASE 07F — FCM DEVICE TOKEN LIFECYCLE HARDENING

**Fecha:** `2026-12-23`  
**Rama:** `staging` · **HEAD base:** `27709052e7501210b2ff426b95678be493577cc1` *(sin commits, push ni deployments)*  
**Estado:** **`PASS`** · **Staging (`sfasatzcowqwrtgsbagh`):** Migración `20261223000001` aplicada y `13/13` pruebas aprobadas  
**Producción (`kttrzfwgccsukwkgogox`), Vercel, Firebase y `apps/jat-demo`:** INTACTOS

---

## 1. Hallazgos Confirmados vs Hipótesis Descartadas

### Hallazgos Confirmados
1. **Causa raíz exacta del HTTP 403 (`42501`) en FASE 07E:** En `public.user_device_tokens` de Staging existía la fila `68847f9a-a1f3-46ac-9c4d-c2e7964af02d` (`profile_id = 236ab573-dbea-40e9-866a-948f099b7e5e`, `Pancho Villa` / `santacruzdevs.team@gmail.com` de FASE 07B Bloque 4), con `is_active = true`, `device_id = null`, `token_sha256_12 = a62b94a53b46`, `last_seen_at = 2026-12-22T17:08:09.776204+00:00`. Durante la limpieza de FASE 07B Bloque 4 se eliminó su fila en `drivers` y `auth.sessions`, pero quedó activa su asociación en `user_device_tokens`.
2. **Brechas del modelo anterior:**
   - Flutter no enviaba `installation_id` (`deviceId` siempre `null`).
   - `register_device_token_atomic` no distinguía entre un propietario activo válido y un propietario huérfano/inactivo/sin conductor operativo, bloqueando indefinidamente el dispositivo con `42501`.
   - `onTokenRefresh` no revocaba el token previo de la misma `(profile_id, installation_id)`.
   - `POST /api/auth/logout` (FASE 05) revocaba sesiones (`token_valid_after`), pero dejaba `user_device_tokens.is_active = true`.
   - Flutter trataba HTTP `403` como `NetworkOrServerException` con reintento en lugar de un conflicto tipado (`DeviceTokenConflictException`).

### Hipótesis Descartadas
- **Descartada:** Migración a Firebase Installation IDs (`firebase_app_installations`) — innecesaria; un `installation_id` UUID v4 generado localmente con `Random.secure()` y persistido en `FlutterSecureStorage` (`InstallationIdentityStore`) cubre el ciclo de vida exacto de la instalación sin dependencias nativas adicionales.
- **Descartada:** Debilitar el índice `UNIQUE(fcm_token)` o permitir apropiación silenciosa entre cuentas activas.

---

## 2. Cambios Implementados

1. **Base de Datos — Migración [20261223000001_f07f_fcm_device_token_lifecycle.sql](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-app/supabase/migrations/20261223000001_f07f_fcm_device_token_lifecycle.sql) (+ [rollback](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-app/supabase/migrations/rollback/20261223000001_f07f_fcm_device_token_lifecycle_rollback.sql)):**
   - Columnas `installation_id TEXT`, `revoked_at TIMESTAMPTZ`, `revocation_reason TEXT` e índice parcial `idx_user_device_tokens_profile_install_active`.
   - `register_device_token_atomic(p_fcm_token, p_platform, p_device_id, p_installation_id, p_takeover)`:
     - Exige `DRIVER` activo con fila operativa en `drivers` (`status <> 'baja'`) y `is_active_account() IS TRUE`.
     - Mantiene `42501` anti-hijacking cuando el propietario previo es un `DRIVER` activo válido (`token_valid_after <= last_seen_at`) y `p_takeover IS NOT TRUE`.
     - Reclama automáticamente tokens de propietarios huérfanos/inactivos (`STALE_OWNER_RECLAIMED`).
     - Soporta cambio explícito de cuenta (`EXPLICIT_DEVICE_TAKEOVER`) cuando `p_takeover = TRUE` y `p_installation_id` está presente.
     - Revoca tokens anteriores de la misma `(profile_id, installation_id)` al rotar (`TOKEN_ROTATED`).
   - `deactivate_device_token_atomic(p_fcm_token, p_installation_id)` registra `revoked_at` y `revocation_reason = 'USER_LOGOUT'`.
   - **Aplicada en Supabase Staging (`sfasatzcowqwrtgsbagh`)** y registrada en `supabase_migrations.schema_migrations`.

2. **Backend BFF (`apps/jat-app`):**
   - [device-tokens/route.ts](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-app/app/api/mobile/device-tokens/route.ts): acepta `installation_id` y `takeover`, y retorna `code: 'TOKEN_OWNED_BY_OTHER_ACTIVE_USER'` en HTTP `403`.
   - [logout/route.ts](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-app/app/api/auth/logout/route.ts): desactiva best-effort `user_device_tokens` del usuario con `revocation_reason = 'GLOBAL_LOGOUT'` sin alterar FASE 05.

3. **Flutter (`apps/jat-driver`):**
   - [app_exception.dart](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-driver/lib/core/errors/app_exception.dart): `DeviceTokenConflictException`.
   - [fcm_contract.dart](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-driver/lib/features/notifications/domain/fcm_contract.dart): `InstallationIdentityStore` (`jat_driver.install.installation_id.v1`).
   - [bff_device_token_registrar.dart](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-driver/lib/features/notifications/data/bff_device_token_registrar.dart) y [notification_controller.dart](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-driver/lib/features/notifications/application/notification_controller.dart): envío de `installation_id`, manejo sin reintento de `403` (`pendingDeviceTakeoverToken`) y método explícito `confirmDeviceTakeover()`.
   - Actualizados 10 archivos de test doubles + ampliado [notifications_fcm_test.dart](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-driver/test/notifications_fcm_test.dart).

---

## 3. Pruebas Ejecutadas y Evidencias

- **WebApp (`apps/jat-app`):** `npx tsc --noEmit` (`0`), `npm run lint` (`0` errores, `5` warnings preexistentes).
- **Flutter (`apps/jat-driver`):** `flutter analyze` (`No issues found!`), `flutter test` (**`88/88 All tests passed!`**).
- **Suite en Staging (`sfasatzcowqwrtgsbagh` + BFF local `:3106`, `13/13 PASS`):**
  1. Registro inicial (`200`) · 2. Repetido idempotente (`200`, `rotated_count=0`) · 3. Actualización metadata (`200`) · 4. Rotación (`200`, `rotated_count=1`, `TOKEN_ROTATED`) · 5. Logout FASE 05 (`200`, `GLOBAL_LOGOUT`) · 6. Re-login mismo usuario (`200`) · 7. Cambio explícito de cuenta `takeover=true` (`200`, `explicit_takeover=true`) · 8. Intento de apropiación sin takeover (`403` `TOKEN_OWNED_BY_OTHER_ACTIVE_USER`) · 9. Concurrencia (`200`/`200`) · 10. Reintento tras falla de red (`200`) · 11. Usuario inactivo (`403`) · 12. Token desactivado (`200`) · 13. Sin sesión (`401`).
- **Limpieza:** Eliminados todos los actores, conductores, sesiones, `auth_logout_operations` y `user_device_tokens` sintéticos de las 13 pruebas. En Staging permanecen únicamente los `2` registros preexistentes (`68847f9a-...` de FASE 07B Bloque 4 y `210535ea-...` inactivo de `Moto 2`).

---

## 4. Riesgos Residuales y Pendientes Reales

- **Pendiente de despliegue a Vercel Preview:** Las rutas BFF modificadas (`/api/mobile/device-tokens`, `/api/auth/logout`) están probadas en local contra Supabase Staging, pero no están desplegadas en Vercel Preview (`staging.motojat.santacruzdevs.com`) porque esta sesión prohíbe commits, push y deployments. *(Nota: la migración ya aplicada en Staging DB sí permite reclamar automáticamente el token huérfano `68847f9a-...` incluso antes del próximo deploy).*
- **Pendiente físico:** Validación en dispositivo Android físico con entrega real de notificación push FCM tras cambio de cuenta.
