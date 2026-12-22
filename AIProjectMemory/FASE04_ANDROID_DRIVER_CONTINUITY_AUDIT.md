# FASE 04 — AUDITORÍA DE RECUPERACIÓN Y CONTINUIDAD: ANDROID DRIVER (`apps/jat-driver`)

- **Fecha:** `2026-12-21`
- **Modalidad:** `READ-ONLY` (sin cambios de código, SQL, RLS, Flutter, Staging, Producción ni Git)
- **Baseline Git:** `staging` @ `866dd4c309e4d4977d3e34ccad2eb8c937cf5675` (`origin/staging` sincronizada) · `apps/jat-demo` intacta
- **Estado de `apps/jat-driver/` en Git:** `75` entradas locales (`2` archivos tracked modificados: `auth_controller.dart`, `must_change_password_screen.dart`; `73` archivos/directorios untracked preservados de Fases 01–03)

---

## 1. Estado Actual del Proyecto Flutter

- **SDK y Salud Estática:** Flutter `3.50.3` / Dart `3.14.3`
  - `flutter analyze`: **`ANALYZE_EXIT=0`** (`No issues found!`)
  - `flutter test`: **`TEST_EXIT=0`** (`48/48` pruebas `PASS` en `10` archivos de prueba)
- **Arquitectura implementada (`35` archivos en `lib/`):**
  - `lib/app/` (`app.dart`, `router.dart` con `GoRouter` + `_RouterRefreshNotifier`: `/splash`, `/login`, `/must-change-password`, `/home`, `/rides/:rideId`).
  - `lib/core/` (`env_config.dart`, `app_exception.dart`, `error_mapper.dart`, `supabase_bootstrap.dart`, `secure_session_storage.dart`, `supabase_local_storage.dart`, `theme/` Dark-first, `widgets/` reutilizables).
  - `lib/features/auth/` (`AuthController`, `SupabaseAuthGateway`, `HttpBffAuthService`, `LoginScreen`, `MustChangePasswordScreen`).
  - `lib/features/home/` (`DriverAvailabilityController`, `DriverAvailabilityRepository`, `DriverHomeScreen`).
  - `lib/features/notifications/` (`NotificationController`, `FirebasePushGateway`, `BffDeviceTokenRegistrar`, `PersistentEventDeduplicator`).
  - `lib/features/rides/` (`DriverRidesController`, `RideActionController`, `SupabaseRideRealtimeService`, `SupabaseRideDetailRepository`, `RideDetailScreen`).

---

## 2. Inventario Funcional: Terminadas vs. Parciales vs. Pendientes

### 2.1 Funcionalidades Terminadas (Local + Tests; varias ya validadas en Staging)
- **Autenticación y Sesión (`D-055`):** Login Supabase Auth directo, almacenamiento seguro (`FlutterSecureStorage`), restauración de sesión, verificación de `is_active`, `role == 'DRIVER'`, `driverStatus != 'baja'`, `token_valid_after`, y cambio obligatorio de contraseña vía BFF (`/api/auth/force-password-change` con Bearer JWT). (`AUTH-M01..07` `PASS`).
- **Design System Dark-first (`Bloque 5 — Etapa 1`):** `AppTheme.dark()`, `AppColors`, `AppTextStyles`, `StatusBadge`, `FareHighlightBox`, `OperationalBanner`, `PrimaryActionButton`, `SecondaryActionButton`.
- **FCM Push (`Bloque 3` — `CLOSED PASS`):** Registro/desactivación `/api/mobile/device-tokens`, `FCM-01..05C PASS` en `emulator-5554` (foreground, background, terminated, tap deep-link `/rides/:rideId`, deduplicación persistente).
- **Realtime y Resync (`Bloque 4` — `CLOSED PASS`):** `SupabaseRideRealtimeService` (canal directo `driver-rides:$driverId` con filtro `driver_id=eq.$driverId` + `setAuth`), `DriverRidesController` (coalescing, debounce `300 ms`, `onAppResumed` throttle `2 s`, fallback polling `45 s` solo en foreground sin suscripción), `QA-01..06 PASS` en Staging.
- **Disponibilidad (`Bloque 5 — Etapa 2` + Fix estados):** `available` ↔ `offline` vía `set_driver_availability_atomic`, semántica `busy` = `OCUPADO` sin falsos errores de cuenta deshabilitada (`STAGING PASS`).
- **Operaciones de Carrera (`Bloque 5 — Etapas 3–5`):**
  - Inicio `assigned` → `ontheway` (`update_ride_status_atomic`, `Etapa 3`).
  - Solicitud de recargos `Espera`/`Ruta`/`Peso` (`request_ride_surcharge_atomic`, bloqueo de cierre mientras `pending`, `Etapa 4 STAGING PASS`).
  - Finalización `ontheway` → `completed` (`check_ride_ticket_eligible` + modal `Efectivo`/`QR`/`Ticket` + `update_ride_status_atomic`, `Etapa 5 LOCAL PASS`).

