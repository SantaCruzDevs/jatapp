# FASE 04 — ETAPA 7: IMPLEMENTACIÓN DE MIS TICKETS

- **Fecha:** 2026-12-22
- **Baseline Git:** `866dd4c309e4d4977d3e34ccad2eb8c937cf5675` (rama `staging`, sin commits ni push)
- **Entorno validado:** Local + Emulador Android `emulator-5554` + Supabase Staging (`sfasatzcowqwrtgsbagh`)
- **Dictamen:** **PASS**

---

## 1. Arquitectura Implementada

Siguiendo la arquitectura modular de `apps/jat-driver` (Domain / Data / Application / Presentation) y la Alternativa B aprobada en [FASE04_ETAPA7_TICKETS_DISCOVERY.md](FASE04_ETAPA7_TICKETS_DISCOVERY.md):

- **Domain (`lib/features/tickets/domain/driver_ticket_models.dart`):**
  - `TicketFilterTab` (`Pendientes` / `Liquidados`).
  - `TicketSettlementStage` (`pendingSettlement`, `inSettlementPendingPayment`, `settledPaid`, `unknown` como fallback neutral seguro).
  - `DriverSettlementRef`, `DriverTicketItem`, `DriverTicketSummary`, `DriverTicketsCursor`, `DriverTicketsPage`.
- **Data (`lib/features/tickets/data/supabase_driver_tickets_repository.dart`):**
  - `fetchPendingTicketsSummary()`: invoca `public.get_driver_cash_summary('all', true)` (`SECURITY DEFINER`) sin cálculos financieros en Dart.
  - `fetchTicketRides(...)`: consulta `public.rides` (`driver_id`, `status = 'completed'`, `payment_method = 'Ticket'`, `ORDER BY created_at DESC, id DESC`, paginación por cursor `(created_at, id)` con `limit = 20` solicitando `21` registros).
  - Consulta batch única a `public.driver_settlements` (`.inFilter('id', settlementIds)`) únicamente cuando existen `settlement_id` no nulos en la página (cero N+1).
- **Application (`lib/features/tickets/application/driver_tickets_controller.dart`):**
  - **Controles anti-loop:** nunca consulta desde `build()`, guardia `single-flight` (`_inFlightLoad`, `_inFlightLoadMore`), control de secuencia (`_epoch`), cambio de pestaña `Pendientes`/`Liquidados` 100% local (`0` consultas), `loadMore()` sin re-llamar `get_driver_cash_summary`, limpieza automática en `dispose` y cambio/cierre de sesión, y cierre global (`signOut()`) ante `SessionRevokedException` / `AccountInactiveException` (`401`/`42501`).
- **Presentation & Routing:**
  - `lib/features/tickets/presentation/driver_tickets_screen.dart` (`/tickets`): resumen superior (`ticket_pending_amount`), selector `Pendientes`/`Liquidados`, tarjetas con código, fecha `America/La_Paz`, origen/destino, importe, estado de liquidación, fecha/referencia, estados vacíos (general, pendientes, liquidados), error con reintento, error de paginación sin perder datos previos, y navegación al detalle `/rides/:rideId`.
  - `lib/features/balance/presentation/driver_balance_placeholder_screen.dart`: botón `Mis Tickets` (`/tickets`) manteniendo el `NavigationBar` de 3 pestañas (`Inicio`, `Historial`, `Balance`).
  - `lib/app/router.dart`: ruta `/tickets` integrada en `GoRouter`.

---

## 2. Contratos Reutilizados vs. Diferencias Web / Flutter

- **Web (`apps/jat-app/lib/services/driver-settlements.ts` y `tickets.ts`):** consulta `rides` y `corporate_tickets` directamente con permisos Central/Corporativo y calcula resúmenes en TypeScript.
- **Flutter (`apps/jat-driver`):** reutiliza `public.rides` (`rides_select_policy`), `public.driver_settlements` (`driver_settlements_select_policy`) y `public.get_driver_cash_summary('all', true)`, sin consultar `corporate_tickets` (denegado por RLS a `DRIVER`), sin duplicar lógica financiera en Dart y con paginación por cursor.
- **Consultas por operación:** Carga inicial / refresh = `2` llamadas (`get_driver_cash_summary` + `rides`) + `0–1` batch `driver_settlements`. Cambio de pestaña = `0` llamadas. `loadMore()` = `1` llamada `rides` + `0–1` batch `driver_settlements`.

---

## 3. Pruebas Ejecutadas

- **`flutter analyze`:** **PASS** (`No issues found!`, `ANALYZE_EXIT=0`).
- **`flutter test`:** **PASS** (`60/60: All tests passed!`, `TEST_EXIT=0`):
  - `48` pruebas de regresión previas + `7` de `shell_and_history_test.dart` + **`5` nuevas suites en `test/driver_tickets_test.dart`** (clasificación de etapas + unknown neutral, integración Balance→Mis Tickets→Detalle→Back con conteo exacto de llamadas `1 summary / 1 rides` en carga inicial y `0` al cambiar filtro, single-flight en doble toque, error de paginación conservando items, `epoch` anti-obsoletos, error de red con reintento, `SessionRevokedException` → `signOut()`).

---

## 4. Validación en Emulador y QA Controlado en Supabase Staging

- **Emulador `emulator-5554` (APK Debug Staging, `Moto 2`):** verificado `Balance` → `Mis Tickets` (`Bs. 0.00`, `Pendientes (0)`, `Liquidados (0)`, estado de carga, estado vacío `Sin tickets registrados`).
- **QA controlado en Staging (`sfasatzcowqwrtgsbagh`):**
  - Actores efímeros: `ADMIN` (`qa.etapa7.adm.*`), `DRIVER A` (`movil 993`), `DRIVER B` (`movil 994`) sin FCM tokens, y `customer` efímero (`uses_ticket_contract = true`).
  - `DRIVER A` completó 3 carreras `'Ticket'`: `TK-QA7A-6822` (`50` Bs., liquidada y pagada `QA7-PAY-001`), `TK-QA7B-6822` (`40` Bs., liquidada `pending_payment`) y `TK-QA7C-6822` (`35` Bs., pendiente `is_settled = false`).
  - Verificado: `get_driver_cash_summary('all', true)` retornó `ticket_pending_amount = 35`; `rides` retornó los `3` tickets en orden descendente; batch `driver_settlements` resolvió `paid` + `pending_payment`; `corporate_tickets` retornó `0` filas a `DRIVER A`.
  - `DRIVER B` (1 carrera `'Efectivo'` `25` Bs.): `ticket_pending_amount = 0`, `ticketRidesCount = 0`, `0` filas cruzadas de `DRIVER A` en `rides` y `driver_settlements`.
  - **Limpieza verificada:** eliminados `driver_settlements` (`2`), `corporate_tickets`, `ride_timeline`, `rides` (`4` QA7), `notification_outbox` QA, `customer` efímero, `drivers` (`2`), `profiles` y `auth.users` (`3`). Baseline final verificado: `totalRides = 3` (`TK-2612-000001`, `SJ-2612-000086`, `SJ-2612-000087`), `activeRides = 0`, `drivers = 21/21 available`, `corporate_tickets = 0`, `driver_settlements = 0`, `customers = 8`, `notification_outbox = 2` preexistentes, `user_device_tokens = 1` preexistente.

---

## 5. Limitaciones y Pendientes

- `corporate_tickets.status = 'cancelled'` no es legible por `DRIVER` bajo `corporate_tickets_select_policy` actual.
- **Pendiente (no iniciado):** **Etapa 8 (Balance 80/20)** y **Etapa 9 (E2E Integral)**.
