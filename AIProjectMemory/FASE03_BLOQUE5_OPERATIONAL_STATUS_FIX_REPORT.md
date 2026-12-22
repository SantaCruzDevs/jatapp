# FASE 03 — BLOQUE 5 — PARTE A
## Corrección Complementaria de Estados Operativos (`PASS`)

- **Fecha:** `2026-12-18`
- **Alcance ejecutado:** Corrección de representación UI y resincronización reactiva de `drivers.status` (`available` / `offline` / `busy`) en `apps/jat-driver`.
- **Restricciones cumplidas:** `0` cambios en `apps/jat-app`, `apps/jat-demo`, SQL, migraciones, `set_driver_availability_atomic`, `assign_ride_driver_atomic`, `update_ride_status_atomic`, Supabase Staging/Producción, Firebase o Vercel; `0` commits/push.
- **Dictamen:** **`PASS`**

---

## 1. Semántica Implementada

| Estado DB | Etiqueta Android | Comportamiento UI |
| :--- | :--- | :--- |
| `available` | `DISPONIBLE` | Badge verde (`StatusTone.success`), texto `"Disponible para recibir carreras"`, switch habilitado para pasar a `NO DISPONIBLE`. |
| `offline` | `NO DISPONIBLE` | Badge neutro (`StatusTone.neutral`), texto `"No estás recibiendo carreras"`, switch habilitado para pasar a `DISPONIBLE`. |
| `busy` | `OCUPADO` | Badge `StatusTone.onTheWay`, texto `"Tienes una carrera asignada o en curso"`, switch deshabilitado mientras exista carrera activa; nunca muestra `"Cuenta no habilitada"`. |

---

## 2. Sincronización Reactiva (`drivers.status`)

- `DriverAvailabilityRepository.fetchCurrentStatus(profileId)` consulta `SELECT status FROM public.drivers WHERE profile_id = :profileId` (solo lectura, cubierta por RLS).
- `DriverAvailabilityController.build()` escucha `driverRidesControllerProvider.select((s) => s.lastSyncedAt)` y ejecuta `syncFromBackend()` automáticamente cada vez que cambia la cola de carreras (inicio de carrera, finalización futura, recuperación desde segundo plano o evento Realtime), sin canales Realtime ni polling adicionales y con aislamiento estricto por `_boundDriverId`.

---

## 3. Archivos Modificados y Pruebas

- `lib/core/widgets/status_badge.dart`
- `lib/features/home/data/driver_availability_repository.dart`
- `lib/features/home/application/driver_availability_controller.dart`
- `lib/features/home/presentation/driver_home_screen.dart`
- `test/driver_availability_test.dart`: valida `DISPONIBLE`, `NO DISPONIBLE`, `OCUPADO`, ausencia de `"Cuenta no habilitada"`, bloqueo de switch en `busy`, resincronización `busy` → `available` tras cambio de carreras y aislamiento entre cuentas.
