# PROPUESTA DE ARQUITECTURA — NAVEGACIÓN E IDENTIDAD CORPORATIVA

> **Estado:** **FORMALIZADA EN `DECISIONS.md` (`2026-12-06`: `D-018`, `D-033`, `D-038`, `D-039`, `D-046`–`D-048` — `No implementada` / `Parcial`)**
> **Fecha:** 2026-12-05 *(formalización documental: 2026-12-06)*
> **Alcance:** Solo documentación y análisis de impacto. **NO** autoriza aún cambios de runtime ni migraciones sin orden independiente.
> **Contexto técnico base:** Rama `staging`, commit `d5ae4aa8ac818a1f8eddeb2f9b313122335974d5` (`apps/jat-app`).

---

## 1. Definición Formalizada (`D-018`, `D-033`, `D-038`, `D-039`, `D-046`–`D-048` — `No implementada`)

### 1.1 Rutas Corporativas Exclusivas (`D-046`, Sin `/company/admin`)

No se crearán rutas separadas `/company/admin` y `/company/account`. Por decisión aprobada (`D-046`–`D-048`, aún **`No implementada`**), se utilizan exclusivamente los siguientes destinos de entrada según rol corporativo:

| Rol Corporativo (aprobado, no implementado) | Ruta de Entrada | Responsabilidades y Alcance Funcional | Restricciones |
| :--- | :--- | :--- | :--- |
| **`PRIMARY_ADMIN`** | `/company/account` | • Administración de la empresa matriz y sucursales (`D-047`).<br>• Gestión de usuarios y solicitantes.<br>• Configuración corporativa e información de cuenta.<br>• Solicitar carreras con `customer_id` canónico (`D-047`).<br>• Reportes y operaciones financieras (`D-048`). | Acceso restringido a su empresa matriz y sucursales hijas (`root_company_id_snapshot`). |
| **`REQUESTER`** | `/company/users` | • Portal de solicitantes (`D-046`).<br>• Solicitar carreras en sucursales autorizadas (`D-018`).<br>• Consultar historial personal y tickets propios (`D-039`). | • **No** administra empresa ni otros usuarios.<br>• **No** accede a `/company/account`, reportes ni operaciones financieras (`D-048`). |

### 1.2 Reglas de Autenticación Formalizadas (`D-033` híbrida, `D-034`, `D-038`)

1. **Login mediante NIT:** identifica a la empresa y resuelve de forma inequívoca al `PRIMARY_ADMIN` vía `profile_login_aliases` (`D-033`, `D-034`, `D-035`) — salvo cuentas legacy compartidas bajo `D-038` (`LEGACY_SHARED`, sin auto-promoción).
2. **Login mediante correo del administrador:** resuelve al mismo `PRIMARY_ADMIN` (misma identidad Supabase Auth, prioritariamente con su correo real en `auth.users.email`; fallback `corp-{companyId}@internal.motojat.com` únicamente si la empresa carece de correo real).
3. **Login mediante correo del solicitante:** resuelve exclusivamente al `REQUESTER` (identidad Auth y contraseña propias).

---

## 2. Inventario Actual e Impacto sobre `/company/account` y `/company/users`

Inspección realizada sobre el código actual en `apps/jat-app`:

### 2.1 Estado actual de `/company/account` (`app/(company)/company/account/page.tsx`)

- **Qué hace hoy:** Es el panel de inicio de cualquier `CLIENT_USER` (no distingue `PRIMARY_ADMIN` vs `REQUESTER`).
  - Consulta `company_users` (`profile_id = user.id`) + `companies(*)` y ejecuta RPC `resolve_effective_company_contract(p_company_id)`.
  - Muestra:
    - Banner de identidad (`trade_name`, `business_name`, `nit`, `status`).
    - Tarjetas de estado: Modalidad Comercial (`Vales / Tickets` vs `Efectivo / QR`), Tratamiento Fiscal (`tax_mode`), Seguridad Multitenant (`Aislamiento RLS`).
    - Banner Hero **"Solicitar Carrera Ahora"** -> `<Link href="/company/rides/new">`.
    - Datos Operativos (`address`, `phone`, `email`) y Usuario en Sesión (`user.email`, `CLIENT_USER`).
    - Tarjetas de Accesos Rápidos a Módulos Corporativos:
      1. `Solicitar Carrera` -> `/company/rides/new`
      2. `Historial de Carreras` -> `/company/rides`
      3. `Tickets Corporativos` -> `/company/tickets` (`Próximamente`)
      4. `Usuarios & Solicitantes` -> `/company/users` (`Fase 2`)
