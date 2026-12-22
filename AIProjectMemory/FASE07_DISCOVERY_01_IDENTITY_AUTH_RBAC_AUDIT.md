# FASE 07A — DISCOVERY 01: Auditoría de Identidad, Autenticación, Perfiles y RBAC

- **Fecha:** `2026-12-22`
- **Modalidad:** `READ-ONLY` (sin cambios de código, SQL, RLS, despliegues ni commits)
- **Baseline:** Rama `staging` @ `b51bcb5c7ab2be3c79db2cdc2b1c2ee020d430cc` · Supabase Staging `sfasatzcowqwrtgsbagh` (`86/86`)
- **Antecedente relacionado:** [`DRIVER_SELF_REGISTRATION_ONBOARDING_DISCOVERY.md`](DRIVER_SELF_REGISTRATION_ONBOARDING_DISCOVERY.md)

---

## 1. Resumen Ejecutivo

JATapp posee una base sólida de RBAC (`SUPERADMIN > ADMIN > SUPERVISOR > OPERATOR/DRIVER/CLIENT_USER`), seguridad de sesión (FASE 05: `session_id` + `token_valid_after`), auditoría de ciclo de vida (`user_lifecycle_audit_log`) y asignación atómica de `movil_number` (`D-063`). Sin embargo, **no existe aún auto-registro público ni integración con Google OAuth** (`39/39` identidades en Staging son `email`), y se detectó una **brecha crítica en `public.handle_new_user()`**: actualmente confía en `raw_user_meta_data->>'role'` para asignar `'OPERATOR'` o `'DRIVER'` con `is_active = true`, lo cual debe cerrarse antes de habilitar cualquier flujo público de `signUp()` o OAuth.

---

## 2. Arquitectura Actual de Autenticación

- **Supabase Auth (GoTrue):** Email/password (`signInWithPassword`), recuperación vía `resetPasswordForEmail` (`apps/jat-app/lib/services/auth.ts:141`) + PKCE callback (`apps/jat-app/app/auth/callback/route.ts:1-29`).
- **Dual Transport (`D-055`):**
  - **WebApp:** Cookies `HttpOnly` (`sb-*`), proxy `/api/supabase/[...path]` y validación centralizada en `requireActiveApiUser()`.
  - **Android Driver:** `Bearer` JSON directo contra Supabase Auth + `HttpBffAuthService` hacia BFF (`/api/auth/logout`, `/api/auth/force-password-change`, `/api/mobile/device-tokens`).
- **Sesión y corte (FASE 05):** `public.is_active_account()` y `public.is_session_valid_for_cutoff()` validan `is_active = true`, `iat >= token_valid_after` y `auth.sessions.created_at >= token_valid_after` por `session_id`.

---

## 3. Modelo Actual de Usuarios y Perfiles

- **`auth.users` y `auth.identities` (Staging):** `39` identidades, `100%` proveedor `email`; `0` identidades `google`.
- **`public.profiles` (`16` columnas verificadas en Staging):** `id` (`uuid PK`), `full_name`, `phone`, `role` (default `'CLIENT_USER'`), `avatar_url`, `created_at`, `updated_at`, `must_change_password`, `password_changed_at`, `is_active` (default `true`), `token_valid_after` (default `'-infinity'`), `deactivated_at`, `deactivated_by`, `deactivation_reason`, `reactivated_at`, `reactivated_by`.
- **Triggers en `auth.users` y `public.profiles`:**
  1. `on_auth_user_created` (`AFTER INSERT ON auth.users`) → `public.handle_new_user()`.
  2. `trg_protect_profile_security_columns` (`BEFORE UPDATE ON public.profiles`) → protege 9 columnas sensibles (solo `service_role`/`postgres`).
  3. `trg_enforce_profile_update_security` (`BEFORE UPDATE ON public.profiles`) → protege jerarquía de roles e inmutabilidad de `SUPERADMIN`.
  4. `trg_profiles_updated_at`.
- **Políticas RLS (`profiles`, `drivers`, `user_lifecycle_audit_log`):** Todas las políticas de lectura/escritura en `profiles` y `drivers` usan `is_active_account()` y jerarquía de roles; `user_lifecycle_audit_log` es exclusiva de `service_role`.
- **Creación actual de `DRIVER`:** Exclusivamente administrativa vía `POST /api/admin/users` (`Mode A`: `auth.admin.createUser` + actualización de perfil + inserción en `drivers` con `D-063`; `Mode B`: `complete_driver_profile`).

---

## 4. Matriz RBAC Real Encontrada (`apps/jat-app/lib/rbac/user-management.ts`)

