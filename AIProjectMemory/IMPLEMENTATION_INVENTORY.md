# IMPLEMENTATION_INVENTORY.md — Inventario Verificado de Implementaciones (JATapp)

> **Regla permanente (Implementation Discovery Protocol — IDP):** Antes de diseñar o proponer cambios en cualquier módulo, consultar este inventario y verificar directamente el código, migraciones, RPCs, triggers y pruebas vigentes. Los estados permitidos son exclusivamente: `IMPLEMENTED`, `PARTIAL`, `MISSING`, `NEEDS_FIX`, `NEEDS_VALIDATION`, `DEPRECATED`.

- **Última actualización:** `2026-12-14` (`P0-05: IMPLEMENTED — VALIDATED LOCALLY — NOT DEPLOYED`)
- **HEAD de referencia:** `165f67a0685483e9cdfb675add73466225c560a8` (`staging`, más cambios locales P0-05 sin commit)

---

## 1. Portal Corporativo (`apps/jat-app`)

| Funcionalidad | Estado | Archivos / Migraciones / RPCs | Dependencias | Pruebas / Entornos | Commit / Limitaciones |
| :--- | :---: | :--- | :--- | :--- | :--- |
| **Aislamiento multitenant, membresías e invitaciones corporativas (`BLOCK 4A`)** | `IMPLEMENTED` | `20261209000001`..`04`; `lib/services/company-invitations.ts`; `app/(company)/company/*` | RLS `company_users`, `corporate_tickets_requester_v` | PG17 `12/12 PASS`, Chrome QA `3/3` perfiles en Staging | `d919928`, `e358bc3`. |
| **Historial de carreras con filtros `America/La_Paz`, paginación y proyección segura (`BLOCK 4B-1`, `4B-1.1`)** | `IMPLEMENTED` | `20261209000005`; `app/api/company/rides/route.ts`; `lib/services/corporate-rides.ts` (`CORPORATE_RIDE_SELECT`) | `corporate_tickets_requester_v` | PG17 + post-push Chrome `8/8 PASS` en Staging | `ec08656`, `b047457`. |
| **Comprobante digital corporativo (`BLOCK 4B-2`) y restricciones `REQUESTER` (`BLOCK 4B-3`)** | `IMPLEMENTED` | `app/(company)/company/rides/[id]/ticket/page.tsx`; `lib/services/tickets.ts`; layout corporativo | RLS `rides` y `corporate_tickets_requester_v` | PG17 + Chrome E2E `3/3` perfiles en Staging | `b047457`. |
| **Administración de usuarios corporativos (`BLOCK 4E`)** | `IMPLEMENTED` | `20261210000001`; `update_company_requester_atomic`; `PATCH /api/company/users/[id]`; `lib/i18n/corporate-labels.ts`; `CompanyUsersClient.tsx` | `get_company_users_and_invitations_atomic`, `create_company_invitation_atomic` | PG17 `12/12 PASS`, Staging RPC E2E, Chrome QA `3/3` perfiles | `3892d86`. Deuda visual menor en `/company/account` y `/company/rides/new`. |

---

## 2. Seguridad, Identidad y RBAC

| Funcionalidad | Estado | Archivos / Migraciones / RPCs | Dependencias | Pruebas / Entornos | Commit / Limitaciones |
| :--- | :---: | :--- | :--- | :--- | :--- |
| **Hardening de Identidad y Autorización `A1–A7` (`BLOQUE 1`, `D-054`)** | `PARTIAL` | `20261210000002`; `set_driver_availability_atomic`, `assign_ride_driver_atomic`, `accept_company_invitation_atomic` | `profiles`, `token_valid_after`, `requireActiveApiUser` | PG17 + concurrencia dual `PASS`, Staging DB `STAGING_QA_DB_FULL_PASS`, HTTP real `SUPERADMIN` + `REQUESTER` | `5affb3d`. Pendiente HTTP real: `DRIVER` en Settings, `PRIMARY_ADMIN` en emails financieros y casos `A6`. |
| **Jerarquía RBAC de gestión de usuarios** | `IMPLEMENTED` | `lib/rbac/user-management.ts` (`getVisibleRolesForActor`, `getCreatableRolesForActor`, `canManageTargetUser`) | `profiles.role` (`SUPERADMIN ≥ ADMIN ≥ SUPERVISOR ≥ OPERATOR`) | Unitarias + auditoría `BLOQUE 1` | `5affb3d`. |

---

## 3. Pagos Corporativos, Crédito y Facturación Fiscal

