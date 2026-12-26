# FASE 08 — ETAPA 8: INTEGRACIÓN Y CIERRE DE STAGING
## Auditoría Diferencial e Integral Pre-Publicación

- **Fecha:** `2026-12-26`
- **Modalidad:** Auditoría integral y preparación de publicación (`READ-ONLY`, sin `git commit`, `git push`, `vercel deploy`, migraciones ni cambios en datos)
- **Dictamen Final:** **`READY FOR PUBLICATION REVIEW`**

---

## 1. Executive Summary

La implementación de **FASE 08 (Experiencia Corporativa Flutter — JATapp Mobile)** y las remediaciones de **Etapa 6B (`F08-E5-01`, `F08-E5-02`, `F08-E5-03`, `PENDING_RESPONSE`)** están técnicamente listas y validadas (`flutter test` `107/107 PASS`, `tsc`/`lint`/`next build` `47/47`, `F08_E6B_PG17_ALL_PASS`, Staging `94/94` + `T-01..T-10 PASS`, Smoke Test Etapa 7 con `0` residuos).

La auditoría Git detectó **dos elementos que requieren atención explícita** antes del commit selectivo:
1. `AIProjectMemory/FASE08_BLOCK3_REMEDIATION_AND_STAGING_PREPARATION_REPORT.md` presenta una pérdida local de `100` líneas respecto a `HEAD` (clasificado en **Requieren Revisión**; no debe commitearse truncado).
2. `apps/jat-driver/lib/core/config/env_config.dart` y `apps/jat-driver/test/env_config_test.dart` contienen cambios previos de **FASE 07D Bloque M-02** aún no publicados en `staging` (deben commitearse de forma explícita e independiente o incluirse conscientemente en el manifiesto aprobado).

---

## 2. Git State

- **Rama actual:** `staging`
- **`HEAD` local:** `e732a2ac94f345bace19b8d49f7a88453fb1ae77`
- **`origin/staging`:** `e732a2ac94f345bace19b8d49f7a88453fb1ae77` (`0` commits adelante, `0` commits detrás)
- **Commits recientes:**
  - `e732a2a` `fix(jat-app): persist authoritative fare_status and totals in create_corporate_ride_atomic`
  - `e7641e5` `feat(jat-app): implement FASE 08 Bloque 4B quotation acceptance BFF and WebApp`
  - `a089985` `feat(db): add FASE 08 Bloque 4B quotation acceptance and driver reservations`
  - `779ab4b` `fix(jat-driver): preserve corporate role detection during authentication`
  - `07c1448` `feat(jat-driver): add FASE 08 multi-profile auth, sessions, and app links`
- **Staged:** `0` archivos (`git diff --cached --stat` vacío).
- **Unstaged (`M`):** `15` archivos (`4` en `AIProjectMemory/`, `1` en `apps/jat-app/`, `10` en `apps/jat-driver/`).
- **Untracked (`??`):** archivos de Etapa 3/6B en `apps/jat-driver/` (`12`), migración `94` + rollback en `apps/jat-app/` (`2`), reportes `AIProjectMemory/FASE08_*` y archivos históricos/scratch/lab (`BLOCK4A*`, `NEXT_SESSION_v*`, `apps/jat-app/lab/`, `apps/jat-app/scratch/`, `apps/jat-app/scripts/d052_*`).

---

## 3. WebApp Audit (`apps/jat-app`)

- **Único archivo funcional modificado:** `apps/jat-app/lib/services/corporate-rides.ts` (`-15 / +21` líneas en `getCorporateRideDetails()`).
- **Cambio:** Reemplaza el join PostgREST embebido `driver:drivers(..., profile:profiles(full_name, phone))` (bloqueado por RLS de `CLIENT_USER`) por una llamada a la RPC `SECURITY DEFINER` `get_corporate_ride_assigned_driver({ p_ride_id })` únicamente cuando `row.driver_id` no es nulo, mapeando `{ id, movil_number, vehicle_type, vehicle_plate, profile: { full_name } }` **sin `phone`**.
- **Dependencia directa:** Requiere migración `20261226000003` (`94/94`), ya aplicada en Supabase Staging (`sfasatzcowqwrtgsbagh`).
- **Validación:** `tsc` (`0`), `eslint` (`0` err, `5` warnings preexistentes), `next build` (`47/47`), `F08_B4B_WEBAPP_CONTRACTS_PASS`.

