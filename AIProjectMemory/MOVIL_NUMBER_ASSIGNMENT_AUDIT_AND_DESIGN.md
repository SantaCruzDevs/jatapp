# MOVIL_NUMBER_ASSIGNMENT_AUDIT_AND_DESIGN.md
## Auditoría y Diseño: Asignación Manual, Automática y Edición de Números de Móvil (`drivers.movil_number`)

- **Fecha:** `2026-12-16`
- **Rama / Commit de referencia:** `staging` @ `be69f54d527dec380b23e85645f8f8b2adf72e7d`
- **Entorno auditado:** Código local `apps/jat-app` + catálogo Supabase Staging `sfasatzcowqwrtgsbagh` (`83/83`)
- **Estado:** **AUDITORÍA Y DISEÑO (`READ-ONLY`, PENDIENTE DE APROBACIÓN — NO IMPLEMENTADO)**

---

## 1. Informe de Auditoría del Comportamiento Actual

### Hallazgo Principal (Inconsistencia Crítica UI/API vs Trigger PostgreSQL)
1. **Creación de usuario `DRIVER` (`admin/users/page.tsx` + `POST /api/admin/users`):**
   - El modal de creación (`admin/users/page.tsx:933-942`) muestra el campo `Número de Móvil` en modo **`readOnly`** con el valor sugerido por `getNextAvailableMovilNumber()` (`lib/services/drivers.ts:118-133`), sin permitir ingreso manual.
   - Aunque `POST /api/admin/users` (`app/api/admin/users/route.ts:198-212, 270-272`) valida unicidad y envía `driverPayloadToInsert.movil_number`, el trigger `BEFORE INSERT` **`trg_drivers_assign_movil`** (`assign_next_movil_number_trigger()` en `20261006000000:26-61`) **sobrescribe incondicionalmente** `NEW.movil_number := COALESCE(v_next, 1)`.
   - **Consecuencia:** La asignación manual enviada al crear un usuario `DRIVER` o al usar `complete_driver_profile` (`admin/users/page.tsx:1043-1055`, donde el UI sí tiene `<input type="number">`) es **silenciosamente ignorada y reemplazada** por el menor entero libre en PostgreSQL.
2. **Edición posterior de `movil_number`:**
   - **No existe** endpoint, RPC ni formulario en `/admin/users` ni `/drivers` para modificar `movil_number` de un conductor ya registrado. `PATCH /api/admin/users/[userId]` (`edit_profile`) solo actualiza `public.profiles` (`full_name`, `phone`, `avatar_url`).
3. **Reactivación (`reactivate_driver` en `20261215000001`):**
   - Si el conductor está en `status = 'baja'`, intenta recuperar `v_old_movil` si sigue libre entre activos (`status != 'baja'`); si fue ocupado, asigna el menor entero libre.
   - **Brecha de concurrencia:** `reactivate_driver` **no** adquiere `pg_advisory_xact_lock(987654321)`, a diferencia de `assign_next_movil_number_trigger()`.
4. **Privilegios y RLS en `public.drivers`:**
   - `authenticated` posee `GRANT SELECT, INSERT, UPDATE, DELETE` sobre toda la tabla y todas sus columnas.
   - `drivers_update_policy` permite `UPDATE` a `SUPERADMIN`, `ADMIN`, `SUPERVISOR` y **`OPERATOR`**, bloqueando a `DRIVER` (`RF-08` cubierto por RLS, pero `OPERATOR` podría alterar `movil_number` vía PostgREST si no se protege la columna o se restringe vía trigger/RPC).

---

## 2. Inventario de Archivos, Funciones, RPCs y Tablas Involucradas