- **Qué falta para cumplir la propuesta:**
  - Hoy `/company/account` **no tiene** administración de empresa matriz, gestión de sucursales, gestión de usuarios/solicitantes (actualmente eso apunta a `/company/users`), ni edición de configuración corporativa.
  - Hoy `/company/account` incluye accesos orientados al flujo operativo de solicitante (`/company/rides/new`, etc.) sin diferenciación de rol.

### 2.2 Estado actual de `/company/users` (`app/(company)/company/users/page.tsx`)

- **Qué hace hoy:** Es un placeholder de **"Usuarios & Solicitantes"** ("Personal Corporativo y Solicitantes — Fase 2 — En Preparación").
  - Consulta `company_users` (`profile_id = user.id`) + `companies(*)` y `profiles` (`full_name`, `role`).
  - Tiene breadcrumb `<Link href="/company/account">Volver a Mi Cuenta</Link>`.
  - Muestra la tarjeta del usuario autenticado actual y una sección informativa sobre el modelo multiusuario (`public.company_users`).
  - **No** tiene formularios ni endpoints para invitar/administrar usuarios todavía.
- **Impacto directo de la propuesta:**
  - La propuesta **redefine `/company/users`** como la **ruta de entrada y portal del `REQUESTER`** (solicitar carreras, historial, tickets y servicios autorizados).
  - Por lo tanto, la función actual conceptual de `/company/users` ("Usuarios & Solicitantes") debe **reubicarse dentro de `/company/account`** (exclusivo para `PRIMARY_ADMIN`), y `/company/users` debe pasar a albergar o articular el portal del `REQUESTER` (sin administración de empresa ni gestión de otros usuarios).

### 2.3 Rutas y Componentes Corporativos Relacionados

| Archivo | Estado Actual | Dependencia / Impacto bajo la Propuesta |
| :--- | :--- | :--- |
| `app/(company)/account/page.tsx` | Redirige (`redirect('/company/account')`). | Si un `REQUESTER` entra aquí, debe terminar en `/company/users` (no en `/company/account`). |
| `app/(company)/company/rides/new/page.tsx` | Usa `getCorporatePortalContext(user.id)` y renderiza `CorporateRideRequestForm`. Breadcrumb vuelve a `/company/account`. | El breadcrumb y redirecciones por falta de contexto apuntan a `/company/account`. Para `REQUESTER`, debe integrarse o enlazar coherentemente con `/company/users`. |
| `app/(company)/company/rides/page.tsx` | Usa `getCorporatePortalContext` + `getCompanyRides(company.id, 100)` y renderiza `CompanyRidesList`. Breadcrumb vuelve a `/company/account`. | **Brecha crítica:** `getCompanyRides(company.id)` usa `getAdminClient()` (service role, bypass RLS) y devuelve **todas** las carreras de `company_id` sin filtrar por `customer_id` del `REQUESTER` (`D-039`). |
| `app/(company)/company/tickets/page.tsx` | Muestra estado del convenio (`resolve_effective_company_contract`) y placeholder `Próximamente`. Breadcrumb vuelve a `/company/account`. | Debe respetar la ruta de retorno según rol (`/company/users` vs `/company/account`). |
| `app/(company)/company/reports/page.tsx` | Gate por `company.reports_enabled`. Breadcrumb y retorno apuntan a `/company/account`. | Formalizado en **`D-048`** (`APROBADA`, no implementada): acceso exclusivo de `PRIMARY_ADMIN` y roles internos autorizados de MotoJAT; denegado a `REQUESTER` y `LEGACY_SHARED` (hoy cualquier `CLIENT_USER` lo ve si `reports_enabled = true`). |
| `components/corporate/CompanyRidesList.tsx` y `CorporateRideRequestForm.tsx` | Contienen enlaces/redirecciones a `/company/rides*` y `/company/account`. | Revisar enlaces de retorno para no enviar al `REQUESTER` a `/company/account`. |
| `app/page.tsx`, `app/(auth)/login/page.tsx`, `app/(auth)/force-password-change/page.tsx` | Todos redirigen `CLIENT_USER` de forma plana a `/company/account` (L28, L102, L66/204). | Deben resolver el sub-rol corporativo para enviar `PRIMARY_ADMIN -> /company/account` y `REQUESTER -> /company/users`. |

