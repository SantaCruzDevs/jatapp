# FASE 03 — FASE 2A: ANÁLISIS DE IMPACTO PREVIO A IMPLEMENTACIÓN

- **Fecha:** `2026-12-21`
- **Modalidad:** `READ-ONLY` (análisis de impacto previo; **sin implementación**)
- **Baseline Git:** `staging` @ `e07aee79c0a82c53e203a135dee656905de30ae5` (`origin/staging` sincronizada)
- **Documento rector:** `AIProjectMemory/FASE03_PHASE2_ARCHITECTURE_COST_AUDIT.md`

---

## 1. Cambio 1 y 2 — Debounce en `searchQuery` y Separación de Catálogos en `/operations`

### 1.1 Código Actual y Causa del Problema
- **Archivo:** `apps/jat-app/app/(dashboard)/operations/page.tsx` (`L371–545`, `L1714–1715`).
- `<input value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} />` actualiza `searchQuery` en cada pulsación sin debounce.
- `loadData` (`L371–495`) depende de `[searchQuery]` (`L495`), y el `useEffect` (`L542–544`) llama `triggerOperationsReconciliation(false, true, true)` cada vez que `loadData` cambia. Si hay una petición en vuelo, `pendingSearchSyncRef` encola otra ejecución completa al terminar (`L517–533`).
- Además, cada `loadData` ejecuta **5 llamadas en `Promise.all`** (`getRides`, `getDrivers`, `getCompanies`, `getCurrentUserProfileClient`, `getDispatchSettings`) + **1 secuencial** (`getUserPermissions`), lo que significa que buscar por texto vuelve a descargar `companies`, `drivers`, `auth/me`, `user_permissions` y `/api/admin/permissions`.

### 1.2 Propuesta Exacta
1. Mantener `searchQuery` para el input controlado e introducir `debouncedSearchQuery` con `useEffect` + `setTimeout(..., 350)` (350 ms).
2. Separar `loadData`:
   - **Carga de catálogos/sesión (`loadBootstrapData`):** ejecutada al montar (y opcionalmente en reconciliación completa tras reconexión SSE / `visibilitychange`), consultando `getDrivers()`, `getCompanies()`, `getCurrentUserProfileClient()`, `getDispatchSettings()` y `getUserPermissions()`.
   - **Carga operativa de carreras (`loadRidesData(query)`):** ejecutada al cambiar `debouncedSearchQuery` y en reconciliación ligera, llamando únicamente `getRides({ search: debouncedSearchQuery })` (con `driversRef.current` para mapear nombres si hace falta).

### 1.3 Consultas HTTP y Supabase Antes / Después (por búsqueda de 2 términos, ej. `"Baneco"` → `"Farmacorp"` → `""`)
- **Antes (observado en Preview QA B3):** `4` ciclos completos = **`33` requests** (`4` `/api/auth/me`, `4` `/api/admin/permissions`, `4` `companies`, `4` `drivers`, `4` `user_permissions`, `4` `rides`, `4` `ride_timeline`, `4` `rpc/get_driver_display_names`, `1` `health`).
- **Después:** `1` ciclo por término estabilizado (`350 ms`), consultando **solo `getRides()`** (`rides` + `ride_timeline` + `get_driver_display_names` si aplica) = **`~3` queries por búsqueda** y **`0` llamadas a `companies`, `auth/me`, `admin/permissions` o `DISPATCH_CFG`** durante el tipeo.

### 1.4 Impacto en Seguridad, RLS, Roles y Riesgos
- **RLS / Roles / Sesiones:** Sin impacto (`getRides()` sigue pasando por `/api/supabase/[...path]` con `HttpOnly` cookie y `rides_select_policy`).
- **Riesgos de regresión:**
  - Si un operador abre `/operations` y el catálogo de `drivers` cambia (nuevo conductor o disponibilidad), `drivers` debe actualizarse al menos en reconciliaciones por reconexión / `visibilitychange` o en carga inicial (no solo `rides`).
  - Cancelar el timer de debounce al desmontar y evitar disparo redundante en montaje inicial (`debouncedSearchQuery` inicia igual a `searchQuery`).
- **Pruebas y Aceptación:** Escribir 6 caracteres rápidos → máx. `1` request `rides` tras `350 ms`; `0` llamadas a `companies`/`auth/me`/`admin/permissions` al buscar; `0` recreaciones de `/api/realtime/rides`.
- **Rollback:** Revertir `operations/page.tsx`.

---

## 2. Cambio 3 — Optimización de `getDriverCashSummary()` (`corporate_tickets`)

