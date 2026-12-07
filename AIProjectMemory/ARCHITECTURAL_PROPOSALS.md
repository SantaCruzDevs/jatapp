# ARCHITECTURAL_PROPOSALS.md — Propuestas Funcionales y Arquitectónicas Pendientes

> **Estado:** **MIXTO — Sección 1 (Portal Corporativo / Identidad) FORMALIZADA en `DECISIONS.md` (`2026-12-06`, `No implementada`); Secciones 3 y 4 permanecen como PROPUESTAS PENDIENTES DE APROBACIÓN FORMAL**
> **Última actualización:** `2026-12-06`
> **Commit de referencia:** `d5ae4aa8ac818a1f8eddeb2f9b313122335974d5` (rama `staging`)
> **Advertencia:** Las Secciones 3 y 4 no constituyen decisiones aprobadas ni autorizan implementación. Las decisiones aprobadas (`D-018`, `D-033`, `D-038`, `D-039`, `D-046`–`D-048`) están registradas en `AIProjectMemory/DECISIONS.md` en estado **`No implementada`** / **`Parcial`** y esperan autorización independiente de implementación.

---

## 1. Portal Corporativo: `PRIMARY_ADMIN` y `REQUESTER` *(Formalizada `2026-12-06` en `D-018`, `D-033`, `D-038`, `D-039`, `D-046`–`D-048` — No implementada)*

Ver detalle de impacto por ruta/archivo en `AIProjectMemory/CORPORATE_NAVIGATION_ARCHITECTURE_PROPOSAL.md`.

### 1.1 Rutas de Entrada Exclusivas (`D-046`–`D-048`, Sin `/company/admin`)

No se creará una ruta `/company/admin`. Conforme a `D-046`, `D-047` y `D-048` (**decisiones aprobadas el `2026-12-06`, estado de implementación: `No implementada`**), la arquitectura de navegación define exclusivamente dos destinos de entrada:

| Rol Corporativo (`D-046`, no implementado) | Ruta de Entrada | Responsabilidades | Restricciones |
| :--- | :--- | :--- | :--- |
| **`PRIMARY_ADMIN`** | `/company/account` | • Administrar empresa matriz y sucursales (`D-047`).<br>• Gestionar usuarios, solicitantes y accesos.<br>• Consultar historial consolidado (`root_company_id_snapshot`) y solicitar carreras (`D-047`).<br>• Reportes y operaciones financieras (`D-048`). | Restringido a su empresa matriz y sucursales hijas autorizadas. |
| **`REQUESTER`** | `/company/users` | • Solicitar carreras en sucursales autorizadas (`D-018`).<br>• Consultar su historial personal y tickets propios (`D-039`).<br>• Consultar estados y seguimiento de sus solicitudes. | • **No** administra empresa ni otros usuarios.<br>• **No** accede a `/company/account`, reportes, operaciones financieras (`D-048`) ni carreras de terceros (`D-039`). |

### 1.2 Identidad Corporativa y Autenticación *(Formalizada en `D-033` ajustada + `D-034`/`D-035` + `D-038` — No implementada)*

- El administrador matriz (`PRIMARY_ADMIN`) utiliza prioritariamente su **correo real** en `auth.users.email`, vinculado mediante `profile_login_aliases` (`EMAIL` y `NIT`, donde el NIT identifica a la empresa) hacia la misma cuenta `PRIMARY_ADMIN` (resolución 100% server-side `D-034`, inequívoca `D-035`).
- Los solicitantes (`REQUESTER`) ingresan utilizando el **correo con el que fueron invitados** (`D-026`, `D-037`).
- Únicamente cuando una empresa carece de correo real registrado, se usa `corp-{companyId}@internal.motojat.com` en `auth.users.email` (`D-033` híbrida, no expuesto al cliente y actualizable al registrar correo real).
- Mantener separados los permisos administrativos (`PRIMARY_ADMIN`, `D-047`/`D-048`) y los de solicitantes (`REQUESTER`, `D-039`/`D-046`), preservando `D-038` (`LEGACY_SHARED` confinado a su `company_id` original, sin acceso financiero ni admin).

---

## 2. Bloqueo Crítico de Seguridad: Aislamiento de Carreras por Solicitante

> **BLOQUEO PRIORITARIO:** El portal de solicitantes (`/company/users`) **NO debe habilitarse** hasta garantizar que cada `REQUESTER` solamente pueda consultar y gestionar las carreras que le corresponden. **La separación por empresa (`company_id`) no sustituye el aislamiento por solicitante.**

