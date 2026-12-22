# FASE 04 — ETAPA 8: MI BALANCE — DISCOVERY TÉCNICO (SOLO LECTURA)

- **Fecha:** 2026-12-22
- **Modalidad:** `READ-ONLY` (`0` cambios de código, SQL, RLS, RPC, Staging o Producción)
- **Baseline Git verificado:** Rama `staging`, `HEAD = 866dd4c309e4d4977d3e34ccad2eb8c937cf5675` (cambios locales previos en `AIProjectMemory/` y `apps/jat-driver/` preservados)
- **Dictamen de viabilidad:** **`READY FOR IMPLEMENTATION`**

---

## 1. Resumen Ejecutivo

La pantalla **Mi Balance** en `apps/jat-driver` es **100% viable reutilizando los contratos existentes en PostgreSQL y WebApp sin modificar SQL, RLS ni RPCs**. El balance pendiente se obtiene directamente desde la RPC `SECURITY DEFINER` `public.get_driver_cash_summary('all', true)` (ya desplegada en Staging `85/85`), y el historial/detalle de liquidaciones se obtiene directamente vía RLS desde `public.driver_settlements` y `public.driver_settlement_items` (cargado bajo demanda al abrir un detalle).

---

## 2. Evidencia de la Implementación Actual en WebApp

En `apps/jat-app/app/(dashboard)/driver/balance/page.tsx` y `apps/jat-app/lib/services/driver-settlements.ts`:
- **Carga inicial concurrente (`Promise.all`):**
  1. `getDriverCashSummary(drv.id, 'all', undefined, undefined, true)` → **Mi Balance Actual** (estrictamente carreras `completed` con `is_settled = FALSE`).
  2. `getDriverSettlements(drv.id)` → **Historial de Liquidaciones** (`driver_settlements` ordenado `created_at DESC`).
- **Filtro histórico local:** Filtra `allSettlements` por año/mes sin recalcular ni alterar el balance pendiente.
- **Drilldown bajo demanda (`handleOpenSettlementDetail`):** Al abrir una liquidación, ejecuta `getSettlementItemsBySettlementId(st.id)` consultando `driver_settlement_items` con relación a `rides(ride_code, requester_company, requester_person, pickup_address, destination_address)` (y fallback sin relación si falla).
- **Badge de estado (`formatDriverPortalSettlementBadge`):** Mapea `settlement_status` (`voided`, `draft`, `closed`) y `payment_status` (`paid`, `rendition_received`, `pending_rendition`, `pending_payment`, `not_applicable`) + `result_type = 'conciliado'`.

---

## 3. Contratos y Fuentes de Datos

1. **Balance Pendiente (Fuente de verdad: RPC `public.get_driver_cash_summary('all', true)`):**
   - Retorna JSONB con: `total_rides`, `gross_amount`, `driver_share_80`, `central_share_20`, `cash_amount`, `qr_amount`, `ticket_amount`, `ticket_pending_amount`, `ticket_settled_amount`, `net_balance`, `result_type` (`'motojat_paga' | 'motoquero_rinde' | 'conciliado'`), `result_amount`.
   - También admite `p_period` = `'today' | 'week' | 'month' | 'all'` (en `America/La_Paz`).
2. **Historial de Liquidaciones (`SELECT public.driver_settlements` vía RLS `driver_settlements_select_policy`):**
   - Columnas autorizadas: `id, driver_id, period_start, period_end, cutoff_at, total_rides, gross_amount, central_commission_pct, central_commission_amount, driver_payout_amount, driver_commission_pct, driver_base_share, cash_collected, qr_collected, ticket_collected, bonus_amount, discount_amount, discount_reason, final_net_balance, result_type, settlement_status, payment_status, paid_at, rendition_reference, rendition_received_at, void_reason, voided_at, created_at`.
3. **Detalle de Liquidación (`SELECT public.driver_settlement_items` vía RLS `driver_settlement_items_select_policy`):**
   - Columnas snapshot: `id, settlement_id, ride_id, fare_amount_snapshot, driver_pct_snapshot, driver_share_snapshot, payment_method_snapshot, ticket_id, is_voided, ride_created_at` (+ join opcional a `rides(ride_code, pickup_address, destination_address)`).
4. **Mis Tickets (`/tickets`, ya implementado en Etapa 7):** Enlace directo desde `Mi Balance`.

---

## 4. Reglas de Negocio Verificadas

1. **Distribución 80/20 (calculada en PostgreSQL, nunca en Dart):**
   - Por carrera: `driver_share_80 = SUM(ROUND(total_fare * 0.80, 2))` y `central_share_20 = SUM(total_fare - ROUND(total_fare * 0.80, 2))`.
   - En liquidación cerrada (`create_driver_settlement_atomic`): incluye opcionalmente `bonus_amount` y `discount_amount` (`final_net_balance = driver_base_share + bonus_amount - discount_amount - cash_collected - qr_collected`).
