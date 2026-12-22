# FASE 03 — BLOQUE 5 — DRIVER OPERATIONS
## Diseño Técnico (`TECHNICAL DESIGN`)

- **Fecha:** `2026-12-18`
- **Estado:** Diseño técnico (`IMPLEMENTATION` aún NO autorizada).
- **Base aprobada:** [DECISIONS.md](DECISIONS.md) (`D-055`, `D-056`, `D-060`, `D-062`, `D-063`), [FASE03_BLOQUE5_DRIVER_OPERATIONS_DISCOVERY_REPORT.md](FASE03_BLOQUE5_DRIVER_OPERATIONS_DISCOVERY_REPORT.md), [FASE03_REMEDIATION_DESIGN.md](FASE03_REMEDIATION_DESIGN.md) (§6 `BLOQUE F`) y BLOQUES 1–4 `CLOSED PASS`.
- **Dictamen final:** **`READY WITH BLOCKERS`** *(las operaciones core `set_driver_availability_atomic`, `update_ride_status_atomic`, `request_ride_surcharge_atomic`, `ride_timeline` SELECT y `driver_settlements*` SELECT son reutilizables sin cambios en backend; existe el prerequisito bloqueante **`BLOQUE F`** —migración `20261215000007_f03_f_driver_support_rpcs.sql` con `check_ride_ticket_eligible` y `get_driver_cash_summary`— para habilitar cierre con `Ticket` y Balance 80/20 en Android sin duplicar reglas en Dart).*

---

## 1. Resumen Ejecutivo

Este documento define el diseño técnico para trasladar a `apps/jat-driver` las capacidades operativas vigentes del rol `DRIVER` en `apps/jat-app`, bajo el principio rector **no duplicar la lógica de negocio**: toda transición de estado, validación de concurrencia, cálculo de tarifas/80-20 y trazabilidad permanece en PostgreSQL/Supabase (`D-060`), mientras Flutter se limita a presentar el estado autorizado y enviar intenciones autenticadas vía Bearer JWT (`D-055`).

---

## 2. Arquitectura Propuesta

Se extiende la arquitectura modular ya validada en `apps/jat-driver` (BLOQUES 1–4):
1. **Backend (`apps/jat-app` — sin cambios en RPCs core; nueva migración `BLOQUE F`):**
   - Reutiliza `set_driver_availability_atomic`, `update_ride_status_atomic`, `request_ride_surcharge_atomic`, `rides` RLS, `ride_timeline` RLS, `driver_settlements` / `driver_settlement_items` RLS y el flujo Central `approveSurcharge`/`rejectSurcharge` + FCM `SURCHARGE_RESOLVED`.
   - Agrega `BLOQUE F`: `check_ride_ticket_eligible(p_ride_id)` y `get_driver_cash_summary(p_period, p_only_pending)`.
2. **Flutter (`apps/jat-driver`):**
   - **`DriverRidesRepository` (`supabase_ride_repository.dart`):** amplía `DriverRideSummary` y agrega invocaciones RPC tipadas (`startRide`, `completeRide`, `requestSurcharge`, `checkTicketEligible`, `fetchRideTimeline`, `setDriverAvailability`).
   - **`DriverRidesController` (`driver_rides_controller.dart`):** coordina acciones operativas, actualiza `AuthController` (estado `available`/`offline` tras `set_driver_availability_atomic`), ejecuta `syncNow()` tras cada RPC y mantiene coherencia con Realtime y FCM.
   - **`DriverBalanceRepository` + `DriverBalanceController` (`lib/features/balance/`):** consulta `get_driver_cash_summary` y `driver_settlements` / `driver_settlement_items` en modo solo lectura.
   - **UI (`DriverHomeScreen`, `RideDetailScreen`, `DriverBalanceScreen`):** replica la experiencia funcional Web del `DRIVER` sin ofertas (`D-056`) ni cálculos locales (`D-060`).

---

## 3. Diagrama de Componentes

```mermaid
flowchart LR
    UI["Flutter UI (DriverHomeScreen, RideDetailScreen, DriverBalanceScreen)"] --> RC["DriverRidesController / DriverBalanceController"]
    RC --> Repo["DriverRidesRepository / DriverBalanceRepository (JWT Bearer)"]
    Repo -->|"SELECT + Realtime (RLS)"| DB["Supabase PostgreSQL (rides, ride_timeline, driver_settlements*)"]
    Repo -->|"RPC SECURITY DEFINER"| RPC_Core["update_ride_status_atomic / request_ride_surcharge_atomic / set_driver_availability_atomic"]
    Repo -->|"RPC BLOQUE F"| RPC_F["check_ride_ticket_eligible / get_driver_cash_summary"]
    Central["WebApp Central (/operations)"] -->|"approveSurcharge / rejectSurcharge"| DB
    DB -->|"postgres_changes + FCM SURCHARGE_RESOLVED"| Sync["BLOQUE 3 FCM + BLOQUE 4 Realtime/Resync"]
    Sync --> RC
```

