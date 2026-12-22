# FASE 03 — BLOQUE 5
## Auditoría Diferencial READ-ONLY: Historial de Carreras, Tickets y Liquidaciones

- **Fecha:** `2026-12-18`
- **Modalidad:** Auditoría técnica y funcional `READ-ONLY` (`0` cambios de código, SQL, Staging o Producción).
- **Objetivo:** Identificar contratos reales en WebApp (`apps/jat-app`) y Supabase (`apps/jat-app/supabase/migrations/`) reutilizables por Android Driver para **Historial**, **Mis Tickets** y **Balance**.

---

## 1. Resumen Ejecutivo

1. **Historial de carreras:** La WebApp consulta `public.rides` con `status = 'completed'`, orden `created_at DESC` y filtrado por `rides.created_at` (sin paginación en WebApp). `DRIVER` tiene acceso `SELECT` vía `rides_select_policy` a sus propias carreras, incluyendo importes, `payment_method`, recargos (`surcharge_status`, `surcharge_amount`, `surcharge_reason`), `is_settled` y `settlement_id`.
2. **Tickets y Liquidaciones:** Las liquidaciones se registran atómicamente en `driver_settlements` + `driver_settlement_items` vía `create_driver_settlement_atomic` / `create_and_pay_driver_settlement_atomic`. Al cerrar, PostgreSQL marca `rides.is_settled = TRUE`, `rides.settlement_id = v_settlement_id` y `corporate_tickets.status = 'settled'`.
3. **Prevención de doble cobro:** Garantizada en PostgreSQL por triple barrera: `FOR UPDATE` sobre `rides WHERE is_settled = FALSE`, índice único parcial `idx_unq_active_settlement_item_ride (ride_id) WHERE is_voided = FALSE`, y `pg_advisory_xact_lock` + `idempotency_key` + `request_fingerprint`.
4. **Hallazgo crítico de RLS para `DRIVER`:** `corporate_tickets_select_policy` (`20261209000002`) **omitió al rol `DRIVER`** y revocó `SELECT` sobre `settlement_id`. Por tanto, `DRIVER` **no puede consultar `corporate_tickets` directamente**, pero **sí** puede consultar `rides` (con `payment_method = 'Ticket'`, `ride_code` `TK-...`, `is_settled`, `settlement_id`), `driver_settlements`, `driver_settlement_items` y `get_driver_cash_summary`.

---

## 2. Arquitectura Actual de la WebApp

- **`/driver` (`app/(dashboard)/driver/page.tsx`):** Cola activa (`assigned`/`ontheway`) + resumen diario (`getDriverCashSummary(drv.id, 'today')`).
- **`/driver/balance` (`app/(dashboard)/driver/balance/page.tsx`):** Saldo pendiente (`getDriverCashSummary(drv.id, 'all', ..., true)`) + historial de liquidaciones (`getDriverSettlements` + `getSettlementItemsBySettlementId`).
- **`/tickets` (`app/(dashboard)/tickets/page.tsx` + `lib/services/tickets.ts:getDigitalTickets`):** Historial de carreras `completed` para `DRIVER` filtrado por `created_at` (`today`, `week` Lun→Sáb vía `getJatOperationalWeek`, `month`, `last_month`, `last_3_months`, `custom`), sin paginación.
- **`/drivers` (`app/(dashboard)/drivers/page.tsx` + `lib/services/driver-settlements.ts`):** Consola administrativa (`SUPERADMIN`/`ADMIN`/`SUPERVISOR`) que ejecuta las RPCs atómicas de liquidación.

---

## 3. Tablas y Relaciones Identificadas

- **`public.rides`:** Fuente de carreras (`driver_id`, `status`, `created_at`, `initial_fare`, `wait_time_cost`, `surcharge_status`, `surcharge_amount`, `surcharge_reason`, `total_fare`, `payment_method`, `is_settled`, `settlement_id`, `company_id`, `customer_id`).
- **`public.corporate_tickets` (`20260904000000:103-113`):** `id`, `ride_id` (`UNIQUE` en `20261007000001`), `driver_id`, `amount`, `ticket_code`, `status IN ('pending','settled','cancelled')`, `settlement_id`.
- **`public.driver_settlements` (`20260904000000`, `20260911000001`, `20261123000002`):** Cabecera de liquidación (`driver_id`, `period_start`, `period_end`, `cutoff_at`, `total_rides`, `gross_amount`, `driver_commission_pct` `80.00`, `driver_base_share`, `cash_collected`, `qr_collected`, `ticket_collected`, `bonus_amount`, `discount_amount`, `discount_reason`, `final_net_balance`, `result_type`, `settlement_status IN ('draft','closed','voided')`, `payment_status`, `settled_by`, `paid_at`, `rendition_reference`, `rendition_received_at`, `idempotency_key`).
- **`public.driver_settlement_items` (`20260911000001`, `20260911000003`):** Snapshots por carrera (`settlement_id`, `ride_id`, `fare_amount_snapshot`, `driver_pct_snapshot`, `driver_share_snapshot`, `payment_method_snapshot`, `ticket_id`, `is_voided`, `ride_created_at`).

