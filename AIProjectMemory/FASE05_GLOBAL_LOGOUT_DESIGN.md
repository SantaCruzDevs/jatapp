# FASE 05 — BLOQUE A: Plan Técnico Definitivo (Opción B: Revocación Lógica por `session_id`)

- **Fecha:** `2026-12-22`
- **Estado:** **`IMPLEMENTED — STAGING PASS`** *(Migración `20261222000001` aplicada en Staging `86/86`, BFF + Flutter implementados, PG17 `PASS`, `flutter test 75/75 PASS`, WebApp `40/40`, Staging E2E `STAGING_F05_BLOQUE_A_E2E_ALL_PASS`)*
- **Baseline:** Rama `staging` @ `866dd4c309e4d4977d3e34ccad2eb8c937cf5675`
- **Entorno verificado (`READ-ONLY`):** Supabase Staging (`sfasatzcowqwrtgsbagh`)

---

## 1. Estado Real del Repositorio (Discovery Bloque 1)

- **PostgreSQL (`public.is_active_account()`):** Definida en [`20261202000002_sec_inv_03_rls_and_jwt_cutoff_hardening.sql`](../apps/jat-app/supabase/migrations/20261202000002_sec_inv_03_rls_and_jwt_cutoff_hardening.sql#L20-L95) (`owner = postgres`, `SECURITY DEFINER`, `search_path = public, pg_temp`). Valida `auth.uid()`, `profiles.is_active = TRUE`, `token_valid_after IS NOT NULL` y `iat >= date_trunc('second', token_valid_after)`. No valida todavía `session_id` en `auth.sessions`.
- **`profiles.token_valid_after`:** Protegida por [`protect_profile_security_columns()`](../apps/jat-app/supabase/migrations/20261202000001_rbac_users_lifecycle_hardening.sql#L185-L217) (`42501` si no es `service_role`/`postgres`).
- **`requireActiveApiUser()` (`apps/jat-app/lib/auth/require-active-user.ts`):** Usada por **`21` rutas BFF** en `apps/jat-app/app/api/**` (incluyendo `/api/auth/me`, `/api/auth/force-password-change`, `/api/mobile/device-tokens`, `/api/realtime/rides`, `/api/notifications/flush`, `/api/admin/**`, `/api/company/**`). Soporta Dual Transport (`Bearer` y `Cookie`).
- **`POST /api/auth/logout` (`apps/jat-app/app/api/auth/logout/route.ts`):** Actualmente solo soporta Cookie Web (`isSameOriginRequest`) y no actualiza `profiles.token_valid_after`.
- **`POST /api/auth/login` y `POST /api/auth/force-password-change`:** `login` emite cookies `HttpOnly` para Web (Android usa `signInWithPassword` directo); `force-password-change` (Bloque C ya implementado) sella `token_valid_after` y revoca GoTrue.
- **Flutter (`apps/jat-driver`):** Bloques A (parcial con `SignOutScope.global`), B (`ErrorMapper` + auto-`signOut` en `_executeSync`) y C (`reauthenticateAfterPasswordChange`) implementados con `75/75` tests `PASS`.

---

## 2. Diseño SQL (Migración `20261222000001_f05_a_global_logout_session_cutoff.sql`)

### A. Tabla `public.auth_logout_operations`
- **Columnas:**
  - `id UUID PRIMARY KEY` (`logoutId`)
  - `user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE`
  - `cutoff_at TIMESTAMPTZ NOT NULL`
  - `source_session_id UUID NULL`
  - `transport TEXT NOT NULL CHECK (transport IN ('bearer', 'cookie'))`
  - `status TEXT NOT NULL DEFAULT 'CONFIRMED' CHECK (status IN ('CONFIRMED'))`
  - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
- **Índice:** `idx_auth_logout_ops_user_created ON public.auth_logout_operations(user_id, created_at DESC)`.
- **Retención:** Registro de auditoría e idempotencia ligero; depuración opcional de registros `> 90 días`.
- **RLS y Privilegios:** `ENABLE ROW LEVEL SECURITY` sin políticas para `anon`/`authenticated`; `REVOKE ALL ON TABLE public.auth_logout_operations FROM PUBLIC, anon, authenticated`. Acceso exclusivo vía RPC `SECURITY DEFINER` (`service_role`).

### B. RPC `public.register_global_logout_atomic`
- **Firma:** `register_global_logout_atomic(p_logout_id UUID, p_user_id UUID, p_min_cutoff TIMESTAMPTZ, p_source_session_id UUID DEFAULT NULL, p_transport TEXT DEFAULT 'bearer') RETURNS JSONB` (`SECURITY DEFINER`, `SET search_path = public, pg_temp`, `EXECUTE` solo `service_role`).
- **Lógica transaccional:**
  1. Valida parámetros no nulos y `p_transport IN ('bearer', 'cookie')`.
  2. Bloquea fila en `profiles` con `FOR UPDATE` (`P0002` si no existe; `42501` si `is_active IS NOT TRUE`).
  3. Idempotencia: si `p_logout_id` ya existe en `auth_logout_operations`, verifica `user_id = p_user_id` (si no coincide → `42501`) y retorna `{ ok: true, idempotent: true, effective_cutoff }`.
  4. Calcula `v_effective_cutoff := GREATEST(COALESCE(v_prev_cutoff, '-infinity'::timestamptz), date_trunc('second', p_min_cutoff))`.
  5. Actualiza `profiles.token_valid_after = v_effective_cutoff` e inserta en `auth_logout_operations` (`ON CONFLICT (id) DO NOTHING`).
  6. Retorna `{ ok: true, idempotent: false, effective_cutoff, previous_cutoff }`.

### C. RPC `public.is_session_valid_for_cutoff`
- **Firma:** `is_session_valid_for_cutoff(p_user_id UUID, p_session_id UUID, p_iat_epoch BIGINT) RETURNS BOOLEAN` (`STABLE`, `SECURITY DEFINER`, `SET search_path = public, pg_temp`, `EXECUTE` solo `service_role`).
- **Reglas (fail-closed):** Retorna `FALSE` si falta algún parámetro, si `profiles.is_active IS NOT TRUE` o `token_valid_after IS NULL`, si `to_timestamp(p_iat_epoch) < date_trunc('second', token_valid_after)`, o si **no** existe en `auth.sessions` una fila con `id = p_session_id AND user_id = p_user_id AND created_at >= date_trunc('second', token_valid_after)`.

### D. Actualización de `public.is_active_account()`
Conserva todas las validaciones existentes (`auth.uid()`, `is_active`, `token_valid_after`, `iat >= date_trunc('second', token_valid_after)`) y añade la extracción de `v_claims ->> 'session_id'` (`UUID` fail-closed) verificando:
```sql
EXISTS (
  SELECT 1 FROM auth.sessions s
  WHERE s.id = v_session_id
    AND s.user_id = v_uid
    AND s.created_at >= date_trunc('second', v_token_valid_after)
)
```
*(Usa índice único `sessions_pkey (id)` verificada en Staging; `postgres` tiene `SELECT=t`.)*

### E. Rollback (`rollback/20261222000001_f05_a_global_logout_session_cutoff_rollback.sql`)
Restaura `public.is_active_account()` de `20261202000002`, revoca y elimina `is_session_valid_for_cutoff` y `register_global_logout_atomic`, y elimina `public.auth_logout_operations`. Los valores ya escritos en `profiles.token_valid_after` **se preservan** para no rehabilitar JWTs ya invalidados por `iat`.

---

## 3. Diseño BFF (`apps/jat-app`)

- **`requireActiveApiUser()` (`lib/auth/require-active-user.ts`):**
  - Extrae `iat` y `sessionId` del JWT validado (`decodeJwtSessionId(accessToken)`).
  - Cuando `typedProfile.token_valid_after` no es nulo, invoca `supabaseAdmin.rpc('is_session_valid_for_cutoff', { p_user_id: userId, p_session_id: sessionId, p_iat_epoch: iat })`; si falla o devuelve `false`, responde `401` con `{ error: '...', code: 'TOKEN_CUTOFF_REVOKED' }`.
  - Al estar centralizado aquí, protege automáticamente las **21 rutas BFF**.
- **`POST /api/auth/logout` (`app/api/auth/logout/route.ts`):**
  - Dual Transport (`Cookie` con `isSameOriginRequest` `403`, o `Bearer` móvil `D-055`).
  - Autentica vía `requireActiveApiUser('api/auth/logout', request)` (nunca confía en `user_id` del body).
  - Lee o valida `logoutId` (UUID v4 en body, o generado en servidor para Web Cookie).
  - Calcula `minCutoffSec = Math.max(Math.floor(Date.now() / 1000), iat ?? 0) + 1` y llama `register_global_logout_atomic`.
  - Si `effectiveCutoffEpoch - nowSec > 2` → responde `503` controlado (`{ success: false, logicalRevoked: true, retryAfterSeconds }`); si `<= 2` → espera el cruce de segundo y responde `200 { success: true, globalRevoked: true, cutoffEpoch }`.
  - En Cookie Web ejecuta `supabase.auth.signOut({ scope: 'local' })` y limpia cookies `sb-*`. **Nunca** llama `admin.signOut('global')`.

---

## 4. Diseño Flutter (`apps/jat-driver`)

- **`SupabaseAuthGateway.signOut()`:** Usa exclusivamente `SignOutScope.local` (timeout `5s`, try/catch seguro), sin revocar sesiones de otros dispositivos en GoTrue.
- **`HttpBffAuthService.logoutGlobal({ required String accessToken, required String logoutId })`:** `POST /api/auth/logout` con timeout `6s` y manejo seguro de `401` Vercel Protection vs `TOKEN_CUTOFF_REVOKED`.
- **`AuthController.signOut()`:** Single-flight (`_isSigningOut`), desconecta Realtime, desactiva token FCM (best-effort), intenta `logoutGlobal` con `1` reintento breve ante timeout/503 transitorio, ejecuta `authGateway.signOut()` (`local`), y en `finally` limpia incondicionalmente `SecureSessionStorage.clearAll()` y pasa a `AuthStatus.unauthenticated`.
- **`AuthController.signIn()`:** Conserva `1` reintento acotado (`~1100 ms`) si colisiona en el mismo segundo con un logout simultáneo.

---

## 5. Matriz de Seguridad (18 Escenarios)

| # | Escenario | Resultado Esperado y Evidencia |
|---|---|---|
| 1 | Logout normal de 1 dispositivo | RPC registra operación + `token_valid_after`; `200`; `SecureSessionStorage` vacío. |
| 2 | Dos dispositivos con sesiones diferentes | Logout en A invalida `session_id` de B en PG/BFF; B se cierra en su siguiente sync/request. |
| 3 | Logout de A y sesión nueva de B | B en `T+1` crea nuevo `session_id` (`created_at >= cutoff`); A no llama `signOut('global')` → B permanece activo. |
| 4 | `refreshSession()` de sesión anterior | Nuevo JWT conserva `session_id` viejo (`created_at < cutoff`) → `401`/`42501` en PG, RPC y BFF. |
| 5–7 | JWT antiguo vs PostgREST / RPC / BFF | Rechazo inmediato: `42501` (`is_active_account()`), `401 TOKEN_CUTOFF_REVOKED` en BFF. |
| 8 | Sesión inexistente en `auth.sessions` | `is_active_account()` y `is_session_valid_for_cutoff()` retornan `FALSE` (fail-closed). |
| 9 | Usuario inactivo (`is_active = false`) | `42501` en PG/RPC/RLS, `403` en BFF; Flutter cierra sesión automáticamente. |
| 10 | Logout repetido con mismo `logoutId` | Idempotente (`effective_cutoff` sin avanzar segundos extra). |
| 11 | Dos logouts simultáneos | Serializados por `FOR UPDATE` en `profiles`; monotonicidad `GREATEST` garantizada. |
| 12 | Pérdida de conexión durante logout | Limpieza local en `finally` garantizada (`AuthStatus.unauthenticated`). |
| 13–14 | Fallo de RPC / Timeout tras confirmar RPC | `503` / timeout → limpieza local en `finally`; si RPC confirmó, acceso ya revocado. |
| 15 | Login inmediatamente posterior al cutoff | Espera de cruce de segundo en BFF (`<= 2s`) → nuevo login en `T+1` `200`. |
| 16 | Sesión válida de otro usuario | `logoutId` ajeno rechazado (`42501`); `user_id` siempre deriva del JWT validado. |
| 17–18 | Realtime y FCM tras logout | Realtime desconectado en `AuthController.signOut()`; token FCM desactivado best-effort. |

---

## 6. Plan de Pruebas y Regresión

1. **PG17 Local (`DB` + `DB_RB`):** Nueva suite verificando `auth_logout_operations`, `register_global_logout_atomic` (idempotencia, concurrencia `FOR UPDATE`, `GREATEST`), `is_session_valid_for_cutoff`, `is_active_account()` (`session_id` viejo tras refresh vs nuevo tras login) y rollback seguro.
2. **Flutter (`apps/jat-driver`):** `flutter analyze` (`0`), `flutter test` (`75+` tests incluyendo `logoutGlobal`, offline, reintentos y `SignOutScope.local`).
3. **WebApp (`apps/jat-app`):** `npx tsc --noEmit`, `npm run lint`, `npm run build` + unit tests de `logout/route.ts` y `require-active-user.ts`.
4. **Staging (`sfasatzcowqwrtgsbagh`):** Migración controlada + QA E2E con los 18 escenarios (incluyendo `refreshSession()` rechazado en PG/RPC/RLS y BFF, y sesión nueva de B intacta).

---

## 7. Etapas de Implementación y Dictamen

1. **Etapa 1:** Migración SQL + rollback + pruebas PG17 (`DB` y `DB_RB`).
2. **Etapa 2:** BFF (`require-active-user.ts`, `logout/route.ts`) + `tsc`/`lint`/`build`.
3. **Etapa 3:** Flutter (`bff_auth_service.dart`, `supabase_auth_gateway.dart`, `auth_controller.dart`, tests) + `flutter analyze` / `flutter test`.
4. **Etapa 4:** Aplicación controlada en Staging + QA E2E completo + limpieza.

**Dictamen:** **`READY FOR IMPLEMENTATION`** *(esperando autorización expresa)*.