---

## 4. Flujo Funcional Completo

1. **A. Recepción de carrera asignada:** Central asigna vía `assign_ride_driver_atomic` → FCM `RIDE_ASSIGNED` + Realtime `UPDATE` (`status='assigned'`) → `DriverHomeScreen` lista la carrera y permite abrir `RideDetailScreen`. Sin ofertas ni aceptación/rechazo (`D-056`).
2. **B. Iniciar carrera:** En `RideDetailScreen` (o tarjeta activa), si `status == 'assigned'`, botón **Iniciar Carrera** → `update_ride_status_atomic(rideId, 'ontheway', null, null)`. PostgreSQL valida que no haya otra carrera en `'ontheway'` y registra `'En Camino / En Curso'` en `ride_timeline`.
3. **C. Espera y solicitud de ajuste de tarifa (reutilización exacta WebApp):**
   - Disponible cuando `status == 'ontheway'` y `surcharge_status == null` (`RequestSurchargeForm` integrado en `RideDetailScreen`: monto en Bs. `> 0 && <= 5000` + motivo obligatorio para espera/ruta/peso; **sin** formulario separado de minutos).
   - Llama `request_ride_surcharge_atomic(rideId, amount, reason)` → `surcharge_status = 'pending'`, **`total_fare` no cambia**, inserta `'Sobrecargo Solicitado'` en `ride_timeline`.
   - **Mientras `surcharge_status == 'pending'`:** el botón **Finalizar Carrera** permanece bloqueado en UI y en backend.
   - **Revisión Central (`OPERATOR`+):** `/operations` recibe el evento por Realtime y ejecuta `approveSurcharge` (`total_fare = initial_fare + wait_time_cost + surcharge_amount`, `surcharge_status = 'approved'`) o `rejectSurcharge` (`surcharge_status = 'rejected'`, mantiene tarifa previa), registrando en `ride_timeline` y encolando FCM `SURCHARGE_RESOLVED`.
   - **Reflejo en Android:** Realtime `UPDATE` + FCM `SURCHARGE_RESOLVED` disparan `syncNow()`; Android muestra estado (`Sin solicitud`, `Pendiente`, `Aprobado` o `Rechazado`), la tarifa actualizada y desbloquea la finalización.
4. **D. Finalizar carrera:** En `status == 'ontheway'` y `surcharge_status != 'pending'`, al tocar **Finalizar Carrera**, Flutter consulta `check_ride_ticket_eligible(rideId)` (`BLOQUE F`) y abre diálogo de pago (`Efectivo`, `QR`, y `Ticket` solo si `eligible == true`) → `update_ride_status_atomic(rideId, 'completed', paymentMethod, null)` → `drivers.status` vuelve a `'available'` si no tiene más carreras y la carrera sale de la cola activa.
5. **E. Consultas posteriores:** En `RideDetailScreen`, sección expandible/lista de **Historial (`ride_timeline`)** solo lectura (`SELECT` por `ride_id`); en `DriverBalanceScreen`, resumen 80/20 pendiente (`get_driver_cash_summary`) + liquidaciones históricas (`driver_settlements` / `driver_settlement_items`).

---

## 5. Matriz de Reutilización Web → Android

