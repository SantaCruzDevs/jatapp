# FASE 08 — BLOQUE 4B: AUDITORÍA DE PREPARACIÓN PARA MIGRACIÓN EN STAGING (READ-ONLY)

**Fecha:** 2026-12-26  
**Proyecto Supabase auditado:** Staging (`sfasatzcowqwrtgsbagh`) mediante `BEGIN READ ONLY; ... ROLLBACK;`  
**Migración auditada:** `apps/jat-app/supabase/migrations/20261226000001_f08_b4b_quotation_acceptance_and_reservations.sql`  
**Rollback auditado:** `apps/jat-app/supabase/migrations/rollback/20261226000001_f08_b4b_quotation_acceptance_and_reservations_rollback.sql`  
**Producción (`kttrzfwgccsukwkgogox`):** **NO TOCADA**  
**Dictamen Final:** **`READY WITH CONDITIONS`**

---

## 1. Baseline Real Verificado en Supabase Staging (`sfasatzcowqwrtgsbagh`)

- **Total de migraciones registradas (`supabase_migrations.schema_migrations`):** `91`.
- **Últimas migraciones aplicadas:**
  - `20261223000002` (`f07f_security_remediation`)
  - `20261223000001` (`f07f_fcm_device_token_lifecycle`)
  - `20261222000004` (`f07b_b1b_onboarding_rpcs`)
  - `20261222000003` (`f07b_b1a_requests_and_storage`)
  - `20261222000002` (`f07b_b0_identity_hardening`)
  - `20261222000001` (`f05_a_global_logout_session_cutoff`)
- **Objetos nuevos aún inexistentes:** `public.ride_quotes = NULL`, `public.driver_quote_reservations = NULL`.
- **Estructura de `public.rides` (`34` columnas):** `id, ride_code, requester_company, requester_person, pickup_address, destination_address, initial_fare, wait_time_minutes, wait_time_cost, total_fare, status, priority, driver_id, payment_method, observations, created_by, created_at, updated_at, customer_id, company_id, cargo_description, surcharge_amount, surcharge_reason, surcharge_status, is_settled, settlement_id, cancelled_at, cancelled_by, cancellation_reason, fare_status, fare_confirmed_by, fare_confirmed_at, effective_tax_mode, root_company_id_snapshot`.
- **Constraint actual `rides_fare_status_check`:** `CHECK (fare_status IN ('confirmed', 'pending_confirmation'))`.
- **Datos actuales en `public.rides`:** `3` filas (`confirmed / completed = 3`), `0` filas incompatibles con las nuevas restricciones.
- **Triggers actuales en `public.rides` (`9`):** `trg_assign_ride_code`, `trg_au_rides_bump_offline_revision`, `trg_capture_ride_financial_event`, `trg_enqueue_ride_fcm_outbox`, `trg_protect_ride_root_company_snapshot`, `trg_protect_rides_dates`, `trg_rides_set_effective_tax_mode`, `trg_rides_set_root_company_snapshot`, `trg_rides_updated_at`.
- **Privilegios actuales en `public.rides`:**
  - `authenticated`: `INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE` *(confirmado `UPDATE` a nivel de tabla en Staging)*.
  - `anon`: `REFERENCES, TRIGGER, TRUNCATE`.
  - `service_role`: `DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE`.

---

## 2. Diferencias Local PG17 vs. Supabase Staging

- **Triggers adicionales en Staging (no presentes en el stub mínimo de PG17):** `trg_rides_set_effective_tax_mode`, `trg_protect_rides_dates`, `trg_capture_ride_financial_event`, `trg_enqueue_ride_fcm_outbox`, `trg_au_rides_bump_offline_revision`.
  - **Compatibilidad:** Ninguno de estos triggers modifica `fare_status`, `active_quote_id` ni `initial_fare`, y `trg_protect_ride_quote_integrity` es `BEFORE UPDATE`, por lo que no genera conflictos.
- **Privilegios extra en `rides` en Staging:** Staging tiene `REFERENCES, TRIGGER, TRUNCATE` heredados en `anon`/`authenticated`; nuestra migración revoca `UPDATE` a nivel de tabla y otorga `UPDATE` solo sobre las `5` columnas no protegidas (`observations, priority, cargo_description, pickup_address, destination_address`), manteniendo intacto el resto.

---

## 3. Auditoría de la Migración `20261226000001_f08_b4b_quotation_acceptance_and_reservations.sql`

