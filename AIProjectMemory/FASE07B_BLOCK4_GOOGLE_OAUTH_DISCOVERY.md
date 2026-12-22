# FASE 07B — BLOQUE 4: DISCOVERY TÉCNICO GOOGLE OAUTH (STAGING)

**Fecha:** `2026-12-22`  
**Estado:** `DISCOVERY READ-ONLY COMPLETADO` *(sin implementación ni credenciales)*  
**Rama:** `staging` · **HEAD:** `b51bcb5c7ab2be3c79db2cdc2b1c2ee020d430cc`  
**Staging:** `sfasatzcowqwrtgsbagh` · **Producción (`kttrzfwgccsukwkgogox`):** INTACTA

---

## 1. Estado Actual

- **Supabase Staging (`sfasatzcowqwrtgsbagh`):** Consultado `/auth/v1/settings` en modo lectura:
  - `external.email = true`, `disable_signup = false`, `mailer_autoconfirm = false`.
  - **`external.google = true`** (habilitado en Staging `sfasatzcowqwrtgsbagh` el `2026-12-22`; Redirect URL definitiva: **`bo.motojat.jatdriver://login-callback`**).
- **Android (`apps/jat-driver`):**
  - `applicationId` real en `android/app/build.gradle.kts`: **`bo.motojat.jat_driver`** (mantenido intacto; scheme OAuth definitivo **`bo.motojat.jatdriver://login-callback`**).
  - `AndroidManifest.xml` solo tiene `<intent-filter>` `MAIN`/`LAUNCHER`; **no** tiene `<intent-filter>` para deep link OAuth ni `<queries>` para navegador/Custom Tabs (`https`).
  - `SupabaseBootstrap.initialize()` usa `FlutterAuthClientOptions(localStorage: SecureSupabaseLocalStorage(secureStore), autoRefreshToken: true)` sin especificar explícitamente `authFlowType: AuthFlowType.pkce`.
  - `SupabaseAuthGateway.sessionEvents` (`supabase_auth_gateway.dart:29-45`) solo mapea `signedOut`, `tokenRefreshed` y `sessionExpired`; **no** maneja `AuthChangeEvent.signedIn` tras retorno de deep link OAuth.
- **BFF (`apps/jat-app`):**
  - `requireOnboardingApplicant()` (`lib/auth/require-onboarding-applicant.ts`) ya valida `Bearer` + cookie SSR, `email_confirmed_at` (en Google OAuth viene confirmado por el proveedor), `profiles.role === 'CLIENT_USER'`, `is_active === false`, `deactivated_at IS NULL` y corte FASE 05 (`token_valid_after` + `session_id`).
  - `requireActiveApiUser()` protege todos los endpoints operativos (`401`/`403` para aspirantes inactivos).

---

## 2. Componentes Existentes vs. Faltantes

| Capa | Existente | Faltante |
| :--- | :--- | :--- |
| **PostgreSQL / Triggers** | `handle_new_user()` (`CLIENT_USER`, `is_active = false`), `protect_profile_security_columns()`, RPCs Bloque 1 | Ninguno (compatible con cuentas creadas vía OAuth) |
| **BFF Next.js** | `requireOnboardingApplicant()`, `/api/onboarding/driver/{status,draft,upload-url,submit}`, FASE 05 | Ninguno para el flujo base; pruebas específicas con usuario OAuth |
| **Supabase Auth** | Email/Password + `mailer_autoconfirm = false` | Habilitar `Google` provider (`Client ID` + `Client Secret`), registrar Redirect URL `bo.motojat.jat_driver://login-callback` |
| **Google Cloud** | Proyecto Firebase `motojat-staging` existente (FCM) | OAuth Consent Screen + OAuth Client ID (Web para callback Supabase + Android SHA-1 si aplica) |
| **Android Flutter** | `RegisterAccountScreen`, `OnboardingWizardScreen`, `OnboardingStatusScreen`, `SecureSupabaseLocalStorage` | `<intent-filter>` deep link, `<queries>` `https`, `authFlowType: AuthFlowType.pkce`, `signInWithGoogle()`, escucha de `AuthChangeEvent.signedIn` en `AuthController`, botón **"Continuar con Google"** en `/login` y `/register` |

