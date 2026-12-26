# FASE 08 — ETAPA 3: PLAN DE IMPLEMENTACIÓN FLUTTER CORPORATE (`apps/jat-driver`)

**Fecha:** 2026-12-26  
**Rama / Baseline:** `staging` @ `e732a2ac94f345bace19b8d49f7a88453fb1ae77`  
**Backend / Staging:** Supabase `sfasatzcowqwrtgsbagh` (`93/93`), Preview `dpl_52oSdgt8HLEUmSQTCVhwRjYzN6p7` (`Ready`, `12/12 E2E PASS`)  
**Modalidad:** Discovery & Plan **READ-ONLY** (sin modificar código ni datos)  
**Dictamen Final:** **`READY FOR IMPLEMENTATION`**

---

## 1. Auditoría Flutter Existente (Reutilización Sin Reconstruir Auth)

- **Componentes reutilizables verificados en `apps/jat-driver/lib/`:**
  - `features/auth/domain/driver_session.dart`: `AppSession` (`DriverSession` | `CorporateSession`), `CorporateProfileInfo`, `CorporateRole` (`primaryAdmin`, `requester`).
  - `features/auth/application/auth_controller.dart`: `AuthStatus.authenticatedCorporate`, restauración de sesión, logout global FASE 05 (`SignOutScope.local` + BFF) y `mustChangePassword`.
  - `app/router.dart`: `GoRouter` con `StatefulShellRoute.indexedStack` (patrón idéntico a `DriverShellScreen` para las 3 pestañas corporativas).
  - `features/corporate/`: `HttpCorporateBffService` (`corporate_bff_service.dart`), `CorporateContextPayload` (`corporate_context.dart`), `PendingInvitationStore`, `CorporateHomeScreen`.
  - `core/theme/` y `core/widgets/`: `AppColors`, `AppTextStyles`, `FareHighlightBox`, `StatusBadge`, `OperationalBanner`, `PrimaryActionButton`.
  - **Pruebas existentes:** `test/features/corporate/corporate_auth_and_navigation_test.dart` (y 16 suites más en `test/`).
- **Regla:** No reconstruir `AuthController`, `SupabaseAuthGateway`, `SecureSessionStorage` ni el módulo `DRIVER`.

---

## 2. Auditoría de Contratos BFF Reales en Staging

Todos los endpoints corporativos usan **Dual Transport** (`Authorization: Bearer <accessToken>`), `requireActiveApiUser`, `assertPasswordChangeNotRequired` y cliente `supabaseUser` (sin `service_role`, `D-039`, `D-053`):

| Endpoint | Método | Request / Params | Response `200` | Errores |
|---|---|---|---|---|
| `/api/company/context` | `GET` | — | `company`, `corporateRole`, `rootCompanyId`, `ticketAllowed`, `contractWarning`, `destinations[]`, `favoriteDrivers[]` (`is_eligible_now`), `favoriteDriversEnabled`, `userProfile` | `401`, `403` |
| `/api/company/rides` | `GET` | `page`, `pageSize` (1–50), `status` (`all\|active\|completed\|cancelled`), `period`, `q` | `rides[]` (`active_quote`, `effective_fare_status`, `active_reservation`, `driver`, `corporate_ticket`), `pagination` | `400`, `401`, `403`, `500` |
| `/api/company/rides` | `POST` | `pickup_address`, `destination_address`, `cargo_description`, `recipient_name`, `observations`, `payment_method` (`Efectivo\|QR\|Ticket`), `destination_id?`, `preferred_driver_id?` | `ride`, `fare_status`, `is_contractual`, `matched_destination_label`, `favorite_assignment` (`assigned`, `reserved`, `movil_number`, `reservation_expires_at`, `reason`) | `400`, `401`, `403` |
| `/api/company/rides/[id]` | `GET` | `id` (UUID) | `ride` (`CorporateRideDetails` completo con `active_quote`, `active_reservation`, `effective_fare_status`, `driver`, `corporate_ticket`) | `401`, `403`, `404` |
| `/api/company/rides/[id]/ticket` | `GET` | `id` (UUID) | `ticket` (`DigitalTicket` sin `settlement_id`, `D-053`) | `401`, `403`, `404` |
| `/api/company/rides/[id]/quote-response` | `POST` | `{ quote_id, decision: "ACCEPT"\|"REJECT", reason? }` | `ride_id`, `quote_id`, `decision`, `fare_status`, `ride_status`, `initial_fare`, `total_fare`, `assigned_on_accept`, `movil_number`, `reservation_outcome` | `400`, `401`, `403`, `404`, `409`, `410` |
| `/api/company/rides/active-sync` | `GET` | `If-None-Match?` (`ETag`) | `304` sin body, o `200` `{ server_time, rides[] }` (`Cache-Control: private, no-store`) | `401`, `403`, `500` |