---

## 4. Flutter Audit (`apps/jat-driver`)

- **Experiencia corporativa (Etapa 3 + 6B):**
  - Modelos y BFF (`corporate_location_point.dart`, `corporate_ride_models.dart`, `corporate_context.dart`, `corporate_bff_service.dart`): `+6` métodos BFF, `If-None-Match`/`304`, `409`/`410`, `CreateCorporateRideInput.observations` obligatorio con `.trim()`, `CorporateRideQuote.isPending` alineado con `'PENDING_RESPONSE'` y `'PENDING'`.
  - Shell y navegación (`corporate_shell_screen.dart`, `router.dart`): `3` pestañas (`Solicitar`, `Mis carreras`, `Cuenta`), aterrizaje en `/company/request`, `/company/home` redirige a `/company/request`; módulo `DRIVER` intacto.
  - Flujos (`corporate_context_controller.dart`, `corporate_request_controller.dart`, `corporate_rides_controller.dart`, `corporate_ride_request_screen.dart`, `corporate_rides_list_screen.dart`, `corporate_ride_detail_screen.dart`, `corporate_digital_ticket_screen.dart`).
  - Sincronización (`corporate_active_rides_sync_controller.dart`): `12s` + jitter, `ETag`/`304`, foreground-only (`WidgetsBindingObserver`), anti-concurrencia, auto-stop cuando `rides.isEmpty`, backoff `24s->48s->60s`, cierre inmediato en `401`/`403`.
  - Branding (`AndroidManifest.xml`, `app.dart`, `router.dart`, `login_screen.dart`, `driver_home_screen.dart`): `"JATapp Mobile"` visible; `applicationId` (`bo.motojat.jat_driver`), `apps/jat-driver`, paquete `jat_driver`, `MethodChannel` y canal FCM intactos.
- **Pruebas y APK:** `flutter analyze` (`0` err/`0` warn), `flutter test` (`107/107 PASS`), APK Debug Staging (`SHA-256: 7F32814D61D9682964C032FE0A081E7387A6E6F2DEB476E7532152E87A19B3CE`).

---

## 5. Migration and Rollback Audit

- **Migración:** `apps/jat-app/supabase/migrations/20261226000003_f08_e6b_corporate_ride_assigned_driver_rpc.sql`
- **Rollback:** `apps/jat-app/supabase/migrations/rollback/20261226000003_f08_e6b_corporate_ride_assigned_driver_rpc_rollback.sql`
- **Estado en Staging:** Aplicada y registrada como `94/94` en `supabase_migrations.schema_migrations`.
- **Seguridad verificada:** `OWNER TO postgres`, `STABLE SECURITY DEFINER`, `SET search_path = public, pg_temp`, `REVOKE ALL` de `PUBLIC`/`anon`/`service_role`, `GRANT EXECUTE` solo a `authenticated`, validación `auth.uid()`, `is_active_account()`, `CLIENT_USER`, `company_users.is_active = TRUE`, aislamiento `D-039` completo y **cero exposición de `phone`**.

---

## 6. Security Review