| Capa | Elemento | Ubicación / Definición | Estado Actual |
| :--- | :--- | :--- | :--- |
| **Tabla** | `public.drivers` | `movil_number integer NOT NULL`, `status CHECK ('available','busy','offline','baja')`, `21` activos / `0` baja en Staging | Activa |
| **Índice Único** | `idx_drivers_active_movil_unique` | `UNIQUE (movil_number) WHERE (status <> 'baja')` | Unicidad solo sobre activos |
| **Índice** | `idx_drivers_movil` | `btree (movil_number)` | Búsqueda general |
| **Trigger** | `trg_drivers_assign_movil` | `BEFORE INSERT` → `assign_next_movil_number_trigger()` (`pg_advisory_xact_lock(987654321)`) | Sobrescribe siempre `NEW.movil_number` |
| **RPC** | `public.reactivate_driver(uuid)` | `20261215000001` (`SUPERADMIN`, `ADMIN`, `SUPERVISOR`, `service_role`) | Sin `pg_advisory_xact_lock` |
| **Auditoría** | `public.user_lifecycle_audit_log` | `target_profile_id`, `actor_profile_id`, `action`, `previous_values`, `new_values`, `metadata` | `admin_audit_logs` no existe |
| **API** | `POST /api/admin/users` | `app/api/admin/users/route.ts` (Mode A creación + Mode B `complete_driver_profile`) | Pre-valida `movil_number`, trigger lo pisa |
| **API** | `PATCH /api/admin/users/[userId]` | `app/api/admin/users/[userId]/route.ts` (`edit_profile`) | No edita `drivers` ni `movil_number` |
| **Servicios** | `getNextAvailableMovilNumber`, `deactivateDriver`, `reactivateDriver` | `lib/services/drivers.ts` | `getNextAvailableMovilNumber` solo sugiere |
| **UI** | Modales Crear / Completar / Editar | `app/(dashboard)/admin/users/page.tsx` | Crear = `readOnly`; Editar = sin `movil_number` |

---

## 3. Riesgos y Dependencias de `movil_number`

- **Carreras (`public.rides`), liquidaciones (`driver_settlements`, `driver_obligation_events`) y favoritos (`company_favorite_drivers`):** Referencian **`drivers.id` (UUID)**, no `movil_number`. Cambiar `movil_number` preserva 100% de integridad histórica y financiera (`RF-09`).
- **Snapshots históricos (`public.ride_reassignments`):** Almacenan `previous_movil_number` y `new_movil_number` como enteros históricos del momento de reasignación; permanecen intactos.
- **Riesgo operativo con carreras en curso:** `operations/page.tsx`, `driver/page.tsx` y tickets muestran `drivers.movil_number` en vivo mediante JOIN. Modificar `movil_number` mientras `drivers.status = 'busy'` o existen carreras en `('assigned', 'ontheway')` generaría confusión operativa en despacho/conductor.
- **Riesgo de privilegios `OPERATOR`:** `drivers_update_policy` permite `UPDATE` a `OPERATOR` para cambiar estado operativo (`available`/`offline`/`baja`). Si no se protege `movil_number` contra `UPDATE` directo desde PostgREST, un `OPERATOR` autenticado podría modificarlo saltándose el BFF.

---

## 4. Arquitectura Propuesta: Asignación Automática y Manual (`RF-01..RF-03, RF-05, RF-06`)

1. **Helper SQL compartido `public._next_available_movil_number()`** (interno/privado, llamado bajo `pg_advisory_xact_lock(987654321)`):
   - Calcula el menor entero positivo `>= 1` no ocupado por ningún registro con `status <> 'baja'`.
   - Reutilizado por `assign_next_movil_number_trigger()`, `reactivate_driver(uuid)` y la nueva RPC de edición.
2. **Trigger `assign_next_movil_number_trigger()` (`BEFORE INSERT`):**
   - Adquiere `pg_advisory_xact_lock(987654321)`.
   - **Modalidad automática (`NEW.movil_number IS NULL`):** asigna `_next_available_movil_number()`.
   - **Modalidad manual (`NEW.movil_number IS NOT NULL`):** valida que `NEW.movil_number >= 1` (`22023`) y que no exista en `drivers WHERE status <> 'baja'` (`23505` con mensaje claro `"El número de móvil #X ya está asignado a otro conductor activo"`), **preservando `NEW.movil_number` sin sobrescribirlo**.
3. **Unicidad propuesta (confirmar regla de negocio):**
   - Mantener `idx_drivers_active_movil_unique` (`WHERE status <> 'baja'`) para compatibilidad con baja/reutilización (`20261006000000`), evitando que un número de un conductor dado de `baja` bloquee indefinidamente el alta de nuevos conductores.
   - *(Alternativa estricta: índice único global `UNIQUE(movil_number)` impediría reutilizar números de conductores dados de `baja`; no se recomienda porque rompería `deactivateDriver`/`reactivateDriver`.)*
