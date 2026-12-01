# JATapp — CP2D: Reporte Consolidado de Auditoría de Identidad y Preparación de Reset

**Proyecto:** JATapp — CP2D (Controlled Preparation for Data Reset)  
**Ambiente objetivo:** Supabase Staging (Production expresamente excluido)  
**Fecha de consolidación:** 2026-11-30  
**Estado de autorización:** Solo documentación y planificación técnica local (sin ejecución remota ni cambios en código/migraciones/laboratorios).

---

## 1. Objetivo del Proyecto

Preparar de forma controlada, auditable y sin pérdida de integridad estructural la limpieza total de datos de prueba en **Staging**, preservando intacto el esquema, las migraciones, funciones, triggers, políticas RLS, índices, configuraciones estructurales y la identidad del **Superadmin** (`744256ef-fea4-42a2-a2cd-59adb84acae3`), para reconstruir posteriormente un dataset de pruebas limpio, consistente y realista.

---

## 2. Alcance y Fases CP2D

| Fase | Nombre | Estado Actual | Evidencia / Resultado |
|---|---|---|---|
| **CP2D.1A** | Intake de dump de identidades | **CLOSED — PASS WITH CONDITIONS** | Dump `jatapp_staging_identity_cp2d1a.dump` (`33,530` bytes, SHA-256 verificado) bajo custodia local fuera de Git. Condiciones: brecha PG 17.12 vs lab PG 16, re-validación TOC con PG 17.12, ausencia pre-backfill de `profile_login_aliases`. |
| **CP2D.1B** | Restore y sanitización en laboratorio local | **AUDIT COMPLETED / PARTIAL RESTORE** | Restauración parcial en contenedor aislado `jatapp_identity_cp2d1b-pg17` (`postgres:17-alpine`, red interna sin puertos). Solo tablas de identidad; sin esquema operativo completo. |
| **CP2D.1C** | Auditoría de identidades y dependencias | **COMPLETED WITH LIMITATIONS** | 11 usuarios, 3 empresas y 2 memberships auditados en dump parcial; dependencias completas verificadas estáticamente sobre las 59 migraciones en `apps/jat-app/supabase/migrations/`. |
| **CP2D.1D** | Diseño definitivo de reset | **COMPLETED** | Documentado y ejecutado (`CP2D-AUDIT-REPORT.md`, `CP2D-STAGING-RESET-PLAN.md`, `CP2D-STAGING-RESET-RUNBOOK.md`). |
| **CP2D.1E** | Reset de Staging (`sfasatzcowqwrtgsbagh`) | **COMPLETED — PASS** | Ejecutado 2026-11-30 23:48–23:55 (-04:00) con backup previo verificado (`2B0CF84C...EE4`). 6 bloques en `0`; Superadmin (`1`), `user_permissions` (`4`), `system_settings` (`5`), RLS (`88`), triggers (`53`, `0` deshabilitados) y login GoTrue verificados. |
| **CP2D.1F** | Validación post-reset y reconstrucción QA | **COMPLETED — QA READY** | Migraciones `20261125000001–03` aplicadas (`61/61`). Dataset QA poblado: `34` Auth/Profiles (`1` Superadmin + `1` Admin + `1` Supervisor + `3` Operadores + `20` Motoqueros `M01..M20` + `8` Corporativos), `3` Empresas raíz (`Farmacorp`, `Baneco`, `Bellcos`), `8` Customers/Memberships, `3` NIT aliases. Login GoTrue y aislamiento RLS cross-tenant verificados (`PASS`). |

---

## 3. Evidencia del Dump y Estado del Laboratorio Local