### 2.1 Código Actual y Causa del Problema
- **Archivo:** `apps/jat-app/lib/services/driver-settlements.ts` (`L580–655`).
- **Llamadores verificados:** `app/(dashboard)/driver/page.tsx` (`period = 'today'`, `onlyPending = false`) y `createDriverSettlement` en `driver-settlements.ts:713`.
- En `L604`:
  ```ts
  const { data: corporateTickets } = await supabase.from('corporate_tickets').select('ride_id, status');
  ```
  Ejecuta un **scan sin filtro sobre toda la tabla `corporate_tickets`**, incluso cuando `rides` tiene `0` carreras o `0` carreras con `payment_method === 'Ticket'`.

### 2.2 Propuesta Exacta
1. Extraer `const ticketRideIds = rides.filter((r) => r.payment_method === 'Ticket').map((r) => r.id);`.
2. Si `ticketRideIds.length === 0`, **omitir la consulta a `corporate_tickets`** (`settledRideIds` vacío).
3. Si `ticketRideIds.length > 0`, consultar con filtro acotado:
   `supabase.from('corporate_tickets').select('ride_id, status').in('ride_id', ticketRideIds)`.

### 2.3 Consultas HTTP y Supabase Antes / Después
- **Antes:** `1` query sin filtro a `corporate_tickets` en **cada** `loadDriverData()` y liquidación, sin importar si hay carreras `Ticket`.
- **Después:** `0` queries a `corporate_tickets` cuando no hay carreras `Ticket` en el período (caso habitual en `/driver` diario), y query acotada `.in('ride_id', ticketRideIds)` cuando sí existen.

### 2.4 Impacto en Seguridad, RLS, Roles y Riesgos
- **RLS / Roles:** Preserva 100% el comportamiento en `ADMIN` (liquidaciones) y `DRIVER` (en `DRIVER`, `corporate_tickets` ya retorna `[]` por RLS, pero ahora ni siquiera se consulta innecesariamente si no hay `Ticket`).
- **Riesgo de regresión:** Si `ticketRideIds` fuera muy grande en una liquidación histórica (`> 500` IDs en query string `.in()`), podría exceder longitud de URL en PostgREST; mitigable con chunking de 200 IDs si `ticketRideIds.length > 200`.
- **Pruebas y Aceptación:** Unit test con `0` rides `Ticket` (`0` llamadas a `corporate_tickets`) y con rides `Ticket` (`1` llamada `.in('ride_id', [...])` con resultado idéntico de `ticket_settled_amount` / `ticket_pending_amount`).
- **Rollback:** Revertir `driver-settlements.ts`.

---

## 3. Cambio 4 — Eliminación del Segundo `SELECT profiles` en `GET /api/auth/me`

### 3.1 Código Actual y Causa del Problema
- **Archivos:** `apps/jat-app/app/api/auth/me/route.ts` (`L4–41`) y `apps/jat-app/lib/auth/require-active-user.ts` (`L48–179`).
- `requireActiveApiUser` (`L113–117`) consulta `profiles` con `.select('role, is_active, token_valid_after')`, y luego `me/route.ts` (`L10–16`) vuelve a consultar `profiles` con las 10 columnas completas (`id, full_name, phone, role, avatar_url, is_active, must_change_password, token_valid_after, created_at, updated_at`).

### 3.2 Propuesta Exacta
- Agregar un parámetro opcional en `requireActiveApiUser(contextLabel, request, options?: { includeFullProfile?: boolean })` (o un helper interno compartido) para que, cuando `includeFullProfile: true`, la única consulta a `profiles` seleccione las 10 columnas requeridas y devuelva `profile` dentro de `auth.ctx`, eliminando el 2.º `SELECT` en `me/route.ts` y manteniendo intactos a todos los demás llamadores por defecto.

### 3.3 Consultas Antes / Después
- **Antes (`GET /api/auth/me`):** `1` `auth.getUser()` + **`2` queries `profiles`**.
- **Después (`GET /api/auth/me`):** `1` `auth.getUser()` + **`1` query `profiles`**.

### 3.4 Impacto en Seguridad, RLS, Roles y Riesgos
- **RLS / Roles / Sesiones:** `requireActiveApiUser` sigue validando `is_active`, `role` y `token_valid_after` con `supabaseAdmin` exactamente igual, y `me/route.ts` mantiene el mismo JSON de respuesta y `Cache-Control: no-store`.
- **Riesgos:** Ninguno si `auth.ctx.profile` conserva exactamente los mismos campos tipados y respuesta `404` cuando `!profile`.
- **Pruebas y Aceptación:** `test_auth_me_and_httponly_clients.mjs` + verificación de respuesta JSON idéntica (`401` sin sesión, `403` inactivo/revocado, `200` activo).
- **Rollback:** Revertir `me/route.ts` y `require-active-user.ts`.

