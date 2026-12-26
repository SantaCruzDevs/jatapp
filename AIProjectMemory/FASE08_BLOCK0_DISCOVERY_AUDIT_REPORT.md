# FASE 08 — BLOQUE 0: DISCOVERY Y AUDITORÍA TÉCNICA DIFERENCIAL
## Ampliación de Android (`apps/jat-driver`) para Acceso Corporativo (`CLIENT_USER`: `PRIMARY_ADMIN` y `REQUESTER`)

**Fecha:** 2026-12-25  
**Rama:** `staging`  
**HEAD / origin/staging:** `e4f4952d50046bfa50e0a1884c054fea30f79b3e` (`0` adelante / `0` atrás)  
**Modalidad de sesión:** READ-ONLY (Discovery y auditoría técnica diferencial; sin cambios de código, SQL, configuración ni despliegues)  
**Dictamen:** `READY FOR DESIGN & TARGETED IMPLEMENTATION PLAN`

---

## 1. Resumen Ejecutivo y Veredicto del Bloque 0

La ampliación de la aplicación Android `apps/jat-driver` para soportar usuarios corporativos (`CLIENT_USER` con rol corporativo `PRIMARY_ADMIN` o `REQUESTER`) bajo un **Login Único** es **técnicamente viable** sin romper el flujo actual de `DRIVER` ni el onboarding de motoqueros de FASE 07B, y respetando íntegramente `D-067` (cuentas independientes entre `DRIVER` y `CLIENT_USER`).

Sin embargo, la auditoría reveló **tres brechas críticas** que deben resolverse en el diseño de FASE 08 antes de implementar:

1. **Bloqueo total en Android para `CLIENT_USER` activo (`CONFIRMADO`):** `SupabaseAuthGateway._validateActiveDriverAccountInternal` rechaza cualquier rol distinto de `'DRIVER'` cuando `is_active == true` (`UnauthorizedRoleException`), y `DriverSession` / `AuthStatus` / `appRouterProvider` asumen exclusivamente una sesión de motoquero (`driverId`, `movilNumber`, `/home`, `/history`, `/balance`, `/tickets`).
2. **Ausencia de Dual Transport (`Bearer`) en toda la capa BFF Corporativa (`CONFIRMADO`):** Todos los endpoints de `apps/jat-app/app/api/company/**` y `apps/jat-app/app/api/companies/**` invocan `requireActiveApiUser(context)` **sin** pasar `request`, y sus servicios (`corporate-rides.ts`, `company-invitations.ts`) usan `createServerClient()` (basado en cookies Web). Hoy **ningún endpoint corporativo acepta `Authorization: Bearer <jwt>`** desde Android.
3. **Ausencia de Realtime/SSE y Push para `CLIENT_USER` (`CONFIRMADO`):** `/api/realtime/rides` restringe `ALLOWED_ROLES` a roles centrales + `DRIVER`, y `CompanyRidesList` en la WebApp no usa SSE ni Supabase Realtime (consulta bajo demanda vía `GET /api/company/rides`).

---

## 2. Baseline Git y Estado del Workspace

- **Rama activa:** `staging` (`CONFIRMADO`).
- **Commit HEAD:** `e4f4952d50046bfa50e0a1884c054fea30f79b3e` (`origin/staging` sincronizado `0/0`) (`CONFIRMADO`).
- **Cambios locales en working tree:** `74` entradas en `git status --short` (incluyendo modificaciones locales preservadas en `apps/jat-driver/lib/core/config/env_config.dart`, `apps/jat-driver/test/core/config/env_config_test.dart`, reportes `FASE07*` e históricos untracked) (`CONFIRMADO`).
- **Integridad de entorno:** No se modificó código, base de datos, Supabase, Firebase, Vercel, Producción (`kttrzfwgccsukwkgogox`) ni `apps/jat-demo` (`CONFIRMADO`).

---

