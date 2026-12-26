# FASE 08 — BLOQUE 3: REMEDIACIÓN, VALIDACIÓN Y PREPARACIÓN DE RELEASE STAGING

**Fecha:** 2026-12-25  
**Rama:** `staging`  
**HEAD / origin/staging:** `e4f4952d50046bfa50e0a1884c054fea30f79b3e` (`0/0`)  
**Modalidad:** Remediación local, preparación de `assetlinks.json`, revisión Git selectiva y generación de APK Debug Staging (sin commit, push ni deployment)  
**Dictamen:** **`READY FOR SELECTIVE COMMIT & STAGING DEPLOYMENT REVIEW`**

---

## 1. Correcciones Aplicadas (Bloque A)

1. **`F08-B3-03` — Protección de `restoreSession()` frente a eventos concurrentes (`apps/jat-driver/lib/features/auth/application/auth_controller.dart`):**
   - Agregado flag `_isRestoringSession` con guarda temprana (`if (_isRestoringSession || _isManualSignIn || _isSigningOut) return;`) y limpieza garantizada en `finally` (sin locks permanentes).
   - `_handleSessionEvent(signedIn)` y `_handleSessionEvent(tokenRefreshed)` ignoran re-resoluciones concurrentes mientras `_isRestoringSession` está activo.
2. **`F08-B3-04` — Preservación de `mustChangePassword` corporativo ante `tokenRefreshed` (`apps/jat-driver/lib/features/auth/application/auth_controller.dart`):**
   - Cuando `currentCorp.mustChangePassword == true`, `tokenRefreshed` actualiza los tokens dentro de `AuthState.mustChangePasswordCorporate(...)` sin invocar prematuramente `_corporateBff.fetchContext()`, evitando un `403` y cierre de sesión inesperado.

---

## 2. Pruebas de Regresión (Bloque B)

- `flutter analyze`: **`PASS`** (`No issues found`, `2.6 s`).
- `flutter test`: **`PASS`** (**`97/97` pruebas aprobadas**, `0` fallos):
  - Incluye todas las suites de `DRIVER`, Realtime, FCM, Onboarding, Recargos, Finalización, Historial, Tickets, Balance, `EnvConfig` y los 16 casos de `test/features/corporate/corporate_auth_and_navigation_test.dart` (incorporando tests 15 y 16 específicos para `F08-B3-03` y `F08-B3-04`).

---

## 3. Digital Asset Links (Bloque C)

Creado `apps/jat-app/public/.well-known/assetlinks.json` (sin publicar aún):
- **`package_name`:** `bo.motojat.jat_driver`
- **`sha256_cert_fingerprints` (Debug Staging verificado vía `keytool.exe`):**  
  `CB:88:47:4A:26:F5:EF:11:82:D1:41:E9:D0:65:D8:38:B2:B8:3A:E7:DA:16:8D:93:44:B9:B6:0C:F6:29:67:C2`
- **Nota:** No se inventaron fingerprints de Release; deberán añadirse cuando exista el keystore de Release / Play App Signing.

---

## 4. Estado Git y Manifiesto Selectivo (Bloque D)

### 4.1. Archivos funcionales propuestos para publicación selectiva en `staging`
**Backend FASE 08 Bloque 2 + Digital Asset Links (`apps/jat-app`):**
- `apps/jat-app/lib/supabase/user-scoped.ts` *(nuevo)*
- `apps/jat-app/lib/auth/require-active-user.ts`
- `apps/jat-app/lib/services/corporate-rides.ts`
- `apps/jat-app/app/api/company/context/route.ts` *(nuevo)*
- `apps/jat-app/app/api/company/rides/route.ts`
- `apps/jat-app/app/api/company/rides/[id]/route.ts` *(nuevo)*
- `apps/jat-app/app/api/company/rides/[id]/ticket/route.ts` *(nuevo)*
- `apps/jat-app/app/api/auth/accept-invitation/route.ts`
- `apps/jat-app/public/.well-known/assetlinks.json` *(nuevo)*
- `apps/jat-app/scripts/test_f08_b2_corporate_dual_transport.mjs` *(nuevo — prueba de integración Staging)*

