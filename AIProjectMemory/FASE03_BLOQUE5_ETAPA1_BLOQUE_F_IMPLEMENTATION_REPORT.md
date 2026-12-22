# FASE 03 — BLOQUE 5 — ETAPA 1 (`BLOQUE F`)
## Reporte de Implementación Local (Backend SQL + PG17)

- **Fecha:** `2026-12-18`
- **Baseline de código:** `HEAD` `730145024b192d4bbbfb7b2302a4b662de8b5731`
- **Ambiente validado:** PostgreSQL 17 local desechable (`DB` + `DB_RB`) — **NO aplicado a Supabase Staging ni Producción**.
- **Dictamen:** **`LOCAL PASS`** *(pendiente autorización expresa para integración en Supabase Staging).*

---

## 1. Archivos Creados

1. `apps/jat-app/supabase/migrations/20261215000007_f03_f_driver_support_rpcs.sql`
2. `apps/jat-app/supabase/migrations/rollback/20261215000007_f03_f_driver_support_rpcs_rollback.sql`
3. `apps/jat-app/scripts/test_f03_f_driver_support_rpcs.mjs`

---

## 2. Firmas Definitivas y Comportamiento

### A. `public.check_ride_ticket_eligible(p_ride_id UUID) RETURNS BOOLEAN`
- `STABLE`, `SECURITY DEFINER`, `OWNER postgres`, `SET search_path = public, pg_temp`.
- `REVOKE ALL FROM PUBLIC, anon, service_role`; `GRANT EXECUTE TO authenticated`.
- Valida `auth.uid() IS NOT NULL`, `auth.role() <> 'service_role'`, `is_active_account() IS TRUE`, y rol en `('DRIVER', 'OPERATOR', 'SUPERVISOR', 'ADMIN', 'SUPERADMIN')` (`42501` en caso contrario).
- Para `DRIVER`, exige `v_ride.driver_id = <driver_id del caller>` (`42501` si intenta consultar carrera ajena). Para `p_ride_id IS NULL` o carrera inexistente retorna `FALSE`.
- Reutiliza `public._resolve_effective_company_contract_internal(company_id, (NOW() AT TIME ZONE 'America/La_Paz')::DATE, 0)` cuando `company_id IS NOT NULL`, o `customers.uses_ticket_contract AND COALESCE(is_active, TRUE)` cuando `customer_id IS NOT NULL`. Retorna únicamente `BOOLEAN`.

### B. `public.get_driver_cash_summary(p_period TEXT DEFAULT 'today', p_only_pending BOOLEAN DEFAULT FALSE) RETURNS JSONB`
- `STABLE`, `SECURITY DEFINER`, `OWNER postgres`, `SET search_path = public, pg_temp`.
- `REVOKE ALL FROM PUBLIC, anon, service_role`; `GRANT EXECUTE TO authenticated`.
- Exige `DRIVER` activo (`auth.uid()`, `is_active_account()`, `status <> 'baja'`) y deriva `v_driver_id` internamente (sin parámetro `driver_id`).
- **Periodos (`p_period`):** `'today'` (zona `America/La_Paz` UTC-4), `'week'`, `'month'`, `'all'` (rechaza valores inválidos).
- **Filtro `p_only_pending`:** cuando `TRUE`, filtra `COALESCE(is_settled, FALSE) = FALSE` evitando doble conteo con liquidaciones cerradas; cuando `FALSE`, separa `ticket_pending_amount` (`is_settled = FALSE`) y `ticket_settled_amount` (`is_settled = TRUE`).
- **Cálculo 80/20:** `SUM(ROUND(total_fare * 0.80, 2))` idéntico a `create_driver_settlement_atomic`.

---

## 3. Pruebas Ejecutadas y Resultados

- **`node scripts/test_f03_f_driver_support_rpcs.mjs` (`DB` + `DB_RB`):** **`F03_BLOQUE_F_PG17_ALL_PASS`**
  - `check_ride_ticket_eligible`: carrera elegible por empresa (`true`) y cliente (`true`), no elegible (`false`), inexistente/`NULL` (`false`), carrera ajena (`42501`), cuenta inactiva (`42501`), JWT revocado (`42501`), `CLIENT_USER` (`42501`), `anon`/`service_role` (`permission denied`), `OPERATOR`/`ADMIN` (`true`/`false`).
  - `get_driver_cash_summary`: redondeo por carrera (`11.11` + `13.33` + `17.77` → `gross=42.21`, `driver_share_80=33.77`, `central_share_20=8.44`, `net_balance=2.67`, `motojat_paga`), **paridad exacta 1:1** contra `create_driver_settlement_atomic` (`driver_settlements`), `p_only_pending=true` post-liquidación (`0` carreras) vs `false` (`3` carreras, `ticket_settled_amount=11.11`), aislamiento entre `Driver 1`/`Driver 2`/`Driver 3`, periodos `'today'`/`'week'`/`'month'`/`'all'` + inválido, y rechazo de inactivo, revocado, `OPERATOR`, `ADMIN`, `CLIENT_USER`, `anon`, `service_role`.
  - **Rollback (`DB_RB`):** `DROP FUNCTION` elimina ambas RPCs (`pg_proc count = 0`) manteniendo intactas `update_ride_status_atomic` y `create_driver_settlement_atomic`.
- **Estática (`apps/jat-app`):** `npx tsc --noEmit` (`0` errores) y `npm run lint` (`0` errores).

---

## 4. Restricciones y Estado Git

- `0` modificaciones en Supabase Staging/Producción, `apps/jat-driver`, `apps/jat-demo`, Firebase o Vercel.
- `0` commits ni push.
