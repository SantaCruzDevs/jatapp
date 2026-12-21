# HANDOFF_PACKET.md — Paquete de Contexto Autocontenido (Sanitizado)

> **Advertencia obligatoria:** Ante cualquier contradicción, prevalecen las decisiones aprobadas de `DECISIONS.md` y la evidencia actual del repositorio. Las propuestas no constituyen decisiones aprobadas.
> **Protocolo IDP obligatorio:** `BRAIN_BOOT` → `IMPLEMENTATION DISCOVERY` (consultar `IMPLEMENTATION_INVENTORY.md` + código/DB real) → `IMPACT ANALYSIS` → `DESIGN` → `AUTHORIZED IMPLEMENTATION` → `TESTING` → `DOCUMENTATION` → `HANDOFF`.

- **Fecha de generación:** 2026-12-15
- **Baseline y estado Git confirmado:** Rama `staging` @ `77868b5b1b03df3a11934d1570a26f8d3124f59c` (`origin/staging` sincronizada). Cambios locales sin commit únicamente en documentación `AIProjectMemory/` por Discovery BLOQUE C (preservando archivos preexistentes `BLOCK4A_*`, `lab/`, `scratch/`, `d052_*`).
- **Estado de ambientes:**
  - **Supabase Staging (`sfasatzcowqwrtgsbagh`):** PostgreSQL 17.12, **`79/79`** migraciones aplicadas hasta `20261215000002_f03_b_rpc_authorization_hardening.sql` (`FASE 03 / BLOQUE B`).
  - **Vercel Preview:** `dpl_8KEbG92YoiwEzgqftRqMkafPMcfx` (`Ready` sobre `77868b5`), alias `https://jatapp-git-staging-daniel-murichis-projects.vercel.app/`, tráfico runtime confirmado exclusivamente a `sfasatzcowqwrtgsbagh.supabase.co`.
  - **Supabase Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo`:** **NO TOCADOS / INTACTOS (`D-030`)**. Prohibido conectarse o aplicar migraciones en Producción.

---

## 1. Base Consolidada y Decisiones Aplicables

- **P0-05 (`D-059`):** Cerrado e integrado en Staging (`77/77`). Anulación ordinaria y rectificación excepcional de cierres `CLOSED` sin afectar el reparto 80/20 de `driver_settlements`.
- **Android Driver (`D-055`, `D-056`, `D-060`):**
  - `D-055`: Auth Dual Transport (cookies `HttpOnly` en Web; JSON `access_token`/`refresh_token` en Flutter vía Supabase Auth, validando `is_active` y `token_valid_after`).
  - `D-056`: Asignación directa Central → Driver (`assign_ride_driver_atomic`); sin ofertas ni auto-selección en v1.
  - `D-060`: App multiperfil (`DRIVER` primero), seguridad en PostgreSQL (RLS + `GRANT`/`REVOKE` + RPCs `SECURITY DEFINER`), sin `SUPABASE_SERVICE_ROLE_KEY` ni lógica financiera en Flutter.
- **FASE 03 / BLOQUE A (`D-061` — `SEC-F02-01`):**
  - `public.reactivate_driver(uuid)` endurecida: `REVOKE ALL FROM PUBLIC, anon`, `GRANT EXECUTE TO authenticated, service_role`.
  - Autorización explícita en 4 ramas (prohibido `current_user = 'postgres'`): usuario autenticado (`auth.uid() IS NOT NULL` + `is_active_account()` + `get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR')`), backend (`auth.uid() IS NULL AND auth.role() = 'service_role'`), y rechazo `42501` para `anon` o contexto no reconocido.
  - Independencia estricta: reactivar `drivers.status` nunca modifica `profiles.is_active`, `token_valid_after` ni `must_change_password`.
  - Rollback funcional seguro: restaura la definición histórica (`20261006000000`) manteniendo `PUBLIC`, `anon` y `authenticated` **DENEGADOS** y únicamente `service_role`/`postgres` permitidos (`SEC-F02-01-RB`).

