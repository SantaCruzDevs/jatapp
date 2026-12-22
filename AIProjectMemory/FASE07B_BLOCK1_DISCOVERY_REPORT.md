# FASE 07B — BLOQUE 1: DISCOVERY TÉCNICO (ESQUEMA, STORAGE Y RPCs ATÓMICAS)

- **Fecha:** `2026-12-22`
- **Modalidad:** `DISCOVERY — READ-ONLY` (sin migraciones, sin escritura SQL, sin buckets, sin cambios de código)
- **Baseline Git:** Rama `staging` · `HEAD = b51bcb5c7ab2be3c79db2cdc2b1c2ee020d430cc`
- **Entorno inspeccionado (`READ-ONLY`):** Supabase Staging (`sfasatzcowqwrtgsbagh`)
- **Decisiones base:** `D-064` a `D-070`, `D-040`, `D-055`, `D-060`, `D-063`.

---

## 1. Hallazgos del Esquema Actual en Staging (`sfasatzcowqwrtgsbagh`)

Inspección directa en PostgreSQL Staging (`information_schema.columns`, `pg_constraint`, `pg_indexes`, `pg_trigger`, `pg_policies`):

1. **`public.drivers` (`10` columnas):**
   - `id` (`uuid PK`), `profile_id` (`uuid NULL`, FK `ON DELETE SET NULL`, **sin índice `UNIQUE`**), `movil_number` (`integer NOT NULL`), `vehicle_type` (`varchar NOT NULL`, valores en uso `'Moto'`/`'Motocicleta'`), `vehicle_plate` (`varchar NOT NULL`), `zone` (`varchar NOT NULL`, **sin `DEFAULT`**), `rating` (`numeric DEFAULT 5.00`, `CHECK 1.00..5.00`), `status` (`varchar DEFAULT 'available'`, `CHECK ('available','busy','offline','baja')`), `created_at`, `updated_at`.
   - **Discrepancia clave:** `drivers` **no** almacena `vehicle_brand`, `vehicle_model`, `vehicle_displacement_cc`, `national_id`, `blood_type` ni `emergency_contact_*`. Esos datos residirán en `public.driver_registration_requests` (y los operativos mínimos se proyectarán a `profiles` + `drivers`).
   - **Discrepancia clave (`zone`):** `drivers.zone` es `NOT NULL` sin default; `approve_driver_registration_request` debe recibir `p_zone` (default `'Sin asignar'` o `'Centro'`) para no fallar por `23502`.
2. **Implementación real de `D-063` en `public.drivers`:**
   - Índice único parcial: `idx_drivers_active_movil_unique ON public.drivers (movil_number) WHERE status <> 'baja'`.
   - Triggers activos: `trg_drivers_assign_movil` (`assign_next_movil_number_trigger()`, usa `pg_advisory_xact_lock(987654321)`), `trg_protect_driver_movil_update` (`protect_driver_movil_number_update`), `trg_drivers_updated_at`.
3. **`public.user_lifecycle_audit_log` (`10` columnas):**
   - `id` (`uuid PK`), `audit_seq` (`bigint NOT NULL`, **sin `DEFAULT`** -> se calcula `COALESCE(MAX(audit_seq), 0) + 1` tras `FOR UPDATE` en `profiles`), `target_profile_id` (`uuid NOT NULL`), `actor_profile_id` (`uuid NOT NULL`), `action` (`text NOT NULL`), `reason`, `previous_values` (`jsonb`), `new_values` (`jsonb`), `metadata` (`jsonb NOT NULL DEFAULT '{}'`), `created_at`.
   - **Constraint crítico encontrado:** `user_lifecycle_audit_log_action_check`:
     `CHECK (action = ANY (ARRAY['CREATED','PASSWORD_RESET','DEACTIVATED','REACTIVATED','ROLE_CHANGED','PROFILE_UPDATED']))`.
     *No admite `'ONBOARDING_APPROVED'` ni `'ONBOARDING_REJECTED'` a menos que se amplíe el `CHECK` en Bloque 1 o se reutilicen `'ROLE_CHANGED'` / `'PROFILE_UPDATED'`.*
4. **`public.profiles` (`16` columnas):**
   - Triggers activos: `trg_protect_profile_security_columns`, `trg_enforce_profile_update_security`, `trg_profiles_updated_at`.
   - Políticas RLS: `profiles_select_policy`, `profiles_update_policy`, `profiles_insert_policy`, `profiles_delete_policy` (todas protegidas por `is_active_account()`).