### Dependencias Verificadas que Deben Corregirse Antes de Habilitar `/company/users`

1. **Esquema `public.company_users` (`types/database.types.ts`):** Hoy solo contiene `id`, `company_id`, `profile_id`, `created_at`. Carece de sub-rol corporativo (`PRIMARY_ADMIN`, `REQUESTER`, `LEGACY_SHARED`), estado activo de membresía y vínculo `customer_id`.
2. **Servicio Backend (`apps/jat-app/lib/services/corporate-rides.ts`):** `getCompanyRides(companyId)` utiliza `getAdminClient()` (`service_role`, bypass de RLS) y filtra únicamente `.eq('company_id', companyId)`, devolviendo **todas** las carreras de la empresa sin aislar por solicitante (`D-039`).
3. **API (`apps/jat-app/app/api/company/rides/route.ts`):** `GET /api/company/rides` delega directamente en `getCompanyRides(context.company.id)` sin verificar sub-rol ni filtrar por `REQUESTER` / `customer_id`.
4. **Supabase RLS (`20261202000002_sec_inv_03_rls_and_jwt_cutoff_hardening.sql`):**
   - `rides_select_policy` permite a cualquier `CLIENT_USER` leer **todas** las carreras de su `company_id` (`company_id IN (SELECT cu.company_id FROM company_users cu WHERE cu.profile_id = auth.uid())`).
   - `company_users_select_policy` solo permite `profile_id = auth.uid()`, impidiendo que `PRIMARY_ADMIN` liste miembros sin ampliación controlada.
   - `customers_select_policy` solo permite `user_id = auth.uid()`.
5. **Prevención de acceso cruzado (`D-039`):** Aplicar filtro estricto `rides.customer_id = active_membership.customer_id` dentro de membresía activa y `rides.root_company_id_snapshot` coincidente; **prohibido** usar `created_by = auth.uid()` como bypass de historial personal.
6. **Guardias de navegación (`middleware.ts`, `app/(company)/layout.tsx`, `Sidebar.tsx`, `app/page.tsx`, `login/page.tsx`, `force-password-change/page.tsx`):** Hoy redirigen de forma plana a todo `CLIENT_USER` hacia `/company/account`.

---

## 3. Motor Geográfico y Tarifario (Propuesta Pendiente)

### 3.1 Flujo Funcional Propuesto

1. **Construcción de solicitud:** Buscar dirección de origen o fijar marcador en mapa; buscar/seleccionar destino (o ruta fija de `company_destinations`); agregar `0..N` paradas intermedias; editar, eliminar y reordenar paradas; visualizar el recorrido completo en el mapa.
2. **Cálculo en backend:** El motor geográfico calcula distancia total (`distance_km`), duración estimada, geometría de la ruta e información estructurada de origen, destino y paradas.
3. **Precedencia tarifaria:**
   - Si aplica una ruta fija autorizada en `company_destinations` (`OWN > INHERITED` vía `resolve_effective_corporate_fare`), aplicar la tarifa contractual.
   - En caso contrario, calcular en backend con la fórmula aprobada **`D-011`**:
     `MAX(8, 8 + MAX(0, distance_km - 2) * 0.40)` (Bs 8 base incluye 2 km, +Bs 0.40/km adicional, mínimo Bs 8, redondeo a 2 decimales, configurable por `SUPERADMIN`). *(Estado `D-011`: APROBADA, todavía no implementada).*
4. **Cotización y aceptación (`D-021`, `D-022`, `D-024`):**
   - El cliente visualiza el precio calculado **antes** de crear la carrera definitiva.
   - Vigencia configurable con valor inicial de **15 minutos** (`D-022`).
   - Si **acepta**, se crea la carrera en `rides` con tarifa confirmada y precio bloqueado (`D-024`).
   - Si **rechaza**, no se crea la carrera definitiva ni se genera cuenta por cobrar (`D-021`).
5. **Seguridad:** El navegador **no** puede modificar arbitrariamente precio, distancia, duración, geometría ni estado de aceptación. El servidor debe verificar la cotización y ejecutar la aceptación y creación de `rides` de forma transaccional.
6. **Fallo de cálculo (`D-023`):** Si el servicio geográfico no puede calcular la ruta, **no** inventar tarifa ni usar `0.00` como tarifa confirmada; permitir cotización manual desde Central (`confirm_ride_fare_atomic`), y el cliente deberá aceptar o rechazar el precio manual antes de crear la carrera definitiva.