---

## 2. Evidencia Verificada de FASE 03 / BLOQUE A

- **PG17 local (`DB` + `DB_RB`):** `test_f03_a_reactivate_driver_hardening.mjs` → `F03_BLOQUE_A_PG17_ALL_PASS` (incluye rollback funcional seguro verificando `exec_anon = false`, `exec_authenticated = false`, `exec_service_role = true` y ausencia de `PUBLIC` en `proacl`).
- **Estática y build (`apps/jat-app`):** `tsc --noEmit` (`0`), `eslint` (`0` errores, 5 warnings preexistentes), `next build` (`35/35`).
- **Staging (`sfasatzcowqwrtgsbagh`, `2026-12-15T15:10:26Z`):**
  - Migración `20261215000001` aplicada y registrada (`78/78`). `proowner = postgres`, `proconfig = ["search_path=public, pg_temp"]`, `proacl = {postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}`.
  - `7/7` pruebas SQL con `ROLLBACK` (`PASS`): `SUPERADMIN` activo + independencia de cuenta, y rechazo `42501` para `DRIVER`, `CLIENT_USER`, `OPERATOR`, cuenta inactiva, JWT revocado y `anon`. Cuenta `SUPERADMIN` intacta.
  - HTTP real (`POST /rest/v1/rpc/reactivate_driver`): `anon` → `401` (`42501`); **`DRIVER` JWT → `403` (`42501`)**; **`OPERATOR` JWT → `403` (`42501`)**; `service_role` (UUID inexistente) → `400` (`P0001`).
  - Vercel Preview `/drivers` (`SUPERADMIN` sobre `Moto 20`): HTTP `200`, `POST /rest/v1/rpc/reactivate_driver` → `200` (sin fallback), `0` errores consola/500; `Moto 20` restaurado a `available` / `#20` (`available=20`, `baja=0`, `profiles` intacto).
- **Dictamen Bloque A:** **`STAGING_BLOQUE_A_PASS`** — `SEC-F02-01` cerrada y verificada de extremo a extremo en Staging (`sfasatzcowqwrtgsbagh` + Preview `dpl_5eZsqdk88wBy7BYuUVp8fjyqwz4u`).

---

## 3. Estado de FASE 03 (Bloques B–F Pendientes) y Siguiente Paso