4. **UI y API (`admin/users/page.tsx` + `POST /api/admin/users`):**
   - Selector explícito de modalidad en creación y `complete_driver_profile`: **`Automático`** (envía `movil_mode: 'auto'`, omitiendo `movil_number`) vs **`Manual`** (habilita input numérico entero `>= 1` y envía `movil_mode: 'manual', movil_number`).
   - En `complete_driver_profile`, admitir también `Automático` o `Manual` (hoy obliga a escribir un número que luego el trigger pisa).

---

## 5. Propuesta para Edición Posterior (`RF-04, RF-07, RF-08, RF-09`)

1. **Nueva RPC `public.update_driver_movil_number_atomic(p_driver_id uuid, p_new_movil_number int, p_reason text DEFAULT NULL)` (`SECURITY DEFINER`):**
   - Valida `auth.uid() IS NOT NULL`, `auth.role() <> 'service_role'`, `is_active_account() IS TRUE` y `get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR')` (`42501` en otro caso).
   - Adquiere `pg_advisory_xact_lock(987654321)` y bloquea la fila `drivers WHERE id = p_driver_id FOR UPDATE`.
   - Valida `p_new_movil_number >= 1` (`22023`).
   - Si el conductor tiene `status = 'busy'` o existen filas en `public.rides` con `driver_id = p_driver_id AND status IN ('assigned', 'ontheway')`, rechaza la operación (`P0001`: `"No se puede cambiar el número de móvil mientras el conductor tenga carreras en curso."`).
   - Si `p_new_movil_number = v_old_movil`, retorna idempotente sin mutar ni duplicar auditoría.
   - Verifica disponibilidad entre conductores activos (`status <> 'baja' AND id <> p_driver_id`), rechazando con mensaje claro si está ocupado.
   - Actualiza `drivers.movil_number = p_new_movil_number, updated_at = now()`.
   - Registra auditoría en `user_lifecycle_audit_log` (cuando `profile_id IS NOT NULL`, con `action = 'PROFILE_UPDATED'`, `previous_values = { movil_number: old }`, `new_values = { movil_number: new }`, `metadata = { scope: 'driver_movil_update', driver_id }`, `reason`).
2. **Protección de columna en BD:** Trigger `BEFORE UPDATE` sobre `public.drivers` que rechace cambios directos en `movil_number` si no provienen de una RPC autorizada (`current_setting('jat.allow_driver_movil_update', true) = 'on'`), cerrando la brecha donde `OPERATOR` posee `drivers_update_policy`.
3. **Endpoint BFF y UI:**
   - Nuevo endpoint o acción en `PATCH /api/admin/users/[userId]` (`action: 'update_movil_number'`) o `PATCH /api/drivers/[driverId]/movil`, invocado desde el modal de edición en `/admin/users` (sección Ficha de Motoquero cuando `role === 'DRIVER'`).

---

## 6. Matriz de Permisos por Rol (Propuesta)

| Rol | Ver `movil_number` | Asignar Auto / Manual (Alta y `complete_driver_profile`) | Editar `movil_number` posterior | Modificar `movil_number` propio |
| :--- | :---: | :---: | :---: | :---: |
| **`SUPERADMIN`** | Sí | **Sí** | **Sí** | N/A |
| **`ADMIN`** | Sí | **Sí** | **Sí** | N/A |
| **`SUPERVISOR`** | Sí | **Sí** *(confirmar con producto si mantiene paridad con alta)* | **Sí** *(o solo `SUPERADMIN`/`ADMIN` según defina producto)* | N/A |
| **`OPERATOR`** | Sí | No | **No** (bloqueado por RPC y trigger de columna) | N/A |
| **`DRIVER`** | Sí (propio) | No | No | **No (`RF-08`)** |
| **`CLIENT_USER`** | Solo en carreras propias | No | No | No |

---

## 7. Estrategia de Integridad, Concurrencia y Auditoría

- **Serialización única (`pg_advisory_xact_lock(987654321)`):** Compartida entre `assign_next_movil_number_trigger()`, `reactivate_driver(uuid)` y `update_driver_movil_number_atomic(...)` + respaldo duro en `idx_drivers_active_movil_unique`.
- **No reasignación automática:** Los números ya asignados a conductores activos nunca se recalculan ni reordenan automáticamente al insertar o editar otros conductores.
- **Auditoría completa:** Registro en `user_lifecycle_audit_log` para alta (`CREATED` ya registra `movil_number` en `metadata`), reactivación (`PROFILE_UPDATED`) y edición posterior (`previous_values.movil_number`, `new_values.movil_number`, `actor_profile_id`, `created_at`, `reason`).

