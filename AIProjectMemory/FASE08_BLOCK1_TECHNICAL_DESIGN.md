# FASE 08 — BLOQUE 1: DISEÑO TÉCNICO Y CONTRATOS
## Ampliación de Android (`apps/jat-driver`) para Acceso Corporativo (`CLIENT_USER`: `PRIMARY_ADMIN` y `REQUESTER`)

**Fecha:** 2026-12-25  
**Rama:** `staging`  
**HEAD / origin/staging:** `e4f4952d50046bfa50e0a1884c054fea30f79b3e`  
**Modalidad de sesión:** DISEÑO TÉCNICO Y CONTRATOS (sin modificar código, SQL, migraciones ni entornos)  
**Base documental:** [FASE08_BLOCK0_DISCOVERY_AUDIT_REPORT.md](FASE08_BLOCK0_DISCOVERY_AUDIT_REPORT.md), [DECISIONS.md](DECISIONS.md) (`D-039`, `D-046`, `D-047`, `D-048`, `D-053`, `D-063`, `D-064`, `D-067`–`D-070`), [NEXT_SESSION.md](NEXT_SESSION.md), [HANDOFF_PACKET.md](HANDOFF_PACKET.md).

---

## 1. Resumen Ejecutivo

Este documento define la arquitectura técnica, contratos BFF Dual Transport, modelo de sesiones multiperfil, flujo de aceptación de invitaciones corporativas en Android, diseño de pantallas MVP y reglas de seguridad para incorporar usuarios corporativos (`CLIENT_USER` — `PRIMARY_ADMIN` y `REQUESTER`) en `apps/jat-driver`, reutilizando el login único (Email/Password y Google OAuth PKCE) y los contratos SQL/RPC ya existentes en `apps/jat-app`.

**Principios rectores:**
- **Cero cambios de esquema SQL para el MVP (`PROPUESTA`):** Reutilizar `create_corporate_ride_atomic`, `resolve_effective_company_contract`, `resolve_effective_company_destinations`, `resolve_effective_corporate_fare`, `assign_corporate_favorite_driver_atomic`, `accept_company_invitation_atomic` y `corporate_tickets_requester_v`.
- **Cuentas independientes (`D-067`, `CONFIRMADO`):** Nunca mezclar `DRIVER` y `CLIENT_USER` en una misma cuenta.
- **Dual Transport seguro (`PROPUESTA`):** Habilitar `Authorization: Bearer <access_token>` en los endpoints BFF corporativos necesarios para MVP utilizando un cliente Supabase scoped al JWT del usuario (conservando RLS estricto y cookies `HttpOnly` en WebApp).
- **Acceso corporativo exclusivo por invitación (`PROPUESTA`):** Sin registro público corporativo en MVP; adaptación controlada de `POST /api/auth/accept-invitation` y App Links para soportar aceptación desde Android con fallback automático a WebApp.

---

## 2. Arquitectura de Autenticación

### 2.1. Flujo de Login Compartido (`CONFIRMADO` + `PROPUESTA`)
1. `LoginScreen` mantiene Email/Password y Google OAuth PKCE (`bo.motojat.jatdriver://login-callback`) sin cambios de UX.
2. Tras autenticar en Supabase Auth (`signInWithPassword`, `signInWithGoogle` o `restoreSession`):
   - **Paso A (FASE 05):** Se valida `must_change_password` y `token_valid_after` + `session_id`.
   - **Paso B (Invitación pendiente en Android, `PROPUESTA`):** Si el usuario llegó mediante un enlace de invitación corporativa (token pendiente guardado de forma segura en memoria/almacenamiento efímero pre-OAuth) y su perfil es `CLIENT_USER` (activo o recién creado con `is_active = false`), se ejecuta primero `POST /api/auth/accept-invitation` (Dual Transport Bearer) antes de clasificar hacia `/onboarding`.
   - **Paso C (Resolución de perfil y membresía):** Se resuelve el destino operativo según §4.
   - **Paso D (Logout Global FASE 05):** `HttpBffAuthService.logoutGlobal()` y `SignOutScope.local` aplican de forma idéntica para `DRIVER` y `CLIENT_USER`.

---

## 3. Flujo de Invitaciones Corporativas

### 3.1. Auditoría del Flujo Actual en WebApp (`CONFIRMADO`)
- **Emisión:** `PRIMARY_ADMIN` llama `POST /api/company/invitations` -> `createCompanyInvitation()` -> `create_company_invitation_atomic(p_invited_email, p_corporate_role, p_branch_ids, p_invited_full_name, p_invited_phone)`:
  - Genera token aleatorio, guarda su hash SHA-256 (`token_hash`) en `public.company_invitations` con `status = 'PENDING'` y TTL de **72 horas** (`expires_at`).
  - Registra sucursales en `company_invitation_branches` y revoca invitaciones `PENDING` previas para el mismo correo y empresa matriz.
