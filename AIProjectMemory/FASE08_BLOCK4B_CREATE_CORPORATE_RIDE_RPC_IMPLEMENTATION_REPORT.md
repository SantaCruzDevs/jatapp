# FASE 08 — BLOQUE 4B: REPORTE DE IMPLEMENTACIÓN `create_corporate_ride_atomic`

**Fecha:** 2026-12-26  
**Rama / Commit:** `staging` @ `e732a2ac94f345bace19b8d49f7a88453fb1ae77`  
**Migración:** `apps/jat-app/supabase/migrations/20261226000002_f08_b4b_fix_create_corporate_ride_rpc.sql` (SHA-256: `DDFE99320DC8BBC3EB0E04121B9860C65AE8414BE52F350C353043B313929094`)  
**Rollback:** `apps/jat-app/supabase/migrations/rollback/20261226000002_f08_b4b_fix_create_corporate_ride_rpc_rollback.sql`  
**Dictamen:** **`PASS`**

---

## 1. Cambios Implementados

- **SQL (`20261226000002`):**
  - Verificadas `0` dependencias (`PRE_DEPS = 0`) y eliminada la firma anterior de 5 argumentos sin `CASCADE`.
  - Creada firma única de 8 argumentos (`p_company_id, p_pickup_address, p_destination_address, p_observations, p_cargo_description, p_destination_id, p_payment_method, p_requester_person`) con `DEFAULT`, `SECURITY DEFINER`, `OWNER TO postgres`, `search_path = pg_catalog, public`, `REVOKE ALL FROM PUBLIC, anon, service_role`, `GRANT EXECUTE TO authenticated`.
  - Resuelve `payment_method` (validando elegibilidad `Ticket` vía `_resolve_effective_company_contract_internal`) y tarifa contractual vía `resolve_effective_corporate_fare`, persistiendo autoritativamente `fare_status` (`confirmed` vs `pending_confirmation`), `initial_fare`, `total_fare`, `fare_confirmed_by`, `fare_confirmed_at`, `payment_method` y `requester_person`.
- **Backend (`apps/jat-app/lib/services/corporate-rides.ts`):**
  - Actualizado `createCorporateRide` para enviar `p_destination_id`, `p_payment_method`, `p_requester_person` y retornar `fare_status` real persistido en BD.
- **Pruebas:** `apps/jat-app/scripts/test_f08_b4b_create_corporate_ride_pg17.mjs`.

---

## 2. Validaciones Locales y Staging (`PASS`)

| Validación | Resultado |
|---|---|
| `node apps/jat-app/scripts/test_f08_b4b_create_corporate_ride_pg17.mjs` (`DB` + `DB_RB`) | **PASS** (`F08_B4B_CREATE_CORP_RPC_PG17_ALL_PASS`) |
| `node apps/jat-app/scripts/test_f03_b2_rpc_authorization_hardening.mjs` | **PASS** (`FASE03_BLOQUE_B2_LOCAL_PG17_PASS`) |
| `node apps/jat-app/scripts/test_f08_b4b_sql_pg17.mjs` | **PASS** (`F08_B4B_PG17_ALL_PASS`) |
| `node apps/jat-app/scripts/test_f08_b4b_bff_contracts.mjs` | **PASS** (`F08_B4B_WEBAPP_CONTRACTS_PASS`) |
| `tsc --noEmit` / `eslint` / `next build` (`47/47`) | **PASS** (`0` errores) |
| Staging (`sfasatzcowqwrtgsbagh`) | **PASS** (`93/93`, `TABLE_UPD_PRIV=0`, `3` carreras intactas) |