- **Orden de ejecución y dependencias:** `ride_quotes` -> `driver_quote_reservations` -> `ALTER TABLE public.rides` + FK compuesta `fk_rides_active_quote_same_ride` -> `REVOKE/GRANT` por columna -> trigger `BEFORE UPDATE` -> RPCs. Todas las tablas referenciadas (`rides`, `drivers`, `companies`, `profiles`, `company_users`, `company_user_branches`, `company_favorite_drivers`, `ride_timeline`, `ride_reassignments`) existen en Staging.
- **Seguridad:** Todas las nuevas RPCs usan `SECURITY DEFINER`, `OWNER TO postgres`, `SET search_path = public, pg_temp`, `REVOKE ALL FROM PUBLIC, anon, service_role`, `GRANT EXECUTE TO authenticated` (excepto `confirm_ride_fare_atomic` que queda revocada a todos). RLS habilitada en `ride_quotes` y `driver_quote_reservations` (`SELECT` únicamente).
- **Observación menor (Condición 1):** En `20261226000001`, las 3 funciones actualizadas (`assign_corporate_favorite_driver_atomic`, `assign_ride_driver_atomic`, `reassign_ride_driver_atomic`) conservan sus permisos actuales con `CREATE OR REPLACE`, pero es recomendable añadir explícitamente `ALTER FUNCTION ... OWNER TO postgres; REVOKE ALL ...; GRANT EXECUTE TO authenticated;` para idempotencia estricta.

---

## 4. Compatibilidad de RPCs Existentes en Staging

Las `8` RPCs clave existen en Staging con `owner = postgres` y `prosecdef = true`, y sus firmas coinciden exactamente con la migración:
- `assign_ride_driver_atomic(uuid, uuid)`: **Compatible** (endurecida con `fare_status = 'confirmed'` y bloqueo por reserva `ACTIVE`).
- `reassign_ride_driver_atomic(uuid, uuid, varchar, text)`: **Compatible** (endurecida con `H-01`).
- `update_ride_status_atomic(uuid, varchar, varchar, text)`: **Compatible** (el trigger `trg_protect_ride_quote_integrity` bloquea `ontheway`/`completed` si `fare_status <> 'confirmed'`).
- `confirm_ride_fare_atomic(uuid, numeric)`: **Deshabilitada intencionalmente** (`42501`); requiere actualizar Kanban/WebApp en Etapa 2 y `test_f03_b2_rpc_authorization_hardening.mjs`.
- `assign_corporate_favorite_driver_atomic(uuid, uuid)`: **Compatible** (crea reserva `10 min` si `pending_confirmation`/`quoted`; asigna directo si `confirmed`).
- `create_corporate_ride_atomic(...)`, `create_driver_settlement_atomic(...)`, `sync_offline_ride_atomic(...)`: **Compatibles** sin cambios de firma; `sync_offline_ride_atomic` está aislada por `ride_offline_origins`.

---

## 5. Auditoría del Rollback (`20261226000001_..._rollback.sql`)

- **Escenario limpio (sin datos nuevos):** Revierte limpiamente tablas, FK, columna `active_quote_id`, constraint `rides_fare_status_check` y restaura `GRANT UPDATE ON TABLE public.rides TO authenticated`.
- **Limitaciones si ya existiera actividad (`Condición 2`):**
  1. Si ya existen filas en `public.rides` con `fare_status IN ('quoted', 'rejected', 'expired')`, restaurar `CHECK (fare_status IN ('confirmed', 'pending_confirmation'))` fallaría hasta normalizar o limpiar esas filas.
  2. `DROP TABLE ride_quotes` y `DROP TABLE driver_quote_reservations` eliminarían cotizaciones/reservas creadas tras el despliegue.
  3. El rollback no re-crea las definiciones anteriores de `confirm_ride_fare_atomic`, `assign_ride_driver_atomic`, `reassign_ride_driver_atomic` ni `assign_corporate_favorite_driver_atomic` (requeriría restaurar sus cuerpos de `20261215000002` / `20261215000003` o restaurar desde backup).

---

## 6. Recomendación Final y Dictamen

**Dictamen:** **`READY WITH CONDITIONS`**

**Condiciones obligatorias antes de ejecutar en Staging:**
1. Realizar **backup completo previo** de Supabase Staging (`pg_dump`) antes de aplicar la migración.
2. Registrar la migración en `supabase_migrations.schema_migrations` (`92/92`) y verificar privilegios efectivos post-aplicación.
3. Tener presente que `confirm_ride_fare_atomic` quedará deshabilitada en Staging hasta desplegar Etapa 2 (WebApp `/operations`).

**No se ha aplicado ninguna migración en Staging.** Quedo a la espera de tu autorización expresa.
