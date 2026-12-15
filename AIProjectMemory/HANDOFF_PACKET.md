# HANDOFF_PACKET.md — Paquete de Contexto Autocontenido (Sanitizado)

> **Advertencia obligatoria:** Ante cualquier contradicción, prevalecen las decisiones aprobadas de `DECISIONS.md` y la evidencia actual del repositorio. Las propuestas no constituyen decisiones aprobadas.
> **Protocolo IDP obligatorio:** `BRAIN_BOOT` → `IMPLEMENTATION DISCOVERY` (consultar `IMPLEMENTATION_INVENTORY.md` + código/DB real) → `IMPACT ANALYSIS` → `DESIGN` → `AUTHORIZED IMPLEMENTATION` → `TESTING` → `DOCUMENTATION` → `HANDOFF`. Reutilizar y extender mecanismos existentes (ej. versionado nativo de `period_closings` vía `REOPENED` + `V2 CLOSED`) antes de proponer estructuras nuevas.

- **Fecha de generación:** 2026-12-15
- **Rama / Anclaje Git:** `staging` @ `6ff386c1f31d7e7cb7a2493ffa4fcfa77873334a` (`origin/staging` sincronizada en `6ff386c1`)
- **Último commit integrado:** `6ff386c1` (`feat(finance): implement corporate payment void and closed period rectification (p0-05)`)
- **Estado de ambientes:** **Proyecto Staging** migrado hasta `20261214000004` (`77/77`) + Vercel Preview (`dpl_3dtAfx46U8FUy9xZdh9k4nohkkjr` `Ready`); **Proyecto Producción** y `apps/jat-demo` **NO TOCADOS / INTACTOS**.

---

## 1. Objetivo Alcanzado (`P0-05` Integrado y Validado + Base `P0-01.1 / P0-04 / P0-03` en Staging)

1. **P0-05 (`20261214000004` — `IMPLEMENTED — INTEGRATED IN STAGING — E2E GROUP 1 PASSED — GROUP 2 PASSED`, `D-059`):**
   - `register_company_payment_atomic` rechaza pagos superiores a la deuda pendiente (sin generar nuevos sobrepagos ni créditos).
   - `void_company_payment_atomic` ejecuta anulaciones ordinarias fuera de períodos `CLOSED`, preserva `company_payment_allocations` y registra evento `VOIDED` con `effective_at` real; `_compute_monthly_closing_cut` vincula `VOIDED` de mes abierto anulado en mes posterior.
   - `correct_closed_period_payment_atomic` (`ADMIN`/`SUPERADMIN` vía `RECTIFY_CLOSED_PAYMENT`, manteniendo `REOPEN` exclusivo `SUPERADMIN` y `_reopen_closing_internal` privado) rectifica pagos en períodos `CLOSED` reutilizando versionado nativo (`V1 REOPENED → V2 CLOSED`), bloquea si hay meses posteriores `CLOSED` o cierre anual `CLOSED` (Opción 1A), invalida posteriores `VALIDATED` y serializa DAG incluyendo siempre `V1 + 1 mes` (con cambio de año) en orden cronológico ascendente.
   - Integración en servicios/UI (`company-account.ts` con `recorded_at`, `liquidation-pdf.ts` con `DOCUMENTO ANULADO`, `send-liquidation-email/route.ts` rechazando `voided`, modales y badge `ANULADO` en administración de cuenta corporativa).
2. **P0-01.1 + P0-04 + P0-03 (Integrados en Staging hasta `20261214000003`):**
   - Resolución fiscal bitemporal por carrera y FIFO multi-régimen (`P0-01.1`), corte mensual con impuesto acumulado y separación de sobrepagos (`P0-04`), persistencia fail-closed y cierre anual compatible (`P0-03`), manteniendo intacto el reparto 80/20 de `driver_settlements`.

---

## 2. Evidencias Clasificadas por Tipo

- **P0-05 Integrado en Staging y Validado E2E (`6ff386c1` + `dpl_3dtAfx46U8FUy9xZdh9k4nohkkjr`):**
  - Staging DB (`77/77`, migración `20261214000004` SHA-256 `139545926473892ECEE37316B665E0DA0A05CA09CD57441977991E582BA13AED`, rollback `03761104AA9559C2A7E78271ABF8BF23ED22BE582AC2FF634C61770B49B99867`) + FASE 6.3 (`PASS`) + Vercel Preview (`48/48` reqs a Staging, `0` a Producción). Commit funcional en `6ff386c1`; commit documental (`AIProjectMemory/`) pendiente.
  - **Grupo 1 E2E en Vercel Preview (`PASS WITH OBSERVATIONS`):** Flujo completo con empresa sintética aislada (`IVA_13`, `2` tickets), pago, rechazo de sobrepago, anulación ordinaria (`ANULADO` + PDF `DOCUMENTO ANULADO` + rechazo `400` en envío de email) y limpieza verificada en orden inverso (`0` residuales).
  - **Grupo 2 en PG17 desechable sobre backup de Staging (`FASE_7_6_GROUP2_ALL_PASS`):** Escenarios A–F con triggers append-only activos (`O`), consulta `getPeriodClosingVersionsAndAudit()` (`recorded_at` como `authenticated` `ADMIN`), `V1 REOPENED → V2 CLOSED` con hash de snapshot intacto, invalidación `DRAFT`, RBAC, bloqueos `CLOSED` mensual/anual, concurrencia `10/10` (`deadlocks=0`, `stale_validated=false`) y rollback completo (`ROLLBACK_PASS`).
  - **Observaciones conservadas:** (1) historial visual validado por contrato SQL/RLS sin interacción visual completa del modal; (2) RBAC de roles inferiores validado en DB pero no en sesiones UI Grupo 1; (3) hardening de `service_role` como observación futura no bloqueante.
  - Suite local + FASE 7.7: `P005_EXIT=0`, `COMP_EXIT=0` (30/30), `RB_AUDIT_EXIT=0`, `UNIT/P001/P0011/P003/P004=0`, `tsc`/`eslint` (`0` err)/`next build` (`35/35`)/`diff-check` (`0`).

---

## 3. Próximo Objetivo Inmediato: `ANDROID DRIVER`

- **Objetivo:** `ANDROID DRIVER — AUDITORÍA DE DEPENDENCIAS Y PREPARACIÓN DEL PILOTO`
- **Orden:** (1) Terminar entrega de P0-05; (2) Auditar código Android Driver y Flutter; (3) Auditar backend existente (APIs, RPC, permisos, RLS y transiciones); (4) Definir alcance mínimo del piloto; (5) Implementar backend Android y FCM; (6) Implementar app Flutter; (7) Integrar y probar en dispositivo Android físico; (8) Preparar QA integral de Staging y piloto controlado.
- **Restricciones:** Mapas, GPS y geolocalización automática quedan fuera de la primera entrega comercial; no abrir nuevos ciclos financieros salvo bloqueantes reales del piloto.
- **Decisiones aplicables:** `D-018`, `D-025`–`D-030`, `D-033`–`D-039`, `D-046`–`D-059`.
