# FASE 08 — BLOQUE 4B: AUDITORÍA INTEGRAL FINAL PREVIA A IMPLEMENTACIÓN SQL

**Fecha:** 2026-12-26  
**Rama:** `staging` (`779ab4bf69a2bf068be29486b6e01e31f179599c`)  
**Modalidad:** Auditoría técnica integral **READ-ONLY** (sin modificar código, SQL, migraciones, Staging ni Producción)  
**Documento auditado:** `AIProjectMemory/FASE08_BLOCK4B_QUOTATION_ACCEPTANCE_TECHNICAL_DESIGN.md` (Secciones 1–21)  
**Dictamen Final:** **`READY FOR SQL IMPLEMENTATION`** *(Hallazgos `H-01..H-03`, `M-01..M-03`, `L-01` y auditoría de privilegios tabla/columna de `public.rides` remediados en Secciones 20 y 21; pendiente únicamente autorización expresa del responsable del proyecto para iniciar Etapa 1 SQL).*

---

## 1. Resumen Ejecutivo

La auditoría integral del diseño técnico de **FASE 08 — Bloque 4B** confirma que la arquitectura propuesta (`public.ride_quotes`, `public.driver_quote_reservations`, `rides.active_quote_id`, ampliación de `rides.fare_status`, bloqueo de despacho hasta `confirmed`, endpoint consolidado `GET /api/company/rides/active-sync` y polling Android `12s` con backoff/jitter) es **coherente, segura y compatible** con los flujos existentes de JATapp (`D-039`, `D-048`, `D-053`, `D-055`, `D-067`).

Sin embargo, el cruce exhaustivo contra las migraciones y rutas reales del repositorio detectó **3 hallazgos `HIGH`** y **3 hallazgos `MEDIUM`** (además de `1 LOW`) que deben incorporarse en la especificación de la migración SQL antes de ejecutar la **Etapa 1 SQL**:
1. **`HIGH-01` (`reassign_ride_driver_atomic`):** No contempla verificación de `driver_quote_reservations`, permitiendo que una reasignación manual ocupe el cupo de un motoquero reservado.
2. **`HIGH-02` (`UNIQUE (driver_id) WHERE status = 'ACTIVE'` con TTL vencido no materializado):** Si una reserva anterior expiró por reloj (`reservation_expires_at <= clock_timestamp()`) pero su fila aún conserva `status = 'ACTIVE'`, un segundo cliente que intente reservar al mismo motoquero fallaría con `23505` a menos que la RPC expire primero las reservas vencidas del conductor bajo lock `FOR UPDATE`.
3. **`HIGH-03` (`rides_update_policy` + trigger guarda en `public.rides`):** `rides_update_policy` (`20261029000001` L85–95) permite `UPDATE` directo vía PostgREST a roles internos; el trigger `BEFORE UPDATE` debe proteger no solo `fare_status`, sino también `active_quote_id`, `initial_fare` (inmutabilidad post-confirmación) y la invariante `status IN ('assigned','ontheway','completed') => fare_status = 'confirmed'`.

---

## 2. Alcance Inspeccionado

- **Documentación:** `FASE08_BLOCK4B_QUOTATION_ACCEPTANCE_TECHNICAL_DESIGN.md` (§1–§19), `FASE03_VERCEL_PREVIEW_POLLING_REALTIME_AUDIT.md`, `NEXT_SESSION.md`, `HANDOFF_PACKET.md`.
- **Migraciones SQL (`apps/jat-app/supabase/migrations/`):**
  - `20261027000001` (`rides_fare_status_check`).
  - `20261029000001` (`rides_insert_policy`, `rides_update_policy`, `rides_delete_policy`).
  - `20261202000002` (`drivers_select_policy`).
  - `20261209000001` (`trg_protect_ride_root_company_snapshot`).
  - `20261209000002` (`create_corporate_ride_atomic`, `sync_offline_ride_atomic`).
  - `20261215000002` (`assign_ride_driver_atomic`, `update_ride_status_atomic`).
  - `20261215000003` (`reassign_ride_driver_atomic`, `confirm_ride_fare_atomic`, `assign_corporate_favorite_driver_atomic`).
