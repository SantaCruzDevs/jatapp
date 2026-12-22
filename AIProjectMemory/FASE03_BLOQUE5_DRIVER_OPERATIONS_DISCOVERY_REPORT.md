# FASE 03 — BLOQUE 5 — DRIVER OPERATIONS
## Discovery & Auditoría Técnica Diferencial (`READ-ONLY`)

- **Fecha:** `2026-12-18`
- **Modalidad:** Exclusivamente lectura y análisis (`0` cambios de código, migraciones, Supabase, Firebase o Vercel).
- **Baseline verificado:** `HEAD` `730145024b192d4bbbfb7b2302a4b662de8b5731` · Supabase Staging (`sfasatzcowqwrtgsbagh`, `84/84` migraciones) · BLOQUES 1–4 `CLOSED PASS`.
- **Dictamen final:** **`READY WITH BLOCKERS`** *(las RPCs operativas centrales `set_driver_availability_atomic`, `update_ride_status_atomic`, `request_ride_surcharge_atomic` y `ride_timeline` RLS ya existen en Staging `84/84`, pero faltan las 2 RPCs de `BLOQUE F` —`check_ride_ticket_eligible` y `get_driver_cash_summary`— en backend/Staging antes de habilitar cierre con `Ticket` y Balance 80/20 en Android sin duplicar lógica en Dart).*

---

## 1. Resumen Ejecutivo

La aplicación Web `apps/jat-app` ya delega las transiciones críticas de carrera y disponibilidad del `DRIVER` a **RPCs transaccionales `SECURITY DEFINER` en PostgreSQL** (`set_driver_availability_atomic`, `update_ride_status_atomic`, `request_ride_surcharge_atomic`), protegidas por `auth.uid()`, `is_active_account()`, verificación de rol `DRIVER` y propiedad de la carrera (`driver_id`), con registro atómico en `ride_timeline`.

Por principio arquitectónico (**no duplicar lógica de negocio en Flutter**, `D-060`), Android (`apps/jat-driver`) puede reutilizar directamente esas RPCs y consultas `SELECT` bajo RLS para:
- Consulta de carreras activas (`assigned`, `ontheway`) — *ya implementado en BLOQUE 4*.
- Cambio de disponibilidad (`available` ↔ `offline`).
- Inicio de carrera (`assigned` → `ontheway`).
- Solicitud de recargo (`request_ride_surcharge_atomic`).
- Lectura de trazabilidad (`ride_timeline`) y liquidaciones históricas (`driver_settlements` / `driver_settlement_items`).

Sin embargo, existen **dos brechas donde la WebApp calcula reglas en TypeScript/cliente** sobre tablas restringidas por RLS para `DRIVER`:
1. **`isRideTicketEligible`** (`lib/services/tickets.ts:566-590`): consulta `company_contracts` / `customers.uses_ticket_contract`, inaccesibles para `DRIVER`.
2. **`getDriverCashSummary`** (`lib/services/driver-settlements.ts:517-658`): calcula en JS el reparto 80/20 (`gross * 0.80`) y balance neto.

Ambas brechas requieren implementar **`BLOQUE F`** en PostgreSQL (`check_ride_ticket_eligible` y `get_driver_cash_summary`), tal como ya está diseñado en [FASE03_REMEDIATION_DESIGN.md](FASE03_REMEDIATION_DESIGN.md) §6 y [FASE03_IMPLEMENTATION_PLAN.md](FASE03_IMPLEMENTATION_PLAN.md) §5.

---

## 2. Documentación Revisada (Brain Boot)

- [DECISIONS.md](DECISIONS.md) (`D-055`, `D-056`, `D-060`, `D-062`, `D-063`)
- [NEXT_SESSION.md](NEXT_SESSION.md), [HANDOFF_PACKET.md](HANDOFF_PACKET.md), [IMPLEMENTATION_INVENTORY.md](IMPLEMENTATION_INVENTORY.md)
- [FASE02B_ANDROID_SECURITY_COMMUNICATION_AUDIT.md](FASE02B_ANDROID_SECURITY_COMMUNICATION_AUDIT.md)
- [FASE03_REMEDIATION_DESIGN.md](FASE03_REMEDIATION_DESIGN.md) (§6 `BLOQUE F`) y [FASE03_IMPLEMENTATION_PLAN.md](FASE03_IMPLEMENTATION_PLAN.md) (§5 `BLOQUE 5`)
- Reportes cerrados de FASE 03 BLOQUES 1–4 (`FASE03_BLOQUE4_REALTIME_E2E_QA_REPORT.md`, `FASE03_BLOQUE3_FCM05_E2E_REPORT.md`)