### 3.2 Proveedores Geográficos (Propuesta Técnica Pendiente — `D-031`)

- **MapLibre GL JS** para visualización cartográfica.
- **OSRM** para routing vehicular (distancia, duración, geometría).
- **Nominatim o Photon** para geocodificación y autocompletado.
- Evaluar **autohospedaje** (extracto OSM de Bolivia); **prohibido** utilizar servidores públicos de demostración como infraestructura de producción (`D-013`, `D-031` pendiente).

### 3.3 Relación entre Tarifa y Despacho

- **Aceptar el precio NO significa autorizar operativamente el despacho.**
- Al aceptar el costo calculado, la carrera se crea en `rides` con `fare_status = 'confirmed'`, ingresa directamente al **Kanban de despacho** sin requerir aprobación manual adicional de tarifa por Central, y queda sujeta a las reglas operativas de despacho. Central conserva sus facultades de gestión y asignación.

### 3.4 Cuestiones Comerciales / Técnicas Sin Resolver

1. Recargo por paradas intermedias (monto fijo por parada vs. solo distancia sumada) y si agregar paradas invalida una tarifa fija de `company_destinations`.
2. Tolerancia de coincidencia entre ruta fija contractual y selección por coordenadas en mapa.
3. Política ante modificación de ruta posterior a la aceptación (re-cotización obligatoria `D-024` vs. sobrecargo operativo).
4. Elegibilidad de `Ticket` en rutas dinámicas (`D-019`, pendiente).

---

## 4. Motor de Asignación de Motoqueros (Propuesta Pendiente)

> **Estado:** **PROPUESTA PENDIENTE DE APROBACIÓN FORMAL** (switches `SUPERADMIN`, motor automático y flujo de rechazo no son decisiones aprobadas aún).

### 4.1 Modo Manual Predeterminado (Comportamiento Actual Preservado)

1. La carrera ingresa al Kanban (`Pendientes de asignación`).
2. El operador selecciona al motoquero y se comunica telefónicamente con él.
3. La asignación se considera aprobada y la carrera pasa a `Asignadas`.
4. En modo manual, el motoquero **no** tiene opción de rechazo desde la aplicación. **No modificar este comportamiento.**

### 4.2 Controles `SUPERADMIN` Propuestos (2 Switches Independientes)

- **Switch 1 — Asignación automática** *(deshabilitado por defecto)*:
  - Deshabilitado: opera asignación manual actual.
  - Habilitado: el motor intenta asignar automáticamente; Central conserva intervención y reasignación manual.
- **Switch 2 — Permitir rechazo de carreras por motoqueros** *(deshabilitado por defecto)*:
  - Solo tiene efecto cuando el Switch 1 está habilitado.
  - Nunca altera el modo manual.

### 4.3 Criterios de Elegibilidad y Modos Automáticos

- **Criterios del motor:** motoquero activo, disponibilidad confirmada, conexión/actividad reciente, ubicación reciente, cercanía al punto de recogida, ausencia de otra carrera incompatible (`ontheway`), elegibilidad operativa. Motoqueros sin conexión o con ubicación desactualizada no son elegibles.
- **Automática SIN rechazo:** el sistema asigna al motoquero elegible sin opción de rechazo en app; si no hay elegibles, pasa a `Pendientes de asignación` para intervención manual de Central.
- **Automática CON rechazo:** se crea una asignación **pendiente de aceptación** (no definitiva), se notifica al motoquero con tiempo límite de respuesta; si acepta, pasa a `Asignadas`; si rechaza o vence el timeout, intenta con el siguiente elegible; si se agotan alternativas, pasa a `Pendientes de asignación`.

### 4.4 Reglas de Kanban Propuestas

| Situación | Resultado en Kanban |
| :--- | :--- |
| Manual, todavía sin motoquero | **Pendientes de asignación** |
| Manual, operador asigna | **Asignadas** |
| Automática, asignación exitosa | **Asignadas** |
| Automática, sin elegibles | **Pendientes de asignación** |
| Automática, aceptación pendiente | **Estado de asignación pendiente** (según diseño definitivo; no mostrar como asignada definitiva) |
| Reasignación manual | **Asignadas** |

### 4.5 Integridad y Auditoría Requerida

- Prevenir asignaciones simultáneas incompatibles mediante bloqueo atómico en BD.
- Registrar en auditoría: motoquero seleccionado, fecha/hora de intento y notificación, aceptación/rechazo/vencimiento, motivo de rechazo, número de intentos, reasignaciones e intervenciones de Central.
