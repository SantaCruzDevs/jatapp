# FASE 04 — ETAPA 7: DISCOVERY TÉCNICO — MIS TICKETS

- **Fecha:** 2026-12-21
- **Modalidad:** `READ-ONLY` (`0` cambios de código, SQL, RLS, RPC, Staging o Producción)
- **Baseline Git verificado:** Rama `staging`, `HEAD = 866dd4c309e4d4977d3e34ccad2eb8c937cf5675` (cambios locales previos en `AIProjectMemory/` y `apps/jat-driver/` preservados)
- **Entorno verificado:** Supabase Staging (`sfasatzcowqwrtgsbagh.supabase.co`)
- **Dictamen:** **`READY FOR IMPLEMENTATION`**

---

## 1. Resumen Ejecutivo

La funcionalidad **Mis Tickets** en `apps/jat-driver` es **técnicamente viable sin modificar SQL, RLS ni RPCs**. Aunque el rol `DRIVER` tiene **denegado** el acceso `SELECT` directo a `public.corporate_tickets` y a la vista `public.corporate_tickets_requester_v` por diseño de `corporate_tickets_select_policy` (`20261209000002`), los contratos existentes (`public.rides` bajo `rides_select_policy`, `public.driver_settlements` bajo `driver_settlements_select_policy` y la RPC `public.get_driver_cash_summary`) permiten construir **Mis Tickets** con aislamiento estricto por conductor en PostgreSQL, paginación por cursor, cero consultas N+1 y cero cálculos financieros en Dart.

---

## 2. Modelo de Datos Confirmado

| Tabla | Clave Primaria | Campos Relevantes Confirmados |
|---|---|---|
| `public.corporate_tickets` | `id (UUID)` | `ride_id (UUID NOT NULL UNIQUE)`, `driver_id (UUID NOT NULL)`, `amount (NUMERIC(10,2) >= 0)`, `ticket_code (VARCHAR(100))`, `status ('pending' \| 'settled' \| 'cancelled')`, `settlement_id (UUID)`, `created_at`, `updated_at` |
| `public.rides` | `id (UUID)` | `ride_code`, `driver_id (UUID)`, `company_id (UUID)`, `customer_id (UUID)`, `status`, `payment_method`, `initial_fare`, `wait_time_cost`, `surcharge_status`, `surcharge_amount`, `surcharge_reason`, `total_fare`, `is_settled (BOOLEAN)`, `settlement_id (UUID)`, `created_at`, `updated_at` |
| `public.driver_settlements` | `id (UUID)` | `driver_id (UUID)`, `cutoff_at`, `period_start`, `period_end`, `settlement_status ('draft' \| 'closed' \| 'voided')`, `payment_status ('pending_payment' \| 'paid' \| 'pending_rendition' \| 'rendition_received' \| 'not_applicable')`, `paid_at`, `rendition_reference`, `rendition_received_at`, `created_at` |
| `public.driver_settlement_items` | `id (UUID)` | `settlement_id (UUID)`, `ride_id (UUID)`, `ticket_id (UUID)`, `is_voided (BOOLEAN)` |
| `public.companies` / `public.customers` | `id (UUID)` | `uses_ticket_contract`, `is_active` *(no accesibles directamente a `DRIVER`; evaluadas en backend por `check_ride_ticket_eligible` / `update_ride_status_atomic`)* |

---

## 3. Relaciones Confirmadas

1. **Ticket ↔ Carrera (`1 : 0..1`):** `corporate_tickets.ride_id` tiene `NOT NULL`, `REFERENCES public.rides(id) ON DELETE CASCADE` y restricción `corporate_tickets_ride_id_key UNIQUE (ride_id)` (`20261007000001`). **No puede existir más de un ticket por carrera**, ni tickets sin carrera. Sí existen carreras sin ticket (`Efectivo`, `QR` o no completadas).
2. **Propietario de la carrera/ticket:** `rides.driver_id` (y `corporate_tickets.driver_id`) referencia a `drivers(id)`, cuya columna `drivers.profile_id` se vincula a `auth.uid()`.
3. **Importe vs. Liquidación:**
   - El **importe del ticket** corresponde a `rides.total_fare` (reflejado en `corporate_tickets.amount` al completar con `'Ticket'`).
   - El **estado de liquidación** se registra en `rides.is_settled`, `rides.settlement_id` y la cabecera `driver_settlements` (`settlement_status`, `payment_status`, `paid_at`, `rendition_reference`, `rendition_received_at`).