- Tablas `public.drivers` y `public.profiles` permanecen cerradas a `CLIENT_USER`.
- `REQUESTER` aislado por `customer_id`, `root_company_id_snapshot` y `company_user_branches` (`D-039`).
- Ticket digital (`D-053`) sin `settlement_id`.
- Sin `service_role` ni lógica tarifaria en Flutter.
- Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo` intactos.

---

## 7. File Classification

### 7.1 PUBLICABLES
- **DB (Commit 1):**
  - `apps/jat-app/supabase/migrations/20261226000003_f08_e6b_corporate_ride_assigned_driver_rpc.sql`
  - `apps/jat-app/supabase/migrations/rollback/20261226000003_f08_e6b_corporate_ride_assigned_driver_rpc_rollback.sql`
- **WebApp (Commit 2):**
  - `apps/jat-app/lib/services/corporate-rides.ts`
- **Flutter Corporate + Branding (Commit 3):**
  - `apps/jat-driver/android/app/src/main/AndroidManifest.xml`
  - `apps/jat-driver/lib/app/app.dart`
  - `apps/jat-driver/lib/app/router.dart`
  - `apps/jat-driver/lib/features/auth/presentation/login_screen.dart`
  - `apps/jat-driver/lib/features/home/presentation/driver_home_screen.dart`
  - `apps/jat-driver/lib/features/corporate/domain/corporate_context.dart`
  - `apps/jat-driver/lib/features/corporate/domain/corporate_location_point.dart`
  - `apps/jat-driver/lib/features/corporate/domain/corporate_ride_models.dart`
  - `apps/jat-driver/lib/features/corporate/data/corporate_bff_service.dart`
  - `apps/jat-driver/lib/features/corporate/application/corporate_active_rides_sync_controller.dart`
  - `apps/jat-driver/lib/features/corporate/application/corporate_context_controller.dart`
  - `apps/jat-driver/lib/features/corporate/application/corporate_request_controller.dart`
  - `apps/jat-driver/lib/features/corporate/application/corporate_rides_controller.dart`
  - `apps/jat-driver/lib/features/corporate/presentation/corporate_shell_screen.dart`
  - `apps/jat-driver/lib/features/corporate/presentation/corporate_ride_request_screen.dart`
  - `apps/jat-driver/lib/features/corporate/presentation/corporate_rides_list_screen.dart`
  - `apps/jat-driver/lib/features/corporate/presentation/corporate_ride_detail_screen.dart`
  - `apps/jat-driver/lib/features/corporate/presentation/corporate_digital_ticket_screen.dart`
  - `apps/jat-driver/test/features/corporate/corporate_auth_and_navigation_test.dart`
  - `apps/jat-driver/test/features/corporate/corporate_experience_test.dart`
- **ProjectBrain FASE 08 (Commit 4 — reportes y memoria actualizada):**
  - `AIProjectMemory/NEXT_SESSION.md`
  - `AIProjectMemory/HANDOFF_PACKET.md`
  - `AIProjectMemory/IMPLEMENTATION_INVENTORY.md`
  - Reportes `AIProjectMemory/FASE08_*.md` nuevos sin truncamiento.

### 7.2 LOCALES (No incluir en commits)
- `apps/jat-app/AGENTS.md`, `apps/jat-app/CLAUDE.md`, `apps/jat-app/scripts/d052_*`, `apps/jat-app/scripts/dry_run_block4a_reconciliation.mjs`.
- `AIProjectMemory/BLOCK4A_*` y `AIProjectMemory/NEXT_SESSION_v*.md` históricos.

### 7.3 SCRATCH / TEMPORALES (No incluir en commits)
- `apps/jat-app/lab/`, `apps/jat-app/scratch/` (incluyendo `backups/*.sql`, `run_*.mjs`, `run_*.ps1`), `apps/jat-driver/build/app/outputs/flutter-apk/app-debug.apk` y `<appDataDir>/brain/.../scratch/`.

### 7.4 REQUIEREN REVISIÓN
1. `AIProjectMemory/FASE08_BLOCK3_REMEDIATION_AND_STAGING_PREPARATION_REPORT.md`: modificado con `-100` líneas respecto a `HEAD`; revisar/restaurar antes de cualquier commit documental.
2. `apps/jat-driver/lib/core/config/env_config.dart` y `apps/jat-driver/test/env_config_test.dart`: cambios previos de **FASE 07D Bloque M-02**; decidir si se publican en un commit propio `fix(jat-driver): enforce remote HTTPS BFF_BASE_URL (M-02)` antes o junto con Commit 3.

---

## 8. Proposed Commit Plan

1. **Commit 1 (`feat(db): add FASE 08 get_corporate_ride_assigned_driver RPC`):** `20261226000003` + rollback. Respaldo: `F08_E6B_PG17_ALL_PASS` y Staging `94/94`.
2. **Commit 2 (`fix(jat-app): resolve corporate assigned driver via SECURITY DEFINER RPC`):** `apps/jat-app/lib/services/corporate-rides.ts`. Depende de Commit 1 (`94/94`). Respaldo: `tsc`, `lint`, `next build` (`47/47`), `F08_B4B_WEBAPP_CONTRACTS_PASS`.
3. *(Opcional previo a Commit 3 tras revisión)* **Commit 3a (`fix(jat-driver): harden remote BFF_BASE_URL validation (M-02)`):** `env_config.dart` + `env_config_test.dart`.
4. **Commit 3 (`feat(jat-driver): implement JATapp Mobile corporate experience and Etapa 6B fixes`):** los `20` archivos Flutter listados en §7.1. Depende de Commits 1 y 2 en Staging Preview. Respaldo: `flutter analyze` (`0` err/`0` warn), `flutter test` (`107/107 PASS`).
5. **Commit 4 (`docs(memory): update ProjectBrain with FASE 08 Etapas 3–8 reports`):** documentos `AIProjectMemory/` aprobados (excluyendo el truncamiento de `FASE08_BLOCK3_REMEDIATION_AND_STAGING_PREPARATION_REPORT.md`).

---

## 9. Publication Dependencies

- **Orden obligatorio:** Migración `94` en Staging DB *(ya aplicada)* → Push de `staging` (`Commits 1–4`) → Deploy automático de **Vercel Preview (`staging.motojat.santacruzdevs.com`)** → Verificación de `GET /api/company/rides/[id]` retornando `driver` no nulo → Compilación/distribución interna del APK Staging para QA final.
- **Riesgo por orden incorrecto:** Si se distribuye el APK antes de desplegar Commit 2 en Vercel Preview, la pantalla de detalle de carrera en Android seguirá recibiendo `driver: null` desde `GET /api/company/rides/[id]` aunque `active-sync` muestre el móvil.

---

## 10. Remaining Risks

1. `GET /api/company/rides/[id]` en Vercel Preview aún corre `e732a2a` hasta desplegar Commit 2.
2. Inestabilidad gráfica del emulador API 37 en el host (`Guest Angle` / GPU `GT 710`), no atribuible al APK.
3. Deuda técnica documentada: renombramiento futuro de directorio `apps/jat-driver`, `applicationId` y paquete `jat_driver`.
4. Archivo `FASE08_BLOCK3_REMEDIATION_AND_STAGING_PREPARATION_REPORT.md` truncado en working tree (requiere restauración antes de Commit 4).

---

## 11. Staging Release Checklist (Para Futura Autorización)

- [ ] Resolver los 2 ítems de §7.4 (`FASE08_BLOCK3_...md` y decisión sobre `env_config.dart` M-02).
- [ ] Confirmar `HEAD = origin/staging = e732a2ac94f345bace19b8d49f7a88453fb1ae77`.
- [ ] Ejecutar commits selectivos `1 -> 2 -> (3a) -> 3 -> 4` sin usar `git add .` ni `git add -A`.
- [ ] Ejecutar `git push origin staging` y confirmar Vercel Preview `Ready`.
- [ ] Verificar en Preview `GET /api/company/rides/[id]` devolviendo `driver` mínimo sin `phone`.
- [ ] Confirmar `0` cambios en Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo`.

---

## 12. Final Verdict

**`READY FOR PUBLICATION REVIEW`**
