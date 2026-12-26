# FASE 08 — BLOQUE 4B (ETAPA 2): AUDITORÍA FINAL BFF + WEBAPP (READ-ONLY)

**Fecha:** 2026-12-26  
**Rama:** `staging` (`779ab4bf69a2bf068be29486b6e01e31f179599c`, cambios locales sin commit ni push)  
**Modalidad:** Auditoría **READ-ONLY** (sin modificar código, SQL, Staging ni Producción)  
**Dictamen Final:** **`READY FOR COORDINATED STAGING RELEASE`**

---

## 1. Flujo de Reserva de Motoquero Favorito

- **Disponibilidad (`apps/jat-app/lib/services/corporate-rides.ts`):** `getCorporatePortalContext` invoca `get_corporate_favorite_drivers_availability(p_company_id)` mediante `supabaseUser` (RLS, sin abrir `SELECT` global sobre `public.drivers`), proyectando `is_eligible_now` hacia `CorporateRideRequestForm.tsx` (`L946–960`).
- **Validación autoritativa en PostgreSQL (`assign_corporate_favorite_driver_atomic`):** La elegibilidad (`is_active = TRUE`, `status NOT IN ('baja', 'offline')`, `count_assigned = 0`, `total_active < 2`, ausencia de reserva `ACTIVE` vigente en otra carrera) y la creación de la reserva de `10 min` (`reservation_expires_at = clock_timestamp() + INTERVAL '10 minutes'`) se ejecutan en PostgreSQL bajo bloqueo `FOR UPDATE` sobre `public.rides` y `public.drivers`, con expiración previa de filas `ACTIVE` vencidas (`H-02`).

---

## 2. Aceptación y Rechazo de Cotizaciones

- **Endpoint:** `POST /api/company/rides/[id]/quote-response` (`app/api/company/rides/[id]/quote-response/route.ts`).
  - Ejecuta `requireActiveApiUser` (Dual Transport Cookie/Bearer + `token_valid_after` + `session_id`), `role === 'CLIENT_USER'`, `assertPasswordChangeNotRequired`, y `getUserScopedSupabaseClient` (sin `service_role`).
  - Valida UUIDs, `decision IN ('ACCEPT','REJECT')` y `reason.length <= 250`.
  - Invoca `respond_corporate_ride_quote_atomic` mapeando `400`, `401`, `403` (`42501`/`D-039`), `404` (`NOT_FOUND`), `409` (`QUOTE_ALREADY_RESPONDED` / `RIDE_ALREADY_CANCELLED`) y `410` (`QUOTE_EXPIRED`).
- **Atomicidad:** Todas las transiciones económicas (`fare_status = 'confirmed'`/`'rejected'`/`'expired'`) y operativas (conversión de reserva vigente a `assigned` + `CONSUMED`, degradación a `pending` si expiró o pasó a `offline`/`baja`, o cancelación en `REJECT` con liberación `RELEASED`) ocurren atómicamente dentro de PostgreSQL.
- **Protección `D-053`:** `CORPORATE_RIDE_SELECT` excluye `settlement_id`, `created_by` y `cancelled_by`.

---

## 3. Kanban de Central (`/operations`)

- **Archivo:** `apps/jat-app/app/(dashboard)/operations/page.tsx`.
  - `handleConfirmFare` (`L1519+`) reemplazado por `quoteRideFare(..., 10)` (`quote_ride_fare_atomic`), actualizando estado local a `'quoted'`.
  - `handleTransitionStatus` (`L1443+`) bloquea `'ontheway'` siempre que `ride.fare_status !== 'confirmed'`.
  - Tarjetas Kanban y modal (`L2744+`, `L3882+`) muestran estados diferenciados (`pending_confirmation`, `quoted`, `expired`, `rejected`) y deshabilitan botones **Asignar** y **En Camino** si `fare_status !== 'confirmed'`.
  - En PostgreSQL, `assign_ride_driver_atomic`, `reassign_ride_driver_atomic` y `trg_protect_ride_quote_integrity` impiden cualquier asignación/inicio sin `fare_status = 'confirmed'` o sobre motoqueros con reserva `ACTIVE` vigente.

---

## 4. `GET /api/company/rides/active-sync` y Rendimiento

- **Archivo:** `apps/jat-app/app/api/company/rides/active-sync/route.ts`.
  - Valida `requireActiveApiUser` + `role === 'CLIENT_USER'` + `getUserScopedSupabaseClient`.
  - **Consultas Supabase por tick:** `1` Auth `getUser` + `1` `profiles` (+ `1` `is_session_valid_for_cutoff` si hay cutoff activo) + `1` RPC `get_corporate_active_rides_sync` (`3` o `4` ops totales). **No** invoca `getCorporatePortalContext` ni tablas estáticas.
  - **Exclusión terminal y aislamiento:** `get_corporate_active_rides_sync` filtra solo carreras no terminales bajo `D-039` (`PRIMARY_ADMIN` / `REQUESTER`).
  - **HTTP:** `Cache-Control: private, no-store`, `Vary: Authorization, Cookie` y `ETag` privado por usuario (`304` si `If-None-Match` coincide). Sin polling duplicado desde WebApp.

---

## 5. Regresión y Seguridad

- **Cero referencias** restantes a `confirm_ride_fare_atomic` ni `confirmRideFare` en `apps/jat-app/app/`, `lib/` y `components/` (verificado por `test_f08_b4b_bff_contracts.mjs`).
- **Tarifarios contractuales, particulares, liquidaciones y `DRIVER`:** Sin impacto negativo (`create_corporate_ride_atomic` mantiene `INSERT` directo en `confirmed`; `update_ride_status_atomic` y `create_driver_settlement_atomic` compatibles con el trigger).
- **Seguridad:** Cero uso de `service_role` para datos corporativos de usuario; Dual Transport intacto; `401/403` fail-closed.

---

## 6. Pruebas Existentes vs. Pruebas Faltantes y Riesgos

- **Pruebas ejecutadas (`PASS`):**
  - `node apps/jat-app/scripts/test_f08_b4b_sql_pg17.mjs` → `F08_B4B_PG17_ALL_PASS`
  - `node apps/jat-app/scripts/test_f08_b4b_bff_contracts.mjs` → `F08_B4B_WEBAPP_CONTRACTS_PASS`
  - `tsc --noEmit` (`0`), `eslint` (`0` err), `next build` (`47/47`).
- **Pruebas faltantes (requieren Staging tras liberación coordinada Alternativa C):**
  - Pruebas HTTP runtime en vivo contra `POST /api/company/rides/[id]/quote-response` y `GET /api/company/rides/active-sync` (`200/304/401/403/404/409/410`).
  - E2E visual en navegador real sobre `/operations` y `/company/rides` en Staging Preview.
  - Medición real de *Fluid Active CPU* y `p95` de `active-sync` en Staging.
- **Riesgos menores (`LOW`):**
  - `L-01`: `GET /api/company/rides/active-sync` no llama a `assertPasswordChangeNotRequired` (solo lectura de estado activo propio; opcional endurecer en siguiente ajuste).
  - `L-02`: `test_f03_b2_rpc_authorization_hardening.mjs` (heredado) referencia `confirm_ride_fare_atomic`.

---

## 7. Dictamen Final

**`READY FOR COORDINATED STAGING RELEASE`**