4. **Estado actual en Staging (`sfasatzcowqwrtgsbagh`, `READ-ONLY`):** `3` carreras (`TK-2612-000001` con `payment_method = 'Efectivo'`, `SJ-2612-000086` `'Efectivo'`, `SJ-2612-000087` `'QR'`), `0` filas en `corporate_tickets` y `0` filas en `driver_settlements`.

---

## 4. Contratos Disponibles para `DRIVER`

1. **`SELECT public.rides` (`rides_select_policy`):**
   - Filtro: `driver_id = :driverId`, `status = 'completed'`, `payment_method = 'Ticket'`.
   - Columnas autorizadas: `id, ride_code, driver_id, status, pickup_address, destination_address, payment_method, initial_fare, wait_time_cost, total_fare, surcharge_status, surcharge_amount, surcharge_reason, is_settled, settlement_id, created_at, updated_at`.
2. **`SELECT public.driver_settlements` (`driver_settlements_select_policy`):**
   - Consulta por lote `.inFilter('id', settlementIds)` para enriquecer tickets con `is_settled == true` (`settlement_status`, `payment_status`, `paid_at`, `rendition_reference`, `rendition_received_at`, `cutoff_at`).
3. **`RPC public.get_driver_cash_summary('all', true)` (`20261215000007`):**
   - Retorna `ticket_pending_amount`, `ticket_settled_amount` y `ticket_amount` calculados en PostgreSQL.

---

## 5. Auditoría de Seguridad

| Pregunta | Respuesta Verificada |
|---|---|
| ¿Puede un `DRIVER` consultar directamente `corporate_tickets`? | **NO.** `corporate_tickets_select_policy` (`20261209000002:141-163`) solo autoriza `SUPERADMIN`/`ADMIN`/`SUPERVISOR`/`OPERATOR` y `CLIENT_USER` (`company_users`). Además `GRANT SELECT` excluye `settlement_id`. `corporate_tickets_requester_v` usa `security_invoker = true`, por lo que también deniega acceso a `DRIVER`. |
| ¿Puede consultar únicamente tickets asociados a sus propias carreras? | **SÍ**, mediante `public.rides` (`rides_select_policy` restringe a `driver_id IN (SELECT id FROM drivers WHERE profile_id = auth.uid())`) filtrando `payment_method = 'Ticket'`, y `public.driver_settlements` (`driver_settlements_select_policy` restringe al mismo `driver_id`). |
| ¿La seguridad depende de RLS o de filtros en Flutter? | Depende de **RLS y `SECURITY DEFINER` en PostgreSQL** (`is_active_account()`, `rides_select_policy`, `driver_settlements_select_policy`, `get_driver_cash_summary`). Los filtros en Flutter solo acotan la consulta al conductor activo. |
| ¿Existe posibilidad de consultar tickets de otro motoquero? | **NO.** Incluso sin filtro cliente, PostgreSQL bloquea filas de otros `driver_id` y `get_driver_cash_summary` resuelve `v_driver_id` desde `auth.uid()`. |
| ¿Qué campos financieros están autorizados? | `rides.total_fare`, `initial_fare`, `wait_time_cost`, `surcharge_amount`, `is_settled`, `settlement_id`; de `driver_settlements` (propias): `settlement_status`, `payment_status`, `paid_at`, `rendition_reference`, `rendition_received_at`; de `get_driver_cash_summary`: `ticket_pending_amount`, `ticket_settled_amount`, `ticket_amount`. No se exponen datos de otros motoqueros, empresas/clientes ajenos ni liquidaciones consolidadas de terceros. |
| ¿Se puede reutilizar un contrato existente sin ampliar permisos? | **SÍ.** `rides` + `driver_settlements` + `get_driver_cash_summary` cubren el caso sin alterar políticas ni privilegios. |

