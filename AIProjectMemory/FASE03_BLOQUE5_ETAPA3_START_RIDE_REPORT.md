# FASE 03 — BLOQUE 5 — ETAPA 3
## Inicio de Carrera (`assigned` → `ontheway`) (`ETAPA 3 — LOCAL PASS`)

- **Fecha:** `2026-12-18`
- **Alcance ejecutado:** Transición `assigned` → `ontheway` en `apps/jat-driver` mediante `public.update_ride_status_atomic`, preparando la estructura de `RideDetailScreen` para Etapas 4–6 sin implementar todavía `FINALIZAR CARRERA` ni recargos.
- **Restricciones cumplidas:** `0` cambios en `apps/jat-app`, `apps/jat-demo`, SQL, migraciones, Supabase Staging/Producción, Firebase, Vercel, y `0` commits/push.
- **Dictamen:** **`ETAPA 3 — LOCAL PASS`**

---

## 1. Discovery del Ciclo Completo y Contrato RPC

Verificado en `apps/jat-app/supabase/migrations/20261215000002_f03_b_rpc_authorization_hardening.sql` (`L175-315`) y `apps/jat-app/lib/services/rides.ts` (`L294-326`):

- **RPC:** `public.update_ride_status_atomic(p_ride_id, p_new_status, p_payment_method, p_reason)` (`SECURITY DEFINER`, `GRANT EXECUTE TO authenticated`).
- **Ciclo completo para `DRIVER`:**
  - `assigned` → `ontheway` (Etapa 3 actual: `p_new_status = 'ontheway'`, `p_payment_method = null`, `p_reason = null`).
  - `ontheway` → `completed` (Etapa 5 futura: `p_new_status = 'completed'`, `p_payment_method` obligatorio, bloqueado si `surcharge_status = 'pending'`).
  - `assigned` → `completed` bloqueado para `DRIVER`; `cancelled` bloqueado (`42501`); `completed` / `cancelled` son estados finales sin acciones.
- **Validaciones en servidor:** Retorna `JSONB { "success": false, "error": "..." }` ante capacidad excedida (máximo 1 carrera `ontheway`), tarifa pendiente (`pending_confirmation` / `<= 0`) o transición inválida, y lanza `42501` ante falta de autenticación/rol/propiedad.

---

## 2. Arquitectura Implementada

- **Repository (`lib/features/rides/data/supabase_ride_repository.dart`):** `RideDetailRepository.startRide({required String rideId})` invoca `update_ride_status_atomic`, valida `result['success'] == false` y mapea excepciones `PostgrestException`.
- **Controller (`lib/features/rides/application/ride_action_controller.dart`):** `RideActionController` (`NotifierProvider`) con bloqueo anti-duplicados (`_inFlight` / `isSubmitting`), aislamiento por cuenta (`authControllerProvider.select`) y resincronización automática vía `driverRidesControllerProvider.notifier.syncNow(reason: 'ride_started')`.
- **Presentation (`lib/features/rides/presentation/ride_detail_screen.dart`):**
  - `assigned`: muestra `PrimaryActionButton(key: Key('start_ride_button'), label: 'INICIAR CARRERA')` y `OperationalBanner` ante errores.
  - `ontheway`: muestra banner informativo de carrera en curso (preparado para Etapas 4–5, sin botón `FINALIZAR CARRERA`).
  - `completed` / `cancelled`: estado final sin acciones operativas.

---

## 3. Pruebas y Evidencia

- **`flutter analyze`:** `No issues found!`.
- **`flutter test`:** **`44/44 PASS`** (incluyendo `test/ride_start_action_test.dart`: botón `INICIAR CARRERA` en `assigned`, error conservando estado, bloqueo anti-duplicados, transición a `ontheway`, y estado final `completed` sin acciones).
- **`flutter build apk --debug` (Staging `--dart-define`):** **`PASS`** (`assembleDebug` 31.8s).
- **Emulador `emulator-5554` (`adb install -r`):** **`Success`** conservando sesión (`Moto 2`).
