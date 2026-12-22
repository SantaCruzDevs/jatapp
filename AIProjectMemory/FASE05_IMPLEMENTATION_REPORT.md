# FASE 05 — Mobile Session Security Hardening: Implementation & QA Report

- **Fecha:** `2026-12-22`
- **Rama / HEAD base:** `staging` @ `866dd4c309e4d4977d3e34ccad2eb8c937cf5675` (sin commits ni push realizados)
- **Entorno Staging verificado:** Supabase `sfasatzcowqwrtgsbagh` + servidor local Next.js `http://127.0.0.1:3105`
- **Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo`:** No tocados (`D-030`)
- **Dictamen Final:** **`PASS`** (Bloques A, B y C implementados, `flutter analyze` `0` issues, `flutter test` `75/75 PASS`, WebApp `tsc`/`lint`/`next build` `PASS`, y QA controlado en Staging `PASS` con colisión real de `iat` en el mismo segundo).

---

## 1. Alcance Implementado

### Bloque A — Logout Global y Single-Flight (`apps/jat-driver`)
- [`supabase_auth_gateway.dart`](../apps/jat-driver/lib/features/auth/data/supabase_auth_gateway.dart): `signOut()` ejecuta `SignOutScope.global` con timeout de `5s` y fallback seguro a `_safeLocalSignOut()` (`SignOutScope.local`) ante error o timeout.
- [`auth_controller.dart`](../apps/jat-driver/lib/features/auth/application/auth_controller.dart): agregado guard `_isSigningOut` (single-flight), bloqueo de reentrada ante `AuthSessionEventType.signedOut` / `sessionExpired` durante el cierre, y bloque `try/finally` garantizando limpieza de `SecureSessionStorage` (`clearAll()`) y transición a `AuthStatus.unauthenticated`.

### Bloque B — Clasificación de Errores y Revocación en Sync (`apps/jat-driver`)
- [`app_exception.dart`](../apps/jat-driver/lib/core/errors/app_exception.dart): agregada excepción `UnauthorizedActionException` para permisos de negocio (`42501`) que no implican sesión revocada ni cuenta inactiva.
- [`error_mapper.dart`](../apps/jat-driver/lib/core/errors/error_mapper.dart): `PostgrestException` clasifica `PGRST301` / `401` / JWT inválido como `SessionRevokedException`; `42501` con mensajes de cuenta inactiva/dada de baja como `AccountInactiveException`; `42501` con mensajes de sesión revocada / autenticación requerida / `auth.uid` / `jwt` como `SessionRevokedException`; y otros `42501` de negocio como `UnauthorizedActionException`.
- [`supabase_ride_repository.dart`](../apps/jat-driver/lib/features/rides/data/supabase_ride_repository.dart): `fetchActiveRides()` envuelve excepciones mediante `ErrorMapper.map`.
- [`driver_rides_controller.dart`](../apps/jat-driver/lib/features/rides/application/driver_rides_controller.dart): `_executeSync()` dispara `_resetSession()` + `signOut()` único (protegido por `_isTriggeringSignOut`) ante `SessionRevokedException` o `AccountInactiveException`, preservando la sesión ante `UnauthorizedActionException` o `NetworkOrServerException`.

### Bloque C — Cambio Obligatorio de Contraseña y `token_valid_after`
- [`force-password-change/route.ts`](../apps/jat-app/app/api/auth/force-password-change/route.ts): captura `oldIat` del JWT actual, actualiza la contraseña vía `updateUserById`, revoca sesiones globales vía `admin.signOut(accessToken, 'global')`, emite sesión fresca (`supabaseServer` para transporte `cookie` o cliente aislado para `bearer`), garantiza `newIat > oldIat` (espera `1050 ms` una sola vez únicamente si ocurre colisión en el mismo segundo), sella `profiles.token_valid_after = new Date(cutoffSeconds * 1000).toISOString()` y falla cerrado (`503` con `reauthRequired: true`) si falla la reemisión.
- [`auth_gateway.dart`](../apps/jat-driver/lib/features/auth/domain/auth_gateway.dart) & [`supabase_auth_gateway.dart`](../apps/jat-driver/lib/features/auth/data/supabase_auth_gateway.dart): agregado `reauthenticateAfterPasswordChange({required String newPassword})`.
- [`auth_controller.dart`](../apps/jat-driver/lib/features/auth/application/auth_controller.dart): `completeForcedPasswordChange()` reemplaza `restoreSession()` por `reauthenticateAfterPasswordChange(newPassword: newPassword)` y falla cerrado con `signOut()` si falla la reautenticación o `saveTokens()` después de haberse cambiado la contraseña.

---

## 2. Pruebas Locales Ejecutadas

| Suite / Comando | Resultado | Detalle |
|---|---|---|
| `flutter analyze` (`apps/jat-driver`) | **`PASS`** | `No issues found! (ran in 2.0s)` |
| `flutter test` (`apps/jat-driver`) | **`PASS` (`75/75`)** | Incluye los `64` tests existentes (actualizando los 10 `FakeAuthGateway`) + `11` nuevos tests en [`fase05_session_security_test.dart`](../apps/jat-driver/test/fase05_session_security_test.dart) cubriendo Bloques A, B y C. |
| `npx tsc --noEmit` (`apps/jat-app`) | **`PASS`** | `0` errores |
| `npm run lint` (`apps/jat-app`) | **`PASS`** | `0` errores (`5` warnings preexistentes en `login/page.tsx` y `admin/users/page.tsx`) |
| `npm run build` (`apps/jat-app`) | **`PASS`** | Compilación exitosa (`40/40` rutas) |

---

## 3. QA Controlado en Supabase Staging (`sfasatzcowqwrtgsbagh`)

Ejecutado con usuario efímero `DRIVER` (`qa_f05_<ts>@jat-qa.invalid`) y servidor local `next start -p 3105` apuntando a Staging:

| Caso | Resultado | Evidencia observada |
|---|---|---|
| **QA-A — Logout Global** | **`PASS`** | `clientA.auth.signOut({ scope: 'global' })` sin error; `clientB.auth.refreshSession` rechazado (`"Invalid Refresh Token: Refresh Token Not Found"`) y `admin.auth.getUser(accessB)` rechazado (`"Auth session missing!"`). |
| **QA-B — Clasificación de errores (`is_active = false`)** | **`PASS`** | Con `profiles.is_active = false`, `get_driver_cash_summary` retornó `code: "42501"`, `message: "Permiso denegado: cuenta inactiva o sesión revocada."` (coincidente con `ErrorMapper`). *Nota:* `check_ride_ticket_eligible` sobre UUID inexistente retornó `code: null` (`{eligible: false}`); el caso `42501` de negocio quedó cubierto por prueba unitaria en `fase05_session_security_test.dart`. |
| **QA-C — Colisión `iat` en el mismo segundo + `force-password-change`** | **`PASS`** | Login concurrente A y B en el mismo segundo (`oldIatA = 1797913617`, `oldIatB = 1797913617`). `POST /api/auth/force-password-change` retornó `200`, `mustChangePasswordAfter = false`, `tokenValidAfterIso = "2026-12-22T04:26:59+00:00"` (`1797913619`). Dispositivo A reautenticado con nueva contraseña obtuvo `newIatA = 1797913619` (`get_driver_cash_summary` `error: null`, `/api/auth/me` `200`). Dispositivo B con `oldIatB = 1797913617` fue rechazado en `get_driver_cash_summary` (`42501`: `"Permiso denegado: cuenta inactiva o sesión revocada."`) y en `/api/auth/me` (`401`). |
| **Limpieza e integridad de Staging** | **`PASS`** | Usuario, perfil y conductor efímeros eliminados en `finally`. Baseline idéntico antes y después: `totalRides=3`, `activeRides=0`, `driversTotal=21`, `driversAvailable=21`, `tickets=0`, `settlements=0`, `customers=8`, `outbox=2`. |
