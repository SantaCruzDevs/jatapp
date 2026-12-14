# ENVIRONMENTS.md — Ambientes y Estado de Migraciones de JATapp

> **Regla de verificación:** Este documento distingue estrictamente entre *configuración conocida*, *estado documentado*, *estado verificado* y *estado pendiente de verificación*. No incluye credenciales, claves, tokens, URLs privadas ni identificadores sensibles de proyectos.

---

## 1. Descripción de Ambientes

| Ambiente | Propósito y Configuración Conocida | Estado Documentado | Estado Verificado | Pendiente de Verificación |
| :--- | :--- | :--- | :--- | :--- |
| **Laboratorio** | Contenedores locales PostgreSQL 16/17 aislados para pruebas destructivas/reproducibles de migraciones y rollbacks. | Utilizado en Fase B, ADM-01, C.1, Block 1 (`e795b21`) y Block 2 (`da00f1d`: migración → pruebas → rollback → re-migración PASS en PostgreSQL 16). | Contenedores detenidos al cierre documental de Block 2. | Verificar limpieza/estado cuando se autorice nueva prueba de laboratorio (Block 3). |
| **Local** | Servidor Next.js (`apps/jat-app`) configurado mediante `.env*` locales y protegido por `ENV-GUARD` (`lib/supabase/env-guard.ts`). | Apunta a Staging con bloqueo fail-closed hacia Producción. ESLint `0` errores, `tsc` `0` errores, `next build` aislado `PASS` (`30/30` páginas) en Block 2. | Presencia confirmada en disco de archivos `.env*` (no leídos ni modificados). | — |
| **Staging** | Proyecto Supabase de pruebas funcionales e integración continua (Vercel Preview / Local). | Migraciones de `Block 1`–`3`, `Block 4A`–`4E`, `Hardening Identidad Bloque 1`, `P0-01`, `P0-01.1`, `P0-04` y `P0-03` (`20261125000001`..`20261214000003`, `76/76`) aplicadas y registradas como `applied` en Staging; Vercel Preview en `01c060d` (`dpl_J3HANsvSWwVEw67mbTwfvF9ukpyF`) `Ready`. | Verificación `schema_migrations` (`76/76` hasta `20261214000003`), backup previo `staging_pre_p0_03_20261214.dump` (`4DE65C...`), `P0-03` QA DB (`BEGIN ... ROLLBACK`, 2023–2025 `STAGING_P003_QA_PASS`), Preview conectado a Staging (`0` reqs a Prod, `0` errores HTTP 500/JS). | Inspección visual de `/reports` y `GlobalClosingPanel` desde sesión `ADMIN`/`SUPERADMIN`; QA HTTP real `DRIVER` Settings / `PRIMARY_ADMIN` financiero / `A6`; pendiente `P0-05`, `P0-02`, Bloque 2 Auth Móvil y `BLOCK 5` Producción. |
| **Producción** | Proyecto Supabase productivo y despliegue Vercel Production. | Sin modificaciones en Fases B, C, Block 0..4E, Bloque 1, P0-01, P0-01.1 ni P0-04. | **NO MODIFICADO / AUDITORÍA READ ONLY BLOQUEADA** (sin credenciales locales de Producción y timeout `544` en CLI remoto). | Verificación controlada de solo lectura con credenciales o acceso autorizado en tarea separada. |

### Contradicción documental registrada (Pendiente de verificación)
- En `docs/RUNBOOKS/RB-003_RELEASE_MANIFEST_PENDING_PROD.md`: la **Sección 2** (15-Nov-2026) asigna un Project Ref como "Staging", mientras la **Sección 5** (24-Nov-2026) utiliza ese mismo Project Ref como "Producción" y otro distinto como "Staging". Se mantiene **pendiente de verificación directa de ambientes** sin resolver por inferencia ni exponer identificadores en este documento.

---

## 2. Inventario de Migraciones SQL (`apps/jat-app/supabase/migrations/`)

Las `58` migraciones previas fueron consolidadas en `main` (`b5338ef` / `40d44d8`) y las `2` nuevas migraciones de Block 1 (`e795b21`) y Block 2 (`da00f1d`) cuentan con scripts de rollback en `apps/jat-app/supabase/migrations/rollback/`. Su aplicación en Staging y Producción para Block 1 y Block 2 es **NO APLICADA** (y el estado general remoto de las 58 previas permanece **NO VERIFICADO** tras los últimos commits).