- **Backend y Servicios (`apps/jat-app/`):** `lib/auth/require-active-user.ts`, `lib/supabase/user-scoped.ts`, `lib/services/corporate-rides.ts`, `lib/services/rides.ts`, `app/api/company/context/route.ts`, `app/api/company/rides/route.ts`, `app/api/company/rides/[id]/route.ts`, `app/(dashboard)/operations/page.tsx`.
- **Android (`apps/jat-driver/`):** `lib/features/corporate/`, `lib/features/rides/application/driver_rides_controller.dart`.

---

## 3. Evidencia Revisada

- `20261029000001` L71–104: `rides_update_policy` habilita `UPDATE` directo a `SUPERADMIN`, `ADMIN`, `SUPERVISOR`, `OPERATOR`; `rides_delete_policy` bloquea `DELETE` (`false`).
- `20261202000002` L158–166: `drivers_select_policy` restringe `SELECT` en `public.drivers` a roles internos o `profile_id = auth.uid()` (excluye `CLIENT_USER`).
- `20261215000002` L24–174 (`assign_ride_driver_atomic`) y L175–310 (`update_ride_status_atomic`): `assign_ride_driver_atomic` no valida `fare_status`; `update_ride_status_atomic` solo bloquea `fare_status = 'pending_confirmation'` en `'ontheway'`/`'completed'`.
- `20261215000003` L23–175 (`reassign_ride_driver_atomic`): valida capacidad (`ontheway` / `assigned`) del nuevo motoquero pero no consulta reservas.
- `20261215000003` L284–395 (`confirm_ride_fare_atomic`): pasa directo `pending_confirmation` → `confirmed` con `GRANT EXECUTE TO authenticated`.
- `20261215000003` L396–707 (`assign_corporate_favorite_driver_atomic`): en `pending_confirmation` solo inserta en `ride_timeline` sin persistir reserva.
- `20261209000002` L338–525 (`sync_offline_ride_atomic`): exige pertenencia a `ride_offline_origins` (`NON_OFFLINE_RIDE_MUTATION_FORBIDDEN` para carreras online).
- `app/api/company/rides/route.ts` + `corporate-rides.ts` + `require-active-user.ts`: `GET /api/company/rides` ejecuta `~11–13` operaciones Supabase por petición; `active-sync` ejecutará `3` (sin `token_valid_after`) o `4` (con `token_valid_after`).

---

## 4. Matriz de Estados y Transiciones Permitidas / Prohibidas

| Estado origen (`rides.status` / `fare_status` / `quote_status` / `res.status`) | Evento / RPC | Estado destino | Permitido |
|---|---|---|---|
| *(Nueva solicitud)* con tarifario | `create_corporate_ride_atomic` | `pending` / `confirmed` / *(sin quote)* / *(sin res o `assigned`)* | **SÍ** (sin `ride_quotes`) |
| *(Nueva solicitud)* fuera de tarifario | `create_corporate_ride_atomic` + reserva | `pending` / `pending_confirmation` / *(sin quote)* / `ACTIVE` (`10m`) | **SÍ** |
| `pending` / `pending_confirmation` / — / `ACTIVE` | `quote_ride_fare_atomic` (Central) | `pending` / `quoted` / `PENDING_RESPONSE` (`10m`) / `ACTIVE` (conserva TTL original) | **SÍ** |
| `pending` / `quoted` / `PENDING_RESPONSE` / `ACTIVE` | `quote_ride_fare_atomic` (re-cotización) | `pending` / `quoted` / prev `SUPERSEDED`, nueva `PENDING_RESPONSE` / `ACTIVE` | **SÍ** (`UPDATE` prev antes de `INSERT`) |
| `pending` / `quoted` / `PENDING_RESPONSE` (vigente) / `ACTIVE` (vigente + elegible) | `respond_corporate_ride_quote_atomic(ACCEPT)` | **`assigned`** / `confirmed` / `ACCEPTED` / **`CONSUMED`** | **SÍ** |
| `pending` / `quoted` / `PENDING_RESPONSE` (vigente) / `EXPIRED` o no elegible | `respond_corporate_ride_quote_atomic(ACCEPT)` | **`pending`** / `confirmed` / `ACCEPTED` / `EXPIRED` o `UNAVAILABLE_AT_ACCEPT` | **SÍ** (conserva tarifa, Central asigna) |
| `pending` / `quoted` / `PENDING_RESPONSE` (vigente) / `ACTIVE` | `respond_corporate_ride_quote_atomic(REJECT)` | **`cancelled`** / `rejected` / `REJECTED` / **`RELEASED`** | **SÍ** |
| `pending` / `quoted` / `PENDING_RESPONSE` (`clock >= expires_at`) / `ACTIVE` | `respond_corporate_ride_quote_atomic(ACCEPT)` | `pending` / `expired` / `EXPIRED` / `EXPIRED` (**HTTP `410`**) | **SÍ** (fail-closed) |
| `pending` / `expired` / `EXPIRED` / `EXPIRED` | `quote_ride_fare_atomic` (re-cotizar) | `pending` / `quoted` / nueva `PENDING_RESPONSE` / *(sin res)* | **SÍ** |
| `cancelled` o `rejected` / cualquier estado | `quote_ride_fare_atomic` | — | **PROHIBIDO** (`409` / error) |
| Cualquiera con `fare_status = 'confirmed'` | `quote_ride_fare_atomic` / `confirm_ride_fare_atomic` | — | **PROHIBIDO** (inmutable) |
| Cualquiera con `fare_status <> 'confirmed'` | `assign_ride_driver_atomic` / `update_ride_status_atomic('ontheway')` | — | **PROHIBIDO** |

