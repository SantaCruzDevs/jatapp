# FASE 07B — BLOQUE 4: IMPLEMENTACIÓN GOOGLE OAUTH (STAGING)

**Fecha:** `2026-12-22`  
**Estado:** **`COMPLETED`** *(E2E interactivo completo verificado en `emulator-5554` contra Supabase Staging `sfasatzcowqwrtgsbagh`)*  
**Rama:** `staging` · **HEAD:** `b51bcb5c7ab2be3c79db2cdc2b1c2ee020d430cc` *(sin commits/push)*  
**Staging:** `sfasatzcowqwrtgsbagh` · **Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo`:** INTACTOS

---

## 1. Configuración Externa Verificada (Staging)

- **Google Cloud:** Proyecto `MotoJAT Staging` (`motajat-staging`), Audience External (`Testing`), OAuth Client ID Web Application con callback `https://sfasatzcowqwrtgsbagh.supabase.co/auth/v1/callback`. *(Ningún secreto almacenado en repositorio ni documentación).*
- **Supabase Staging (`sfasatzcowqwrtgsbagh`):** `/auth/v1/settings` confirma `external.google = true`, `external.email = true`, `mailer_autoconfirm = false`. Redirect URL autorizada: **`bo.motojat.jatdriver://login-callback`**.

---

## 2. Causa Raíz Detectada y Corrección en Primer Intento

- **Hallazgo:** El primer APK Debug se compiló con `--dart-define=JAT_BFF_URL=...` en lugar de **`BFF_BASE_URL`** ([env_config.dart](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-driver/lib/core/config/env_config.dart)), dejando `bffBaseUrl` vacío. Además, `_tryEnterOnboardingOrReject` mostraba `fallbackMessage` (`"No se encontró un perfil válido para esta cuenta."`) ante fallos de red/URI contra el BFF.
- **Corrección:** Validación explícita de `BFF_BASE_URL`, mensaje claro de conectividad (`"No se pudo verificar el estado de registro con el servidor. Verifique su conexión e intente nuevamente."`) sin cerrar innecesariamente la sesión ante errores transitorios/5xx ni permitir acceso a `/home`, y recompilación con `JAT_ENV=staging` + `BFF_BASE_URL=http://10.0.2.2:3105`.

---

## 3. Cambios Implementados (`apps/jat-driver`)

| Archivo | Cambio realizado |
| :--- | :--- |
| `android/app/src/main/AndroidManifest.xml` | `<intent-filter>` `VIEW`/`DEFAULT`/`BROWSABLE` para `bo.motojat.jatdriver://login-callback` (manteniendo `applicationId = bo.motojat.jat_driver`) + `<queries>` `https`. |
| `lib/core/network/supabase_bootstrap.dart` | Declaración explícita `authFlowType: AuthFlowType.pkce` con `SecureSupabaseLocalStorage` (`FlutterSecureStorage`). |
| `lib/features/auth/domain/auth_gateway.dart` | Agregado `AuthSessionEventType.signedIn`, `signInWithGoogle()`, `validateSessionForSignIn()`. |
| `lib/features/auth/data/supabase_auth_gateway.dart` | `googleOAuthRedirectUri = 'bo.motojat.jatdriver://login-callback'`, `signInWithGoogle()` con `OAuthProvider.google` + `LaunchMode.externalApplication`, mapeo de `AuthChangeEvent.signedIn`. |
| `lib/features/auth/application/auth_controller.dart` | `signInWithGoogle()`, manejo de `AuthSessionEventType.signedIn` con guarda `_isManualSignIn` / `_isProcessingSignedIn`, mejora de `_tryEnterOnboardingOrReject`, derivación unificada `CLIENT_USER` inactivo → `/onboarding`, `DRIVER` activo → `/home`, bloqueo `ACCOUNT_ALREADY_ACTIVE` (`D-067`), FASE 05 `SessionRevokedException`. |
| `lib/features/auth/presentation/login_screen.dart` | Botón **"Continuar con Google"** + `WidgetsBindingObserver` para reanudar limpio ante cancelación. |
| `lib/features/onboarding/presentation/register_account_screen.dart` | Botón **"Continuar con Google"** convergente + `WidgetsBindingObserver`. |
| `test/driver_onboarding_test.dart` (+ 11 stubs de test doubles) | 5 pruebas unitarias nuevas de Bloque 4 (Google OAuth + error de red BFF). |

