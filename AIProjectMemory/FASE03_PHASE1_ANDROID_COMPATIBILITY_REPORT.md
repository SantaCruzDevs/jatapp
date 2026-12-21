# FASE 03 — FASE 1: INFORME DE COMPATIBILIDAD E INTEGRACIÓN CON ANDROID DRIVER

- **Fecha:** `2026-12-21`
- **Rama / `HEAD`:** `staging` @ `730145024b192d4bbbfb7b2302a4b662de8b5731`
- **Entorno remoto:** Supabase Staging (`sfasatzcowqwrtgsbagh`) — Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo` intactos
- **Dictamen de Compatibilidad:** **`COMPATIBLE — PASS`** *(sin regresiones ni conflictos de contrato entre Fase 1 Web y `apps/jat-driver`)*

---

## 1. Archivos Inspeccionados

### Android Driver (`apps/jat-driver/`)
- `apps/jat-driver/lib/features/auth/application/auth_controller.dart`
- `apps/jat-driver/lib/features/auth/data/supabase_auth_gateway.dart`
- `apps/jat-driver/lib/features/auth/data/bff_auth_service.dart`
- `apps/jat-driver/lib/features/auth/domain/auth_gateway.dart`
- `apps/jat-driver/lib/features/auth/domain/driver_session.dart`
- `apps/jat-driver/lib/features/auth/presentation/login_screen.dart`
- `apps/jat-driver/lib/features/auth/presentation/must_change_password_screen.dart`
- `apps/jat-driver/lib/features/rides/data/ride_realtime_service.dart` (`SupabaseRideRealtimeService`)
- `apps/jat-driver/lib/features/rides/data/supabase_ride_repository.dart` (`SupabaseRideDetailRepository`)
- `apps/jat-driver/lib/features/rides/application/driver_rides_controller.dart` (`DriverRidesController`)
- `apps/jat-driver/lib/features/rides/application/ride_action_controller.dart`
- `apps/jat-driver/lib/features/rides/presentation/ride_detail_screen.dart`

### WebApp Fase 1 (`apps/jat-app/`)
- `apps/jat-app/app/api/realtime/rides/route.ts`
- `apps/jat-app/app/(dashboard)/driver/page.tsx`
- `apps/jat-app/app/(dashboard)/operations/page.tsx`
- `apps/jat-app/lib/offline/status.ts`

---

## 2. Comparativa de Transportes y Contratos Compartidos (`D-055` / `D-056`)

| Dimensión | Android Driver (`apps/jat-driver`) | WebApp Fase 1 (`apps/jat-app`) | Impacto / Compatibilidad |
|---|---|---|---|
| **Autenticación (`D-055`)** | Directa con Supabase Auth (`signInWithPassword`, `setSession`, `onAuthStateChange`) + `Bearer` JWT hacia BFF solo en `/api/auth/force-password-change` y `/api/mobile/device-tokens`. | Cookies `HttpOnly` + `/api/auth/*` + proxy `/api/supabase/[...path]`. | **Sin impacto:** Fase 1 no modificó `requireActiveApiUser`, `/api/auth/*` ni `/api/mobile/device-tokens`. |
| **Realtime (`public.rides`)** | Conexión WebSocket directa (`SupabaseRideRealtimeService` vía `supabase_flutter`) con `_client.realtime.setAuth(accessToken)`, canal `driver-rides:$driverId` y filtro `driver_id=eq.$driverId`. | Puente SSE exclusivo Web (`GET /api/realtime/rides`) con cookies `HttpOnly` y rotación `240 s`. | **Transportes independientes:** Android no consume `/api/realtime/rides` ni `/api/supabase/realtime/v1/websocket`. |
| **Consultas y RPCs `DRIVER`** | PostgREST directo sobre `rides` (`id, ride_code, driver_id, status, pickup_address, destination_address, ...`) y RPCs `update_ride_status_atomic`, `request_ride_surcharge_atomic`, `check_ride_ticket_eligible`, `set_driver_availability_atomic`. | `driver/page.tsx` corrige `PGRST201` (`company:companies!rides_company_id_fkey`) y `operations/page.tsx` usa polling/SSE Web. | **Sin impacto:** Fase 1 no alteró esquema, RLS ni RPCs de PostgreSQL. |
| **Asignación (`D-056`)** | Solo lectura de asignaciones directas (`assign_ride_driver_atomic`, `reassign_ride_driver_atomic`); sin ofertas ni auto-selección. | `operations/page.tsx` sigue ejecutando el flujo Central → Driver sin cambios de contrato. | **Compatible:** `D-056` preservado íntegramente. |
| **Reconexión y recuperación** | `DriverRidesController`: coalescing, debounce `300 ms`, epoch anti-stale, `onAppResumed` (`throttle 2 s`) y fallback polling `45 s` solo en foreground cuando no está `subscribed`. | `driver/page.tsx` y `operations/page.tsx`: `EventSource` + backoff progresivo + `visibilitychange` + reconciliación única. | **Sin interferencia:** ambos clientes operan de forma aislada sobre sus propios canales. |

---

## 3. Resultados de Pruebas

### 3.1 Fase A — Estática y Suite Flutter (`apps/jat-driver`)
- `flutter analyze` (`Flutter 3.50.3` / `Dart 3.14.3`): **`ANALYZE_EXIT=0`** (`No issues found!`).
- `flutter test`: **`TEST_EXIT=0`** (`48/48` pruebas `PASS`, incluyendo `auth_and_session_test.dart`, `rides_realtime_and_resync_test.dart`, `driver_availability_test.dart`, `ride_completion_test.dart`, `ride_surcharge_test.dart`).
- `emulator-5554`: proceso `bo.motojat.jat_driver` activo (`pid 18784`).

### 3.2 Fase B — Pruebas Funcionales en Supabase Staging (`sfasatzcowqwrtgsbagh`, `task-12889`)
Ejecutadas en vivo contra Supabase Staging (`sfasatzcowqwrtgsbagh`) usando el protocolo directo de Android Driver (Supabase Auth + Realtime WebSocket con filtro `driver_id=eq.<id>` + PostgREST/RPCs) con cuentas efímeras `DRIVER A` (`movil 991`), `DRIVER B` (`movil 992`) y `OPERATOR` (con `rides.reassign` temporal) y carrera sintética aislada (`0` FCM enviados, `0` `/api/notifications/flush`):

| # | Escenario | Resultado | Evidencia observada |
|---|---|---|---|
| 1 | Login de `DRIVER` | **PASS** | `1_LOGIN_DRIVER_A_B=PASS` (`signInWithPassword` para `DRIVER A` y `DRIVER B`). |
| 2 | Conexión directa a Supabase Realtime | **PASS** | `2_DIRECT_REALTIME_SUBSCRIBED=PASS` (canales `driver-rides:<id>` con `driver_id=eq.<id>` en `SUBSCRIBED`). |
| 3 | Asignación de carrera a conductor A (`assign_ride_driver_atomic`) | **PASS** | `eventsA=1`, `eventsB=0`, `activeA=1`, `activeB=0`, `rlsB=HIDDEN`. |
| 4–7 | Reasignación A → B (`reassign_ride_driver_atomic`), recepción en B, desaparición en A y aislamiento | **PASS** | `deltaEventsB=1`, `deltaEventsA=0`, `activeB=1`, `activeA=0`, `rlsA=HIDDEN`. |
| 8 | Interrupción controlada y recuperación de Realtime | **PASS** | `removeChannel` + nueva suscripción `SUBSCRIBED` + resync PostgREST: `8_REALTIME_RECOVERY=PASS resyncActiveB=1`. |
| 9 | Verificación de revocación de sesión (`is_active=false`, `token_valid_after=now()`) | **PASS** | `profIsActive=undefined` (bloqueado por RLS), `rpcRejected=true`, `rpcCode=42501` en `set_driver_availability_atomic`. |

---

## 4. Integridad Final de Staging y Restricciones

- **Limpieza verificada:** `CLEANUP_DONE` en `task-12889` (`notification_outbox`, `ride_timeline`, `rides`, `user_permissions`, `drivers`, `profiles`, `auth.users` efímeros eliminados).
- **Verificación Read-Only posterior:**
  - `STAGING_REF_OK= true` (`sfasatzcowqwrtgsbagh`)
  - `ACTIVE_RIDES= []`
  - `DRIVERS_TOTAL= 21`, `AVAILABLE= 21`
  - `QA_COMPAT_USERS= null`
  - `OUTBOX_COUNT= 2`, `ACTIVE_FCM_COUNT= 1`
- **Problemas encontrados:** Ninguno.
- **Pendientes:** Ninguno para compatibilidad de Fase 1.
- **Sin modificaciones:** `apps/jat-driver`, SQL/RLS/RPC, `.env*`, `apps/jat-demo` y Git (sin `add`, `commit`, `push` ni deploy).
