# STAGING_VERIFICATION_RESULTS_2026-12-15.md
## Resultados de Verificación `READ-ONLY` del Catálogo en Supabase Staging

---

## 1. Identificación y Contexto de Ejecución
- **Project Reference verificado:** `sfasatzcowqwrtgsbagh` (Supabase Staging, validado desde `apps/jat-app/.env.staging`; Producción `kttrzfwgccsukwkgogox` estrictamente excluida).
- **Fecha y hora de ejecución:** `2026-12-15` (`03:05–03:07` hora local `UTC-4`).
- **Modo de ejecución:** Transacciones `BEGIN READ ONLY; ... ROLLBACK;` vía `psql` sobre el paquete [STAGING_CATALOG_VERIFICATION_PACKAGE_FINAL.md](STAGING_CATALOG_VERIFICATION_PACKAGE_FINAL.md) (`V0–V5`).
- **Estado:** Todas las consultas fueron exclusivamente `SELECT` (`0` escrituras, `0` modificaciones de esquema o datos).

---

## 2. Consultas Ejecutadas y Resultados por Bloque

### Bloque V0 — Migraciones y Tablas
- **`V0-01A` / `V0-01B`:** `total_migrations = 77`, `first_version = 20260904000000`, `last_version = 20261214000004` (`p0_05_void_and_closed_rectification`), `matches_expected_baseline_77 = t`.
- **`V0-02`:** Presentes las 14 tablas consultadas en `public` y 2 en `storage` (`buckets`, `objects`), todas con `rowsecurity = t`. **`0` tablas de onboarding** (`*onboard*` / `*driver_request*`).

### Bloque V1 — Columnas, Constraints e Índices
- **`V1-01` (`profiles`, `drivers`, `ride_timeline`):**
  - `profiles`: `16` columnas (`id`, `full_name`, `phone`, `role`, `avatar_url`, `created_at`, `updated_at`, `must_change_password`, `password_changed_at`, `is_active`, `token_valid_after`, `deactivated_at`, `deactivated_by`, `deactivation_reason`, `reactivated_at`, `reactivated_by`). **No existe `email`.**
  - `drivers`: `10` columnas (`profile_id` `is_nullable = YES`, `movil_number` `integer NOT NULL`). Sin columnas de CI, contacto de emergencia ni documentos.
  - `ride_timeline`: `8` columnas (`actor_id` `is_nullable = YES`).
- **`V1-02` / `V1-03`:**
  - `drivers`: `drivers_status_check` (`available`, `busy`, `offline`, `baja`), `drivers_profile_id_fkey` (`ON DELETE SET NULL`), **sin constraint ni índice `UNIQUE` sobre `profile_id`**. Presente `idx_drivers_active_movil_unique` (`WHERE status <> 'baja'`).

### Bloque V2 — RLS, `FORCE RLS`, `REPLICA IDENTITY` y Políticas
- **`V2-01A` / `V2-01B`:** `rls_enabled = t` y `force_rls = f` en las 14 tablas `public` y en `storage.buckets` / `storage.objects`. Todas las tablas `public` tienen `replica_identity = d` (`DEFAULT`).
- **`V2-02A` (`public`):**
  - `profiles`: `profiles_select_policy`, `profiles_insert_policy`, `profiles_update_policy` (`id = auth.uid()` con `is_active_account()`), `profiles_delete_policy` (`false`).
  - `drivers`: `drivers_select_policy` (Central o `profile_id = auth.uid()`), `drivers_insert_policy` / `drivers_delete_policy` (`SUPERADMIN`/`ADMIN`), `drivers_update_policy` (Central `SUPERADMIN..OPERATOR`).
  - `ride_timeline`: `ride_timeline_insert_policy` confirma `(actor_id IS NULL OR actor_id = auth.uid())` y acceso por `driver_id` propio.
  - `driver_settlement_items`: presenta políticas residuales `driver_settlement_items_insert_policy`, `driver_settlement_items_update_policy` y `driver_settlement_items_delete_policy` (`roles = {public}`).
- **`V2-02B` (`storage.objects`):** `4` políticas activas (`SELECT`, `INSERT`, `UPDATE`, `DELETE`) exclusivamente para `bucket_id = 'company-contracts'` y `roles = {authenticated}`. Sin políticas explícitas en `storage.objects` para `avatars` ni onboarding.

