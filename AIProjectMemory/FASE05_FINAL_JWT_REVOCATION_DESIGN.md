# FASE 05 — DISEÑO DEFINITIVO DE REVOCACIÓN JWT (`token_valid_after` + `iat`)
## AUDITORÍA TÉCNICA READ-ONLY

- **Fecha:** 2026-12-22
- **Modalidad:** `READ-ONLY` (`0` cambios de código, SQL, RLS, RPC, Staging o Producción)
- **Baseline Git:** `staging` @ `866dd4c309e4d4977d3e34ccad2eb8c937cf5675`
- **Dictamen Final:** **`READY FOR IMPLEMENTATION`**

---

## 1. Evidencia Inspeccionada

- **PostgreSQL `is_active_account()` (`20261202000002:83`):** `IF v_iat_ts IS NULL OR v_iat_ts < date_trunc('second', v_token_valid_after) THEN RETURN FALSE; END IF;`
- **WebApp `isTokenIssuedBeforeCutoff()` (`apps/jat-app/lib/auth/require-active-user.ts:44-52`):** `cutoffSeconds = Math.floor(Date.parse(tokenValidAfter) / 1000); return iatSeconds < cutoffSeconds;`
- **GoTrue Admin (`@supabase/auth-js/dist/module/GoTrueAdminApi.js:65-77, 687-699`):** `updateUserById` actualiza contraseña en GoTrue; `signOut(jwt, 'global')` invoca `POST /logout?scope=global`, revocando los refresh tokens en `auth.sessions`.

---

## 2. Análisis del Escenario Crítico (`iat` Compartido en el Mismo Segundo)

Escenario: Dispositivo A (`JWT_A1`, `iat=1000`) y Dispositivo B (`JWT_B1`, `iat=1000`) inician sesión en el segundo `1000`. En ese mismo segundo (`1000.5s`), A cambia su contraseña.

- **¿Qué ocurre si `token_valid_after` se fija en `1000`?**
  Como `is_active_account()` e `isTokenIssuedBeforeCutoff()` evalúan `iat < floor(token_valid_after)`, la comparación `1000 < 1000` da **`FALSE`**. **El Dispositivo B (`JWT_B1`) seguiría autenticado** hasta que expire su access token (`1 hora`), aun si su refresh token fue revocado en GoTrue.
- **Condición matemática necesaria y suficiente:**
  Para invalidar inmediatamente a `JWT_B1` (`iat = 1000`) y aceptar al Dispositivo A (`JWT_A2`), es obligatorio que:
  $$\text{token\_valid\_after} \ge 1001\text{ s} \quad \land \quad \text{JWT}_{A2}.\text{iat} \ge 1001$$
  Es decir, **`JWT_A2.iat > oldJwt.iat`** y **`token_valid_after` sellado al segundo exacto de `JWT_A2.iat`** (usando el reloj de GoTrue, nunca el reloj local de Vercel/cliente).

---

## 3. Comparación de Alternativas

| Alternativa | Seguridad Real | Compatibilidad Web/Flutter | Riesgo Bloqueo Actual | SQL/RLS |
|---|---|---|---|---|
| **A. `token_valid_after = newJwt.iat` sin asegurar `newJwt.iat > oldJwt.iat`** | **Débil en mismo segundo** (`JWT_B1` sigue válido si `iat` coincide) | Alta | Nulo | `0` |
| **B. `token_valid_after = now() + 1s` sin alinear `JWT_A2`** | Alta contra B | **Riesgo de bloqueo de A** si GoTrue emite `iat` en segundo anterior | **Alto** | `0` |
| **C. `refreshSession()` tras `1100ms` fijo en Flutter** | Parcial (depende de espera ciega y reloj Vercel vs GoTrue) | Solo Flutter | Medio (clock skew) | `0` |
| **D. Combinada (RECOMENDADA): `signOut('global')` + `signInWithPassword` en servidor alineado (`newIat > oldIat` solo si hubo colisión de segundo) + `token_valid_after = newIat`** | **Máxima:** revoca refresh tokens en GoTrue e invalida **todos** los access tokens previos, incluso del mismo segundo | **100% Web (`cookie` vía `supabaseServer`) y Flutter (`bearer` vía `reauthenticateAfterPasswordChange`)** | **Cero** (`token_valid_after` proviene del `iat` emitido por GoTrue) | **`0` cambios SQL** |

---

## 4. Solución Definitiva (Sin Esperas Ciegas ni Clock Skew)