- **Bloques pendientes (`FASE03_REMEDIATION_DESIGN.md` / `FASE03_REMEDIATION_TEST_PLAN.md`):**
  - **Bloque B (`FASE03_BLOQUE_B_STAGING_PASS` + `FASE03_BLOQUE_B_WEB_PASS_ANDROID_PENDING` — `79/79`):** `20261215000002_f03_b_rpc_authorization_hardening.sql` (`B404839D...`) aplicada en Staging (`2026-12-15T16:32:54Z`). **PASS:** PostgreSQL/RPC, PostgREST HTTP (`15/15`), contrato `D-055` HTTP (`403`/`42501` en carrera ajena y cuenta inactiva) y Web smoke test (`/operations`, `/driver` HTTP `200`). **PENDIENTE:** E2E operativo Web con `OPERATOR`/`DRIVER` y E2E Flutter (`apps/jat-driver` no existe). Producción intacta; esperando autorización para **BLOQUE C**.
  - **Bloque B2 + C + D (`FASE03_FUNCTIONAL_VALIDATION_PASS` — `51c99b1` en `origin/staging`):** Migraciones `20261215000003..05` aplicadas en Staging (`82/82`), Vercel Preview `dpl_2Y2qrnKCVTeGBUt9sWNKkcZfz8VB` `Ready` (`/operations` `200` + `Subscribed to PostgreSQL`), pruebas en vivo `task-8229` (concurrencia, Realtime `OPERATOR`/`DRIVER A/B`, JWT reales, `ride_timeline`) y `ROLLBACK` `E` (`driver_settlement_items`) + `F` (`PRIMARY_ADMIN`/`REQUESTER` `D-048`/`D-053`) `PASS`, con baseline limpio (`0` huérfanos). Informe en `FASE03_FUNCTIONAL_VALIDATION_REPORT.md`.
  - **Bloque E (`FASE03_BLOQUE_E_LOCAL_PASS` — Local + PG17 validados, sin desplegar):** Implementada migración `20261215000006_f03_e_fcm_transactional_outbox.sql` (`4CC26630...`) + rollback (`C8ABAB17...`), Dual Transport Bearer `D-055` (`require-active-user.ts`), `fcm-dispatcher.ts` (`firebase-admin`), `rides.ts` (flush best-effort) y rutas `/api/mobile/device-tokens`, `/api/notifications/flush`, `/api/cron/notifications-dispatch`. Validado con `F03_BLOQUE_E_PG17_ALL_PASS` (`DB`+`DB_RB`), unit mock FCM/Bearer (`PASS`), `test_block1_identity_hardening_api.mjs` (`PASS`), `tsc` (`0`), `eslint` (`0` errores) y `next build` (`38/38`). Pendiente autorización expresa para Staging (`sfasatzcowqwrtgsbagh`) y credenciales Firebase/CRON_SECRET en Vercel Preview.
  - **Bloque F:** RPCs `check_ride_ticket_eligible` y `get_driver_cash_summary`.
  - **JATapp Android — FASE 01 (`CERRADA — 7/7 QA Manual PASS` — `apps/jat-driver`):** App Flutter modular validada en `flutter analyze` (`0`), `flutter test` (`14/14`), `flutter build apk --debug` OK y **Android Emulator API 37 (Staging, `Moto 1`, `DRIVER`, Supabase Auth): `AUTH-M01`..`AUTH-M07` `7/7 PASS`** (`AUTH-M01` corresponde a autenticación previamente validada; sin pruebas adicionales de expiración/renovación de tokens).
  - **JATapp Android — FASE 02-B (`AUDITADA READ-ONLY` — `FASE02B_ANDROID_SECURITY_COMMUNICATION_AUDIT.md`):** RLS y RPCs `DRIVER` verificados en Staging (`82/82`). Pendientes priorizados: `F02B-CRIT-01` (desplegar `BLOQUE E` en Staging/Preview + `FIREBASE_*` + `firebase_messaging` en Flutter), `F02B-HIGH-01` (`H-A03` `/api/auth/force-password-change` Bearer), `F02B-MED-01` (pruebas runtime refresh/expiración/revocación en emulador), `F02B-MED-02` (`H-A01`), `F02B-MED-03` (Realtime `public.rides` en Flutter) y `F02B-MED-04` (`BLOQUE F`).
  - **JATapp Android — FASE 03 / BLOQUE 1 Auth Móvil + Web `HttpOnly` (`CLOSED — PASS` en `6656947` + Preview `dpl_7PiD1B7UUj4Js1yA88RQBpeVkGLg`):** Commit selectivo `6656947be6b6dbb87e0b891f877006b2c6c46610` publicado en `origin/staging` (`19` archivos; **BLOQUE E** excluido, Producción y `apps/jat-demo` intactos). Vercel Preview `dpl_7PiD1B7UUj4Js1yA88RQBpeVkGLg` `Ready` sobre `sfasatzcowqwrtgsbagh.supabase.co`. Cookies `sb-*` `HttpOnly; SameSite=lax` (`Secure` en HTTPS) con proxy same-origin `/api/supabase/[...path]`, `POST /api/auth/logout` y puente SSE `/api/realtime/rides`. Validado con `test_f03_bloque1_httponly_web.mjs`, `test_f03_bloque1_force_password_change.mjs` (`7/7`), `tsc`/`lint`/`next build` (`39/39`), `flutter test` (`20/20`), `emulator-5554` (`E2E-02/04/05/06` `PASS`) y Web `localhost:3100` → Staging (`E2E-07/08` `HttpOnly` + regresión `PASS`).
  - **JATapp Android — FASE 03 / BLOQUE 2 Backend FCM (`D-062` — Local + Staging `83/83` + Preview `dpl_6oqPkb7AqaXybQNYsWpnFqwAQ414` `Ready` en `816ba4d`, Firebase `motojat-staging` + `CRON_SECRET` en Preview):** Endurecimientos implementados y revalidados (`2026-12-16`: `F03_BLOQUE_E_PG17_ALL_PASS`, `test_f03_e_api_and_dispatcher_unit.mjs`, `test_f03_bloque1_httponly_web.mjs`, `test_f03_bloque1_force_password_change.mjs` `7/7`, `tsc`/`lint`/`next build` `39/39`, Staging `83/83`). Preview `https://jatapp-aorv9ovl2-daniel-murichis-projects.vercel.app/` (`be69f54`, `dpl_yPm7cFd2QGEdt2TNszUjpHB9jK2m` `Ready`, `0` reqs Prod, `notification_outbox=0`, `user_device_tokens=0`): **PASS** sin auth (`401`) y **PASS** `OPERATOR` (`flush` → `200` `configured:true, claimed:0`; `device-tokens` → `403`). **`BLOCKED`** en Preview HTTP: `PRUEBA A` cross-origin (CORS + SSO), `PRUEBAS B/C/D` `DRIVER` (sin sesión `DRIVER`) y `PRUEBA E` `CRON_SECRET` válido (enmascarado). **Implementación Staging `D-063` (`movil_number` auto/manual + edición, `2026-12-17`, `STAGING_D063_QA_PASS`):** `20261216000001` aplicada en Staging (`84/84`, `21` conductores intactos, `0` duplicados), `D063_PG17_ALL_PASS`, `F03_BLOQUE_A_PG17_ALL_PASS`, `test_d063_api_and_ui_unit.mjs`, `tsc`, `eslint`, `next build 40/40` `PASS`; publicado en `origin/staging` (`feat(drivers): support manual and editable mobile numbers`).
  - **JATapp Android — FASE 03 Remediación Piloto (`Bloques 3–5 PLANIFICADOS` — `FASE03_IMPLEMENTATION_PLAN.md` + `FASE03_TEST_PLAN.md`):** Plan técnico y matriz de pruebas listos para Bloques 3–5 (FCM nativo Flutter, Realtime `public.rides` + resync, `BLOQUE F` + operaciones Driver `D-055`/`D-056`/`D-060`).