---

## 3. Contraste con Decisiones Arquitectónicas Vigentes (`D-025`–`D-039`)

Las decisiones `D-025`–`D-028` y `D-033`–`D-039` en `AIProjectMemory/DECISIONS.md` permanecen **APROBADAS** y vigentes. A continuación se registra la alineación y los puntos de tensión/ajuste respecto a la nueva propuesta:

| Decisión | Contenido Vigente (`DECISIONS.md`) | Relación / Contraste con la Propuesta |
| :--- | :--- | :--- |
| **`D-025`** | Empresa matriz puede tener varios administradores corporativos: uno principal (`PRIMARY_ADMIN`) y otros con permisos según función. | **Compatible**, pero la propuesta actual solo define ruta de entrada para `PRIMARY_ADMIN` (`/company/account`) y `REQUESTER` (`/company/users`). Queda por definir el destino de entrada para administradores secundarios / por función (Block 4). |
| **`D-026`** | Solicitantes son usuarios individuales autenticados vía invitación por email (QR complementario), sin registro libre mediante NIT. | **Alineado** con regla de login por correo para `REQUESTER` y NIT exclusivo para `PRIMARY_ADMIN`. |
| **`D-027` / `D-028`** | MotoJAT mantiene intervención y recuperación administrativa sin borrar identidades Auth ni historia operativa; no retirar al último admin activo sin reemplazo. | **Alineado**. Requiere que la gestión de usuarios en `/company/account` y `/admin` preserve `auth.users.id` y proteja al último admin. |
| **`D-033`** | Identidad corporativa híbrida en Supabase Auth (`2026-12-06`): correo real prioritario del `PRIMARY_ADMIN` vinculado a `EMAIL` y `NIT` vía `profile_login_aliases`; fallback `corp-{companyId}@internal.motojat.com` únicamente cuando la empresa carezca de correo real (conservando `auth.users.id` al registrar correo). *(Antecedente histórico 25/11/2026: originalmente limitada solo a identidad interna.)* | **Alineado** con que NIT y correo real del administrador resuelvan al **mismo** `PRIMARY_ADMIN` 100% server-side (`D-034`). |
| **`D-034`** | Login dual seguro (NIT o correo) **100% server-side**, cookies SSR, rate limiting, errores genéricos anti-enumeración, sin exponer email interno al navegador. | **Alineado y obligatorio**. Hoy `lib/services/auth.ts` (`loginWithCredentials`) sigue normalizando client-side a `${cleanNit}@corp.motojat.com`. |
| **`D-035`** | Si una empresa tiene >1 membresía y no es unívoca antes de Block 4A, devolver `409 CONFLICT` en `/api/admin/companies/[companyId]/credentials`. | **Crítico durante transición:** Mientras no exista rol explícito en `company_users`, `/api/admin/companies/[companyId]/credentials` no puede distinguir `PRIMARY_ADMIN` de `REQUESTER` si ambos están en `company_users`. |
| **`D-038`** | Cuentas legacy `@corp.motojat.com` bajo rol transicional `LEGACY_SHARED` (**deny-by-default**, solo `portal.rides.create` y `portal.rides.company_history_read`, prohibida auto-promoción a `PRIMARY_ADMIN`). | **Punto de atención:** La propuesta menciona solo `PRIMARY_ADMIN` y `REQUESTER`. Si un usuario inicia sesión con NIT en una cuenta legacy compartida, `D-038` **prohíbe** promoverla automáticamente a `PRIMARY_ADMIN` y **prohíbe** darle acceso de administración en `/company/account`. |
| **`D-039`** | Historial personal de `REQUESTER`: estricto `rides.customer_id = active_membership.customer_id` y `root_company_id_snapshot` coincidente; prohibido usar `created_by = auth.uid()` como bypass. | **Brecha actual:** Hoy `/api/company/rides` (`GET`) y `/company/rides` usan `getCompanyRides(company.id)` con `service_role`, devolviendo **todas** las carreras de la empresa, no solo las del `REQUESTER`. |

