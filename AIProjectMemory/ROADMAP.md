# ROADMAP.md — Estado Real Reconstruido de JATapp

> **Criterio de estado:** Se diferencia estrictamente entre *Completado y verificado*, *Completado según evidencia documental*, *Completado localmente*, *Preparado / Pendiente de decisiones*, *Pendiente*, *Pendiente de confirmación* y *Bloqueado*. La sola existencia de código o migración local no implica aplicación ni validación en ambientes remotos (`NO VERIFICADO` / `NO APLICADO` sin consulta directa autorizada).

---

## 1. Fases Base y Bloques de Evolución Corporativa

| Fase / Bloque | Estado Global | Código / Commit | Migración local | Migración remota | Val. funcional | Staging | Producción | Referencias |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **Prototipo Comercial (`JAT-DEMO-003`)** | **Completado y verificado (Histórico)** | Sí (`apps/jat-demo/`, congelado) | N/A | N/A | N/A | N/A | N/A | `D-030`. **Eliminación pendiente de tarea independiente.** |
| **Sprint 1 (`JAT-S1`)** | **Completado según evidencia documental** | Sí (`main`) | Sí (`20260904`–`20260915`) | NO VERIFICADO | Según docs S1 | NO VERIFICADO | NO VERIFICADO | `JAT-S1-FOUNDATIONS.md`, `JAT-S1-VALIDATION.md`. |
| **Hardening `ENV-GUARD`, `ADM-01`/`ADM-02`, Liquidaciones (Fase B), Cierre Global (Fase C) y Block 0 (Higiene)** | **Completado localmente** | Sí (`40d44d8`, `a134879`, `b5338ef`) | Sí (hasta `20261124000002`) | NO VERIFICADO | ESLint `0`, `tsc` `0`, build `PASS` | `58/58` reportado en `098b442` *(no re-verificado tras Block 1/2)* | NO VERIFICADO | `RB-003` §5, `JATAPP_ENV_GUARD_AISLAMIENTO_SUPABASE.md`. |
| **Block 1 — Jerarquía corporativa e identidad** | **COMPLETADO (Local)** | `e795b216cebfc700bf5722b9025c823964d85f32` | Sí (`20261125000001` + rollback) | NO APLICADO | PG + `test_block1_corporate_hierarchy.mjs` | Sin cambios | Sin cambios | Matriz/sucursal, `normalize_company_nit`, `uq_companies_normalized_nit`, snapshots en contratos. |
| **Block 2 — Contratos, tarifas e herencia matriz → sucursal** | **COMPLETADO (Local)** | `da00f1dabdb0010a1de71089b7be3222d44d534e` | Sí (`20261125000002` + rollback) | NO APLICADO | PG16 + rollback + ESLint/TS/Build + `test_block2_contracts_and_tariffs.mjs` | Sin cambios | Sin cambios | Herencia contratos, `update_ride_status_atomic`, `resolve_effective_corporate_fare` (`OWN > INHERITED > NONE`), anti-spoofing destinos. |
| **Block 3 — Identidad y autenticación (dual login, `profile_login_aliases`, credenciales sin NIT)** | **PREPARADO / PENDIENTE DE DECISIONES DE ARQUITECTURA** | Pendiente de autorización | No | No | Auditoría read-only completada | Sin cambios | Sin cambios | Pendiente confirmar `D-033`, `D-034`, `D-035` antes de autorizar implementación LOCAL. |
| **Block 4 y Evolución Portal (Membresías/invitaciones, Cotización Cliente, Motor Tarifario y Mapas)** | **Pendiente** | No | No | No | No | No | No | `D-011`, `D-013`, `D-021`–`D-028` aprobadas; `D-018`–`D-019`, `D-031`–`D-032` pendientes. |
| **Verificación Formal de Ambientes y Promoción a Producción** | **Bloqueado / Pendiente de autorización** | N/A | N/A | NO VERIFICADO | NO VERIFICADO | NO VERIFICADO | NO VERIFICADO | Requiere autorización expresa; no hay push ni deploy autorizado. |

---

## 2. Índice de Auditorías Realizadas

| ID de Auditoría | Fecha | Hash completo `HEAD` | Rama | Alcance | Estado / Referencia |
| :--- | :---: | :--- | :---: | :--- | :--- |
| **AUD-2026-11-24-01** | 2026-11-24 | `098b442edfa260dc060b7362eab6ad4f80b40d29` | `main` | Auditoría funcional de solo lectura sobre solicitud de carreras desde Portal de Clientes (`apps/jat-app`). | `AIProjectMemory/sources/README.md` |
| **AUD-2026-11-24-02** | 2026-11-24 | `098b442edfa260dc060b7362eab6ad4f80b40d29` | `main` | Auditoría documental de solo lectura y diseño de `AIProjectMemory`. | `AIProjectMemory/sources/README.md` |
| **AUD-2026-11-25-B2-FINAL** | 2026-11-25 | `e795b216cebfc700bf5722b9025c823964d85f32` -> consolidado en `da00f1dabdb0010a1de71089b7be3222d44d534e` | `main` | Auditoría independiente post-implementación y validación final de Block 2 (rollback completo restaurado, UTF-8/whitespace corregidos, PG16 + ESLint/TS/Build PASS). | **APROBADO PARA CONSOLIDACIÓN LOCAL** (consolidado en `da00f1d`). |
| **AUD-2026-11-25-B3-PREP** | 2026-11-25 | `da00f1dabdb0010a1de71089b7be3222d44d534e` | `main` | Auditoría de preparación de solo lectura para Block 3 (Identidad y autenticación): brecha credenciales sin NIT, alias de login, cuentas legadas `@corp.motojat.com`, riesgos PII/enumeración y decisiones pendientes `D-033`–`D-035`. | **LISTO CONDICIONADO A DECISIONES `D-033`–`D-035`**. |
