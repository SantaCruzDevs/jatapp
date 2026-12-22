# FASE 03 — BLOQUE 5 — ETAPA 4
## Solicitud de Recargos (`ETAPA 4 — LOCAL PASS`)

- **Fecha:** `2026-12-18`
- **Alcance ejecutado:** Solicitud de ajuste de tarifa / recargo en `apps/jat-driver` para carreras en estado `ontheway` mediante `public.request_ride_surcharge_atomic`.
- **Restricciones cumplidas:** `0` cambios en `apps/jat-app`, `apps/jat-demo`, SQL, migraciones, Supabase Staging/Producción, Firebase o Vercel; no se modificó la carrera `SJ-2612-000086`; no se implementó `FINALIZAR CARRERA`, pagos, Ticket ni Balance; `0` commits/push.
- **Dictamen:** **`ETAPA 4 — LOCAL PASS`**

---

## 1. Contrato Backend Reutilizado

Verificado en `apps/jat-app/supabase/migrations/20261215000002_f03_b_rpc_authorization_hardening.sql` (`L415-544`) y `apps/jat-app/lib/services/rides.ts` (`L332-364`):

- **RPC:** `public.request_ride_surcharge_atomic(p_ride_id, p_amount, p_reason)`.
- **Validaciones en servidor:** `DRIVER` asignado y activo (`42501`), monto `> 0` y `<= 5000`, motivo no vacío, carrera activa, sin solicitud previa (`surcharge_status IS NULL`), registro atómico en `ride_timeline`.

---

## 2. Implementación en `apps/jat-driver`

- **Repository (`lib/features/rides/data/supabase_ride_repository.dart`):** `DriverRideSummary` amplía `surchargeReason`; `requestSurcharge({rideId, amount, reason})` invoca `request_ride_surcharge_atomic` y valida `success == false` + `PostgrestException`.
- **Controller (`lib/features/rides/application/ride_action_controller.dart`):** `requestSurcharge(...)` comparte `_runAction` con bloqueo anti-duplicados, aislamiento por cuenta y `syncNow(reason: 'surcharge_requested')`.
- **Presentation (`lib/features/rides/presentation/ride_detail_screen.dart`):**
  - Formulario visible únicamente cuando `ride.status == 'ontheway'` y `ride.surchargeStatus == null`.
  - Selector de categoría (`Espera`, `Ruta`, `Peso`), campo monto `Bs.` (`> 0` y `<= 5000`), campo motivo obligatorio, botón `SOLICITAR RECARGO` con loading y `SnackBar` de confirmación.
  - Banners y `StatusBadge.forSurchargeStatus` para estados `pending`, `approved` y `rejected` actualizados vía Realtime/FCM, indicando bloqueo conceptual de cierre mientras exista recargo pendiente.

---

## 3. Pruebas y Evidencia

- **`flutter analyze`:** `No issues found!`.
- **`flutter test`:** **`46/46 PASS`** (incluyendo `test/ride_surcharge_test.dart`: restricción a `ontheway`, categorías `Espera`/`Ruta`/`Peso`, validaciones monto/motivo, error RPC, bloqueo anti-duplicados, estado `pending`, actualización Realtime `approved`/`rejected`, sin botón `FINALIZAR CARRERA`).
- **`flutter build apk --debug` (Staging `--dart-define`) + `adb install -r` en `emulator-5554`:** **`Success`**, conservando sesión (`Moto 2`).
