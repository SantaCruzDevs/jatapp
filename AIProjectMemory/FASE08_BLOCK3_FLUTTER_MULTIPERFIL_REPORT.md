# FASE 08 — BLOQUE 3: FLUTTER MULTIPERFIL (AUTENTICACIÓN, SESIONES Y NAVEGACIÓN)

**Fecha:** 2026-12-25  
**Rama:** `staging`  
**HEAD de referencia:** `e4f4952d50046bfa50e0a1884c054fea30f79b3e` (cambios locales de Bloque 2 y Bloque 3 sin commit ni push)  
**Dictamen:** `PASS — READY FOR REVIEW BEFORE BLOCK 4 (CORPORATE UI)`

---

## 1. Arquitectura Implementada

Se amplió `apps/jat-driver` para soportar **Login Único Multiperfil** (`DRIVER` y `CLIENT_USER` — `PRIMARY_ADMIN` / `REQUESTER`) preservando `D-067` (cuentas estrictamente independientes) y sin refactorizar los módulos operativos ni las pruebas de `DRIVER`:

- **Jerarquía `AppSession` (`lib/features/auth/domain/driver_session.dart`):**
  - `sealed class AppSession` con getters comunes (`tokens`, `profileId`, `fullName`, `role`, `mustChangePassword`, `tokenValidAfter`).
  - `DriverSession implements AppSession` conserva exactamente sus campos y contrato existente.
  - `CorporateSession implements AppSession` con `CorporateProfileInfo` (`companyId`, `rootCompanyId`, `companyName`, `businessName`, `nit`, `corporateRole` [`PRIMARY_ADMIN` | `REQUESTER`], `ticketAllowed`, `favoriteDriversEnabled`, `contractWarning`).
  - `AuthStatus` incorpora `authenticatedCorporate`, y `AuthState` expone `corporateSession`, `activeSession` y `activeTokens` sin alterar `state.session` para `DRIVER`.

---

## 2. Archivos Creados y Modificados

### Creados (`apps/jat-driver`)
1. `lib/features/corporate/domain/corporate_context.dart`: modelos `CorporateContextPayload` e `InvitationAcceptanceResult`.
2. `lib/features/corporate/data/corporate_bff_service.dart`: cliente HTTP Dual Transport (`HttpCorporateBffService`) para `GET /api/company/context` y `POST /api/auth/accept-invitation` sobre `EnvConfig.bffBaseUrl` (`https://staging.motojat.santacruzdevs.com` en Staging).
3. `lib/features/corporate/data/pending_invitation_store.dart`: `PendingInvitationStore` (memoria + `FlutterSecureStorage` con TTL de 15 minutos, sin logs y limpieza incondicional).
4. `lib/features/corporate/presentation/corporate_home_screen.dart`: `CorporateHomeScreen` (dashboard corporativo inicial con empresa, rol `PRIMARY_ADMIN`/`REQUESTER`, convenio Ticket, botón de logout global y placeholders para Bloque 4).
5. `test/features/corporate/corporate_auth_and_navigation_test.dart`: suite unitaria y de navegación con cobertura de los 14 escenarios requeridos.

### Modificados (`apps/jat-driver`)
1. `lib/features/auth/domain/driver_session.dart`: `AppSession`, `CorporateRole`, `CorporateProfileInfo`, `CorporateSession`, `AuthStatus.authenticatedCorporate`, `AuthState.authenticatedCorporate`, `AuthState.mustChangePasswordCorporate`.
2. `lib/features/auth/data/supabase_auth_gateway.dart`: `CorporateCandidateException` cuando `profiles.role == 'CLIENT_USER'` y `is_active == true`, conservando intactos `DRIVER`, `OnboardingCandidateException` (`is_active == false`) y rechazo `UnauthorizedRoleException` para roles internos.
3. `lib/features/auth/application/auth_controller.dart`: resolución multiperfil en `restoreSession`, `signIn`, `completeForcedPasswordChange`, `_handleSessionEvent(signedIn)` y `tokenRefreshed`; soporte de `handleIncomingInvitationLink` y `_resolveCorporateOrInvitation`; logout global FASE 05 unificado sobre `state.activeTokens?.accessToken`.
4. `lib/app/router.dart`: ruta `/company/home` (`CorporateHomeScreen`) y aislamiento estricto entre `AuthStatus.authenticated` (`DRIVER`) y `AuthStatus.authenticatedCorporate` (`CLIENT_USER`).
5. `lib/app/app.dart`: recepción de enlaces iniciales y en caliente vía `MethodChannel('bo.motojat.jat_driver/app_links')`.
6. `android/app/src/main/AndroidManifest.xml` y `android/app/src/main/kotlin/bo/motojat/jat_driver/MainActivity.kt`: `<intent-filter android:autoVerify="true">` para `https://staging.motojat.santacruzdevs.com/auth/accept-invitation`, custom scheme `bo.motojat.jatdriver://accept-invitation`, y puente `MethodChannel` sin agregar dependencias externas.

