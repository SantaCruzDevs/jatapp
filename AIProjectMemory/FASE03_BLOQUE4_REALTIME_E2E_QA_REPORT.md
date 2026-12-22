# FASE 03 — BLOQUE 4 — REALTIME Y RESINCRONIZACIÓN FLUTTER
## Reporte de QA E2E Controlado (Supabase Staging + `emulator-5554`)

- **Fecha:** `2026-12-18`
- **Entorno:** Supabase Staging (`sfasatzcowqwrtgsbagh`) + BFF local `:3100` + `emulator-5554` (`bo.motojat.jat_driver`, APK debug Staging)
- **Implementación base:** [FASE03_BLOQUE4_REALTIME_IMPLEMENTATION_REPORT.md](FASE03_BLOQUE4_REALTIME_IMPLEMENTATION_REPORT.md) (`flutter analyze` `0`, `flutter test` `37/37 PASS`, `assembleDebug` `26.4s`)
- **Conductores QA:**
  - **DRIVER A:** Móvil `#1` (`Lionel Messi`, `driver_id = d696443d-81e6-4063-a6e6-8965aca79e74`)
  - **DRIVER B:** Móvil `#2` (`Moto 2`, `driver_id = 6a6a8792-540b-47a2-b901-1073395f444d`)
- **Veredicto final:** **`CLOSED PASS`** (`6/6 PASS`: `QA-01`..`QA-06`)

---

## 1. Matriz de Resultados E2E

| Caso | Descripción | Carrera Sintética | Operación | Resultado | Propagación |
| :--- | :--- | :--- | :--- | :---: | :--- |
| **QA-01** | Asignación en vivo + navegación al detalle | `QA-B4-778159` (`c5962cff-...`) | `assign_ride_driver_atomic` → DRIVER A | **`PASS`** | ~1–2s (`Realtime UPDATE` + `Resync OK: 1`) |
| **QA-02** | Reasignación `A → B` + aislamiento RLS | `QA-B4-778159` (`c5962cff-...`) | `reassign_ride_driver_atomic` `A → B` | **`PASS`** | Aislamiento RLS inmediato (`A=[]`, `B=[1]`); A limpia en `app_resumed` (`RT-F02-02`) |
| **QA-03** | Reasignación offline (`RT-F02-02`) | `QA-B4-778159` (`c5962cff-...`) | Corte Wi-Fi/Data en A + `reassign` `A → B` + reconexión A | **`PASS`** | ~0.7s tras `SUBSCRIBED` (`Resync OK: 0`) |
| **QA-04** | Cancelación en vivo + detalle abierto | `QA-CANC-21383` (`bc0dff31-...`) | `update_ride_status_atomic` (`cancelled`) | **`PASS`** | ~0.6s (`Estado: cancelled` en detalle; `0` activas en home) |
| **QA-05** | Cambio de cuenta (`A` → logout → `B`) | `QA-05A-57717` / `QA-05B-57717` | Logout DRIVER A + Login DRIVER B (`Moto 2`) | **`PASS`** | Canal A removido al instante; B ve solo `QA-05B-57717` |
| **QA-06** | Actualización de estado (`ontheway` → `completed`) | `QA-B4-778159` (`c5962cff-...`) | `update_ride_status_atomic` (`ontheway`, `completed`) | **`PASS`** | ~0.6s por transición; sale de cola activa al completar |

---

## 2. Evidencias Detalladas por Escenario

### `QA-01` — Asignación (`PASS`)
- **Estado inicial/final Staging:** `pending` → `assigned` (`driver_id = d696443d-...`, HTTP `200`).
- **Logs `[JAT-RT]`:**
  - `12-18 12:03:01.212 I/flutter ( 5004): [JAT-RT] Evento Realtime update: ride_id=c5962cff-eddf-480b-a10b-932f5e7dde01, status=assigned`
  - `12-18 12:03:03.152 I/flutter ( 5004): [JAT-RT] Resync (realtime:UPDATE) OK: 1 carreras activas.`
- **Android UI:** `QA01_UI_HAS_ORIGEN=True`, `QA01_UI_HAS_ASSIGNED=True`; al tocar la tarjeta se abrió `RideDetailScreen` (`Detalle de Carrera`, `Estado: assigned`, `Origen: QA Bloque 4 Origen`, `Destino: QA Bloque 4 Destino`).

### `QA-02` — Reasignación (`PASS`)
- **Operación:** `reassign_ride_driver_atomic` (con cuenta `SUPERADMIN` con permiso `rides.reassign`, HTTP `200`).
- **Aislamiento RLS en Staging:** `rlsDriverASees = []`, `rlsDriverBSees = [{"id":"c5962cff-...","driver_id":"6a6a8792-...","status":"assigned"}]`.
- **Android UI (DRIVER A):** Tras `AppLifecycleState.resumed` (`12:05:07.416 Resync (app_resumed) OK: 0 carreras activas`), `QA02_A_UI_HAS_ORIGEN=False`, `QA02_A_UI_SIN_CARRERAS=True`.