### Bloque V3 — ACL Explícitas y Privilegios Efectivos
- **`V3-01` / `V3-03`:**
  - `anon`: `SELECT/INSERT/UPDATE/DELETE = f` en las 9 tablas (`REFERENCES = t`).
  - `authenticated`: `SELECT/INSERT/UPDATE/DELETE = t` en `profiles`, `drivers`, `ride_timeline`, `driver_settlements`, `user_permissions`; en `rides` `SELECT/INSERT/UPDATE = t`, `DELETE = f`; en `driver_settlement_items` y `driver_obligation_events` únicamente `SELECT = t`; en `user_lifecycle_audit_log` todo `f`.
- **`V3-02` / `V3-04`:** `V3-02` retornó **`0` filas** (`attacl IS NULL` en `profiles`, `drivers`, `ride_timeline`). `V3-04` confirma `UPDATE = t` para `authenticated` en todas las columnas de esas 3 tablas vía grant de tabla.
- **`V3-05`:** Membresías directas estándar de Supabase (`anon`, `authenticated`, `service_role` ← `authenticator`, `postgres`, `supabase_realtime_admin`).

### Bloque V4 — Triggers y Funciones `SECURITY DEFINER`
- **`V4-01`:** `profiles` tiene 3 triggers activos (`O`): `trg_enforce_profile_update_security` (`DEFINER`), `trg_protect_profile_security_columns` (`INVOKER`) y `trg_profiles_updated_at`. `drivers` tiene `trg_drivers_assign_movil` (`O`, `DEFINER`) y `trg_drivers_updated_at`. `ride_timeline` tiene `0` triggers.
- **`V4-02` / `V4-03` / `V4-04`:**
  - **`get_driver_cash_summary`:** `overload_count = 0` (`MISSING_IN_CATALOG`).
  - **`reactivate_driver(p_driver_id uuid)`:** `SECURITY DEFINER`, `search_path = public, pg_temp`, **`PUBLIC:EXECUTE` (`exec_anon = t`, `exec_authenticated = t`)** y su cuerpo (`V4-03`) **no valida `auth.uid()`, `is_active_account()` ni rol** (solo bloque `pg_advisory_xact_lock(987654321)` + `status = 'baja'`).
  - **`assign_next_movil_number_trigger()` & `enforce_profile_update_security()`:** Tienen `PUBLIC:EXECUTE` (son funciones `TRIGGER`, no invocables directamente por RPC PostgREST como funciones ordinarias).
  - **`set_driver_availability_atomic`, `assign_ride_driver_atomic`, `update_ride_status_atomic`, `request_ride_surcharge_atomic`, `create_driver_settlement_atomic`:** Todas `SECURITY DEFINER`, `owner = postgres`, `search_path` fijo en `proconfig`, `exec_anon = f`, `exec_authenticated = t`. Solo `set_driver_availability_atomic` valida `is_active_account()`.
  - **`sync_offline_ride_atomic`:** `1` sola sobrecarga (25 parámetros); `exec_authenticated = t`, `exec_service_role = f`.

### Bloque V5 — Storage Buckets, RBAC y Realtime
- **`V5-01` (`storage.buckets`):** `avatars` (`public = t`, sin `file_size_limit` ni `allowed_mime_types`) y `company-contracts` (`public = f`, sin `file_size_limit` ni `allowed_mime_types`). `system-backups` no existe aún en Staging.
- **`V5-02` (`user_permissions`):** `5` claves (`COMPANY_PORTAL_CFG:true`, `DISPATCH_CFG:3:5:15:20`, `PRE_SETTLEMENT_CFG:false`, `rides.reassign`, `TICKET_CFG:simple`). Ninguna clave de onboarding.
- **`V5-03` (`supabase_realtime`):** **`0` filas** (`public.rides`, `drivers` y `ride_timeline` no están en `supabase_realtime`).

---