| Funcionalidad | Implementación Web | API / RPC | Parámetros | Auth | Autorización | Resultado | Reutilización Android |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Disponibilidad** | `drivers.ts:72` | `set_driver_availability_atomic` | `p_status` (`available`\|`offline`) | Bearer | `DRIVER` activo, `!= baja`, `0` activas | `void` / error | **Directa** |
| **Iniciar carrera** | `driver/page.tsx:386`, `rides.ts:294` | `update_ride_status_atomic` | `p_ride_id`, `'ontheway'`, `null`, `null` | Bearer | `DRIVER` dueño, máx `1` `ontheway` | `{success, status}` | **Directa** |
| **Solicitar recargo** | `driver/page.tsx:364`, `rides.ts:332` | `request_ride_surcharge_atomic` | `p_ride_id`, `p_amount`, `p_reason` | Bearer | `DRIVER` dueño, `surcharge_status IS NULL` | `{success, surcharge_status}` | **Directa** |
| **Aprobar/Rechazar recargo** | `operations/page.tsx:308,336`, `rides.ts:369,422` | `rides` UPDATE + `ride_timeline` + flush | `rideId` (Central) | Cookies SSR | `OPERATOR`+ en Central | `surcharge_status` + FCM | **Reutiliza flujo Central intacto** |
| **Elegibilidad Ticket** | `tickets.ts:566` | **`check_ride_ticket_eligible`** (`BLOQUE F`) | `p_ride_id` | Bearer | `DRIVER` dueño o Central | `BOOLEAN` | **Requiere `BLOQUE F`** |
| **Finalizar carrera** | `driver/page.tsx:420`, `rides.ts:294` | `update_ride_status_atomic` | `p_ride_id`, `'completed'`, `p_payment_method`, `null` | Bearer | `DRIVER` dueño, `surcharge_status != 'pending'` | `{success, status}` | **Directa** *(con `Ticket` tras `BLOQUE F`)* |
| **Timeline carrera** | `ride-timeline.ts:14` | `SELECT ride_timeline` | `ride_id` | Bearer | RLS `ride_timeline_select_policy` | Lista cronológica | **Directa (solo lectura)** |
| **Resumen 80/20** | `driver-settlements.ts:517` | **`get_driver_cash_summary`** (`BLOQUE F`) | `p_period`, `p_only_pending` | Bearer | `DRIVER` activo (deriva `driver_id`) | JSONB resumen | **Requiere `BLOQUE F`** |
| **Liquidaciones** | `driver-settlements.ts:663,794` | `SELECT driver_settlements*` | `driver_id` / `settlement_id` | Bearer | RLS `driver_settlements*` | Snapshots + ítems | **Directa (solo lectura)** |

---

## 6. Contratos API / RPC

- **`update_ride_status_atomic(p_ride_id UUID, p_new_status VARCHAR, p_payment_method VARCHAR, p_reason TEXT) -> JSONB`**
- **`request_ride_surcharge_atomic(p_ride_id UUID, p_amount NUMERIC, p_reason TEXT) -> JSONB`**
- **`set_driver_availability_atomic(p_status TEXT) -> VOID`**
- **`SELECT ride_timeline`:** `id, ride_id, status_from, status_to, event_title, event_description, actor_id, created_at` (join opcional `actor:profiles(full_name, role)`), `.eq('ride_id', rideId).order('created_at', ascending: true)`.
- **`SELECT driver_settlements` & `driver_settlement_items`:** solo lectura bajo RLS del `DRIVER` autenticado.
- **`DriverRideSummary` (ampliación en `supabase_ride_repository.dart`):** agregar `initialFare`, `waitTimeCost`, `surchargeReason`, `customerName`, `customerPhone`, `companyName` desde `rides` + joins `customer:customers(full_name, phone), company:companies(business_name)`.

---

## 7. Diseño de `BLOQUE F` (`20261215000007_f03_f_driver_support_rpcs.sql`)

Ambas RPCs son **necesarias** para evitar exponer `company_contracts`/`customers` por RLS y evitar duplicar cálculos financieros en Dart (`D-060`):

1. **`public.check_ride_ticket_eligible(p_ride_id UUID) RETURNS BOOLEAN`:**
   - `SECURITY DEFINER`, `OWNER postgres`, `SET search_path = public, pg_temp`.
   - `REVOKE ALL FROM PUBLIC, anon, service_role`; `GRANT EXECUTE TO authenticated`.
   - Valida `auth.uid() IS NOT NULL`, `is_active_account()`, y que la carrera pertenezca al `DRIVER` autenticado (`d.profile_id = auth.uid()`) o sea Central; rechaza con `42501` en caso contrario.
   - Si `v_ride.company_id IS NOT NULL`, llama `public._resolve_effective_company_contract_internal(v_ride.company_id)` y retorna `COALESCE(ticket_allowed, false)`. Si `v_ride.customer_id IS NOT NULL`, verifica `customers.uses_ticket_contract = true AND is_active IS NOT FALSE`. Retorna solo `BOOLEAN`.
