# FASE 05 — VALIDACIÓN COMPLEMENTARIA READ-ONLY
## MOBILE SESSION SECURITY HARDENING (BLOQUES A, B Y C)

- **Fecha:** 2026-12-22
- **Modalidad:** `READ-ONLY` (`0` cambios de código, SQL, RLS, RPC, Staging o Producción)
- **Baseline Git:** `staging` @ `866dd4c309e4d4977d3e34ccad2eb8c937cf5675`
- **Dictamen:** **`READY WITH DESIGN ADJUSTMENTS`** *(se confirman 3 ajustes de diseño sin necesidad de cambios SQL/RLS/RPC)*

---

## 1. Bloque A — Logout Global (`gotrue-2.27.3` + `AuthController`)

### Evidencia Inspeccionada
- `C:\Users\Murichi\AppData\Local\Pub\Cache\hosted\pub.dev\gotrue-2.27.3\lib\src\gotrue_client.dart:1078-1113`:
  - `signOut({SignOutScope scope = SignOutScope.local})` llama `_signOut(scope, SignOutReason.userInitiated)`.
  - Cuando `scope != SignOutScope.others`, `gotrue` **primero** ejecuta `_removeSession()`, borra `code-verifier` y emite `AuthChangeEvent.signedOut` (`L1088-1096`), y **después** llama `await admin.signOut(accessToken, scope: scope)` (`L1101`).
  - `gotrue` ignora internamente HTTP `401`, `403` y `404` (`L1106-1110`), y únicamente relanza otros errores (red, timeout, `5xx`).
- `apps/jat-driver/lib/features/auth/application/auth_controller.dart:151-161`:
  - `AuthController.signOut()` desactiva FCM (`deactivateOnSignOut`), llama `_gateway.signOut()`, limpia `_storage.clearAll()` y emite `AuthState.unauthenticated`.

### Riesgo Confirmado y Ajuste de Diseño
1. **Reentrancia:** Al emitir `AuthChangeEvent.signedOut`, `AuthController._handleSessionEvent` puede disparar un segundo `signOut()`. **Ajuste:** agregar guardia `single-flight` (`bool _isSigningOut = false`) en `AuthController.signOut()`.
2. **Garantía de limpieza ante timeout/error:** En `SupabaseAuthGateway.signOut()`, ejecutar `await _client.auth.signOut(scope: sb.SignOutScope.global).timeout(const Duration(seconds: 5))`; en `catch` (offline/`TimeoutException`/`5xx`), ejecutar `_safeLocalSignOut()` (`idempotente`). En `AuthController.signOut()`, envolver `deactivateOnSignOut` y `_gateway.signOut()` en `try/finally` para que `_storage.clearAll()` y `state = AuthState.unauthenticated(...)` se ejecuten **siempre**.

---

## 2. Bloque B — Clasificación Precisa de Errores (`401`, `PGRST301`, `42501`)

### Evidencia Inspeccionada
- `apps/jat-driver/lib/core/errors/error_mapper.dart:13-48`: actualmente **todo** `PostgrestException(code: '42501')` se mapea a `SessionRevokedException` (`L41-45`).
- `apps/jat-app/supabase/migrations/20261202000002_sec_inv_03_rls_and_jwt_cutoff_hardening.sql:20-91` (`is_active_account()`) y `20261215000002_f03_b_rpc_authorization_hardening.sql`:
  - **Cuenta inactiva / sesión revocada (`42501`):** mensajes explícitos `'cuenta inactiva'`, `'sesión revocada'`, `'autenticación de usuario requerida'`, `'perfil de conductor operativo no encontrado'`.
  - **JWT expirado o inválido:** HTTP `401`, `PostgrestException(code: 'PGRST301')`, `AuthApiException` (`401` / `'jwt'` / `'expired'` / `'refresh_token'`).
  - **Permisos de negocio (`42501` NO revocación):** `'la carrera no pertenece al conductor'`, `'no está autorizado a modificar esta carrera'`, `'rol no autorizado'`, `'permission denied for table...'`.
- `apps/jat-driver/lib/features/rides/data/supabase_ride_repository.dart:102-116`: `fetchActiveRides()` no envolvía errores con `ErrorMapper.map`.

### Ajuste de Diseño (Sin Falsos Logouts)
1. Refinar `ErrorMapper.map` para `PostgrestException`:
   - `code == 'PGRST301'` o status `'401'` → `SessionRevokedException`.
   - `code == '42501'` → solo mapear a `AccountInactiveException` / `SessionRevokedException` si el mensaje indica cuenta inactiva, sesión revocada o ausencia de `auth.uid()`/`JWT`; si corresponde a permiso de negocio/propiedad/tabla, mapear a `NetworkOrServerException` (o `UnauthorizedActionException`) **sin cerrar sesión**.
