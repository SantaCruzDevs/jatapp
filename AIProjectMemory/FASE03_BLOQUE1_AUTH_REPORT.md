# FASE03_BLOQUE1_AUTH_REPORT.md
## Informe de Ejecución — FASE 03 / BLOQUE 1: Autenticación Móvil (`D-055`)

- **Fecha:** `2026-12-15`
- **Plan de referencia:** `AIProjectMemory/FASE03_IMPLEMENTATION_PLAN.md` (BLOQUE 1)
- **Estado de BLOQUE 1:** **`PARTIAL`** *(Implementación local + pruebas unitarias, estáticas y build `PASS`; pendiente validación E2E en Vercel Preview + Android Emulator contra Staging)*

---

## 1. Alcance Implementado y Decisión `H-A01`

- **Backend (`apps/jat-app/app/api/auth/force-password-change/route.ts`):**
  - Adaptado `POST /api/auth/force-password-change` para pasar `request` a `requireActiveApiUser('api/auth/force-password-change', request)`, soportando `Authorization: Bearer <access_token>` (móvil `D-055`) y preservando cookies `HttpOnly` (Web).
  - Eliminada la dependencia cookie-only (`createServerClient().auth.getUser()`).
  - Datos complementarios del usuario (`email`, `user_metadata.nit`) obtenidos de forma segura vía `supabaseAdmin.auth.admin.getUserById(userId)`.
  - Preservadas todas las validaciones previas: `is_active`, `role`, `token_valid_after`, `must_change_password`, complejidad de contraseña, verificación de `currentPassword` con `persistSession: false` y actualización en GoTrue + `public.profiles`.
- **Decisión `H-A01` (`/api/auth/login`):**
  - Quedó **fuera de alcance** por autorización expresa. No se modificó `apps/jat-app/app/api/auth/login/route.ts`; el login móvil mantiene correo electrónico y contraseña vía Supabase Auth (`GoTrue`).
- **Flutter (`apps/jat-driver`):**
  - Creado `lib/features/auth/data/bff_auth_service.dart` (`BffAuthService` / `HttpBffAuthService`) enviando `Authorization: Bearer <access_token>` a `POST /api/auth/force-password-change` y mapeando respuestas `200`, `400`, `401` (`AuthCredentialsException` vs `SessionRevokedException`) y `403` (`AccountInactiveException`).
  - Actualizado `lib/features/auth/application/auth_controller.dart` con `bffAuthServiceProvider` y `completeForcedPasswordChange()`, que ejecuta el cambio en el BFF, refresca/revalida la sesión (`restoreSession`), persiste los tokens actualizados en `SecureSessionStorage` y transiciona `mustChangePassword -> authenticated` (o limpia credenciales si la cuenta fue revocada/desactivada).
  - Completada `lib/features/auth/presentation/must_change_password_screen.dart` con formulario completo (contraseña temporal actual, nueva contraseña, confirmación, validaciones locales, indicador de carga, banner de error y cierre de sesión).

---

## 2. Pruebas Ejecutadas (Locales / Unitarias / Build)

| Suite / Comando | Cobertura | Resultado |
| :--- | :--- | :---: |
| `node apps/jat-app/scripts/test_f03_bloque1_force_password_change.mjs` | `Bearer` válido (`200`), Cookie Web válida (`200`), sin auth (`401`), JWT revocado (`401`), cuenta inactiva (`403`), `must_change_password = false` (`400`), contraseña débil (`400`) + contrato `H-A01` intacto | **`7/7 PASS`** |
| `node apps/jat-app/scripts/test_block1_identity_hardening_api.mjs` | Regresión Web (`A1/A3/A4/A5/A6`) | **`PASS`** |
| `npx --prefix apps/jat-app tsc --noEmit` | Verificación de tipos TypeScript | **`0` errores** |
| `npm --prefix apps/jat-app run lint` | ESLint | **`0` errores** (`5` warnings preexistentes) |
| `npm --prefix apps/jat-app run build` | Next.js production build (`38/38` rutas) | **`PASS`** |
| `flutter analyze` (`apps/jat-driver`) | Análisis estático Dart/Flutter | **`No issues found!`** |
| `flutter test` (`apps/jat-driver`) | `EnvConfig`, `SecureSessionStorage`, corte `iat < token_valid_after`, `AuthController` (`signIn`, `mustChangePassword`, `completeForcedPasswordChange`, `restoreSession`, `tokenRefreshed`, revocación administrativa, limpieza ante cuenta inactiva, `signOut`), `HttpBffAuthService` (`200/400/401/403`) y `PersistentEventDeduplicator` | **`17/17 PASS`** |

---

## 3. Pruebas Pendientes de Validación E2E (Por Restricción de Despliegue)

Por encontrarse prohibido en esta autorización el commit/push, el despliegue en Vercel Preview y cualquier cambio en Staging:
1. **E2E Preview + Android Emulator (Staging):** Flujo real de `MustChangePasswordScreen` contra `POST /api/auth/force-password-change` desplegado en Vercel Preview (`BFF_BASE_URL`).
2. **E2E Runtime Android (Staging):** Expiración/renovación real de `access_token` y expulsión en vivo tras desactivación administrativa (`is_active = false` + `token_valid_after`).
3. **E2E Web Preview:** Smoke test de login Web y cambio obligatorio de contraseña con cookies `HttpOnly` en Vercel Preview.

---

## 4. Riesgos y Estado Remoto

- **Riesgos:** `apps/jat-driver` requiere compilarse con `--dart-define=BFF_BASE_URL=<url_preview>` para ejecutar `completeForcedPasswordChange`; si está vacío, `HttpBffAuthService` falla de forma segura (`NetworkOrServerException`).
- **Estado remoto:** Sin cambios en Supabase Staging, Producción, Vercel Preview ni repositorio remoto (`0` commits, `0` pushes); `apps/jat-demo` intacto.
