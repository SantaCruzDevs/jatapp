# FASE 08 — BLOQUE 4B (ETAPA 1 SQL): REPORTE DE IMPLEMENTACIÓN LOCAL PG17

**Fecha:** 2026-12-26  
**Rama:** `staging` (`779ab4bf69a2bf068be29486b6e01e31f179599c`, sin commits ni push)  
**Entorno ejecutado:** Exclusivamente **PostgreSQL 17 Local** (`docker` `postgres:17`, bases `jatapp_f08_b4b_db` y `jatapp_f08_b4b_db_rb`)  
**Supabase Staging (`sfasatzcowqwrtgsbagh`) y Producción (`kttrzfwgccsukwkgogox`):** **INTACTOS — NO TOCADOS**  
**Dictamen:** **`PASS` (Local PG17 — Listo para revisión y autorización expresa antes de aplicar en Staging)**

---

## 1. Archivos Creados

- **Migración SQL:** `apps/jat-app/supabase/migrations/20261226000001_f08_b4b_quotation_acceptance_and_reservations.sql`
- **Rollback SQL:** `apps/jat-app/supabase/migrations/rollback/20261226000001_f08_b4b_quotation_acceptance_and_reservations_rollback.sql`
- **Suite PG17:** `apps/jat-app/scripts/test_f08_b4b_sql_pg17.mjs`

---

## 2. Inventario de Objetos, Funciones y Triggers Creados o Modificados

| Objeto | Tipo | Acción | Regla / Propósito Principal |
|---|---|---|---|
| `public.ride_quotes` | Tabla + RLS (`SELECT`) | Creada | Cotizaciones `MANUAL_OPERATOR`/`AUTOMATIC_MAP`, `UNIQUE (id, ride_id)`, `uq_ride_quotes_one_pending_per_ride` |
| `public.driver_quote_reservations` | Tabla + RLS (`SELECT`) | Creada | Reserva temporal máx. `10 min` sin renovación automática, `uq_dqr_one_active_per_ride`, `uq_dqr_one_active_per_driver` |
| `public.rides` | Alteración + Privilegios | Modificada | `active_quote_id`, `fk_rides_active_quote_same_ride`, `rides_fare_status_check`, `idx_rides_corp_active_sync`, `REVOKE UPDATE` tabla + `GRANT UPDATE` en 5 cols no protegidas |
| `public.protect_ride_quote_integrity()` + `trg_protect_ride_quote_integrity` | Trigger `BEFORE UPDATE` | Creado | Bloquea sesiones `<> 'postgres'` en cols protegidas; exige `fare_status = 'confirmed'` en `assigned`/`ontheway`/`completed`; inmutabilidad de `initial_fare`; exige `ride_quotes.quote_status = 'ACCEPTED'` y montos coherentes al confirmar |
| `public.confirm_ride_fare_atomic(UUID, NUMERIC)` | RPC `SECURITY DEFINER` | Deshabilitada | Lanza `42501` y `REVOKE ALL` (cierra confirmación directa sin cliente) |
| `public.quote_ride_fare_atomic(...)` | RPC `SECURITY DEFINER` | Creada | Central emite cotización (TTL `1..10 min`, default `10`); marca previa `EXPIRED`/`SUPERSEDED` antes de insertar |
| `public.respond_corporate_ride_quote_atomic(...)` | RPC `SECURITY DEFINER` | Creada | `PRIMARY_ADMIN`/`REQUESTER` (`D-039`) `ACCEPT`/`REJECT`, fail-closed `QUOTE_EXPIRED`, convierte reserva válida o conserva aceptación económica en `pending` si expiró/offline |
| `public.release_driver_quote_reservation_atomic(UUID, TEXT)` | RPC `SECURITY DEFINER` | Creada | Liberación excepcional por Central con motivo obligatorio y registro en `ride_timeline` |
| `public.assign_corporate_favorite_driver_atomic(UUID, UUID)` | RPC `SECURITY DEFINER` | Modificada | En `pending_confirmation`/`quoted` crea reserva `10 min` previa expiración atómica de vencidas (`H-02`); en `confirmed` asigna respetando reservas |
| `public.assign_ride_driver_atomic(UUID, UUID)` | RPC `SECURITY DEFINER` | Modificada | Exige `fare_status = 'confirmed'` y bloquea si el motoquero tiene reserva `ACTIVE` vigente |
| `public.reassign_ride_driver_atomic(...)` | RPC `SECURITY DEFINER` | Modificada | Exige `fare_status = 'confirmed'` y bloquea si el motoquero receptor tiene reserva `ACTIVE` vigente (`H-01`) |
| `public.get_corporate_favorite_drivers_availability(UUID)` | RPC `STABLE SECURITY DEFINER` | Creada | Proyección segura de disponibilidad real de favoritos para `CLIENT_USER` |
| `public.get_corporate_active_rides_sync()` | RPC `STABLE SECURITY DEFINER` | Creada | Endpoint SQL consolidado solo lectura (`D-039`), únicamente carreras no terminales |

