# FASE03_BLOQUE1_AUTH_REPORT.md
## Informe de Ejecución — FASE 03 / BLOQUE 1: Autenticación Móvil (`D-055`)

- **Fecha:** `2026-12-15`
- **Plan de referencia:** `AIProjectMemory/FASE03_IMPLEMENTATION_PLAN.md` (BLOQUE 1)
- **Commits publicados:** `9014736ad19c20a614cf8305be51818c6870b1ee` (inicial, `9` archivos: Dual Transport Bearer en `force-password-change` + flujo móvil) y `6656947be6b6dbb87e0b891f877006b2c6c46610` (`19` archivos: `HttpOnly` Web + proxy BFF + SSE) en `origin/staging`
- **Vercel Preview:** `dpl_7PiD1B7UUj4Js1yA88RQBpeVkGLg` (`Ready`, `https://jatapp-git-staging-daniel-murichis-projects.vercel.app/`, conectado exclusivamente a `sfasatzcowqwrtgsbagh.supabase.co`)
- **Estado de BLOQUE 1:** **`CLOSED — PASS`** *(Validación unitaria, build, E2E móvil `emulator-5554`, E2E Web `HttpOnly` y Vercel Preview `Ready` en `PASS`)*

---

## 1. Alcance Implementado, Corrección `HttpOnly` y Decisión `H-A01`

- **Causa raíz de cookies sin `HttpOnly` (`E2E-07`):** `@supabase/ssr` emitía `sb-sfasatzcowqwrtgsbagh-auth-token` sin `HttpOnly` porque `createBrowserClient()` leía `document.cookie` para llamadas directas a Supabase y `supabase.realtime.setAuth(session.access_token)` en `operations/page.tsx`.
- **Arquitectura corregida (`HttpOnly` + BFF Proxy + SSE, sin JWT propios):**
  - [cookie-options.ts](file:///D:/Antigravity%20Projects/workspace/JATapp/apps/jat-app/lib/supabase/cookie-options.ts): helper `withHttpOnlyCookieOptions` (`httpOnly: true`, `sameSite: 'lax'`, `secure` en HTTPS) + `isSameOriginRequest` (protección CSRF en mutaciones).
  - Aplicado en `lib/supabase/server.ts`, `middleware.ts` y `app/api/auth/login/route.ts`.
  - [route.ts](file:///D:/Antigravity%20Projects/workspace/JATapp/apps/jat-app/app/api/auth/logout/route.ts) (`POST /api/auth/logout`): cierra sesión server-side y expira cookies `sb-*` con `HttpOnly` y `Max-Age=0`.
  - [route.ts](file:///D:/Antigravity%20Projects/workspace/JATapp/apps/jat-app/app/api/supabase/[...path]/route.ts) (`/api/supabase/[...path]`): proxy BFF same-origin que lee la sesión `HttpOnly` en servidor, adjunta `Authorization: Bearer` hacia Supabase Staging, bloquea `/auth/v1/token`, `/auth/v1/logout`, `/auth/v1/admin` y aplica `isSameOriginRequest`.
  - [route.ts](file:///D:/Antigravity%20Projects/workspace/JATapp/apps/jat-app/app/api/realtime/rides/route.ts) (`GET /api/realtime/rides`): puente SSE server-side para `public.rides`, reemplazando `supabase.realtime.setAuth()` en `app/(dashboard)/operations/page.tsx`.
  - `lib/supabase/client.ts` (`persistSession: false`, URL `/api/supabase`) y `lib/services/auth.ts` (eliminados `auth.getSession()` y `auth.signOut()` del navegador).
- **Backend Móvil (`apps/jat-app/app/api/auth/force-password-change/route.ts`):**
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

## 3. Pruebas E2E Ejecutadas y Pendientes (`emulator-5554` + Staging + BFF Local `3100`)

| Prueba | Resultado | Evidencia |
| :--- | :---: | :--- |
| **`E2E-02`** | **PASS** | Cambio obligatorio de contraseña ejecutado en `emulator-5554` (`qa_driver_b1@motojat.test`, `password_changed_at = 2026-12-16T00:39:27Z`, `must_change_password = false`). |
| **`E2E-04`** | **PASS** | Cierre de sesión, limpieza de credenciales (`SecureSessionStorage`) y ausencia de restauración posterior. |
| **`E2E-05`** | **PASS** | Con `LAST_SIGN_IN = 2026-12-16T00:41:59Z` (`access_token` expirado tras 3600s), al relanzar y reiniciar en frío (`am force-stop` + `am start`) a las `22:17–22:18` (`02:17–02:18Z`), `jat-driver` renovó la sesión vía `refresh_token` contra Staging (`sfasatzcowqwrtgsbagh`), validó `profiles`/`drivers` y restauró `/home` (`#21 QA Driver B1`, `DRIVER`, `available`, `STAGING`) sin errores ni logout inesperado en `logcat`. |
| **`E2E-06`** | **PASS** | Desactivación controlada de `qa_driver_b1@motojat.test` (`is_active = false`, `token_valid_after = 2026-12-16T02:25:20.041Z`, `ban_duration = 876000h`). Primer reinicio en `emulator-5554` expulsó de `/home` a `/login` con `"No se encontró un perfil válido para esta cuenta."`; segundo reinicio mostró `/login` limpio confirmando limpieza de `SecureSessionStorage`. Cuenta restaurada (`is_active = true`, `must_change_password = false`, `role = DRIVER`, `drivers.status = available`, `banned_until = null`, `movil_number = 21`). |
| **`E2E-07` (`HttpOnly` Fix)** | **PASS** | En `http://localhost:3100` (Staging `sfasatzcowqwrtgsbagh`): `/operations` sin sesión → `/login`; login inválido → `401`; login válido `POST /api/auth/login` → `200` con `Set-Cookie: sb-sfasatzcowqwrtgsbagh-auth-token=...; Path=/; ...; Secure; HttpOnly; SameSite=lax`. `document.cookie` sin `sb-*`, `localStorage` `["dl_option"]`, `sessionStorage` `[]`. Regresión `/admin`, `/operations` (proxy `/api/supabase/rest/v1/*` `200` + SSE `/api/realtime/rides` `200` `text/event-stream`), `/drivers`, `/clients`, `/admin/users` todos `200` con `0` errores consola y `0` reqs a Producción. |
| **`E2E-08` (`HttpOnly` Fix)** | **PASS** | Recarga de `/operations` mantiene sesión (`200`); `Cerrar Sesión` → `POST /api/auth/logout` (`200`), `document.cookie` `""`, `localStorage` `["dl_option"]`, `sessionStorage` `[]`, y navegar a `/operations` redirige a `/login` sin restaurar sesión. |

---

## 4. Riesgos y Estado Remoto

- **Riesgos:** `apps/jat-driver` requiere compilarse con `--dart-define=BFF_BASE_URL=<url_preview>` para ejecutar `completeForcedPasswordChange`; si está vacío, `HttpBffAuthService` falla de forma segura (`NetworkOrServerException`).
- **Estado remoto:** Sin cambios en Supabase Staging, Producción, Vercel Preview ni repositorio remoto (`0` commits, `0` pushes); `apps/jat-demo` intacto.
