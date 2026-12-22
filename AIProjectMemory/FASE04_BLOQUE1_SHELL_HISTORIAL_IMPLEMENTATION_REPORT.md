# FASE 04 — BLOQUE 1: Shell de Navegación + Etapa 6 (Historial de Carreras)

- **Fecha:** 2026-12-21
- **Baseline Git:** `866dd4c309e4d4977d3e34ccad2eb8c937cf5675` (rama `staging`, sin commits ni push)
- **Entorno validado:** Local + Emulador Android `emulator-5554` (`1080x2400`) conectado a Supabase Staging (`sfasatzcowqwrtgsbagh`)
- **Dictamen:** **PASS**

---

## 1. Arquitectura Implementada

1. **Shell de navegación autenticada (`GoRouter` `StatefulShellRoute.indexedStack`):**
   - `DriverShellScreen` con `NavigationBar` Dark-first (`AppColors.surface`, borde superior `AppColors.border`, indicador `#FDDE12`) y **3 destinos**:
     1. **Inicio (`/home`):** `DriverHomeScreen` (conserva cola activa, disponibilidad, Realtime y resync).
     2. **Historial (`/history`):** `DriverHistoryScreen` (carreras `completed`).
     3. **Balance (`/balance`):** `DriverBalancePlaceholderScreen` (placeholder controlado sin datos económicos simulados; preparatorio para Etapas 7 y 8).
   - `RideDetailScreen` (`/rides/:rideId`) conserva compatibilidad con deep-links FCM y retorna al origen (`context.canPop() ? context.pop() : context.go('/home')`).

2. **Etapa 6 — Historial de carreras (`features/history/`):**
   - **Filtros `America/La_Paz` (`UTC-4` fijo):** `HistoryDateRange` (`Hoy`, `Esta semana` Lun→Dom exclusivo, `Este mes`, `Personalizado`).
   - **Paginación por cursor compuesto:** `RideHistoryCursor(createdAt, id)` ordenado `ORDER BY created_at DESC, id DESC`, tamaño de página `20` (`.limit(21)`).
   - **Aislamiento y seguridad:** `SupabaseRideHistoryRepository` consulta `public.rides` con `.eq('driver_id', driverId)`, `.eq('status', 'completed')`, rango `[startUtcIso, endUtcIso)` sobre `created_at` y únicamente columnas autorizadas para `DRIVER`. No consulta `corporate_tickets`.
   - **Manejo de sesión y errores:** `RideHistoryController` observa `(AuthStatus, driverId)`, limpia estado al cambiar/cerrar sesión, descarta respuestas obsoletas con `_epoch`, y dispara `signOut()` ante `SessionRevokedException` / `AccountInactiveException` (`401`/`42501`).

---

## 2. Archivos Creados y Modificados

- **Creados:**
  - `apps/jat-driver/lib/features/shell/presentation/driver_shell_screen.dart`
  - `apps/jat-driver/lib/features/balance/presentation/driver_balance_placeholder_screen.dart`
  - `apps/jat-driver/lib/features/history/domain/history_date_range.dart`
  - `apps/jat-driver/lib/features/history/domain/ride_history_models.dart`
  - `apps/jat-driver/lib/features/history/data/supabase_ride_history_repository.dart`
  - `apps/jat-driver/lib/features/history/application/ride_history_controller.dart`
  - `apps/jat-driver/lib/features/history/presentation/driver_history_screen.dart`
  - `apps/jat-driver/test/shell_and_history_test.dart`
- **Modificados:**
  - `apps/jat-driver/lib/app/router.dart`
  - `apps/jat-driver/lib/features/rides/presentation/ride_detail_screen.dart`

---

## 3. Contratos y Consultas Utilizadas

- `SELECT id, ride_code, driver_id, status, pickup_address, destination_address, payment_method, initial_fare, wait_time_cost, total_fare, surcharge_status, surcharge_amount, surcharge_reason, created_at, updated_at FROM public.rides WHERE driver_id = :driverId AND status = 'completed' AND created_at >= :startUtc AND created_at < :endUtc ORDER BY created_at DESC, id DESC LIMIT 21` (protegido por RLS `rides_select_policy`).
- Sin cambios de SQL, RLS, RPC, WebApp (`apps/jat-app`) ni `apps/jat-demo`.

---

## 4. Pruebas y Validación Visual

- **`flutter analyze`:** **PASS** (`No issues found!`, `ANALYZE_EXIT=0`).
- **`flutter test`:** **PASS** (`55/55: All tests passed!`, `TEST_EXIT=0`):
  - `48` pruebas de regresión (Auth, Design System, Disponibilidad, Realtime/Resync, FCM, Inicio, Recargos, Finalización).
  - `7` pruebas nuevas en `test/shell_and_history_test.dart` (`HistoryDateRange` `today`/`week`/`month`/`custom`, navegación `Inicio → Historial → Balance → Inicio` conservando estado operativo, lista vacía, error con reintento, paginación por cursor, datos nulos, navegación a detalle y retorno, `signOut` ante sesión expirada).
- **Validación visual en `emulator-5554` (APK Debug Staging con `Moto 2`):**
  - Verificadas pantallas `Inicio` (`#2`, `DISPONIBLE`, `STAGING`, `NavigationBar` 3 pestañas), `Historial` (estado cargando, vacío `Hoy`, lista real `Este mes` con `SJ-2612-000087` `QR` `Bs. 35.00` y `SJ-2612-000086` `EFECTIVO` `Bs. 30.00`), y `Balance` (placeholder controlado sin datos simulados).
  - Ajuste visual aplicado tras inspección: `checkmarkColor: AppColors.primaryForeground` en `ChoiceChip` para contraste sobre fondo `#FDDE12` (revalidado con `55/55` tests).

---

## 5. Limitaciones y Pendientes

- El selector de rango personalizado (`Personalizado`) utiliza `showDateRangePicker` de Material 3 estilizado con el tema Dark-first (validado en lógica de `HistoryDateRange.resolve` y UI; pendiente interacción manual en emulador).
- **Pendiente (no iniciado):** **Etapa 7 (Mis Tickets)**, **Etapa 8 (Balance 80/20)** y **Etapa 9 (E2E Integral)**.
