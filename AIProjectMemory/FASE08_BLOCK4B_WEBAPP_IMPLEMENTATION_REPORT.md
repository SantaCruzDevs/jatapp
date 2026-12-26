# FASE 08 — BLOQUE 4B (ETAPA 2): REPORTE DE IMPLEMENTACIÓN BFF + WEBAPP

**Fecha:** 2026-12-26  
**Rama:** `staging` (`779ab4bf69a2bf068be29486b6e01e31f179599c`, sin commits, push ni deploy)  
**Estrategia aprobada:** Alternativa C — Liberación Coordinada SQL + WebApp  
**Entorno ejecutado:** Local (`apps/jat-app`, sin aplicar SQL en Staging ni modificar Producción, Flutter o `apps/jat-demo`)  
**Dictamen:** **`PASS` (Etapa 2 Local compilada y validada; lista para revisión y autorización expresa de ventana coordinada en Staging)**

---

## 1. Archivos Creados y Modificados

- **Nuevos Endpoints BFF (`apps/jat-app/app/api/company/rides/`):**
  - `app/api/company/rides/[id]/quote-response/route.ts` (`POST /api/company/rides/[id]/quote-response`)
  - `app/api/company/rides/active-sync/route.ts` (`GET /api/company/rides/active-sync`)
- **Rutas y Servicios Actualizados:**
  - `app/api/company/rides/route.ts` (mensajes de respuesta alineados a reserva temporal `10 min` y flujo de aceptación)
  - `lib/services/rides.ts` (reemplazo de `confirmRideFare` por `quoteRideFare` + `releaseDriverQuoteReservation`)
  - `lib/services/corporate-rides.ts` (`active_quote_id` en `CORPORATE_RIDE_SELECT`, proyección `active_quote`, `active_reservation`, `effective_fare_status`, y `get_corporate_favorite_drivers_availability` en `getCorporatePortalContext`)
- **Interfaces WebApp:**
  - `app/(dashboard)/operations/page.tsx` (Kanban: reemplazo de `confirmRideFare` por `quoteRideFare`, manejo de `pending_confirmation`, `quoted`, `expired`, `rejected`, bloqueo de **Asignar** y **En Camino** mientras `fare_status !== 'confirmed'`)
  - `components/corporate/CompanyRidesList.tsx` (visualización de cotización `Bs. X`, estados `pending_confirmation`/`quoted`/`expired`/`rejected`, botones **Aceptar Tarifa** y **Rechazar** vía `POST /api/company/rides/[id]/quote-response`)
- **Pruebas:**
  - `apps/jat-app/scripts/test_f08_b4b_bff_contracts.mjs`

---

## 2. RPC Utilizadas y Contratos Implementados

- `quote_ride_fare_atomic` (desde `quoteRideFare` en `rides.ts` / Kanban `/operations`).
- `release_driver_quote_reservation_atomic` (desde `releaseDriverQuoteReservation` en `rides.ts`).
- `respond_corporate_ride_quote_atomic` (desde `POST /api/company/rides/[id]/quote-response`, cliente `supabaseUser` sin `service_role`, mapeando `400`, `401`, `403`, `404`, `409`, `410`).
- `get_corporate_active_rides_sync` (desde `GET /api/company/rides/active-sync` con `Cache-Control: private, no-store` y `ETag` privado `304`).
- `get_corporate_favorite_drivers_availability` (desde `getCorporatePortalContext` en `corporate-rides.ts`).
- **Cero consumidores restantes** de `confirm_ride_fare_atomic` / `confirmRideFare` en `apps/jat-app/app/`, `lib/` y `components/`.

---

## 3. Pruebas Ejecutadas y Resultados

1. **`tsc --noEmit` (`./apps/jat-app/node_modules/.bin/tsc -p apps/jat-app/tsconfig.json --noEmit`):** **PASS** (`0` errores).
2. **`eslint` (`npm --prefix apps/jat-app run lint`):** **PASS** (`0` errores, `5` warnings preexistentes en `login/page.tsx` y `admin/users/page.tsx`).
3. **`next build` (`npm --prefix apps/jat-app run build`):** **PASS** (`47/47` páginas estáticas, incluyendo `/api/company/rides/[id]/quote-response` y `/api/company/rides/active-sync`).
4. **Suite de contratos BFF/WebApp (`node apps/jat-app/scripts/test_f08_b4b_bff_contracts.mjs`):** **PASS** (`F08_B4B_WEBAPP_CONTRACTS_PASS`: verifica `0` referencias a `confirm_ride_fare_atomic`/`confirmRideFare`, Dual Transport, `D-039`, `410/409/404/403`, `private, no-store`, `ETag`/`304`, Kanban y `CompanyRidesList.tsx`).
5. **Suite SQL PG17 (`node apps/jat-app/scripts/test_f08_b4b_sql_pg17.mjs`, Etapa 1):** **PASS** (`F08_B4B_PG17_ALL_PASS`).

---

## 4. Riesgos Pendientes y Secuencia de Liberación Coordinada

- **Pendiente de ejecución autorizada en Staging:**
  1. Backup `pg_dump` de Supabase Staging (`sfasatzcowqwrtgsbagh`).
  2. Aplicar `20261226000001_f08_b4b_quotation_acceptance_and_reservations.sql` en Staging (`92/92`).
  3. Commit selectivo + push de Etapa 1 + Etapa 2 a `origin/staging` para que Vercel Preview (`staging.motojat.santacruzdevs.com`) despliegue inmediatamente junto a la nueva SQL.
  4. Validación E2E en vivo en Staging Preview (Kanban + Portal Corporativo + `active-sync` + medición real de consumo).
- **Nota:** `apps/jat-app/scripts/test_f03_b2_rpc_authorization_hardening.mjs` (suite histórica de `confirm_ride_fare_atomic`) requerirá actualización si se re-ejecuta la suite `f03_b2` sobre el nuevo esquema.