- **Aceptación Web (`app/auth/accept-invitation/page.tsx`):**
  - El usuario abre `/auth/accept-invitation#token=<raw_token>`.
  - El cliente extrae `#token=` del fragmento, limpia la URL con `history.replaceState`, guarda el token en cookie `HttpOnly` `jat_invitation_token` vía `POST /api/auth/invitation-session` (15 min TTL) y llama `POST /api/auth/accept-invitation`.
- **Backend y RPC (`app/api/auth/accept-invitation/route.ts` + `20261222000002_f07b_b0_identity_hardening.sql`):**
  - `POST /api/auth/accept-invitation` actualmente es **cookie-only** (`createServerClient()` + `cookieStore.get('jat_invitation_token')`).
  - `accept_company_invitation_atomic(p_raw_token)` valida en PostgreSQL (`SECURITY DEFINER`):
    - `auth.uid()` y bloqueo `FOR UPDATE` sobre `profiles`.
    - Rechazo de roles internos/DRIVER (`INTERNAL_ROLE_CANNOT_ACCEPT_INVITATION` si `role <> 'CLIENT_USER'`).
    - Rechazo de cuentas desactivadas administrativamente (`deactivated_at IS NOT NULL OR deactivation_reason IS NOT NULL`).
    - Validación FASE 05 (`token_valid_after` + `session_id` en `auth.sessions`).
    - Hash SHA-256 del token, estados `REVOKED` (`409`), `ACCEPTED` (`409`), `EXPIRED` / vencido (`410`), y coincidencia exacta de correo `lower(btrim(invited_email)) == lower(btrim(auth.users.email))` (`403 INVITATION_EMAIL_MISMATCH`).
    - Activación atómica: `profiles.role = 'CLIENT_USER'`, `profiles.is_active = TRUE` (mediante `jat.allow_invitation_activation = '1'`), creación/vinculación de `customers`, `company_users`, `company_user_branches` y marcado de invitación como `ACCEPTED` (anti-reutilización).

### 3.2. Compatibilidad y Diseño para Android (`PROPUESTA`)
1. **Enlace único con fallback a WebApp (Android App Links):**
   - El correo de invitación continúa apuntando a `https://<dominio>/auth/accept-invitation#token=<raw_token>`.
   - Si se configura `assetlinks.json` en WebApp y un `<intent-filter android:autoVerify="true">` en `AndroidManifest.xml` para `/auth/accept-invitation`:
     - **App instalada:** Android abre `apps/jat-driver`, captura el URI y extrae `#token=` del fragmento (sin enviar el token en query params ni logs).
     - **App no instalada:** El navegador abre la WebApp existente `/auth/accept-invitation` sin romper ningún flujo.
   - **Nota sobre Gmail/clientes de correo:** Algunos clientes abren Custom Tabs en lugar de disparar App Links para enlaces directos; la página WebApp `/auth/accept-invitation` puede además ofrecer un botón *"Abrir en la app MotoJAT"* (custom scheme `bo.motojat.jatdriver://accept-invitation#token=...`) para recuperación manual si Custom Tabs interceptó el enlace.
2. **Persistencia temporal segura ante Google OAuth / Email Login:**
   - Si el usuario no tiene sesión activa al abrir la invitación en Android, la app guarda `rawToken` en `FlutterSecureStorage` bajo una clave efímera con timestamp (`jat_driver.pending_invitation.v1`, TTL 15 min) antes de lanzar Chrome Custom Tabs (Google OAuth PKCE) o mostrar el formulario Email/Password.
   - Al regresar de OAuth o completar login, `AuthController` detecta el token pendiente, llama a `POST /api/auth/accept-invitation` (Dual Transport Bearer) y **borra incondicionalmente** el token efímero tras éxito, error terminal (`404`/`409`/`410`) o `signOut`.
3. **Adaptación controlada de `POST /api/auth/accept-invitation` (`PROPUESTA`):**
   - Mantener la ruta web intacta cuando `transport === 'cookie'` (lee exclusivamente cookie `jat_invitation_token`).
   - Cuando exista `Authorization: Bearer <access_token>` (`transport === 'bearer'`), autenticar con `supabaseAdmin.auth.getUser(accessToken)` + validación FASE 05 (incluyendo `is_active = false` si `deactivated_at IS NULL`, igual que hoy), leer `token` del body JSON (`{ token: string }`) y ejecutar `accept_company_invitation_atomic(p_raw_token)` con un cliente Supabase scoped al Bearer token.