---

## 6. Comportamiento Actual en JATapp Web

- **Elegibilidad:** `check_ride_ticket_eligible(p_ride_id)` valida contrato vigente en `company_contracts` (si `company_id IS NOT NULL`) o `customers.uses_ticket_contract` (si `company_id IS NULL`).
- **Creación y códigos:** Al finalizar carrera con `payment_method = 'Ticket'`, `update_ride_status_atomic` convierte el código (`SJ-`/`JAT-`/`TC-`/`OFF-` → `TK-`) e inserta en `corporate_tickets` (`status = 'pending'`, `ON CONFLICT (ride_id) DO UPDATE`).
- **Consultas Web:** `lib/services/tickets.ts` (`/tickets`) consulta `rides` y `corporate_tickets_requester_v` para roles corporativos/central; `lib/services/driver-settlements.ts` (`/drivers`, `/driver/balance`) gestiona liquidaciones y consulta `corporate_tickets` como Central (`ADMIN`/`SUPERVISOR`).
- **Liquidación y anulación:** `create_driver_settlement_atomic` / `create_and_pay_driver_settlement_atomic` marcan `rides.is_settled = TRUE`, `rides.settlement_id = v_settlement_id` y `corporate_tickets.status = 'settled'`; `void_driver_settlement_atomic` revierte ambos a pendiente.

---

## 7. Propuesta Funcional Móvil (`Mis Tickets` desde `Balance`)

- **Acceso:** Ruta `/tickets` accesible desde la pestaña `Balance` (cuando se habilite en Etapa 7/8; la pestaña `Balance` mantiene su `NavigationBar` limpio).
- **Pestañas / Filtros locales sobre consultas server-side:**
  1. **Pendientes:** `payment_method = 'Ticket'` e `is_settled = false`.
  2. **Liquidados:** `payment_method = 'Ticket'` e `is_settled = true`, distinguiendo según `driver_settlements`:
     - *En liquidación (pendiente de pago):* `settlement_status = 'closed'` y `payment_status IN ('pending_payment', 'pending_rendition')`.
     - *Liquidado / Pagado:* `settlement_status = 'closed'` y `payment_status IN ('paid', 'rendition_received', 'not_applicable')` (mostrando fecha/referencia).
- **Resumen superior:** Importe total pendiente (`ticket_pending_amount`) obtenido directamente de `get_driver_cash_summary('all', true)`.
- **Información por tarjeta:** Código de ticket (`rideCode`, ej. `TK-...`), carrera asociada (origen → destino, tap abre `/rides/:rideId`), fecha `created_at` (`America/La_Paz`), importe (`totalFare`), estado de liquidación y fecha/referencia si existe.
- **Comportamiento técnico:** Paginación por cursor `(created_at, id)` con límite `20`, orden `created_at DESC, id DESC`, pull-to-refresh y botón actualizar, estados de carga/vacío/error, manejo offline con mensaje claro, y cierre automático de sesión (`signOut()`) ante `401`/`42501`.

---

## 8. Comparativa y Alternativa Técnica Recomendada

| Criterio | A. `corporate_tickets` directo | B. `rides` (`Ticket`) + `driver_settlements` + `get_driver_cash_summary` | C. Vista / RPC existente |
|---|---|---|---|
| **Viabilidad actual** | **No viable** (bloqueado por RLS para `DRIVER`) | **Viable al 100%** (**RECOMENDADA**) | **No viable** (`corporate_tickets_requester_v` bloqueada) |
| **Consultas por carga** | N/A | `2` (`rides` + `get_driver_cash_summary`) + `1` batch opcional `driver_settlements` | N/A |
| **Riesgo N+1** | N/A | **Cero** (lote `.inFilter('id', settlementIds)`) | N/A |
| **Paginación por cursor** | N/A | **Total** (`created_at, id` sobre `rides`) | N/A |
| **Cambios SQL/RLS** | Requiere modificar RLS | **Ninguno (`0`)** | Requiere crear vista/RPC |

