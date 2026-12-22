# FASE 03 — BLOQUE 5 — ETAPA 2
## Disponibilidad del Conductor (`ETAPA 2 — LOCAL PASS`)

- **Fecha:** `2026-12-18`
- **Alcance ejecutado:** Gestión de disponibilidad (`available` ↔ `offline`) en `apps/jat-driver`.
- **Restricciones cumplidas:** `0` cambios en `apps/jat-app`, `apps/jat-demo`, SQL, migraciones, Supabase Staging/Producción, Firebase, Vercel, y `0` commits/push.
- **Dictamen:** **`ETAPA 2 — LOCAL PASS`**

---

## 1. Contrato Backend Reutilizado

Se verificó el contrato real en `apps/jat-app/supabase/migrations/20261210000002_block1_identity_hardening.sql` (`L21-85`) y `apps/jat-app/lib/services/drivers.ts` (`L72-87`):

- **RPC:** `public.set_driver_availability_atomic(p_status TEXT)` (`SECURITY DEFINER`, `GRANT EXECUTE TO authenticated`).
- **Valores permitidos:** `'available'` | `'offline'`.
- **Retorno:** `JSONB` `{ "success": true, "driver_id": <uuid>, "status": <text> }`.
- **Validaciones en servidor (sin duplicación en Dart):**
  - `42501` (`UNAUTHORIZED` / `DRIVER_ROLE_REQUIRED` / `DRIVER_IS_BAJA`).
  - `22023` (`DRIVER_HAS_ACTIVE_RIDES` si existen carreras `assigned`/`ontheway`, o `INVALID_DRIVER_AVAILABILITY_STATUS`).
  - `P0404` (`DRIVER_PROFILE_NOT_FOUND`).

---

## 2. Arquitectura Implementada y Archivos Modificados

| Capa | Archivo | Responsabilidad |
| :--- | :--- | :--- |
| **Repository** | `lib/features/home/data/driver_availability_repository.dart` | `DriverAvailabilityRepository` + `SupabaseDriverAvailabilityRepository` invocando `_client.rpc('set_driver_availability_atomic', params: {'p_status': status})` y mapeando excepciones `PostgrestException` (`DRIVER_HAS_ACTIVE_RIDES`, `DRIVER_IS_BAJA`, `42501`). |
| **Controller** | `lib/features/home/application/driver_availability_controller.dart` | `DriverAvailabilityController` (`Notifier`) enlazado a `authControllerProvider.select(...)` para cargar estado inicial real del perfil, aislar cuentas en logout/login, bloquear solicitudes concurrentes/duplicadas (`_inFlightRequest`/`isUpdating`) y conservar el estado previo ante fallos. |
| **Auth Sync** | `lib/features/auth/application/auth_controller.dart` | Método `updateDriverStatus(String newStatus)` para mantener sincronizado `DriverProfileInfo.driverStatus` tras confirmación del backend. |
| **Presentation** | `lib/features/home/presentation/driver_home_screen.dart` | Switch de disponibilidad (`Key('driver_availability_switch')`), `StatusBadge.forDriverStatus`, indicador de carga durante la petición y `OperationalBanner` con acción `Reintentar` en caso de error. |
| **Tests** | `test/driver_availability_test.dart` | Cobertura completa de los 10 criterios obligatorios (unitarios + widget). |

---

## 3. Pruebas y Evidencia

- **`flutter analyze`:** `No issues found!`.
- **`flutter test`:** **`42/42 PASS`** (incluyendo los nuevos tests de `driver_availability_test.dart`: estado inicial, `available` → `offline` → `available`, conservación de estado ante error RPC, bloqueo durante carga, prevención de duplicados, aislamiento logout/login y UI `DriverHomeScreen`, sin regresiones en Auth, FCM ni Realtime).
- **`flutter build apk --debug` (Staging `--dart-define`):** **`PASS`** (`assembleDebug` 31.7s).
- **Emulador `emulator-5554` (`adb install -r`):** **`Success`** preservando sesión y datos (`Moto 2`, `#2`, `DISPONIBLE`, `STAGING`, toggle visible y `En vivo` verificado visualmente sin mutar registros remotos en Staging).

---

## 4. Limitaciones Conocidas

- Las pruebas de transición de disponibilidad en esta etapa se validaron en Local (unitarias/widget con repositorio mockeado) y el APK Staging se verificó visualmente en `emulator-5554` sin ejecutar mutaciones sobre `Moto 2` en Supabase Staging (la prueba E2E en vivo de operaciones completas corresponde a la Etapa 8).
