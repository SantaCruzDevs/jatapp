# FASE 03 — BLOQUE 5 — `BLOQUE F`
## Reporte de Aplicación Controlada en Supabase Staging (`sfasatzcowqwrtgsbagh`)

- **Fecha:** `2026-12-18`
- **Project Ref confirmado:** `sfasatzcowqwrtgsbagh` (`https://sfasatzcowqwrtgsbagh.supabase.co`)
- **Migración aplicada:** `apps/jat-app/supabase/migrations/20261215000007_f03_f_driver_support_rpcs.sql`
- **Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo`:** **INTACTOS (`0` cambios)**.
- **Dictamen Final:** **`STAGING PASS`**

---

## 1. Resultados por Fase

### FASE A & B — Preflight READ-ONLY y Respaldo de Catálogo
- Confirmado `current_database() = postgres`, `current_user = postgres` en `sfasatzcowqwrtgsbagh`.
- Historial previo: `84` migraciones (`max_version = 20261216000001`).
- Verificado `20261215000007` ausente en `supabase_migrations.schema_migrations` y `0` definiciones previas en `pg_proc` para `check_ride_ticket_eligible` y `get_driver_cash_summary`.

### FASE C — Aplicación Transaccional
- Ejecutada `20261215000007_f03_f_driver_support_rpcs.sql` (`BEGIN; ... COMMIT;`) y registrada `('20261215000007', 'f03_f_driver_support_rpcs')` en `supabase_migrations.schema_migrations` (`85/85`).

### FASE D — Verificación Post-Aplicación (`pg_proc`)
- `public.check_ride_ticket_eligible(p_ride_id uuid) -> boolean`:
  - `security_definer = t`, `owner = postgres`, `proconfig = {"search_path=public, pg_temp"}`
  - `proacl = {postgres=X/postgres,authenticated=X/postgres}` (`public=f`, `anon=f`, `service_role=f`, `authenticated=t`).
- `public.get_driver_cash_summary(p_period text, p_only_pending boolean) -> jsonb`:
  - `security_definer = t`, `owner = postgres`, `proconfig = {"search_path=public, pg_temp"}`
  - `proacl = {postgres=X/postgres,authenticated=X/postgres}` (`public=f`, `anon=f`, `service_role=f`, `authenticated=t`).

### FASE E — Pruebas Funcionales en Staging (`BEGIN; ... ROLLBACK;`)
- Resultado: **`STAGING_BLOQUE_F_QA_ROLLBACK_PASS`**
- Verificado:
  1. `DRIVER A` consulta `today`, `week` (Lunes→Sábado excluyendo domingo, redondeo por carrera `30.03` → `24.03`), `month`, `all`, `p_only_pending = true/false` (excluye liquidada `100.00`).
  2. Aislamiento `DRIVER A` vs `DRIVER B` (`check_ride_ticket_eligible` sobre carrera de B → `42501`; `DRIVER B` solo ve su resumen `50.00`).
  3. Ticket elegible (`true`) y no elegible (`false`).
  4. Cuenta inactiva / JWT revocado (`42501`), `anon` (`insufficient_privilege`), `service_role` (`insufficient_privilege`).

### FASE F — Integridad Post-Rollback y Git
- `rides_count = 1` (`TK-2612-000001` intacta), `outbox_count = 0`, `migrations_count = 85`.
- `0` cambios en Firebase, Vercel, `apps/jat-driver`, `apps/jat-demo` o Producción (`kttrzfwgccsukwkgogox`).
- `git diff --check`: **`PASS`**, `0` commits ni push.