## 3. Auditoría del Flujo Actual de Autenticación y Arranque en Android (`apps/jat-driver`)

Inventario verificado de `apps/jat-driver/lib/`: `57` archivos Dart (`CONFIRMADO`).

### 3.1. Autenticación y Validación de Perfil
- `apps/jat-driver/lib/features/auth/data/supabase_auth_gateway.dart` (`L175-327`) (`CONFIRMADO`):
  - Soporta Email/Password (`signInWithPassword`) y Google OAuth PKCE (`signInWithGoogle`), además de `restoreSession` y `reauthenticateAfterPasswordChange`.
  - `_validateActiveDriverAccountInternal` consulta `profiles` (`id, full_name, phone, role, is_active, must_change_password, token_valid_after`):
    - Si `is_active == false` -> lanza `AccountInactiveException`, que `validateSessionForSignIn` captura y convierte en `OnboardingCandidateException` para redirigir a `/onboarding` (FASE 07B).
    - Si `role != 'DRIVER'` -> ejecuta `_safeLocalSignOut()` y lanza `UnauthorizedRoleException`.
    - Inmediatamente después consulta la tabla `drivers` por `profile_id` (`DriverProfileMissingException` si no existe).
- `apps/jat-driver/lib/features/auth/domain/driver_session.dart` (`L1-120`) (`CONFIRMADO`):
  - `DriverSession` exige `DriverProfileInfo` (`driverId`, `movilNumber`, `driverStatus`).
  - `AuthStatus` solo contempla: `initial`, `loading`, `authenticated`, `mustChangePassword`, `onboarding`, `unauthenticated`.
- `apps/jat-driver/lib/app/router.dart` (`L1-100`) (`CONFIRMADO`):
  - `AuthStatus.authenticated` enruta exclusivamente al shell `DriverShellScreen` (`StatefulShellRoute`: `/home`, `/history`, `/balance`, `/tickets`, `/rides/:id`).

### 3.2. Qué puede reutilizarse directamente
- `LoginScreen` (Email/Password + Botón Google OAuth PKCE) (`CONFIRMADO`).
- `AuthController` (flujo de `restoreSession`, `signIn`, `signInWithGoogle`, manejo de `mustChangePassword` y logout global vía `BffAuthService` de FASE 05) (`CONFIRMADO`).
- `NotificationController` y `BffDeviceTokenRegistrar` (`POST/DELETE /api/mobile/device-tokens`) en su capa base de ciclo de vida del token FCM (`OBSERVACIÓN`: requiere desacoplar el tipo `DriverSession` y los eventos `DriverPushSignal` si se habilitan notificaciones para corporativos).

---

## 4. Reglas de Clasificación Multi-Perfil (Login Único + `D-067`)

De acuerdo con `DECISIONS.md` (`D-067`: cuentas `DRIVER` y `CLIENT_USER` estrictamente independientes en MVP) y la arquitectura verificada (`CONFIRMADO`):

| `profiles.role` | `profiles.is_active` | Condición adicional | Destino / Comportamiento en Android |
|---|---|---|---|
| `'DRIVER'` | `true` | Registro válido en `drivers` (no `baja`) | Shell `DRIVER` actual (`/home`, `/history`, `/balance`, `/tickets`) |
| `'CLIENT_USER'` | `false` | Sin baja administrativa bloqueante | Onboarding de motoquero (`/onboarding`, FASE 07B) |
| `'CLIENT_USER'` | `true` | Vínculo activo en `company_users` (`is_active = true`) y `corporate_role IN ('PRIMARY_ADMIN', 'REQUESTER')` con `companies.status = 'active'` | **Nuevo Shell Corporativo** (`/company/home` / `/company/rides/new` / `/company/rides`) |
| `'CLIENT_USER'` | `true` | Sin vínculo activo en `company_users`, `corporate_role == 'LEGACY_SHARED'` (`D-047`) o empresa inactiva | Rechazar acceso (`_safeLocalSignOut()`) con mensaje claro de cuenta no habilitada para portal corporativo |
| `'SUPERADMIN'`, `'ADMIN'`, `'SUPERVISOR'`, `'OPERATOR'` | cualquiera | — | Rechazar acceso (`_safeLocalSignOut()` + `UnauthorizedRoleException`) |