### En WebApp (`POST /api/auth/force-password-change`)
1. Autenticar solicitante con `requireActiveApiUser` y capturar `oldIat = decodeJwtIatSeconds(activeCheck.ctx.accessToken)`.
2. Validar complejidad y contraseña actual (`isolatedAuthClient.signInWithPassword`).
3. Actualizar contraseña (`supabaseAdmin.auth.admin.updateUserById(userId, { password: newPassword })`).
4. Revocar sesiones globales existentes (`supabaseAdmin.auth.admin.signOut(accessToken, 'global')` best-effort cuando exista `accessToken`, para invalidar refresh tokens de todos los dispositivos).
5. Emitir nueva sesión en GoTrue para obtener `newIat` del reloj de GoTrue:
   - Si `transport === 'cookie'`: usar `supabaseServer.auth.signInWithPassword({ email: userEmail, password: newPassword })` (escribe nuevas cookies `HttpOnly` en la respuesta HTTP).
   - Si `transport === 'bearer'`: usar `isolatedAuthClient.auth.signInWithPassword({ email: userEmail, password: newPassword })`.
   - Verificar `newIat = decodeJwtIatSeconds(newSession.access_token)`. **Únicamente si `oldIat !== null && newIat !== null && newIat <= oldIat`** (colisión en el mismo segundo, `< 1%` de los casos), esperar `1050 ms` y repetir `signInWithPassword` una vez para cruzar el borde de segundo (`newIat >= oldIat + 1`). En cualquier otro caso, **0 ms de espera**.
6. Sellar en `public.profiles`:
   `must_change_password: false`, `password_changed_at: nowIso`, **`token_valid_after: new Date(newIat * 1000).toISOString()`** (nunca menor que el `token_valid_after` previo).
7. Responder `200` (`{ success: true }`). *(Para `bearer`, Flutter reautentica inmediatamente con `signInWithPassword(newPassword)` y obtiene un `iat >= newIat == token_valid_after` sin clock skew).*

### En Flutter (`completeForcedPasswordChange`)
1. Llamar `_bffAuth.changeForcedPassword(...)`.
2. En lugar de `restoreSession()` o `1100ms` fijos, llamar `_gateway.reauthenticateAfterPasswordChange(newPassword: newPassword)` (`signInWithPassword` con `_client.auth.currentUser?.email` + `newPassword` + `validateActiveDriverAccount`).
3. Persistir los nuevos tokens en `SecureSessionStorage.saveTokens(newSession.tokens)` y transicionar a `AuthState.authenticated(newSession)`.

---

## 5. Manejo de Fallos Parciales (Fail-Closed)

| Fallo Parcial | Comportamiento Seguro |
|---|---|
| Cambio de contraseña + `token_valid_after` OK, pero `reauthenticate` falla (red/timeout) | Sesiones previas ya revocadas. Flutter limpia `_storage.clearAll()` y navega a `/login` para ingresar con la nueva contraseña. |
| Cambio OK en servidor, pero cliente pierde conexión antes de recibir `200` | Siguiente petición con JWT viejo recibe `401`/`42501` → auto-`signOut()` y `/login`. |
| Revocación OK, pero emisión de nuevo JWT en Web falla | `profiles.token_valid_after` sella `now()`, cookies quedan invalidadas y Web redirige a `/login` (`reauthRequired: true`). |
| Flutter recibe `200` y reautentica, pero falla `saveTokens()` en `SecureSessionStorage` | No mantener sesión en memoria desincronizada: ejecutar `_gateway.signOut()` + `clearAll()` y enviar a `/login`. |

---

## 6. Casos de Prueba y Criterios de Aceptación

- **Escenarios obligatorios:** `ADMIN` y `DRIVER` en Web y Flutter; login simultáneo A y B en el mismo segundo (`iat` idéntico) → cambio en A → B rechazado (`401`/`42501`) y A continúa activo; fallo de red post-cambio → `/login` fail-closed; `0` esperas fijas en flujo normal (`newIat > oldIat`).
- **Criterios de aceptación:** `0` cambios SQL/RLS/RPC; `0` tolerancias temporales debilitadas; `flutter analyze = 0`, `flutter test PASS`, `tsc`/`eslint`/`next build PASS`.

---

## 7. Dictamen Final

**`READY FOR IMPLEMENTATION`** — El diseño elimina la colisión de `iat` en el mismo segundo, elimina el clock skew Vercel↔GoTrue y no utiliza esperas ciegas en Flutter. Esperando autorización expresa del usuario para implementar **FASE 05** (Bloques A, B y C).