---

## 5. Auditoría de RPC, Triggers y Rutas de Escritura

- **Confirmación directa:** `confirm_ride_fare_atomic` debe quedar bloqueada/revocada (`42501`) para impedir que Central confirme tarifas fuera de tarifario sin respuesta del cliente.
- **Trigger de integridad en `public.rides` (`BEFORE UPDATE`):** Necesario porque `rides_update_policy` permite `UPDATE` REST a roles internos. Debe proteger `fare_status`, `active_quote_id`, `initial_fare` (post-confirmación) e invariante `status IN ('assigned','ontheway','completed') => fare_status = 'confirmed'`, permitiendo únicamente transiciones desde `quote_ride_fare_atomic` / `respond_corporate_ride_quote_atomic` vía `SET LOCAL jat.quote_rpc_authorized = '1'`.
- **Tarifarios contractuales y offline:** `create_corporate_ride_atomic` sigue insertando `fare_status = 'confirmed'` sin `ride_quotes`. `sync_offline_ride_atomic` está aislada por `ride_offline_origins` y no puede alterar carreras corporativas online.

---

## 6. Auditoría de Reservas de Motoqueros (`10 min`)

- **Unicidad:** `UNIQUE (driver_id) WHERE status = 'ACTIVE'` impide dos reservas simultáneas sobre el mismo motoquero; `UNIQUE (ride_id) WHERE status = 'ACTIVE'` impide dos reservas simultáneas sobre la misma carrera.
- **Bloqueo concurrente (`FOR UPDATE`):**
  - Dos clientes reservando al mismo motoquero: `SELECT ... FROM public.drivers FOR UPDATE` serializa las transacciones; previa limpieza de reservas `ACTIVE` ya vencidas (`reservation_expires_at <= clock_timestamp()`), el primero inserta `'ACTIVE'` y el segundo recibe disponibilidad negativa sin error `23505`.
  - Central asignando o reasignando manualmente mientras hay reserva `ACTIVE` vigente: `assign_ride_driver_atomic`, `assign_corporate_favorite_driver_atomic` y `reassign_ride_driver_atomic` bloquean `drivers FOR UPDATE` y rechazan la operación incompatible hasta vencimiento (`10m`) o liberación explícita (`release_driver_quote_reservation_atomic` con motivo + `ride_timeline`).
  - Desconexión / baja / vencimiento antes de `ACCEPT`: la aceptación económica se conserva (`fare_status = 'confirmed'`) y la carrera queda en `pending` para despacho manual.
  - Pérdida de conexión en Android durante `ACCEPT`: la transacción en PostgreSQL es atómica; al reintentar o sincronizar por `active-sync`, el cliente recibe el estado final (`confirmed` / `assigned` o `409` idempotente en reintento).

---

## 7. Auditoría de Seguridad y Autorización