**Garantía `D-067` (`CONFIRMADO`):** Como `profiles.role` es único por usuario y el backend nunca mezcla roles operativos de motoquero y cliente en un mismo `profile_id`, la bifurcación post-login mantiene aislamiento total entre ambos perfiles.

---

## 5. Auditoría de Funcionalidad Corporativa en WebApp (`apps/jat-app`)

Todas las vistas corporativas web residen bajo `apps/jat-app/app/(company)/` (`CONFIRMADO`):

1. `app/(company)/company/account/page.tsx` (`CONFIRMADO`):
   - Disponible para `PRIMARY_ADMIN` y `REQUESTER` (rechaza `LEGACY_SHARED`).
   - Muestra datos de la empresa (`trade_name`, `business_name`, `NIT`, `status`), resolución contractual (`resolve_effective_company_contract`), habilitación de modalidad `Ticket` y accesos rápidos según rol.
2. `app/(company)/company/rides/new/page.tsx` + `components/corporate/CorporateRideRequestForm.tsx` (`CONFIRMADO`):
   - Consume `getCorporatePortalContext(user.id)` para cargar: `company`, `contractResolution`, `ticketAllowed`, `contacts`, `destinations` (`resolve_effective_company_destinations`), `favoriteDrivers` (`company_favorite_drivers`, si `favorite_drivers_enabled`).
   - Envía `POST /api/company/rides` con: `destination_id` (opcional si es ruta personalizada), `pickup_address`, `destination_address`, `cargo_type`, `cargo_description`, `recipient_name`, `observations`, `preferred_driver_id`, `payment_method` (`Efectivo` | `QR` | `Ticket`).
   - Nota de negocio: si es ruta contractual, el backend fija tarifa confirmada (`confirmed`); si es ruta personalizada, registra `fare_status = 'pending_confirmation'` para cotización por Central (`CONFIRMADO`).
3. `app/(company)/company/rides/page.tsx` + `components/corporate/CompanyRidesList.tsx` (`CONFIRMADO`):
   - Lista paginada (`GET /api/company/rides`) con filtros: `status` (`all`/`active`/`completed`/`cancelled`), rango de fechas en zona horaria La Paz (`resolveLaPazDateRange`), y búsqueda (`q`).
   - **No tiene suscripción Realtime ni SSE:** actualiza mediante carga inicial SSR y botón/filtros que llaman `fetch('/api/company/rides?...')` (`CONFIRMADO`).
4. `app/(company)/company/rides/[id]/ticket/page.tsx` (`CONFIRMADO`):
   - Usa `getCorporateRideDigitalTicket(id, rootCompanyId, company)`, consultando `rides` + `corporate_tickets_requester_v` (excluye `settlement_id` por `D-053`).
5. `app/(company)/company/users/page.tsx` (`CONFIRMADO`):
   - Exclusivo `PRIMARY_ADMIN` (`D-046` / `D-047`). Gestiona miembros, permisos de sucursal e invitaciones (72h TTL).
6. `app/(company)/company/tickets/page.tsx` y `app/(company)/company/reports/page.tsx` (`CONFIRMADO`):
   - Exclusivos `PRIMARY_ADMIN` (`D-048`). `tickets` muestra estado de convenio de tickets ("Próximamente" para gestión avanzada); `reports` está bloqueado por defecto salvo que `company.reports_enabled = true`.

---

## 6. Diferencias Críticas entre `PRIMARY_ADMIN` y `REQUESTER`