---

## 9. Estimación de Consultas y Costos

- **Carga inicial / Refresh:** `2` a `3` solicitudes (`rides` límite `21`, `get_driver_cash_summary('all', true)`, y `driver_settlements` en lote solo si existen `settlement_id` no nulos en la página).
- **Paginación (`loadMore`):** `1` consulta a `rides` + `0–1` consulta batch a `driver_settlements` para los nuevos `settlement_id` no cacheados.
- **Índices existentes:** `rides(driver_id, status, created_at)` y PK `driver_settlements(id)`. Sin polling ni consultas N+1.

---

## 10. Casos de Prueba Propuestos

| Caso | Descripción | Ejecutable con datos actuales de Staging |
|---|---|---|
| `TK-01` Driver con tickets | Lista `Pendientes` y `Liquidados` + importe de `get_driver_cash_summary` | **Requiere datos sintéticos** (`corporate_tickets = 0` actualmente) |
| `TK-02` Driver sin tickets | Estado vacío limpio y monto pendiente `Bs. 0.00` | **Sí** (`Moto 1` y `Moto 2` tienen `0` tickets) |
| `TK-03` Ticket pendiente | `is_settled = false` aparece en `Pendientes` | **Requiere datos sintéticos** |
| `TK-04` Ticket liquidado (sin pagar vs pagado) | Estado y referencia tomados de `driver_settlements` | **Requiere datos sintéticos** |
| `TK-05` Carrera sin ticket | Carreras `Efectivo`/`QR` (`SJ-2612-000086`/`87`) no aparecen en Mis Tickets | **Sí** (`Moto 2` tiene `Efectivo` y `QR` en Staging) |
| `TK-06` Intento de ver tickets de otro driver | RLS y `driverId` bloquean acceso cruzado | **Sí / Sintético** (verificado por RLS + test unitario/QA) |
| `TK-07` Sesión expirada | `401`/`42501` dispara `signOut()` | **Sí** (unit/widget test) |
| `TK-08` Paginación y actualización | Cursor `(created_at, id)` sin duplicados y refresh limpia estado | **Sí** (unit/widget test; Staging con sintéticos) |

---

## 11. Archivos que Requerirían Cambios (en Etapa 7)

- `apps/jat-driver/lib/features/tickets/domain/driver_ticket_models.dart` *(nuevo)*
- `apps/jat-driver/lib/features/tickets/data/supabase_driver_tickets_repository.dart` *(nuevo)*
- `apps/jat-driver/lib/features/tickets/application/driver_tickets_controller.dart` *(nuevo)*
- `apps/jat-driver/lib/features/tickets/presentation/driver_tickets_screen.dart` *(nuevo)*
- `apps/jat-driver/lib/app/router.dart` *(agregar ruta `/tickets`)*
- `apps/jat-driver/lib/features/balance/presentation/driver_balance_placeholder_screen.dart` *(botón de acceso a `/tickets` si se habilita en Etapa 7)*
- `apps/jat-driver/test/driver_tickets_test.dart` *(nuevo)*

---

## 12. Riesgos y Limitaciones

1. **`corporate_tickets.status = 'cancelled'`:** Al no tener acceso `SELECT` directo a `corporate_tickets`, un ticket anulado administrativamente no es visible como `'cancelled'` desde `rides`.
2. **Dato histórico en Staging:** `TK-2612-000001` tiene `payment_method = 'Efectivo'`, por lo que no corresponde a un ticket pendiente real.

---

## 13. Decisiones que Requieren Aprobación

1. **Confirmar Alternativa B** (`public.rides` + `public.driver_settlements` + `get_driver_cash_summary`) sin modificar SQL ni RLS de `corporate_tickets`, asumiendo la limitación documentada de `status = 'cancelled'`.
2. **Confirmar acceso a `/tickets` desde `Balance`** (habilitando el botón de acceso en la pantalla `Balance` al implementar Etapa 7).
