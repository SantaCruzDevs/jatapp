# FASE 03 — BLOQUE 5 — ETAPA 5
## Finalización de Carrera (`ETAPA 5 — LOCAL PASS`)

- **Fecha:** `2026-12-18`
- **Alcance ejecutado:** Finalización de carrera (`ontheway` → `completed`) en `apps/jat-driver` con selección obligatoria de pago (`Efectivo`, `QR`, `Ticket`), validación de elegibilidad `Ticket` vía `check_ride_ticket_eligible`, bloqueo por recargo `pending`, prevención de doble envío y sincronización de disponibilidad.
- **Restricciones cumplidas:** `0` cambios en `apps/jat-app`, `apps/jat-demo`, SQL, migraciones, RLS, Supabase Staging/Producción, Firebase o Vercel; `SJ-2612-000086` y `Moto 2` intactos; `0` commits/push.
- **Dictamen:** **`ETAPA 5 — LOCAL PASS`** *(no declarada `STAGING PASS` hasta ejecutar la validación funcional remota autorizada)*.

---

## 1. Contratos Backend Verificados (`FASE A`)

1. **`public.update_ride_status_atomic(p_ride_id UUID, p_new_status VARCHAR, p_payment_method VARCHAR DEFAULT NULL, p_reason TEXT DEFAULT NULL)`** (`20261215000002_f03_b_rpc_authorization_hardening.sql:175-410`):
   - Transición `ontheway` → `completed` para `DRIVER` dueño de la carrera (`42501` en caso contrario).
   - Bloquea cierre si `surcharge_status = 'pending'`, `fare_status = 'pending_confirmation'` o `total_fare <= 0`.
   - Realiza segunda validación transaccional de `Ticket` en servidor (contrato corporativo o `customers.uses_ticket_contract`), convierte código `SJ-`/`JAT-`/`TC-`/`OFF-` → `TK-`, inserta en `corporate_tickets`, restaura `drivers.status = 'available'` si no quedan otras carreras `assigned`/`ontheway`, e inserta `'Servicio Completado — Motoquero'` en `ride_timeline`.
2. **`public.check_ride_ticket_eligible(p_ride_id UUID) RETURNS BOOLEAN`** (`20261215000007_f03_f_driver_support_rpcs.sql:17-95`):
   - `STABLE SECURITY DEFINER`, `GRANT EXECUTE TO authenticated`. Valida `DRIVER` dueño de la carrera (`42501` en caso contrario) y devuelve `BOOLEAN`.
   - *Diferencia documentada:* `check_ride_ticket_eligible` devuelve solo `BOOLEAN` (sin texto de motivo); el mensaje detallado en caso de rechazo proviene de `update_ride_status_atomic` al intentar cerrar con `Ticket`.
3. **Métodos de pago y valores internos:** `'Efectivo'`, `'QR'`, `'Ticket'` (cadenas exactas usadas por WebApp `driver/page.tsx:1045-1075` y PostgreSQL).
4. **Tarifas:** `DriverRideSummary` lee `initial_fare`, `wait_time_cost`, `surcharge_amount` y `total_fare` directamente de `public.rides` sin cálculos financieros en Dart.

---

## 2. Diseño e Implementación (`FASE B & C`)

- **Repository (`lib/features/rides/data/supabase_ride_repository.dart`):**
  - `DriverRideSummary` amplía `initialFare` y `waitTimeCost`.
  - `checkTicketEligible({required String rideId})` invoca `check_ride_ticket_eligible`.
  - `completeRide({required String rideId, required String paymentMethod})` invoca `update_ride_status_atomic` con `'completed'`, valida `success == false` y mapea `PostgrestException`.
- **Controller (`lib/features/rides/application/ride_action_controller.dart`):**
  - `checkTicketEligible(rideId)` y `completeRide({rideId, paymentMethod})` con lista blanca `{'Efectivo', 'QR', 'Ticket'}`, bloqueo anti-duplicados `_inFlight` / `isSubmitting`, aislamiento por cuenta y resincronización encadenada de `driverRidesControllerProvider.syncNow('ride_completed')` + `driverAvailabilityControllerProvider.syncFromBackend()`.
- **Presentation (`lib/features/rides/presentation/ride_detail_screen.dart`):**
  - Muestra botón **`FINALIZAR CARRERA`** (`Key('complete_ride_button')`, verde `AppColors.success`) únicamente cuando `status == 'ontheway'` y `surchargeStatus != 'pending'`.
  - Con `surchargeStatus == 'pending'`, oculta `FINALIZAR CARRERA` y muestra el banner `'Cierre bloqueado por recargo pendiente'`.
  - Al pulsar `FINALIZAR CARRERA`, consulta `checkTicketEligible` y abre `_CompleteRideSheet` con resumen, desglose de tarifa, `TOTAL A COBRAR`, selector obligatorio (`Efectivo`, `QR`, `Ticket` deshabilitado si no es elegible), prevención de doble pulsación y cierre solo tras confirmación del backend.

---

## 3. Pruebas y Validación Técnica (`FASE D & E`)

- **Pruebas unitarias/widget (`test/ride_completion_test.dart` + suite completa):**
  - `ontheway` sin recargo pendiente muestra `FINALIZAR CARRERA`.
  - Recargo `pending` bloquea cierre; `approved` y `rejected` permiten finalizar.
  - `Efectivo`, `QR` y `Ticket` (cuando elegible) envían el valor interno exacto; `Ticket` no elegible queda bloqueado.
  - Doble pulsación ejecuta una sola operación; error de backend (`42501` / ajena) conserva `ontheway`; completada no permite repetir cierre; disponibilidad se restaura a `available`.
- **`flutter analyze`:** `No issues found!`.
- **`flutter test`:** **`48/48 PASS`**.
- **`flutter build apk --debug` (Staging `--dart-define`):** **`PASS`** (`38.5s`).
- **`adb install -r` en `emulator-5554`:** **`Success`** (conservando sesión y datos).
- **`git diff --check`:** **`exit code 0`**.

---

## 4. Limitaciones Pendientes y Siguiente Paso

- **Pendiente:** Validación funcional controlada en Supabase Staging (creación/cierre con `Efectivo`/`QR`/`Ticket`, verificación de `drivers.status` y `ride_timeline`, limpieza) y Etapas 6–8 (Timeline solo lectura, Balance 80/20 y E2E integral).
- **Siguiente paso recomendado:** Solicitar autorización expresa para ejecutar la validación funcional en Staging de la Etapa 5 o continuar con la Etapa 6 (Timeline solo lectura).