| Capacidad / Regla | `PRIMARY_ADMIN` | `REQUESTER` | Fuente / Decisión |
|---|---|---|---|
| Solicitar carrera (`POST /api/company/rides`) | Sí (empresa matriz o sucursal según vínculo) | Sí (limitado a matriz o sucursales activas en `company_user_branches`) | `create_corporate_ride_atomic`, `D-039` (`CONFIRMADO`) |
| Ver carreras (`GET /api/company/rides`) | Todas las carreras de su `root_company_id_snapshot` (según RLS) | Solo sus carreras / alcance permitido por RLS (`customer_id` / sucursales activas) | `D-039` (`CONFIRMADO` en SQL/diseño; ver §13.7 sobre verificación en Staging) |
| Ver comprobante digital y monto de ticket | Sí (vía `corporate_tickets_requester_v`, sin `settlement_id`) | Sí en sus carreras (vía `corporate_tickets_requester_v`, sin `settlement_id`) | `D-053` (`CONFIRMADO`) |
| Gestión de usuarios e invitaciones (`/company/users`, `/api/company/invitations*`) | Sí | **No** (redirigido / 403) | `D-046`, `D-047` (`CONFIRMADO`) |
| `/company/tickets` y `/company/reports` | Sí (`reports` requiere `reports_enabled`) | **No** | `D-048` (`CONFIRMADO`) |
| Envío de correos de liquidación/estado (`/api/companies/send-*-email`) | Sí | **No** | `D-048` (`CONFIRMADO`) |

---

## 7. Auditoría de BFF Endpoints y Gap Crítico de Dual Transport

### 7.1. Estado actual de autenticación en endpoints corporativos (`CONFIRMADO`)
- `apps/jat-app/lib/auth/require-active-user.ts` soporta Dual Transport (`cookie` Web o `Authorization: Bearer <jwt>` móvil) **únicamente cuando se pasa el segundo parámetro `req?: Request`**.
- Verificación directa en todos los endpoints corporativos:
  - `app/api/company/rides/route.ts` (`L23`, `L190`): llama `requireActiveApiUser('api/company/rides')` **SIN `request`** -> **COOKIE-ONLY**.
  - `app/api/company/invitations/route.ts` (`L17`, `L36`): llama `requireActiveApiUser(...)` **SIN `request`** -> **COOKIE-ONLY**.
  - `app/api/company/invitations/[id]/route.ts` (`L17`): **SIN `request`** -> **COOKIE-ONLY**.
  - `app/api/company/users/[id]/route.ts` (`L18`): **SIN `request`** -> **COOKIE-ONLY**.
  - `app/api/companies/send-liquidation-email/route.ts` (`L9`): **SIN `request`** -> **COOKIE-ONLY**.
  - `app/api/companies/send-statement-email/route.ts` (`L9`): **SIN `request`** -> **COOKIE-ONLY**.

### 7.2. Acoplamiento a cookies en servicios corporativos (`CONFIRMADO`)
- `apps/jat-app/lib/services/corporate-rides.ts` (`getCorporatePortalContext`, `createCorporateRide`, `getCompanyRides`, `getCorporateRideDigitalTicket`) llama internamente a `createServerClient()` (`@/lib/supabase/server`), el cual lee cookies de Next.js y **no** inyecta el `Bearer` token de una petición móvil.
- Para que Android consuma el BFF corporativo con `Authorization: Bearer <jwt>` (sin crear cookies en móvil, cumpliendo FASE 05 / `D-055`), es obligatorio:
  1. Pasar `request` a `requireActiveApiUser(..., request)` en los endpoints habilitados para móvil.
  2. Crear o pasar un `SupabaseClient` autenticado con el Bearer token del usuario (siguiendo el patrón ya probado en `app/api/mobile/device-tokens/route.ts` -> `getUserScopedSupabaseClient(accessToken, transport)`) hacia `corporate-rides.ts` para preservar RLS estricto (`auth.uid()`).
  3. Exponer un endpoint BFF de contexto corporativo (ej. `GET /api/company/context` o similar con Dual Transport) para que Android obtenga `company`, `corporateRole`, `ticketAllowed`, `destinations` y `favoriteDrivers` en una sola llamada autenticada, sin consultar tablas sensibles directamente desde el cliente.

