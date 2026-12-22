# FASE 07B — BLOQUE 1: REPORTE DE IMPLEMENTACIÓN (SUBBLOQUES 1A + 1B)

- **Fecha:** `2026-12-22`
- **Estado:** **`COMPLETED`** (Subbloque 1A + Subbloque 1B implementados y validados en Local PG17 y Supabase Staging)
- **Rama / HEAD:** `staging` · `b51bcb5c7ab2be3c79db2cdc2b1c2ee020d430cc`
- **Entorno aplicado y validado:** Local (`PG17` `DB` + `DB_RB`) y Supabase Staging (`sfasatzcowqwrtgsbagh`)
- **Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo`:** Intactos / no tocados. Sin commits, `git push` ni deployments.

---

## 1. Implementado en Local (Migraciones y Rollbacks)

### Subbloque 1A — Estructura y Storage Privado
- **Migración:** `apps/jat-app/supabase/migrations/20261222000003_f07b_b1a_requests_and_storage.sql`
- **Rollback:** `apps/jat-app/supabase/migrations/rollback/20261222000003_f07b_b1a_requests_and_storage_rollback.sql`
- **Contenido:**
  1. Ampliado `user_lifecycle_audit_log_action_check` para incorporar `'ONBOARDING_APPROVED'` y `'ONBOARDING_REJECTED'` (D1).
  2. Creada tabla `public.driver_registration_requests` (`D-064`, `D-065`, `D-066`) con constraints de `blood_type`, `moto_displacement_cc`, `status`, `drr_previous_not_self`, `drr_rejected_requires_reason`, `drr_approved_requires_resolution`.
  3. Índices parciales: `idx_drr_single_open_per_user`, `idx_drr_user_attempt`, `idx_drr_active_national_id`, `idx_drr_active_moto_plate`, `idx_drr_queue_status_submitted`.
  4. Triggers: `trg_drr_updated_at` y `trg_drr_protect_immutability` (inmutabilidad de datos/fotos tras enviar a `PENDING`, e inmutabilidad total de estados terminales).
  5. RLS estricto (`ENABLE ROW LEVEL SECURITY`, `REVOKE ALL FROM PUBLIC, anon, authenticated`, `GRANT SELECT, INSERT, UPDATE TO service_role`).
  6. Bucket privado `driver-onboarding-docs` (`public = false`, `file_size_limit = 5242880`, `allowed_mime_types = ['image/jpeg', 'image/png', 'image/webp']`) y política `Service role full access to driver onboarding docs` en `storage.objects`.

### Subbloque 1B — RPCs Transaccionales y Aprobación Atómica
- **Migración:** `apps/jat-app/supabase/migrations/20261222000004_f07b_b1b_onboarding_rpcs.sql`
- **Rollback:** `apps/jat-app/supabase/migrations/rollback/20261222000004_f07b_b1b_onboarding_rpcs_rollback.sql`
- **Contenido:**
  1. Actualizada `public.protect_profile_security_columns()` para habilitar transición atómica `CLIENT_USER (is_active=false) -> DRIVER (is_active=true)` exclusivamente bajo `current_user IN ('postgres','supabase_admin')` y `jat.allow_onboarding_approval = '1'`.
  2. `public.submit_driver_registration_request(UUID)`: usa `auth.uid()`, valida elegibilidad (`CLIENT_USER`, `is_active = false`, FASE 05), todos los campos obligatorios `D-065`, edad `>= 18`, placa no duplicada en `drivers`, y existencia/MIME/tamaño real de ambas fotos en `storage.objects`.
  3. `public.approve_driver_registration_request(UUID, TEXT, TEXT, INTEGER)`: transacción atómica única (`D-070`) con `FOR UPDATE` sobre solicitud y perfil, RBAC (`SUPERADMIN`/`ADMIN`/`SUPERVISOR`), validación obligatoria de `p_zone` (D2, sin default inventado), `D-063` (`auto`/`manual` vía `trg_drivers_assign_movil`), activación de perfil `DRIVER`, creación de `public.drivers` con `status = 'offline'` (`D-068`), actualización a `'APPROVED'` y registro `'ONBOARDING_APPROVED'` en `user_lifecycle_audit_log` (reutilizando `audit_seq` identity).
  4. `public.reject_driver_registration_request(UUID, TEXT)`: RBAC, `FOR UPDATE`, motivo obligatorio (`10..500` chars), estado `'REJECTED'` y registro `'ONBOARDING_REJECTED'` en `user_lifecycle_audit_log`.
  5. Todas las RPCs con `SECURITY DEFINER`, `SET search_path = pg_catalog, public, ...` y `REVOKE ALL FROM PUBLIC, anon`.

---

## 2. Aplicado en Supabase Staging (`sfasatzcowqwrtgsbagh`)

- `20261222000003` (`f07b_b1a_requests_and_storage`): aplicada y registrada en `supabase_migrations.schema_migrations`.
- `20261222000004` (`f07b_b1b_onboarding_rpcs`): aplicada y registrada en `supabase_migrations.schema_migrations`.
- Bucket `driver-onboarding-docs` verificado en `storage.buckets` (`public = false`, `5242880`).

---

## 3. Pruebas Ejecutadas y Resultados

| Suite / Entorno | Alcance cubierto | Resultado |
| :--- | :--- | :---: |
| **`test_f07b_b1a_requests_and_storage.mjs` (PG17 `DB` + `DB_RB`)** | Constraints, FKs, índices parciales (CI/placa/intento único), inmutabilidad post-envío, RLS cerrado, `action_check` + `audit_seq`, rollback `DB_RB`. | **`F07B_B1A_PG17_ALL_PASS`** |
| **`test_f07b_b1b_onboarding_rpcs.mjs` (PG17 `DB` + `DB_RB`)** | Submit incompleto/sin fotos/válido, envío concurrente, rechazo corto/válido, reenvío `attempt 2`, RBAC negativo, zona ausente/inválida, móvil duplicado con rollback total, doble aprobación concurrente, `D-063` + `offline`, `audit_seq`, rollback `DB_RB`. | **`F07B_B1B_PG17_ALL_PASS`** |
| **`test_f07b_b1_staging_integration.mjs` (Staging `sfasatzcowqwrtgsbagh`)** | Storage privado (MIME inválido rechazado, Signed Upload/Read URLs, URL pública bloqueada) + ciclo completo (`submit -> reject -> resubmit -> zone check -> approve atomic D-063/offline -> double approve blocked`). | **`STAGING_F07B_B1_ALL_PASS`** |
| **`test_f07b_b0_identity_hardening.mjs` (Regresión PG17)** | Regresión completa de Bloque 0 (`handle_new_user`, invitaciones, FASE 05). | **`F07B_B0_PG17_ALL_PASS`** |

- **Integridad Staging tras limpieza:** `auth.users = 39`, `public.profiles = 39`, `public.drivers = 21`, `driver_registration_requests = 0`, `storage.objects (driver-onboarding-docs) = 0`, `audit_onboarding_total = 0`.

---

## 4. Hallazgos Pendientes, Rollback y Riesgos Residuales

- **Pruebas fallidas:** Ninguna.
- **Rollback:** Scripts exactos `20261222000003_f07b_b1a_requests_and_storage_rollback.sql` y `20261222000004_f07b_b1b_onboarding_rpcs_rollback.sql` validados en PG17 (`DB_RB`).
- **Riesgos residuales:**
  - Los endpoints Next.js BFF (`/api/onboarding/driver/*`, `/api/admin/driver-requests/*`) y la UI web/móvil corresponden a los **Bloques 2 y 3** de `FASE07B_IMPLEMENTATION_PLAN.md` (aún no autorizados).
  - La prueba `auth.signUp()` `anon` directo de Bloque 0 permanece como observación abierta por límite `429` de correo en Staging.