**Conclusión BFF:** **Cero endpoints nuevos requeridos en backend.** Solo se amplía `CorporateContextPayload.fromJson` en Flutter para parsear las listas `destinations` y `favoriteDrivers` que `GET /api/company/context` ya devuelve.

---

## 3. Experiencia de Usuario y Navegación (`StatefulShellRoute`)

Al autenticarse como `AuthStatus.authenticatedCorporate`, `GoRouter` redirige directamente a **`/company/request`** dentro de `CorporateShellScreen` (3 destinos `NavigationBar`):
1. **`Solicitar` (`/company/request`):** Pantalla inicial por defecto para `PRIMARY_ADMIN` y `REQUESTER`.
2. **`Mis carreras` (`/company/rides` + detalle `/company/rides/:id` + comprobante `/company/rides/:id/ticket`):** Lista activa + historial paginado. *(`PRIMARY_ADMIN` ve toda `rootCompanyId`; `REQUESTER` ve solo sus carreras `D-039`, resuelto en servidor.)*
3. **`Cuenta` (`/company/account`):** Reutiliza la información de `CorporateHomeScreen` (empresa, NIT, rol, estado de convenio Ticket, cerrar sesión global FASE 05).

---

## 4. Flujo de Solicitud y Modelo Abstracto de Ubicación (Preparación Mapas)

- **Modelo abstracto `CorporateLocationPoint` (`domain/corporate_location_point.dart`):**
  `address`, `reference`, `latitude?`, `longitude?`, `placeId?`, `provider?`, `accuracyMeters?`, `origin` (`manual` | `contractual` | `map_future`).
  El formulario trabaja sobre `CorporateLocationPoint` y serializa `pickup_address` / `destination_address` hacia `POST /api/company/rides`, permitiendo enchufar un selector de mapas en una fase futura sin reconstruir el formulario.
- **Flujo del formulario (`CorporateRideRequestScreen`):**
  1. Selector de origen (dirección de empresa o texto manual).
  2. Selector de destino: chips/dropdown de **destinos contractuales** (`destinations[]`) o **destino libre** (fuera de tarifario).
  3. Vista previa de tarifa: si coincide con destino contractual muestra `FareHighlightBox` con `Bs. <base_fare>` (*Tarifa contractual*); si es libre muestra *"Fuera de tarifario — Central cotizará tras la solicitud"*.
  4. Método de pago: `Efectivo`, `QR` y `Ticket` (habilitado solo si `corporateProfile.ticketAllowed == true`, mostrando advertencia si `contractWarning != null`).
  5. Motoquero favorito (`favoriteDriversEnabled == true`): lista desde `favoriteDrivers[]` mostrando claramente `Disponible` vs `No disponible` (`is_eligible_now`); **solo permite seleccionar elegibles** y aclara *"Reserva temporal de 10 min hasta respuesta de cotización"* (nunca la presenta como asignación definitiva).
  6. Confirmación y pantalla/tarjeta de resultado diferenciando: contractual asignada, contractual pendiente, fuera de tarifario con reserva `10 min`, o fuera de tarifario sin reserva (`driver_unavailable`).

---

## 5. Cotizaciones, Favoritos y Sincronización (`CorporateActiveRidesSyncController`)

