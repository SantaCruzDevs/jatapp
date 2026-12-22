# FASE 04 — ETAPA 8: IMPLEMENTACIÓN DE MI BALANCE

- **Fecha:** 2026-12-22
- **Baseline Git:** `866dd4c309e4d4977d3e34ccad2eb8c937cf5675` (rama `staging`, sin commits ni push)
- **Entorno validado:** Local + Emulador Android `emulator-5554` + Supabase Staging (`sfasatzcowqwrtgsbagh`)
- **Dictamen final:** **PASS**

---

## 1. Archivos Creados

- `apps/jat-driver/lib/features/balance/domain/driver_balance_models.dart`
- `apps/jat-driver/lib/features/balance/data/supabase_driver_balance_repository.dart`
- `apps/jat-driver/lib/features/balance/application/driver_balance_controller.dart`
- `apps/jat-driver/lib/features/balance/presentation/driver_balance_screen.dart`
- `apps/jat-driver/test/driver_balance_test.dart`

## 2. Archivos Modificados

- `apps/jat-driver/lib/app/router.dart` (reemplazo de `DriverBalancePlaceholderScreen` por `DriverBalanceScreen`)
- `apps/jat-driver/test/driver_tickets_test.dart` (override de `driverBalanceRepositoryProvider` en prueba de integración del Shell)
- `apps/jat-driver/test/shell_and_history_test.dart` (actualización de aserción en pestaña `Balance`)

*(El archivo `driver_balance_placeholder_screen.dart` quedó sin uso y sin referencias activas.)*

---

## 3. Arquitectura Implementada

- **Domain:** `BalanceResultType` (`motojatPaga`, `motoqueroRinde`, `conciliado`), `SettlementFilter` (`all`, `closed`, `voided`), `DriverCashSummary`, `DriverSettlementSummary`, `DriverSettlementItemDetail`, `DriverSettlementsCursor`, `DriverSettlementsPage`.
- **Data:** `SupabaseDriverBalanceRepository` con `fetchPendingSummary()`, `fetchSettlements()` (paginado por cursor `(created_at, id)`, límite `20` solicitando `21`) y `fetchSettlementItems()` (bajo demanda con fallback sin relación foránea).
- **Application:** `DriverBalanceController` (`NotifierProvider`) con caché en memoria por `settlement_id`, filtros locales sin red, invalidación de caché en `refresh()`, limpieza automática en `dispose` y cambio/cierre de sesión.
- **Presentation:** `DriverBalanceScreen` + `_SettlementDetailSheet` (`showModalBottomSheet`) siguiendo el Design System Dark-first y manteniendo el `NavigationBar` de 3 destinos (`Inicio`, `Historial`, `Balance`) y acceso a `Mis Tickets` (`/tickets`).

---

## 4. Fuentes de Datos Utilizadas

- **Resumen pendiente:** `RPC public.get_driver_cash_summary('all', true)` (`SECURITY DEFINER`). Cero fórmulas 80/20 o cálculos de saldo neto en Dart.
- **Historial de liquidaciones:** `SELECT public.driver_settlements` (protegido por RLS `driver_settlements_select_policy`).
- **Detalle de liquidación:** `SELECT public.driver_settlement_items` (protegido por RLS `driver_settlement_items_select_policy`), cargado únicamente al abrir una liquidación.

---

## 5. Consultas Ejecutadas por Operación

| Acción | Consultas Reales Verificadas |
|---|---:|
| Carga inicial | **2** (`1` RPC `get_driver_cash_summary` + `1` `driver_settlements`) |
| Actualizar (`refresh` / pull-to-refresh) | **2** (`1` RPC + `1` `driver_settlements`, invalida `itemsCache`) |
| Cargar siguiente página (`loadMore`) | **1** (`driver_settlements` con cursor, `0` RPCs) |
| Abrir detalle no cacheado | **1** (`driver_settlement_items` para ese `settlement_id`) |
| Reabrir detalle cacheado | **0** (servido desde `itemsCache`) |
| Cambiar pestaña del Shell / filtro local | **0** |

---

## 6. Controles Contra Consultas Repetitivas

- Guardia `single-flight` en `loadInitial`/`refresh` (`_inFlightLoad`), `loadMore` (`_inFlightLoadMore`) y detalle por ID (`_inFlightDetailIds`).
- Control de secuencia `_epoch` para descartar respuestas obsoletas tras logout o nuevo `refresh`.
- `0` consultas desde `build()`, `0` `Timer.periodic`, `0` polling, `0` Realtime adicional, `0` N+1 y `0` reintentos infinitos.

---

## 7. Seguridad y Aislamiento

- Aislamiento garantizado en PostgreSQL por `SECURITY DEFINER` (`get_driver_cash_summary` deriva `driver_id` de `auth.uid()`) y políticas RLS (`driver_settlements_select_policy`, `driver_settlement_items_select_policy`).
- Errores `401`, `42501`, `SessionRevokedException` y `AccountInactiveException` disparan `authControllerProvider.notifier.signOut()` y limpian estado y `itemsCache`.

