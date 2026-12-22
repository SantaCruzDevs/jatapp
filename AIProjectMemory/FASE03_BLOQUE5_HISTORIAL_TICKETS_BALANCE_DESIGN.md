# FASE 03 — BLOQUE 5
## Diseño Técnico: Historial de Carreras, Mis Tickets y Balance

- **Fecha:** `2026-12-19`
- **Estado:** **`DESIGN READY FOR APPROVAL`** *(solo diseño técnico `READ-ONLY`; `0` cambios de código, SQL, RLS, Staging o Producción).*
- **Base verificada:** `apps/jat-driver` (`Etapas 1–5 LOCAL PASS`, `48/48` tests; `Etapa 4 STAGING PASS`), Supabase Staging (`sfasatzcowqwrtgsbagh`, `85/85`), y [FASE03_BLOQUE5_HISTORIAL_TICKETS_LIQUIDACIONES_AUDIT.md](FASE03_BLOQUE5_HISTORIAL_TICKETS_LIQUIDACIONES_AUDIT.md).

---

## 1. Estado Actual del Proyecto

- **Implementado en `apps/jat-driver`:** Auth (`D-055`), FCM (BLOQUE 3), Realtime & Resync (BLOQUE 4), Design System Dark-first (`Etapa 1`), Disponibilidad `available`/`offline`/`busy` (`Etapa 2` + Fix), Inicio `assigned`→`ontheway` (`Etapa 3`), Recargos `Espera`/`Ruta`/`Peso` (`Etapa 4`), Finalización `Efectivo`/`QR`/`Ticket` (`Etapa 5`).
- **Pendiente de aprobación e implementación:** Historial de carreras, Mis Tickets, Balance 80/20, Timeline solo lectura y E2E integral.

---

## 2. Arquitectura Propuesta y Navegación

- **Shell de navegación autenticada (`GoRouter` `StatefulShellRoute.indexedStack`):** `NavigationBar` inferior Dark-first (`#1E293B`, borde superior `#334155`, indicador `#FDDE12`) con **3 destinos principales** (evita saturar la barra):
  1. **Mis Carreras (`/home`):** Cola activa (`assigned`/`ontheway`), disponibilidad y estado Realtime.
  2. **Historial (`/history`):** Carreras `completed` paginadas con filtros de fecha.
  3. **Mi Balance (`/balance`):** Resumen `get_driver_cash_summary`, historial de `driver_settlements` y acceso directo (1 tap) a **Mis Tickets (`/tickets`)** como pantalla dedicada `DriverTicketsScreen` (mantiene limpio el `NavigationBar` y da espacio completo a Pendientes vs Liquidados).
- **Detalle compartido (`/rides/:rideId`):** Reutiliza `RideDetailScreen` (ampliado con sección Timeline solo lectura en Etapa 6 o junto al detalle histórico sin acciones operativas cuando `status == 'completed'`).

---

## 3. Decisiones Técnicas Clave (Fechas, Zona Horaria y Paginación)

### 3.1 Campo de fecha del Historial (`created_at` vs `completed_at`)
- **Hallazgo comprobado:** `public.rides` **no tiene columna `completed_at`** (solo `created_at`, `updated_at`, `cancelled_at`, `fare_confirmed_at`). Tanto `get_driver_cash_summary` (`20261215000007:218-219`), `create_driver_settlement_atomic` (`20261215000002:658`) como WebApp `/tickets` (`tickets.ts:215-242`) filtran por **`created_at`**.
- **Decisión recomendada:** Mantener **`created_at`** para garantizar **100% de consistencia numérica y de conteo** entre Android Historial, Android Balance (`get_driver_cash_summary`) y WebApp. *(Pendiente de aprobación del usuario si desea conservar este criterio).*

### 3.2 Reglas de Zona Horaria (`America/La_Paz`, `UTC-4` fijo sin DST)
- **Hoy:** `[YYYY-MM-DD 00:00:00 -04:00, día siguiente 00:00:00 -04:00)` (`>= start && < end`).
- **Esta semana (Semana operativa MotoJAT — `getJatOperationalWeek`):** Lunes `00:00:00 -04:00` a Domingo `00:00:00 -04:00` exclusivo (equivale a Lunes→Sábado inclusivo; si hoy es domingo, toma la semana Lunes→Sábado anterior).
- **Este mes:** `[día 1 del mes 00:00:00 -04:00, día 1 del mes siguiente 00:00:00 -04:00)` (maneja automáticamente meses de 28/29/30/31 días y cambios de año Dic→Ene).
- **Rango personalizado (`startDate..endDate`):** `[startDate 00:00:00 -04:00, (endDate + 1 día) 00:00:00 -04:00)` — inclusivo para el usuario sin errores de `23:59:59.999` ni cruces de mes/año.