### 7.3. Estado de `GET /api/auth/me` (`CONFIRMADO`)
- `app/api/auth/me/route.ts` (`L1-36`) sí pasa `request` a `requireActiveApiUser('api/auth/me', request, { includeFullProfile: true })`, pero devuelve únicamente `{ authenticated, user: { id, role }, profile }`. No devuelve `corporateRole` ni datos de `company_users`.

---

## 8. Auditoría de Contratos SQL, RPCs y RLS

- `create_corporate_ride_atomic(p_company_id, p_pickup_address, p_destination_address, p_observations, p_cargo_description)` (`20261209000002_block4a_corporate_isolation_and_offline_v20.sql` `L180-330`) (`CONFIRMADO`):
  - Valida `auth.uid()` y `public.is_active_account()` (FASE 05 cutoff + `is_active`).
  - Verifica `companies.status = 'active'` y `company_users.is_active = TRUE`.
  - Rechaza explícitamente `LEGACY_SHARED`.
  - Para `REQUESTER` en sucursal, valida pertenencia activa en `company_user_branches` (`status = 'ACTIVE'`).
  - Registra `root_company_id_snapshot` y `customer_id` del solicitante.
- RPCs de soporte ya existentes en PostgreSQL (`CONFIRMADO`):
  - `resolve_effective_company_contract(p_company_id)`
  - `resolve_effective_company_destinations(p_company_id)`
  - `resolve_effective_corporate_fare(...)`
  - `assign_corporate_favorite_driver_atomic(...)`
- Vista segura `corporate_tickets_requester_v` (`D-053`) (`CONFIRMADO`): expone `id, ride_id, driver_id, amount, ticket_code, status, created_at, updated_at` sin `settlement_id`.

---

## 9. Auditoría de Tiempo Real y Seguimiento de Carreras (Realtime / SSE / FCM)

1. **SSE `/api/realtime/rides` (`CONFIRMADO`):** `apps/jat-app/app/api/realtime/rides/route.ts` (`L10-11`) define `ALLOWED_ROLES = new Set(['SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR', 'DRIVER'])`. Un usuario `CLIENT_USER` recibe rechazo de rol si intenta conectarse.
2. **WebApp `CompanyRidesList` (`CONFIRMADO`):** Tampoco usa SSE ni Supabase Realtime; opera con `GET /api/company/rides` bajo demanda.
3. **FCM (`CONFIRMADO` / `OBSERVACIÓN`):**
   - `POST /api/mobile/device-tokens` (`register_device_token_atomic`) valida usuario activo vía `requireActiveApiUser(..., req)` y `auth.uid()`, sin restricción exclusiva a `DRIVER`.
   - Sin embargo, en `apps/jat-driver`, `NotificationController.syncForAuthenticatedSession(DriverSession)` y `DriverPushSignal` (`rideAssigned`, `rideReassignedAway`, `rideCancelled`, `surchargeResolved`) están tipados exclusivamente para `DRIVER`, y el canal Android se llama `jat_driver_rides_channel` ("Asignaciones de Carreras").
   - El despacho push desde backend para eventos de carreras de clientes (`assigned`, `ontheway`, `completed`, `cancelled`) no forma parte de los eventos actuales de `DriverPushSignal` (`OBSERVACIÓN`).

---

## 10. Compatibilidad con Seguridad FASE 05 y FASE 07F