---

## 4. Auditoría de Autorización en 6 Capas (Estado Actual vs Requerido)

### 4.1 Middleware (`apps/jat-app/middleware.ts`)
- **Actual:** `getHomeRoute('CLIENT_USER')` devuelve `'/company/account'` (L234). El guard de `/company/*` (L262–267) solo valida `role === 'CLIENT_USER'`.
- **Requerido (propuesto):**
  - Diferenciar destino inicial (`PRIMARY_ADMIN` -> `/company/account`, `REQUESTER` -> `/company/users`).
  - Bloquear acceso de `REQUESTER` a `/company/account` (y funciones administrativas) y decidir comportamiento si `PRIMARY_ADMIN` navega a `/company/users` (redirigir a `/company/account` o permitir solo si tiene rol operativo explícito).

### 4.2 Server Actions
- **Actual:** Búsqueda de `'use server'` en `apps/jat-app/app/` arrojó **0 Server Actions** en el portal corporativo actual. Todas las mutaciones corporativas pasan por API Routes o servicios en Server Components.
- **Requerido (propuesto):** Cualquier Server Action futura (ej. invitación/gestión de usuarios o configuración corporativa en `/company/account`) deberá validar `requireActiveUser()` + sub-rol corporativo `PRIMARY_ADMIN` en `company_users`.

### 4.3 APIs (`app/api/company/rides/route.ts`, `app/api/admin/companies/[companyId]/credentials/route.ts`)
- **Actual:**
  - `POST /api/company/rides`: autentica `requireActiveApiUser`, valida `assertPasswordChangeNotRequired`, llama `createCorporateRide(user.id, ...)`. No verifica capacidades por sub-rol corporativo.
  - `GET /api/company/rides`: llama `getCorporatePortalContext` y `getCompanyRides(context.company.id)` (usa `getAdminClient()` -> bypass RLS y expone todas las carreras de la empresa).
  - No existen aún APIs corporativas de administración (sucursales, usuarios, invitaciones).
- **Requerido (propuesto):**
  - `GET /api/company/rides` debe filtrar estrictamente según rol (`PRIMARY_ADMIN` empresa/matriz+sucursales autorizadas vs `REQUESTER` regla `D-039` `customer_id`).
  - Futuras APIs de `/api/company/admin/*` o `/api/company/users/*` (invitaciones, sucursales, configuración) deben exigir `PRIMARY_ADMIN` explícito.

### 4.4 RLS (`20261202000002_sec_inv_03_rls_and_jwt_cutoff_hardening.sql` y esquema `company_users`)
- **Actual:**
  - `company_users` (`types/database.types.ts` L672–697) solo tiene columnas `id`, `company_id`, `profile_id`, `created_at` (sin columna de rol corporativo, sin `is_active`, sin `customer_id`).
  - `companies_select_policy` (L100–107): `CLIENT_USER` ve la empresa donde tiene fila en `company_users` (`profile_id = auth.uid()`).
  - `company_users_select_policy` (L111–118): `CLIENT_USER` solo ve su propia fila (`profile_id = auth.uid()`), por lo que un `PRIMARY_ADMIN` **no puede** listar usuarios de su empresa vía RLS cliente hoy.
  - `customers_select_policy` (L122–129): `CLIENT_USER` solo ve `customers` con `user_id = auth.uid()` (no los contactos corporativos de la empresa vía RLS, aunque `corporate-rides.ts` consulta `customers` por `company_id`).
  - `rides_select_policy` (L186–214): `CLIENT_USER` ve **todas** las carreras de su `company_id` (`company_id IN (SELECT cu.company_id FROM company_users cu WHERE cu.profile_id = auth.uid())`), sin filtrar por `REQUESTER` (`D-039`).