---

## 3. Verificación de Privilegios Efectivos (`DB`)

- `information_schema.table_privileges` (`table_name = 'rides'`, `privilege_type = 'UPDATE'`, `grantee IN ('PUBLIC','anon','authenticated')`): **`0` filas** (permiso a nivel de tabla revocado).
- `information_schema.column_privileges` (`table_name = 'rides'`, `privilege_type = 'UPDATE'`, `grantee = 'authenticated'`): **`cargo_description,destination_address,observations,pickup_address,priority`** (exactamente las 5 columnas no protegidas).

---

## 4. Resultado de las 12 Pruebas Obligatorias (§21.4) + Pruebas Integrales

Ejecución: `node apps/jat-app/scripts/test_f08_b4b_sql_pg17.mjs` → **`F08_B4B_PG17_ALL_PASS` (`ExitCode = 0`)**:

1. `UPDATE` directo de `fare_status` por `authenticated` (`OPERATOR`): **PASS** (`42501 permission denied`).
2. `UPDATE` directo de `initial_fare` por `authenticated`: **PASS** (`42501 permission denied`).
3. `UPDATE` directo de `total_fare` por `authenticated`: **PASS** (`42501 permission denied`).
4. `UPDATE` directo de `active_quote_id` por `authenticated`: **PASS** (`42501 permission denied`).
5. `UPDATE` directo de `driver_id` por `authenticated`: **PASS** (`42501 permission denied`).
6. `UPDATE` directo de `status` por `authenticated`: **PASS** (`42501 permission denied`).
7. Modificación autorizada vía `quote_ride_fare_atomic` → `respond_corporate_ride_quote_atomic('ACCEPT')`: **PASS** (`confirmed` + `assigned` automático al favorito).
8. Tarifario contractual (`INSERT` directo `confirmed`, `active_quote_id = NULL` + `assign_ride_driver_atomic`): **PASS**.
9. Intento de modificar `initial_fare` tras `confirmed`: **PASS** (bloqueado por trigger `23514`).
10. Intento de asignar o iniciar carrera con tarifa pendiente (`assign_ride_driver_atomic` + `UPDATE status = 'ontheway'`): **PASS** (bloqueados).
11. Otras RPC `SECURITY DEFINER` legítimas (`update_ride_status_atomic` en carrera confirmada): **PASS**.
12. `UPDATE` directo sobre columna no protegida (`observations`) por `authenticated`: **PASS**.
13. **Integridad referencial:** `fk_rides_active_quote_same_ride` rechazó `active_quote_id` de otra carrera (`PASS`).
14. **Concurrencia y reservas (`H-01`, `H-02`):** 2 clientes concurrentes (`psqlAsAsync`) sobre el mismo motoquero favorito → exactamente `1` reserva `ACTIVE`; `assign_ride_driver_atomic` y `reassign_ride_driver_atomic` bloqueados mientras existe reserva vigente; expiración de reserva (`> 10m`) conserva aceptación económica en `pending`; `offline` conserva aceptación económica (`UNAVAILABLE_AT_ACCEPT`); `QUOTE_EXPIRED` fail-closed; `REJECT` cancela carrera y libera reserva; recotización marca `SUPERSEDED` antes de `INSERT` y rechaza carreras canceladas; `release_driver_quote_reservation_atomic` restringido a Central; `get_corporate_active_rides_sync` y `get_corporate_favorite_drivers_availability` validados.
15. **Rollback (`DB_RB`):** `20261226000001_..._rollback.sql` ejecutado limpiamente (`ride_quotes` y `driver_quote_reservations` eliminadas, `GRANT UPDATE ON TABLE public.rides TO authenticated` restaurado).

---

## 5. Próximo Paso

Esperar **revisión y autorización expresa** del responsable del proyecto para:
1. Aplicar `20261226000001_f08_b4b_quotation_acceptance_and_reservations.sql` en **Supabase Staging** (`sfasatzcowqwrtgsbagh`) previo backup, o
2. Iniciar **Etapa 2 (BFF Next.js + WebApp)**.