---

## 3. Resolución de Perfiles, Compatibilidad `DRIVER` y Seguridad

- **`DRIVER`:** Flujo 100% preservado (`DriverSession`, `DriverShellScreen`, Realtime, FCM `NotificationController`, `88` pruebas existentes intactas).
- **`CLIENT_USER` (`is_active = true`):** Nunca confía en metadata local; consulta obligatoriamente `GET /api/company/context` con Bearer JWT. Si el backend devuelve `401` o `403` (sin membresía activa, `LEGACY_SHARED` o empresa inactiva), limpia almacenamiento, cierra sesión local y regresa a `/login`.
- **`CLIENT_USER` (`is_active = false`):** Sin invitación pendiente conserva el flujo de onboarding FASE 07B (`_tryEnterOnboardingOrReject`). Con invitación pendiente en `PendingInvitationStore`, ejecuta primero `POST /api/auth/accept-invitation` (Bearer + `{ token }`) y, si corresponde, transiciona directamente a `CorporateSession`.
- **Otros roles (`SUPERADMIN`, `ADMIN`, `SUPERVISOR`, `OPERATOR`):** Rechazados con `_safeLocalSignOut()` y `UnauthorizedRoleException`.
- **Aislamiento de navegación (`GoRouter`):** Un `CLIENT_USER` no puede acceder a `/home`, `/history`, `/balance`, `/tickets` ni `/rides/:id`, y un `DRIVER` no puede acceder a `/company/*`.

---

## 4. App Links e Invitaciones

- `PendingInvitationStore.extractTokenFromUri()` acepta únicamente `/auth/accept-invitation#token=...` o `bo.motojat.jatdriver://accept-invitation#token=...` con formato válido (`[A-Za-z0-9._-]{16,256}`).
- El token se preserva en `FlutterSecureStorage` (TTL 15 min) durante el salto externo de Google OAuth PKCE y se borra tras aceptación, error terminal (`404`/`409`/`410`) o `signOut`.
- Si el usuario autenticado no coincide con el correo invitado (`INVITATION_EMAIL_MISMATCH`), se cierra la sesión local y se muestra mensaje explícito para ingresar con el correo correcto.

---

## 5. Pruebas Ejecutadas y Resultados

- `flutter analyze`: **`PASS`** (`No issues found`, `0` errores, `0` warnings).
- `flutter test`: **`PASS`** (**`95/95` tests aprobados**):
  - Todas las suites previas de `DRIVER`, Realtime, FCM, Onboarding, Recargos, Finalización, Historial, Tickets y Balance (`PASS` sin regresiones).
  - `test/features/corporate/corporate_auth_and_navigation_test.dart`: valida los 14 escenarios solicitados (login y resolución `DRIVER`, `PRIMARY_ADMIN`, `REQUESTER`, rechazo de inactivos y roles no admitidos, logout global, `tokenRefreshed`, `restoreSession`, aislamiento `GoRouter`, Google OAuth PKCE + App Link de invitación).

---

## 6. Riesgos y Configuraciones Externas Pendientes

1. **Digital Asset Links (`/.well-known/assetlinks.json`):** Para que Android abra automáticamente `https://staging.motojat.santacruzdevs.com/auth/accept-invitation` sin pasar por el navegador (y con fallback WebApp si no está instalada la app), se requerirá publicar `assetlinks.json` en `apps/jat-app/public/.well-known/assetlinks.json` con el fingerprint SHA-256 del keystore utilizado en Staging/Play App Signing (pendiente de autorización y deploy).
2. **Despliegue de Bloque 2 BFF en Staging Preview:** Los endpoints `/api/company/context` y `/api/auth/accept-invitation` (Bearer) están implementados y validados localmente contra Supabase Staging (`sfasatzcowqwrtgsbagh`), pero aún no han sido desplegados a `https://staging.motojat.santacruzdevs.com`.
3. **Bloque 4 (UI Corporativa completa):** Pendiente de autorización del usuario (Solicitar Carrera, Confirmación, Historial, Detalle/Seguimiento y Comprobante Digital).