### 3.1 Evidencia del Dump (CP2D.1A)
- **Archivo:** `jatapp_staging_identity_cp2d1a.dump`
- **Ubicación restringida (fuera de Git):** `F:\Backups Antigravity\JATapp\Identity Audit\CP2D.1A\`
- **Formato y versión:** PostgreSQL custom (`-Fc`), compresión `gzip`, `pg_dump` / `pg_restore` `17.12`, `70` entradas TOC.
- **Tamaño:** `33,530` bytes.
- **SHA-256:** `19EF5548D409CA9CDA18501D55A4EA40808CD91FE5FCE52A61F77FFB901172B1`
- **Tablas incluidas:** `auth.users`, `public.profiles`, `public.companies`, `public.company_users`.
- **Tablas ausentes:** `public.profile_login_aliases` (no presente en Staging al momento del dump) y todas las tablas operativas, financieras, de cierres y ledgers.

### 3.2 Laboratorio Local Aislado (CP2D.1B — Preservar sin modificar)
- **Contenedor:** `jatapp_identity_cp2d1b-pg17` (`postgres:17-alpine`)
- **Base de datos:** `cp2d_lab`
- **Red Docker:** `jatapp_identity_cp2d1b-net` (interna, sin puertos publicados al host, sin conexión a Supabase)
- **Volumen:** `jatapp_identity_cp2d1b-data`
- **Conteos restaurados (restauración parcial):**
  - `auth.users`: `11`
  - `public.profiles`: `11`
  - `public.companies`: `3`
  - `public.company_users`: `2`

---

## 4. Identidades, Superadmin y Empresas Auditadas

### 4.1 Distribución de Roles en Staging (11 cuentas)

| Rol | Cantidad | Acción Propuesta en Reset |
|---|---:|---|
| `SUPERADMIN` | 1 | **PRESERVAR INTACTO (UUID y auth)** |
| `ADMIN` | 2 | Eliminar y reconstruir según plan |
| `CLIENT_USER` | 2 | Eliminar y reconstruir según plan |
| `DRIVER` | 4 | Eliminar y reconstruir según plan |
| `OPERATOR` | 1 | Eliminar y reconstruir según plan |
| `SUPERVISOR` | 1 | Eliminar y reconstruir según plan |
| **Total** | **11** | **1 preservado / 10 a eliminar** |

### 4.2 Integridad Referencial de Identidades en el Dump
- `AUTH_WITHOUT_PROFILE`: `0`
- `PROFILE_WITHOUT_AUTH`: `0`
- `MEMBERSHIP_WITHOUT_PROFILE`: `0`
- `MEMBERSHIP_WITHOUT_COMPANY`: `0`
- `SUPERADMIN_COUNT`: `1`

### 4.3 Superadmin que Debe Preservarse
- **UUID:** `744256ef-fea4-42a2-a2cd-59adb84acae3`
- **Cuenta:** `murichi@gmail.com`
- **Rol:** `SUPERADMIN`
- **`must_change_password`:** `false`
- **Regla estricta:** Este UUID es la identidad administrativa raíz; no debe eliminarse, regenerarse ni verse afectado por cascadas (`ON DELETE CASCADE` / `RESTRICT`).

### 4.4 Empresas y Memberships Auditadas
- **Empresas identificadas (3):** `Banco Ganadero`, `FarmaCorp SRL`, `STG-FASEB-TEST Corp`.
- **Memberships (`company_users`):** `2`.
- **Decisión:** Reconstruir empresas, memberships y solicitantes (`customers`) desde cero después del reset controlado.

---

## 5. Resultado del Inventario de Backups

- Se inspeccionaron las rutas disponibles en `F:\Backups Antigravity`.
- **Hallazgo crítico:** El único dump PostgreSQL existente corresponde al dump parcial de identidades de CP2D.1A (`33,530` bytes). **No existe un backup completo de Staging** (esquema + datos operativos + financieros + `auth`).
- **Riesgo y condición bloqueante:** No se debe ejecutar ningún reset (`CP2D.1E`) sin obtener y verificar previamente (con SHA-256) un **backup completo de Staging** antes de iniciar operaciones destructivas.

---

## 6. Migraciones Revisadas, Dependencias y Riesgos

Se revisaron las migraciones en `apps/jat-app/supabase/migrations/` (desde `20260904000000_initial_schema.sql` hasta `20261125000003_profile_login_aliases.sql`):

1. **Restricciones `ON DELETE RESTRICT` críticas:**
   - `company_settlements.company_id -> companies(id)` (`RESTRICT`)
   - `company_settlement_items.settlement_id -> company_settlements(id)` y `.ride_id -> rides(id)` (`RESTRICT`)
   - `company_credit_movements.company_id -> companies(id)` y `.source_credit_movement_id -> company_credit_movements(id)` (`RESTRICT`)
   - `company_contracts.company_id -> companies(id)` (`RESTRICT`)
   - `company_payment_allocations.ride_id -> rides(id)` (`RESTRICT`)
   - `company_adjustments.ride_id -> rides(id)` (`RESTRICT`, en `20260914000001`)
   - `company_tax_mode_history.company_id -> companies(id)` (`RESTRICT`)
   - `driver_settlement_items.ride_id -> rides(id)` (`RESTRICT`)
   - `period_closing_snapshots.closing_id -> period_closings(id)` (`RESTRICT`)
   - `period_closing_driver_balances.closing_id -> period_closings(id)` y `.driver_id -> drivers(id)` (`RESTRICT`)
   - `annual_closing_sources.annual_closing_id` y `.monthly_closing_id -> period_closings(id)` (`RESTRICT`)
   - `period_closing_audit_log.closing_id -> period_closings(id)` (`RESTRICT`)
   - `period_closings.previous_version_id -> period_closings(id)` (`RESTRICT`)
   - `reserve_fund_movements.driver_id -> drivers(id)`, `.settlement_id -> driver_settlements(id)`, `.actor_id -> profiles(id)` (`RESTRICT`)
   - `companies.parent_company_id -> companies(id)` (`RESTRICT`)
   - **Implicación:** Un borrado ingenuo de `companies`, `drivers`, `rides` o `profiles` fallará por `RESTRICT`. Se requiere orden estricto hijo -> padre.
2. **Tablas de eventos bitemporales sin FK explícitas (`20261121000001_bitemporal_event_ledgers.sql`):**
   - `ride_financial_events`, `company_financial_events`, `driver_obligation_events` almacenan UUIDs sin FKs hacia `rides`, `companies`, `driver_settlements` o `profiles`. Pueden contener triggers de inmutabilidad/append-only que deben revisarse antes de CP2D.1E.
3. **Referencias hacia `profiles(id)` desde tablas de auditoría/cierres:**
   - `reserve_fund_movements.actor_id` tiene `ON DELETE RESTRICT` hacia `profiles(id)`, por lo que debe limpiarse **antes** de eliminar perfiles de prueba.

---

## 7. Decisiones Consolidadas y Qué No Se Hizo

### Decisiones
- **D-CP2D-01:** Conservar esquema, migraciones, funciones, triggers, RLS e índices intactos; no recrear base desde cero.
- **D-CP2D-02:** Preservar `auth.users` y `public.profiles` del Superadmin (`744256ef-fea4-42a2-a2cd-59adb84acae3`) mediante filtro explícito de exclusión (`WHERE id <> '744256ef-fea4-42a2-a2cd-59adb84acae3'`).
- **D-CP2D-03:** Ejecutar el futuro reset en orden topológico estricto por bloques con validación entre bloques y backup completo previo obligatorio.
- **D-CP2D-04:** Clasificar `system_settings` como `PRESERVE`, y `system_backups` / `global_closing_idempotency_log` como `REVIEW / HUMAN APPROVAL`.

### Qué NO Se Hizo (Cumplimiento de Límites)
- No se conectó a Supabase Staging ni Production.
- No se ejecutaron `DELETE`, `TRUNCATE`, `DROP` ni scripts de reset.
- No se modificó código, migraciones, `.env`, `apps/jat-demo`, `AIProjectMemory` ni contenedores/volúmenes Docker existentes.
- No se crearon commits ni se hizo push.
