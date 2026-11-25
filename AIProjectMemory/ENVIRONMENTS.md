# ENVIRONMENTS.md — Ambientes y Estado de Migraciones de JATapp

> **Regla de verificación:** Este documento distingue estrictamente entre *configuración conocida*, *estado documentado*, *estado verificado* y *estado pendiente de verificación*. No incluye credenciales, claves, tokens, URLs privadas ni identificadores sensibles de proyectos.

---

## 1. Descripción de Ambientes

| Ambiente | Propósito y Configuración Conocida | Estado Documentado | Estado Verificado | Pendiente de Verificación |
| :--- | :--- | :--- | :--- | :--- |
| **Laboratorio** | Contenedores locales PostgreSQL 16/17 aislados para pruebas destructivas/reproducibles de migraciones y rollbacks. | Utilizado en Fase B, ADM-01, C.1, Block 1 (`e795b21`) y Block 2 (`da00f1d`: migración → pruebas → rollback → re-migración PASS en PostgreSQL 16). | Contenedores detenidos al cierre documental de Block 2. | Verificar limpieza/estado cuando se autorice nueva prueba de laboratorio (Block 3). |
| **Local** | Servidor Next.js (`apps/jat-app`) configurado mediante `.env*` locales y protegido por `ENV-GUARD` (`lib/supabase/env-guard.ts`). | Apunta a Staging con bloqueo fail-closed hacia Producción. ESLint `0` errores, `tsc` `0` errores, `next build` aislado `PASS` (`30/30` páginas) en Block 2. | Presencia confirmada en disco de archivos `.env*` (no leídos ni modificados). | — |
| **Staging** | Proyecto Supabase de pruebas funcionales e integración continua (Vercel Preview / Local). | En `098b442` se reportaron `58/58` migraciones aplicadas. **Las migraciones de Block 1 (`20261125000001`) y Block 2 (`20261125000002`) NO han sido aplicadas en Staging.** | **NO MODIFICADO** durante Block 1 ni Block 2. | Verificación directa en BD Staging + resolución de contradicción histórica en `RB-003`. |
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
| `20261125000001_corporate_hierarchy_and_identity.sql` *(Block 1)* | Sí (`e795b21`) | **NO APLICADA** | **NO APLICADA** | Sí (`rollback/20261125000001_..._rollback.sql`) | Solo LOCAL |
| `20261125000002_canonical_contracts_and_tariffs_resolution.sql` *(Block 2)* | Sí (`da00f1d`) | **NO APLICADA** | **NO APLICADA** | Sí (`rollback/20261125000002_..._rollback.sql`) | Solo LOCAL |
