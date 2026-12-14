# HANDOFF_PACKET.md — Paquete de Contexto Autocontenido (Sanitizado)

> **Advertencia obligatoria:** Ante cualquier contradicción, prevalecen las decisiones aprobadas de `DECISIONS.md` y la evidencia actual del repositorio. Las propuestas no constituyen decisiones aprobadas.

- **Fecha de generación:** 2026-12-14
- **Rama / Anclaje Git:** `staging` @ `20ca449c839e8926888c7ce5fb6b44f350f47b1e` (`origin/staging` sincronizada en `20ca449`)
- **Último commit:** `20ca449` (`fix(finance): align corporate payment tax and FIFO reporting`)
- **Estado de ambientes:** **Proyecto Staging** migrado hasta `20261210000003` (`73/73`, reparado como `applied`) y desplegado (`Preview` `Ready` en `20ca449`); **Proyecto Producción** y `apps/jat-demo` **NO TOCADOS / INTACTOS**.

---

## 1. Objetivo Alcanzado (`P0-01 — Pagos Corporativos con tax_mode y FIFO Acumulado`)

1. **RPC `public.register_company_payment_atomic` (`20261210000003`):**
   - Serialización por empresa (`FOR UPDATE` sobre `companies`) leyendo `tax_mode` (`SIN_FACTURA` 0%, `IVA_13` 13%, `EFECTIVA_14_94` 14.94%).
   - Impuesto calculado sobre la deuda agregada de carreras `Ticket` completadas no liquidadas (`ROUND(base_total * tax_rate, 2)`), excluyendo estrictamente `Efectivo` y `QR`.
   - Imputación FIFO por carrera (`ORDER BY created_at ASC, id ASC`) mediante redondeo acumulado (`SUM(caps) === deuda_corporativa_reconocida`, invariancia de prefijo ante nuevas carreras post-pago parcial, exclusión de pagos `voided`).
   - Independencia total de `driver_settlements` y `driver_settlement_items` (reparto 80/20 sobre bruto intacto).
2. **Alineación Frontend/KPI (`lib/reports/dashboard-kpis.ts`):**
   - `buildCompanyIndicatorDetails()` replicando el redondeo acumulado FIFO, orden determinístico lexicográfico (`created_at`, `id`) y evaluación `PAGADO` contra `totalWithTax`.

---

## 2. Evidencias Clasificadas por Tipo

- **Base de datos Staging:**
  - Respaldo completo previo + definición SQL de la RPC exportados antes de migrar.
  - Migración `20261210000003` aplicada y registrada (`73/73` en `schema_migrations`, sin reejecución de SQL).
  - QA controlado (`BEGIN; ... ROLLBACK;`): `SIN_FACTURA`, `IVA_13`, `EFECTIVA_14_94`, exclusión Cash/QR, parciales + nueva carrera post-parcial + sucesivo, anulación `voided` + repago, idempotencia + `23505`, invariancia de liquidaciones 80/20 (`QA_EXIT=0`, `0` residuos).
  - QA multi-sesión paralelo (`2` sesiones simultáneas) + liquidaciones sintéticas preexistentes: serialización exacta (`applied=113.00`, `overpayment=113.00`), snapshot 80/20 sin cambios y limpieza verificada (`ZERO_CHECK` limpio, `PHASE_B_EXIT=0`).
- **Pruebas locales y estáticas (`20ca449`):**
  - `test_p0_01_company_payment_tax_mode.mjs` (`PG17_EXIT=0`), `test_p0_01_dashboard_kpis_fifo.mjs` (`UNIT_EXIT=0`), `tsc --noEmit` (`TSC_EXIT=0`), `eslint` (`LINT_EXIT=0`), `next build` (`BUILD_EXIT=0`, `35/35`), `git diff --check` (`DIFF_CHECK_EXIT=0`), `apps/jat-demo` intacto.
- **Vercel Preview (`dpl_FS2QfBuWedbbWH8MCoWkbWJ61Uns`):**
  - Estado `Ready` en alias Staging, tráfico confirmado exclusivamente hacia Proyecto Staging (`0` solicitudes a Producción), `0` errores HTTP `500` y `0` errores JS de ejecución.

---

## 3. Pendientes Explícitos y Próximo Frente

- **Validación visual pendiente:** La inspección visual de los indicadores financieros desde una sesión `ADMIN`/`SUPERADMIN` todavía está pendiente (en Chrome solo se verificó una sesión `CLIENT_USER / REQUESTER`).
- **QA HTTP heredado pendiente (Bloque 1):** `DRIVER` rechazado (`403`) en Settings, `PRIMARY_ADMIN` autorizado en endpoints financieros y casos `A6` en HTTP real.
- **Próximo frente:** Auditoría e implementación de **P0-04 (`_compute_monthly_closing_cut`)**, seguido de `P0-02`, `P0-03`, `P0-05` y **Bloque 2 — API de Autenticación Móvil (`D-055`)**.
- **Decisiones aplicables:** `D-018`, `D-025`–`D-030`, `D-033`–`D-039`, `D-046`–`D-056`.