---

## 4. Pruebas Ejecutadas y Evidencia E2E Completa

| Prueba | Resultado | Evidencia |
| :--- | :---: | :--- |
| `flutter analyze` | `PASS` | `No issues found!` |
| `flutter test` | `PASS` | **`83/83 All tests passed!`** (incluye FASE 05, FCM, Realtime, email/password y 5 tests Bloque 4) |
| Build Debug Staging (`JAT_ENV=staging`, `BFF_BASE_URL=http://10.0.2.2:3105`) | `PASS` | `APK_BUILD=0`, instalado en `emulator-5554` |
| Flujo E2E completo Google OAuth (`santacruzdevs.team@gmail.com`) | `PASS` | `Google OAuth (Chrome)` → `bo.motojat.jatdriver://login-callback` PKCE → `handle deeplink uri` → `CLIENT_USER` inactivo (`236ab573-...`) → `/onboarding` → datos + 2 fotos privadas en Storage → `APPROVED` (Móvil `#55`, `offline` `D-068`) |
| Logout global (FASE 05) + Re-login por Google OAuth | `PASS` | `DELETE /api/mobile/device-tokens` (`200`), `Signing out user with scope: local`, `token_valid_after = 2026-12-22 17:08:01+00` (`auth_logout_operations = 1`), nuevo login Google (`13:08:05.850 handle deeplink uri`) → `/home` (`Móvil #55`, `NO DISPONIBLE`), Realtime `SUBSCRIBED`, FCM `POST /api/mobile/device-tokens` (`200 OK`) |
| Cancelación en navegador (`Back`) y deep link inválido | `PASS` | Retorna limpio a `LoginScreen` sin bloquearse |
| Validación visual Bloque 2 (`/admin/users`) | `PASS` | Verificado en navegador real (`0` errores 500/JS, `Móvil #22`) |

---

## 5. Limpieza Controlada y Estado Final de Staging (`sfasatzcowqwrtgsbagh`) y Git

- **Limpieza ejecutada para `236ab573-dbea-40e9-866a-948f099b7e5e` (`santacruzdevs.team@gmail.com`):**
  - Eliminadas las `2` fotografías de Storage (`driver-onboarding-docs`: `STORAGE_RM_COUNT=2`).
  - Eliminadas sesiones (`auth.sessions = 0`), `auth_logout_operations`, solicitud (`0fc28914-...`, `drr_total = 0`) y conductor (`0ca54a93-...`, `drivers = 21`, **Móvil `#55` liberado**).
  - **Restricción de auditoría inmutable documentada:** `public.profiles` (`40`) y `auth.users` (`40`) conservan el registro `236ab573-...` porque `user_lifecycle_audit_log_target_profile_id_fkey` (`ON DELETE RESTRICT`) protege el registro de auditoría inmutable `f13664d0-89f5-4d92-aeae-7abf89e6d276` (`ONBOARDING_APPROVED`), el cual no se eliminó para preservar la integridad de auditoría. Al haberse eliminado `drivers` y `auth.sessions`, la cuenta no tiene móvil ni sesiones activas ni acceso a `/home`.
- **BFF local `:3105`:** detenido y puerto verificado libre.
- **Git:** rama `staging`, `HEAD = b51bcb5c7ab2be3c79db2cdc2b1c2ee020d430cc`, `0` commits, `0` push. Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo` intactos.
