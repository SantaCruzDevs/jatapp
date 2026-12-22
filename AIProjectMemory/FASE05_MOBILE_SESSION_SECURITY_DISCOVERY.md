# FASE 05 — MOBILE SESSION SECURITY HARDENING
## DISCOVERY TÉCNICO Y ANÁLISIS DE IMPACTO (SOLO LECTURA)

- **Fecha:** 2026-12-22
- **Modalidad:** `READ-ONLY` (`0` cambios de código, SQL, RLS, RPC, Staging o Producción)
- **Baseline Git verificado:** Rama `staging`, `HEAD = 866dd4c309e4d4977d3e34ccad2eb8c937cf5675` (`origin/staging` sincronizada)
- **Dictamen de viabilidad:** **`READY FOR IMPLEMENTATION`**

---

## 1. Resumen Ejecutivo

Este Discovery define el diseño técnico para cerrar los **3 hallazgos `PARTIAL`** identificados en `E2E-09` de `FASE 04` sin introducir polling, timers innecesarios ni cambios en PostgreSQL (`0` migraciones SQL/RLS/RPC requeridas). Los cambios se acotan a `apps/jat-driver` (Bloques A, B y C) y una actualización coordinada mínima en `apps/jat-app/app/api/auth/force-password-change/route.ts` (Bloque C).

---

## 2. Estado de los Tres Hallazgos (`E2E-09`)

| Bloque | Hallazgo Actual | Archivo Principal | Clasificación Actual |
|---|---|---|---|
| **A — Logout global** | `signOut()` usa exclusivamente `SignOutScope.local`, dejando el refresh token vigente en GoTrue hasta su expiración natural. | `apps/jat-driver/lib/features/auth/data/supabase_auth_gateway.dart:197-207` | `PARTIAL` |
| **B — Revocación en sync** | `DriverRidesController._executeSync()` captura cualquier error y muestra mensaje genérico sin distinguir `401`/revocación/cuenta inactiva para disparar `signOut()`. | `apps/jat-driver/lib/features/rides/application/driver_rides_controller.dart:318-329` | `PARTIAL` |
| **C — `force-password-change` + `token_valid_after`** | WebApp no actualiza `token_valid_after` al cambiar contraseña, y Flutter llama `restoreSession()` que reutiliza `currentSession` (conservando un `iat` antiguo). | `apps/jat-app/app/api/auth/force-password-change/route.ts:147-155` + `apps/jat-driver/lib/features/auth/application/auth_controller.dart:184-191` | `PARTIAL` |

---

## 3. Análisis Técnico por Bloque

### 3.1 Bloque A — Logout Global (`SignOutScope.global` + fallback local)
- **Comportamiento actual:** `SupabaseAuthGateway.signOut()` llama `_safeLocalSignOut()` (`SignOutScope.local`). `AuthController.signOut()` desactiva token FCM, llama `_gateway.signOut()`, limpia `SecureSessionStorage` y pasa a `AuthStatus.unauthenticated`. Todos los controladores (`DriverRidesController`, `RideHistoryController`, `DriverTicketsController`, `DriverBalanceController`) escuchan `authControllerProvider` y limpian estado/caches/Realtime; `GoRouter` redirige a `/login`.
- **Problema:** En otro dispositivo o con refresh token extraído, el refresh token no se revoca en GoTrue al cerrar sesión.
- **Diseño propuesto:**
  1. `SupabaseAuthGateway.signOut()`: intentar `_client.auth.signOut(scope: sb.SignOutScope.global)` con timeout acotado (ej. `5 s`).
  2. Ante cualquier excepción (sin red, timeout, `401`/`403`, token ya revocado), ejecutar `_safeLocalSignOut()` (`SignOutScope.local`).
  3. En `AuthController.signOut()`: añadir guardia `single-flight` (`_isSigningOut`) para evitar llamadas reentrantes, garantizar `try/finally` para que `_storage.clearAll()` y `state = AuthState.unauthenticated(...)` se ejecuten **siempre**, sin ciclos de reintentos.

### 3.2 Bloque B — Revocación Durante Sincronización (`DriverRidesController._executeSync()`)
- **Comportamiento actual:** `SupabaseRideDetailRepository.fetchActiveRides()` no mapea excepciones mediante `ErrorMapper.map`. `_executeSync()` captura cualquier `e` y solo asigna `'No se pudo actualizar tus carreras. Reintenta.'`, manteniendo timers/Realtime/sesión activos.
- **Regla crítica — distinción de `42501`:**
  - `ErrorMapper.map` actualmente convierte **todo** `PostgrestException(code: '42501')` en `SessionRevokedException`. Sin embargo, un `42501` puede ser:
    - **Revocación / inactividad real:** mensaje contiene `'cuenta inactiva'`, `'sesión revocada'`, `'autenticación de usuario requerida'`, `'auth.uid()'`, `'jwt'`, o HTTP `401` / `PGRST301` (`AuthApiException` `401` / `expired` / `refresh_token`).
    - **Violación de permisos / propiedad normal:** ej. `'la carrera no pertenece al conductor'`, `'no está autorizado a modificar esta carrera'`, `'rol no autorizado'`, `'permission denied for table...'`.
