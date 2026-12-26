# FASE 08 — VALIDACIÓN POST-IMPLEMENTACIÓN DEL BLOQUE 3
## Auditoría de Sesiones, Multiperfil y Preparación para Staging Remoto

**Fecha:** 2026-12-25  
**Rama:** `staging`  
**HEAD / origin/staging:** `e4f4952d50046bfa50e0a1884c054fea30f79b3e` (`0/0`)  
**Modalidad:** Auditoría de validación post-implementación (sin modificar código, SQL, Vercel, Supabase ni Firebase; sin iniciar Bloque 4)  
**Dictamen final:** **`PASS WITH OBSERVATIONS`**

---

## 1. Estado Git (`CONFIRMADO`)

- **Rama activa:** `staging`, `HEAD = origin/staging = e4f4952d50046bfa50e0a1884c054fea30f79b3e`.
- **Cambios staged:** `0` (`git diff --cached --name-only` vacío).
- **Cambios unstaged (Bloque 2 + Bloque 3 + previos preservados):**
  - Backend (`apps/jat-app`): `app/api/auth/accept-invitation/route.ts`, `app/api/company/rides/route.ts`, `lib/auth/require-active-user.ts`, `lib/services/corporate-rides.ts`.
  - Flutter (`apps/jat-driver`): `android/app/src/main/AndroidManifest.xml`, `android/app/src/main/kotlin/bo/motojat/jat_driver/MainActivity.kt`, `lib/app/app.dart`, `lib/app/router.dart`, `lib/core/config/env_config.dart`, `lib/features/auth/application/auth_controller.dart`, `lib/features/auth/data/supabase_auth_gateway.dart`, `lib/features/auth/domain/driver_session.dart`, `test/env_config_test.dart`.
  - ProjectBrain: `AIProjectMemory/HANDOFF_PACKET.md`, `AIProjectMemory/NEXT_SESSION.md`.
- **Archivos untracked de FASE 08:** `AIProjectMemory/FASE08_BLOCK0..3*.md`, `apps/jat-app/lib/supabase/user-scoped.ts`, `apps/jat-app/app/api/company/context/route.ts`, `apps/jat-app/app/api/company/rides/[id]/route.ts`, `apps/jat-app/app/api/company/rides/[id]/ticket/route.ts`, `apps/jat-app/scripts/test_f08_b2_corporate_dual_transport.mjs`, `apps/jat-driver/lib/features/corporate/{domain/corporate_context.dart,data/corporate_bff_service.dart,data/pending_invitation_store.dart,presentation/corporate_home_screen.dart}`, `apps/jat-driver/test/features/corporate/corporate_auth_and_navigation_test.dart`.

---

## 2. Auditoría de Sesiones (`CONFIRMADO`)

- **`driver_session.dart`:** `AppSession` (`DriverSession` | `CorporateSession`) mantiene intactos `DriverSession` y `DriverProfileInfo`. `AuthState` separa explícitamente `session` (`DriverSession?`) y `corporateSession` (`CorporateSession?`), exponiendo `activeSession` y `activeTokens`.
- **`supabase_auth_gateway.dart`:** `_validateActiveDriverAccountInternal` verifica `profiles` (`is_active`, `token_valid_after`, `role`) antes de consultar `drivers`. Si `role == 'CLIENT_USER'` e `is_active == true`, lanza `_CorporateRoleDetected` -> `CorporateCandidateException` con `tokens`, `mustChangePassword` y `tokenValidAfter`.
- **`auth_controller.dart`:** Ningún fallo en `_resolveCorporateOrInvitation` permite entrar a `/home` o `/company/home`; cualquier `401` o `403` limpia `SecureSessionStorage`, llama `_gateway.signOut()` y transiciona a `AuthStatus.unauthenticated`.

---

## 3. Auditoría `DRIVER` (`CONFIRMADO`)

- Login Email/Password y Google OAuth PKCE conservan `DriverSession` y `AuthStatus.authenticated`.
- `restoreSession`, `tokenRefreshed`, `signOut` (FASE 05 + desactivación FCM) y `GoRouter` (`/home`, `/history`, `/balance`, `/tickets`, `/rides/:id`) permanecen intactos.
- `NotificationController` se sincroniza exclusivamente para `DriverSession`, sin impacto corporativo.

---

## 4. Auditoría `PRIMARY_ADMIN` (`CONFIRMADO`)

- `CLIENT_USER` activo resuelve `CorporateCandidateException` -> `GET /api/company/context` (Bearer) -> `CorporateProfileInfo` con `corporateRole: CorporateRole.primaryAdmin`, `companyId`, `rootCompanyId`, `ticketAllowed`, `favoriteDriversEnabled`.
- Enruta exclusivamente a `/company/home` (`CorporateHomeScreen`).
- `restoreSession`, `tokenRefreshed` y `signOut` (FASE 05 `logoutGlobal`) funcionan sobre `CorporateSession`.

---

## 5. Auditoría `REQUESTER` (`CONFIRMADO`)