- **Riesgo menor detectado:** `apps/jat-app/app/(dashboard)/drivers/page.tsx` (`L798`, `L823`) incluye `'CEO'` en el filtro UI (sin impacto en BD; limpieza pendiente de autorización).
- **Siguiente paso recomendado:** Autorizar redeploy de Vercel Preview (para tomar `FIREBASE_*` y `CRON_SECRET`) y ejecutar QA HTTP real en Preview + Staging para cerrar **BLOQUE 2** antes de iniciar **BLOQUE 3**.
- **FASE 03 — FASE 1 (Realtime SSE y Control de Costos, `2026-12-21`):** `QA COMPLETE (LOCAL)` ([FASE03_PHASE1_FINAL_VERIFICATION_REPORT.md](FASE03_PHASE1_FINAL_VERIFICATION_REPORT.md)) + Compatibilidad Android `COMPATIBLE — PASS` ([FASE03_PHASE1_ANDROID_COMPATIBILITY_REPORT.md](FASE03_PHASE1_ANDROID_COMPATIBILITY_REPORT.md)) (`tsc`/`eslint`/`next build 40/40`/`git diff --check`/`flutter analyze`/`flutter test 48/48` `PASS`; Pruebas A–D Web + escenarios `1–9` Android/Staging `PASS`).
