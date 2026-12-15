# FASE03_BLOQUE_B_E2E_INTEGRATION_REPORT.md
## Validación de Integración E2E (Web + Contrato Android D-055) — FASE 03 / BLOQUE B

- **Fecha:** `2026-12-15`
- **Proyecto Supabase:** Staging **`sfasatzcowqwrtgsbagh`** (`79/79` migraciones, Producción `kttrzfwgccsukwkgogox` intacta)
- **Vercel Preview:** `dpl_5eZsqdk88wBy7BYuUVp8fjyqwz4u` (`https://jatapp-git-staging-daniel-murichis-projects.vercel.app`, commit `f9fc45b0dbee106384242ae5f00e245e5b56df31`)
- **Dictamen de cierre:** **`FASE03_BLOQUE_B_WEB_PASS_ANDROID_PENDING`**

### Matriz de Alcance Real Verificado

| Capa / Flujo | Estado | Evidencia / Detalle |
| :--- | :---: | :--- |
| **PostgreSQL y RPCs (BLOQUE B)** | **PASS** | PG17 `DB`+`DB_RB` + Staging `79/79` SQL `ROLLBACK` (`ALL_PASS`). |
| **PostgREST y autorización HTTP** | **PASS** | `15/15 PASS` en Staging (`anon=401`, `service_role=403`, `DRIVER=403`, `OPERATOR=403`). |
| **Contrato Android `D-055` (HTTP/API)** | **PASS** | Sesión `access_token`/`refresh_token` en memoria, RLS `0`/`1`, `403`/`42501` en carrera ajena y cuenta inactiva. |
| **Web smoke test (`/operations`, `/driver`)** | **PASS** | Carga HTTP `200`, `0` errores 500, tráfico exclusivo a `sfasatzcowqwrtgsbagh` (no equivale a E2E operativo). |
| **E2E operativo con `OPERATOR` (UI despacho)** | **PENDIENTE** | Staging con `0` carreras `pending`/`assigned` y sin contraseña de `OPERATOR` en `.env*`. |
| **E2E operativo con `DRIVER` (UI conducción)** | **PENDIENTE** | Sin contraseña de `DRIVER` en `.env*` y `0` carreras activas asignables. |
| **E2E Flutter (`apps/jat-driver`)** | **PENDIENTE** | `apps/jat-driver/` todavía no existe (`FASE 04..07` no iniciada). |

---

## 1. Flujos Web Probados y Limitaciones

- **`/operations` (`SUPERADMIN` autenticado en Preview):**
  - `GET /operations` → HTTP **`200`**, `0` errores de consola, `0` errores de página, `0` HTTP `500`.
  - Tráfico exclusivo a `sfasatzcowqwrtgsbagh.supabase.co` (`/auth/v1/user`, `/rest/v1/rides`, `drivers`, `companies`, `user_permissions`, `profiles`, `ride_timeline`).
  - Kanban operativo cargado (`Total Carreras: 1`, `PENDIENTES: 0`, `ASIGNADAS: 0`, `EN CURSO: 0`, `FINALIZADAS: 1` → `TK-2612-000001`).
- **`/driver` (`SUPERADMIN` autenticado en Preview):**
  - `GET /driver` → HTTP **`200`**, tráfico exclusivo a `sfasatzcowqwrtgsbagh.supabase.co`, `0` errores de página/HTTP 500.
  - Muestra alerta `"Tu usuario no está asociado a un perfil de motoquero registrado en la flota."` y sin controles de conductor.
  - **Observación menor:** `.single()` sobre `/rest/v1/drivers?profile_id=eq.<superadmin_id>` generó HTTP `406` en consola cuando el usuario no es conductor (`0` filas).
- **Limitaciones Web UI documentadas:**
  - Staging posee únicamente `1` carrera (`TK-2612-000001`, `completed`, `Farmacorp`, preservada intacta) y no se insertaron carreras persistentes porque `rides` dispara triggers append-only (`ride_financial_events`).
  - No existen contraseñas de `OPERATOR` o `DRIVER` en `.env*` para iniciar sesión Web interactiva sin modificar cuentas. Los flujos de despacho/estados/recargos quedan validados por SQL `ROLLBACK` + HTTP con JWT reales.

---

## 2. Flujos Android (`D-055`) Probados y Limitaciones

- **Estado de Flutter (`apps/jat-driver/`):** **No existe todavía** (`Test-Path apps/jat-driver = False`, `FASE 04..07` pendiente). **No constituye una prueba E2E de Flutter.**
- **Prueba de integración HTTP/API bajo contrato `D-055` (ejecutada en memoria):**
  - Obtención de `access_token` + `refresh_token` reales vía Supabase Auth (`generate_link` + `verifyOtp`) para cuentas `DRIVER` (sin carrera y con carrera `TK-2612-000001`) y cuenta inactiva (`is_active = false`).
  - `GET /rest/v1/rides`: `DRIVER` ajeno recibe **`0` filas** (`200`); `DRIVER` asignado recibe **`1` fila** (`200`).
  - `POST /rest/v1/rpc/update_ride_status_atomic` (carrera ajena `e102160b-...` como `DRIVER`): HTTP **`403`**, **`42501`**, `"Permiso denegado: no está autorizado a modificar esta carrera."`.
  - `POST /rest/v1/rpc/request_ride_surcharge_atomic` (carrera ajena como `DRIVER`): HTTP **`403`**, **`42501`**, `"Permiso denegado: el conductor no está asignado a esta carrera."`.
  - `POST /rest/v1/rpc/assign_ride_driver_atomic` (como `DRIVER`): HTTP **`403`**, **`42501`**, `"Permiso denegado: rol no autorizado para asignar carreras."`.
  - `POST /rest/v1/rpc/assign_ride_driver_atomic` (cuenta inactiva `is_active = false`): HTTP **`403`**, **`42501`**, `"Permiso denegado: cuenta inactiva o sesión revocada."`.

---

## 3. Restauración, BLOQUE A, Producción y Riesgos

- **Datos de prueba:** Cero mutaciones persistentes en `rides`, `drivers`, `profiles` o `driver_settlements` (`ridesCount = 1`, `driversAvailable = 20`, `SUPERADMIN` intacto).
- **BLOQUE A (`reactivate_driver`):** Intacto y operativo (`DRIVER` HTTP `403` / `42501` verificado).
- **Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo`:** Intactos.
- **Riesgos residuales:** (1) `apps/jat-driver` pendiente de desarrollo (`FASE 04..07`); (2) `.single()` en `/driver` retorna `406` si accede un usuario sin fila en `drivers`; (3) **BLOQUES C–F** pendientes de autorización.
