# CORPORATE_CREDENTIALS_RESOLUTION_QA.md — Evidencia y QA de `BLOCK 3.20.2`

- **Fecha:** `2026-12-08`
- **Commit publicado en `origin/staging`:** `b69c775e46831dbe71179718a9e4b54851ed14d8` (`fix(corporate): resolve company credentials by unique NIT alias`)
- **Alcance:** Resolución determinística de credenciales administrativas en `GET`/`POST /api/admin/companies/[companyId]/credentials` para empresas con múltiples `CLIENT_USER`.

---

## 1. Matriz de Estados Diferenciados

| Elemento | Estado | Evidencia |
| :--- | :---: | :--- |
| Lógica `resolveDeterministicCorporateProfile()` (`corporate-identity.ts` + `credentials/route.ts`) | **IMPLEMENTADO** | Commit `b69c775` en `staging` |
| Suite `test_block3_20_2_credentials_resolution.mjs` (`10/10` escenarios) | **VALIDADO LOCALMENTE (PASS)** | `BLOCK3_20_2_CREDENTIALS_RESOLUTION_TESTS: PASS` |
| Suites `test_block3_cp1_*`, `test_block3_identity_*` (`13/13`), `test_block3_10_*`, `tsc`, `eslint`, `next build` (`31/31`) | **VALIDADO LOCALMENTE (PASS)** | `B3202_EXITS: t0=0 t1=0 t2=0 t3=0 tsc=0 lint=0 build=0` |
| Auditoría READ-ONLY pre-commit | **APROBADO (`APTO PARA COMMIT`)** | Cero hallazgos críticos/importantes |
| Caso real **Farmacorp** en Vercel Preview (`Clientes → Credenciales`) | **VALIDADO EN VERCEL PREVIEW (PASS)** | Identifica admin vía NIT, muestra `admin@farmacorp.bo`, cuenta activa, sin `409` |
| Integridad READ-ONLY de las 3 cuentas de **Farmacorp** en Staging | **VALIDADO EN STAGING (PASS)** | `Admin Farmacorp` + `Solicitante Farmacorp 1` + `Solicitante Farmacorp 2` intactos |
| Caso real **Bellcos** en Vercel Preview (`Clientes → Credenciales`) | **VALIDADO EN VERCEL PREVIEW (PASS)** | Identifica admin vía NIT, muestra `admin@bellcos.bo`, cuenta activa, sin `409` |
| Integridad de cuentas de **Bellcos** en Staging | **NO VERIFICADO** | No se ejecutó auditoría READ-ONLY equivalente para Bellcos |
| Escenario negativo en Vercel Preview (múltiples `CLIENT_USER` sin alias `NIT` único → `409`) | **PENDIENTE** | No probado en Vercel Preview (cubierto en pruebas unitarias locales) |

---

## 2. Cobertura de Pruebas Unitarias Locales (`test_block3_20_2_credentials_resolution.mjs`)

| # | Escenario | Resultado |
| :---: | :--- | :---: |
| 1 | Administrador único (`1` `CLIENT_USER`) | **PASS** (`found`, `REAL_EMAIL`) |
| 2 | Farmacorp (`1` admin con alias NIT activo + `2` solicitantes más antiguos sin alias) | **PASS** (`found`, `u-admin`, nunca por antigüedad) |
| 3 | Alias NIT duplicados (`2` activos) | **PASS** (`conflict` → `409`) |
| 4 | Sin alias NIT activo con múltiples `CLIENT_USER` | **PASS** (`conflict` → `409`) |
| 5 | Administrador desactivado (`profiles.is_active = false`) | **PASS** (`conflict` → `409`, sin promover solicitantes) |
| 6 | Alias desactivado (`is_active = false`) | **PASS** (`conflict` → `409`) |
| 7 | NIT o `company_id` diferente | **PASS** (`conflict` → `409`) |
| 8 | Empresa sin NIT (`normalizedNit = null`) con múltiples `CLIENT_USER` | **PASS** (`conflict` → `409`) |
| 9 | Cuenta `LEGACY_SYNTHETIC` con alias NIT activo + solicitantes | **PASS** (`found`, `LEGACY_SYNTHETIC`, sin `PRIMARY_ADMIN` implícito ni exposición técnica) |
| 10 | Error de base de datos en `profile_login_aliases` | **PASS** (fallo cerrado → excepción / HTTP `500`) |

---

## 3. Evidencia Funcional en Vercel Preview (`b69c775`)
- **URL:** `https://jatapp-git-staging-daniel-murichis-projects.vercel.app`
- **Farmacorp:** Un administrador y dos solicitantes; la interfaz resuelve la cuenta administrativa mediante NIT, muestra `admin@farmacorp.bo`, estado activo, sin error `409`.
- **Bellcos:** Un administrador y dos solicitantes; la interfaz resuelve la cuenta administrativa mediante NIT, muestra `admin@bellcos.bo`, estado activo, sin error `409`.
- **Alcance y restricciones cumplidas:** No se restablecieron contraseñas ni se modificaron perfiles, aliases ni membresías durante la validación.

---

## 4. Limitaciones y Pendientes
- Ejecutar prueba negativa controlada de una empresa con múltiples `CLIENT_USER` y sin alias `NIT` único en Staging/Vercel Preview (validando `409 MULTIPLE_CORPORATE_ACCOUNTS_CONFLICT`).
- Si se requiere trazabilidad de integridad para `Bellcos` equivalente a `Farmacorp`, ejecutar consulta READ-ONLY en Supabase Staging.
