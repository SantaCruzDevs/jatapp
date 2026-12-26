# FASE 08 — BLOQUE 4B (CUTOVER ETAPA 1): REPORTE DE LIBERACIÓN SQL EN STAGING

**Fecha:** 2026-12-26  
**Proyecto Supabase:** Staging (`sfasatzcowqwrtgsbagh`)  
**Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo`:** **INTACTOS — NO TOCADOS**  
**Rama / HEAD:** `staging` @ `779ab4bf69a2bf068be29486b6e01e31f179599c` (sincronizada con `origin/staging`, sin commits ni push de Bloque 4B aún)  
**Dictamen:** **`PASS` (Etapa 1 SQL Cutover Staging completada; ventana de cotizaciones en pausa hasta completar Etapa 2 WebApp/Preview)**

---

## 1. Respaldo Previo (`pg_dump` PG17) e Integridad

- **Archivo:** `apps/jat-app/scratch/backups/staging_pre_f08_b4b_20261226.dump`
- **Tamaño:** `1,274,429` bytes
- **SHA-256 (Backup):** `2564D989CA8ECCD5F8A803F63A9EA24B7639E9C1DF58DC554B67E2C0CE6CF3EB`
- **Verificación `pg_restore --list`:** `1,297` líneas de catálogo TOC válidas (`ExitCode = 0`)

---

## 2. Migración Aplicada y Punto de Control (`92/92`)

- **Archivo:** `apps/jat-app/supabase/migrations/20261226000001_f08_b4b_quotation_acceptance_and_reservations.sql`
- **SHA-256 (Migración):** `247D45D9FA70B114D3B02E93CBE2C7E668032FD54CC7836A54DF9C6D2CE1534C`
- **Registro en `supabase_migrations.schema_migrations`:** `MIG_COUNT = 92`, `TOP_MIG = 20261226000001:f08_b4b_quotation_acceptance_and_reservations`.
- **Objetos nuevos verificados:**
  - `public.ride_quotes` y `public.driver_quote_reservations`: **`true | true`**.
  - `rides_fare_status_check`: `('confirmed', 'pending_confirmation', 'quoted', 'rejected', 'expired')`.
  - `fk_rides_active_quote_same_ride`: `FOREIGN KEY (active_quote_id, id) REFERENCES ride_quotes(id, ride_id)`.
  - `trg_protect_ride_quote_integrity`: **`true`**.
- **Privilegios efectivos en `public.rides`:**
  - Permiso `UPDATE` a nivel de tabla para `PUBLIC, anon, authenticated`: **`0`** (`TABLE_UPD_PRIV = 0`).
  - Columnas con `GRANT UPDATE` para `authenticated`: **`cargo_description,destination_address,observations,pickup_address,priority`** (`5` columnas no protegidas).
  - `confirm_ride_fare_atomic` ACL: `{postgres=X/postgres}` (`authenticated` revocada).
- **Datos preexistentes:** `EXISTING_RIDES = confirmed/completed = 3` (intactas).
- **Diferencias PG17 Local vs. Staging:** En Staging `is_active_account()` exige sesión válida (`auth.sessions` + `iat` + `session_id` de FASE 05) además de `sub`/`role`, lo cual se validó positivamente durante la prueba controlada.

---

## 3. Pruebas SQL Controladas en Staging (`BEGIN; ... ROLLBACK;`)

Ejecutadas dentro de transacción `BEGIN ... ROLLBACK` sin dejar residuos sintéticos (`STAGING_CONTROLLED_ROLLBACK_QA_PASS`, `ExitCode = 0`):
1. `UPDATE` directo de `fare_status` como `authenticated` (`OPERATOR`): **rechazado** (`insufficient_privilege`).
2. `confirm_ride_fare_atomic` como `authenticated` (`OPERATOR`): **rechazada** (`insufficient_privilege`).
3. `quote_ride_fare_atomic` (`42.00 Bs`, `10 min`) → `respond_corporate_ride_quote_atomic('ACCEPT')`: **`PASS`** (`fare_status = 'confirmed'`).

---

## 4. Estado Post-Etapa 2 y Remediación `20261226000002`

- Commits `a089985`, `e7641e5` y `e732a2a` publicados en `origin/staging` (`dpl_52oSdgt8HLEUmSQTCVhwRjYzN6p7` `Ready`).
- Aplicada migración `93/93` (`20261226000002_f08_b4b_fix_create_corporate_ride_rpc.sql`, SHA-256: `DDFE99320DC8BBC3EB0E04121B9860C65AE8414BE52F350C353043B313929094`) corrigiendo `create_corporate_ride_atomic`.
- Re-ejecutados los `12/12` escenarios E2E (`A–L`) en Staging con resultado **`PASS — READY FOR STAGING OPERATION`** ([FASE08_BLOCK4B_STAGING_FINAL_E2E_REPORT.md](FASE08_BLOCK4B_STAGING_FINAL_E2E_REPORT.md)) y limpieza verificada (`3|0|0|0|0|TRG=O`).
