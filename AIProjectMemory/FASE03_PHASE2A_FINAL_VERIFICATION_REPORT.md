# FASE 03 — FASE 2A: INFORME FINAL DE VERIFICACIÓN

- **Fecha:** `2026-12-21`
- **Rama / `HEAD` base:** `staging` @ `e07aee79c0a82c53e203a135dee656905de30ae5`
- **Entorno verificado:** Local (`http://localhost:3105`, detenido) → Supabase Staging (`sfasatzcowqwrtgsbagh`) — Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo` intactos
- **Dictamen:** **`FASE 2A — LOCAL & STAGING PASS`** *(sin commits, push ni deploy todavía)*

---

## 1. Archivos Funcionales Modificados (`4`)

1. `apps/jat-app/app/(dashboard)/operations/page.tsx`:
   - **Cambio 1:** Debounce `350 ms` (`debouncedSearchQuery`) sobre `searchQuery` y secuencia monotónica `latestOperationsRidesSeq` para descartar respuestas fuera de orden.
   - **Cambio 2:** Separación entre `loadBootstrapData()` (`getDrivers`, `getCompanies`, `getCurrentUserProfileClient`, `getDispatchSettings`, `getUserPermissions`) y `loadRidesData()` (`getRides` + `getOfflineRides`). Al buscar solo se ejecuta `loadRidesData()`.
2. `apps/jat-app/lib/services/driver-settlements.ts`:
   - **Cambio 3:** `getDriverCashSummary()` extrae los `ride_id` con `payment_method === 'Ticket'`; si no hay ninguno, omite la consulta a `corporate_tickets`; si existen, consulta en bloques de `200` mediante `.in('ride_id', chunk)`.
3. `apps/jat-app/lib/auth/require-active-user.ts` y `apps/jat-app/app/api/auth/me/route.ts`:
   - **Cambio 4:** Opción `{ includeFullProfile?: boolean }` en `requireActiveApiUser()`, permitiendo a `GET /api/auth/me` obtener las 10 columnas del perfil en **1 sola consulta** a `profiles` sin alterar el comportamiento por defecto (`role, is_active, token_valid_after`) de otros endpoints.
4. **Diferido expresamente:** `token_valid_after` en `app/api/auth/force-password-change/route.ts` no se modificó (reservado para coordinación Web + Flutter).

---

## 2. Mediciones Reales (Antes vs. Después)

| Métrica | Antes (`e07aee7` / Preview QA B3) | Después (Fase 2A medido en `:3105` → Staging) |
|---|---|---|
| **Requests HTTP al buscar (`"Baneco"` → `"Farmacorp"` → `""`)** | `33` requests (`4` ciclos completos `loadData`) | **`6` requests** (`reqid=877..882`: `2` `get_driver_display_names`, `2` `rides`, `2` `ride_timeline`) — **-81,8%** |
| **`/api/auth/me` durante búsqueda** | `4` | **`0`** |
| **`/api/admin/permissions` durante búsqueda** | `4` | **`0`** |
| **`companies` / `drivers` / `user_permissions` durante búsqueda** | `4` c/u (`12` total) | **`0`** |
| **SSE `/api/realtime/rides` durante búsqueda** | `0` recreaciones (`1` total) | **`0` recreaciones** (`1` total, `reqid=863`) |
| **`corporate_tickets` en `/driver` (sin Ticket)** | `1` scan sin filtro por carga | **`0` consultas** (medido en `:3105` `/driver` + unit test) |
| **Consultas `profiles` en `GET /api/auth/me`** | `2` consultas (`requireActiveApiUser` + `me/route.ts`) | **`1` consulta** (verificado en unit test + HTTP `:3105`) |

---

## 3. Pruebas y Validaciones Ejecutadas

- **Unitarias (`driver-settlements.ts` + `/api/auth/me`):**
  - `DRIVER_CASH_SUMMARY_TESTS=PASS`: `0` llamadas a `corporate_tickets` sin `Ticket`; `1` llamada `.in('ride_id', ...)` con `1` o múltiples `Ticket` (validando `ticket_pending_amount` y `ticket_settled_amount`).
  - `AUTH_ME_TESTS=PASS`: activo `200` (`1` query `profiles`, `10` columnas, `Cache-Control: no-store`), default `3` columnas preservado, inactivo `403`, revocado `401`.
- **HTTP en vivo (`http://localhost:3105/api/auth/me`):** sin sesión `401`, autenticado `200` con contrato exacto (`authenticated`, `user`, `profile` 10 campos), `Cache-Control: no-store`.
- **Navegador en vivo (`http://localhost:3105` → Staging):**
  - `/operations` (`ADMIN`): carga inicial `1` SSE `200`, `0` WS `403`, `0` errores JS; búsqueda `"Baneco"` → `"Farmacorp"` → `""` con `6` requests y `0` recargas de catálogos/permisos.
  - `/driver` (`DRIVER` `Móvil #991`): `0` consultas a `corporate_tickets`, `1` SSE `200`, `0` errores JS.
- **Estática y Build (`apps/jat-app`):**
  - `tsc --noEmit`: **`TSC_EXIT=0`**
  - `npm --prefix apps/jat-app run lint`: **`LINT_EXIT=0`** (`0` errores, `5` warnings preexistentes en `login` y `admin/users`)
  - `npm --prefix apps/jat-app run build`: **`BUILD_EXIT=0`** (`40/40` páginas)
  - `git diff --check -- apps/jat-app/`: **`0`** errores

---

## 4. Estado Final de Staging y Git

- **Staging (`sfasatzcowqwrtgsbagh`):** limpio (`ACTIVE_RIDES=[]`, `DRIVERS_TOTAL=21`, `AVAILABLE=21`, `QA_USERS_LEFT=null`, `2` outbox preexistentes y `1` token FCM intactos).
- **Git:** únicamente los `4` archivos autorizados modificados en `apps/jat-app/`; cambios previos y untracked (`apps/jat-driver/`, `.gitignore`, migración `20261215000007*`, etc.) preservados; `0` staged, `0` commits, `0` push, `0` deploys.
- **Pendiente:** autorización expresa del usuario para commit/push de **Fase 2A** y retomar desarrollo de **JATapp Driver**.
