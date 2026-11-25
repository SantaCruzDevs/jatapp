# ROADMAP.md — Estado Real Reconstruido de JATapp

> **Criterio de estado:** Se diferencia estrictamente entre *Completado y verificado*, *Completado según evidencia documental*, *En progreso*, *Pendiente*, *Pendiente de confirmación* y *Bloqueado*. La sola existencia de código o migración local no implica aplicación ni validación en ambientes remotos (`NO VERIFICADO` sin consulta directa autorizada).

---

## 1. Fases y Subfases Reconstruidas

| Fase / Subfase | Estado Global | Código existente | Migración local | Migración remota | Val. funcional | Staging | Producción | Referencias |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **Prototipo Comercial (`JAT-DEMO-003`)** | **Completado y verificado (Histórico)** | Sí (`apps/jat-demo/`) | N/A | N/A | N/A | N/A | N/A | `README.md`, `CHANGELOG.md`. **Eliminación pendiente de tarea independiente.** |
| **Sprint 1 (`JAT-S1`)** | **Completado según evidencia documental** | Sí | Sí (`20260904`–`20260915`) | NO VERIFICADO | Según docs S1 | NO VERIFICADO | NO VERIFICADO | `JAT-S1-FOUNDATIONS.md`, `JAT-S1-VALIDATION.md`, `REALTIME_HANDOFF.md`. |
| **Clientes, Contratos, Backups H-01 y Despacho** | **Pendiente de confirmación** | Sí (parcial en `HEAD`, parcial sin commit) | Sí (`20260922`–`20261016`, `20261116120000`) | NO VERIFICADO | NO VERIFICADO | NO VERIFICADO | NO VERIFICADO | Requiere confirmación funcional y consolidación Git. |
| **Hardening `ENV-GUARD` y `ADM-01`/`ADM-02`** | **Completado según evidencia documental** | Sí (`env-guard.ts`, APIs) | Sí (`20261115000001/02`, `20261124000001`) | NO VERIFICADO | Según `RB-003` | NO VERIFICADO *(reportado en `RB-003`)* | NO VERIFICADO | `JATAPP_ENV_GUARD_AISLAMIENTO_SUPABASE.md`, `RB-003` §5.1. |
| **Fase B — Liquidaciones de Motoqueros** | **Completado según evidencia documental** | Sí (`drivers/`, APIs RBAC) | Sí (`20261123000002`) | NO VERIFICADO | Según `RB-003` | NO VERIFICADO *(reportado en `RB-003`)* | NO VERIFICADO | `RB-003` §5.1 (80/20, pagos vs rendiciones, sin borradores UI). |
| **Fase C (C.1 / C.2 / C.3) — Cierre Global** | **Completado según evidencia documental** | Sí (`GlobalClosingPanel.tsx`, servicios) | Sí (`20261121000001`, `20261122000001`, `20261124000002`) | NO VERIFICADO | Según `RB-003` | NO VERIFICADO *(reportado en `RB-003`)* | NO VERIFICADO | `JATAPP_GLOBAL_CLOSING_IMPLEMENTATION.md`, `RB-003` §5.2. Pendiente cierre nov-2026 con Administración. |
| **Portal Corporativo — Base Actual** | **Pendiente de confirmación** | Sí (`app/(company)/`, `corporate-rides.ts`) | Sí (`20261027000001/02`) | NO VERIFICADO | Auditoría lectura (`AUD-2026-11-24-01`) | NO VERIFICADO | NO VERIFICADO | Código sin commit; ver brechas en `AUD-2026-11-24-01`. |
| **Evolución Portal: Cotización Cliente, Motor Tarifario, Sucursales y Mapas** | **Pendiente** | No | No | No | No | No | No | Decisiones `D-011`, `D-013`, `D-021`–`D-028` aprobadas; `D-018`–`D-019`, `D-031`–`D-032` pendientes. |
| **Verificación Formal de Ambientes y Promoción a Producción** | **Bloqueado / Pendiente de autorización** | N/A | N/A | NO VERIFICADO | NO VERIFICADO | NO VERIFICADO | NO VERIFICADO | Requiere autorización expresa; ver `RB-003` §5.4. |

---

## 2. Índice de Auditorías Realizadas

| ID de Auditoría | Fecha | Hash completo `HEAD` | Rama | Alcance | Referencia en `sources/` |
| :--- | :---: | :--- | :---: | :--- | :--- |
| **AUD-2026-11-24-01** | 2026-11-24 | `098b442edfa260dc060b7362eab6ad4f80b40d29` | `main` | Auditoría funcional de solo lectura sobre solicitud de carreras desde Portal de Clientes (`apps/jat-app`). | `AIProjectMemory/sources/README.md` (entregada en conversación). |
| **AUD-2026-11-24-02** | 2026-11-24 | `098b442edfa260dc060b7362eab6ad4f80b40d29` | `main` | Auditoría documental de solo lectura (`71` `M`, `55` `??` = `126` entradas pre-memoria; `85` archivos con `-uall`; `58` migraciones) y diseño de `AIProjectMemory`. *(Nota: el informe inicial reportó erróneamente `70 M / 46 ??`, corregido tras verificación independiente).* | `AIProjectMemory/sources/README.md` (entregada en conversación). |