2. En `SupabaseRideDetailRepository.fetchActiveRides()`: envolver en `try/catch` con `ErrorMapper.map(e)`.
3. En `DriverRidesController._executeSync()`: si `mapped is SessionRevokedException || mapped is AccountInactiveException`, cancelar timers, incrementar `_syncEpoch`, desconectar `_realtime.disconnect()`, limpiar `rides` y llamar **una sola vez** a `authControllerProvider.notifier.signOut(reason: mapped.message)`. Errores de red, timeout, `5xx` o permisos de negocio conservan la sesión.

---

## 3. Bloque C — Validación Prioritaria de `token_valid_after` y Carrera Temporal

### Evidencia Exacta SQL y WebApp
- **Columna (`20261202000001:20`):** `token_valid_after TIMESTAMPTZ NOT NULL DEFAULT '-infinity'::timestamptz`.
- **SQL `is_active_account()` (`20261202000002:70-85`):**
  ```sql
  v_iat_epoch := v_iat_raw::double precision;
  v_iat_ts := to_timestamp(v_iat_epoch);
  IF v_iat_ts IS NULL OR v_iat_ts < date_trunc('second', v_token_valid_after) THEN
    RETURN FALSE;
  END IF;
  ```
- **WebApp `isTokenIssuedBeforeCutoff()` (`require-active-user.ts:44-52`):**
  ```ts
  const cutoffSeconds = Math.floor(cutoffMs / 1000);
  return iatSeconds < cutoffSeconds;
  ```
- **Conclusión sobre precisión:** Ambos lados comparan **`iat` (segundos enteros) `< floor(token_valid_after)`**. Si `iat == floor(token_valid_after)`, el JWT **es aceptado**.

### Escenario de Carrera Temporal Confirmado (Clock Skew)
1. **Dentro del mismo segundo sin clock skew:** `token_valid_after = 1000.900s` (`floor = 1000`) y nuevo JWT `iat = 1000` → `1000 < 1000` es `false` → nuevo JWT **aceptado**; JWT anterior de otro minuto (`iat = 990 < 1000`) → **rechazado**.
2. **Riesgo real — Clock Skew Vercel ↔ Supabase GoTrue:** Si el reloj del servidor Next.js está `1s` adelantado respecto a GoTrue (`token_valid_after = 1001.1s → floor 1001`, mientras GoTrue emite `iat = 1000`), **`1000 < 1001` rechazaría el JWT recién emitido**!

### Ajuste de Diseño Definitivo (0 Cambios SQL)
1. **WebApp (`apps/jat-app/app/api/auth/force-password-change/route.ts`):**
   - Actualizar contraseña (`updateUserById`), luego si `ctx.transport === 'cookie'` reautenticar con `supabaseServer.auth.signInWithPassword({ email: userEmail, password: newPassword })` (emite nuevas cookies `HttpOnly` en la misma respuesta HTTP vía `cookieMap` + `cookieStore.set` de `lib/supabase/server.ts`), obtener el `iat` del nuevo JWT y sellar `token_valid_after = new Date(newJwtIat * 1000).toISOString()`.
   - Si `ctx.transport === 'bearer'` (Móvil): sellar `token_valid_after = new Date().toISOString()` y devolver `{ success: true, tokenValidAfter }` en el JSON.
2. **Flutter (`completeForcedPasswordChange` + `SupabaseAuthGateway`):**
   - Reemplazar `restoreSession()` por `reauthenticateAfterPasswordChange(newPassword)` (`signInWithPassword` con `_client.auth.currentUser?.email` + `newPassword`).
   - Verificar `isJwtIssuedBeforeCutoff(newAccessToken, serverTokenValidAfter)`: si por clock skew (`<= 2 s`) el `iat` recién emitido quedó `1–2 s` por debajo, esperar `1100 ms` y ejecutar `refreshSession()` **una sola vez** (acotado, sin bucle).
   - Si `reauthenticateAfterPasswordChange` falla por red tras éxito en el servidor, limpiar almacenamiento local (`clearAll()`) y enviar a `/login` (fail-closed, nunca dejar sesión vieja).

---

## 4. Orden Definitivo de Implementación y Criterios de Aceptación

1. **Orden:** Bloque A (`SignOutScope.global` + fallback + `_isSigningOut`) → Bloque B (`ErrorMapper` + `fetchActiveRides` + `_executeSync`) → Bloque C (`force-password-change` Web + `reauthenticateAfterPasswordChange` Flutter).
2. **Criterios:** `0` falsos logouts por red o permisos de negocio; invalidación real de sesión anterior / 2.º dispositivo; `0` polling/timers nuevos; `flutter analyze = 0`, `flutter test PASS`, `tsc`/`eslint`/`next build PASS`.
3. **Dictamen:** **`READY WITH DESIGN ADJUSTMENTS`** (esperando autorización expresa para implementar).