- Mismo flujo que `PRIMARY_ADMIN`, resolviendo `corporateRole: CorporateRole.requester` estrictamente desde el BFF (`GET /api/company/context`), nunca desde metadata local.
- Sin privilegios adicionales respecto a WebApp.

---

## 6. Restauración y Renovación (`CONFIRMADO` + `OBSERVACIÓN`)

1. **`DRIVER` nunca restaura `CorporateSession` (`CONFIRMADO`):** `restoreSession` valida `profiles.role` en Supabase y `AuthState.authenticated` solo recibe `DriverSession`.
2. **`CLIENT_USER` nunca restaura `DriverSession` (`CONFIRMADO`):** `role == 'CLIENT_USER'` siempre lanza `CorporateCandidateException` (activo) u `OnboardingCandidateException` (inactivo).
3. **Cambio de cuenta (`CONFIRMADO`):** `signOut` limpia `SecureSessionStorage`, `PendingInvitationStore` (salvo preservación explícita) y resetea `AuthState.unauthenticated` (`session = null`, `corporateSession = null`).
4. **Token revocado (`CONFIRMADO`):** `isJwtIssuedBeforeCutoff` en gateway + `requireActiveApiUser` en `/api/company/context` (`401`) disparan `signOut`.
5. **Eventos y concurrencia (`OBSERVACIÓN`):**
   - **OBS-01 (Baja):** `restoreSession()` no establece un flag `_isRestoringSession` equivalente a `_isManualSignIn`; si Supabase emitiera `AuthSessionEventType.signedIn` mientras `restoreSession` está en curso (`AuthStatus.loading`), `_handleSessionEvent(signedIn)` podría ejecutarse en paralelo.
   - **OBS-02 (Baja):** En `tokenRefreshed`, cuando `currentCorp != null`, se llama `_corporateBff.fetchContext()` incluso si `currentCorp.mustChangePassword == true`; como `/api/company/context` aplica `assertPasswordChangeNotRequired`, devolvería `403` y cerraría sesión si ocurre un refresh automático mientras el usuario cambia su contraseña obligatoria.

---

## 7. Logout Global (`CONFIRMADO`)

- `AuthController.signOut()` utiliza `state.activeTokens?.accessToken`, cubriendo `DriverSession`, `CorporateSession` y `onboardingTokens`.
- Invoca `HttpBffAuthService.logoutGlobal()` (con reintento único tras `300 ms`), desactiva FCM en `NotificationController` y limpia localmente `_gateway.signOut()` + `_storage.clearAll()` + `_pendingInvites.clear()` en `finally`.

---

## 8. Dual Transport (`CONFIRMADO`)

- `HttpCorporateBffService` (`corporate_bff_service.dart`) consume `GET /api/company/context` y `POST /api/auth/accept-invitation` enviando `Authorization: Bearer <accessToken>` con timeout de `15 s` y parsing JSON seguro.
- Utiliza exclusivamente `EnvConfig.bffBaseUrl` (en Staging `https://staging.motojat.santacruzdevs.com`, bloqueando `localhost`/`10.0.2.2`/IPs privadas).
- No contiene `SUPABASE_SERVICE_ROLE_KEY` ni secretos hardcodeados.

---

## 9. Invitaciones (`CONFIRMADO`)

- `PendingInvitationStore` extrae únicamente tokens válidos (`[A-Za-z0-9._-]{16,256}`) desde `#token=...` en `/auth/accept-invitation` o `bo.motojat.jatdriver://accept-invitation`.
- TTL estricto de `15 minutos`, almacenamiento en `FlutterSecureStorage`, sin impresión en logs.
- Sobrevive al salto externo de Google OAuth PKCE y se borra al aceptar (`200`), ante error terminal (`404`/`409`/`410`) o en `signOut()`.
- Ante `INVITATION_EMAIL_MISMATCH` (`403`), cierra sesión local y muestra mensaje explícito exigiendo el correo invitado.
- Si el usuario cancela Google OAuth (vuelve atrás sin autenticar), la sesión permanece `unauthenticated` y el token expira automáticamente a los 15 min o al cerrar/cambiar flujo.

---

## 10. Digital Asset Links (`CONFIRMADO` + `PENDIENTE DE VERIFICACIÓN`)

- **`applicationId` confirmado:** `bo.motojat.jat_driver` (`apps/jat-driver/android/app/build.gradle*`).
- **SHA-256 Debug Staging verificado (`keytool.exe` sobre `~/.android/debug.keystore`):**  
  `CB:88:47:4A:26:F5:EF:11:82:D1:41:E9:D0:65:D8:38:B2:B8:3A:E7:DA:16:8D:93:44:B9:B6:0C:F6:29:67:C2`