5. **Storage actual (`storage.buckets` y `storage.objects`):**
   - Buckets: `avatars` (`public = true`), `company-contracts` (`public = false`).
   - Políticas en `storage.objects`: 4 políticas para `company-contracts` restringidas a `authenticated` + roles internos (`SUPERADMIN`, `ADMIN`, `SUPERVISOR`, `OPERATOR`) / `CLIENT_USER` por carpeta.

---

## 2. Arquitectura Propuesta del Bloque 1

- **Modelo A (`D-064`):** El aspirante autenticado (`auth.uid()`, `profiles.role = 'CLIENT_USER'`, `is_active = false`) opera **exclusivamente** a través de endpoints BFF (`/api/onboarding/driver/*`, futuro Bloque 2) que usan `service_role` para leer/escribir su `driver_registration_requests` y emitir Signed URLs en `driver-onboarding-docs`.
- **Aislamiento total de tablas operativas:** `public.driver_registration_requests` tiene `ENABLE ROW LEVEL SECURITY` sin políticas permisivas para `anon` ni `authenticated` operativo.
- **Transiciones críticas (`submit`, `approve`, `reject`):** Ejecutadas mediante RPCs `SECURITY DEFINER` con `REVOKE ALL FROM PUBLIC, anon, authenticated` y `GRANT EXECUTE ... TO service_role` (invocadas únicamente desde BFF autenticado).

---

## 3. Modelo de Datos y Diccionario de Columnas (`public.driver_registration_requests`)

| Columna | Tipo | Nulable | Default / Restricción | Descripción |
| :--- | :--- | :---: | :--- | :--- |
| `id` | `uuid` | NO | `gen_random_uuid()` PK | Identificador único del intento. |
| `user_id` | `uuid` | NO | FK `auth.users(id) ON DELETE CASCADE` | Identidad del aspirante (`auth.uid()`). |
| `requested_role` | `text` | NO | `'DRIVER' CHECK (requested_role = 'DRIVER')` | Rol solicitado (extensible en el futuro). |
| `attempt_number` | `integer` | NO | `1 CHECK (attempt_number >= 1)` | Número secuencial de intento del usuario (`D-066`). |
| `previous_request_id` | `uuid` | SÍ | FK `driver_registration_requests(id)` | Enlace al intento `REJECTED` previo (`D-066`). |
| `status` | `text` | NO | `'DRAFT' CHECK ('DRAFT','PENDING','IN_REVIEW','APPROVED','REJECTED','CANCELLED')` | Estado del expediente. |
| `full_name` | `text` | SÍ | — | Nombre completo (`3..120` chars en submit). |
| `national_id` | `text` | SÍ | — | CI / DNI normalizado (`5..20` chars en submit). |
| `birth_date` | `date` | SÍ | — | Fecha nacimiento (`>= 18` años en submit). |
| `phone` | `text` | SÍ | — | Teléfono personal (`8..15` dígitos en submit). |
| `blood_type` | `text` | SÍ | `CHECK (blood_type IN ('O+','O-','A+','A-','B+','B-','AB+','AB-'))` | Grupo sanguíneo (`D-065`). |
| `driver_photo_path` | `text` | SÍ | — | Ruta exacta en `driver-onboarding-docs`. |
| `moto_photo_path` | `text` | SÍ | — | Ruta exacta en `driver-onboarding-docs`. |
| `moto_brand` | `text` | SÍ | — | Marca de motocicleta (`D-065`). |
| `moto_model` | `text` | SÍ | — | Modelo de motocicleta (`D-065`). |
| `moto_displacement_cc` | `integer` | SÍ | `CHECK (moto_displacement_cc BETWEEN 50 AND 2500)` | Cilindrada en cc (`D-065`). |
| `moto_plate` | `text` | SÍ | — | Placa normalizada uppercase (`D-065`). |
| `emergency_contact_name` | `text` | SÍ | — | Nombre contacto emergencia (`D-065`). |
| `emergency_contact_phone` | `text` | SÍ | — | Teléfono emergencia (`D-065`). |
| `emergency_contact_relation` | `text` | SÍ | — | Parentesco (`D-065`). |
| `metadata` | `jsonb` | NO | `'{}'::jsonb` | Extensibilidad futura. |
| `submitted_at` | `timestamptz` | SÍ | — | Marca de envío `DRAFT -> PENDING`. |
| `reviewed_by` | `uuid` | SÍ | FK `public.profiles(id)` | Administrador revisor (`D-066`, `D-070`). |
| `reviewed_at` | `timestamptz` | SÍ | — | Fecha de aprobación/rechazo. |
| `rejection_reason` | `text` | SÍ | — | Motivo obligatorio en `REJECTED` (`D-066`). |
| `assigned_movil_number` | `integer` | SÍ | — | Móvil asignado en `APPROVED` (`D-063`). |
| `created_at` | `timestamptz` | NO | `now()` | Creación del registro. |
| `updated_at` | `timestamptz` | NO | `now()` | Actualizado por trigger `update_updated_at_column()`. |