| Rol | `quote_ride_fare_atomic` | `respond_corporate_ride_quote_atomic` | `release_driver_quote_reservation_atomic` | `get_corporate_active_rides_sync` |
|---|---|---|---|---|
| `SUPERADMIN`, `ADMIN`, `SUPERVISOR`, `OPERATOR` | **SÍ** | **NO (`42501`)** | **SÍ** (motivo obligatorio) | **NO (`42501`)** |
| `PRIMARY_ADMIN` (`CLIENT_USER` activo) | **NO (`42501`)** | **SÍ** (toda su `root_company_id_snapshot`) | **NO (`42501`)** | **SÍ** (`root_company_id_snapshot`) |
| `REQUESTER` (`CLIENT_USER` activo) | **NO (`42501`)** | **SÍ** (solo `customer_id` propio, `D-039`) | **NO (`42501`)** | **SÍ** (solo `customer_id` propio, `D-039`) |
| `DRIVER`, `LEGACY_SHARED`, inactivos | **NO (`42501`)** | **NO (`42501`)** | **NO (`42501`)** | **NO (`42501`)** |

- Sin `INSERT`/`UPDATE`/`DELETE` directo desde cliente en `ride_quotes` ni `driver_quote_reservations` (solo `SELECT` bajo RLS corporativa/Central).
- `get_corporate_active_rides_sync` usa cliente `user-scoped` (`supabaseUser`), nunca `service_role` para datos de negocio.

---

## 8. Auditoría de Sincronización Android (`active-sync`)

- Confirmado como diseño **solo lectura** (`STABLE`), sin escrituras, sin datos estáticos (`customers`, `destinations`, `favorites`, `contracts`), filtrando exclusivamente carreras no terminales y respetando `D-039`.
- Desglose verificado: **`3` operaciones Supabase** (`1` Auth `getUser` + `1` `profiles` + `1` RPC `get_corporate_active_rides_sync`) sin cutoff activo, o **`4` operaciones** cuando `token_valid_after` dispara `is_session_valid_for_cutoff`. *(Valores estimados por análisis estático, pendientes de medición real en Staging.)*

---

## 9. Auditoría de Consumo

- Cálculos verificados para `10 / 25 / 50 / 100` usuarios en `8h` (`300 req/h/usuario` worst-case): `24k / 60k / 120k / 240k` invocaciones Vercel y `72k–96k / 180k–240k / 360k–480k / 720k–960k` ops Supabase (`3` vs `4` ops).
- **Diferenciación explícita:** Incidentes dic 2026 (`~313k` inv., `6h 50m` CPU, `~191k` Staging) = **hecho histórico**; conteo `3–4` ops = **análisis estático**; tablas `8h` = **estimaciones worst-case**; `Fluid Active CPU ms/req` y `p95` = **pendientes de medición real en Staging**.
- Confirmadas las reglas de corte en Android: pausa en background, detención sin carreras activas o en estado terminal, bloqueo de concurrencia (`_isSyncInFlight`), detención ante `401/403` (sesión revocada) y backoff exponencial con jitter (`12s -> 24s -> 48s -> 60s`).

---

## 10. Compatibilidad con Funcionalidades Existentes

- **Compatibles sin ruptura:** Tarifarios contractuales, tickets corporativos (`D-053`), liquidaciones `80/20`, flujo `DRIVER` actual y Dual Transport (`D-055`).
- **Requieren actualización coordinada en Etapas 1–2:**
  - `apps/jat-app/lib/services/rides.ts` (`confirmRideFare` L604) y `apps/jat-app/app/(dashboard)/operations/page.tsx` (Kanban L1536).
  - `test_f03_b2_rpc_authorization_hardening.mjs` (por el reemplazo/bloqueo de `confirm_ride_fare_atomic`).

---

## 11. Hallazgos Clasificados

