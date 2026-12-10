# ENVIRONMENTS.md — Ambientes y Estado de Migraciones de JATapp

> **Regla de verificación:** Este documento distingue estrictamente entre *configuración conocida*, *estado documentado*, *estado verificado* y *estado pendiente de verificación*. No incluye credenciales, claves, tokens, URLs privadas ni identificadores sensibles de proyectos.

---

## 1. Descripción de Ambientes

| Ambiente | Propósito y Configuración Conocida | Estado Documentado | Estado Verificado | Pendiente de Verificación |
| :--- | :--- | :--- | :--- | :--- |
| **Laboratorio** | Contenedores locales PostgreSQL 16/17 aislados para pruebas destructivas/reproducibles de migraciones y rollbacks. | Utilizado en Fase B, ADM-01, C.1, Block 1 (`e795b21`) y Block 2 (`da00f1d`: migración → pruebas → rollback → re-migración PASS en PostgreSQL 16). | Contenedores detenidos al cierre documental de Block 2. | Verificar limpieza/estado cuando se autorice nueva prueba de laboratorio (Block 3). |
| **Local** | Servidor Next.js (`apps/jat-app`) configurado mediante `.env*` locales y protegido por `ENV-GUARD` (`lib/supabase/env-guard.ts`). | Apunta a Staging con bloqueo fail-closed hacia Producción. ESLint `0` errores, `tsc` `0` errores, `next build` aislado `PASS` (`30/30` páginas) en Block 2. | Presencia confirmada en disco de archivos `.env*` (no leídos ni modificados). | — |
| **Staging** | Proyecto Supabase de pruebas funcionales e integración continua (Vercel Preview / Local). | Migraciones de `Block 1`–`3`, `Block 4A-1`..`4A-5` y `Block 4B-1` (`20261125000001`..`20261209000005`) aplicadas y verificadas en Staging; Vercel Preview en `ec08656` (`dpl_4Gn5Z2bk2zQbuMTpyvyHYJuH2Pfd`) `Ready`. | Verificación `READ ONLY` de índices y `schema_migrations` (`4B-4C.1`), más QA E2E en Chrome (`3/3` perfiles, `4B-4D`, `2026-12-10`). | Pendiente despliegue de corrección local de proyecciones en `corporate-rides.ts` (`CORPORATE_RIDE_SELECT`). |
| **Producción** | Proyecto Supabase productivo y despliegue Vercel Production. | Sin modificaciones en Fases B, C, Block 0, Block 1 ni Block 2. | **NO MODIFICADO / NO VERIFICADO**. | Verificación controlada de solo lectura en tarea separada con autorización expresa. |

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
