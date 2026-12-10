# HANDOFF_PACKET.md — Paquete de Contexto Autocontenido (Sanitizado)

> **Advertencia obligatoria:** Ante cualquier contradicción, prevalecen las decisiones aprobadas de `DECISIONS.md` y la evidencia actual del repositorio. Las propuestas no constituyen decisiones aprobadas.

- **Fecha de generación:** 2026-12-10
- **Rama / Anclaje Git:** `staging` @ `ec086565e704baa345fa40a41db197e29dddeb1a`
- **Último commit:** `ec08656` (`feat(company): complete corporate portal block 4B`) + corrección local pendiente de commit (`CorporateRideProjection` / `CORPORATE_RIDE_SELECT`)
- **Estado de ambientes:** **Staging** migrado hasta `20261209000005` y desplegado (`Preview` `Ready` en `ec08656`); **Producción** y `apps/jat-demo` **NO TOCADOS / INTACTOS**.

---

## 1. Objetivo Alcanzado (`BLOCK 4B` + `QA E2E 4B-4D` + Corrección de proyecciones)

Se completó la evolución funcional del portal corporativo (`BLOCK 4B-1`, `4B-1.1`, `4B-2`, `4B-3`), su migración y validación E2E en Staging (`4B-4D`), y la corrección local del hallazgo de proyección amplia en `rides`:

1. **Filtros temporales `America/La_Paz` y paginación real (`BLOCK 4B-1` / `4B-1.1`):**
   - Helper puro `resolveLaPazDateRange()` para intervalos semiabiertos UTC-4 (`day`, `month`, `current_month`, `semester`, `year`, `range`, `all`).
   - `getCompanyRides()` y `GET /api/company/rides` con paginación `.range(...)`, `unfilteredTotalCount` para mantener el contador real de la pestaña «Todas», manejo controlado de `PGRST103` y consulta separada a `corporate_tickets_requester_v` (sin `settlement_id`).
   - Migración `20261209000005_block4b_1_rides_history_indexes.sql` (+ rollback) aplicada y verificada en Staging.
2. **Comprobante digital desde el historial (`BLOCK 4B-2`, Opción A):**
   - Ruta `/company/rides/[id]/ticket` con `getCorporateRideDigitalTicket()`, botón `Ver ticket` para `Efectivo`, `QR` y `Ticket`, reglas Opción A para conductor sin ampliar RLS ni consultar `drivers`/`profiles`/`system_settings`, impresión limpia (`print:hidden` en `Sidebar`, `Topbar` y barra de acciones) y respuesta `404` ante IDs inválidos o no autorizados.
3. **Restricciones del portal `REQUESTER` (`BLOCK 4B-3`):**
   - Ocultamiento en `Sidebar` y `/company/account` de `Usuarios & Solicitantes`, `Tickets Corporativos` y `Reportes de Consumo` para `REQUESTER`, más guardas del lado servidor en `/company/users`, `/company/tickets` y `/company/reports` (redirección a `/company/account` para `REQUESTER` y `/login` sin sesión o membresía válida).
4. **Corrección local de proyecciones (`Corporate Ride Projections`):**
   - Durante el QA en Staging se detectó que `GET /api/company/rides` devolvía `settlement_id: null` e `is_settled: false` por usar `select('*')` sobre `rides`.
   - Se reemplazó `select('*')` por `CORPORATE_RIDE_SELECT` (`27` columnas explícitas) y `CorporateRideProjection` en `getCompanyRides()`, `getCorporateRideDigitalTicket()` y `createCorporateRide()`, excluyendo `settlement_id`, `is_settled`, `fare_confirmed_by`, `fare_confirmed_at`, `effective_tax_mode`, `created_by` y `cancelled_by`.

---

## 2. Evidencias Principales

- **QA E2E manual en Chrome Staging (`ec08656`, `Preview` `Ready`):**
  - `PRIMARY_ADMIN` Empresa B: `6 PASS`, `1 NO_DATA` (sin carreras para probar comprobante), sin errores funcionales inesperados.
  - `PRIMARY_ADMIN` Empresa A: `7 PASS` (comprobante real validado con `@media print`, aislamiento multitenant confirmado; originó el hallazgo `select('*')`).
  - `REQUESTER` Empresa A: `8 PASS` (menú limitado, historial aislado sin la carrera del administrador, redirección servidor de `/company/users`, `/company/tickets`, `/company/reports` → `/company/account`, HTTP `404` al intentar abrir comprobante ajeno).
- **Validaciones locales tras la corrección de proyecciones:**
  - `test_block4b_1_rides_filters_and_isolation.mjs` (`PASS`, incluye verificación PG17 de proyección JSON sin columnas internas), `test_block4b_2_corporate_ride_ticket.mjs` (`PASS`), `test_block4b_3_requester_restrictions.mjs` (`PASS`), `pnpm exec tsc --noEmit` (`0` errores), `pnpm lint` (`0` errores, `5` warnings preexistentes), `pnpm build` (`35/35` páginas), `git diff --check` (`PASS`).

---

## 3. Decisiones Vigentes y Restricciones

- **Decisiones aplicables:** `D-018`, `D-025`–`D-030` (`apps/jat-demo` congelado), `D-033`–`D-039`, `D-046`–`D-053`.
- **Restricciones:** No tocar Producción, no ejecutar `supabase db push` (enlace CLI local apunta a otro proyecto), no modificar RLS, no commitear `AIProjectMemory/`, `lab/`, `AGENTS.md`, `CLAUDE.md` ni scripts operativos.

---

## 4. Pendientes y Próxima Sesión Propuesta

1. **Inmediato:** Commit selectivo y push a `staging` de la corrección de proyecciones (`corporate-rides.ts`, `CorporateRideRequestForm.tsx`, pruebas `4B-1`/`4B-2`) y verificación en Vercel Preview de que `GET /api/company/rides` omite `settlement_id` e `is_settled`.
2. **Siguiente fase:** Auditoría independiente del módulo financiero (solo lectura inicial: tickets corporativos, balance empresas, cuentas por cobrar, liquidaciones 80/20, efectivo/QR, eventos financieros y conciliación).
3. **Brechas funcionales pendientes:** Gestión de solicitantes en `/company/users` (edición, activación/desactivación, sucursales) y pruebas de escritura QA cuando se autoricen.

---

## 5. Archivos de ProjectBrain Actualizados

- `AIProjectMemory/NEXT_SESSION.md`
- `AIProjectMemory/ROADMAP.md`
- `AIProjectMemory/ENVIRONMENTS.md`
- `AIProjectMemory/HANDOFF_PACKET.md`