| ID | Severidad | Componente / Archivo | Evidencia | Consecuencia | Corrección Requerida |
|---|---|---|---|---|---|
| **H-01** | **HIGH** | `reassign_ride_driver_atomic` (`20261215000003` L23–175) | Asigna `p_new_driver_id` validando solo `rides` y `drivers.status` | Puede reasignar un motoquero con reserva `ACTIVE` vigente, rompiendo la reserva corporativa | Validar `driver_quote_reservations` (`status = 'ACTIVE' AND reservation_expires_at > clock_timestamp() AND ride_id <> p_ride_id`) tras `FOR UPDATE` en `drivers` |
| **H-02** | **HIGH** | `driver_quote_reservations` (`UNIQUE (driver_id) WHERE status = 'ACTIVE'`) | Expiración lazy: una reserva vencida (`> 10m`) puede seguir con `status = 'ACTIVE'` en tabla | El siguiente cliente que intente reservar al mismo motoquero fallaría con `23505` | En la RPC de reserva, tras `FOR UPDATE` en `drivers`, expirar primero (`UPDATE ... SET status = 'EXPIRED'`) toda fila `ACTIVE` con `reservation_expires_at <= clock_timestamp()` |
| **H-03** | **HIGH** | `rides_update_policy` (`20261029000001` L85–95) + trigger guarda | Permite `UPDATE` directo REST a roles internos | Podría alterarse `active_quote_id`, `initial_fare` post-confirmación o `status='assigned'` con `fare_status <> 'confirmed'` | Incluir en el trigger `BEFORE UPDATE` la guarda completa de `active_quote_id`, `fare_status`, `initial_fare` y `status IN ('assigned','ontheway','completed') => fare_status = 'confirmed'` |
| **M-01** | **MEDIUM** | `quote_ride_fare_atomic` (re-cotización sobre `quoted`) | `uq_ride_quotes_one_pending_per_ride` | Si se inserta la nueva `PENDING_RESPONSE` antes de marcar `SUPERSEDED` la anterior, fallará `23505` | Ejecutar `UPDATE` a `SUPERSEDED`/`EXPIRED` **antes** del `INSERT` de la nueva cotización, y exigir `v_ride.status = 'pending' AND v_ride.fare_status IN ('pending_confirmation','quoted','expired')` |
| **M-02** | **MEDIUM** | `assign_corporate_favorite_driver_atomic` + `createCorporateRide` | Actualmente son 2 RPCs secuenciales (`corporate-rides.ts` L429–461) | Entre creación y reserva otro actor puede tomar al motoquero | Aceptar degradación segura (carrera se crea sin reserva si el motoquero fue tomado en ese instante) y garantizar que la RPC de reserva no permita re-reservar tras rechazo/expiración |
| **M-03** | **MEDIUM** | `test_f03_b2_rpc_authorization_hardening.mjs`, `rides.ts` L604, `operations/page.tsx` L1536 | Llaman a `confirm_ride_fare_atomic` | Al deshabilitarla, fallarán tests y botón Kanban hasta Etapa 2 | Planificar actualización de `test_f03_b2_rpc_authorization_hardening.mjs` en Etapa 1 y Kanban/servicio en Etapa 2 |
| **L-01** | **LOW** | `FASE08_BLOCK4B_QUOTATION_ACCEPTANCE_TECHNICAL_DESIGN.md` (§17.4/§17.6 vs §18) | §17 mencionaba `60 min` antes de fijar `10 min` en §18 | Posible ambigüedad menor de lectura | Mantener explícito que rige **§18 (`10 min` reserva / `10 min` cotización)** como especificación definitiva |

---

## 12. Correcciones Necesarias Antes de Etapa 1 SQL

1. Incorporar **H-01** en `reassign_ride_driver_atomic`.
2. Incorporar **H-02** (expiración previa de filas `ACTIVE` vencidas bajo `FOR UPDATE` en `drivers`) en la RPC de reserva.
3. Incorporar **H-03** (alcance completo del trigger `BEFORE UPDATE` sobre `public.rides`).
4. Respetar **M-01** (orden `UPDATE` → `INSERT` y guarda contra carreras canceladas/confirmadas) y **M-03** (ajuste de suite `test_f03_b2_rpc_authorization_hardening.mjs`).

---

## 13. Dictamen Final

**`READY WITH REQUIRED CORRECTIONS`**

*(La arquitectura es sólida, segura y compatible con JATapp. Incorporando las correcciones `H-01`, `H-02`, `H-03` y `M-01`/`M-03` en el script de migración, quedará lista para ejecutar la Etapa 1 SQL previa autorización expresa del responsable del proyecto.)*
