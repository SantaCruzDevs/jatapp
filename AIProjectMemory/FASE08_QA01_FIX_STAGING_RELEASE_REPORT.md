# FASE 08 — REPORTE DE PUBLICACIÓN DEL FIX F08-QA-01 EN STAGING

**Fecha:** 2026-12-25  
**Rama:** `staging`  
**Commit anterior de referencia:** `07c1448869a23fa837bb4fb9b1a2e14d98310161`  
**Nuevo commit publicado (`HEAD = origin/staging`):** `779ab4bf69a2bf068be29486b6e01e31f179599c`  
**Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo`:** **NO MODIFICADOS / INTACTOS**

---

## 1. Causa Raíz y Corrección Publicada

- **Causa raíz (`F08-QA-01`):** `_validateActiveDriverAccountInternal` en `apps/jat-driver/lib/features/auth/data/supabase_auth_gateway.dart` lanzaba `_CorporateRoleDetected` para `CLIENT_USER` activo, pero al no implementar `AppException` ni tener `on _CorporateRoleDetected { rethrow; }`, el `catch (e)` interno lo envolvía en `ErrorMapper.map(e)` (`UnknownAppException`).
- **Corrección publicada:** Añadido `on _CorporateRoleDetected { rethrow; }` (`+2` líneas) antes del `catch (e)` general en `supabase_auth_gateway.dart`, permitiendo que `signInWithPassword`, `restoreSession` y `validateSessionForSignIn` conviertan `_CorporateRoleDetected` en `CorporateCandidateException` hacia `AuthController`.
- **Integridad:** Sin cambios en `apps/jat-app` ni en contratos Backend.

---

## 2. Commit Selectivo y Push

- **Commit:** `779ab4bf69a2bf068be29486b6e01e31f179599c`
- **Mensaje:** `fix(jat-driver): preserve corporate role detection during authentication`
- **Archivos incluidos (exactamente 3):**
  1. `apps/jat-driver/lib/features/auth/data/supabase_auth_gateway.dart`
  2. `apps/jat-driver/test/features/auth/supabase_auth_gateway_test.dart`
  3. `AIProjectMemory/FASE08_QA01_REMEDIATION_AND_RETEST_REPORT.md`
- **Push:** `git push origin staging` (`07c1448..779ab4b  staging -> staging`), verificado `HEAD = origin/staging = refs/heads/staging = 779ab4bf69a2bf068be29486b6e01e31f179599c`.

---

## 3. Resultados de Pruebas y Deployment

- `flutter analyze`: **`PASS`** (`No issues found`).
- `flutter test`: **`PASS`** (**`100/100` pruebas aprobadas**, incluyendo `3/3` en `supabase_auth_gateway_test.dart` y `16/16` en `corporate_auth_and_navigation_test.dart`).
- **QA Staging (`emulator-5554` + `https://staging.motojat.santacruzdevs.com`):** `QA-01` a `QA-08` **`PASS`** (documentado en `FASE08_QA01_REMEDIATION_AND_RETEST_REPORT.md`).
- **Deployment Vercel Preview (automático por push):**
  - **ID:** `dpl_DJvqWaPqJom1QNZyBrZGzZS8EvbH`
  - **URL:** `https://jatapp-hgq3hfg4i-daniel-murichis-projects.vercel.app`
  - **Estado:** **`● Ready`** (build `12 s`, alias `https://staging.motojat.santacruzdevs.com`).

---

## 4. Análisis de los ANR Observados Durante QA

- **Evidencia observada:** Los diálogos `jat_driver isn't responding` aparecieron únicamente cuando la automatización ejecutó `pm clear bo.motojat.jat_driver` seguido de `am start` e inyección rápida de eventos `adb shell input tap` mientras el emulador `emulator-5554` aún ejecutaba `artd` / `PackageManager` (`Binder transaction ... took 3147ms`) e inicialización fría de Impeller/Firebase.
- **Diferenciación:** No existe bloqueo en el código de la aplicación (`MainActivity.kt`, `app.dart`, `AuthController`). En todos los arranques limpios sin `pm clear` inmediato (`task-16635`, `task-16639`, `task-16702`, `task-16706`, `task-16711`), la app respondió con `0` ANRs durante todo el ciclo de autenticación (`DRIVER`, `PRIMARY_ADMIN`, `REQUESTER`, `must_change_password` y App Link).

---

## 5. Estado Final de Git y Siguiente Paso

- Todos los archivos históricos, `scratch/`, `lab/` y cambios locales ajenos (`env_config.dart`, `NEXT_SESSION.md`, `HANDOFF_PACKET.md`, etc.) permanecen intactos.
- **Producción (`kttrzfwgccsukwkgogox`)** y `apps/jat-demo` no fueron modificados.
- **Siguiente paso:** Esperar revisión y autorización expresa para iniciar **FASE 08 — Bloque 4** (pantallas corporativas MVP en `apps/jat-driver`).