| Migración | Creada local | Aplicada Staging | Aplicada Producción | Rollback local | Autorización |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `20260904000000` – `20261009120001` *(40 migraciones base)* | Sí (`main`) | NO VERIFICADA | NO VERIFICADA | Parcial | Consolidado local |
| `20261012000000` – `20261124000002` *(18 migraciones consolidadas en `b5338ef`)* | Sí (`main`) | Reportado `58/58` en `098b442` *(no re-verificado)* | NO VERIFICADA | Sí (9 scripts) | Consolidado local |
| `20261125000001_corporate_hierarchy_and_identity.sql` *(Block 1)* | Sí (`e795b21`) | **APLICADA** | **NO APLICADA** | Sí (`rollback/20261125000001_..._rollback.sql`) | Staging verificado |
| `20261125000002_canonical_contracts_and_tariffs_resolution.sql` *(Block 2)* | Sí (`da00f1d`) | **APLICADA** | **NO APLICADA** | Sí (`rollback/20261125000002_..._rollback.sql`) | Staging verificado |
| `20261125000003_profile_login_aliases.sql` *(Block 3)* | Sí | **APLICADA** | **NO APLICADA** | — | Staging verificado |
| `20261209000001_block4a_corporate_memberships_and_invitations.sql` *(Block 4A-1)* | Sí (`d919928`) | **APLICADA** | **NO APLICADA** | Sí (`rollback/20261209000001_..._rollback.sql`) | Staging verificado |
| `20261209000002_block4a_corporate_isolation_and_offline_v20.sql` *(Block 4A-2)* | Sí (`d919928`) | **APLICADA** | **NO APLICADA** | Sí (`rollback/20261209000002_..._rollback.sql`) | Staging verificado |
| `20261209000003_block4a_3_company_invitations_lifecycle.sql` *(Block 4A-3)* | Sí (`d919928`) | **APLICADA** | **NO APLICADA** | Sí (`rollback/20261209000003_..._rollback.sql`) | Staging verificado |
| `20261209000004_block4a_5_corporate_portal_hardening.sql` *(Block 4A-5)* | Sí (`e358bc3`) | **APLICADA** | **NO APLICADA** | Sí (`rollback/20261209000004_..._rollback.sql`) | Staging verificado |
| `20261209000005_block4b_1_rides_history_indexes.sql` *(Block 4B-1)* | Sí (`ec08656`) | **APLICADA** | **NO APLICADA** | Sí (`rollback/20261209000005_..._rollback.sql`) | Staging verificado |
| `20261210000001_block4e_1_corporate_users_management.sql` *(Block 4E-1)* | Sí (`3892d86`) | **APLICADA** | **NO APLICADA** | Sí (`rollback/20261210000001_..._rollback.sql`) | Staging verificado |
| `20261210000002_block1_identity_hardening.sql` *(Bloque 1 Hardening)* | Sí (`5affb3d`) | **APLICADA** | **NO APLICADA** | Sí (`rollback/20261210000002_..._rollback.sql`) | Staging verificado |
| `20261210000003_p0_01_register_company_payment_tax_mode.sql` *(P0-01 FIFO + `tax_mode`)* | Sí (`20ca449`) | **APLICADA Y REPARADA (`73/73`)** | **NO APLICADA** | Sí (`rollback/20261210000003_..._rollback.sql`) | Staging verificado |
| `20261214000001_p0_01_1_effective_tax_mode_fifo.sql` *(P0-01.1 bitemporal + multi-régimen)* | Sí (`6093918`) | **APLICADA Y REPARADA (`74/75`)** | **NO APLICADA** | Sí (`rollback/20261214000001_..._rollback.sql`) | Staging verificado |
| `20261214000002_p0_04_global_closing_tax_and_overpayments.sql` *(P0-04 cierre mensual)* | Sí (`6093918`) | **APLICADA Y REPARADA (`75/75`)** | **NO APLICADA** | Sí (`rollback/20261214000002_..._rollback.sql`) | Staging verificado |
| `20261214000003_p0_03_closing_persistence_and_annual_p0_04.sql` *(P0-03 cierre anual P0-04)* | Sí (`01c060d`) | **APLICADA Y REPARADA (`76/76`)** | **NO APLICADA** | Sí (`rollback/20261214000003_..._rollback.sql`) | Staging verificado |