- **FASE 05 (`token_valid_after`, `session_id`, `is_active_account()`, Logout Global) (`CONFIRMADO`):** Toda la seguridad de sesiones opera sobre `profiles` y `auth_logout_operations` por `profile_id`/`session_id`, de modo que es 100% agnóstica al rol (`DRIVER` o `CLIENT_USER`).
- **FASE 07F (FCM Token Lifecycle) (`CONFIRMADO`):** `register_device_token_atomic` y `deactivate_device_token_atomic` operan por `auth.uid()` e `installation_id`; si el mismo dispositivo cambia entre una cuenta `DRIVER` y una cuenta `CLIENT_USER` (`D-067`), el mecanismo `takeover` / `STALE_OWNER_RECLAIMED` ya cubre el cambio de propietario en la misma instalación tras logout.

---

## 11. Comparación Arquitectónica de Diseño Móvil

| Opción | Descripción | Pros | Contras / Riesgos | Dictamen |
|---|---|---|---|---|
| **Opción A** | Shell Corporativo dedicado dentro de `apps/jat-driver` con `AppSession` polimórfica (`Driver` \| `Corporate` \| `Onboarding`), reutilizando Login/OAuth/Logout/BFF | Un solo APK, cero duplicación de auth/seguridad FASE 05, aislamiento estricto de UI y estado entre `DRIVER` y `CLIENT_USER` (`D-067`) | Requiere refactorizar `AuthState` / `AuthController` para no exigir `DriverSession` | **RECOMENDADA** |
| **Opción B** | Adaptar `DriverSession` con campos nulos para corporativos | Menor cambio inicial en `driver_session.dart` | Deuda técnica alta; mezcla conceptos de motoquero (`movilNumber`) con cliente | Descartada |
| **Opción C** | Segunda app Flutter separada | Aislamiento físico total | Duplica compilación, OAuth, Firebase, FASE 05, FASE 07F y distribución | Descartada (contradice objetivo de Login Único) |

---

## 12. Alcance Recomendado para MVP Corporativo Android vs Fases Posteriores

- **Alcance MVP Android Corporativo (`PRIMARY_ADMIN` y `REQUESTER`):**
  1. Login único (Email/Password + Google OAuth PKCE) con resolución de rol y membresía corporativa.
  2. Pantalla Inicio / Resumen Corporativo (empresa, modalidad comercial, contrato/ticket habilitado, acceso rápido a solicitar carrera).
  3. **Solicitar Carrera** (tarifario contractual vs ruta personalizada, forma de pago permitida `Efectivo`/`QR`/`Ticket`, motorizado favorito si está habilitado, destinatario, contenido e instrucciones).
  4. **Mis Carreras / Historial y Detalle** (paginado, filtro por estado/búsqueda, actualización manual / pull-to-refresh / al volver a primer plano, respetando aislamiento `D-039`).
  5. **Comprobante Digital** (vista resumen equivalente a `CorporateDigitalTicketView`, respetando `D-053` sin `settlement_id`).
- **Fuera de MVP (Fase posterior):**
  - Gestión de usuarios/invitaciones (`PRIMARY_ADMIN` `/company/users`).
  - Reportes de consumo (`/company/reports`).
  - SSE / Realtime o notificaciones push de cambio de estado para `CLIENT_USER`.

---

## 13. Respuestas Directas a las 7 Preguntas Clave de Discovery

1. **¿El login único es viable sin romper `DRIVER` ni onboarding?**  
   **Sí (`CONFIRMADO`).** El login y OAuth PKCE ya son compartidos; basta extender la resolución post-autenticación en `SupabaseAuthGateway` / `AuthController` para reconocer `CLIENT_USER` con `is_active = true`.
2. **¿Cómo distinguir `DRIVER`, `CLIENT_USER` onboarding y `CLIENT_USER` corporativo?**  
   **Por `profiles.role` + `profiles.is_active` + `company_users` (`CONFIRMADO`):** `DRIVER` (`is_active=true`) -> Driver Shell; `CLIENT_USER` (`is_active=false`) -> Onboarding FASE 07B; `CLIENT_USER` (`is_active=true`) con vínculo activo en `company_users` (`corporate_role IN ('PRIMARY_ADMIN','REQUESTER')`) -> Corporate Shell.