| Funcionalidad | Estado | Archivos / Migraciones / RPCs | Dependencias | Pruebas / Entornos | Commit / Limitaciones |
| :--- | :---: | :--- | :--- | :--- | :--- |
| **Registro de pagos corporativos con `tax_mode`, FIFO acumulado y resolución bitemporal (`P0-01`, `P0-01.1`, ajuste `P0-05`)** | `IMPLEMENTED` | `20261210000003`, `20261214000001`, `20261214000004`; `register_company_payment_atomic`; `lib/reports/dashboard-kpis.ts` (`buildCompanyIndicatorDetails`); `lib/services/company-account.ts` | `companies FOR UPDATE`, `company_tax_mode_history`, `company_payment_allocations` | PG17 (`P001_EXIT=0`, `P0011_EXIT=0`, `P005_EXIT=0`), Staging DB (`77/77`), Vercel Preview `dpl_3dtAfx46U8FUy9xZdh9k4nohkkjr` (Grupo 1 `PASS`) + PG17 réplica Grupo 2 (`PASS`) | `20ca449`, `6093918`, `6ff386c1`. Ajuste `P0-05` (`IMPLEMENTED — INTEGRATED IN STAGING — E2E GROUP 1 PASSED — GROUP 2 PASSED`): rechaza pagos `> deuda pendiente` sin generar nuevos sobrepagos/créditos. |
| **Exclusión de pagos `voided` en lectura KPI, PDF de estado de cuenta y movimientos** | `IMPLEMENTED` | `lib/reports/dashboard-kpis.ts` (`:511,:1273,:1371,:1425,:1531`); `lib/services/company-account.ts` (`includeVoided`, `payment_status`); `lib/services/statement-pdf.ts`; `lib/services/executive-reports.ts` | `company_payments.payment_status` | Unitarias `UNIT_EXIT=0` + `tsc`/`lint`/`build` | `20ca449`, `6093918` + extensión `includeVoided` local (`P0-05`). |
| **Anulación ordinaria de pagos corporativos (`P0-05`)** | `IMPLEMENTED` | `20261214000004_p0_05_void_and_closed_rectification.sql` (`139545926473892ECEE37316B665E0DA0A05CA09CD57441977991E582BA13AED`) + rollback exacto (`03761104AA9559C2A7E78271ABF8BF23ED22BE582AC2FF634C61770B49B99867`); `void_company_payment_atomic(uuid,text,varchar)`; columnas `void_reason`, `void_idempotency_key`, `void_request_fingerprint`, `void_closing_id`, `voided_by`; índice `uq_company_payments_void_idem_key`; `lib/services/company-account.ts` (`voidCompanyPayment`, `getPaymentPeriodClosingStatus`); `app/(dashboard)/admin/companies/[companyId]/account/page.tsx` (badge `ANULADO`, modal anulación); `lib/services/liquidation-pdf.ts` (`DOCUMENTO ANULADO`); `app/api/companies/send-liquidation-email/route.ts` (`400` si `voided`) | `companies FOR UPDATE`, `period_closings` (`CLOSED`), `company_financial_events` (`VOIDED`), `company_payment_allocations` (preservadas) | PG17 (`P005_EXIT=0`, `RB_AUDIT_EXIT=0`), Staging DB (`77/77`, FASE 6.3 `PASS`), Vercel Preview `dpl_3dtAfx46U8FUy9xZdh9k4nohkkjr` E2E Grupo 1 (`PASS WITH OBSERVATIONS`) + PG17 réplica Grupo 2 (`PASS`) | **`IMPLEMENTED — INTEGRATED IN STAGING — E2E GROUP 1 PASSED — GROUP 2 PASSED`** (`6ff386c1`). Obs.: RBAC roles inferiores validado en DB; hardening `service_role` futuro no bloqueante. |
| **Corrección excepcional de pagos en período `CLOSED` (`P0-05`)** | `IMPLEMENTED` | `20261214000004_p0_05_void_and_closed_rectification.sql` + rollback exacto; capacidad `RECTIFY_CLOSED_PAYMENT` (`ADMIN`/`SUPERADMIN`) en `has_global_closing_capability`; helper privado `_reopen_closing_internal`; `correct_closed_period_payment_atomic(uuid,text,varchar)` (`V1 REOPENED → V2 CLOSED`, `previous_version_id`, acción `RECTIFIED_PAYMENT` en `chk_period_closing_audit_log_action`); `lib/services/company-account.ts` (`correctClosedPeriodPayment`, `getPeriodClosingVersionsAndAudit` usando `recorded_at`); `account/page.tsx` (modales rectificación y versiones) | `period_closings`, `period_closing_snapshots`, `validate_monthly_closing_atomic`, `execute_monthly_closing_atomic`, `invalidate_validated_closing_atomic` | PG17 (`P005_EXIT=0`, `COMP_EXIT=0`: 30/30, `deadlocks=0`), Staging DB (`77/77`, FASE 6.3 `PASS`), PG17 réplica Grupo 2 (`FASE_7_6_GROUP2_ALL_PASS`: A–F, `recorded_at` como `ADMIN`, `10/10` concurrencia `deadlocks=0`, `stale_validated=false`, `ROLLBACK_PASS`) | **`IMPLEMENTED — INTEGRATED IN STAGING — E2E GROUP 1 PASSED — GROUP 2 PASSED`** (`6ff386c1`). Rechaza si hay meses posteriores `CLOSED` o anual `CLOSED` (Opción 1A); mantiene `REOPEN` exclusivo `SUPERADMIN`. Obs.: historial modal validado por contrato SQL/RLS sin interacción visual completa. |