---

## 4. Índices, Relaciones y Restricciones

- `UNIQUE (user_id) WHERE status IN ('DRAFT', 'PENDING', 'IN_REVIEW')` — un único intento vigente por solicitante.
- `UNIQUE (user_id, attempt_number)` — secuencia determinista de intentos históricos.
- `UNIQUE (upper(btrim(national_id))) WHERE status IN ('PENDING', 'IN_REVIEW', 'APPROVED')` — previene colisiones de CI.
- `UNIQUE (upper(btrim(moto_plate))) WHERE status IN ('PENDING', 'IN_REVIEW', 'APPROVED')` — previene colisiones de placa entre solicitudes.
- `INDEX (status, submitted_at ASC)` — cola eficiente para `/admin/users`.

---

## 5. Estados y Transiciones

- `DRAFT -> PENDING`: vía `submit_driver_registration_request` (solo si **todos** los campos `D-065` y ambas fotos en `storage.objects` existen).
- `PENDING -> IN_REVIEW` (opcional) / `PENDING | IN_REVIEW -> APPROVED`: vía `approve_driver_registration_request` (`D-070`).
- `PENDING | IN_REVIEW -> REJECTED`: vía `reject_driver_registration_request` (`D-066`).
- `REJECTED -> nuevo intento DRAFT (attempt_number + 1, previous_request_id)`: sin modificar la fila `REJECTED` histórica.
- `DRAFT -> CANCELLED`: cancelación de borrador.

---

## 6. Diseño de RPCs (`SECURITY DEFINER`, `SET search_path = pg_catalog, public, storage, pg_temp`)

1. **`public.submit_driver_registration_request(p_request_id UUID, p_user_id UUID)`:**
   - Bloquea la fila con `FOR UPDATE`. Verifica `user_id = p_user_id` y `status = 'DRAFT'`.
   - Verifica perfil `role = 'CLIENT_USER'`, `is_active = FALSE`, `deactivated_at IS NULL`.
   - Valida **todos** los campos `D-065` (incluyendo edad `>= 18` años, `blood_type`, `moto_displacement_cc`, `emergency_contact_phone <> phone`).
   - Verifica no colisión de `moto_plate` contra `public.drivers` (`status <> 'baja'`) ni `national_id`/`moto_plate` en otras solicitudes activas.
   - Verifica existencia real en `storage.objects` (`bucket_id = 'driver-onboarding-docs'`, `name = driver_photo_path` y `name = moto_photo_path`, prefijo `{p_user_id}/{p_request_id}/`, `metadata->>'mimetype' IN ('image/jpeg','image/png','image/webp')` y tamaño `<= 5242880`).
   - Actualiza `status = 'PENDING'`, `submitted_at = clock_timestamp()`.
2. **`public.approve_driver_registration_request(p_request_id UUID, p_actor_id UUID, p_movil_mode TEXT DEFAULT 'auto', p_movil_number INTEGER DEFAULT NULL, p_zone TEXT DEFAULT 'Centro')`:**
   - **Todo en una única transacción (`D-070`):**
     1. Bloquea solicitud (`FOR UPDATE`) y verifica `status IN ('PENDING', 'IN_REVIEW')` (si no -> `409`/error).
     2. Bloquea perfil del aprobador (`p_actor_id`) y verifica `is_active = TRUE` y `role IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR')`.
     3. Bloquea perfil del solicitante (`p_user_id`) con `FOR UPDATE`; verifica `role = 'CLIENT_USER'`, `is_active = FALSE`, `deactivated_at IS NULL`, y que **no** exista ya fila en `public.drivers WHERE profile_id = v_req.user_id`.
     4. Valida `p_movil_mode` (`'auto'` o `'manual'`). Si `'manual'`, valida `p_movil_number >= 1` y disponibilidad (`status <> 'baja'`).
     5. Actualiza `public.profiles`: `role = 'DRIVER'`, `is_active = TRUE`, `full_name = v_req.full_name`, `phone = v_req.phone`.
     6. Inserta en `public.drivers`: `profile_id = v_req.user_id`, `movil_number = CASE WHEN p_movil_mode = 'manual' THEN p_movil_number ELSE NULL END` (dispara `trg_drivers_assign_movil` `D-063`), `vehicle_type = 'Moto'`, `vehicle_plate = upper(btrim(v_req.moto_plate))`, `zone = COALESCE(NULLIF(btrim(p_zone), ''), 'Centro')`, `rating = 5.00`, `status = 'offline'` (`D-068`).
     7. Actualiza `driver_registration_requests`: `status = 'APPROVED'`, `reviewed_by = p_actor_id`, `reviewed_at = clock_timestamp()`, `assigned_movil_number = v_assigned_movil`.
     8. Inserta en `public.user_lifecycle_audit_log` (calculando `audit_seq = COALESCE(MAX(audit_seq), 0) + 1`).
