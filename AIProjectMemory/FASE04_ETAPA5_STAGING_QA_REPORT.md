# FASE 04 — QA STAGING: BLOQUE 5 / ETAPA 5 (FINALIZACIÓN DE CARRERAS)

- **Fecha:** 2026-12-21
- **Baseline Git:** `866dd4c309e4d4977d3e34ccad2eb8c937cf5675` (rama `staging`, sincronizada con `origin/staging`)
- **Entorno:** Supabase Staging (`sfasatzcowqwrtgsbagh.supabase.co`)
- **Alcance:** Validación controlada de `update_ride_status_atomic(..., 'completed', ...)` y `check_ride_ticket_eligible(...)` para los tres métodos de pago (`Efectivo`, `QR`, `Ticket`), reglas de negocio, aislamiento RLS/RPC, idempotencia y limpieza en Staging, más `flutter analyze` y `flutter test` en `apps/jat-driver`.
- **Dictamen:** **PASS**

---

## 1. Preparación y Estado Previo Verificado (READ-ONLY)

- `ACTIVE_RIDES`: `[]` (`0` activas)
- `rides` totales: `3` (`SJ-2612-000087`, `SJ-2612-000086`, `TK-2612-000001` — todas `completed`, preservadas intactas)
- `drivers`: `21` (`21/21` `available`)
- `corporate_tickets`: `0`
- `driver_settlements`: `0`
- `notification_outbox`: `2` filas preexistentes (`8f751c2e-23a0-4e85-8f4c-cf843d6499d5`, `a887451a-62fe-4005-a71b-5c30bdea9dac`)
- `user_device_tokens`: `1` fila activa (`210535ea-6acb-4982-b658-f7d1d8b582f8`)
- `company_contracts`: `0` contratos registrados en Staging; las 3 empresas (`Baneco`, `Bellcos`, `Farmacorp`) y sus 8 `customers` tienen `uses_ticket_contract = false` en `customers` (por lo que una carrera corporativa sin contrato en `company_contracts` es rechazada por `check_ride_ticket_eligible` / `update_ride_status_atomic`).

Actores efímeros creados exclusivamente para QA (sin tokens FCM, eliminados al cierre):
- `OPERATOR` efímero (`qa.etapa5.op.*`)
- `DRIVER A` efímero (`movil_number = 991`)
- `DRIVER B` efímero (`movil_number = 992`)
- `customer` efímero con `uses_ticket_contract = true`, `is_active = true`, `company_id = null` (eliminado al cierre)

---

## 2. Resultados de Casos de Prueba en Staging

| Caso | Escenario | Resultado Observado | Dictamen |
|---|---|---|---|
| **Caso A — Efectivo** | Carrera `SJ-QA5A-7071` asignada (`busy`) → `ontheway` → `check_ride_ticket_eligible = false` → `completed` (`Efectivo`) | `status = 'completed'`, `payment_method = 'Efectivo'`, `drivers.status = 'available'`, `ride_timeline` (`Servicio Completado — Motoquero`), `0` tickets creados | **PASS** |
| **Caso B — QR** | Carrera `SJ-QA5B-7071` asignada → `ontheway` → `completed` (`QR`) | `status = 'completed'`, `payment_method = 'QR'`, `drivers.status = 'available'`, `ride_timeline` (`Servicio Completado — Motoquero`) | **PASS** |
| **Caso C — Ticket** | Carrera `SJ-QA5C-7071` con cliente elegible (`uses_ticket_contract = true`) → `ontheway` → `check_ride_ticket_eligible = true` → `completed` (`Ticket`) | `status = 'completed'`, `payment_method = 'Ticket'`, `ride_code = 'TK-QA5C-7071'`, fila creada en `corporate_tickets` (`amount = 35`, `ticket_code = 'TK-QA5C-7071'`, `status = 'pending'`), `drivers.status = 'available'` | **PASS** |
| **SEC-01 — Aislamiento entre conductores** | `DRIVER B` intenta `check_ride_ticket_eligible` y `update_ride_status_atomic` sobre carrera de `DRIVER A` | Rechazados con `42501` (`la carrera no pertenece al conductor autenticado` / `no está autorizado a modificar esta carrera`) | **PASS** |
| **SEC-02 — Transición inválida (`assigned` → `completed`)** | `DRIVER B` intenta finalizar carrera en estado `assigned` | Rechazada: `El motoquero debe iniciar la carrera ('En Camino') antes de poder finalizarla.` | **PASS** |
| **SEC-03 — Bloqueo por recargo pendiente** | `DRIVER A` solicita recargo (`pending`), intenta completar, luego se resuelve a `rejected` y vuelve a completar | Bloqueada mientras `surcharge_status = 'pending'`; tras resolución completa a `completed` (`Efectivo`) | **PASS** |
| **SEC-04 — Idempotencia / Doble finalización** | Reintento de `update_ride_status_atomic('completed', 'Ticket')` sobre `TK-QA5C-7071` ya completada | Rechazada (`No es posible cambiar de 'COMPLETED' a 'COMPLETED'.`); `corporate_tickets` permanece en `1` fila (sin duplicados) | **PASS** |
| **SEC-05 — DML directo en tablas protegidas** | `DRIVER A` intenta `INSERT` directo en `corporate_tickets` y `driver_settlements` | Rechazados por RLS (`42501: permission denied for table corporate_tickets` y `42501: new row violates row-level security policy for table "driver_settlements"`) | **PASS** |

*Nota adicional observada en Staging:* En una corrida preliminar con `Baneco` (sin filas en `company_contracts`), tanto `check_ride_ticket_eligible` (`false`) como `update_ride_status_atomic(..., 'Ticket')` (`La empresa no cuenta con ningún contrato corporativo registrado.`) bloquearon correctamente el cobro por Ticket.

---

## 3. Verificación Post-Limpieza de Staging

Tras el bloque `finally` de limpieza automática, Staging quedó exactamente en su baseline inicial:
- `activeRides`: `0`
- `totalRides`: `3` (`SJ-2612-000086`, `SJ-2612-000087`, `TK-2612-000001` intactas)
- `driversTotal`: `21`, `driversAvailable`: `21`
- `corporate_tickets`: `0`
- `driver_settlements`: `0`
- `customers`: `8`
- `notification_outbox`: `2` IDs preexistentes preservados (`8f751c2e-23a0-4e85-8f4c-cf843d6499d5`, `a887451a-62fe-4005-a71b-5c30bdea9dac`)
- `user_device_tokens`: `1` token preexistente preservado (`210535ea-6acb-4982-b658-f7d1d8b582f8`)

---

## 4. Validación Local Flutter (`apps/jat-driver`)

- `flutter analyze`: **PASS** (`No issues found!`, `ANALYZE_EXIT=0`)
- `flutter test`: **PASS** (`48/48: All tests passed!`, `TEST_EXIT=0`)

---

## 5. Siguiente Paso Recomendado

Con Etapa 5 validada en Staging (`PASS`), se recomienda iniciar **FASE 04 — BLOQUE 1: Shell de navegación + Etapa 6 (Historial de carreras)** en `apps/jat-driver`, conforme al diseño `AIProjectMemory/FASE03_BLOQUE5_HISTORIAL_TICKETS_BALANCE_DESIGN.md`.