---

## 3. Configuración Necesaria (Fuera de Repositorio)

### 3.1 Google Cloud Console (Staging)
1. Configurar **OAuth Consent Screen** (External / Testing o Internal según cuentas QA).
2. Crear **OAuth 2.0 Client ID (Web application)** para Supabase GoTrue:
   - Authorized Redirect URI: `https://sfasatzcowqwrtgsbagh.supabase.co/auth/v1/callback`
3. *(Opcional si se usa flujo nativo / verificación Android)*: registrar **Android OAuth Client ID** con `package = bo.motojat.jat_driver` y huella `SHA-1` del keystore de debug/staging.
4. **No guardar** Client IDs privados ni Client Secrets en Git ni en `AIProjectMemory/`.

### 3.2 Supabase Dashboard (Staging `sfasatzcowqwrtgsbagh`)
1. `Authentication → Providers → Google`: habilitar y cargar `Client ID` y `Client Secret` de Staging.
2. `Authentication → URL Configuration → Redirect URLs`: agregar:
   - `bo.motojat.jat_driver://login-callback`
3. Mantener `Site URL` apuntando al entorno Staging correspondiente (sin afectar Producción).

---

## 4. Configuración Necesaria en Android (`apps/jat-driver`)

1. **`AndroidManifest.xml`:**
   - Agregar `<intent-filter>` en `.MainActivity` (`android:launchMode="singleTop"` ya presente):
     - `ACTION_VIEW`, `CATEGORY_DEFAULT`, `CATEGORY_BROWSABLE`
     - `<data android:scheme="bo.motojat.jat_driver" android:host="login-callback" />`
   - Agregar `<queries>` para `ACTION_VIEW` con `android:scheme="https"` (visibilidad de navegador/Custom Tabs en Android 11+).
2. **Deep Link / Redirect URI propuesto:**
   - `bo.motojat.jat_driver://login-callback` (alineado 100% con `applicationId = "bo.motojat.jat_driver"`).
3. **`SupabaseBootstrap` (`lib/core/network/supabase_bootstrap.dart`):**
   - Declarar explícitamente `authFlowType: sb.AuthFlowType.pkce`.
4. **`AuthGateway` / `SupabaseAuthGateway` / `AuthController`:**
   - Agregar `Future<void> signInWithGoogle()` usando `_client.auth.signInWithOAuth(sb.OAuthProvider.google, redirectTo: 'bo.motojat.jat_driver://login-callback', authScreenLaunchMode: sb.LaunchMode.externalApplication)`.
   - Mapear `AuthChangeEvent.signedIn` en `sessionEvents` y procesarlo en `AuthController._handleSessionEvent` ejecutando el mismo pipeline de verificación (`_validateActiveDriverAccountInternal` → `_tryEnterOnboardingOrReject` si `CLIENT_USER` inactivo).
5. **UI (`/login` y `/register`):**
   - Agregar botón **"Continuar con Google"** que converja exactamente en `/onboarding` o `/home` según estado del perfil.

---

## 5. Seguridad PKCE, Vinculación de Identidades y FASE 05