3. **`public.reject_driver_registration_request(p_request_id UUID, p_actor_id UUID, p_reason TEXT)`:**
   - Bloquea solicitud (`FOR UPDATE`), verifica `status IN ('PENDING', 'IN_REVIEW')`, RBAC del aprobador (`SUPERADMIN`/`ADMIN`/`SUPERVISOR`), `length(btrim(p_reason)) BETWEEN 10 AND 500`, actualiza `status = 'REJECTED'`, `rejection_reason`, `reviewed_by`, `reviewed_at`, y registra en `user_lifecycle_audit_log`. `profiles.is_active` permanece `FALSE`.

---

## 7. Diseño Storage / RLS y Matriz RBAC

- **Bucket:** `driver-onboarding-docs` (`public = false`, `file_size_limit = 5242880`, `allowed_mime_types = ARRAY['image/jpeg','image/png','image/webp']`).
- **Rutas:** `{user_id}/{request_id}/driver_photo.{ext}` y `{user_id}/{request_id}/moto_photo.{ext}`.
- **Políticas `storage.objects`:** Sin acceso público ni `authenticated` directo; todas las subidas y lecturas usan **Signed URLs** (`60–120 s`) emitidas por el BFF (`service_role`).
- **Prevención de sustitución tras `PENDING`:** El endpoint `/api/onboarding/driver/upload-url` y cualquier actualización de paths solo operan cuando `status = 'DRAFT'`; una vez en `PENDING`/`IN_REVIEW`/`APPROVED`, el expediente queda bloqueado contra cambios del aspirante.
- **Matriz RBAC:** `SUPERADMIN`, `ADMIN`, `SUPERVISOR` pueden revisar/aprobar/rechazar; `OPERATOR`, `DRIVER`, `CLIENT_USER` reciben `403`.

---

## 8. Riesgos, Dependencias y Decisiones Pendientes

- **Dependencia crítica 1 (`user_lifecycle_audit_log_action_check`):** Decidir si se amplía el `CHECK` para añadir `'ONBOARDING_APPROVED'` y `'ONBOARDING_REJECTED'` (recomendado para claridad de auditoría), o si se reutilizan `'ROLE_CHANGED'` y `'PROFILE_UPDATED'`.
- **Dependencia crítica 2 (`drivers.zone NOT NULL`):** Definir valor por defecto (`'Centro'` o `'Sin asignar'`) al aprobar si el administrador no selecciona zona en el modal.
- **Dependencia 3 (`drivers.profile_id` sin `UNIQUE`):** La RPC verifica inexistencia previa y opcionalmente puede añadirse índice único parcial `WHERE profile_id IS NOT NULL` (confirmando 0 duplicados previos).

---

## 9. Pruebas Propuestas, Rollback y Subbloques

- **Pruebas PG17 (`DB` + `DB_RB`):** borradores incompletos (`submit` falla), fotos faltantes/MIME inválido en `storage.objects` (falla), CI/placa duplicados (falla), doble aprobación concurrente (1 éxito, 1 fallo), móvil manual duplicado (rollback total de `profiles`, `drivers`, solicitud y `audit_log`), rechazo + reenvío (`attempt_number = 2`), RBAC negativo (`OPERATOR`/`DRIVER`/`CLIENT_USER`), FASE 05 (`requireActiveApiUser` bloquea `is_active = false`), y verificación de rollback exacto (`DB_RB`).
- **Orden de subbloques para implementación:**
  1. **Subbloque 1A:** Migración SQL (`driver_registration_requests`, índices, RLS, bucket `driver-onboarding-docs`, ampliación opcional de `user_lifecycle_audit_log_action_check`) + rollback.
  2. **Subbloque 1B:** Migración SQL de RPCs (`submit`, `approve`, `reject`) + suite PG17 completa (`DB` + `DB_RB`) + aplicación y verificación en Staging.