### 3.3 Estrategia de Paginación (Historial y Tickets)
- **Paginación por cursor compuesto** `(created_at, id)` ordenado `ORDER BY created_at DESC, id DESC` con tamaño de página `20` (`.limit(20)` + filtro `.or('created_at.lt.$cursorCreatedAt,and(created_at.eq.$cursorCreatedAt,id.lt.$cursorId)')`).
- **Ventajas:** Evita duplicados o saltos si se completa una carrera mientras se pagina; `refresh()` limpia cursor y lista atómicamente con `epoch` anti-stale.

---

## 4. Contratos de Datos, Modelos, Repositorios y Controladores

### 4.1 Contratos Reutilizados (sin modificar SQL/RLS)
- **`public.rides` (`SELECT` vía RLS `rides_select_policy`):** Columnas `id, ride_code, driver_id, status, requester_company, requester_person, pickup_address, destination_address, initial_fare, wait_time_cost, total_fare, payment_method, surcharge_status, surcharge_amount, surcharge_reason, is_settled, settlement_id, created_at, updated_at`.
- **`public.driver_settlements` (`SELECT` vía RLS `driver_settlements_select_policy`):** `id, driver_id, period_start, period_end, cutoff_at, total_rides, gross_amount, driver_base_share, cash_collected, qr_collected, ticket_collected, bonus_amount, discount_amount, discount_reason, final_net_balance, result_type, settlement_status, payment_status, paid_at, rendition_reference, rendition_received_at, created_at`.
- **`public.driver_settlement_items` (`SELECT` vía RLS `driver_settlement_items_select_policy`):** `id, settlement_id, ride_id, fare_amount_snapshot, driver_pct_snapshot, driver_share_snapshot, payment_method_snapshot, ticket_id, is_voided, ride_created_at`.
- **`public.get_driver_cash_summary(p_period, p_only_pending)` (`SECURITY DEFINER`, Staging `85/85`).**
- **Prohibición cumplida:** `corporate_tickets` **NO** se consulta desde Flutter.

### 4.2 Estados Financieros de Tickets (sin `corporate_tickets`)
Cruzando `rides` (`payment_method = 'Ticket'`, `is_settled`, `settlement_id`) con `driver_settlements`:
1. **Pendiente de liquidación:** `is_settled == false`.
2. **Incluido en liquidación (pendiente de pago/rendición):** `is_settled == true` y `settlement_status == 'closed'` con `payment_status IN ('pending_payment', 'pending_rendition')`.
3. **Liquidado y efectivamente pagado:** `is_settled == true` y `settlement_status == 'closed'` con `payment_status IN ('paid', 'rendition_received', 'not_applicable')` (muestra `paid_at` / `rendition_received_at` y referencia `settlement_id` / `rendition_reference`).
4. **Anulado:** Si Central anula un cierre (`void_driver_settlement_atomic`), `rides.is_settled` vuelve a `false` (`Pendiente`) y la cabecera en `driver_settlements` muestra `settlement_status == 'voided'`.
- *Limitación documentada:* `corporate_tickets.status = 'cancelled'` no es legible por `DRIVER` bajo `corporate_tickets_select_policy` actual.

### 4.3 Regla Financiera del Balance (cero cálculos en Dart)
- `DriverCashSummary` mapea directamente el JSONB de `get_driver_cash_summary`: `totalRides`, `grossAmount`, `driverShare80`, `centralShare20`, `cashAmount`, `qrAmount`, `ticketAmount`, `ticketPendingAmount`, `ticketSettledAmount`, `netBalance`, `resultType`, `resultAmount`.
- **Separación visual obligatoria en `DriverBalanceScreen`:**
  - Bloque 1: **Tu participación (80%)** vs **Recibido directo (`Efectivo` + `QR`)**.
  - Bloque 2: **Tickets** (`Pendientes de liquidación` vs `En liquidaciones cerradas / pagadas` usando `driver_settlements`).
  - Bloque 3: **Saldo neto (`result_type`)** (`MotoJAT te paga` / `Debes rendir` / `Conciliado`) e historial de `driver_settlements` con detalle de ítems.