---

## 3. Funcionalidades DRIVER Existentes en WebApp (`apps/jat-app`)

1. **Consulta de carreras activas (`driver/page.tsx:113-139`):** Filtra `public.rides` por `driver_id` y `status IN ('assigned', 'ontheway')`, ordenado por `created_at ASC`.
2. **Disponibilidad (`drivers.ts:72-87`):** `setDriverAvailability('available' | 'offline')` invoca `set_driver_availability_atomic`.
3. **Inicio de carrera (`driver/page.tsx:386-417`, `rides.ts:294-326`):** `handleStartRide` valida localmente que no exista otra carrera en `'ontheway'` e invoca `update_ride_status_atomic(rideId, 'ontheway', null, null)`.
4. **Finalización de carrera (`driver/page.tsx:420-476`, `rides.ts:294-326`):** Bloquea si `surcharge_status === 'pending'`, evalúa `isRideTicketEligible(ride)` (`Efectivo`, `QR`, o `Ticket` si elegible) e invoca `update_ride_status_atomic(rideId, 'completed', paymentMethod, null)`.
5. **Solicitud de recargo (`driver/page.tsx:364-383`, `rides.ts:332-364`):** Valida `amount > 0` y `reason` no vacío, e invoca `request_ride_surcharge_atomic(rideId, amount, reason)`. Aprobación/rechazo (`approveSurcharge`/`rejectSurcharge`) exclusivos de Central.
6. **Historial y trazabilidad (`ride-timeline.ts:14-35`):** `getRideTimeline(rideId)` consulta `ride_timeline` ordenado por `created_at ASC` (solo lectura para `DRIVER`).
7. **Balance y liquidaciones 80/20 (`driver/balance/page.tsx:102-105`, `driver-settlements.ts:517-658,663-824`):** Muestra resumen pendiente (`getDriverCashSummary` con `onlyPending=true`), liquidaciones (`driver_settlements`) e ítems (`driver_settlement_items`).

---

## 4. Inventario de Endpoints y RPC Reutilizables

| Recurso | Tipo | Estado en Staging (`84/84`) | Consumidor Android |
| :--- | :---: | :---: | :--- |
| `public.rides` (`SELECT` + Realtime) | Tabla RLS | **Disponible** | PostgREST + Realtime (ya en BLOQUE 4) |
| `public.set_driver_availability_atomic(p_status)` | RPC `SECURITY DEFINER` | **Disponible** | `supabase.rpc(...)` con JWT `DRIVER` |
| `public.update_ride_status_atomic(p_ride_id, p_new_status, p_payment_method, p_reason)` | RPC `SECURITY DEFINER` | **Disponible** | `supabase.rpc(...)` con JWT `DRIVER` |
| `public.request_ride_surcharge_atomic(p_ride_id, p_amount, p_reason)` | RPC `SECURITY DEFINER` | **Disponible** | `supabase.rpc(...)` con JWT `DRIVER` |
| `public.ride_timeline` (`SELECT`) | Tabla RLS | **Disponible** | PostgREST `SELECT` filtrado por `ride_id` |
| `public.driver_settlements` / `driver_settlement_items` (`SELECT`) | Tablas RLS | **Disponible** | PostgREST `SELECT` bajo RLS |
| `public.check_ride_ticket_eligible(p_ride_id)` | RPC `SECURITY DEFINER` (`BLOQUE F`) | **Pendiente** | Requerida antes de habilitar método `'Ticket'` |
| `public.get_driver_cash_summary(p_period, p_only_pending)` | RPC `SECURITY DEFINER` (`BLOQUE F`) | **Pendiente** | Requerida antes de habilitar Balance 80/20 |

---

## 5. Matriz de Reutilización Web → Android