---

## 4. RPC y Vistas Identificadas

- `public.get_driver_cash_summary(p_period TEXT DEFAULT 'today', p_only_pending BOOLEAN DEFAULT FALSE)` (`20261215000007:108-252`) — `SECURITY DEFINER`, `DRIVER`-only.
- `public.check_ride_ticket_eligible(p_ride_id UUID)` (`20261215000007:17-103`) — `SECURITY DEFINER`.
- RPCs administrativas de liquidación (`SUPERADMIN`/`ADMIN`/`SUPERVISOR`): `create_driver_settlement_atomic`, `create_and_pay_driver_settlement_atomic`, `confirm_draft_settlement_atomic`, `mark_settlement_as_paid_atomic`, `confirm_driver_rendition_atomic`, `void_driver_settlement_atomic`.
- Vista `corporate_tickets_requester_v`: consulta `corporate_tickets` (sujeta a sus RLS/grants).

---

## 5. Flujo Real de Liquidación y Estados de Tickets

1. Al completar una carrera con `payment_method = 'Ticket'`, `update_ride_status_atomic` convierte el código a `TK-...` e inserta en `corporate_tickets` con `status = 'pending'` (`rides.is_settled = FALSE`).
2. Al cerrar liquidación (`create_driver_settlement_atomic` / `create_and_pay_driver_settlement_atomic`, `p_status = 'closed'`):
   - Inserta snapshots en `driver_settlement_items`.
   - Marca `rides.is_settled = TRUE`, `rides.settlement_id = v_settlement_id`.
   - Marca `corporate_tickets.status = 'settled'`, `corporate_tickets.settlement_id = v_settlement_id`.
3. Si se anula un cierre no pagado (`void_driver_settlement_atomic`): marca `driver_settlement_items.is_voided = TRUE`, revierte `rides.is_settled = FALSE, settlement_id = NULL` y `corporate_tickets.status = 'pending', settlement_id = NULL`.
4. **Estados de `corporate_tickets`:** `'pending'`, `'settled'`, `'cancelled'` (`CHECK` en `20260904000000:109`).

---

## 6. Protección Contra Doble Cobro (`AUDITORÍA C`)

Garantizada en PostgreSQL sin depender del cliente:
1. `SELECT ... FROM public.rides WHERE driver_id = ... AND status = 'completed' AND is_settled = FALSE AND created_at <= p_cutoff_at FOR UPDATE` bloquea concurrentemente a dos operadores sobre las mismas carreras.
2. Índice único parcial `idx_unq_active_settlement_item_ride ON public.driver_settlement_items (ride_id) WHERE is_voided = FALSE` impide insertar dos ítems activos para la misma carrera/ticket.
3. `pg_advisory_xact_lock(hashtext('driver_settlement_create_idem:' || v_idem_key))` + `idx_driver_settlements_idempotency_key` + `request_fingerprint` garantizan idempotencia ante reintentos.
4. `corporate_tickets_ride_id_key UNIQUE (ride_id)` impide duplicar tickets para una misma carrera.

---

## 7. Permisos RLS del `DRIVER` (`AUDITORÍA D`)

| Recurso | Acceso `DRIVER` | Detalle Verificado |
| :--- | :---: | :--- |
| `public.rides` | **PERMITIDO (propios)** | `rides_select_policy` (`20261210000002:101-125`): `is_active_account()` + `driver_id` del `DRIVER`. |
| `public.driver_settlements` | **PERMITIDO (propias)** | `driver_settlements_select_policy` (`20261202000002:146-154`): `driver_id` del `DRIVER`. |
| `public.driver_settlement_items` | **PERMITIDO (propios)** | `driver_settlement_items_select_policy` (`20261215000004:67-85`): `settlement_id` de `driver_settlements` del `DRIVER`. |
| `get_driver_cash_summary` | **PERMITIDO (propio)** | `SECURITY DEFINER` (`20261215000007`), deriva `driver_id` de `auth.uid()`. |
| `public.corporate_tickets` / `corporate_tickets_requester_v` | **DENEGADO** | `20261209000002:132-163` omitió `DRIVER` en `corporate_tickets_select_policy` y excluyó `settlement_id` del `GRANT SELECT`. |
| Liquidaciones/carreras de otros conductores | **DENEGADO** | Bloqueado por RLS y `42501` en RPCs. |

---

## 8. Funcionamiento del Balance (`AUDITORÍA E`)

