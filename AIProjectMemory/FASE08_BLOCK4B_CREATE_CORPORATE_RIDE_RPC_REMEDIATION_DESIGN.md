# FASE 08 — BLOQUE 4B: DISEÑO DE REMEDIACIÓN DE `create_corporate_ride_atomic`

**Fecha:** 2026-12-26  
**Rama:** `staging` (`e7641e5edb0c2dda8fc5d5d17e7dec4fbf382c50`, commits `a089985` y `e7641e5` preservados)  
**Modalidad:** Auditoría y diseño **READ-ONLY** (sin modificar código, SQL, Staging ni Producción)  
**Dictamen Final:** **`READY FOR IMPLEMENTATION`**

---

## 1. Causa Raíz y Evidencias Confirmadas

- **Defecto observado en E2E Staging (`FASE08_BLOCK4B_STAGING_E2E_REPORT.md`):**
  - **Escenario A (Contractual):** `POST /api/company/rides` devolvió `fare_status = 'confirmed'` en la respuesta HTTP, pero `public.rides.total_fare` quedó en **`0.00`** en BD.
  - **Escenario B (Fuera de tarifario):** `POST /api/company/rides` devolvió `fare_status = 'pending_confirmation'` en HTTP, pero `quote_ride_fare_atomic` rechazó con: `"La carrera no admite cotización en estado tarifario confirmed."`.
- **Evidencia verificada en Staging (`pg_get_functiondef`) y `20261209000002` (L184–262):**
  - Firma actual instalada: `public.create_corporate_ride_atomic(p_company_id uuid, p_pickup_address text, p_destination_address text, p_observations text DEFAULT NULL, p_cargo_description text DEFAULT NULL) RETURNS uuid`.
  - Su `INSERT INTO public.rides` **omite** `fare_status`, `initial_fare`, `total_fare`, `fare_confirmed_by`, `fare_confirmed_at` y `payment_method`.
  - Como `public.rides.fare_status` tiene `DEFAULT 'confirmed'` (`20261027000001`) e `initial_fare`/`total_fare` tienen `DEFAULT 0.00`, **toda** carrera corporativa nace en PostgreSQL con `fare_status = 'confirmed'` y `0.00 Bs`.

---

## 2. Consumidores y Archivos Afectados

- **Único consumidor en aplicación (`apps/jat-app`):** `createCorporateRide` en `apps/jat-app/lib/services/corporate-rides.ts` (`L458`).
- **Scripts de prueba que referencian la RPC:**
  - `apps/jat-app/scripts/test_block4a_2_corporate_portal.mjs` (`L16`: valida presencia de `rpc('create_corporate_ride_atomic'`).
  - `apps/jat-app/scripts/test_block4a_5_portal_hardening.mjs` (`L430`: inspecciona `pg_proc` por `proname = 'create_corporate_ride_atomic'`).

---

## 3. Propuesta de Nueva Firma y Migración SQL Aditiva (No Modificar Migración 92)

Crear migración aditiva **`20261226000002_f08_b4b_create_corporate_ride_authoritative_fare.sql`** (+ su rollback exacto):

1. **Eliminar firma anterior para evitar sobrecargas ambiguas:**
   `DROP FUNCTION IF EXISTS public.create_corporate_ride_atomic(UUID, TEXT, TEXT, TEXT, TEXT);`
2. **Nueva firma única (con `DEFAULT` para retrocompatibilidad de 5 args):**
   ```sql
   CREATE OR REPLACE FUNCTION public.create_corporate_ride_atomic(
     p_company_id UUID,
     p_pickup_address TEXT,
     p_destination_address TEXT,
     p_observations TEXT DEFAULT NULL,
     p_cargo_description TEXT DEFAULT NULL,
     p_destination_id UUID DEFAULT NULL,
     p_payment_method VARCHAR(50) DEFAULT 'Efectivo',
     p_requester_person TEXT DEFAULT NULL
   ) RETURNS UUID
   ```
   (`SECURITY DEFINER`, `OWNER TO postgres`, `SET search_path = pg_catalog, public`, `REVOKE ALL FROM PUBLIC, anon, service_role`, `GRANT EXECUTE TO authenticated`.)
