# FASE 03 — BLOQUE 5
## Diagnóstico de Regresión — Disponibilidad del Driver (`ROOT CAUSE IDENTIFIED`)

- **Fecha:** `2026-12-18`
- **Modalidad:** `READ-ONLY` (`0` cambios de código, SQL, datos de Supabase, Firebase o Vercel).
- **Dictamen:** **`ROOT CAUSE IDENTIFIED`**

---

## 1. Causa Raíz Identificada

**Etapa 3 no introdujo una regresión de código sobre Etapa 2.** La causa raíz es que **Etapa 2 no contempló el estado operativo `'busy'` en `drivers.status`**, el cual es asignado automáticamente por PostgreSQL cuando un conductor tiene una carrera activa (`assigned` u `ontheway`):

1. Al asignar la carrera `SJ-2612-000086` a `Moto 2`, `public.assign_ride_driver_atomic` cambió `drivers.status` de `'available'` a **`'busy'`** (`20261215000002_f03_b_rpc_authorization_hardening.sql:126`).
2. Al iniciar la carrera en Etapa 3 (`assigned` → `ontheway`), `drivers.status` permaneció en **`'busy'`**.
3. En `apps/jat-driver`:
   - `DriverAvailabilityState.canToggle` (`driver_availability_controller.dart:38`) evalúa `status == 'available' || status == 'offline'`, por lo que `'busy'` deshabilita el interruptor (`onChanged: null`).
   - `DriverHomeScreen` (`driver_home_screen.dart:145-153`) cae en el `else` final y muestra el texto engañoso **`'Cuenta no habilitada'`** en lugar de `'En carrera / Ocupado (no puedes desconectarte hasta finalizar)'`.
   - `StatusBadge.forDriverStatus('busy')` (`status_badge.dart:100-128`) cae en `default:` y muestra `BUSY` en gris neutro.
4. Adicionalmente, `DriverAvailabilityController.build()` solo lee `driverStatus` desde `authControllerProvider` (`signIn`, `restoreSession`, `tokenRefreshed`). Cuando la carrera termine y PostgreSQL restaure `drivers.status = 'available'`, la UI de disponibilidad no se refrescará automáticamente hasta que se resincronice `drivers.status` desde Supabase.

---

## 2. Evidencia Concreta

### A. Auditoría Diferencial (Etapa 2 vs Etapa 3)
Etapa 3 modificó únicamente `supabase_ride_repository.dart` (`startRide`), `ride_action_controller.dart` (nuevo), `ride_detail_screen.dart` y archivos de prueba. **No modificó** `driver_availability_repository.dart`, `driver_availability_controller.dart`, `auth_controller.dart` ni `driver_home_screen.dart`.

### B. Estado Real de `Moto 2` en Supabase Staging (`sfasatzcowqwrtgsbagh`, lectura directa)
- **`drivers` (`movil_number = 2`):**
  - `id`: `6a6a8792-540b-47a2-b901-1073395f444d`
  - `profile_id`: `29cfee42-0d66-4393-8459-47c3a388e450`
  - `status`: **`"busy"`** (`updated_at: 2026-12-18T19:13:45.927265+00:00`)
- **`profiles` (`29cfee42-...`):**
  - `full_name`: `"Moto 2"`, `role`: `"DRIVER"`, `is_active`: `true`, `must_change_password`: `false`
- **`rides` activa:**
  - `id`: `d013595c-94fc-4482-a05a-dd4350fac5f8`, `ride_code`: `"SJ-2612-000086"`, **`status`: `"ontheway"`**, `fare_status`: `"confirmed"`, `total_fare`: `30`

### C. Interacción con `set_driver_availability_atomic`
En `20261210000002_block1_identity_hardening.sql:61-69`, la RPC verifica `rides.status IN ('assigned', 'ontheway')` y lanza `DRIVER_HAS_ACTIVE_RIDES` (`22023`) si existe al menos una carrera activa. Por diseño de negocio, **un conductor con carrera activa no puede cambiar su disponibilidad a `offline` ni `available` hasta finalizar/liberar la carrera**.

---

## 3. Corrección Recomendada (pendiente de autorización)

1. **`StatusBadge.forDriverStatus` (`status_badge.dart`):** Mapear `'busy'` a un badge semántico explícito (ej. `EN CARRERA` / `OCUPADO` en tono `onTheWay` o `info`, en lugar de `BUSY` gris).
2. **`DriverHomeScreen` (`driver_home_screen.dart`):** Distinguir `'busy'` de `'baja'`/deshabilitado: mostrar **`'Ocupado en carrera activa'`** (no `'Cuenta no habilitada'`), manteniendo el `Switch` bloqueado mientras `status == 'busy'` o existan carreras activas.
3. **Sincronización reactiva de `drivers.status` (`DriverAvailabilityController` / `DriverRidesController`):** Consultar `drivers.status` desde Supabase cuando `DriverRidesController.syncNow()` detecte cambios de carreras (especialmente al pasar de tener carreras activas a `0` carreras activas), actualizando `AuthController.updateDriverStatus(...)` para que el conductor recupere el estado `'available'` y el toggle habilitado sin tener que cerrar y volver a abrir sesión.

### Riesgos de la corrección
- **Riesgo bajo:** Solo afecta lectura de `drivers.status` (`SELECT id, status FROM drivers WHERE profile_id = auth.uid()` ya permitido por RLS) y textos/estilos de estado `'busy'` en UI. Debe mantenerse bloqueado el cambio manual mientras existan carreras activas.