2. **Tratamiento de Efectivo, QR y Ticket:**
   - `Efectivo` y `QR` los cobra directamente el motoquero en campo (`cash_amount` + `qr_amount`).
   - `Ticket` lo cobra Central al cliente corporativo (`ticket_amount`).
   - **Saldo neto (`net_balance = ROUND(driver_share_80 - cash_amount - qr_amount, 2)`):**
     - `> 0.009` → `motojat_paga` (**MotoJAT te paga** `result_amount`).
     - `< -0.009` → `motoquero_rinde` (**Debes rendir** `result_amount`).
     - `[-0.009, 0.009]` → `conciliado` (**Caja al día**).
3. **Anulación (`void_driver_settlement_atomic`):**
   - Solo permitida si la liquidación **no** está `paid` ni `rendition_received`.
   - Marca `driver_settlements.settlement_status = 'voided'`, `driver_settlement_items.is_voided = TRUE`, revierte `rides.is_settled = FALSE, settlement_id = NULL` y `corporate_tickets.status = 'pending'`. Las carreras vuelven automáticamente a `get_driver_cash_summary('all', true)`.

---

## 5. Matriz de Permisos y Seguridad

| Recurso | Acceso `DRIVER` | Garantía |
|---|---|---|
| `get_driver_cash_summary` | **Permitido (propio)** | `SECURITY DEFINER`, valida `is_active_account()`, rol `'DRIVER'`, deriva `v_driver_id` de `auth.uid()`. |
| `public.driver_settlements` | **SELECT (propias)** | `driver_settlements_select_policy` (`20261202000002`): `is_active_account()` + `driver_id` del conductor autenticado. |
| `public.driver_settlement_items` | **SELECT (propios)** | `driver_settlement_items_select_policy` (`20261215000004`): `settlement_id` perteneciente a `driver_settlements` del conductor. |
| `public.rides` (join en detalle) | **SELECT (propias)** | `rides_select_policy`: solo carreras del conductor autenticado. |
| RPCs admin (`create_driver_settlement_atomic`, `void_*`, `mark_*`) | **Denegado (`42501`)** | Restringido a `SUPERADMIN`/`ADMIN`/`SUPERVISOR`. |
| `corporate_tickets` | **Denegado (`DRIVER`)** | No se consulta en Etapa 8. |

---

## 6. Diseño Propuesto para Flutter

Sustituir `DriverBalancePlaceholderScreen` por `DriverBalanceScreen` en la pestaña `Balance` (`/balance`) del `NavigationBar`:
1. **Tarjeta Resumen Pendiente (`get_driver_cash_summary('all', true)`):**
   - Indicador principal según `result_type`: **MotoJAT te paga**, **Debes rendir** o **Caja al día / Conciliado** con `result_amount`.
   - Desglose claro (solo lectura desde RPC): **Total generado (`gross_amount`)**, **Tu participación 80% (`driver_share_80`)**, **Comisión MotoJAT 20% (`central_share_20`)**, **Cobrado directo (`Efectivo` + `QR`)** y **Tickets pendientes (`ticket_pending_amount`)**.
   - Conteo de carreras pendientes (`total_rides`) y botón de acceso directo a **Mis Tickets (`/tickets`)**.
2. **Historial de Liquidaciones (`driver_settlements`):**
   - Lista paginada por cursor `(created_at, id)` (`limit = 20`) ordenada `created_at DESC, id DESC` (con filtro local opcional por estado: Todas / Cerradas / Anuladas, sin re-consultar).
   - Cada tarjeta muestra período/corte, total de carreras, `final_net_balance`, `result_type`, badge de estado (`Pagado`, `Rendición recibida`, `Pendiente de pago`, `Rendición pendiente`, `Conciliado`, `Borrador`, `Anulado`), referencia y fecha.
3. **Detalle de Liquidación (Modal / BottomSheet o subruta bajo demanda):**
   - Muestra resumen financiero de la liquidación (`driver_base_share`, `bonus_amount`, `discount_amount` + `discount_reason`, `final_net_balance`, `void_reason` si `voided`) y la lista de ítems (`driver_settlement_items` con código de carrera, método de pago snapshot, tarifa y `driver_share_snapshot`), cargada **únicamente al abrir el detalle**.

---

## 7. Estimación de Consultas y Costos