4. **Manejo de casos borde en Android:**
   - **Sesión activa con otro correo:** Si `403 INVITATION_EMAIL_MISMATCH`, mostrar diálogo indicando el correo actualmente autenticado y botón *"Cerrar sesión e ingresar con otra cuenta"* (conservando el token pendiente para la nueva sesión).
   - **Usuario nuevo (`is_active = false`):** Como `AuthController` procesa primero la invitación pendiente antes de evaluar `OnboardingCandidateException`, el invitado pasa directo al Portal Corporativo sin caer en el wizard de motoqueros.
   - **Invitaciones vencidas/revocadas/usadas (`410`/`409`/`404`):** Mostrar mensaje claro en español y limpiar el token pendiente.

---

## 4. Diseño de Resolución de Perfiles

```text
Supabase Auth (JWT válido + FASE 05 ok)
  │
  ├─► ¿Hay invitación corporativa pendiente en Android?
  │      └─ SÍ (y role == 'CLIENT_USER', sin baja administrativa):
  │           POST /api/auth/accept-invitation (Bearer) ──► Re-resolver perfil
  │
  ▼
Consultar `profiles` (id, full_name, phone, role, is_active, must_change_password, deactivated_at)
  │
  ├─ must_change_password == true ──► AuthStatus.mustChangePassword (ForcePasswordChangeScreen)
  │
  ├─ role == 'DRIVER' && is_active == true
  │      └─ Consultar `drivers` (not baja) ──► DriverSession ──► DriverShellScreen (/home, /history, /balance)
  │
  ├─ role == 'CLIENT_USER' && is_active == false
  │      └─ Sin baja administrativa ──► OnboardingCandidate ──► OnboardingShell (/onboarding, FASE 07B)
  │
  ├─ role == 'CLIENT_USER' && is_active == true
  │      └─ Consultar `GET /api/company/context` (Bearer)
  │           ├─ Membresía activa, corporateRole IN ('PRIMARY_ADMIN','REQUESTER'), company.status == 'active'
  │           │      └─► CorporateSession ──► CorporateShellScreen (/company/home, /company/rides/new, /company/rides)
  │           └─ Sin membresía / LEGACY_SHARED / empresa inactiva
  │                  └─► _safeLocalSignOut() + error explícito (sin acceso operativo)
  │
  └─ Cualquier otro rol (SUPERADMIN, ADMIN, SUPERVISOR, OPERATOR) o inactivo con baja
         └─► _safeLocalSignOut() + UnauthorizedRoleException
```

---

## 5. Arquitectura de Sesiones

Para evitar refactorizar los 88 tests y pantallas existentes de `DRIVER`, se propone una jerarquía sellada en `apps/jat-driver/lib/features/auth/domain/` (`PROPUESTA`):

- **`sealed class AppSession`** (con propiedades comunes: `userId`, `email`, `fullName`, `phone`, `role`, `accessToken`, `refreshToken`, `mustChangePassword`, `tokenValidAfter`, `iatSeconds`):
  - **`DriverSession`** (mantiene `driver: DriverProfileInfo` con `driverId`, `movilNumber`, `driverStatus` — compatibilidad 100% con pantallas y controllers actuales de motoquero).
  - **`CorporateSession`** (contiene `corporate: CorporateProfileInfo`: `companyId`, `rootCompanyId`, `companyName`, `businessName`, `nit`, `corporateRole` [`PRIMARY_ADMIN` | `REQUESTER`], `ticketAllowed`, `favoriteDriversEnabled`, `contractWarning`).
- **`AuthStatus`:**
  - Mantener `initial`, `loading`, `authenticated` (o dividir / usar `authenticatedDriver` y `authenticatedCorporate`, o mantener `authenticated` con `state.session is DriverSession` vs `state.session is CorporateSession`), `mustChangePassword`, `onboarding`, `unauthenticated`.
  - *Recomendación (`PROPUESTA`):* Usar `AuthStatus.authenticatedDriver` y `AuthStatus.authenticatedCorporate` en `AuthStatus` para que `go_router` (`appRouterProvider`) redirija de forma declarativa y sin ambigüedades:
    - `authenticatedDriver` -> `/home`
    - `authenticatedCorporate` -> `/company/home`
  - Para los widgets de `DRIVER` que leen `authState.session`, proveer un getter de conveniencia `DriverSession? get driverSession` (o `asDriverSession`) para minimizar el impacto de refactorización.

---

## 6. Diseño Dual Transport para BFF Corporativo

### 6.1. Patrón Unificado (`PROPUESTA`)
Replicar el patrón ya validado en `apps/jat-app/app/api/mobile/device-tokens/route.ts` extrayendo un helper reutilizable en `apps/jat-app/lib/supabase/user-scoped.ts`:
```ts
export async function getUserScopedSupabaseClient(
  accessToken: string | null,
  transport: 'bearer' | 'cookie'
)
```
- Si `transport === 'bearer'` y `accessToken` existe: crea `createSupabaseClient(url, anonKey, { global: { headers: { Authorization: 'Bearer ' + accessToken } }, auth: { persistSession: false, autoRefreshToken: false } })`.
- Si `transport === 'cookie'`: retorna `await createServerClient()`.

