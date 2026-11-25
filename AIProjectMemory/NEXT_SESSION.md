# NEXT_SESSION.md — Punto de Retoma Inmediato

- **Última actualización:** `2026-11-25T10:47:00-04:00`
- **Hash completo de `HEAD`:** `f586042150e8e7c7dcb0024466a79149b089a543`
- **Rama actual:** `main`
- **Estado Git:**
  - `0` archivos staged (`STAGED_COUNT = 0`).
  - Cambios preexistentes preservados: `M apps/jat-app/next-env.d.ts` y `?? apps/jat-app/scripts/etapa1_results.json` (más cambios documentales en `AIProjectMemory/` pendientes de revisión/commit cuando se autorice).
  - **Sin push** a remoto y **sin deploy**.
  - **Staging y Producción** sin modificaciones.
  - **`apps/jat-demo`** congelado e intacto (`D-030`).

---

## 1. Estado Actual de Bloques Consolidados (Local)

1. **Block 0 — Higiene y validación local (`COMPLETADO`):**
   - Consolidado en `main` (`40d44d8`, `a134879`, `b5338ef`): `27` errores ESLint corregidos (`0` errores, `5` warnings preexistentes), `tsc --noEmit` = `0` errores, `next build` aislado contra Staging = `PASS` (`30/30` páginas), `.gitignore` protegiendo `.dump`.
2. **Block 1 — Jerarquía corporativa e identidad (`COMPLETADO`):**
   - **Commit:** `e795b216cebfc700bf5722b9025c823964d85f32` (`feat(jatapp): implement corporate hierarchy and identity block 1`).
   - **Alcance implementado y validado:** `companies.parent_company_id` (máximo 2 niveles matriz → sucursal, sin ciclos), `legal_entity_type` (`UNVERIFIED` por defecto, `JURIDICA`, `NATURAL`), `responsible_name`, `legal_representative_name`, `tax_verification_status`, `normalize_company_nit()` e índice único parcial `uq_companies_normalized_nit`, snapshots de titularidad/NIT en `company_contracts` con herencia de NIT matriz, `set_company_parent_atomic()`, `create_company_with_first_contact_atomic()`, trigger `lock_company_hierarchy_statement` (`SECURITY INVOKER`, `REVOKE FROM PUBLIC/anon`), tipos TS, servicios, UI y script `test_block1_corporate_hierarchy.mjs` + rollback SQL.
   - **Postergado deliberadamente:** `branch_code`, cambios en `company_users` (Block 4) y obligatoriedad de NIT para credenciales (Block 3).
3. **Block 2 — Contratos, tarifas e herencia matriz → sucursal (`COMPLETADO`):**
   - **Commit:** `da00f1dabdb0010a1de71089b7be3222d44d534e` (`feat(jatapp): implement contracts and tariff inheritance block 2`).
   - **Alcance implementado y validado:**
     - Corrección de `_resolve_effective_company_contract_internal` para permitir herencia válida matriz → sucursal aunque la sucursal no tenga `uses_ticket_contract = true` propio, manteniendo bloqueos propios (`suspended`, `cancelled`, `draft`, empresa inactiva).
     - Integración del resolver canónico en `update_ride_status_atomic` y comportamiento consistente para `expired_operative` y ausencia de tarifa.
     - Resolvers canónicos de tarifario y destinos: `_resolve_effective_company_destinations_internal`, `resolve_effective_company_destinations` y `resolve_effective_corporate_fare` con prioridad estricta **`OWN > INHERITED > NONE`** y protección contra spoofing de destinos en Portal Corporativo (`corporate-rides.ts`).
     - Preservación de históricos sin mutaciones retroactivas, permisos y `search_path` endurecidos.
     - **Auditoría y correcciones previas al commit:** rollback `20261125000002_canonical_contracts_and_tariffs_resolution_rollback.sql` completado para restaurar exactamente `_resolve_effective_company_contract_internal`, UTF-8/mojibake corregido (`MOJIBAKE_COUNT = 0`) y whitespace limpio. Validado en PostgreSQL 16 (migración → pruebas → rollback → re-migración), ESLint (`0` errores, `5` warnings), TypeScript (`0` errores) y `next build` aislado (`30/30` páginas).

---

## 2. Próximo Paso Obligatorio

**NO implementar Block 3 sin autorización explícita.**

Las decisiones **`D-033` a `D-039`** quedaron formalmente **APROBADAS** en `DECISIONS.md` (`2026-11-25`), por lo que **Block 3 está LISTO para iniciar únicamente cuando el propietario emita autorización explícita de implementación LOCAL**.

### Decisiones aprobadas que desbloquean Block 3 y guían Block 4A
1. **`D-033` (APROBADA):** Identificador interno `corp-{companyId}@internal.motojat.com` para empresas sin NIT ni correo (nunca expuesto al usuario ni usable para recovery).
2. **`D-034` (APROBADA):** Login dual (NIT/correo) resuelto y autenticado 100% server-side con cookies SSR, rate limiting y errores genéricos anti-enumeración.
3. **`D-035` (APROBADA):** Regla temporal `409 CONFLICT` ante ambigüedad de cuentas corporativas hasta Block 4A.
4. **`D-036`–`D-039` (APROBADAS para Block 4A+):** Política de duplicados en `customers`, TTL `72h` de invitaciones, modelo `LEGACY_SHARED` (*deny-by-default*) y regla estricta de historial personal (`rides.customer_id`, prohibido bypass por `created_by`).

### Resumen de alcance, exclusiones y pruebas previstas para Block 3
- **Alcance:** Tabla `profile_login_aliases` + backfill `@corp.motojat.com`, login dual server-side NIT/correo, emisión/reset de credenciales sin NIT obligatorio (`corp-{companyId}@internal.motojat.com`), preservación de `auth.users.id` al agregar NIT luego, coherencia en recuperación de contraseña, migración + `rollback/` + tests.
- **Exclusiones:** Sin subroles corporativos, `company_user_branches`, `company_invitations`, Block 4A, `apps/jat-demo`, Staging ni Producción.
- **Pruebas requeridas:** PostgreSQL 16 (migración, backfill, RLS, preservación de `profile_id` al agregar NIT, rollback y re-migración), tests negativos de seguridad (no enumeración, no fuga de email interno), ESLint, `tsc --noEmit` y `next build` aislado.

---

## 3. Restricciones Activas
- Prohibido hacer `push`, `deploy`, modificar Staging/Producción, `.env*`, `apps/jat-demo` o alterar `apps/jat-app/scripts/etapa1_results.json` sin autorización expresa.
- No iniciar Block 3 ni crear commits sin orden explícita del usuario.