### 2.2 Funcionalidades Parciales / Pendientes
1. **Etapa 5 — QA Staging:** La finalización de carrera (`Efectivo`/`QR`/`Ticket`) tiene `LOCAL PASS` (`48/48`), pero su validación controlada en Staging quedó pendiente.
2. **Etapas 6–9 (`FASE03_BLOQUE5_HISTORIAL_TICKETS_BALANCE_DESIGN.md` — `DESIGN READY FOR APPROVAL`):**
   - **Etapa 6 — Historial de Carreras (`/history`) + Shell de 3 pestañas (`StatefulShellRoute`):** paginación por cursor `(created_at, id)` con filtros `America/La_Paz` y detalle/timeline solo lectura.
   - **Etapa 7 — Mis Tickets (`/tickets`):** separación en 3 estados financieros desde `rides` + `driver_settlements` (sin consultar `corporate_tickets`).
   - **Etapa 8 — Mi Balance (`/balance`):** consumo de `get_driver_cash_summary` (ya desplegada en Staging `85/85`) + historial de `driver_settlements` / `driver_settlement_items` sin cálculos en Dart.
   - **Etapa 9 — E2E Integral Staging** (ciclo completo Android ↔ WebApp Central + aislamiento `DRIVER A` vs `DRIVER B`).
3. **Versionado en Git:** `apps/jat-driver/` aún tiene `73` elementos untracked y `2` modificados sin commit autorizado.

---

## 3. Pendientes de Seguridad (Análisis Crítico)

| Hallazgo | Impacto / Riesgo Actual | Clasificación | Estrategia |
|---|---|---|---|
| **1. `DriverRidesController._executeSync()` no cierra sesión ante `401`/`42501`** (`driver_rides_controller.dart:318-329`) | Si un driver es revocado (`is_active=false` o `token_valid_after`) mientras la app está abierta, muestra error genérico en lugar de cerrar sesión y desconectar Realtime. | **Requisito antes de Producción** *(recomendado incluir pronto)* | Detectar `SessionRevokedException` / `AccountInactiveException` / `401` / `42501` (vía `ErrorMapper.map`) y disparar `authControllerProvider.notifier.signOut()`. |
| **2. `SignOutScope.local` en logout** (`supabase_auth_gateway.dart:201-207`) | Al cerrar sesión en Android, el refresh token no se revoca globalmente en GoTrue si hubiera otra sesión. | **Requisito antes de Producción** | Intentar `signOut(scope: SignOutScope.global)` con fallback a `SignOutScope.local` si falla por red/offline. |
| **3. Coordinación `token_valid_after` en `force-password-change`** (`auth_controller.dart:184-191` + Web BFF) | `restoreSession()` en Flutter reutiliza `currentSession` si no expiró (`iat` viejo). Si el BFF actualiza `token_valid_after`, Flutter se auto-revocaría al instante. | **Requisito antes de Producción** *(bloqueante para activar Cambio 5 diferido en Fase 2A)* | Coordinar `force-password-change` Web + Flutter (`signInWithPassword(newPassword)` o `refreshSession()` forzado en Flutter) en un bloque dedicado. |
| **4. Cierre de canal Realtime tras revocación** | Al cerrar sesión desde `AuthController`, `DriverRidesController._handleAuthState` ya llama `_resetSession()` → `_realtime.disconnect()`. Falta solo el disparo automático del punto #1 ante error `401`/`42501` en runtime. | **Cubierto al resolver #1** | Verificado que `_resetSession()` ejecuta `removeChannel`. |

*Ninguno de los 4 puntos bloquea el desarrollo local de las Etapas 6–8 (Historial, Tickets, Balance), pero **los puntos 1–3 son obligatorios antes de salir a Producción**.*

---

## 4. Dependencias con JATapp Web (`866dd4c`) y Decisiones Vigentes

- **Compatibilidad confirmada:** Los cambios de Fase 1 (`00449f4`, `e07aee7`) y Fase 2A (`866dd4c`) en `apps/jat-app` son **100% compatibles** con `apps/jat-driver`.
- **Contratos respetados:**
  - `D-055` Dual Transport (`Bearer` en `/api/auth/force-password-change` y `/api/mobile/device-tokens`; Supabase Auth/PostgREST/Realtime directo en Flutter).
  - `D-056` Asignación directa Central → Driver (sin ofertas ni aceptación/rechazo, manteniendo arquitectura extensible).
  - `D-060` Seguridad en PostgreSQL (`RLS` + `SECURITY DEFINER`, sin `service_role` ni cálculos financieros en Dart, sin escrituras directas en `ride_timeline`).
  - `D-062` Outbox FCM transaccional · `D-063` `movil_number` único.

---

## 5. Próximo Bloque Recomendado y Criterios de Aceptación

### Recomendación
1. **Paso inmediato (opcional de cierre operativo):** Validar en Staging la **Etapa 5 (Finalización de Carrera)** o aprobar el diseño de [FASE03_BLOQUE5_HISTORIAL_TICKETS_BALANCE_DESIGN.md](file:///d:/Antigravity%20Projects/workspace/JATapp/AIProjectMemory/FASE03_BLOQUE5_HISTORIAL_TICKETS_BALANCE_DESIGN.md) e iniciar el **siguiente bloque de implementación**:
   **`FASE 04 — BLOQUE 1: Shell de Navegación + Etapa 6 (Historial de Carreras)`** (junto con el endurecimiento de auto-`signOut` ante `401`/`42501` en `DriverRidesController` si se autoriza).
2. **Criterios de aceptación para el siguiente bloque:**
   - Aprobación expresa de las 3 decisiones de diseño pendientes (`created_at`, `NavigationBar` de 3 pestañas con `/tickets` desde Balance, y derivación de estados de tickets sin consultar `corporate_tickets`).
   - `flutter analyze` (`0`), `flutter test` (`PASS` con nuevas pruebas de paginación por cursor, filtros `America/La_Paz` y aislamiento), build Staging APK OK y cero regresiones en `Mis Carreras` / Realtime / FCM.