- **Carga inicial / Refresh:** `2` llamadas concurrentes (`RPC get_driver_cash_summary('all', true)` + `SELECT driver_settlements LIMIT 21`).
- **Paginación de liquidaciones (`loadMore`):** `1` consulta (`SELECT driver_settlements` con cursor). **No** vuelve a llamar `get_driver_cash_summary`.
- **Cambio entre pestañas del Shell (`Inicio`/`Historial`/`Balance`) o filtros locales:** `0` consultas (conservado en `IndexedStack` + caché de controlador).
- **Abrir detalle de liquidación:** `1` consulta bajo demanda (`SELECT driver_settlement_items` para ese `settlement_id`), con caché en memoria por `settlement_id` durante la sesión para evitar re-consultas si se reabre.
- **Prohibiciones respetadas:** `0` consultas en `build()`, `0` polling, `0` `Timer.periodic`, `0` Realtime, `0` N+1.

---

## 8. Riesgos y Controles

1. **Ciclos / recargas redundantes:** Aplicar el mismo patrón de Etapa 7 (`single-flight` + `_epoch` + `loadInitial()` única + `IndexedStack`).
2. **Descuadre visual de 80/20:** Prohibido calcular porcentajes en Dart; mostrar exclusivamente los campos devueltos por `get_driver_cash_summary` y `driver_settlements` / `driver_settlement_items`.
3. **Sesión revocada (`401`/`42501`):** Detectar `SessionRevokedException` / `AccountInactiveException`, limpiar estado y disparar `authControllerProvider.notifier.signOut()`.

---

## 9. Archivos a Crear o Modificar (en futura implementación)

- `lib/features/balance/domain/driver_balance_models.dart` *(nuevo)*
- `lib/features/balance/data/supabase_driver_balance_repository.dart` *(nuevo)*
- `lib/features/balance/application/driver_balance_controller.dart` *(nuevo)*
- `lib/features/balance/presentation/driver_balance_screen.dart` *(nuevo)*
- `lib/features/balance/presentation/driver_settlement_detail_sheet.dart` *(nuevo o dentro de `driver_balance_screen.dart`)*
- `lib/app/router.dart` *(reemplazar `DriverBalancePlaceholderScreen` por `DriverBalanceScreen`)*
- `lib/features/balance/presentation/driver_balance_placeholder_screen.dart` *(eliminar o deprecar al reemplazar)*
- `test/driver_balance_test.dart` *(nuevo)*

---

## 10. Plan de Pruebas

- **Unitarias y Widget (`driver_balance_test.dart`):**
  - Balance sin movimientos (`total_rides = 0`, `conciliado`).
  - Balance con carreras `Efectivo`/`QR` (`motoquero_rinde`) vs `Ticket` (`motojat_paga`).
  - Liquidaciones en todos los estados (`paid`, `rendition_received`, `pending_payment`, `pending_rendition`, `conciliado`, `draft`, `voided` con `void_reason`, y fallback desconocido).
  - Drilldown de ítems bajo demanda (con caché/error/retry) y paginación sin duplicados.
  - Anti-loop (`1` summary + `1` settlements en carga inicial, `0` al cambiar pestañas/filtros, `single-flight` doble toque, `epoch` anti-obsoletos) y `signOut()` ante `401`/`42501`.
- **QA Staging (cuando se autorice):**
  - Actor efímero `DRIVER` con `0` movimientos (`Moto 2` o efímero), luego `DRIVER` efímero con carreras `Efectivo`+`QR`+`Ticket`, liquidación cerrada (`create_driver_settlement_atomic`), liquidación pagada y liquidación anulada (`void_driver_settlement_atomic`), verificando retorno de carreras a `pendingSummary`, aislamiento frente a segundo `DRIVER` y limpieza total verificada.

---

## 11. Criterios de Aceptación

1. `Mi Balance` reemplaza el placeholder manteniendo `NavigationBar` de 3 destinos y acceso a `Mis Tickets` (`/tickets`).
2. `0` cálculos financieros en Dart; 100% desde `get_driver_cash_summary`, `driver_settlements` y `driver_settlement_items`.
3. `0` consultas N+1, `0` polling y controles anti-loop verificados por tests.
4. `flutter analyze` (`0`), `flutter test` (`PASS`), validación visual en emulador y QA Staging con limpieza verificada.

---

## 12. Recomendación Técnica y Dictamen de Viabilidad

- **Dictamen:** **`READY FOR IMPLEMENTATION`**
- **Recomendación:** Autorizar la implementación de **FASE 04 — ETAPA 8 (`Mi Balance`)** reutilizando `get_driver_cash_summary('all', true)`, `driver_settlements` (paginado por cursor) y `driver_settlement_items` (bajo demanda), sin modificar SQL, RLS ni WebApp.