| Funcionalidad | Implementación Web | Endpoint/API | RPC | Auth | Autorización | RLS | Estados | Trazabilidad | Reutilización Android |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :---: |
| **Consulta carreras activas** | `driver/page.tsx:113` | PostgREST `/rest/v1/rides` | — | Bearer JWT | `DRIVER` activo + `driver_id` | `rides_select_policy` | `assigned`, `ontheway` | — | **Directa** *(ya en BLOQUE 4)* |
| **Cambiar disponibilidad** | `drivers.ts:72` | PostgREST `/rest/v1/rpc/...` | `set_driver_availability_atomic` | Bearer JWT | `DRIVER` activo (`!= baja`, `0` activas) | Bypass `SECURITY DEFINER` + check `auth.uid()` | `available` ↔ `offline` | `drivers.status` | **Directa** |
| **Iniciar carrera** | `driver/page.tsx:386`, `rides.ts:294` | PostgREST `/rest/v1/rpc/...` | `update_ride_status_atomic` | Bearer JWT | `DRIVER` dueño; máx. `1` `ontheway` | Check `auth.uid()` + `driver_id` | `assigned` → `ontheway` | `ride_timeline` automático | **Directa** |
| **Finalizar carrera (`Efectivo`/`QR`)** | `driver/page.tsx:420`, `rides.ts:294` | PostgREST `/rest/v1/rpc/...` | `update_ride_status_atomic` | Bearer JWT | `DRIVER` dueño; `surcharge_status != 'pending'` | Check `auth.uid()` + `driver_id` | `ontheway` → `completed` | `ride_timeline` automático | **Directa** |
| **Elegibilidad `Ticket`** | `tickets.ts:566` (`isRideTicketEligible`) | Query cliente Web | **Falta `check_ride_ticket_eligible`** | Bearer JWT | `DRIVER` dueño (en `BLOQUE F`) | `company_contracts`/`customers` bloqueadas a `DRIVER` | `assigned`/`ontheway` | — | **No viable hoy** *(requiere `BLOQUE F`)* |
| **Solicitar recargo** | `driver/page.tsx:364`, `rides.ts:332` | PostgREST `/rest/v1/rpc/...` | `request_ride_surcharge_atomic` | Bearer JWT | `DRIVER` dueño; `surcharge_status IS NULL` | Check `auth.uid()` + `driver_id` | `assigned`/`ontheway` | `ride_timeline` automático | **Directa** |
| **Historial (`ride_timeline`)** | `ride-timeline.ts:14` | PostgREST `/rest/v1/ride_timeline` | — | Bearer JWT | `DRIVER` dueño de la carrera | `ride_timeline_select_policy` | Todos | Solo lectura (`D-060`) | **Directa** |
| **Balance 80/20 pendiente** | `driver-settlements.ts:517` | Queries + cálculo JS | **Falta `get_driver_cash_summary`** | Bearer JWT | `DRIVER` activo (en `BLOQUE F`) | Prohíbe cálculo en Dart (`D-060`) | `completed` | — | **No viable hoy** *(requiere `BLOQUE F`)* |
| **Liquidaciones históricas** | `driver-settlements.ts:663,794` | PostgREST `/rest/v1/driver_settlements*` | — | Bearer JWT | `DRIVER` dueño (`driver_id`) | `driver_settlement_items_select_policy` | `completed` | Snapshots inmutables | **Directa** |

---

## 6. Reglas de Negocio Identificadas (Servidor como Fuente de Verdad)

1. **Máximo 1 carrera `ontheway` simultánea:** Validado en `update_ride_status_atomic` (`20261215000002:256`); el `DRIVER` no puede iniciar una segunda carrera mientras tenga otra en curso.
2. **Prohibido salto `assigned → completed` para `DRIVER`:** `update_ride_status_atomic` (`L237`) exige pasar por `ontheway`.
3. **Bloqueo de cierre con recargo pendiente:** Si `surcharge_status = 'pending'`, no puede finalizarse la carrera hasta que Central apruebe o rechace (`L284`).
4. **Recargo único por carrera:** `request_ride_surcharge_atomic` exige `amount > 0`, `reason` no vacío y `surcharge_status IS NULL`.
5. **Disponibilidad (`available`/`offline`):** `set_driver_availability_atomic` impide pasar a `offline` si hay carreras `assigned`/`ontheway` y rechaza `'baja'`.
6. **Reparto 80/20:** En `create_driver_settlement_atomic`, el cálculo oficial aplica redondeo por carrera `SUM(ROUND(total_fare * 0.80, 2))` (`get_driver_cash_summary` en `BLOQUE F` debe replicar exactamente este redondeo).

---

## 7. Restricciones de Seguridad y Autorización

- `D-055`: Todas las llamadas desde `apps/jat-driver` usan Bearer JWT de Supabase Auth; prohibido `SUPABASE_SERVICE_ROLE_KEY` en Flutter.
- `D-056`: Sin ofertas, aceptación ni rechazo de carreras; Central asigna directamente.
- `D-060`: `DRIVER` nunca escribe directamente en `ride_timeline` ni en `rides`; toda mutación pasa por las RPCs atómicas.
- `REVOKE EXECUTE FROM service_role` ya aplicado en `update_ride_status_atomic` y `request_ride_surcharge_atomic` (`42501`).