### 6.2. Reglas de Seguridad Obligatorias (`PROPUESTA`)
1. **Nunca usar `supabaseAdmin` (`service_role`)** en consultas o mutaciones de negocio corporativas; todo pasa por `supabaseUser` con el JWT del usuario para que PostgreSQL aplique `auth.uid()` y RLS (`D-039`, `D-053`).
2. **Pasar `request` a `requireActiveApiUser(context, request)`** en todos los Route Handlers corporativos habilitados para móvil.
3. **Nunca mezclar cookie y Bearer:** En `requireActiveApiUser` (`CONFIRMADO`), cuando viene `Authorization: Bearer <token>`, `transport = 'bearer'` tiene precedencia exclusiva y nunca cae a cookies de navegador.
4. **Inyección de `supabaseUser` en servicios (`corporate-rides.ts`):**
   - `getCorporatePortalContext(userId, supabaseClient?)`
   - `createCorporateRide(userId, params, supabaseClient?)`
   - `getCompanyRides(rootCompanyId, options, supabaseClient?)`
   - `getCorporateRideDigitalTicket(rideId, rootCompanyId, fallbackCompany, supabaseClient?)`
   - Si no se pasa `supabaseClient`, usan `await createServerClient()` por defecto (100% compatible con Server Components SSR de WebApp sin tocar páginas existentes).
5. **No confiar en `company_id` enviado por Flutter sin validación:** `create_corporate_ride_atomic` y `getCorporatePortalContext` derivan `root_company_id` y validan membresía/sucursal en PostgreSQL contra `auth.uid()`.

---

## 7. Contratos BFF

Todos los endpoints corporativos para Android operan sobre `${BFF_BASE_URL}` con `Authorization: Bearer <access_token>` (y siguen aceptando cookie `HttpOnly` desde WebApp).

### 7.1. `GET /api/company/context` *(Nuevo endpoint ligero)*
- **Autenticación:** `requireActiveApiUser('api/company/context', request)` (Dual Transport).
- **Permisos:** `role === 'CLIENT_USER'`, membresía activa en `company_users`, `corporateRole IN ('PRIMARY_ADMIN', 'REQUESTER')`. Rechaza `LEGACY_SHARED` y roles no corporativos con `403`.
- **RPCs / Consultas (vía `supabaseUser` con RLS):** `getCorporatePortalContext(auth.ctx.userId, supabaseUser)` -> `profiles`, `company_users`, `resolve_effective_company_contract`, `resolve_effective_company_destinations`, `company_favorite_drivers` (si habilitado).
- **Response `200`:**
  ```json
  {
    "success": true,
    "company": { "id": "...", "business_name": "...", "trade_name": "...", "nit": "...", "status": "active", "favorite_drivers_enabled": true },
    "corporateRole": "PRIMARY_ADMIN" | "REQUESTER",
    "rootCompanyId": "...",
    "ticketAllowed": true,
    "contractWarning": null,
    "destinations": [ ... ],
    "favoriteDrivers": [ ... ]
  }
  ```
- **Errores:** `401` (sin sesión / FASE 05 revocada), `403` (no corporativo / `LEGACY_SHARED` / `must_change_password`), `500`.

### 7.2. `POST /api/company/rides` *(Existente — habilitar Bearer)*
- **Autenticación:** `requireActiveApiUser('api/company/rides', request)` + `assertPasswordChangeNotRequired` (usando `supabaseUser`).
- **Request:** `{ destination_id?, pickup_address, destination_address, cargo_type?, cargo_description, recipient_name, observations, preferred_driver_id?, payment_method: 'Efectivo'|'QR'|'Ticket', requester_person? }`.
- **Validaciones y RPCs:** Valida campos obligatorios, convenio `Ticket`, resuelve tarifa vía `resolve_effective_corporate_fare`, crea carrera vía `create_corporate_ride_atomic` y asigna favorito vía `assign_corporate_favorite_driver_atomic` (todo con `supabaseUser` + RLS).
- **Response `201`:** `{ success: true, ride, fare_status, is_contractual, matched_destination_label, favorite_assignment }`.
- **Errores:** `400` (validación / tarifa / empresa inactiva), `401`, `403` (sucursal revocada `D-039` / contraseña pendiente), `500`.