3. **Resolución económica autoritativa 100% dentro de PostgreSQL:**
   - **Nunca** acepta `initial_fare`, `total_fare` ni `fare_status` del cliente.
   - Valida `p_payment_method IN ('Efectivo', 'QR', 'Ticket')`. Si es `'Ticket'`, valida elegibilidad vía `_resolve_effective_company_contract_internal(p_company_id, (clock_timestamp() AT TIME ZONE 'America/La_Paz')::DATE, 0)`.
   - Llama internamente a `public.resolve_effective_corporate_fare(p_company_id, p_pickup_address, p_destination_address, p_destination_id)`:
     - **A. Carrera contractual (`v_fare.matched = TRUE AND COALESCE(v_fare.base_fare, 0) > 0`):**
       - `v_fare_status := 'confirmed'`
       - `v_initial_fare := v_fare.base_fare`, `v_total_fare := v_fare.base_fare`
       - `v_fare_confirmed_by := v_user_id`, `v_fare_confirmed_at := pg_catalog.clock_timestamp()`
       - Usa direcciones canónicas (`canonical_origin_address` / `canonical_destination_address`) si están presentes.
     - **B. Carrera fuera de tarifario (`NOT matched`):**
       - `v_fare_status := 'pending_confirmation'`
       - `v_initial_fare := 0.00`, `v_total_fare := 0.00`
       - `v_fare_confirmed_by := NULL`, `v_fare_confirmed_at := NULL`
   - Ejecuta `INSERT INTO public.rides (..., initial_fare, total_fare, fare_status, fare_confirmed_by, fare_confirmed_at, payment_method, requester_person, ...)` con estos valores autoritativos.
4. **Actualización en `apps/jat-app/lib/services/corporate-rides.ts`:**
   - Pasar `p_destination_id`, `p_payment_method` y `p_requester_person` al invocar `create_corporate_ride_atomic`.
   - Utilizar `newRide.fare_status` y `newRide.total_fare` reales persistidos en BD para la respuesta HTTP.

---

## 4. Compatibilidad con Bloque 4B y Reglas de Seguridad

- **`trg_protect_ride_quote_integrity` (`BEFORE UPDATE`):** La creación es un `INSERT`; las carreras contractuales nacen `confirmed` (`25.00 Bs`) y las fuera de tarifario nacen `pending_confirmation` (`0.00 Bs`), sin tocar `active_quote_id` ni `fk_rides_active_quote_same_ride`.
- **`quote_ride_fare_atomic` / `respond_corporate_ride_quote_atomic`:** Las carreras fuera de tarifario ahora sí nacen en `pending_confirmation`, habilitando `quote_ride_fare_atomic` → `quoted` → `ACCEPT`/`REJECT`/`EXPIRED`.
- **`assign_corporate_favorite_driver_atomic` + `driver_quote_reservations`:** Con `pending_confirmation` persistido en BD, crea correctamente la reserva de `10 min`; con `confirmed` contractual, asigna inmediatamente si el favorito está elegible.
- **`assign_ride_driver_atomic` / `reassign_ride_driver_atomic` / `update_ride_status_atomic`:** Bloquean cualquier asignación/inicio hasta `confirmed`.
- **Seguridad `D-039`, `D-053` y anti-manipulación:** Si el cliente intenta enviar `base_fare` o `fare_status` alterados en el payload HTTP, el BFF los ignora y PostgreSQL recalcula desde `resolve_effective_corporate_fare`.

---

## 5. Matriz de Pruebas Obligatorias (12 Casenarios)

| # | Escenario | Resultado Esperado en BD (`public.rides`) y BFF |
|---|---|---|
| 1 | Contractual con tarifa válida (`Bs. 25`) | `fare_status = 'confirmed'`, `initial_fare = 25.00`, `total_fare = 25.00`, `active_quote_id = NULL` |
| 2 | Contractual con importe manipulado en payload HTTP (`total_fare: 1`) | Ignorado por BFF/SQL; BD persiste tarifa contractual real (`25.00`) |
| 3 | Fuera de tarifario | `fare_status = 'pending_confirmation'`, `initial_fare = 0.00`, `total_fare = 0.00` |
| 4 | Fuera de tarifario con favorito disponible | `fare_status = 'pending_confirmation'` + reserva `ACTIVE` (`10 min`) en `driver_quote_reservations` |
| 5 | Fuera de tarifario sin favorito | `fare_status = 'pending_confirmation'`, sin reserva; elegible para `quote_ride_fare_atomic` |
| 6 | Método de pago `Ticket` (con contrato válido / bloqueado sin contrato) | `payment_method = 'Ticket'` si elegible; rechazado si contrato bloqueado |
| 7 | Método de pago `QR` | `payment_method = 'QR'` persistido en `public.rides` |
| 8 | Método de pago `Efectivo` | `payment_method = 'Efectivo'` persistido en `public.rides` |
| 9 | Cotización posterior (`quote_ride_fare_atomic`) | Pasa de `pending_confirmation` → `quoted` + `ride_quotes` `PENDING_RESPONSE` |
| 10 | Rechazo de cotización (`REJECT`) | `fare_status = 'rejected'`, `status = 'cancelled'`, reserva `RELEASED` |
| 11 | Aceptación de cotización (`ACCEPT`) | `fare_status = 'confirmed'`, `initial_fare/total_fare` actualizados; `assigned` si reserva vigente |
| 12 | Regresión asignación y liquidación | Contractual asignable de inmediato; `ontheway` → `completed` → liquidación `80/20` sin regresiones |

