# FASE 08 — REPORTE DE PUBLICACIÓN SELECTIVA EN STAGING (BLOQUES 2 Y 3)

**Fecha:** 2026-12-25  
**Rama:** `staging`  
**HEAD / origin/staging:** `07c1448869a23fa837bb4fb9b1a2e14d98310161` (sincronizado `0/0`)  
**Entorno de despliegue:** Vercel Preview Staging (`https://staging.motojat.santacruzdevs.com`) + Supabase Staging (`sfasatzcowqwrtgsbagh`)  
**Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo`:** **NO MODIFICADOS / INTACTOS**

---

## 1. Commits Selectivos Ejecutados

### Commit 1 — Backend FASE 08 + Digital Asset Links
- **Hash:** `12b4ef2` (`feat(api): add FASE 08 corporate dual-transport BFF and staging assetlinks`)
- **Estadística:** `10 files changed, 996 insertions(+), 65 deletions(-)`
- **Archivos incluidos (exactamente los 10 del manifiesto):**
  1. `apps/jat-app/lib/supabase/user-scoped.ts`
  2. `apps/jat-app/lib/auth/require-active-user.ts`
  3. `apps/jat-app/lib/services/corporate-rides.ts`
  4. `apps/jat-app/app/api/company/context/route.ts`
  5. `apps/jat-app/app/api/company/rides/route.ts`
  6. `apps/jat-app/app/api/company/rides/[id]/route.ts`
  7. `apps/jat-app/app/api/company/rides/[id]/ticket/route.ts`
  8. `apps/jat-app/app/api/auth/accept-invitation/route.ts`
  9. `apps/jat-app/public/.well-known/assetlinks.json`
  10. `apps/jat-app/scripts/test_f08_b2_corporate_dual_transport.mjs`

### Commit 2 — Flutter Multiperfil + Documentación FASE 08
- **Hash:** `07c1448869a23fa837bb4fb9b1a2e14d98310161` (`feat(jat-driver): add FASE 08 multi-profile auth, sessions, and app links`)
- **Estadística:** `18 files changed, 2709 insertions(+), 19 deletions(-)`
- **Archivos incluidos (exactamente los 12 de Flutter + 6 de documentación FASE 08):**
  - Flutter (`12`):
    1. `apps/jat-driver/lib/features/auth/domain/driver_session.dart`
    2. `apps/jat-driver/lib/features/auth/data/supabase_auth_gateway.dart`
    3. `apps/jat-driver/lib/features/auth/application/auth_controller.dart`
    4. `apps/jat-driver/lib/features/corporate/domain/corporate_context.dart`
    5. `apps/jat-driver/lib/features/corporate/data/corporate_bff_service.dart`
    6. `apps/jat-driver/lib/features/corporate/data/pending_invitation_store.dart`
    7. `apps/jat-driver/lib/features/corporate/presentation/corporate_home_screen.dart`
    8. `apps/jat-driver/lib/app/router.dart`
    9. `apps/jat-driver/lib/app/app.dart`
    10. `apps/jat-driver/android/app/src/main/AndroidManifest.xml`
    11. `apps/jat-driver/android/app/src/main/kotlin/bo/motojat/jat_driver/MainActivity.kt`
    12. `apps/jat-driver/test/features/corporate/corporate_auth_and_navigation_test.dart`
  - Documentación (`6`):
    13. `AIProjectMemory/FASE08_BLOCK0_DISCOVERY_AUDIT_REPORT.md`
    14. `AIProjectMemory/FASE08_BLOCK1_TECHNICAL_DESIGN.md`
    15. `AIProjectMemory/FASE08_BLOCK2_BACKEND_IMPLEMENTATION_REPORT.md`
    16. `AIProjectMemory/FASE08_BLOCK3_FLUTTER_MULTIPERFIL_REPORT.md`
    17. `AIProjectMemory/FASE08_BLOCK3_POST_IMPLEMENTATION_VALIDATION_REPORT.md`
    18. `AIProjectMemory/FASE08_BLOCK3_REMEDIATION_AND_STAGING_PREPARATION_REPORT.md`

---

## 2. Resultado del Push y Deployment Vercel Preview

- **Push ejecutado:** `git push origin staging` (`e4f4952..07c1448  staging -> staging`).
- **Sincronización remota verificada:** `HEAD = origin/staging = refs/heads/staging = 07c1448869a23fa837bb4fb9b1a2e14d98310161`.
- **Deployment Vercel Preview (automático por push):**
  - **ID:** `dpl_EQ76fAtMfphr8pzQz5RNSwqP4YUe`
  - **URL:** `https://jatapp-7jnk938l8-daniel-murichis-projects.vercel.app`
  - **Estado:** **`● Ready`** (build `26 s`, `0` errores).
  - **Aliases:** `https://staging.motojat.santacruzdevs.com`, `https://jatapp-git-staging-daniel-murichis-projects.vercel.app`.

---

## 3. Validación HTTP Remota en Staging

1. `GET https://staging.motojat.santacruzdevs.com/api/company/context`:
   - **HTTP `401`** — `{"error":"Usuario no autenticado. Inicie sesión."}` (contrato Dual Transport activo y protegido).
2. `GET https://staging.motojat.santacruzdevs.com/.well-known/assetlinks.json`:
   - **HTTP `200`** (`Content-Type: application/json; charset=utf-8`) — devuelve el manifiesto Digital Asset Links para `bo.motojat.jat_driver` con el SHA-256 Debug Staging autorizado.

---

## 4. Restricción Crítica de Digital Asset Links para Producción

> **ADVERTENCIA OBLIGATORIA:** El fingerprint Debug incluido en `apps/jat-app/public/.well-known/assetlinks.json` (`CB:88:47:4A:26:F5:EF:11:82:D1:41:E9:D0:65:D8:38:B2:B8:3A:E7:DA:16:8D:93:44:B9:B6:0C:F6:29:67:C2`) queda autorizado **exclusivamente** para validación de Android en **Staging**.  
> **Antes de cualquier promoción a Producción**, deberá implementarse una estrategia (por ejemplo, servir `/.well-known/assetlinks.json` dinámicamente por entorno/hostname o mantener configuración separada por entorno) que **impida autorizar el certificado Debug en el dominio de Producción** y utilice únicamente el fingerprint oficial de Release / Play App Signing.

---

## 5. Estado Final de Git y Siguiente Paso

- Todos los archivos ajenos a FASE 08 y archivos históricos (`env_config.dart`, `env_config_test.dart`, `NEXT_SESSION.md`, `HANDOFF_PACKET.md`, `BLOCK4A_*`, `FASE06_*`, `FASE07*`, `lab/`, `scratch/`, `d052_*`) permanecieron preservados sin modificación ni limpieza.
- **Producción (`kttrzfwgccsukwkgogox`)** no fue tocada ni desplegada.
- **Siguiente paso:** Ejecutar QA en dispositivo/emulador con el APK Debug Staging contra `https://staging.motojat.santacruzdevs.com` y/o autorizar el inicio de **FASE 08 — Bloque 4**.
