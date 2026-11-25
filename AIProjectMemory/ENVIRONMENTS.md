# ENVIRONMENTS.md — Ambientes y Estado de Migraciones de JATapp

> **Regla de verificación:** Este documento distingue estrictamente entre *configuración conocida*, *estado documentado*, *estado verificado* y *estado pendiente de verificación*. No incluye credenciales, claves, tokens, URLs privadas ni identificadores sensibles de proyectos.

---

## 1. Descripción de Ambientes

| Ambiente | Propósito y Configuración Conocida | Estado Documentado | Estado Verificado | Pendiente de Verificación |
| :--- | :--- | :--- | :--- | :--- |
| **Laboratorio** | Contenedores locales PostgreSQL 17 aislados (`postgres:17-alpine`) para pruebas destructivas/reproducibles de migraciones y rollbacks. | Utilizado en Fase B, ADM-01 y C.1 (`RB-003` §5). | No consultado en esta auditoría documental. | Verificar limpieza/estado cuando se autorice nueva prueba de laboratorio. |
| **Local** | Servidor Next.js (`apps/jat-app`) configurado mediante archivos `.env*` locales y protegido por `ENV-GUARD` (`lib/supabase/env-guard.ts`). | Apunta a Staging con bloqueo fail-closed hacia Producción (`JATAPP_ENV_GUARD_AISLAMIENTO_SUPABASE.md`). | Presencia confirmada en disco de **5 archivos `.env*`** (no leídos): `.env.example` (raíz), `apps/jat-app/.env.example`, `apps/jat-app/.env.local`, `apps/jat-app/.env.development.local` y `apps/jat-app/.env.staging`. | Verificar arranque y conexión en sesión dedicada autorizada. |
| **Staging** | Proyecto Supabase de pruebas funcionales e integración continua (Vercel Preview / Local). | `RB-003` §5 documenta `58/58` migraciones y cierre `CM-2026-10-V1` intacto. | **NO VERIFICADA** (sin consulta a BD en esta auditoría). | Verificación directa en BD Staging + resolución de contradicción histórica en `RB-003`. |
| **Producción** | Proyecto Supabase productivo y despliegue Vercel Production. | `RB-003` indica sin modificaciones en Fases B y C y ADM-01/02 pendientes. | **NO VERIFICADA** (sin consulta a BD en esta auditoría). | Verificación controlada de solo lectura en tarea separada con autorización expresa. |

### Contradicción documental registrada (Pendiente de verificación)
- En `docs/RUNBOOKS/RB-003_RELEASE_MANIFEST_PENDING_PROD.md`: la **Sección 2** (15-Nov-2026) asigna un Project Ref como "Staging", mientras la **Sección 5** (24-Nov-2026) utiliza ese mismo Project Ref como "Producción" y otro distinto como "Staging". Se mantiene **pendiente de verificación directa de ambientes** sin resolver por inferencia ni exponer identificadores en este documento.

---

## 2. Inventario de Migraciones SQL (`apps/jat-app/supabase/migrations/`)

Todas las migraciones figuran como **creadas localmente** según evidencia en disco (`40` confirmadas en `HEAD`, `18` sin seguimiento `??`). Su aplicación en Staging y Producción figura como **NO VERIFICADA** hasta ejecutar una auditoría de ambientes expresamente autorizada.

| Migración | Creada local | Aplicada Staging | Aplicada Producción | Fecha verificación | Autorización |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `20260904000000_initial_schema.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20260907000001_rbac_and_customers.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20260907000002_financial_persistence.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20260907000003_add_cargo_description.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20260907000004_add_surcharges_to_rides.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20260911000001_settlement_architecture_v2.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20260911000002_settlement_rpc_and_rbac.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20260911000003_settlement_v2_1_refinements.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20260911000004_settlement_v2_2_draft_and_rls.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20260912000000_fix_settlement_qr_rule.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20260913000000_company_portal_feature_flag.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20260914000001_company_settlements_and_credit_ledger.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20260914000002_company_financial_rpcs.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20260915000000_company_financial_security_fixes.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20260922000001_enhance_customers_and_primary_contact.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20260922000002_company_contracts.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20260922000003_create_company_with_first_contact_rpc.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20260922000004_search_unified_requesters_rpc.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20260924000001_sync_offline_operations_atomic.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20260924000002_ticket_deliveries_schema.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20260925000001_phase2_backup_and_security_schema.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20260925000002_phase2_security_hardening.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20260925000003_phase2_sha256_completed_constraint.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20260925000004_phase5_advisory_lock.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20261002000000_user_protection_hardening.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20261003000000_create_and_pay_driver_settlement_rpc.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20261003000001_deploy_company_financial_rpcs.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20261003000002_company_payment_allocations.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20261005000000_corporate_numbering_yymm_sequence.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20261005000001_company_tax_treatment.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20261005211500_fix_get_user_role_execute_grant.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20261006000000_movil_reuse_and_baja_status.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20261007000000_client_contract_ticket_eligibility_atomic.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20261007000001_corporate_tickets_ride_id_unique.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20261007000002_ticket_nomenclature_simplification.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20261007000003_company_contracts_table_grants.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20261008000000_ticket_nomenclature_tc_sj.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20261008120000_ticket_nomenclature_sj_tk_anullation.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20261009000000_ride_reassignments.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20261009120001_ride_capacity_preassignment_atomic.sql` | Sí (`HEAD`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20261012000000_company_reports_permission.sql` | Sí (`??`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20261014000001_resolve_effective_company_contract.sql` | Sí (`??`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20261014000002_profiles_corporate_credentials.sql` | Sí (`??`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20261014000003_protect_profile_security_columns.sql` | Sí (`??`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20261016000000_h01_backup_security_and_concurrency.sql` | Sí (`??`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20261027000001_company_destinations_favorite_drivers_and_fare_status.sql` | Sí (`??`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20261027000002_stage2_corporate_rpc_and_fare_guardrail.sql` | Sí (`??`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20261029000001_harden_rides_rls_security.sql` | Sí (`??`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20261115000001_adm_01_user_permissions_hardening.sql` | Sí (`??`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20261115000002_adm_02_system_settings_rls_hardening.sql` | Sí (`??`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20261116120000_enforce_single_active_ontheway_ride.sql` | Sí (`??`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20261120000001_clients_granular_permissions.sql` | Sí (`??`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20261121000001_bitemporal_event_ledgers.sql` | Sí (`??`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20261122000001_global_closing_stage2.sql` | Sí (`??`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20261123000001_grant_select_driver_settlement_items.sql` | Sí (`??`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20261123000002_driver_settlements_fase_b.sql` | Sí (`??`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20261124000001_save_admin_system_settings_atomic.sql` | Sí (`??`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
| `20261124000002_global_closing_fase_c1.sql` | Sí (`??`) | NO VERIFICADA | NO VERIFICADA | Pendiente | Pendiente |