- **Diseño propuesto:**
  1. En `SupabaseRideDetailRepository.fetchActiveRides()`: capturar y mapear errores (o propagar `ErrorMapper.map`).
  2. Introducir clasificación precisa (`SessionInvalidationClassifier` / refinamiento en `ErrorMapper` o helper dedicado) que distinga `401` / `PGRST301` / `42501` por cuenta inactiva/sesión revocada vs `42501` de permisos de negocio y vs errores transitorios (`SocketException`, `TimeoutException`, `5xx`).
  3. En `DriverRidesController._executeSync()`:
     - Si es invalidación real de sesión/cuenta: cancelar `_fallbackTimer` / `_resyncDebounceTimer`, incrementar `_syncEpoch`, limpiar `rides`, desconectar `_realtime.disconnect()`, y llamar **una sola vez** a `authControllerProvider.notifier.signOut(reason: mapped.message)` (verificando `auth.status != AuthStatus.unauthenticated`).
     - Si es error de red temporal o permiso normal: conservar sesión, mostrar `errorMessage` recuperable y **nunca** cerrar sesión.

### 3.3 Bloque C — Cambio Obligatorio de Contraseña (`token_valid_after`)
- **Flujo actual:**
  1. `ADMIN` crea/resetea usuario con `must_change_password = true`.
  2. `DRIVER` inicia sesión en Android → `AuthStatus.mustChangePassword` → pantalla `MustChangePasswordScreen`.
  3. Flutter llama `POST /api/auth/force-password-change` con Bearer `access_token` (`D-055`).
  4. WebApp valida `requireActiveApiUser`, actualiza password en GoTrue, marca `must_change_password = false` y `password_changed_at`, **sin tocar `token_valid_after`**.
  5. Flutter llama `restoreSession()`, que ve `currentSession != null && !currentSession.isExpired` y reutiliza el JWT viejo.
- **Qué pasa si activamos `token_valid_after = now()` sin coordinar:**
  - Las sesiones antiguas en otros dispositivos y WebApp quedan inmediatamente rechazadas por `is_active_account()` (PostgreSQL RLS) y `requireActiveApiUser()` (WebApp) — **deseado**.
  - Pero el dispositivo actual (Flutter o WebApp) también quedaría bloqueado al instante si conserva el JWT antiguo!
- **Diseño coordinado propuesto (`0` cambios SQL):**
  1. **WebApp (`apps/jat-app/app/api/auth/force-password-change/route.ts`):**
     - Sellar `token_valid_after: nowIso` en `profiles.update(...)` junto a `must_change_password: false`.
     - Si `ctx.transport === 'cookie'` (Web), reautenticar vía `supabaseServer.auth.signInWithPassword({ email: userEmail, password: newPassword })` para emitir nuevas cookies `HttpOnly` con `iat >= token_valid_after` en la misma respuesta.
     - Si `ctx.transport === 'bearer'` (Móvil), retornar `200` (`success: true`); el cliente móvil obtendrá su nueva sesión inmediatamente.
  2. **Flutter (`AuthGateway` + `AuthController.completeForcedPasswordChange`):**
     - Añadir método `reauthenticateAfterPasswordChange({required String newPassword})` en `AuthGateway` (`SupabaseAuthGateway`): toma `email = _client.auth.currentUser?.email`, ejecuta `_client.auth.signInWithPassword(email: email, password: newPassword)` para obtener un `access_token` y `refresh_token` nuevos con `iat >= token_valid_after`, valida el perfil con `validateActiveDriverAccount` y retorna el nuevo `DriverSession`.
     - `AuthController.completeForcedPasswordChange` guarda los nuevos tokens en `SecureSessionStorage`, actualiza estado a `AuthState.authenticated(newSession)` y sincroniza FCM.
     - Si `signInWithPassword` falla por red tras éxito del cambio de contraseña, limpia tokens locales y envía a `/login` con mensaje claro para reingresar con la nueva contraseña (fail-closed, sin bucle).

---

## 4. Flujo de Autenticación Propuesto (Resumen)

- **Login / Restore:** `signInWithPassword` / `restoreSession` → `validateActiveDriverAccount` (valida `is_active`, `iat >= token_valid_after`, `role == 'DRIVER'`, `driver.status != 'baja'`).
- **Force Password Change:** `BFF /api/auth/force-password-change` (sella `token_valid_after` + renueva cookies en Web) → Flutter `reauthenticateAfterPasswordChange(newPassword)` → nuevo JWT (`iat >= token_valid_after`) → `authenticated`.
- **Runtime Revocation:** `DriverRidesController` / `History` / `Tickets` / `Balance` detectan `401` / `SessionRevokedException` / `AccountInactiveException` → `signOut()` único → limpieza total + Realtime `removeChannel` → `/login`.
- **Logout:** `deactivateOnSignOut` → `SignOutScope.global` (timeout `5 s`, fallback `SignOutScope.local`) → `clearAll()` → `unauthenticated` → limpieza de controladores.