3. **¿Qué ocurre si un `CLIENT_USER` activo no pertenece a ninguna empresa activa o es `LEGACY_SHARED`?**  
   **Debe rechazarse el acceso (`CONFIRMADO`).** Ejecutar `_safeLocalSignOut()` y mostrar error claro de acceso corporativo no habilitado (`D-047`).
4. **¿Los endpoints `/api/company/*` funcionan hoy desde Android?**  
   **No (`CONFIRMADO`).** Ninguno pasa `request` a `requireActiveApiUser()`, y `corporate-rides.ts` usa `createServerClient()` basado en cookies. Se requiere habilitar Dual Transport (`Bearer`) en los endpoints corporativos del MVP y agregar un endpoint de contexto corporativo (`GET /api/company/context`).
5. **¿`REQUESTER` y `PRIMARY_ADMIN` comparten exactamente las mismas pantallas?**  
   **Solo las operativas (`CONFIRMADO`):** en MVP ambos usan Inicio Corporativo, Solicitar Carrera, Historial/Detalle y Comprobante Digital (con aislamiento `D-039` aplicado por backend/RLS). Administración de usuarios, reportes y envíos de correo son exclusivos de `PRIMARY_ADMIN` (`D-046`, `D-048`).
6. **¿Existe hoy Realtime/SSE o Push para `CLIENT_USER`?**  
   **No (`CONFIRMADO`).** `/api/realtime/rides` solo admite roles centrales y `DRIVER`, y `CompanyRidesList` consulta vía HTTP bajo demanda. Para MVP se recomienda pull-to-refresh + recarga al reanudar app/pantalla, dejando SSE/FCM corporativo para una etapa posterior.
7. **¿Se requieren cambios en SQL/RLS para el MVP?**  
   **En principio no para creación de carreras (`CONFIRMADO`),** pues `create_corporate_ride_atomic`, `resolve_effective_company_contract`, `resolve_effective_company_destinations` y `corporate_tickets_requester_v` ya existen. Queda **`PENDIENTE DE VERIFICACIÓN`** en Staging que `GET /api/company/rides` con cliente Bearer-scoped de un `REQUESTER` respete estrictamente `D-039` bajo RLS real antes de iniciar Bloque 1.

---

## 14. Riesgos Técnicos y Mitigaciones

- **Riesgo 1 — Fuga de cookies o fallo de RLS al habilitar Bearer en BFF:** Si los servicios corporativos usan `supabaseAdmin` (service_role) en lugar de un cliente scoped al Bearer token del usuario, se podría saltar RLS (`D-039`). *Mitigación:* usar exclusivamente `getUserScopedSupabaseClient(accessToken, 'bearer')` (como en `api/mobile/device-tokens`) y verificar con pruebas HTTP de `REQUESTER` vs `PRIMARY_ADMIN` en Staging.
- **Riesgo 2 — Regresión en `DRIVER` o FASE 07B Onboarding:** Tocar `AuthState` / `router.dart` puede afectar los 88 tests Flutter actuales. *Mitigación:* mantener `DriverSession` intacto detrás de una sesión sellada/polimórfica (`AppSession`) y correr toda la suite existente en cada bloque.
- **Riesgo 3 — Cambio de cuenta `DRIVER` <-> `CLIENT_USER` en mismo teléfono:** Token FCM previo. *Mitigación:* mantener `BffAuthService.logoutGlobal()` y `NotificationController` con `takeover` (FASE 07F), asegurando que `CLIENT_USER` no falle si no tiene eventos `DriverPushSignal` o deshabilitando registro push corporativo si no se implementa despacho push en MVP.

---

## 15. Clasificación Formal de Hallazgos