Verificada coincidencia exacta entre frontend/BFF y políticas RLS de `profiles`:
- **SUPERADMIN:** ve todos los roles (`ALL_USER_ROLES`); puede crear/asignar `ADMIN`, `SUPERVISOR`, `OPERATOR`, `DRIVER`, `CLIENT_USER` (**nunca** `SUPERADMIN`). Cuenta `SUPERADMIN` es inmutable (`canManageTargetUser`).
- **ADMIN:** ve/administra `SUPERVISOR`, `OPERATOR`, `DRIVER`, `CLIENT_USER` (nunca `ADMIN` ni `SUPERADMIN`).
- **SUPERVISOR:** ve/administra `OPERATOR`, `DRIVER`, `CLIENT_USER` (nunca `ADMIN`, `SUPERADMIN` ni `SUPERVISOR`).
- **OPERATOR / DRIVER / CLIENT_USER:** `canAccessUserManagement = false`, `getVisibleRolesForActor = []`, `getCreatableRolesForActor = []`.
- **Protección contra auto-elevación:** `canManageTargetUser` bloquea `change_role`, `deactivate`, `reactivate` y `reset_password` sobre sí mismo; `profiles_update_policy` exige `role = get_user_role()` en auto-edición.

---

## 5. Estado de Google OAuth

- **Estado actual:** **No implementado.** `0` llamadas a `signInWithOAuth` o `linkIdentity` en `apps/jat-app` y `apps/jat-driver`; `0` identidades `google` en `auth.identities` en Staging.
- **Vinculación futura:** Supabase Auth soporta `auth.identities` y `linkIdentity`, pero requiere configuración explícita de OAuth en Google Cloud + Supabase Auth, manejo de PKCE/redirect en Android (deep link) y verificación estricta para no auto-vincular cuentas existentes sin consentimiento autenticado (prevención de *account takeover* por email no verificado o pre-creado).

---

## 6. Estado del Registro de Usuarios

- **No existe auto-registro público.** Toda creación de usuarios ocurre en `/admin/users` (`POST /api/admin/users`) o mediante invitaciones corporativas (`/api/company/invitations`, exclusivamente `CLIENT_USER`).
- `public.auth_provisioning_state` aún no existe en Staging (`has_provisioning_state = f`).

---

## 7. Arquitectura de Autenticación Android (`apps/jat-driver`)

- **Componentes:** `AuthController` (`auth_controller.dart`), `SupabaseAuthGateway` (`supabase_auth_gateway.dart`), `HttpBffAuthService` (`bff_auth_service.dart`), `SecureSessionStorage` (`secure_session_storage.dart`), `ErrorMapper` (`error_mapper.dart`), `GoRouter` (`router.dart`: `/splash`, `/login`, `/must-change-password`, `/home`, `/history`, `/balance`, `/tickets`, `/rides/:id`).
- **Validación en móvil:** `validateActiveDriverAccount` exige `is_active === true`, `role === 'DRIVER'`, fila en `drivers` con `status !== 'baja'` e `iat >= token_valid_after`.
- **Compatibilidad para registro futuro:** `router.dart` puede incorporar rutas públicas (`/register`, `/register/pending`) bajo `AuthStatus.unauthenticated` o un nuevo estado (`AuthStatus.pendingApproval`) sin tocar los flujos operativos ni FASE 05.

---

## 8. Arquitectura Administrativa WebApp (`apps/jat-app`)

- **Páginas:** `app/(auth)/login/page.tsx`, `app/(auth)/reset-password/page.tsx`, `app/(dashboard)/admin/users/page.tsx`.
- **APIs:** `GET/POST /api/admin/users`, `PATCH /api/admin/users/[userId]` (audita en `user_lifecycle_audit_log`), `POST /api/auth/{login,logout,force-password-change}`, `GET /api/auth/me`.
- **Integración futura de solicitudes:** La bandeja de revisión/aprobación debe integrarse como pestaña/submódulo en `/admin/users` (reutilizando `canAccessUserManagement`, `D-063` y `user_lifecycle_audit_log`).

---

## 9. Compatibilidad con FASE 05

- Totalmente compatible: un aspirante en estado pendiente (`PENDING`) **no** debe recibir acceso operativo (`DRIVER` activo) hasta su aprobación; si se le permite consultar el estado de su propia solicitud, debe hacerse mediante un endpoint/política aislada y, al aprobarse o rechazarse, usar `token_valid_after` + `is_active` si corresponde revocar sesiones previas.

---

## 10. Componentes Reutilizables

1. `lib/rbac/user-management.ts` (`canAccessUserManagement`, `canAssignTargetRole`, `canManageTargetUser`).
2. `lib/auth/require-active-user.ts` (Dual Transport + `session_id` + `token_valid_after`).
3. `public.user_lifecycle_audit_log` y patrón de auditoría en `PATCH /api/admin/users/[userId]`.
4. `D-063` (`assign_driver_movil_number` / `POST /api/admin/users` Mode B `complete_driver_profile`).
5. `AuthController`, `SecureSessionStorage`, `ErrorMapper` y Design System Dark-first en `apps/jat-driver`.

