# HANDOFF_PACKET.md — Paquete de Contexto Autocontenido (Sanitizado)

> **Advertencia obligatoria:** Ante cualquier contradicción, prevalecen las decisiones aprobadas de `DECISIONS.md` y la evidencia actual del repositorio. Las propuestas no constituyen decisiones aprobadas.

- **Fecha de generación:** 2026-12-14
- **Rama / Anclaje Git:** `staging` @ `01c060dbd6968916079c7ac1223f5ca828c8e1cf` (`origin/staging` sincronizada en `01c060d`)
- **Último commit:** `01c060d` (`fix(finance): complete annual closing persistence`)
- **Estado de ambientes:** **Proyecto Staging** migrado hasta `20261214000003` (`76/76`, reparado como `applied`) y desplegado (`Preview` `Ready` en `01c060d`); **Proyecto Producción** y `apps/jat-demo` **NO TOCADOS / INTACTOS**.

---

## 1. Objetivo Alcanzado (`P0-01.1 + P0-04 — Resolución Fiscal Bitemporal y Cierre Global Mensual`)

1. **P0-01.1 (`20261214000001` — `register_company_payment_atomic` + TypeScript):**
   - Resolución fiscal determinística por carrera (`rides.effective_tax_mode` → `company_tax_mode_history` bitemporal por `valid_from`/`valid_to`/`recorded_at`/`event_sequence`/cutoff → `companies.tax_mode` → `SIN_FACTURA`) y acumuladores FIFO independientes por régimen en orden `created_at ASC, id ASC`.
   - Alineación en `lib/reports/dashboard-kpis.ts`, `lib/services/company-account.ts` y `lib/services/statement-pdf.ts`.
2. **P0-04 (`20261214000002` — `_compute_monthly_closing_cut` + `execute_monthly_closing_atomic` + TypeScript):**
   - Columnas aditivas `period_corporate_tax` y `unreconciled_overpayments` (`DEFAULT 0.00`) en `period_closing_snapshots`.
   - Impuesto corporativo marginal acumulado por `(company_id, resolved_tax_mode)`, signo `-ABS` para `credit_discount` y `+ABS` para `charge_increase`, inclusión de pagos `confirmed` + `unreconciled_overpayment` usando `applied_amount` para `closing_receivables >= 0`, `amount` para `period_corporate_payments`, y `overpayment_amount` como fuente única no duplicada para `unreconciled_overpayments >= 0`.
   - Independencia total de `driver_settlements` y `driver_settlement_items` (reparto 80/20 sobre bruto intacto).

---

## 2. Evidencias Clasificadas por Tipo (incluye P0-03 Local)

- **P0-03 Integrado y Validado en Staging (`01c060d`, `20261214000003`):**
  - Respaldo previo verificado (`pg_restore`) antes de migrar; migración aplicada y registrada (`76/76` en `schema_migrations`, `98` políticas RLS intactas).
  - QA Staging (`BEGIN; ... ROLLBACK;`): `2023` (`has_clamped_receivables=true`), `2024` (`tax=27.94`, `ov=30.00`, `close=114.94`, `has_clamped_receivables=false`), `2025` (`open=114.94`, `ov=45.00`, `close=0.00`, `has_clamped_receivables=false`), inmutabilidad `CLOSED`, rechazo de hash corrupto y `0` residuos tras `ROLLBACK`.
  - Vercel Preview (`dpl_J3HANsvSWwVEw67mbTwfvF9ukpyF`): `Ready`, tráfico exclusivamente hacia Proyecto Staging (`0` solicitudes a Producción), `0` errores HTTP `500` y `0` errores JS.
- **Regresiones y estática locales:** `UNIT_EXIT=0`, `P001_EXIT=0`, `P0011_EXIT=0`, `P004_EXIT=0`, `TSC_EXIT=0`, `LINT_EXIT=0` (`0` errores, `5` warnings preexistentes), `BUILD_EXIT=0` (`35/35`), `DIFF_CHECK_EXIT=0`.

- **Base de datos Staging:**
  - Respaldo completo previo (`pg_restore` verificado) antes de migrar.
  - Migraciones `20261214000001` y `20261214000002` aplicadas y registradas (`75/75` en `schema_migrations`, sin reejecución de SQL, `98` políticas RLS intactas, `0` snapshots previos alterados).
  - QA controlado (`BEGIN; ... ROLLBACK;`): `P0-01.1` (multi-régimen FIFO, sobrepago `unreconciled_overpayment`, idempotencia) + `P0-04` (aislamiento `recorded_at <= p_cutoff_recorded_at`, invariancia de corte y `driver_settlements` intacto, `STAGING_QA_EXIT=0`, `0` residuos).
- **Pruebas locales y estáticas (`6093918`):**
  - `test_p0_01_1_effective_tax_mode_fifo.mjs` (`P0011_EXIT=0`), `test_p0_04_global_closing_tax_and_overpayments.mjs` (`P004_EXIT=0`), `test_p0_01_company_payment_tax_mode.mjs` (`P001_EXIT=0`), `test_p0_01_dashboard_kpis_fifo.mjs` (`UNIT_EXIT=0`), `tsc --noEmit` (`TSC_EXIT=0`), `eslint` (`LINT_EXIT=0`, `5` warnings preexistentes), `next build` (`BUILD_EXIT=0`, `35/35`), `git diff --check` (`DIFF_CHECK_EXIT=0`), `apps/jat-demo` intacto.
- **Vercel Preview (`dpl_HkCwx3JSzX96cbF6kogL7uUWkspH`):**
  - Estado `Ready` en alias Staging, tráfico confirmado exclusivamente hacia Proyecto Staging (`0` solicitudes a Producción), `0` errores HTTP `500` y `0` errores JS.
- **Auditoría READ ONLY de Producción:**
  - Bloqueada por ausencia de credenciales locales de Producción y timeout (`544`) en CLI remoto; Producción sin alteraciones.

---

## 3. Pendientes Explícitos y Próximo Frente

- **Validación visual pendiente:** La inspección visual de `/reports` y `GlobalClosingPanel` desde una sesión `ADMIN`/`SUPERADMIN` sigue pendiente (Chrome autenticado como solicitante corporativo y Staging BD con `0` carreras `Ticket`, `0` pagos, `0` liquidaciones y `0` cierres).
- **Próximo frente (orden recomendado):** Implementación de **P0-05** (`void_company_payment_atomic`) → **P0-02** (`create_company_settlement_atomic` + `_compute_monthly_closing_cut`), y **Bloque 2 — API de Autenticación Móvil (`D-055`)**.
- **Decisiones aplicables:** `D-018`, `D-025`–`D-030`, `D-033`–`D-039`, `D-046`–`D-058`.
