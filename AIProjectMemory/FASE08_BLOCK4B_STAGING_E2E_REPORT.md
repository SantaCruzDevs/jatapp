# FASE 08 — BLOQUE 4B (ETAPA 2): REPORTE DE PUBLICACIÓN WEBAPP Y E2E EN STAGING

**Fecha:** 2026-12-26  
**Rama:** `staging`  
**Commits Selectivos Publicados:**
- `a089985` (`feat(db): add FASE 08 Bloque 4B quotation acceptance and driver reservations`)
- `e7641e5` (`feat(jat-app): implement FASE 08 Bloque 4B quotation acceptance BFF and WebApp`)  
**HEAD Local / `origin/staging`:** `e7641e5edb0c2dda8fc5d5d17e7dec4fbf382c50` (sincronizados)  
**Vercel Preview Deployment:** `dpl_T7MrPpGRwDytobdGpi6ZoZGzFnu8` (`● Ready`, `31s`)  
**URLs Preview:** `https://jatapp-lyyy54vek-daniel-murichis-projects.vercel.app` · `https://staging.motojat.santacruzdevs.com`  
**Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo`:** **INTACTOS**  
**Dictamen Final:** **`FAIL — CUTOVER BLOCKED`** *(La operación de cotizaciones permanece **SUSPENDIDA** en Staging hasta corregir el defecto bloqueante detectado en `create_corporate_ride_atomic` / `corporate-rides.ts`).*

---

## 1. Verificación de Deployment y Endpoints

- `GET https://staging.motojat.santacruzdevs.com/api/company/rides/active-sync` (sin sesión): **`401`** (`{"error":"Usuario no autenticado. Inicie sesión."}`).
- `POST /api/company/rides` (con `REQUESTER` autenticado): **`200`**.

---

## 2. Hallazgo Bloqueante Detectado en E2E Vivo (`create_corporate_ride_atomic`)

Durante la ejecución en vivo de `apps/jat-app/scratch/run_f08_b4b_staging_e2e.mjs` contra `https://staging.motojat.santacruzdevs.com` y Supabase Staging (`sfasatzcowqwrtgsbagh`), se detectó un defecto preexistente bloqueante en el flujo de creación de carreras corporativas:

- **Evidencia observada:**
  - **Escenario A (Contractual):** `POST /api/company/rides` devolvió `fare_status = 'confirmed'`, `is_contractual = true`, pero `ride.total_fare` en BD quedó en **`0`**.
  - **Escenario B (Fuera de tarifario):** `POST /api/company/rides` devolvió `fare_status = 'pending_confirmation'` en el JSON de respuesta, pero al invocar `quote_ride_fare_atomic` la BD respondió:  
    `{"success": false, "error": "La carrera no admite cotización en estado tarifario confirmed."}`.
- **Causa raíz verificada en código y migración (`20261209000002` L184–262 + `lib/services/corporate-rides.ts` L429–436):**
  - `create_corporate_ride_atomic` solo recibe 5 parámetros (`p_company_id`, `p_pickup_address`, `p_destination_address`, `p_observations`, `p_cargo_description`) y realiza `INSERT INTO public.rides` **omitiendo** `fare_status`, `initial_fare`, `total_fare` y `payment_method`.
  - Como `public.rides.fare_status` tiene `DEFAULT 'confirmed'` y `initial_fare`/`total_fare` tienen `DEFAULT 0.00`, **toda carrera creada por `POST /api/company/rides` nace en PostgreSQL con `fare_status = 'confirmed'` y `total_fare = 0.00`**, impidiendo que `quote_ride_fare_atomic` la cotice.

---

## 3. Resultado Individual de Escenarios E2E (`A–L`)

| ID | Escenario | Resultado | Observación |
|---|---|---|---|
| **A** | Flujo contractual normal | **FAIL (parcial)** | HTTP `200`, pero `rides.total_fare` en BD quedó en `0` en lugar de `25.00` |
| **B** | Fuera de tarifario sin favorito | **FAIL** | `quote_ride_fare_atomic` rechazó porque BD tenía `fare_status = 'confirmed'` |
| **C–L** | Cotización, reserva, aceptación, rechazo, expiración, concurrencia, `D-039`, roles y Kanban | **BLOCKED** | Bloqueados en el flujo E2E de entrada por el defecto de `create_corporate_ride_atomic` *(validados previamente a nivel SQL directo en `STAGING_CONTROLLED_ROLLBACK_QA_PASS` y PG17 `F08_B4B_PG17_ALL_PASS`)* |

---

## 4. Limpieza de Datos Sintéticos y Estado Final de Staging

- Todos los actores, empresas (`QA B4B Corp A/B`), destinos, conductores (`QA-998`), carreras y registros de `company_tax_mode_history` sintéticos fueron eliminados selectivamente.
- **Verificación post-limpieza:** `POST_CLEANUP_COUNTS = 3|0|0` (`3` carreras preexistentes intactas, `0` filas en `ride_quotes`, `0` filas en `driver_quote_reservations`, `0` usuarios QA residuales).

---

## 5. Acción Requerida (Pendiente de Autorización)

No se realizaron reparaciones improvisadas ni rollback. Para desbloquear la Etapa 2 y reabrir cotizaciones en Staging se requiere autorización expresa para:
1. Actualizar `create_corporate_ride_atomic` (nueva migración SQL) y `createCorporateRide` (`corporate-rides.ts`) para persistir autoritativamente `fare_status` (`'confirmed'` vs `'pending_confirmation'`), `initial_fare`, `total_fare` y `payment_method` en `public.rides` desde `resolve_effective_corporate_fare`.
2. Re-ejecutar los 12 escenarios E2E `A–L` en Staging Preview.