- **Certificados adicionales (`OBSERVACIÓN`):** Para builds firmados con otro keystore (CI / Release / Play App Signing), deberá agregarse su SHA-256 correspondiente en el arreglo `sha256_cert_fingerprints`.
- **Dominio que debe alojarlo:** `https://staging.motojat.santacruzdevs.com/.well-known/assetlinks.json` (actualmente devuelve HTTP **`404`**; tampoco existe `apps/jat-app/public/.well-known/assetlinks.json` en el repositorio).
- **Estructura requerida de `assetlinks.json`:**
  ```json
  [
    {
      "relation": ["delegate_permission/common.handle_all_urls"],
      "target": {
        "namespace": "android_app",
        "package_name": "bo.motojat.jat_driver",
        "sha256_cert_fingerprints": [
          "CB:88:47:4A:26:F5:EF:11:82:D1:41:E9:D0:65:D8:38:B2:B8:3A:E7:DA:16:8D:93:44:B9:B6:0C:F6:29:67:C2"
        ]
      }
    }
  ]
  ```

---

## 11. Pruebas Ejecutadas (`CONFIRMADO`)

- `flutter analyze`: **`PASS`** (`No issues found`, `1.9 s`).
- `flutter test`: **`PASS`** (**`95/95` pruebas aprobadas**):
  - `auth_and_session_test.dart`, `design_system_test.dart`, `driver_onboarding_test.dart`, `ride_surcharge_test.dart`, `ride_completion_test.dart`, `router_and_fcm_navigation_test.dart`, `shell_and_history_test.dart`, `env_config_test.dart`, etc. (`PASS` sin regresiones).
  - `test/features/corporate/corporate_auth_and_navigation_test.dart`: `PASS` (login/resolución `DRIVER`, `PRIMARY_ADMIN`, `REQUESTER`, rechazo inactivos/roles no admitidos, logout global, `tokenRefreshed`, `restoreSession`, aislamiento `GoRouter` y Google OAuth PKCE + App Link).
- **Pruebas remotas contra `https://staging.motojat.santacruzdevs.com` (`PENDIENTE DE VERIFICACIÓN`):** No ejecutables aún desde Android porque el Bloque 2 BFF no está desplegado en Staging remoto.

---

## 12. Integración Remota (`CONFIRMADO`)

- **Código local:** Bloque 2 y Bloque 3 presentes y validados en local (`sfasatzcowqwrtgsbagh` en Bloque 2 + Flutter tests en Bloque 3).
- **Git `origin/staging`:** No publicado aún (`e4f4952`).
- **Vercel Preview / `https://staging.motojat.santacruzdevs.com`:**
  - `GET https://staging.motojat.santacruzdevs.com/api/company/context` -> HTTP **`404`** (Bloque 2 aún no desplegado).
  - `GET https://staging.motojat.santacruzdevs.com/.well-known/assetlinks.json` -> HTTP **`404`**.

---

## 13. Hallazgos y Severidad

| ID | Clasificación | Severidad | Descripción |
|---|---|---|---|
| **F08-B3-01** | `CONFIRMADO` | Bloqueante para QA remoto | Bloque 2 BFF (`/api/company/context`, Dual Transport en `accept-invitation`, `rides`) aún no está desplegado en `https://staging.motojat.santacruzdevs.com` (`404`). |
| **F08-B3-02** | `CONFIRMADO` | Media (App Links) | `/.well-known/assetlinks.json` no existe en `apps/jat-app/public/` ni en Staging (`404`); sin él, los enlaces `https://` abren el navegador en lugar de la app directamente. |
| **F08-B3-03** | `OBSERVACIÓN` | Baja | `restoreSession()` en `auth_controller.dart` carece de flag `_isRestoringSession` para ignorar `signedIn` concurrente durante `setSession`. |
| **F08-B3-04** | `OBSERVACIÓN` | Baja | En `tokenRefreshed`, si `currentCorp.mustChangePassword == true`, invocar `_corporateBff.fetchContext()` devolvería `403` y cerraría sesión en lugar de solo refrescar tokens. |

---

## 14. Correcciones Recomendadas (No aplicadas en esta auditoría)

1. Agregar `_isRestoringSession` en `AuthController.restoreSession()` (análogo a `_isManualSignIn`) y omitir `fetchContext` en `tokenRefreshed` cuando `currentCorp.mustChangePassword == true`.
2. Cuando el usuario autorice publicación/deploy: publicar `apps/jat-app/public/.well-known/assetlinks.json` (con el SHA-256 verificado) y desplegar Bloque 2 a Vercel Preview Staging antes de ejecutar pruebas físicas Android contra `https://staging.motojat.santacruzdevs.com`.

---

## 15. Dictamen Final

**`PASS WITH OBSERVATIONS`**

- **Justificación:** La arquitectura multiperfil de Bloque 3 cumple íntegramente los requisitos de aislamiento, seguridad FASE 05/07F, preservación de `DRIVER` (`95/95` tests en verde, `flutter analyze` `0` issues) e invitaciones; las únicas observaciones son dos guardas menores en `AuthController` (`F08-B3-03`/`04`) y el estado pendiente de despliegue de Bloque 2 y `assetlinks.json` en Staging remoto (`F08-B3-01`/`02`).
- **Siguiente paso:** Esperar revisión y autorización expresa del usuario para iniciar el **Bloque 4 (pantallas corporativas MVP)** o resolver primero las observaciones/despliegue remoto.