---

## 4. Cambio 5 — `token_valid_after` en `POST /api/auth/force-password-change`

### 4.1 Código Actual y Riesgo Crítico Detectado
- **Archivo:** `apps/jat-app/app/api/auth/force-password-change/route.ts` (`L132–160`).
- **Problema:** Al cambiar la contraseña (`L132-134`), `profiles.update` (`L147-151`) actualiza `must_change_password: false`, `password_changed_at` y `updated_at`, pero **no** actualiza `token_valid_after`, por lo que otros tokens emitidos antes del cambio siguen siendo válidos hasta su expiración.
- **HALLAZGO CRÍTICO DE COMPATIBILIDAD DE SESIONES (Web y Flutter):**
  - En **Flutter (`apps/jat-driver/lib/features/auth/application/auth_controller.dart:184-191`)**, `completeForcedPasswordChange()` llama a `/api/auth/force-password-change` y luego ejecuta `_gateway.restoreSession(refreshToken: currentSession.tokens.refreshToken)`.
  - En **`supabase_auth_gateway.dart:85-97`**, `restoreSession` revisa `if (activeSession == null || activeSession.isExpired)` — como `currentSession` **no está expirada**, **reutiliza el mismo `access_token` con el `iat` anterior** y llama `validateActiveDriverAccount()`.
  - Si `force-password-change/route.ts` actualiza `token_valid_after = now()` **sin** que el cliente renueve su `access_token` (o sin re-autenticar con `newPassword`), el propio usuario que acaba de cambiar su contraseña quedará bloqueado inmediatamente con `SessionRevokedException` / `401` tanto en **Flutter** como en **Web** (cookies `sb-*` actuales con `iat` viejo)!

### 4.2 Propuesta Exacta (Segura y Compatible)
- **Opción recomendada (para implementar de forma coordinada):**
  1. En `force-password-change/route.ts`: actualizar `token_valid_after: nowIso` (`new Date().toISOString()`) al completar el cambio, **y** para clientes Web (transporte `cookie`), re-autenticar con `newPassword` o cerrar/renovar las cookies `HttpOnly` en la respuesta; para clientes Bearer (Flutter), documentar/retornar indicador de nueva sesión o que `completeForcedPasswordChange()` realice `signInWithPassword(newPassword)` / `refreshSession()` en lugar de reutilizar `currentSession` no expirada.
  2. **Alternativa de solo backend si NO se autoriza tocar Flutter todavía:** si no se modifica `apps/jat-driver` en Fase 2A, actualizar `token_valid_after` en `force-password-change/route.ts` **rompería el flujo post-cambio de `completeForcedPasswordChange()` en Flutter** (cerrando la sesión del conductor recién cambiada en vez de desbloquear `/home`). Por tanto, **este cambio NO debe desplegarse aisladamente sin coordinar la renovación real de sesión en el cliente (Web + Flutter)**.

### 4.3 Impacto, Pruebas y Rollback
- **Impacto en sesiones:** Invalida sesiones previas en otros dispositivos tras cambio forzado de contraseña; requiere que la sesión actual obtenga un JWT con `iat >= token_valid_after`.
- **Pruebas:** `test_f03_bloque1_force_password_change.mjs` + prueba E2E de cambio de contraseña con JWT viejo (`401`) y nueva sesión (`200`), en Web y Flutter.
- **Rollback:** Revertir la actualización de `token_valid_after` en `force-password-change/route.ts`.

---

## 5. Resumen de Autorizaciones Requeridas

Antes de implementar **Fase 2A**, se solicita confirmación expresa del usuario sobre:
1. Implementar **Cambios 1–4** en `apps/jat-app` (`operations/page.tsx`, `driver-settlements.ts`, `api/auth/me/route.ts`, `lib/auth/require-active-user.ts`).
2. Para el **Cambio 5 (`token_valid_after` en `force-password-change`)**: confirmar si se autoriza coordinarlo con renovación de sesión en cliente (`apps/jat-driver` `auth_controller.dart` + Web `force-password-change/page.tsx`/cookies) o si se difiere Cambio 5 a **Fase 2B** junto con los cambios autorizados de `apps/jat-driver`.
