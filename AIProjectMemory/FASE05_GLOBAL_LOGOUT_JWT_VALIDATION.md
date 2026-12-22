# FASE 05 — Validación Final del Logout Global (Comportamiento de Access Token JWT Anterior)

- **Fecha:** `2026-12-22`
- **Entorno:** Supabase Staging (`sfasatzcowqwrtgsbagh`) + servidor local Next.js (`http://127.0.0.1:3105`, solo lectura sobre el repositorio)
- **Baseline:** Rama `staging` @ `866dd4c309e4d4977d3e34ccad2eb8c937cf5675` (sin modificaciones de código, SQL, RLS ni migraciones)
- **Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo`:** Intactos (`D-030`)
- **Dictamen:** **`PASS WITH CONDITIONS`** *(El logout global revoca de inmediato los refresh tokens, la sesión en Supabase Auth y los endpoints BFF basados en `getUser()`, pero **no** invalida de forma inmediata los access tokens JWT emitidos previamente frente a consultas PostgREST/RPC/RLS stateless hasta que expire su `exp`, porque `signOut({ scope: 'global' })` no actualiza `profiles.token_valid_after`.)*

---

## 1. Objetivo

Determinar mediante prueba controlada en Supabase Staging si un access token JWT emitido previamente para un segundo dispositivo (Cliente B) sigue siendo aceptado por las operaciones protegidas de JATapp después de que el Cliente A ejecute `clientA.auth.signOut({ scope: 'global' })`.

---

## 2. Procedimiento Ejecutado

1. **Preparación:** Se creó un usuario `DRIVER` efímero (`qa_f05_jwt_<ts>@jat-qa.invalid`, `userId = b363d388-e24a-4a66-bc2b-57b914d0a464`, `driverId = b296db25-96e2-4af2-ad87-750355b32aa7`) con `is_active = true` y `must_change_password = false`.
2. **Sesiones independientes (`autoRefreshToken: false`, `persistSession: false`):**
   - Cliente A: `iat = 1797914157`, `exp = 1797917757`, `session_id = a32a8f6b-db2a-4d46-8615-bbab679801eb`.
   - Cliente B: `iat = 1797914158`, `exp = 1797917758`, `session_id = 14eede29-69ef-4299-868a-bf0a3140adfa`.
   - Ambos tokens pertenecían al mismo `sub` (`b363d388-e24a-4a66-bc2b-57b914d0a464`) y el token de B estaba vigente (`nowEpoch = 1797914156 < exp`).
3. **Revocación global:** Se ejecutó `clientA.auth.signOut({ scope: 'global' })` (`error = null`).
4. **Prueba de refresh en B:** Se ejecutó `clientB.auth.refreshSession({ refresh_token })`.
5. **Validación directa con el access token anterior de B (sin auto-refresh):**
   - Supabase Auth: `admin.auth.getUser(accessB)`
   - Endpoint Web BFF: `GET http://127.0.0.1:3105/api/auth/me` con `Authorization: Bearer <accessB>`
   - RPC protegida: `get_driver_cash_summary('today', false)` mediante cliente Supabase aislado con header `Authorization: Bearer <accessB>`
   - Consultas PostgREST protegidas por RLS: `SELECT` sobre `public.drivers` (filtrando `driverId`) y `public.rides` (`limit(1)`), con el mismo cliente aislado.
6. **Limpieza:** Eliminación de `drivers`, `profiles` y usuario Auth efímero en `finally`, verificando baseline idéntico antes y después.

---

## 3. Resultados Individuales