- **Requerido (propuesto):**
  - Extender `company_users` (Block 4A) con rol corporativo (`PRIMARY_ADMIN`, `REQUESTER`, `LEGACY_SHARED`, etc.), estado activo y `customer_id`.
  - Ajustar RLS de `rides` (`D-039`), `company_users` (para que `PRIMARY_ADMIN` gestione miembros de su matriz/sucursales) y `companies` (visibilidad de sucursales para `PRIMARY_ADMIN`).

### 4.5 Servicios Frontend y Backend (`lib/services/auth.ts`, `lib/services/corporate-rides.ts`, `lib/services/companies.ts`)
- **Actual:**
  - `lib/services/auth.ts`: `loginWithCredentials()` convierte identificadores sin `@` a `${cleanNit}@corp.motojat.com` en el navegador (`D-034` aún no implementado).
  - `lib/services/corporate-rides.ts`: `getCorporatePortalContext()` toma `.single()` de `company_users` sin validar rol corporativo ni multi-membresía; `getCompanyRides()` usa `getAdminClient()` sin filtro de `REQUESTER`.
  - `lib/services/companies.ts`: `getCompanyUsers`, `linkCompanyUser`, `unlinkCompanyUser` operan solo desde navegador para admins internos (`SUPERADMIN`/`ADMIN`/`SUPERVISOR`).

### 4.6 Navegación y Menús (`components/layout/Sidebar.tsx`, `app/(company)/layout.tsx`)
- **Actual:**
  - `Sidebar.tsx` (L176–218) muestra los mismos 5–6 ítems a todo `CLIENT_USER`:
    1. `Mi Cuenta` (`/company/account`)
    2. `Solicitar Carrera` (`/company/rides/new`)
    3. `Historial de Carreras` (`/company/rides`)
    4. `Tickets Corporativos` (`/company/tickets`)
    5. `Usuarios & Solicitantes` (`/company/users`)
    6. `Reportes de Consumo` (`/company/reports`, si `companyReportsEnabled`)
  - `(company)/layout.tsx` solo pasa `role="CLIENT_USER"` y `companyReportsEnabled` a `DashboardLayoutClient`.
- **Requerido (propuesto):**
  - El layout y `Sidebar.tsx` deben recibir el rol/capacidades corporativas reales:
    - **`PRIMARY_ADMIN`:** menú de administración corporativa centrado en `/company/account` (y submódulos/tabs de empresa matriz, sucursales, usuarios/solicitantes, configuración, reportes si habilitado).
    - **`REQUESTER`:** menú centrado en `/company/users` (portal solicitante, solicitar carrera `/company/rides/new` o integrado, historial personal `/company/rides` o integrado, tickets `/company/tickets`), **ocultando** cualquier opción de administración de empresa o gestión de usuarios.

---

## 5. Estado de Cierre y Siguiente Paso Documentado (`2026-12-06`)

Las definiciones abiertas de esta propuesta quedaron **formalizadas** en `AIProjectMemory/DECISIONS.md` (`No implementadas`):
1. **Reasignación de `/company/users` (`D-046`):** `/company/users` pasa a ser el portal de entrada del `REQUESTER`; la gestión de usuarios/sucursales se ubica en `/company/account` (`PRIMARY_ADMIN`).
2. **Capacidad operativa de `PRIMARY_ADMIN` (`D-047`):** Administra matriz y sucursales, consulta historial consolidado (`root_company_id_snapshot`) y puede solicitar carreras con su `customer_id` canónico.
3. **Exclusividad de `/company/reports` y operaciones financieras (`D-048`):** Exclusivos de `PRIMARY_ADMIN` y roles internos autorizados de MotoJAT; denegados a `REQUESTER` y `LEGACY_SHARED`.
4. **Regla `LEGACY_SHARED` (`D-038` aclarada):** Confinado a su `company_id` original, sin privilegios administrativos ni financieros.
5. **Modelo multi-sucursal y aislamiento (`D-018` + `D-039` + `D-033` híbrida):** Membresía única por matriz (`company_users` con `customer_id` canónico único + `company_user_branches`), Variante 5a en revocación de sucursal, protección independiente de `corporate_tickets`, y secuencia acordada **Block 3 → Block 4A → Block 4B** (pendiente de autorización independiente de implementación).