### `QA-03` — Reasignación Offline `RT-F02-02` (`PASS`)
- **Operación:** Asignada a A (`12:05:33.644`), desconexión Wi-Fi/Data en emulador (`12:05:37.724 Error en canal Realtime` + `Activando fallback polling cada 45s`), reasignación offline `A → B` (`200`, `B_SEES=[ride]`), reconexión de red en emulador.
- **Logs `[JAT-RT]`:**
  - `12-18 12:05:45.774 I/flutter ( 5004): [JAT-RT] Canal Realtime SUBSCRIBED (driver-rides:d696443d-81e6-4063-a6e6-8965aca79e74).`
  - `12-18 12:05:46.487 I/flutter ( 5004): [JAT-RT] Resync (realtime_subscribed) OK: 0 carreras activas.`
- **Android UI (DRIVER A):** `QA03_A_UI_HAS_ORIGEN=False`, `QA03_A_UI_SIN_CARRERAS=True`.

### `QA-04` — Cancelación (`PASS`)
- **Carrera:** `QA-CANC-21383` (`bc0dff31-1b69-4754-a765-8e23b484167c`), abierta en `RideDetailScreen` antes de cancelar.
- **Operación:** `update_ride_status_atomic(..., 'cancelled', 'QA-04 cancelacion sintetica')` (`200`).
- **Logs `[JAT-RT]`:**
  - `12-18 12:07:12.893 I/flutter ( 5004): [JAT-RT] Evento Realtime update: ride_id=bc0dff31-1b69-4754-a765-8e23b484167c, status=cancelled`
  - `12-18 12:07:13.449 I/flutter ( 5004): [JAT-RT] Resync (realtime:UPDATE) OK: 0 carreras activas.`
- **Android UI:** `QA04_DETAIL_CANCELLED=True` en detalle y `QA04_HOME_SIN_CARRERAS=True` al volver.

### `QA-05` — Cambio de Cuenta (`PASS`)
- **Paso A (DRIVER A):** `QA05_A_SEES_A=True`, `QA05_A_SEES_B=False`.
- **Logout DRIVER A:** `12:27:47.348 [JAT-RT] Sesión no autenticada: limpiando canal Realtime y cola local.` + `12:27:47.359 [JAT-RT] Canal Realtime removido para driverId=d696443d-81e6-4063-a6e6-8965aca79e74.`
- **Login DRIVER B (`Moto 2`):**
  - `13:04:57.327 [JAT-RT] Suscribiendo canal Realtime driver-rides:6a6a8792-540b-47a2-b901-1073395f444d sobre public.rides...`
  - `13:04:57.958 [JAT-RT] Resync (initial) OK: 1 carreras activas.`
  - `13:04:58.614 [JAT-RT] Canal Realtime SUBSCRIBED (driver-rides:6a6a8792-540b-47a2-b901-1073395f444d).`
  - `13:05:45.642 [JAT-FCM] Resultado de navegación: RideDetailScreen montado para ride_id=dfdf70d2-3e82-43d0-98dd-97f30537ec0d.`
- **Android UI (DRIVER B):** `QA05_B_SEES_B=True`, `QA05_B_SEES_A=False`.

### `QA-06` — Actualización de Estado (`PASS`)
- **Operación:** `assigned` → `ontheway` (`200`) → `completed` (`200`) con `RideDetailScreen` abierto.
- **Logs `[JAT-RT]`:**
  - `12-18 12:06:27.351`: `Evento Realtime update ... status=ontheway` → `12:06:28.016`: `Resync OK: 1 carreras activas.` (`QA06_DETAIL_ONTHEWAY=True`).
  - `12-18 12:06:34.984`: `Evento Realtime update ... status=completed` → `12:06:35.557`: `Resync OK: 0 carreras activas.` (`QA06_DETAIL_COMPLETED=True`, `QA06_HOME_SIN_CARRERAS=True`).

---

## 3. Incidencias Menores Observadas (Sin Impacto en BLOQUE 4)

1. `Operador 1` no cuenta con el permiso `rides.reassign` (`403`, `42501`), por lo que las reasignaciones de QA se ejecutaron con la cuenta `SUPERADMIN` autorizada.
2. En **QA-05**, al hacer logout de `Lionel Messi` tras expirar su JWT (`401` en `DELETE /api/mobile/device-tokens`), su token FCM previo quedó activo en Staging y el registro de `Moto 2` en el mismo emulador recibió `403` por protección anti-hijacking (`D-062`), comportamiento esperado del backend sin afectar la sesión ni Realtime.

---

## 4. Limpieza Verificable (`PASS`)

- **Registros sintéticos eliminados:**
  - `rides`: `4` filas sintéticas eliminadas (`QA-B4-778159`, `QA-CANC-21383`, `QA-05A-57717`, `QA-05B-57717`).
  - `ride_timeline`: `11` filas asociadas eliminadas; `0` restantes para IDs QA.
  - `notification_outbox`: `13` filas asociadas eliminadas (`remainingOutboxCount = 0`).
- **Integridad de datos preexistentes:** Carrera preexistente `TK-2612-000001` (`completed`) intacta.
- **Conductores:** Móvil `#1` y Móvil `#2` restaurados en `status = 'available'`.

---

## 5. Cierre de BLOQUE 4

Se cumplen todos los criterios de cierre: `6/6` escenarios E2E **`PASS`**, `0` fugas entre sesiones, `0` canales duplicados, `RT-F02-02` resuelto, `0` regresiones en BLOQUE 3 y Staging limpio. **Estado: `CLOSED PASS`.**