---

## 8. Resultados de Pruebas Unitarias y Widget

- **`flutter analyze`:** **PASS** (`No issues found!`, `ANALYZE_EXIT=0`).
- **`flutter test`:** **PASS** (`64/64: All tests passed!`, `TEST_EXIT=0`), incluyendo `test/driver_balance_test.dart`:
  - Balance vacío (`Conciliado`, `Sin liquidaciones registradas`, `2` consultas).
  - Balance con `Efectivo`, `QR` y `Ticket` (`MotoJAT te paga`, `80/20`, `2` consultas iniciales).
  - Liquidaciones pagadas, anuladas (`void_reason`), detalle cacheado (`1 -> 0` consultas), filtros locales (`0` consultas), `loadMore` (`1` consulta), refresh invalidando caché.
  - `single-flight`, `epoch` anti-obsoletos, error de red con `Reintentar` y `AccountInactiveException` → `signOut()`.

---

## 9. Resultados de Pruebas en Supabase Staging (`sfasatzcowqwrtgsbagh`)

Ejecutado con actores efímeros (`ADMIN`, `DRIVER A` móvil `#995`, `DRIVER B` móvil `#996`, `0` FCM tokens) y `customer` efímero (`uses_ticket_contract = true`):
1. **Conductor sin movimientos (`DRIVER B`):** `total_rides = 0, gross_amount = 0, net_balance = 0, result_type = 'conciliado'`, `settlementsCount = 0` — **PASS**.
2. **Conductor con balance pendiente (`DRIVER A`):** `Efectivo 25 + QR 15 + Ticket 60` → `gross_amount = 100, driver_share_80 = 80, central_share_20 = 20, cash_amount = 25, qr_amount = 15, ticket_pending_amount = 60, net_balance = 40, result_type = 'motojat_paga'` — **PASS**.
3. **Conductor con liquidación cerrada y pagada:** `create_driver_settlement_atomic` + `paid` (`QA8-PAY-01`) → `3` ítems en `driver_settlement_items`, `pendingAfterSettle` vuelve a `conciliado (0 rides)` — **PASS**.
4. **Conductor con liquidación anulada:** `Efectivo 30` liquidado y anulado con `void_driver_settlement_atomic` (`QA8 anulación controlada`) → `settlement_status = 'voided'`, `driver_settlement_items.is_voided = true`, `pendingAfterVoid` recupera `total_rides = 1, cash_amount = 30, net_balance = -6, result_type = 'motoquero_rinde'` — **PASS**.
5. **Aislamiento RLS (`DRIVER B` vs `DRIVER A`):** `crossSettlementsVisible = 0`, `crossItemsVisible = 0` — **PASS**.

---

## 10. Resultado de Pruebas Visuales (`emulator-5554`, APK Debug Staging)

- Verificado con `Moto 2` en Staging: `Debes rendir Bs. 13.00`, `2 CARRERAS`, `Total generado (Bruto) Bs. 65.00`, `Tu participación (80%) Bs. 52.00`, `Comisión MotoJAT (20%) Bs. 13.00`, `Efectivo cobrado Bs. 30.00`, `QR cobrado Bs. 35.00`, `Tickets pendientes Bs. 0.00`, botón `Mis Tickets`, chips `Todas`/`Cerradas`/`Anuladas`, estado `Sin liquidaciones registradas` y barra `NavigationBar` de 3 pestañas sin overflows.

---

## 11. Limpieza de Datos Sintéticos

- Eliminados `driver_settlements` (`2`, cascada a `driver_settlement_items`), `corporate_tickets`, `ride_timeline`, `rides` (`4` QA8), `notification_outbox` QA, `customer` efímero, `drivers` (`2`), `profiles` y `auth.users` (`3`).
- Baseline final verificado en Staging: `totalRides = 3` (`TK-2612-000001`, `SJ-2612-000086`, `SJ-2612-000087` intactas), `activeRides = 0`, `drivers = 21/21 available`, `corporate_tickets = 0`, `driver_settlements = 0`, `customers = 8`, `notification_outbox = 2` preexistentes, `user_device_tokens = 1` preexistente.

---

## 12. Limitaciones o Pruebas Pendientes

- En el emulador con `Moto 2`, Staging actualmente tiene `0` liquidaciones registradas, por lo que las tarjetas de liquidación y el modal `_SettlementDetailSheet` fueron validados visualmente mediante widget tests con datos simulados y funcionalmente contra Supabase Staging en la suite QA (`case3` y `case4`), quedando su inspección visual con datos vivos para **Etapa 9 (E2E Integral)**.
- **Pendiente (no iniciado):** **Etapa 9 (E2E Integral)**.

---

## 13. Dictamen Final

**`PASS`** — **FASE 04 — ETAPA 8 (`Mi Balance`)** implementada, probada en unidad/widget, validada en Staging y verificada visualmente en emulador, sin commits ni push y preservando `apps/jat-app` y `apps/jat-demo`.
