# HANDOFF_PACKET.md — Paquete de Contexto Autocontenido (Sanitizado)

> **Advertencia obligatoria:** Ante cualquier contradicción, prevalecen las decisiones aprobadas de `DECISIONS.md` y la evidencia actual del repositorio. Las propuestas no constituyen decisiones aprobadas.

**Fecha de generación:** 2026-11-25  
**Rama / Anclaje Git:** `main` @ `da00f1dabdb0010a1de71089b7be3222d44d534e` (`0` staged; working tree limpio salvo `apps/jat-app/scripts/etapa1_results.json` preservado).

---

## 1. Identidad y Arquitectura Esencial
**JATapp** (`apps/jat-app`) es la plataforma logística, operativa y financiera de **MotoJAT** (Next.js 16, React 19, TypeScript, Tailwind CSS; backend Supabase PostgreSQL 16/17 con RLS y RPCs `SECURITY DEFINER` atómicas).
- **Aislamiento (`ENV-GUARD`):** Validación fail-closed impide conexiones locales o de preview hacia Producción (`D-029`).
- **Roles (6):** `SUPERADMIN`, `ADMIN`, `SUPERVISOR`, `OPERATOR`, `DRIVER`, `CLIENT_USER`.
- **Prototipo legado (`apps/jat-demo`):** Congelado e intacto (`D-030`).

---

## 2. Estado Actual de Bloques (Solo Local — Sin Push ni Deploy)
- **Block 0 — Higiene y validación local:** COMPLETADO y consolidado en `main` (`40d44d8`, `a134879`, `b5338ef`).
- **Block 1 — Jerarquía corporativa e identidad (`e795b216cebfc700bf5722b9025c823964d85f32`):** COMPLETADO localmente. Añadió `parent_company_id` (máx. 2 niveles matriz → sucursal, sin ciclos), `legal_entity_type` (`UNVERIFIED` por defecto), `responsible_name`, `legal_representative_name`, `tax_verification_status`, `normalize_company_nit()`, índice único `uq_companies_normalized_nit`, snapshots de titularidad/NIT en `company_contracts`, `set_company_parent_atomic()` y rollback SQL.
- **Block 2 — Contratos, tarifas e herencia matriz → sucursal (`da00f1dabdb0010a1de71089b7be3222d44d534e`):** COMPLETADO localmente. Corrigió `_resolve_effective_company_contract_internal` para herencia válida matriz → sucursal manteniendo bloqueos propios, integró el resolver en `update_ride_status_atomic`, consolidó el resolver de destinos/tarifas `resolve_effective_corporate_fare` (`OWN > INHERITED > NONE`) con protección anti-spoofing y preservación de históricos. Auditado y validado en PostgreSQL 16 (incluyendo rollback completo y re-migración), ESLint (`0` errores), `tsc` (`0` errores) y `next build` aislado (`30/30` páginas).
- **Staging y Producción:** Sin cambios ni migraciones de Block 1/Block 2 aplicadas.

---

## 3. Auditoría de Preparación — Block 3 (Identidad y Autenticación)
Realizada en modo **solo lectura** sobre `HEAD` `da00f1d`:
- **[VERIFICADO]** Block 1 permitió `companies.nit = NULL`, pero el API de credenciales corporativas y `auth.ts` aún exigen `cleanNit` para construir `{cleanNit}@corp.motojat.com`, bloqueando empresas sin NIT.
- **[VERIFICADO]** Existen cuentas legadas `{cleanNit}@corp.motojat.com` que deben mantenerse operativas sin romper sesiones ni eliminar `auth.users.id`.
- **[VERIFICADO]** Se requiere tabla `profile_login_aliases` y login dual (NIT o correo) sin exponer `auth.email` real al navegador ni permitir enumeración de cuentas, respetando `protect_profile_security_columns()` (`Service Role`).
- **[INFERIDO]** `resetPasswordForEmail` falla silenciosamente en entrega real para cuentas sintéticas `@corp.motojat.com`.
- **[VERIFICADO / PENDIENTE]** `company_users` aún no tiene `is_canonical_admin` ni `role` (previstos para Block 4).

---

## 4. Decisiones Aprobadas para Block 3 y Block 4A (`DECISIONS.md`)
1. **`D-033` (APROBADA):** Identificador interno `corp-{companyId}@internal.motojat.com` para empresas sin NIT ni correo (nunca expuesto ni usable para recovery).
2. **`D-034` (APROBADA):** Login dual NIT/correo 100% server-side con cookies SSR, rate limiting y errores genéricos anti-enumeración.
3. **`D-035` (APROBADA):** `409 CONFLICT` ante ambigüedad de cuentas corporativas hasta Block 4A.
4. **`D-036`–`D-039` (APROBADAS para Block 4A+):** Duplicados en `customers` (warning teléfono / alerta email sin auto-merge), TTL invitaciones `72h`, cuentas legacy `LEGACY_SHARED` (*deny-by-default*) e historial personal estricto por `rides.customer_id` (prohibido bypass por `created_by`).

---

## 5. Próximo Paso y Restricciones
- **Próximo paso:** Solicitar autorización explícita del usuario para iniciar la implementación LOCAL de **Block 3** (entorno PostgreSQL 16 local).
- **Restricciones:** Leer `AGENTS.md` y `AIProjectMemory/NEXT_SESSION.md` al iniciar. Prohibido hacer commits, push, deploy, tocar Staging/Producción, `.env*`, `apps/jat-demo` o `apps/jat-app/scripts/etapa1_results.json`.