Verificado en `get_driver_cash_summary` (`20261215000007:194-246`) y `create_driver_settlement_atomic`:
- **`gross_amount`:** `SUM(total_fare)` de carreras `completed`.
- **`driver_share_80`:** `SUM(ROUND(total_fare * 0.80, 2))` (redondeo por carrera).
- **`central_share_20`:** `SUM(total_fare - ROUND(total_fare * 0.80, 2))`.
- **`cash_amount` / `qr_amount`:** Dinero cobrado directamente por el conductor (`Efectivo` / `QR`).
- **`ticket_amount`:** `ticket_pending_amount` (`is_settled = FALSE`) + `ticket_settled_amount` (`is_settled = TRUE`).
- **`net_balance`:** `ROUND(driver_share_80 - cash_amount - qr_amount, 2)`:
  - `> 0.009` → `motojat_paga` (MotoJAT debe pagar al conductor, ej. por tickets cobrados por Central).
  - `< -0.009` → `motoquero_rinde` (el conductor debe rendir efectivo/QR a Central).
  - `[-0.009, 0.009]` → `conciliado`.

---

## 9. Propuesta de Arquitectura Android (`AUDITORÍA F`, sin implementar)

- **Reutilización directa sin cambios SQL:**
  1. **Historial de carreras:** `SELECT` paginado (`.range(offset, offset + pageSize - 1)`) sobre `public.rides` con `status = 'completed'`, orden `created_at DESC` y límites en zona horaria `America/La_Paz` (`Hoy`, `Semana` Lun→Sáb, `Mes`, `Personalizado`). Reutiliza `RideDetailScreen` existente en modo solo lectura para ver desglose, pago y recargos.
  2. **Mis Tickets:** `SELECT` sobre `public.rides` con `status = 'completed'` y `payment_method = 'Ticket'`, separando **Pendientes** (`is_settled == false`) y **Liquidados** (`is_settled == true`), enlazando `settlement_id` a `driver_settlements` para mostrar fecha/referencia/estado de pago de la liquidación, y usando `get_driver_cash_summary('all', true)` para el importe pendiente confirmado sin cálculos en Dart.
  3. **Mi Balance:** `get_driver_cash_summary(p_period, p_only_pending)` + `driver_settlements` + drilldown `driver_settlement_items`.
- **Limitación documentada:** Al estar denegado `SELECT` directo sobre `corporate_tickets` para `DRIVER`, Android deriva el estado del ticket desde `rides.is_settled` + `rides.settlement_id` + `driver_settlements` (coincidente con `get_driver_cash_summary`). Si en el futuro se requiere exponer explícitamente `corporate_tickets.status = 'cancelled'`, bastará añadir una RPC `SECURITY DEFINER` de solo lectura o habilitar `DRIVER` en `corporate_tickets_select_policy`.

---

## 10. Archivos Consultados

- `apps/jat-app/app/(dashboard)/driver/page.tsx`, `driver/balance/page.tsx`, `tickets/page.tsx`, `drivers/page.tsx`
- `apps/jat-app/lib/services/driver-settlements.ts`, `tickets.ts`, `rides.ts`, `apps/jat-app/lib/utils/date-helpers.ts`
- `apps/jat-app/supabase/migrations/20260904000000_initial_schema.sql`, `20260911000001_settlement_architecture_v2.sql`, `20260911000003_settlement_v2_1_refinements.sql`, `20261007000001_corporate_tickets_ride_id_unique.sql`, `20261123000002_driver_settlements_fase_b.sql`, `20261202000002_sec_inv_03_rls_and_jwt_cutoff_hardening.sql`, `20261209000002_block4a_corporate_isolation_and_offline_v20.sql`, `20261210000002_block1_identity_hardening.sql`, `20261215000002_f03_b_rpc_authorization_hardening.sql`, `20261215000004_f03_c_rls_and_data_access_hardening.sql`, `20261215000007_f03_f_driver_support_rpcs.sql`

---

## 11. Recomendación de Siguientes Etapas

1. **Etapa 6:** Timeline de solo lectura (`ride_timeline`) en `RideDetailScreen` (opcional antes o después de Historial/Balance).
2. **Etapa 7A (Balance + Liquidaciones):** `NavigationBar` inferior (`Mis Carreras` / `Mi Balance`) consumiendo `get_driver_cash_summary` + `driver_settlements` + `driver_settlement_items`.
3. **Etapa 7B (Historial + Mis Tickets):** Pantallas/pestañas de Historial paginado (`Hoy`/`Semana`/`Mes`/`Personalizado` `America/La_Paz`) y Mis Tickets (`Pendientes` / `Liquidados` desde `rides` + `driver_settlements`), manteniendo cero cálculos financieros en Dart.