---

## 6. Secuencia de Implementación y Criterios de Aceptación

1. Crear migración `20261226000002_...sql` + rollback + prueba PG17 (`DB` + `DB_RB`).
2. Actualizar `apps/jat-app/lib/services/corporate-rides.ts` y validar `tsc`, `eslint`, `next build`.
3. Tras autorización expresa: aplicar `20261226000002` en Staging (`93/93`), commit selectivo + `git push origin staging`, confirmar Preview `Ready`, y **re-ejecutar los 12 escenarios E2E `A–L`** (`PASS` requerido antes de reabrir cotizaciones).

---

## 7. Validación Final de Diseño (`FINAL DESIGN VALIDATION`)

1. **Firma RPC (`5` vs `8` args y `GRANT`/`REVOKE`):** `DROP FUNCTION IF EXISTS public.create_corporate_ride_atomic(UUID, TEXT, TEXT, TEXT, TEXT);` previo a crear la firma de 8 argumentos con `DEFAULT` en `p_observations..p_requester_person` elimina toda ambigüedad de sobrecarga y conserva compatibilidad con llamadas de 5 y 8 argumentos. Mantiene `SECURITY DEFINER`, `OWNER TO postgres`, `SET search_path = pg_catalog, public`, `REVOKE ALL FROM PUBLIC, anon, service_role` y `GRANT EXECUTE TO authenticated`.
2. **Resolución tarifaria (`resolve_effective_corporate_fare`, `20261125000002` L736–861):** Recibe `(UUID, TEXT, TEXT, UUID DEFAULT NULL)` y valida `auth.uid()`. Si `p_destination_id` no existe/no coincide lanza `22023`; si no hay coincidencia retorna `matched = FALSE, base_fare = 0.00, fare_status = 'pending_confirmation'`. Ningún monto enviado por el cliente puede alterar `initial_fare`/`total_fare`.
3. **Método de pago:** Rechaza cualquier valor fuera de `('Efectivo', 'QR', 'Ticket')`. Para `'Ticket'`, valida `ticket_allowed = TRUE` vía `_resolve_effective_company_contract_internal(p_company_id, (clock_timestamp() AT TIME ZONE 'America/La_Paz')::DATE, 0)` y persiste `payment_method` en `public.rides`.
4. **Trigger `trg_protect_ride_quote_integrity`:** Al ser `BEFORE UPDATE`, el `INSERT` contractual (`confirmed`, `fare_confirmed_by = v_user_id`, `fare_confirmed_at = clock_timestamp()`) y el `INSERT` fuera de tarifario (`pending_confirmation`, `0.00`) operan sin fricción, habilitando `quote_ride_fare_atomic` y `respond_corporate_ride_quote_atomic`.
5. **Rollback (`20261226000002_..._rollback.sql`):** Restaura 1:1 la firma de 5 argumentos (`20261209000002`) con sus `OWNER`/`GRANT`/`REVOKE` **sin** eliminar `ride_quotes` ni `driver_quote_reservations`. *Limitación documentada:* si se revierte la SQL sin revertir `corporate-rides.ts`, las llamadas de 8 argumentos fallarán.
6. **Matriz Final Validada (`12/12` casos cubiertos):** Llamada `5` args, llamada `8` args, contractual válida, fuera de tarifario, `Ticket` elegible, `Ticket` no elegible, `Efectivo`, `QR`, manipulación de importe desde cliente, manipulación de `fare_status`, reservas de favoritos (`10m`) y aceptación/rechazo de cotizaciones.

---

**Dictamen Final:** **`READY FOR IMPLEMENTATION`**