### 7.3. `GET /api/company/rides` *(Existente — habilitar Bearer)*
- **Autenticación:** `requireActiveApiUser('api/company/rides', request)`.
- **Query params:** `page`, `pageSize` (1..50), `status` (`all`|`active`|`completed`|`cancelled`), `period`, `q`, `date`/`from`/`to`.
- **RLS / Aislamiento:** `getCorporatePortalContext` + `getCompanyRides(context.rootCompanyId, ..., supabaseUser)`. PostgreSQL RLS filtra automáticamente por `root_company_id_snapshot` (`PRIMARY_ADMIN`) o por `customer_id` propio (`REQUESTER`, `D-039`).
- **Response `200`:** `{ success: true, rides, totalCount, unfilteredTotalCount, page, pageSize, totalPages }`. *(Incluye datos de `driver` asignado — `movil_number`, `vehicle_type`, `vehicle_plate`, `full_name`, `phone` — y `corporate_ticket` vía `corporate_tickets_requester_v`, sin `settlement_id` por `D-053`).*

### 7.4. `GET /api/company/rides/[id]` *(Nuevo endpoint JSON de detalle + seguimiento)*
- **Autenticación:** `requireActiveApiUser('api/company/rides/[id]', request)`.
- **Propósito:** Permitir a Android refrescar el detalle y estado de seguimiento de una carrera específica (con su conductor asignado, tarifa, espera, recargos y estado de ticket vía `corporate_tickets_requester_v`) sin descargar toda la lista paginada.
- **RLS:** Consulta `rides` con `CORPORATE_RIDE_SELECT` + `driver` + `corporate_tickets_requester_v` usando `supabaseUser`; si no pertenece al usuario/empresa según RLS, devuelve `404`.

### 7.5. `GET /api/company/rides/[id]/ticket` *(Nuevo endpoint JSON de comprobante digital)*
- **Autenticación:** `requireActiveApiUser('api/company/rides/[id]/ticket', request)`.
- **Servicio:** Reutiliza `getCorporateRideDigitalTicket(id, context.rootCompanyId, context.company, supabaseUser)` (`corporate-rides.ts`).
- **Response `200`:** `{ success: true, ticket: DigitalTicket }` (respetando `D-053`: sin `settlement_id` ni datos internos).
- **Errores:** `401`, `403`, `404` (si la carrera no existe o no es visible por RLS `D-039`).

### 7.6. `POST /api/auth/accept-invitation` *(Existente — habilitar Bearer)*
- **Autenticación Dual:**
  - `Cookie` (WebApp): mantiene lectura obligatoria de cookie `HttpOnly` `jat_invitation_token`.
  - `Bearer` (Android): valida JWT con `supabaseAdmin.auth.getUser(accessToken)` + cutoff FASE 05 (`token_valid_after` + `session_id`), permitiendo `is_active = false` si `deactivated_at IS NULL`, y lee `token` del body JSON `{ token }`.
- **RPC:** `supabaseUser.rpc('accept_company_invitation_atomic', { p_raw_token: rawToken })`.

---

## 8. Integración con RPCs Existentes

Todas las RPCs requeridas ya existen en Supabase Staging (`CONFIRMADO`):
- `resolve_effective_company_contract(p_company_id)`
- `resolve_effective_company_destinations(p_company_id)`
- `resolve_effective_corporate_fare(p_company_id, p_pickup_address, p_destination_address, p_destination_id)`
- `create_corporate_ride_atomic(p_company_id, p_pickup_address, p_destination_address, p_observations, p_cargo_description)`
- `assign_corporate_favorite_driver_atomic(p_ride_id, p_preferred_driver_id)`
- `accept_company_invitation_atomic(p_raw_token)`

**Regla crítica de verificación previa (`PENDIENTE DE VERIFICACIÓN`):** Antes de dar por cerrado el Bloque 1 de implementación en Staging, ejecutar una prueba HTTP/SQL con JWT real de `REQUESTER` y `PRIMARY_ADMIN` sobre `GET /api/company/rides` usando `supabaseUser` (anon + Bearer) para confirmar que la política RLS vigente de `public.rides` y `corporate_tickets_requester_v` aísla estrictamente a `REQUESTER` por `customer_id` (`D-039`).

---

## 9. Diseño de Pantallas Flutter (`apps/jat-driver`)

### 9.1. Shell Corporativo (`CorporateShellScreen`)
`StatefulShellRoute` independiente del `DriverShellScreen`, con `NavigationBar` de **2 pestañas principales** (MVP limpio y directo):
1. **Inicio / Solicitar** (`/company/home`):
   - Tarjeta de empresa (`companyName`, rol corporativo, estado de convenio `Ticket`).
   - Botón destacado **"Solicitar Carrera"** (`/company/rides/new`).
   - Resumen rápido de carreras activas recientes (con acceso directo al detalle/seguimiento).
   - Botón de **Cerrar Sesión** (logout global FASE 05).
2. **Mis Carreras** (`/company/rides`):
   - Filtros de estado (`Todas`, `Activas`, `Completadas`, `Canceladas`) + búsqueda por código/dirección/destinatario.
   - Pull-to-refresh + recarga automática al volver a primer plano (`AppLifecycleState.resumed`), ya que no hay SSE para `CLIENT_USER` en MVP.
   - Paginación incremental ("Cargar más").