---

## 11–12. Brechas Identificadas y Riesgos de Seguridad

1. **[CRÍTICO] `public.handle_new_user()` acepta `raw_user_meta_data->>'role'` (`'OPERATOR'`, `'DRIVER'`):** Si se habilita `signUp()` o OAuth público sin endurecer este trigger, un atacante puede auto-asignarse rol `'OPERATOR'` o `'DRIVER'` con `is_active = true`.
2. **[ALTO] Vinculación de Google OAuth / *Pre-account takeover*:** Permitir vinculación automática solo por email sin sesión autenticada previa o verificación de `email_verified` permitiría secuestrar cuentas administrativas o de conductores existentes.
3. **[ALTO] Acceso previo a la aprobación:** `validateActiveDriverAccount` hoy asume que toda cuenta `DRIVER` con ficha entra a `/home`; un aspirante pendiente no debe tener `role = 'DRIVER'` activo ni ficha `drivers` operativa hasta ser aprobado.
4. **[MEDIO] Almacenamiento de documentos sensibles (`DRIVER_SELF_REGISTRATION_ONBOARDING_DISCOVERY.md`):** Requiere bucket privado en Storage con RLS estricto y separación de datos sensibles (tipo de sangre, licencia, SOAT).
5. **[BAJO] Sin flujo de deep-linking OAuth en `apps/jat-driver` (`AndroidManifest.xml`).**

---

## 13. Recomendaciones

1. **Endurecer `public.handle_new_user()`** antes de cualquier registro público: ignorar `raw_user_meta_data->>'role'` para llamadas no privilegiadas (asignar rol neutro/aspirante o `CLIENT_USER` inactivo/pendiente según diseño aprobado), reservando `DRIVER`/`OPERATOR` exclusivamente al backend administrativo.
2. **Separar tabla de solicitudes (`driver_registration_requests` o `user_registration_requests` extensible)** de `public.drivers`: solo al aprobar (`SUPERADMIN`/`ADMIN`/`SUPERVISOR`) se promueve/crea el perfil `DRIVER` activo y la fila `drivers` con `D-063`.
3. **Google OAuth seguro:** Usar `linkIdentity` únicamente desde sesión autenticada o exigir verificación estricta en el flujo de registro, bloqueando auto-login de cuentas administrativas por OAuth si no está explícitamente autorizado.

---

## 14. Archivos y Funciones Relevantes

- `apps/jat-app/lib/rbac/user-management.ts` (`canAccessUserManagement`, `getVisibleRolesForActor`, `getCreatableRolesForActor`, `canManageTargetUser`, `canAssignTargetRole`)
- `apps/jat-app/app/api/admin/users/route.ts` (`POST` Mode A & Mode B)
- `apps/jat-app/app/api/admin/users/[userId]/route.ts` (`PATCH` + `user_lifecycle_audit_log`)
- `apps/jat-app/lib/auth/require-active-user.ts` (`requireActiveApiUser`)
- `apps/jat-app/lib/services/auth.ts` (`resetPasswordForEmail`)
- `apps/jat-app/app/auth/callback/route.ts` (`exchangeCodeForSession`)
- `apps/jat-app/supabase/migrations/20261202000001_rbac_users_lifecycle_hardening.sql` (`protect_profile_security_columns`, `enforce_profile_update_security`)
- `apps/jat-driver/lib/features/auth/{application/auth_controller.dart,data/supabase_auth_gateway.dart,data/bff_auth_service.dart,presentation/login_screen.dart}`
- `apps/jat-driver/lib/app/router.dart`

---

## 15. Decisiones que Requieren Aprobación Antes de Diseñar o Implementar

1. **Modelo de identidad del aspirante pendiente:** ¿El aspirante crea cuenta en `auth.users` con `is_active = false` / rol `'PENDING_DRIVER'` (o `'CLIENT_USER'` inactivo) durante el registro, o llena primero una solicitud anónima/verificada por OTP antes de crear `auth.users`?
2. **Alcance de Google OAuth:** ¿Google OAuth se habilitará solo para `DRIVER` (aspirantes y conductores) o también para otros roles? ¿Se permite vincular Google a una cuenta `DRIVER` existente creada por Central?
3. **Endurecimiento de `handle_new_user()`:** Confirmar que `handle_new_user()` deje de leer `raw_user_meta_data->>'role'` (pasando a asignarse el rol únicamente vía `service_role` / RPC tras crear usuario).
4. **Requisitos de documentación del aspirante (moto/licencia/SOAT/tipo de sangre):** Definición de campos obligatorios vs opcionales y política de privacidad.