2. **`public.get_driver_cash_summary(p_period TEXT DEFAULT 'today', p_only_pending BOOLEAN DEFAULT FALSE) RETURNS JSONB`:**
   - `SECURITY DEFINER`, `OWNER postgres`, `SET search_path = public, pg_temp`.
   - `REVOKE ALL FROM PUBLIC, anon, service_role`; `GRANT EXECUTE TO authenticated`.
   - Exige `DRIVER` activo (`auth.uid()` + `is_active_account()` + `get_user_role() = 'DRIVER'`), resuelve `v_driver_id` desde `drivers WHERE profile_id = auth.uid()` (nunca acepta `p_driver_id` del cliente).
   - Periodos soportados: `'today'` (zona `America/La_Paz` UTC-4), `'week'`, `'month'`, `'all'`. Si `p_only_pending = true`, filtra `is_settled = false`.
   - Calcula sobre `rides` (`status = 'completed'`) usando exactamente el redondeo de `create_driver_settlement_atomic`:
     - `driver_share_80 = COALESCE(SUM(ROUND(total_fare * 0.80, 2)), 0.00)`
     - `central_share_20 = COALESCE(SUM(total_fare - ROUND(total_fare * 0.80, 2)), 0.00)`
     - Totales `cash_amount`, `qr_amount`, `ticket_amount`, `ticket_pending_amount`, `ticket_settled_amount`, `net_balance = driver_share_80 - cash_amount - qr_amount`, `result_type` (`'motojat_paga' | 'motoquero_rinde' | 'conciliado'`), `result_amount = ABS(net_balance)`.
   - **Nota sobre TypeScript actual:** `driver-settlements.ts:630` usa `gross * 0.80` en vez de `SUM(ROUND(total_fare * 0.80, 2))`; `BLOQUE F` alinea el resumen 1:1 con `create_driver_settlement_atomic` (la eventual migración de la WebApp para consumir `BLOQUE F` queda opcional para no alterar UI Web ahora).

---

## 8. Seguridad y Autorización

- `D-055`: JWT Bearer de Supabase Auth en cada llamada RPC/PostgREST; sin `SUPABASE_SERVICE_ROLE_KEY` en Flutter.
- `D-060`: Prohibido `INSERT`/`UPDATE`/`DELETE` directo en `rides` o `ride_timeline` desde Flutter.
- Todas las RPCs de `DRIVER` rechazan `auth.uid() IS NULL` y `service_role` (`42501`), validan `is_active_account()` y derivan `driver_id` en PostgreSQL.
- `D-062` / `D-063`: Intactos (no se modifica registro de tokens ni `movil_number`).

---

## 9. Manejo de Errores

- Errores de negocio devueltos por RPC (`{success: false, error: "..."}`) se mapean a mensajes claros en UI sin cerrar sesión.
- Errores `42501` / `JWT expired` / cuenta inactiva se delegan a `ErrorMapper` (`SessionRevokedException` / `AccountInactiveException`) para expulsión segura.
- Ante fallo de red en cualquier acción (`startRide`, `requestSurcharge`, `completeRide`), se muestra error recuperable y se ejecuta `syncNow()` para restaurar el estado real del servidor.

---

## 10. Integración con FCM (BLOQUE 3) y Realtime (BLOQUE 4)

- **Central asigna:** FCM `RIDE_ASSIGNED` + Realtime `UPDATE` → `syncNow()` muestra carrera en `DriverHomeScreen`.
- **DRIVER inicia:** `update_ride_status_atomic` → Realtime `UPDATE` + `syncNow()` actualiza UI a `ontheway`.
- **DRIVER solicita recargo:** `request_ride_surcharge_atomic` → Realtime `UPDATE` + `syncNow()` muestra banner `Pendiente` y bloquea finalización.
- **OPERATOR aprueba/rechaza:** Realtime `UPDATE` + FCM `SURCHARGE_RESOLVED` → `syncNow()` actualiza `surcharge_status`, `total_fare` y desbloquea finalización.
- **DRIVER finaliza:** `update_ride_status_atomic` → `syncNow()` retira la carrera de activas y actualiza `DriverBalanceController` si está montado.

---

## 11. Plan de Implementación por Etapas

1. **Etapa 1 — Backend `BLOQUE F` (`apps/jat-app` → Staging):** Crear `20261215000007_f03_f_driver_support_rpcs.sql` + rollback exacto + `test_f03_f_driver_support_rpcs.mjs` (PG17 `DB` + `DB_RB` comparando centavo a centavo contra `create_driver_settlement_atomic`), backup y aplicación controlada en Staging (`85/85`).
2. **Etapa 2 — Flutter Operaciones Core (`apps/jat-driver`):** Ampliar `DriverRideSummary`/`DriverRidesRepository`, agregar acciones (`startRide`, `requestSurcharge`, `completeRide`, `checkTicketEligible`, `setDriverAvailability`, `fetchRideTimeline`) y UI en `DriverHomeScreen` y `RideDetailScreen`.
3. **Etapa 3 — Flutter Balance 80/20 (`apps/jat-driver`):** Implementar `lib/features/balance/` consumiendo `get_driver_cash_summary` y `driver_settlements*`.
4. **Etapa 4 — Validación Integral:** `flutter analyze`, `flutter test`, `assembleDebug` y E2E en vivo en `emulator-5554` contra Staging.