### 9.2. Flujos Secundarios (Push Routes)
3. **Solicitar Carrera** (`/company/rides/new`):
   - Selector de ruta del **Tarifario Contractual** (`destinations`) u opción **"Destino personalizado (Cotización por Central)"**.
   - Campos: Dirección de recojo (autocompletada si el tarifario tiene origen canónico), Dirección de entrega, Tipo/descripción de carga (con presets rápidos como WebApp), Destinatario, Instrucciones de entrega, Método de pago (`Efectivo` / `QR` / `Ticket` deshabilitado con explicación si `ticketAllowed == false`), Motorizado favorito (visible solo si `favoriteDriversEnabled == true`).
   - Validaciones locales equivalentes a `CorporateRideRequestForm.tsx`, estado de envío con bloqueo anti-doble-tap.
4. **Confirmación de Solicitud** (vista de resultado tras `201` en `/company/rides/new`):
   - Muestra `ride_code`, estado de tarifa (`Confirmada` vs `Pendiente de cotización`), estado de asignación de favorito (si aplica), y botones **"Ver Seguimiento"** (`/company/rides/:id`) o **"Volver al Inicio"**.
5. **Detalle y Seguimiento de Carrera** (`/company/rides/:id`):
   - Estado visual en pasos (`Pendiente` -> `Asignada` -> `En camino` -> `Completada` / `Cancelada`).
   - Datos del motorizado asignado (`Móvil #`, placa, vehículo, nombre/teléfono si disponible).
   - Desglose de tarifa, tiempo de espera y recargos aprobados.
   - Botón de refresco manual + auto-refresco configurable o al reanudar pantalla mientras la carrera esté activa.
   - Botón **"Ver Comprobante Digital"** (`/company/rides/:id/ticket`).
6. **Comprobante Digital** (`/company/rides/:id/ticket`):
   - Equivalente móvil de `CorporateDigitalTicketView`: `serviceCode`, `ticketCode` / `corporateTicketCode`, estado de liquidación (`COBRADO` / `PENDIENTE DE LIQUIDACIÓN` / `LIQUIDADO` / `CANCELADO`), detalle de ruta y monto (sin `settlement_id`, `D-053`).

### 9.3. Resiliencia en Pantallas Pequeñas y Conectividad Intermitente
- Uso de `SingleChildScrollView` + `SafeArea` + `ConstrainedBox` en formularios y tarjetas de resumen.
- Estados explícitos: `loading`, `empty`, `error` con botón **"Reintentar"** y preservación de datos del formulario si falla la red al enviar.
- Manejo automático de `401` / `TOKEN_CUTOFF_REVOKED`: disparo de limpieza local y retorno a `/login` (igual que `DriverRidesController`).

---

## 10. Diferencias `PRIMARY_ADMIN` / `REQUESTER` en Android MVP

| Funcionalidad | `PRIMARY_ADMIN` | `REQUESTER` |
|---|---|---|
| Dashboard corporativo (`/company/home`) | Sí (badge *Administrador Principal*) | Sí (badge *Solicitante*) |
| Solicitar carrera (`/company/rides/new`) | Sí (matriz/sucursales autorizadas) | Sí (matriz/sucursales activas en `company_user_branches`, `D-039`) |
| Historial (`/company/rides`) | Carreras del grupo (`root_company_id_snapshot`) | Solo carreras propias (`customer_id`, `D-039`) |
| Detalle y Seguimiento (`/company/rides/:id`) | Cualquier carrera del grupo | Solo carreras propias |
| Comprobante Digital (`/company/rides/:id/ticket`) | Sí (vía `corporate_tickets_requester_v`, sin `settlement_id`) | Sí en carreras propias (`D-053`) |
| Usuarios / Invitaciones / Reportes / Correos (`D-046`, `D-048`) | **Fuera de MVP Android** (usar WebApp) | **Denegado** |

---

## 11. Seguridad y Aislamiento

- **`D-039`:** Toda consulta y creación desde Android usa `supabaseUser` (JWT del usuario) + `create_corporate_ride_atomic`; prohibido `service_role` y prohibido `created_by` bypass.
- **`D-046`, `D-047`, `D-048`:** Android MVP no expone endpoints de reportes ni envío de estados de cuenta; `PRIMARY_ADMIN` tampoco recibe privilegios financieros adicionales en la app.
- **`D-053`:** `GET /api/company/rides/[id]/ticket` y `GET /api/company/rides` leen `corporate_tickets_requester_v`, omitiendo `settlement_id`.
- **`D-067`:** `DriverSession` y `CorporateSession` son disjuntas; un `DRIVER` nunca puede aceptar invitaciones corporativas ni acceder a `/api/company/*`.
- **FASE 05:** `requireActiveApiUser(context, request)` valida `is_active`, `token_valid_after` y `session_id` en todos los endpoints corporativos; `accept-invitation` valida cutoff y `auth.sessions`.
- **FASE 07F:** Si en un mismo dispositivo un usuario cierra sesión de `DRIVER` e inicia sesión como `CLIENT_USER` (o viceversa), `logoutGlobal` desactiva el token FCM previo y el nuevo login reclama la instalación de forma segura.

