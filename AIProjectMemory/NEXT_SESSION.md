# NEXT_SESSION.md — Punto de Retoma Inmediato

- **Última actualización:** `2026-11-25T09:18:00-04:00`
- **Hash completo de `HEAD`:** `da00f1dabdb0010a1de71089b7be3222d44d534e`
- **Rama actual:** `main`
- **Estado Git:**
  - `0` archivos staged (`STAGED_COUNT = 0`).
  - Working tree limpio respecto a `HEAD`, salvo **1 archivo untracked que debe preservarse intacto**:
    - `apps/jat-app/scripts/etapa1_results.json`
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

**NO implementar Block 3 inmediatamente.**

El próximo paso es:
**Revisar la auditoría de preparación de Block 3 — Identidad y Autenticación, confirmar las 3 decisiones de arquitectura pendientes (`D-033`, `D-034`, `D-035`) y posteriormente autorizar explícitamente su implementación LOCAL.**

### Decisiones pendientes antes de autorizar Block 3
1. **`D-033` — Identidad interna sin NIT ni correo:** Qué `auth.users.email` usar cuando una empresa no tiene NIT ni `companies.email` (exigir `companies.email` vs identificador interno estable basado en `company_id`).
2. **`D-034` — Estrategia server-side de login dual:** Autenticar por NIT en servidor (`/api/auth/login` con cookies SSR) para no exponer `auth.email` real ni permitir enumeración de cuentas, o resolver en servidor previo a `signInWithPassword`.
3. **`D-035` — Cuenta corporativa canónica previa a Block 4:** Regla temporal determinista cuando una empresa tenga más de un `company_users` antes de incorporar `is_canonical_admin` y `role` en Block 4.

### Resumen de alcance, riesgos y pruebas previstas para Block 3
- **Alcance:** Tabla `profile_login_aliases` (NIT normalizado, email real, alias legado `{cleanNit}@corp.motojat.com`), login dual NIT/correo, emisión/reset de credenciales sin NIT obligatorio (`credentials/route.ts` y `CorporateCredentialsModal.tsx`), preservación de `auth.users.id` cuando se agrega NIT luego (`D-028`), y coherencia en recuperación de contraseña.
- **Riesgos clave:** Enumeración/fuga de PII en login dual `[VERIFICADO]`, colisión de NIT matriz/sucursal `[VERIFICADO]`, compatibilidad con cuentas legadas `@corp.motojat.com` `[VERIFICADO]`, trigger `protect_profile_security_columns()` `[VERIFICADO]`, reset de contraseña en cuentas sintéticas `[INFERIDO]`.
- **Pruebas requeridas:** PostgreSQL 16 (migración, backfill, RLS, preservación de `profile_id` al agregar NIT, rollback y re-migración), login dual NIT/correo, credenciales sin NIT, ESLint, `tsc --noEmit` y `next build` aislado.

---

## 3. Restricciones Activas
- Prohibido hacer `push`, `deploy`, modificar Staging/Producción, `.env*`, `apps/jat-demo` o alterar `apps/jat-app/scripts/etapa1_results.json` sin autorización expresa.
- No iniciar Block 3 ni crear commits sin orden explícita del usuario.