- *Limitación menor detectada en `get_driver_cash_summary`:* `ticket_settled_amount` suma todo `is_settled = TRUE` sin separar `pending_payment` vs `paid`; la UI complementa ese detalle desde `driver_settlements` (sin recalcular 80%/20% en Dart).

### 4.4 Capas Flutter Propuestas
- **Historial (`features/history/`):** `RideHistoryRepository`, `RideHistoryController`, `DriverHistoryScreen` (`Hoy`/`Esta semana`/`Este mes`/`Personalizado` + scroll infinito + tap a `/rides/:rideId`).
- **Tickets (`features/tickets/`):** `DriverTicketsRepository`, `DriverTicketItem` (con estado financiero de 3 niveles + `DriverSettlementRef`), `DriverTicketsController`, `DriverTicketsScreen` (`Pendientes` / `Liquidados`).
- **Balance (`features/balance/`):** `DriverBalanceRepository`, `DriverCashSummary`, `DriverSettlementSummary`, `DriverSettlementItem`, `DriverBalanceController`, `DriverBalanceScreen` + modal detalle de liquidación.

---

## 5. Seguridad, No Duplicidad y Aislamiento RLS (`FASE F`)

- **Solo lectura:** Android no ejecuta RPCs administrativas de liquidación ni inserta/actualiza `driver_settlements` o `corporate_tickets`.
- **Aislamiento garantizado por:** `driver_id` derivado de la sesión autenticada (`authControllerProvider`) + RLS (`rides_select_policy`, `driver_settlements_select_policy`, `driver_settlement_items_select_policy`) + `get_driver_cash_summary` (`SECURITY DEFINER` con `auth.uid()`).
- **Aislamiento en cambio de cuenta:** Todos los controladores observan `(authStatus, driverId)` con `ref.watch(authControllerProvider.select(...))` y limpian caches/cursores en logout o cambio de usuario.
- **Pruebas de aislamiento requeridas:** Verificar con 2 conductores (`DRIVER A` y `DRIVER B`) que ni consultas paginadas ni navegación directa por ID (`/rides/:id_ajeno`, `settlement_id` ajeno) devuelven datos de otro conductor.

---

## 6. Plan de Implementación Propuesto (Etapas 6–9)

| Etapa | Alcance | Archivos Flutter | Contratos Reutilizados | Riesgos / Pruebas |
| :---: | :--- | :--- | :--- | :--- |
| **Etapa 6** | **Historial de Carreras** (y Timeline solo lectura opcional) | `features/history/`, `app/router.dart` (`StatefulShellRoute`), `ride_detail_screen.dart` | `SELECT public.rides` (`status='completed'`), `SELECT ride_timeline` | Paginación por cursor sin duplicados, filtros `America/La_Paz`, `flutter test` + aislamiento |
| **Etapa 7** | **Mis Tickets** | `features/tickets/`, enlace desde `DriverBalanceScreen` | `SELECT public.rides` (`payment_method='Ticket'`), `driver_settlements`, `get_driver_cash_summary` | Separación `Pendiente` / `En liquidación (sin pago)` / `Pagado`, 0 acceso a `corporate_tickets` |
| **Etapa 8** | **Balance del Conductor** | `features/balance/` (`DriverBalanceScreen` + detalle liquidación) | `get_driver_cash_summary`, `driver_settlements`, `driver_settlement_items` | 0 cálculos financieros en Dart, períodos `today`/`week`/`month`/`all` + `only_pending` |
| **Etapa 9** | **E2E Integral Staging** | Suite Staging (`Moto 1` + `Moto 2` + `Operador` + `ADMIN`) | Flujo completo: crear → iniciar → recargo → finalizar → historial → tickets → liquidar en WebApp → verificar Android | Limpieza verificada y aislamiento `DRIVER A` vs `DRIVER B` |

---

## 7. Decisiones Pendientes de Aprobación

1. **Criterio de fecha del Historial:** Confirmar uso de `created_at` (consistente con WebApp y `get_driver_cash_summary`, ya que no existe `completed_at`).
2. **Navegación principal:** Confirmar `NavigationBar` de **3 pestañas** (`Mis Carreras`, `Historial`, `Mi Balance`) con **Mis Tickets** accesible desde `Mi Balance` (`/tickets`).
3. **Limitación `corporate_tickets`:** Confirmar si basta derivar los 3 estados desde `rides` + `driver_settlements` sin tocar SQL, o si en el futuro se autorizará una RPC `SECURITY DEFINER` de solo lectura para incluir `corporate_tickets.status = 'cancelled'`.