---

## 12. Diseño de Notificaciones (FCM)

### 12.1. Diagnóstico Actual (`CONFIRMADO`)
- `POST /api/mobile/device-tokens` (`register_device_token_atomic`) y `fcm-dispatcher.ts` (SR-02) ya operan por `auth.uid()` y `profile_id` sin restringirse a `DRIVER`.
- Sin embargo, en backend (`OutboxEventType` y triggers de `rides`) solo existen eventos de `DRIVER` (`RIDE_ASSIGNED`, `RIDE_REASSIGNED_AWAY`, `RIDE_CANCELLED`, `SURCHARGE_RESOLVED`), y en Flutter `NotificationController` y `DriverPushSignal` están tipados exclusivamente para `DriverSession`.

### 12.2. Decisión Propuesta para FASE 08
- **MVP (Bloques 2–4):** Desacoplar `NotificationController` para que acepte `AppSession`, registrando o omitiendo el registro push corporativo de forma segura sin romper `DRIVER`, y dejar el **despacho push de eventos para `CLIENT_USER`** (ej. `CLIENT_RIDE_ASSIGNED`, `CLIENT_RIDE_ONTHEWAY`, `CLIENT_RIDE_COMPLETED`, `CLIENT_RIDE_CANCELLED`) para una etapa posterior de FASE 08.
- **Compatibilidad FASE 07F:** Se preserva íntegramente `installation_id`, `takeover` y limpieza en `logoutGlobal`.

---

## 13. Archivos que Requerirían Modificaciones (Referencia de Implementación)

### Backend Web/BFF (`apps/jat-app`)
- *Nuevo:* `apps/jat-app/lib/supabase/user-scoped.ts` (helper compartido `getUserScopedSupabaseClient`).
- *Modificar:* `apps/jat-app/lib/services/corporate-rides.ts` (aceptar `supabaseClient?` en funciones de contexto, creación, listado y ticket).
- *Nuevo:* `apps/jat-app/app/api/company/context/route.ts` (`GET` Dual Transport).
- *Modificar:* `apps/jat-app/app/api/company/rides/route.ts` (`GET` y `POST` pasando `request` a `requireActiveApiUser` y usando `supabaseUser`).
- *Nuevo:* `apps/jat-app/app/api/company/rides/[id]/route.ts` (`GET` detalle/seguimiento Dual Transport).
- *Nuevo:* `apps/jat-app/app/api/company/rides/[id]/ticket/route.ts` (`GET` comprobante JSON Dual Transport).
- *Modificar:* `apps/jat-app/app/api/auth/accept-invitation/route.ts` (soporte Dual Transport `Bearer` + JSON `token`, preservando cookie `HttpOnly` en Web).
- *Opcional (App Links):* `apps/jat-app/public/.well-known/assetlinks.json`.

### Aplicación Android (`apps/jat-driver`)
- *Modificar:* `apps/jat-driver/android/app/src/main/AndroidManifest.xml` (intent-filter para App Link `/auth/accept-invitation` y/o deep link `accept-invitation`).
- *Modificar:* `apps/jat-driver/lib/features/auth/domain/driver_session.dart` (introducir `AppSession`, `CorporateProfileInfo`, `CorporateSession`, `AuthStatus`).
- *Modificar:* `apps/jat-driver/lib/features/auth/data/supabase_auth_gateway.dart` y `bff_auth_service.dart` (resolución `CLIENT_USER` activo vía `/api/company/context` y aceptación de invitación Bearer).
- *Modificar:* `apps/jat-driver/lib/features/auth/application/auth_controller.dart` (flujo multiperfil + token de invitación pendiente).
- *Modificar:* `apps/jat-driver/lib/app/router.dart` (rutas `CorporateShellScreen`, `/company/home`, `/company/rides/new`, `/company/rides`, `/company/rides/:id`, `/company/rides/:id/ticket`).
- *Nuevo módulo:* `apps/jat-driver/lib/features/corporate/` (`domain/`, `data/`, `application/`, `presentation/`).

*(Nota: No se requiere modificar `apps/jat-demo` ni crear migraciones SQL para el MVP.)*

---

## 14. Plan de Implementación Incremental (Propuesta)