---

## 4. Cierre Global Mensual y Anual (`Fase C`, `P0-04`, `P0-03`)

| Funcionalidad | Estado | Archivos / Migraciones / RPCs | Dependencias | Pruebas / Entornos | Commit / Limitaciones |
| :--- | :---: | :--- | :--- | :--- | :--- |
| **Versionado nativo y ciclo de vida inmutable de cierres (`Fase C`)** | `IMPLEMENTED` | `20261122000001`; `period_closings` (`version_number`, `previous_version_id`, `closing_code`, `REOPENED` → `V2 CLOSED`); `period_closing_snapshots` (append-only, `snapshot_sha256`); `prepare_*`, `validate_*`, `reopen_global_closing_atomic` | `protect_period_closings_lifecycle`, `prevent_closing_artifact_mutation`, `has_global_closing_capability` (`REOPEN` exclusivo `SUPERADMIN`) | PG17 + Staging DB `ROLLBACK` (`P0-03`/`P0-04`) | Reutilizar en `P0-05` sin crear versionado paralelo ni estado `CORRECTED`. |
| **Corte mensual bitemporal con impuesto acumulado y sobrepagos (`P0-04`, ajuste `P0-05`)** | `NEEDS_FIX` *(P0-02 pendiente; P0-05 integrado en Staging)* | `20261214000002`, `20261214000004`; `_compute_monthly_closing_cut`, `execute_monthly_closing_atomic`; `lib/services/global-closing.ts` | `ride_financial_events`, `company_financial_events`, `driver_obligation_events` | PG17 (`P004_EXIT=0`, `P005_EXIT=0`), Staging DB (`77/77`), PG17 réplica Grupo 2 (`PASS`) | `6093918`, `6ff386c1`. Ajuste `P0-05` (`IMPLEMENTED — INTEGRATED IN STAGING — E2E GROUP 1 PASSED — GROUP 2 PASSED`) vincula `VOIDED` de mes abierto anulado en mes posterior. **Pendiente en P0-02:** impuesto de carreras liquidadas. |
| **Persistencia fail-closed y cierre anual compatible con P0-04 (`P0-03`)** | `IMPLEMENTED` | `20261214000003`; `validate_annual_closing_atomic`, `execute_annual_closing_atomic`; `executive-reports.ts` (`savePeriodClosing`, `getHistoricalPeriodClosings`); `reports/page.tsx`; `dashboard-kpis.ts` (`evaluateAnnualClosingEligibility`) | `period_closings`, `period_closing_snapshots`, `GlobalClosingPanel.tsx` | PG17 `13/13 PASS`, multianual 2024–2025, Staging DB `ROLLBACK` (`STAGING_P003_QA_PASS`), Preview `dpl_J3HANsvSWwVEw67mbTwfvF9ukpyF` | `01c060d`, `165f67a`. Inspección visual `/reports` aprobada con observaciones por `0` datos en Staging. |

---

## 5. Liquidaciones Corporativas y de Motoqueros

| Funcionalidad | Estado | Archivos / Migraciones / RPCs | Dependencias | Pruebas / Entornos | Commit / Limitaciones |
| :--- | :---: | :--- | :--- | :--- | :--- |
| **Liquidaciones corporativas (`P0-02`)** | `NEEDS_FIX` | `20261005000001`; `create_company_settlement_atomic`; `lib/services/company-account.ts` (`getCompanyAccountMovements`) | `company_settlements`, `company_settlement_items`, `company_adjustments`, `_compute_monthly_closing_cut` | Auditado (solo lectura) | Regresiones críticas: sin `FOR UPDATE`, sin filtro `Ticket`, doble conteo, `<= period_end`, crash `NULL` inicial, ajustes rotos, régimen `companies.tax_mode`. |
| **Liquidaciones de motoqueros 80/20 (`Fase B`)** | `IMPLEMENTED` | `20261123000002`; `create_driver_settlement_atomic`, `void_driver_settlement_atomic` | `driver_settlements`, `driver_settlement_items`, `driver_obligation_events` | PG17 + Staging DB invariancia 80/20 verificada en `P0-01`/`P0-01.1`/`P0-04` | Intacto y aislado de impuestos corporativos. |

---

## 6. Módulos Futuros / Fuera de Alcance Inmediato

| Funcionalidad | Estado | Referencias / Diseño | Dependencias | Estado de Validación | Notas |
| :--- | :---: | :--- | :--- | :--- | :--- |
| **API de Autenticación Móvil (`Bloque 2`, `D-055`)** | `MISSING` | `D-055` en `DECISIONS.md` | `BLOQUE 1` (`A1–A7`) | Solo diseño aprobado | Siguiente frente tras `P0-05`/`P0-02`. |
| **Mapas, geocodificación y cálculo geográfico de tarifas** | `MISSING` | Auditorías previas en `ROADMAP.md` | — | Fuera de alcance de primera entrega comercial | Segunda fase comercial. |