| Capa / Operación | Resultado HTTP / Código | ¿Aceptada o Rechazada? | Mensaje observado | ¿Demuestra revocación efectiva? |
|---|---|---|---|---|
| `clientB.auth.refreshSession()` | HTTP `400` | **Rechazada** | `"Invalid Refresh Token: Refresh Token Not Found"` | **Sí** (revocación de refresh token). |
| Supabase Auth `getUser(accessB)` | HTTP `400` | **Rechazada** | `"Auth session missing!"` | **Sí** (sesión eliminada en GoTrue). |
| **A.** `GET /api/auth/me` (BFF Next.js) | HTTP `401` | **Rechazada** | `"Token de acceso inválido o expirado."` | **Sí** (valida sesión activa en GoTrue vía `getUser()`). |
| **B.** RPC `get_driver_cash_summary` | HTTP `200` (`code: null`) | **ACEPTADA** (`hasData: true`) | `null` | **No** (JWT stateless aceptado antes de `exp`). |
| **C1.** PostgREST RLS `SELECT drivers` | HTTP `200` (`code: null`) | **ACEPTADA** (`rowCount: 1`) | `null` | **No** (JWT stateless aceptado antes de `exp`). |
| **C2.** PostgREST RLS `SELECT rides` | HTTP `200` (`code: null`) | **ACEPTADA** (`rowCount: 0`) | `null` | **No** (JWT stateless aceptado antes de `exp`). |

### Integridad del Baseline Staging
- **Antes:** `totalRides=3, activeRides=0, driversTotal=21, driversAvailable=21, tickets=0, settlements=0, customers=8, outbox=2`
- **Después:** `totalRides=3, activeRides=0, driversTotal=21, driversAvailable=21, tickets=0, settlements=0, customers=8, outbox=2`

---

## 4. Análisis de Seguridad y Causa Raíz

1. **Supabase Auth y `/api/auth/me` (`requireActiveApiUser`):**
   - En [`apps/jat-app/lib/auth/require-active-user.ts`](../apps/jat-app/lib/auth/require-active-user.ts) (`L96-L106`), el transporte Bearer llama a `supabaseAdmin.auth.getUser(bearerToken)`. GoTrue verifica la existencia de la sesión en `auth.sessions`; al haber sido eliminada por `signOut({ scope: 'global' })`, rechaza el JWT con `401`.
2. **PostgREST (`get_driver_cash_summary` y políticas RLS en `drivers` / `rides`):**
   - PostgREST valida el JWT de forma **stateless** (firma criptográfica y `exp`), sin consultar `auth.sessions` en GoTrue.
   - Las políticas RLS y RPCs protegidas dependen de [`public.is_active_account()`](../apps/jat-app/supabase/migrations/20261202000002_sec_inv_03_rls_and_jwt_cutoff_hardening.sql) (`L20-L75`), la cual exige `profiles.is_active = TRUE`, `profiles.token_valid_after IS NOT NULL` y `iat >= profiles.token_valid_after`.
   - Dado que `clientA.auth.signOut({ scope: 'global' })` opera únicamente sobre GoTrue y **no** actualiza `profiles.token_valid_after`, el `access_token` de B (`iat = 1797914158`) sigue cumpliendo `iat >= token_valid_after` y permanece válido ante PostgREST/RPC/RLS hasta que alcance su `exp` (`3600 s` = 1 hora por defecto en Supabase Auth), aunque no podrá renovarse una vez expirado porque su `refresh_token` sí fue revocado.

---

## 5. Limitaciones Detectadas y Dictamen

- **Limitación confirmada:** El logout global (`SignOutScope.global` directo desde el cliente) no ofrece revocación inmediata en PostgreSQL/PostgREST para access tokens JWT aún no expirados (ventana residual máxima = TTL del JWT, 1 h), a diferencia de `/api/auth/force-password-change` que sí sella `profiles.token_valid_after`.
- **Nota sobre el alcance actual:** No se realizaron cambios en código ni en SQL en esta sesión. Si se requiere revocación inmediata también en PostgREST/RPC/RLS tras logout global, sería necesario un endpoint backend autenticado (p. ej. `/api/auth/logout` extendido a Bearer) que actualice `profiles.token_valid_after` además de ejecutar `signOut('global')` (pendiente de decisión y autorización expresa).
- **Dictamen:** **`PASS WITH CONDITIONS`** — Bloque A queda verificado con la condición documentada de ventana residual hasta `exp` del JWT en PostgREST/RPC/RLS cuando el logout global se ejecuta exclusivamente vía SDK Supabase Auth sin actualizar `token_valid_after`.