## 3. Errores o Consultas No Ejecutadas
- En la primera ejecución de `V5`, se incluyó por error el delimitador Markdown ```` ``` ```` al final del bloque tras `V5-03` (`ERROR: syntax error at or near "```"`), después de haberse devuelto las 3 consultas. Se re-ejecutó inmediatamente el bloque `V5` completo de forma limpia (`BEGIN READ ONLY ... ROLLBACK;`, `exit code 0`).
- Todas las consultas `V0–V5` quedaron ejecutadas al 100%.

---

## 4. Diferencias Detectadas entre Staging y Código / Supuestos Locales
1. **`reactivate_driver(p_driver_id uuid)` sin control de acceso en Staging (`NUEVO HALLAZGO CRÍTICO`):** Tiene `PUBLIC:EXECUTE` (`exec_anon = t`, `exec_authenticated = t`) y **cero validación de `auth.uid()` o rol** en su cuerpo. Cualquier usuario autenticado (o `anon`) podría reactivar un conductor en `'baja'`.
2. **`supabase_realtime` sin `public.rides` (`NUEVO HALLAZGO`):** `V5-03` devolvió `0` filas en Staging (`rides` no está publicada en `supabase_realtime` y tiene `REPLICA IDENTITY = DEFAULT`). Esto impacta la entrega de eventos en tiempo real hacia `apps/jat-driver` (y WebApp `/driver`).
3. **`driver_settlement_items` con políticas RLS residuales de escritura:** En Staging existen `INSERT`/`UPDATE`/`DELETE` policies con `roles = {public}`, aunque bloqueadas en la práctica porque `authenticated` solo posee `GRANT SELECT` (`V3-03`).
4. **`system-backups` ausente en `storage.buckets`:** Todavía no ha sido creado bajo demanda en Staging.
5. **`sync_offline_ride_atomic`:** Solo existe la sobrecarga canónica de 25 parámetros (sin sobrecarga legacy de 21).

---

## 5. Hallazgos Confirmados en Staging
- Baseline `77/77` migraciones hasta `20261214000004`.
- `profiles`: sin `email`, 9 columnas protegidas por `protect_profile_security_columns()` y `role` protegido por `enforce_profile_update_security()`, sin `GRANT UPDATE(col)` explícito.
- `drivers`: `profile_id` nullable y sin `UNIQUE`; `idx_drivers_active_movil_unique` activo; `trg_drivers_assign_movil` activo sobrescribiendo `movil_number` en `INSERT`; `drivers_insert_policy` excluye `SUPERVISOR`.
- `ride_timeline`: `ride_timeline_insert_policy` permite `INSERT` directo de `DRIVER` incluso con `actor_id IS NULL`.
- RPCs de carrera (`assign_ride_driver_atomic`, `update_ride_status_atomic`, `request_ride_surcharge_atomic`) no validan `is_active_account()` ni `token_valid_after`.
- `get_driver_cash_summary` = `MISSING_IN_CATALOG`.
- `0` tablas de onboarding y `0` buckets privados para documentos de motoqueros.

---

## 6. Riesgos y Discrepancias Priorizadas
1. **CRÍTICO — `reactivate_driver` expuesta a `PUBLIC` / `anon` / `authenticated` sin validación de rol:** Debe revocarse `EXECUTE` a `PUBLIC`/`anon`, restringir a roles autorizados (`SUPERADMIN | ADMIN | SUPERVISOR`) y validar `is_active_account()` + rol dentro de la función.
2. **ALTO — RPCs de carrera sin `is_active_account()` + `ride_timeline_insert_policy` abierta a `DRIVER` (`D-060`):** Deben endurecerse en FASE 03 antes de habilitar el cliente móvil.
3. **ALTO — `public.rides` fuera de `supabase_realtime` (`V5-03 = 0`):** Si Android Driver o WebApp dependen de Realtime en Staging, debe añadirse `public.rides` a `supabase_realtime` en migración/configuración controlada.
4. **MEDIO — `driver_settlement_items` políticas RLS residuales:** Conviene limpiar las políticas `INSERT`/`UPDATE`/`DELETE` residuales por defensa en profundidad aunque `GRANT` actual las bloquee.

---

## 7. Componentes que Requieren Pruebas Adicionales
- **Route Handlers Next.js (`D-055`):** `POST /api/auth/login`, `POST /api/auth/force-password-change`, `requireActiveApiUser` (`Bearer` + `must_change_password` + desactivación).
- **Supabase Auth / GoTrue y Vercel Staging:** TTL de tokens, `ban_duration`, credenciales FCM en Vercel.
- **Realtime end-to-end en Staging:** Comportamiento real de suscripción `postgres_changes` sobre `rides` tras configurar `supabase_realtime`.
- **Pruebas funcionales RLS/RPC con JWT reales (`anon`, `DRIVER`, `CLIENT_USER`, `SUPERVISOR`, `ADMIN`):** Validar bloqueo efectivo de `reactivate_driver`, `ride_timeline`, `profiles` y `check_ride_ticket_eligible` tras el hardening de FASE 03.