---

## 5. Matriz de Impacto

| Elemento | Estado Actual | Cambio Propuesto | Riesgo | Prueba |
|---|---|---|---|---|
| `supabase_auth_gateway.dart` | `SignOutScope.local` único | `SignOutScope.global` + timeout + fallback local; `reauthenticateAfterPasswordChange` | Bajo | Unitarias logout global/offline/fallback + reauth |
| `auth_gateway.dart` | Sin método de reauth post-cambio | Agregar `reauthenticateAfterPasswordChange` | Bajo | Mocks actualizados en tests |
| `auth_controller.dart` | `completeForcedPasswordChange` usa `restoreSession`; `signOut` sin guard | Usar `reauthenticateAfterPasswordChange`; guard `_isSigningOut` en `signOut` | Medio (compatibilidad Web/Flutter) | Widget/unit tests `force-password-change` y `signOut` |
| `error_mapper.dart` / `supabase_ride_repository.dart` | `fetchActiveRides` no mapea errores; `42501` indiscriminado | Distinguir `42501` revocación/inactivo vs permiso normal; mapear en `fetchActiveRides` | Medio (evitar falsos logouts) | Tests `401`, `42501` revocado, `42501` permiso normal, red |
| `driver_rides_controller.dart` | `_executeSync()` muestra error genérico | Auto-`signOut()` una sola vez ante sesión inválida; desconectar Realtime | Medio | Tests revocación en sync, concurrencia y red |
| `apps/jat-app/app/api/auth/force-password-change/route.ts` | No actualiza `token_valid_after` | Actualizar `token_valid_after` + renovar cookies Web si `cookie` | Medio (impacta sesiones Web/Móvil previas) | Unit/HTTP test Bearer + Cookie + 2.º dispositivo |

- **SQL / RLS / RPC:** **No se requieren cambios.** `is_active_account()` y `requireActiveApiUser()` ya validan `token_valid_after`.
- **Roles afectados:** `DRIVER` en Flutter; todos los roles en Web que pasen por `force-password-change` (beneficio de seguridad homogéneo).

---

## 6. Riesgos y Mitigaciones

1. **Falso logout por `42501` de negocio:** Mitigado clasificando explícitamente mensajes de `is_active_account()`/`auth.uid()` y `401`/`PGRST301` frente a mensajes de ownership.
2. **Desincronización de reloj (`iat` vs `token_valid_after`):** Mitigado porque `reauthenticateAfterPasswordChange` ejecuta un nuevo `signInWithPassword` en GoTrue posterior al `UPDATE profiles` en el backend (`iat_nuevo >= token_valid_after`).
3. **Bloqueo de logout sin internet:** Mitigado con timeout `5 s` en `SignOutScope.global` y fallback garantizado a `SignOutScope.local` + `clearAll()`.

---

## 7. Plan de Pruebas (`FASE 05`)

- **Logout:** global exitoso; global fallido con fallback local; sin conexión; token inválido; limpieza de 4 controladores (`Rides`, `History`, `Tickets`, `Balance`); navegación `/login`.
- **Revocación:** sesión revocada en `_executeSync()`; usuario inactivo; `401`/`PGRST301`; `42501` por permiso normal (NO cierra sesión); error de red (NO cierra sesión); Realtime conectado durante revocación (`removeChannel`); solicitudes concurrentes (`1` solo `signOut`).
- **Cambio de contraseña (`token_valid_after`):** cambio obligatorio desde Flutter → nuevo JWT válido; invalidación de 2.º dispositivo y WebApp anterior; flujo WebApp cookie sigue activo tras cambio; `ADMIN` reset + login; sesión vencida durante proceso.
- **Regresión:** Login, Inicio, Historial, Mis Tickets, Mi Balance, Realtime, Recargos, Finalización (`64` pruebas existentes + nuevas).

---

## 8. Criterios de Aceptación y Orden de Implementación

1. **Orden recomendado:**
   - Paso 1: Bloque A (`SignOutScope.global` + fallback + guard `signOut`).
   - Paso 2: Bloque B (`ErrorMapper` / `fetchActiveRides` + `_executeSync()` auto-`signOut`).
   - Paso 3: Bloque C coordinado (`force-password-change` Web + `reauthenticateAfterPasswordChange` Flutter).
   - Paso 4: Pruebas unitarias/HTTP/widget + QA controlado en Staging (`sfasatzcowqwrtgsbagh`) con 2 sesiones simultáneas.
2. **Criterios de aceptación:** `0` falsos logouts por red o permisos normales, invalidación real en 2.º dispositivo tras `force-password-change` y logout global, `0` polling/timers nuevos, `flutter analyze = 0`, `flutter test PASS`, `tsc`/`eslint`/`next build` `PASS` en `apps/jat-app`.

---

## 9. Dictamen de Viabilidad

- **Dictamen:** **`READY FOR IMPLEMENTATION`** (sujeto a autorización expresa del usuario, incluyendo el cambio acotado en `apps/jat-app/app/api/auth/force-password-change/route.ts` para Bloque C).