**Flutter FASE 08 Bloque 3 + Bloque A (`apps/jat-driver`):**
- `apps/jat-driver/lib/features/auth/domain/driver_session.dart`
- `apps/jat-driver/lib/features/auth/data/supabase_auth_gateway.dart`
- `apps/jat-driver/lib/features/auth/application/auth_controller.dart`
- `apps/jat-driver/lib/features/corporate/domain/corporate_context.dart` *(nuevo)*
- `apps/jat-driver/lib/features/corporate/data/corporate_bff_service.dart` *(nuevo)*
- `apps/jat-driver/lib/features/corporate/data/pending_invitation_store.dart` *(nuevo)*
- `apps/jat-driver/lib/features/corporate/presentation/corporate_home_screen.dart` *(nuevo)*
- `apps/jat-driver/lib/app/router.dart`
- `apps/jat-driver/lib/app/app.dart`
- `apps/jat-driver/android/app/src/main/AndroidManifest.xml`
- `apps/jat-driver/android/app/src/main/kotlin/bo/motojat/jat_driver/MainActivity.kt`
- `apps/jat-driver/test/features/corporate/corporate_auth_and_navigation_test.dart` *(nuevo)*

### 4.2. Documentación FASE 08
- `AIProjectMemory/FASE08_BLOCK0_DISCOVERY_AUDIT_REPORT.md`
- `AIProjectMemory/FASE08_BLOCK1_TECHNICAL_DESIGN.md`
- `AIProjectMemory/FASE08_BLOCK2_BACKEND_IMPLEMENTATION_REPORT.md`
- `AIProjectMemory/FASE08_BLOCK3_FLUTTER_MULTIPERFIL_REPORT.md`
- `AIProjectMemory/FASE08_BLOCK3_POST_IMPLEMENTATION_VALIDATION_REPORT.md`
- `AIProjectMemory/FASE08_BLOCK3_REMEDIATION_AND_STAGING_PREPARATION_REPORT.md`

### 4.3. Archivos preservados fuera de esta selección (históricos / previos)
- `apps/jat-driver/lib/core/config/env_config.dart`, `apps/jat-driver/test/env_config_test.dart`, `AIProjectMemory/NEXT_SESSION.md`, `AIProjectMemory/HANDOFF_PACKET.md`, `apps/jat-app/lab/`, `apps/jat-app/scratch/`, `AIProjectMemory/BLOCK4A_*`, `AIProjectMemory/FASE06_*`, `AIProjectMemory/FASE07*`, `apps/jat-app/scripts/d052_*`, etc. *(Ninguno fue alterado ni limpiado).*

---

## 5. APK Debug Staging (Bloque E)

- **Archivo:** `apps/jat-driver/build/app/outputs/flutter-apk/app-debug.apk`
- **Tamaño:** `254,144,809` bytes
- **SHA-256:** `EC354BD5151215162409839A79D4C2494D649E9443964C2B10A61CA2B2C78D85`
- **Configuración efectiva verificada:**
  - `JAT_ENV=staging`
  - `BFF_BASE_URL=https://staging.motojat.santacruzdevs.com` (validado HTTPS sin `localhost`, `10.0.2.2` ni IPs privadas)
  - `SUPABASE_URL=https://sfasatzcowqwrtgsbagh.supabase.co` (Staging; rechazado Producción)
  - Firebase `motojat-staging`, `applicationId=bo.motojat.jat_driver`, OAuth `bo.motojat.jatdriver://login-callback`
- **Estado:** No instalado ni distribuido.

---

## 6. Riesgos Pendientes y Plan de Publicación

1. **Riesgo único previo a QA remoto:** Los endpoints de Bloque 2 y `assetlinks.json` siguen únicamente en local hasta que autorices commit + push a `origin/staging` (disparando Vercel Preview en `https://staging.motojat.santacruzdevs.com`).
2. **Plan de publicación sugerido (esperando tu autorización expresa):**
   - **Commit 1:** Backend FASE 08 Bloque 2 + `assetlinks.json` + test de integración.
   - **Commit 2:** Flutter FASE 08 Bloque 3 + Bloque A (`apps/jat-driver`) + docs `FASE08_BLOCK*`.
   - **Push a `origin/staging`** y verificación en Vercel Preview (`GET /api/company/context` y `GET /.well-known/assetlinks.json` -> `200`).
   - **QA físico/emulador** con el APK Debug Staging generado y posterior autorización para **Bloque 4 (UI corporativa MVP)**.