---

## 8. Brechas Funcionales y Técnicas

1. **Brecha crítica `BLOQUE F` (Backend / SQL):** Faltan `check_ride_ticket_eligible(p_ride_id)` y `get_driver_cash_summary(p_period, p_only_pending)` en `apps/jat-app/supabase/migrations/` y en Supabase Staging.
2. **Campos faltantes en `DriverRideSummary` (`apps/jat-driver`):** Faltan `initialFare`, `waitTimeCost`, `surchargeReason`, `customerName`, `customerPhone` y `companyName` para mostrar en la pantalla operativa/detalle antes de ejecutar acciones.
3. **Sin capa de acciones ni pantalla de Balance en `apps/jat-driver`:** Faltan métodos de escritura en `DriverRidesRepository` (invocando las 3 RPCs existentes), pantalla/componentes de Balance (`features/balance/`) y vista de `ride_timeline`.

---

## 9. Arquitectura Propuesta para Android (`apps/jat-driver`)

- **Principio:** Flutter solo envía intenciones de RPC y renderiza el estado devuelto por Supabase; el estado optimista no sustituye la confirmación de `syncNow()`.
- **Capas:**
  1. `DriverRidesRepository`: amplía `SELECT` (join `customers(full_name, phone)` / `companies(business_name)` y campos de tarifa/recargo) y encapsula `rpc('set_driver_availability_atomic')`, `rpc('update_ride_status_atomic')`, `rpc('request_ride_surcharge_atomic')`, `rpc('check_ride_ticket_eligible')` y `SELECT` en `ride_timeline`.
  2. `DriverBalanceRepository` (`features/balance/`): consume `rpc('get_driver_cash_summary')` + `SELECT` en `driver_settlements` / `driver_settlement_items`.
  3. UI operativa en `DriverHomeScreen` (toggle `available`/`offline` + acceso a Balance) y `RideDetailScreen` (iniciar carrera, solicitar recargo, finalizar con `Efectivo`/`QR`/`Ticket` según `check_ride_ticket_eligible`, y timeline solo lectura).

---

## 10. Dependencias y Riesgos

- **Dependencia bloqueante:** Implementar y aplicar en Staging `BLOQUE F` (`20261215000007_f03_f_driver_support_rpcs.sql` + rollback + tests PG17) antes de habilitar `'Ticket'` y Balance 80/20 en Android.
- **Riesgo de divergencia Web vs SQL:** Verificar con pruebas PG17 que `get_driver_cash_summary` coincida centavo a centavo con `create_driver_settlement_atomic`.

---

## 11. Recomendación de Implementación por Etapas

1. **Etapa 1 (Backend `BLOQUE F`):** Diseño e implementación de `check_ride_ticket_eligible` y `get_driver_cash_summary` + rollback + suite PG17 + integración controlada en Staging (`85/85`). *(Opcionalmente migrar Web `isRideTicketEligible` y `getDriverCashSummary` para compartir contrato único).*
2. **Etapa 2 (Flutter Operaciones Core):** Disponibilidad (`set_driver_availability_atomic`), inicio/finalización (`update_ride_status_atomic` + `check_ride_ticket_eligible`), recargo (`request_ride_surcharge_atomic`) y `ride_timeline` solo lectura en `apps/jat-driver`.
3. **Etapa 3 (Flutter Balance 80/20):** Módulo `features/balance/` consumiendo `get_driver_cash_summary` y `driver_settlements`.
4. **Etapa 4 (Validación E2E Staging):** Pruebas unitarias, PG17 y E2E en `emulator-5554` con ciclo completo de carrera, recargo, Ticket y balance.

---

## 12. Dictamen Final

**`READY WITH BLOCKERS`**

- **Justificación:** Las operaciones core de carrera (`set_driver_availability_atomic`, `update_ride_status_atomic`, `request_ride_surcharge_atomic`, `ride_timeline` SELECT) ya están endurecidas y activas en Staging (`84/84`) para reutilización directa. Sin embargo, completar el bloque sin duplicar lógica en Flutter (`D-060`) requiere resolver previamente el bloqueador **`BLOQUE F`** en backend/Staging (`check_ride_ticket_eligible` y `get_driver_cash_summary`).