---

## 12. Plan de Pruebas

- **PG17 (`DB` + `DB_RB`):** `check_ride_ticket_eligible` (propia `true/false`, ajena/inactivo/`anon`/`service_role` `42501`); `get_driver_cash_summary` (paridad exacta con `create_driver_settlement_atomic`, periodos `'today'`/`'all'`, `p_only_pending`).
- **Unitarias / Widget (`flutter test`):** bloqueo de finalización con `surcharge_status == 'pending'`, bloqueo de 2.º inicio simultáneo, selector de método de pago (`Ticket` solo si `eligible == true`), mapeo de errores RPC y visualización de timeline/balance sin cálculos locales.
- **E2E Staging (`emulator-5554` + WebApp Central):** Escenario completo de generación de carrera (§13).

---

## 13. Escenario Prioritario: Primera Generación de Carrera (Objetivo Post-Diseño)

- **Ya listo:** Auth móvil (B1), FCM outbox + Flutter (B2–B3), Realtime + resync (B4), RPCs core (`assign_ride_driver_atomic`, `update_ride_status_atomic`, `request_ride_surcharge_atomic`) en Staging (`84/84`).
- **Falta:** `BLOQUE F` en Staging (`85/85`) + implementación Flutter (Etapas 2–3).
- **Datos sintéticos:** Carrera `Efectivo` y/o `Ticket` (`QA-B5-*`) creada desde Central en Staging (`sfasatzcowqwrtgsbagh`), asignada a `Lionel Messi` (`moto1@jat.com`), limpiable por `ride_id` al finalizar.
- **Flujo E2E objetivo (11 pasos):** (1) Crear carrera en Central → (2) Asignar a Móvil `#1` → (3) Verificar FCM en Android → (4) Ver en `DriverHomeScreen` → (5) Abrir `RideDetailScreen` → (6) Iniciar (`assigned` → `ontheway`) → (7) Solicitar recargo (monto + motivo) → (8) Aprobar/rechazar desde `/operations` → (9) Verificar reflejo en Android (`total_fare` + banner + FCM `SURCHARGE_RESOLVED`) → (10) Finalizar (`ontheway` → `completed` con `Efectivo`/`QR`/`Ticket`) → (11) Verificar `ride_timeline`, desaparición de cola activa y actualización de `DriverBalanceScreen`.

---

## 14. Criterios de Aceptación

- `0` lógica de transición o cálculo 80/20 replicado en Dart.
- `check_ride_ticket_eligible` y `get_driver_cash_summary` validados en PG17 (`DB` + `DB_RB`) y Staging (`85/85`).
- `flutter analyze` (`0`), `flutter test` (`100% PASS`), `assembleDebug` (`PASS`) y escenario de 11 pasos E2E (`PASS`) con limpieza verificada en Staging.

---

## 15. Riesgos y Dependencias

- **Dependencia:** `BLOQUE F` en Staging es prerequisito para `'Ticket'` y Balance 80/20.
- **Riesgo de doble toque / latencia en RPC:** deshabilitar botones mientras la acción está en curso (`isActionSubmitting`) y confirmar siempre con `syncNow()`.
- **Decisión pendiente de aprobación (opcional, no bloqueante):** confirmar si se migra también la WebApp (`isRideTicketEligible` y `getDriverCashSummary`) a las RPCs de `BLOQUE F` en este mismo bloque o después del piloto Android.

---

## 16. Dictamen Final

**`READY WITH BLOCKERS`**

- **Reutilizable sin modificaciones:** `set_driver_availability_atomic`, `update_ride_status_atomic`, `request_ride_surcharge_atomic`, `rides` RLS/Realtime, `ride_timeline` SELECT, `driver_settlements*` SELECT, flujo Central `approveSurcharge`/`rejectSurcharge` y BLOQUES 1–4.
- **Requiere cambio en backend + migración Supabase:** `BLOQUE F` (`20261215000007_f03_f_driver_support_rpcs.sql` con `check_ride_ticket_eligible` y `get_driver_cash_summary` + rollback).
- **Exclusivo de Flutter (`apps/jat-driver`):** UI y repositorios/controladores para disponibilidad, iniciar/finalizar carrera, solicitud de recargo (monto + motivo), timeline solo lectura y pantalla de balance 80/20.