---

## 8. Propuesta de Pruebas

- **PostgreSQL 17 (`DB` + `DB_RB`):**
  1. Inserción automática (`movil_number NULL`) asigna menor hueco libre sin pisar números altos asignados manualmente (ej. `#50` manual + siguiente auto = `#1` o `#2`).
  2. Inserción manual (`movil_number = 50`) conserva `#50`; segundo intento manual con `#50` falla (`23505`).
  3. Reutilización tras `baja`: baja de `#50` permite asignar `#50` manual a otro o recuperarlo al reactivar si sigue libre; si fue tomado, reactivación asigna menor hueco libre.
  4. Concurrencia (`Promise.all`): dos inserciones automáticas simultáneas y dos manuales simultáneas con el mismo número → `1` éxito / `1` rechazo limpio sin colisiones.
  5. `update_driver_movil_number_atomic`: `SUPERADMIN`/`ADMIN` `PASS`; `OPERATOR`/`DRIVER`/`anon`/`service_role` rechazados `42501`; conductor `busy` o con carrera `assigned`/`ontheway` rechazado; `UPDATE` directo de `movil_number` por `OPERATOR` bloqueado por trigger; auditoría verificada en `user_lifecycle_audit_log`; rollback exacto en `DB_RB`.
- **Unitarias / API / UI:** Contrato `POST /api/admin/users` (auto/manual), endpoint edición, `tsc`, `eslint`, `next build`.
- **E2E en Preview (`be69f54+`):** Alta `DRIVER` manual + auto, rechazo duplicado, edición posterior y verificación de que carreras históricas y `driver_id` permanecen intactos.

---

## 9. Propuesta de Nueva Decisión para `DECISIONS.md` (PENDIENTE DE APROBACIÓN)

> **Propuesta `D-063` (Estado: `PENDIENTE DE APROBACIÓN`):**
> **Asignación Manual, Automática y Edición Posterior de `drivers.movil_number`:**
> (1) Conservar unicidad activa (`idx_drivers_active_movil_unique` `WHERE status <> 'baja'`) para permitir reutilización controlada tras baja sin alterar conductores activos;
> (2) `trg_drivers_assign_movil` asigna automáticamente el menor entero libre solo cuando `NEW.movil_number IS NULL` y respeta/valida valores manuales `>= 1` bajo `pg_advisory_xact_lock(987654321)` (reemplazando el comportamiento actual que sobrescribe siempre `NEW.movil_number`);
> (3) Unificar el cálculo automático con `reactivate_driver(uuid)` bajo el mismo `pg_advisory_xact_lock`;
> (4) Habilitar edición posterior exclusivamente vía RPC `update_driver_movil_number_atomic` para roles administrativos autorizados (`SUPERADMIN`, `ADMIN` y opcionalmente `SUPERVISOR` según confirmación), bloqueada cuando el conductor tenga carreras en curso (`busy` / `assigned` / `ontheway`), con protección por trigger contra `UPDATE` directo de `OPERATOR`/`DRIVER` y trazabilidad en `user_lifecycle_audit_log` sin modificar `drivers.id` ni carreras históricas.

---

## 10. Estimación del Alcance de Implementación

- **1 migración SQL + 1 rollback exacto:** `~180–220` líneas SQL (`_next_available_movil_number`, actualización de `assign_next_movil_number_trigger`, actualización `reactivate_driver` con lock, `update_driver_movil_number_atomic`, trigger guard de columna `movil_number`).
- **Backend (`apps/jat-app/app/api/admin/users/**`):** Ajuste de validación `movil_mode` en `POST /api/admin/users` y acción `update_movil_number` en `PATCH /api/admin/users/[userId]`.
- **Servicios y UI (`lib/services/users.ts`, `admin/users/page.tsx`):** Selector Automático/Manual en modales de alta/completar ficha y campo editable de `movil_number` + motivo en modal de edición.
- **Pruebas:** Nueva suite PG17 dedicada + pruebas unitarias/API + verificación `tsc`/`lint`/`build`.