- **`CONFIRMADO`:**
  - `SupabaseAuthGateway` rechaza `CLIENT_USER` activo (`UnauthorizedRoleException`).
  - Todos los endpoints `/api/company/*` y `/api/companies/*` llaman `requireActiveApiUser` sin `request` (cookie-only).
  - `corporate-rides.ts` y `company-invitations.ts` usan `createServerClient()` (cookie-only).
  - `/api/realtime/rides` no admite `CLIENT_USER`.
  - `create_corporate_ride_atomic`, `resolve_effective_company_contract`, `resolve_effective_company_destinations` y `corporate_tickets_requester_v` existen y cubren el flujo de solicitud y ticket digital.
- **`OBSERVACIÓN`:**
  - `NotificationController` y `DriverPushSignal` están acoplados a `DriverSession` y eventos exclusivos de `DRIVER`.
  - `apps/jat-driver/lib/core/config/env_config.dart` ya apunta a Staging HTTPS tras FASE 07D/07E (`git status` local preservado).
- **`HIPÓTESIS`:**
  - Un endpoint `GET /api/company/context` + habilitación de Bearer en `GET/POST /api/company/rides` y `GET /api/company/rides/[id]/ticket` (o endpoint JSON equivalente para el comprobante) bastará para cubrir todo el MVP corporativo en Android sin cambios de esquema SQL.
- **`PENDIENTE DE VERIFICACIÓN`:**
  - Verificar en Supabase Staging que las políticas RLS vigentes de `rides`, `company_users`, `company_user_branches` y `corporate_tickets_requester_v` aíslan correctamente a `REQUESTER` vs `PRIMARY_ADMIN` al consultar mediante JWT Bearer (sin `service_role`).

---

## 16. Plan Propuesto de Bloques para FASE 08

1. **Bloque 1 — BFF Dual Transport Corporativo (Next.js `apps/jat-app`):**
   - Extraer helper compartido `getUserScopedSupabaseClient` (reutilizando patrón de `api/mobile/device-tokens`).
   - Habilitar Dual Transport (`Bearer` + `Cookie`) en `GET/POST /api/company/rides`, `corporate-rides.ts`, nuevo `GET /api/company/context`, y endpoint JSON de comprobante `GET /api/company/rides/[id]/ticket` (usando `getCorporateRideDigitalTicket`).
   - Validar en Staging con pruebas HTTP automatizadas para `PRIMARY_ADMIN`, `REQUESTER` (`D-039`, `D-053`) y `LEGACY_SHARED` (403).
2. **Bloque 2 — Arquitectura Multi-Perfil y Resolución de Sesión en Android (`apps/jat-driver`):**
   - Introducir `AppSession` (`DriverSession` | `CorporateSession`) y `CorporateProfileInfo` (`companyId`, `rootCompanyId`, `companyName`, `corporateRole`, `ticketAllowed`, `favoriteDriversEnabled`).
   - Actualizar `SupabaseAuthGateway`, `AuthController` y `appRouterProvider` para enrutar `CLIENT_USER` activo al nuevo `CorporateShellScreen`, manteniendo intactos `DRIVER` y `/onboarding`.
3. **Bloque 3 — UI Corporativa MVP en Android (`apps/jat-driver`):**
   - Pantalla Inicio Corporativo, Formulario **Solicitar Carrera** (tarifario, ruta libre, pagos por contrato, motorizado favorito), **Historial de Carreras** (filtros + pull-to-refresh) y **Detalle / Comprobante Digital**.
4. **Bloque 4 — QA E2E en Staging (APK Debug Staging + Emulador/Dispositivo):**
   - Ciclo completo `PRIMARY_ADMIN` y `REQUESTER` (Login email/Google -> Solicitar carrera -> Ver historial -> Ver comprobante -> Logout global FASE 05 -> Cambio a cuenta `DRIVER` en el mismo dispositivo).