- **Seguridad PKCE:** `supabase_flutter` genera `code_verifier` + `code_challenge` (`S256`) y persiste el `code_verifier` en `SecureSupabaseLocalStorage` (`FlutterSecureStorage`). Al volver al deep link `bo.motojat.jat_driver://login-callback?code=...`, GoTrue intercambia `code` + `code_verifier` y emite JWT con `session_id` e `iat` válidos.
- **Riesgos de vinculación de identidades (`D-067` / no matching por email):**
  - **No hacer matching manual por correo.** La identidad es exclusivamente `auth.users.id` (`auth.uid()`).
  - Si un usuario ya existe en `auth.users` con `email/password`, Supabase Auth aplica su política nativa de *Automatic Identity Linking* solo si el correo está verificado por ambos proveedores; **aun así**:
    - Si el perfil existente tiene `is_active = true` y rol `CLIENT_USER`/`OPERATOR`/`ADMIN`/`SUPERVISOR`/`SUPERADMIN`, `requireOnboardingApplicant()` devuelve `403 ACCOUNT_ALREADY_ACTIVE` y `AuthController` bloquea el acceso a onboarding (`D-067`).
    - Si el perfil existente es `DRIVER` activo, entra a `/home` normalmente.
    - Si es usuario nuevo, `handle_new_user()` crea `profiles(role = 'CLIENT_USER', is_active = false)` y nunca crea `DRIVER` ni asigna `movil_number`.
  - Ningún dato del perfil de Google (`full_name`, `avatar_url`, `email`) omite campos obligatorios ni fotografías de `D-065`.
- **Compatibilidad con FASE 05:**
  - El JWT emitido por GoTrue tras PKCE incluye `session_id` e `iat`.
  - `requireOnboardingApplicant()` y `requireActiveApiUser()` validan `token_valid_after` + `is_session_valid_for_cutoff()`.
  - `SignOutScope.local` + `POST /api/auth/logout` funcionan idénticamente para sesiones Google OAuth y Email/Password.

---

## 6. Diferencias entre Staging y Producción

| Aspecto | Staging (`sfasatzcowqwrtgsbagh`) | Producción (`kttrzfwgccsukwkgogox`) |
| :--- | :--- | :--- |
| **Proyecto Google Cloud** | Credenciales / consent screen Staging (`motojat-staging`) | Credenciales verificadas de Producción (pendiente aprobación independiente) |
| **Supabase Callback** | `https://sfasatzcowqwrtgsbagh.supabase.co/auth/v1/callback` | `https://kttrzfwgccsukwkgogox.supabase.co/auth/v1/callback` |
| **Android Keystore SHA-1** | Debug / Staging keystore | Release signing keystore (Play Store) |
| **Autorización actual** | Solo Discovery autorizado | Fuera de alcance / Intacta |

---

## 7. Procedimiento de Pruebas Futuro (Post-Autorización)

1. Habilitar Google en Staging + configurar deep link en `apps/jat-driver`.
2. **Caso 1 (Nuevo usuario Google):** Pulsar "Continuar con Google" → autorizar en Chrome → retorno por deep link → `profiles(role='CLIENT_USER', is_active=false)` → wizard `/onboarding` 5 pasos → envío `PENDING` → aprobación Web → `/home` en estado `offline`.
3. **Caso 2 (Cuenta corporativa/admin activa intentando Google OAuth):** Verificar bloqueo `403 ACCOUNT_ALREADY_ACTIVE` (`D-067`) y limpieza de sesión.
4. **Caso 3 (`DRIVER` activo existente):** Verificar entrada directa a `/home` sin pasar por onboarding.
5. **Caso 4 (FASE 05):** Logout global desde sesión Google OAuth invalida el `session_id` inmediatamente.
6. Limpieza completa de Staging (`39/39/21`, `0` residuos).

---

## 8. Cambios que Requieren Autorización Posterior

1. Configuración externa de OAuth Client ID en Google Cloud Console (Staging) y activación del proveedor Google + Redirect URL en Supabase Dashboard (Staging).
2. Edición de `apps/jat-driver/android/app/src/main/AndroidManifest.xml` (`<intent-filter>` + `<queries>`).
3. Edición de `apps/jat-driver/lib/core/network/supabase_bootstrap.dart` (`AuthFlowType.pkce` explícito).
4. Edición de `auth_gateway.dart`, `supabase_auth_gateway.dart`, `auth_controller.dart`, `login_screen.dart` y `register_account_screen.dart` en `apps/jat-driver`.
5. Pruebas unitarias y E2E en emulador/dispositivo contra Supabase Staging.