- **Detalle de carrera (`CorporateRideDetailScreen`):**
  - `pending_confirmation`: banner *"Central está cotizando tu ruta"* + estado de reserva si existe (`reservation_expires_at`).
  - `quoted` (`effective_fare_status == 'quoted'`): `FareHighlightBox` con `Bs. <proposed_fare>`, **tiempo restante** calculado en UI contra `active_quote.expires_at` (al llegar a `00:00`, dispara `syncNow()`), y botones **Aceptar Tarifa** / **Rechazar** (con diálogo de confirmación y motivo opcional).
  - Manejo explícito de errores BFF: `409 QUOTE_ALREADY_RESPONDED` → recarga detalle y muestra aviso; `410 QUOTE_EXPIRED` → marca visualmente vencida y recarga detalle; `401`/`403` sesión revocada → detiene polling y ejecuta flujo de sesión expirada en `AuthController`.
  - Tras aceptar: si `assigned_on_accept == true` muestra `Móvil #<movil_number>` asignado; si `reservation_outcome` es `EXPIRED` o `UNAVAILABLE_AT_ACCEPT` informa *"Tarifa confirmada; Central asignará un motoquero a la brevedad"*.
- **`CorporateActiveRidesSyncController` (`features/corporate/application/`):**
  - Un único `Timer` por sesión (`12s` base + jitter `+0..2s`).
  - Lock `_isSyncInFlight` (cero concurrencia).
  - `WidgetsBindingObserver`: cancela timer en background (`paused`/`inactive`), ejecuta `syncNow()` único al volver a `resumed`.
  - Detención automática cuando `activeRides.isEmpty` (sin carreras no terminales).
  - Refresh inmediato tras `POST /api/company/rides` y `POST .../quote-response`.
  - Backoff exponencial ante errores transitorios (`24s -> 48s -> 60s` máx. + jitter `0..20%`), restableciendo `12s` en `200`/`304`.
  - Uso de `If-None-Match` (`ETag`) para aprovechar `304`.

---

## 6. Arquitectura de Archivos y Plan de Pruebas

- **Nuevos archivos propuestos en `apps/jat-driver/lib/features/corporate/`:**
  - `domain/`: `corporate_location_point.dart`, `corporate_ride_models.dart` (`CorporateDestinationItem`, `CorporateFavoriteDriverItem`, `CorporateRideItem`, `CorporateActiveQuote`, `CorporateActiveReservation`, `CorporateDigitalTicket`), ampliar `corporate_context.dart`.
  - `data/`: ampliar `corporate_bff_service.dart` (`fetchRides`, `fetchActiveSync`, `createRide`, `fetchRideDetail`, `respondToQuote`, `fetchDigitalTicket`).
  - `application/`: `corporate_request_controller.dart`, `corporate_rides_controller.dart`, `corporate_active_rides_sync_controller.dart`.
  - `presentation/`: `corporate_shell_screen.dart`, `corporate_ride_request_screen.dart`, `corporate_rides_list_screen.dart`, `corporate_ride_detail_screen.dart`, `corporate_digital_ticket_screen.dart` (y mantener `corporate_home_screen.dart` como pestaña `Cuenta`).
  - `app/router.dart`: reemplazar ruta única `/company/home` por `StatefulShellRoute.indexedStack` (`/company/request`, `/company/rides`, `/company/account`) + rutas de detalle/comprobante.
- **Pruebas requeridas:**
  - Unitarias/Widget (`flutter test`): parsing de `CorporateContextPayload` (`destinations`, `favoriteDrivers`), `CorporateActiveRidesSyncController` (12s, background pause, detención sin activas, lock anti-concurrencia, backoff `24/48/60s`, corte `401/403`), `CorporateRideRequestScreen` (contractual vs libre, Ticket gating, favoritos elegibles), `CorporateRideDetailScreen` (aceptar/rechazar, `409`/`410`, reserva expirada).
  - Análisis estático y build: `flutter analyze` (`0`), `flutter test`, `flutter build apk --debug` (Staging).
  - Emulador / dispositivo físico contra Staging (`QA-ANDROID-01`..`QA-ANDROID-12`).

---

**Dictamen Final:** **`READY FOR IMPLEMENTATION`**