1. **Bloque 2 — BFF Dual Transport Corporativo + Verificación RLS en Staging (`apps/jat-app`):**
   - Implementar `user-scoped.ts`, adaptar `corporate-rides.ts`, `/api/company/rides`, `/api/auth/accept-invitation`, y crear `/api/company/context`, `/api/company/rides/[id]`, `/api/company/rides/[id]/ticket`.
   - Ejecutar pruebas HTTP automatizadas contra Supabase Staging verificando `PRIMARY_ADMIN`, `REQUESTER` (`D-039`, `D-053`), `LEGACY_SHARED` (`403`), `DRIVER` (`403`), FASE 05 cutoff (`401`) y compatibilidad WebApp SSR/cookies.
2. **Bloque 3 — Arquitectura Multiperfil, Sesiones e Invitaciones en Android (`apps/jat-driver`):**
   - Implementar `AppSession` (`DriverSession` | `CorporateSession`), `AuthController`, `CorporateShellScreen` placeholder, Deep/App Link de invitación y pruebas unitarias/widget manteniendo `88/88` tests previos en verde.
3. **Bloque 4 — Experiencia Corporativa MVP en Android (`apps/jat-driver`):**
   - Implementar Dashboard, Solicitar Carrera, Confirmación, Historial, Detalle/Seguimiento y Comprobante Digital + pruebas unitarias y de widget.
4. **Bloque 5 — QA E2E Integral en Staging (`apps/jat-driver` + `apps/jat-app`):**
   - Compilar APK Debug Staging y validar en emulador/dispositivo: aceptación de invitación, `PRIMARY_ADMIN`, `REQUESTER` (`D-039`), Google OAuth PKCE, logout global FASE 05 y cambio de cuenta `CLIENT_USER` <-> `DRIVER` (`D-067`, FASE 07F).

---

## 15. Pruebas y Criterios de A aceptación

- **WebApp / BFF:**
  - `GET /api/company/context` y `GET/POST /api/company/rides` funcionan con `Authorization: Bearer` (móvil) y siguen funcionando con cookie `HttpOnly` (WebApp).
  - `REQUESTER` solo ve y obtiene comprobantes de sus propias carreras (`D-039`, `D-053`).
  - `DRIVER` y `LEGACY_SHARED` reciben `403` en `/api/company/*`.
  - `POST /api/auth/accept-invitation` acepta invitación con Bearer + JSON `{ token }`, rechaza `INVITATION_EMAIL_MISMATCH` (`403`), `EXPIRED` (`410`), `REVOKED`/`ACCEPTED` (`409`), y mantiene cookie-only en WebApp.
  - `tsc --noEmit`, `eslint`, `next build` sin errores.
- **Android (`apps/jat-driver`):**
  - `flutter analyze` (`0` issues) y `flutter test` (`100%` tests existentes de `DRIVER` + nuevos tests corporativos `PASS`).
  - E2E en Staging: login `DRIVER` intacto, onboarding `is_active=false` intacto, login `CLIENT_USER` activo enruta a Corporate Shell, solicitud de carrera con tarifa contractual y personalizada, historial, detalle y comprobante digital, y logout global FASE 05.

---

## 16. Decisiones que Requieren Aprobación

Antes de autorizar el **Bloque 2 (Implementación BFF)**, se someten a aprobación del usuario las siguientes decisiones técnicas:

1. **Aprobación de alcance MVP Corporativo Android:** Limitar la primera entrega a Dashboard, Solicitar Carrera, Historial, Detalle/Seguimiento (pull-to-refresh + resume) y Comprobante Digital para `PRIMARY_ADMIN` y `REQUESTER`, dejando gestión de usuarios/invitaciones (`PRIMARY_ADMIN`), reportes (`/company/reports`) y Push FCM para `CLIENT_USER` en fases posteriores.
2. **Aprobación de Dual Transport en `POST /api/auth/accept-invitation`:** Permitir que, exclusivamente cuando la petición autentique vía `Authorization: Bearer <jwt>`, el token de invitación se reciba en el body JSON `{ token }`, manteniendo la cookie `HttpOnly` `jat_invitation_token` obligatoria para WebApp.
3. **Aprobación de nuevos endpoints BFF corporativos:** Crear `GET /api/company/context`, `GET /api/company/rides/[id]` y `GET /api/company/rides/[id]/ticket` con Dual Transport y cliente scoped al JWT (`supabaseUser` + RLS).
4. **Aprobación de arquitectura de sesión móvil (`AppSession`):** Introducir `AppSession` (`DriverSession` | `CorporateSession`) y `AuthStatus.authenticatedDriver` / `authenticatedCorporate` dentro de `apps/jat-driver`.
5. **Aprobación de App Links / Invitación en Android:** Configurar App Link para `/auth/accept-invitation` (con fallback automático a WebApp si la app no está instalada) y almacenamiento temporal seguro del token durante Google OAuth / Login.
