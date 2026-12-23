# NEXT_SESSION.md — Punto de Retoma Inmediato

- **Última actualización:** `2026-12-22`
- **Hash completo de `HEAD`:** `27709052e7501210b2ff426b95678be493577cc1`
- **Rama actual:** `staging` (`origin/staging` sincronizada en `27709052e7501210b2ff426b95678be493577cc1`; archivos untracked históricos preservados)
- **Entorno verificado:** Supabase Staging (`sfasatzcowqwrtgsbagh`, migraciones hasta `20261222000004`) + Vercel Preview (`dpl_C6nXBnrncy2t4uw5n9BGWsi2KKKm` `Ready`, `https://staging.motojat.santacruzdevs.com` habilitado con `ssoProtection = all_except_custom_domains`, `*.vercel.app` protegido por SSO).
- **Production (`kttrzfwgccsukwkgogox`) y `apps/jat-demo`:** Intactos (`D-030`).
- **Limpieza Token Residual Staging (`EXECUTED — PASS`):** [FASE07F_STAGING_TOKEN_CLEANUP_DECISION.md](FASE07F_STAGING_TOKEN_CLEANUP_DECISION.md). Desactivada exclusivamente `68847f9a-...-f02d` (`236ab573-...-7e5e`, `revocation_reason = 'QA_SYNTHETIC_CLEANUP'`) en `public.user_device_tokens`: `total_tokens = 2`, `active_tokens = 0`, `inactive_tokens = 2`, sin afectar cuentas legítimas. Procediendo a commits selectivos y `git push origin staging`.

---

## 1. Estado Actual Consolidado

> **Flujo obligatorio de sesión (Implementation Discovery Protocol — IDP):**
> `BRAIN_BOOT` → `IMPLEMENTATION DISCOVERY` → `IMPACT ANALYSIS` → `DESIGN` → `AUTHORIZED IMPLEMENTATION` → `TESTING` → `DOCUMENTATION` → `HANDOFF`
> Consultar siempre [IMPLEMENTATION_INVENTORY.md](IMPLEMENTATION_INVENTORY.md) y verificar código/migraciones reales antes de diseñar o proponer cambios (regla permanente: nunca rediseñar mecanismos ya existentes como el versionado nativo de `period_closings`).

> **RESUMEN VIGENTE (`2026-12-18` — `FASE 03 BLOQUE 1 Auth Móvil + Web HttpOnly`: `CLOSED — PASS` | `D-063`: `IMPLEMENTED IN STAGING (`84/84`)` | `FASE 03 — BLOQUE 2 Backend FCM`: `CLOSED — PASS` | `FASE 03 — BLOQUE 3 FCM Flutter / Android Driver`: `CLOSED — PASS` (`FCM-01..05C PASS`) | `FASE 03 — BLOQUE 4 Realtime + Resync Flutter`: `CLOSED — PASS` (`QA-01..06 PASS`) | `FASE 03 — BLOQUE 5`: `BLOQUE F STAGING PASS (85/85)` · `ETAPAS 1–4 PASS` · `ETAPA 5 FINALIZACIÓN LOCAL PASS`):**
> - **Corrección de Sesión `HttpOnly` y Perfil `DRIVER` (`2026-12-17`, commit `730145024b192d4bbbfb7b2302a4b662de8b5731` en `origin/staging` + Preview `dpl_AuRB6CX4dAkHBqG1HbgsNMnEBYjJ` `Ready`):**
>   - **Causa raíz:** El refresh de Supabase Auth podía actualizar las cookies de respuesta mientras consultas posteriores dentro de la misma petición seguían leyendo cookies entrantes desactualizadas, provocando fallos de autenticación y consultas PostgREST con un `access_token` anterior.
>   - **Correcciones implementadas (`6` archivos):** `lib/supabase/server.ts` (overlay `cookieMap` sincronizado con `setAll`), `app/api/supabase/[...path]/route.ts` (`cookieMap` y propagación de `pendingCookies` a `NextResponse` con persistencia vía `Set-Cookie` y rotación de `refresh_token`), `lib/services/drivers.ts` (`getDriverByProfileId()` usando `.maybeSingle()`), y `app/(dashboard)/driver/page.tsx` + `app/(dashboard)/driver/balance/page.tsx` (`sessionVerified` separando error de autenticación de ausencia real de ficha).
>   - **Pruebas locales y HTTP (`PASS`):** `/api/auth/me` sin sesión `401`, `/api/auth/me` con `DRIVER` `200`, consulta `drivers` `200`, `access_token` expirado + refresh válido `200`, rotación de `refresh_token` `PASS`, segunda petición HTTP independiente autenticada con cookies renovadas `PASS`, recarga `/driver` `200`, logout `200`, tests `HttpOnly` `PASS`, `force-password-change` `7/7`, regresión `D-063` `PASS`, `tsc` (`0`), `eslint` (`0` errores, `5` warnings preexistentes), `next build` (`40/40`).
>   - **Verificación Preview `dpl_AuRB6CX4dAkHBqG1HbgsNMnEBYjJ` (`7301450`):** `/login` `200`, `0` errores JS de ejecución, `0` reqs a Producción (`kttrzfwgccsukwkgogox`). **Evidencia visual proporcionada por el usuario en Preview:** cuenta `DRIVER` `Lionel Messi` (nombre y rol correctamente identificados, `Móvil #1`, vehículo `QA-M01`, zona `Centro`, pantalla `Mis Carreras` sin errores de autenticación, perfil de conductor resuelto, estado sin carreras asignadas esperado). **Pendientes / `BLOCKED` en Preview:** `/driver/balance`, logout/re-login y E2E completo `DRIVER` en Chrome automatizado (`BLOCKED` sin sesión `moto1@jat.com` disponible).
> - **Implementación Staging `D-063` — Asignación Manual/Automática y Edición de `movil_number` (`2026-12-16` / `2026-12-17`, commit `4d1e7681db887cad7da7a5c0cfad5eac525131a5` en `origin/staging`):**
>   - **Alcance aprobado (`D-063`):** Asignación automática (menor número disponible) y manual (número preexistente `>= 1`), unicidad entre conductores operativos (`idx_drivers_active_movil_unique` `WHERE status <> 'baja'`), protección contra duplicados y sincronización automática/manual vía `pg_advisory_xact_lock(987654321)`, reactivación recuperando número anterior si está libre o asignando el menor disponible, edición posterior vía `update_driver_movil_number_atomic` autorizada para `SUPERADMIN`/`ADMIN`/`SUPERVISOR` (bloqueada para `OPERATOR`/`DRIVER`/`CLIENT_USER` y cuando existan carreras activas), trigger guard contra `UPDATE` directo de `movil_number`, auditoría en `user_lifecycle_audit_log`, manteniendo `drivers.id` sin alterar carreras ni liquidaciones históricas.
>   - **Evidencia:** Migración `20261216000001_d063_driver_movil_number_assignment_and_edit.sql` aplicada exclusivamente a Supabase Staging (`84/84`, backup `staging_pre_d063_movil_number.sql` `1,332,968` bytes, `21/21` conductores preservados, `0` duplicados, `STAGING_D063_QA_PASS` con `ROLLBACK`), `D063_PG17_ALL_PASS`, `F03_BLOQUE_A_PG17_ALL_PASS`, `test_d063_api_and_ui_unit.mjs`, `tsc`/`eslint`/`next build` (`40/40`), commit `4d1e768` en `origin/staging` + Vercel Preview.
> - **FASE 03 / BLOQUE 2 — Backend FCM (`D-062`, `FASE 03 — BLOQUE 2: CLOSED — PASS`; Staging `83/83` + Preview `jatapp-rh6batb0i` en `7301450`, ver [FASE03_BLOQUE2_FCM_DISCOVERY_REPORT.md](FASE03_BLOQUE2_FCM_DISCOVERY_REPORT.md)):**
>   - Correcciones de seguridad verificadas: `/api/mobile/device-tokens` (`POST`/`DELETE`) + `register_device_token_atomic` / `deactivate_device_token_atomic` restringidos a `DRIVER` activo con bloqueo de secuestro de tokens activos; `POST /api/notifications/flush` con `isSameOriginRequest(req)`; `/api/cron/notifications-dispatch` con `isValidCronSecret` (`crypto.timingSafeEqual`); `fcm-dispatcher.ts` con validación de credenciales Firebase sin exponer tokens/secretos; `apps/jat-app/vercel.json` (`0 4 * * *`).
>   - **Validaciones `2026-12-16` `PASS`:** `test_f03_e_api_and_dispatcher_unit.mjs`, `test_f03_bloque1_httponly_web.mjs`, `test_f03_bloque1_force_password_change.mjs` (`7/7`), `test_f03_e_fcm_transactional_outbox.mjs` (`F03_BLOQUE_E_PG17_ALL_PASS`), `tsc` (`0`), `eslint` (`0` err), `next build` (`39/39`).
>   - **Supabase Staging (`sfasatzcowqwrtgsbagh`):** Backup `staging_pre_f03_bloque2_fcm_outbox.sql` (`1,290,102` bytes) + migración `20261215000006_f03_e_fcm_transactional_outbox.sql` aplicada y verificada (`83/83`). `notification_outbox = 0`, `user_device_tokens = 0`.
>   - **Corrección regresión Web `HttpOnly` (`2026-12-16`, `be69f54` en `origin/staging` + Preview `dpl_yPm7cFd2QGEdt2TNszUjpHB9jK2m` `Ready`):** Implementado `GET /api/auth/me` (`requireActiveApiUser`, `Cache-Control: no-store`, sin tokens) y migrados `lib/services/auth.ts` + 11 consumidores cliente.
>   - **Firebase Staging (`motojat-staging`, Project Number `1090245740949`, `bo.motojat.jat_driver`) + Preview (`816ba4d` / `7301450`):** `FIREBASE_*`, `CRON_SECRET` y `sfasatzcowqwrtgsbagh` presentes en Preview (`0` reqs Prod). QA HTTP Preview previo: **PASS** sin auth (`401`) + **PASS** `OPERATOR` (`flush` → `200` `configured:true, claimed:0`; `device-tokens` → `403`). **Ejecución E2E controlada `run_f03_bloque2_fcm_e2e.ps1` (`2026-12-17`, SHA-256 `8BD39AA1D114A32CEB7B56F08166E401D9BBE8A761596366B020905946C7630D`, `ExitCode=0`):** **A** CSRF cross-origin (`403`, JSON) **`PASS`**, **B** registro `DRIVER` (`200`) / `ios` (`400`) **`PASS`**, **C** anti-hijacking (`403` / `200`) **`PASS`**, **D** `DELETE`/reactivación (`delByB=200`, `delByA=200`, `reregA=200`) **`PASS`**, **E** `CRON_SECRET` (`noAuth=401 PASS`, `badAuth=401 PASS`, `validAuth=OMITIDO` por diseño TOCTOU; prueba positiva no ejecutada en Preview) **`BLOCKED` deliberado**, **F** integridad final y limpieza **`PASS`** (`outbox=200, tokens=200, synth=200`; `F=PASS` implica verificación fail-closed de revocación de sesiones efímeras, cero errores de limpieza y conteos finales en cero). **Cierre formal:** bypass temporal de Vercel revocado manualmente por el usuario; Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo` intactos.
> - **FASE 03 / BLOQUE 1 — Autenticación Móvil + Web `HttpOnly` (`CLOSED — PASS` en `9014736` + `6656947` + Preview `dpl_7PiD1B7UUj4Js1yA88RQBpeVkGLg`):**
>   - Commit inicial `9014736ad19c20a614cf8305be51818c6870b1ee` (`9` archivos, Dual Transport Bearer en `force-password-change` + flujo móvil) + commit `6656947be6b6dbb87e0b891f877006b2c6c46610` (`19` archivos, `HttpOnly` Web + proxy `/api/supabase/*` + SSE; **BLOQUE E** excluido) publicados en `origin/staging`. Vercel Preview `dpl_7PiD1B7UUj4Js1yA88RQBpeVkGLg` (`Ready`, `https://jatapp-git-staging-daniel-murichis-projects.vercel.app/`) conectado exclusivamente a `sfasatzcowqwrtgsbagh.supabase.co` (`0` reqs Producción, `/operations` `307`→`/login` `200`, `0` errores consola/500).
>   - **Corrección `HttpOnly` Web (`D-055`):** Cookies `sb-*` ahora se emiten con `HttpOnly; SameSite=lax` (`Secure` en HTTPS) vía `lib/supabase/cookie-options.ts` en `server.ts`, `middleware.ts` y `login/route.ts`. Cliente browser (`lib/supabase/client.ts` con `persistSession: false`) opera exclusivamente vía proxy same-origin `/api/supabase/[...path]` (CSRF `isSameOriginRequest`, bloquea `/auth/v1/token` y `/logout`), `POST /api/auth/logout` y puente SSE `GET /api/realtime/rides` en `operations/page.tsx`.
>   - **Validaciones `PASS`:** `test_f03_bloque1_httponly_web.mjs`, `test_f03_bloque1_force_password_change.mjs` (`7/7`), `test_block1_identity_hardening_api.mjs`, `tsc` (`0`), `eslint` (`0` err), `next build` (`39/39`), `flutter analyze` (`0`), `flutter test` (`20/20`).
>   - **E2E Web en `localhost:3100` → Staging (`sfasatzcowqwrtgsbagh`):** `Set-Cookie` con `HttpOnly` confirmado; `document.cookie` sin `sb-*`; `localStorage` `["dl_option"]`; `sessionStorage` `[]`; `/admin`, `/operations` (SSE `200`), `/drivers`, `/clients`, `/admin/users` `200` (`0` errores consola, `0` reqs Producción); recarga y `POST /api/auth/logout` (`200`) `PASS`.
>   - **E2E Android (`emulator-5554`):** `E2E-02/04/05/06` `PASS`; `qa_driver_b1@motojat.test` restaurada. Android Bearer (`D-055`) intacto.
>   - **Validaciones locales `PASS`:** `test_f03_bloque1_force_password_change.mjs` (`7/7`), `test_block1_identity_hardening_api.mjs`, `flutter analyze` (`0`), `flutter test` (`20/20`).
> - **JATapp Android — FASE 01 CERRADA (`apps/jat-driver`) + Auditoría `FASE 02-B`:**
>   - **QA Manual Android Emulator API 37 (Staging, `Moto 1`, `DRIVER`, Supabase Auth):** **`7/7 PASS`** (`AUTH-M01`..`AUTH-M07`: login, cierre/reapertura con sesión activa, restauración automática, logout, retorno a login, cierre/reapertura con sesión cerrada, permanencia en login). *Nota:* `AUTH-M01` corresponde a la autenticación previamente validada; no se realizaron pruebas adicionales de expiración o renovación de tokens.
>   - **Auditoría `FASE 02-B` (`FASE02B_ANDROID_SECURITY_COMMUNICATION_AUDIT.md`, `READ-ONLY`):** RLS/RPCs `DRIVER` en Staging (`82/82`) verificados. Brechas pendientes antes de módulos operativos: (1) desplegar `BLOQUE E` en Staging/Preview + `FIREBASE_*`/`CRON_SECRET` + `firebase_messaging` en Flutter (`F02B-CRIT-01`); (2) adaptar `/api/auth/force-password-change` a Bearer (`H-A03`, `F02B-HIGH-01`); (3) pruebas runtime de expiración/refresh/revocación en emulador (`F02B-MED-01`); (4) Realtime en Flutter + `BLOQUE F` (`F02B-MED-03/04`).
> - **FASE 03 / BLOQUE E (`FASE03_BLOQUE_E_LOCAL_PASS` — Implementación local + PG17 validados, sin desplegar):**
>   - Migración `20261215000006_f03_e_fcm_transactional_outbox.sql` (`4CC26630FC644D9B440A70D99611727CAFAEFB81ADB07F35A098808A3A6E76B1`) + rollback (`C8ABAB17B0931C0C228E54C9ED18DA930D15AD1AA6147CEC40AE67F9C05C86C8`), `require-active-user.ts` (Dual Transport Bearer `D-055`), `lib/services/fcm-dispatcher.ts` (`firebase-admin`), `lib/services/rides.ts` (flush best-effort), `/api/mobile/device-tokens`, `/api/notifications/flush` y `/api/cron/notifications-dispatch`.
>   - **Validaciones:** `test_f03_e_fcm_transactional_outbox.mjs` (`F03_BLOQUE_E_PG17_ALL_PASS` en `DB` + `DB_RB`), `test_f03_e_api_and_dispatcher_unit.mjs` (`PASS`), `test_block1_identity_hardening_api.mjs` (`PASS`), `tsc --noEmit` (`0`), `eslint` (`0` errores, `5` warnings preexistentes), `next build` (`38/38`). Pendiente autorización expresa para integración en Staging (`sfasatzcowqwrtgsbagh`).
> - **VALIDACIÓN FUNCIONAL INTEGRADA FASE 03 (`FASE03_FUNCTIONAL_VALIDATION_PASS` — `sfasatzcowqwrtgsbagh` + `dpl_2Y2qrnKCVTeGBUt9sWNKkcZfz8VB`):**
>   - Validados en vivo los bloques **A–F**: concurrencia (`ok=1, fail=1`), Realtime WebSocket (`OPERATOR`, `DRIVER A`, `DRIVER B`, `RT-F02-02` con `0` eventos en `Driver A` al reasignar), JWT reales (`42501` en sin permiso/inactivo/revocado/`DRIVER`), `ride_timeline` RLS + `SECURITY DEFINER`, `driver_settlement_items` aislamiento (`E1–E3`) y aislamiento corporativo `PRIMARY_ADMIN`/`REQUESTER` `D-048`/`D-053` (`F1–F4`, `STAGING_E_AND_F_SQL_PASS`). Baseline limpio (`0` huérfanos, `0` sesiones `idle in transaction`). Informe en `FASE03_FUNCTIONAL_VALIDATION_REPORT.md`. Pendiente: autorización expresa para iniciar **BLOQUE E**.
> - **FASE 03 / BLOQUE B (`FASE03_BLOQUE_B_STAGING_PASS` + `FASE03_BLOQUE_B_WEB_PASS_ANDROID_PENDING` — `79/79`):**
>   - Aplicada `20261215000002_f03_b_rpc_authorization_hardening.sql` (`B404839D...`) en `sfasatzcowqwrtgsbagh` (`2026-12-15T16:32:54Z`). **PASS:** PostgreSQL/RPC (`ROLLBACK`), PostgREST HTTP (`15/15`), contrato `D-055` HTTP (`access_token`/`refresh_token`, RLS `0`/`1`, `403`/`42501`) y Web smoke test (`/operations`, `/driver` HTTP `200`). **PENDIENTE:** E2E operativo con `OPERATOR`, E2E operativo con `DRIVER` y E2E Flutter (`apps/jat-driver` aún no existe).
> - **FASE 03 / BLOQUE A (`D-061` / `SEC-F02-01`):**
>   - **Staging DB (`sfasatzcowqwrtgsbagh`):** Migración `20261215000001_f03_a_reactivate_driver_hardening.sql` aplicada (`78/78`). `7/7` pruebas SQL (`ROLLBACK`) `PASS` y HTTP real `anon=401`, **`DRIVER=403` (`42501`)**, **`OPERATOR=403` (`42501`)**, `service_role=400` (`P0001`) `PASS`. Cuenta `SUPERADMIN` intacta.
>   - **Vercel Preview (`dpl_5eZsqdk88wBy7BYuUVp8fjyqwz4u`):** Verificado `Ready` sobre `f9fc45b`; E2E `/drivers` con `SUPERADMIN` sobre `Moto 20` (`650ff093-...`) ejecutó `POST /rest/v1/rpc/reactivate_driver` (`200`, sin fallback, `status=available`, `movil=20`, `0` errores consola/500, tráfico exclusivo a `sfasatzcowqwrtgsbagh`) y restauró estado original (`available = 20`, `baja = 0`, `profiles` intacto).
>   - **Local validado:** PG17 `DB`+`DB_RB` (`F03_BLOQUE_A_PG17_ALL_PASS` con rollback funcional seguro), `tsc`, `lint` (`0` errores) y `next build` `PASS`.
> - **Riesgos pendientes:** (1) `drivers/page.tsx:798,823` incluye `'CEO'` en el filtro UI (propuesta mínima documentada, no aplicada); (2) `BLOQUES C–F` pendientes (`SEC-F02-04..06`, `RT-F02-01..02`, Outbox FCM, RPCs Android).
> - **Nuevo módulo en backlog (`2026-12-17` — `DRIVER SELF-REGISTRATION & ONBOARDING`, [DRIVER_SELF_REGISTRATION_ONBOARDING_DISCOVERY.md](DRIVER_SELF_REGISTRATION_ONBOARDING_DISCOVERY.md)):** Registrado requerimiento funcional de auto-registro de aspirantes desde `apps/jat-driver` con revisión/aprobación (`SUPERADMIN`/`ADMIN`/`SUPERVISOR`) en `apps/jat-app`, sin creación directa de `DRIVER` activo ni auto-asignación de `movil_number` (preservando `D-063`, `D-055` y `D-060`). **Ubicación:** posterior a **FASE 03 BLOQUE 5**, obligatorio antes del onboarding masivo (`> 100` motoqueros); **no** forma parte de BLOQUE 3 FCM.
> - **SIGUIENTE ACCIÓN RECOMENDADA:**
>   1. Leer `AGENTS.md`, `DECISIONS.md` (`D-055`, `D-056`, `D-060`, `D-062`, `D-063`), `FASE03_BLOQUE2_FCM_DISCOVERY_REPORT.md` y `HANDOFF_PACKET.md`.
>   2. **BLOQUE 3 (`FASE 03 — BLOQUE 3: FCM FLUTTER / ANDROID DRIVER`) — `CLOSED — PASS` (`2026-12-18`, [FASE03_BLOQUE3_FCM04_ROOT_CAUSE_REPORT.md](FASE03_BLOQUE3_FCM04_ROOT_CAUSE_REPORT.md) §8 · E2E `FCM-05`: [FASE03_BLOQUE3_FCM05_E2E_REPORT.md](FASE03_BLOQUE3_FCM05_E2E_REPORT.md) · Runbook: [ANDROID_EMULATOR_E2E_RUNBOOK.md](ANDROID_EMULATOR_E2E_RUNBOOK.md)):** Validados en `emulator-5554` (`moto1@jat.com`, `motojat-staging`, BFF `:3100`): registro/logout/reactivación `PASS`, `FCM-01` foreground `PASS`, `FCM-02` background `PASS`, `FCM-03` terminated `PASS`, `FCM-04A` background tap (`onMessageOpenedApp` → `/rides/:rideId`) `PASS`, `FCM-04B` terminated tap (`getInitialMessage()` → `/rides/:rideId`) `PASS`, **`FCM-05A/B/C` deduplicación persistente `event_key` en foreground y tras reinicio normal `PASS`** *(limitación documentada: en background/terminated Android OS muestra directamente payloads con bloque `notification`)*.
>   3. **BLOQUE 4 (`FASE 03 — BLOQUE 4: REALTIME Y RESINCRONIZACIÓN FLUTTER`) — `CLOSED — PASS` (`2026-12-18`, [FASE03_BLOQUE4_REALTIME_IMPLEMENTATION_REPORT.md](FASE03_BLOQUE4_REALTIME_IMPLEMENTATION_REPORT.md) · QA E2E: [FASE03_BLOQUE4_REALTIME_E2E_QA_REPORT.md](FASE03_BLOQUE4_REALTIME_E2E_QA_REPORT.md)):** Validados `flutter analyze` (`0`), `flutter test` (`37/37`), `assembleDebug` (`26.4s` Staging) y los `6/6` escenarios E2E en vivo en `emulator-5554` contra `sfasatzcowqwrtgsbagh` (`QA-01..06 PASS`) con limpieza verificada (`0` residuos QA, `notification_outbox = 0`).
>   4. **BLOQUE 5 (`FASE 03 — BLOQUE 5`) + `FASE 04` (`PASS WITH CONDITIONS`) + `FASE 05 COMPLETA (`PASS` — Bloques A, B y C):** [FASE04_ETAPA9_E2E_EXECUTION_REPORT.md](FASE04_ETAPA9_E2E_EXECUTION_REPORT.md) · [FASE05_IMPLEMENTATION_REPORT.md](FASE05_IMPLEMENTATION_REPORT.md) · [FASE05_GLOBAL_LOGOUT_JWT_VALIDATION.md](FASE05_GLOBAL_LOGOUT_JWT_VALIDATION.md) · [FASE05_GLOBAL_LOGOUT_DESIGN.md](FASE05_GLOBAL_LOGOUT_DESIGN.md). Implementado definitivamente el **Bloque A (Opción B — revocación lógica por `session_id` + `token_valid_after`)**: migración `20261222000001_f05_a_global_logout_session_cutoff.sql` aplicada en Supabase Staging (`86/86`), `requireActiveApiUser()` (`21` rutas BFF), `POST /api/auth/logout` Dual Transport, y Flutter (`SignOutScope.local` + `HttpBffAuthService.logoutGlobal`). Validado con `F05_BLOQUE_A_PG17_ALL_PASS` (`DB`+`DB_RB`), `flutter analyze` (`0`), `flutter test` (`75/75 PASS`), WebApp `tsc`/`lint`/`next build` (`40/40`), y QA E2E en Staging (`STAGING_F05_BLOQUE_A_E2E_ALL_PASS` + `STAGING_LOGOUT_RETRY_IDEMPOTENCY_PASS`).
  5. **FASE 06 — RELEASE & POST-PUSH STAGING VALIDATION (`FASE 06 COMPLETED`, `2026-12-22`, [FASE06_RELEASE_READINESS_REPORT.md](FASE06_RELEASE_READINESS_REPORT.md) · [FASE06_STAGING_POST_PUSH_VALIDATION_REPORT.md](FASE06_STAGING_POST_PUSH_VALIDATION_REPORT.md)):** 4 commits selectivos publicados en `origin/staging` (`58db7e6`, `6f5a814`, `4094bf2`, `b51bcb5`); Vercel Preview `dpl_7zSpVR4WTAjboDginQnXmSu64fz8` (`Ready`), Smoke tests FASE 05 en Preview `PASS`, `/operations` autenticado en Preview `PASS` (`ADMIN` `200` `0` errores 500/JS, no autenticado `-> /login`, `DRIVER` `403 -> /driver`), `automation-bypass` revocado (`0` bypasses activos, SSO intacto), Flutter `analyze` (`0`), `flutter test` (`75/75 PASS`) y APK Debug Staging compilado (`253,877,767` bytes, SHA-256 `A0ED26A5B72E19F17459944962D0B07DF227AEDE61BEF0D18C3CCC4CC100635C`).
  6. **FASE 07A — DISCOVERY 01 (`READ-ONLY`, `2026-12-22`, [FASE07_DISCOVERY_01_IDENTITY_AUTH_RBAC_AUDIT.md](FASE07_DISCOVERY_01_IDENTITY_AUTH_RBAC_AUDIT.md)):** Auditados Supabase Auth (`39` identidades `email`, `0` Google OAuth), `public.profiles`, triggers, RLS y jerarquía RBAC (`user-management.ts`). Hallazgo crítico: `public.handle_new_user()` aún lee `raw_user_meta_data->>'role'` (`OPERATOR`/`DRIVER`), lo cual debe cerrarse antes de habilitar auto-registro o OAuth público.
  7. **FASE 07A — DISCOVERY 02 (`CONSOLIDADO`) & FASE 07B — PLAN (`COMPLETED`) & BLOQUE 0 + AJUSTES ANDROID + CIERRE HTTP (`PASS WITH OBSERVATIONS`, `2026-12-22`, [FASE07B_BLOCK0_CLOSURE_REPORT.md](FASE07B_BLOCK0_CLOSURE_REPORT.md)):** Consolidadas **`D-064`–`D-070`** en `DECISIONS.md`. **Bloque 0:** `handle_new_user()` endurecido (`CLIENT_USER`, `is_active = false`), `protect_profile_security_columns()` + `accept_company_invitation_atomic(TEXT)` (`20261222000002_f07b_b0_identity_hardening.sql` aplicada en Staging `sfasatzcowqwrtgsbagh`), `/api/admin/users`, `/api/admin/companies/[companyId]/credentials` (`is_active: true`) y `/api/auth/accept-invitation`. **Android Driver:** `NavigationBar` (`Historial` izq, `Inicio` centro, `Balance` der) + `Icons.payments` (`flutter analyze` `0`, `75/75 PASS`, `emulator-5554`). **Cierre Bloque 0:** eliminadas las 6 empresas `QA F07B B0`, ejecutadas pruebas HTTP reales `B1`/`B2`/`B3` (`HTTP_F07B_B0_ALL_PASS`), y verificado baseline intacto en Staging (`auth.users = 39`, `profiles = 39`, `drivers = 21`, `0` residuos). Única observación pendiente: `auth.signUp()` `anon` directo en Staging diferido por `429 over_email_send_rate_limit`.
  8. **FASE 07B — BLOQUE 1 (`COMPLETED`), BLOQUE 2 (`COMPLETED` + `PASS` visual), BLOQUE 3 — ANDROID DRIVER (`COMPLETED`) & BLOQUE 4 DISCOVERY + EMULATOR DIAGNOSTICS (`READ-ONLY`, `2026-12-22`, [FASE07B_BLOCK2_IMPLEMENTATION_REPORT.md](FASE07B_BLOCK2_IMPLEMENTATION_REPORT.md) · [FASE07B_BLOCK3_IMPLEMENTATION_REPORT.md](FASE07B_BLOCK3_IMPLEMENTATION_REPORT.md) · [FASE07B_BLOCK4_GOOGLE_OAUTH_DISCOVERY.md](FASE07B_BLOCK4_GOOGLE_OAUTH_DISCOVERY.md) · [ANDROID_EMULATOR_DIAGNOSTIC_REPORT.md](ANDROID_EMULATOR_DIAGNOSTIC_REPORT.md)):** Validación visual de Bloque 2 en `/admin/users` (`Solicitudes Motoqueros`) `PASS` en navegador real (`0` errores consola/500, fotos privadas, zona obligatoria, aprobación `Móvil #22`). Bloque 3 implementado en `apps/jat-driver` (`image_picker: ^1.2.4`, `RegisterAccountScreen`, `OnboardingWizardScreen` 5 pasos, `OnboardingStatusScreen`, `AuthStatus.onboarding`, `HttpOnboardingBffService`, `driver_onboarding_test.dart`): `flutter analyze` (`0`), `flutter test` (`78/78 PASS`), APK Debug Staging y E2E completo en `emulator-5554` contra Staging (`PASS`: login aspirante → borrador → carga de 2 fotos vía URL firmada → `PENDIENTE` → aprobación → `/home` `Móvil #23` `NO DISPONIBLE`). Staging restaurado a baseline intacto (`auth.users = 39`, `profiles = 39`, `drivers = 21`, `drr_total = 0`, `docs_total = 0`, `audit_onboarding_total = 0`). **FASE 07B — CIERRE INTEGRAL (Bloques 0, 1, 2, 3 y 4 `COMPLETED`, `2026-12-22`):** [FASE07B_BLOCK4_IMPLEMENTATION_REPORT.md](FASE07B_BLOCK4_IMPLEMENTATION_REPORT.md). Validado E2E completo en `emulator-5554` (`santacruzdevs.team@gmail.com`): Google OAuth PKCE → `bo.motojat.jatdriver://login-callback` → `/onboarding` → fotos privadas → aprobación Web (`Móvil #55`, `offline`) → logout global FASE 05 → re-login Google → `/home` (Realtime `SUBSCRIBED`, FCM `200 OK`); `flutter analyze` `0`, `flutter test` `83/83 PASS`. **Limpieza Staging + BFF `:3105`:** puerto `3105` detenido y libre; Storage `docs_total = 0`, `drr_total = 0`, `drivers = 21` (Móvil `#55` liberado), `synth_sessions = 0`; `auth.users = 40` / `profiles = 40` porque `236ab573-...` permanece referenciado por `user_lifecycle_audit_log_target_profile_id_fkey` (`ON DELETE RESTRICT`) sobre el registro inmutable `ONBOARDING_APPROVED` (`f13664d0-...`). **Siguiente paso:** revisar y autorizar la propuesta de **4 commits selectivos** de FASE 07B (o continuar con el cierre/distribución de Android Driver según defina el usuario).
>   5. **Auditoría Vercel Preview Polling/Realtime (`2026-12-21`, `READ-ONLY`, [FASE03_VERCEL_PREVIEW_POLLING_REALTIME_AUDIT.md](FASE03_VERCEL_PREVIEW_POLLING_REALTIME_AUDIT.md)):** Documentada causa raíz de `26.000` `4XX` en `/api/supabase/realtime/v1/websocket` (`createClient()` pasa por `/api/supabase/[...path]` donde `realtime/v1/websocket` devuelve `403`, forzando bucle de reconexión y polling de `10 s` en `/driver`), polling sin pausa en `document.hidden` en `/driver` y `/operations`, doble consulta a `user_permissions` y multiplicación `2x` (`auth.getUser()` + `fetch`) hacia Supabase Staging.
>   6. **Diseño Arquitectónico Realtime y Control de Costos (`2026-12-21`, `DESIGN PROPOSAL — READ-ONLY`, [FASE03_REALTIME_TARGET_ARCHITECTURE.md](FASE03_REALTIME_TARGET_ARCHITECTURE.md)):** Contrastadas propuestas externas (Claude/Gemini) contra el código real (`D-055` `HttpOnly`, `token_valid_after`, ausencia de `auth_epoch` y GPS, `D-039` `REQUESTER` vs `PRIMARY_ADMIN`). Propuesta arquitectura híbrida (Flutter directo + Web Central vía SSE→Broadcast privado, canales privados en `realtime.messages`, GPS separado con batching, circuit breaker, suspensión en `document.hidden` y migración Fases 0–6).
>   7. **Fase 0 completada + Fase 1 CERRADA (`PASS WITH CONDITIONS`, `2026-12-21`, [FASE03_PHASE1_FINAL_QA_CLOSURE_REPORT.md](FASE03_PHASE1_FINAL_QA_CLOSURE_REPORT.md)):** `HEAD = origin/staging = e07aee7` (`dpl_GXWURKqWLx7ANTFAFKmrkmHk7JnG` `● Ready`). Validados `Local QA` (`PASS`), `Compatibilidad Android` (`PASS`), `SSE Cleanup Fix` (`11/11 PASS`, `unhandledRejections=0`), `Preview QA 4A/4B/4C/4D/4E` (`PASS`, `vercel logs` `ERRORS=0`), `ROTATE 240s` en vivo (`PASS`: `reqid=739`→`768` + `1` reconciliación) y limpieza Staging (`21/21` `available`, `0` carreras activas, `0` efímeros). Condición: visibilidad `/operations` en Preview (`> 90 s` en Edge) clasificada **`NOT VERIFIED`** en esta sesión por falta de captura adjunta aquí.
  9. **Fase 2A IMPLEMENTADA, VALIDADA Y PUBLICADA (`LOCAL & STAGING PASS`, commit `866dd4c309e4d4977d3e34ccad2eb8c937cf5675` en `origin/staging`, `2026-12-21`, [FASE03_PHASE2A_FINAL_VERIFICATION_REPORT.md](FASE03_PHASE2A_FINAL_VERIFICATION_REPORT.md)):** Publicados `7` archivos (`operations/page.tsx`, `driver-settlements.ts`, `require-active-user.ts`, `api/auth/me/route.ts`, reporte + handoff); Cambio 5 diferido; cambios locales ajenos preservados.
  10. **FASE 04 — Auditoría de Continuidad Android Driver (`READ-ONLY`, `2026-12-21`, [FASE04_ANDROID_DRIVER_CONTINUITY_AUDIT.md](FASE04_ANDROID_DRIVER_CONTINUITY_AUDIT.md)):** Verificado `HEAD = origin/staging = 866dd4c`, `apps/jat-driver/` (`35` archivos `lib/`, `10` archivos `test/`, `75` entradas locales Git preservadas), `flutter analyze` (`0`), `flutter test` (`48/48 PASS`). Terminadas: Auth `D-055`, Design System, FCM (`Bloque 3`), Realtime (`Bloque 4`), Disponibilidad/Inicio/Recargos/Finalización (`Bloque 5 Etapas 1–5`, Etapa 5 `LOCAL PASS`). Pendientes: Etapa 5 QA Staging, Etapas 6–9 (Historial, Mis Tickets, Balance 80/20, E2E integral) y 3 pendientes de seguridad pre-Producción (`DriverRidesController` auto-`signOut` `401`/`42501`, `SignOutScope.global` fallback, coordinación `token_valid_after` en `force-password-change`). **Siguiente paso:** esperar aprobación de diseño (`created_at`, 3 pestañas, sin `corporate_tickets`) y autorización expresa para **Etapa 6 (Historial + Shell)** o QA Staging de Etapa 5.

>
> **HISTORIAL PREVIO (`2026-12-15` — `P0-05` cerrado en `e744ff5` | `ANDROID DRIVER — FASE 02`: Discovery `Core + Onboarding` consolidado):**
> - **Cierre `P0-05` (`D-059`):** `IMPLEMENTED — INTEGRATED IN STAGING — E2E GROUP 1 PASSED — GROUP 2 PASSED` (`6ff386c1` / `e744ff5`). Producción intacta.
> - **Conocimiento consolidado (`AIProjectMemory/ANDROID_DRIVER_AND_ONBOARDING_DISCOVERY.md`):**
>   - **Core (`AUD-2026-12-15-ANDROID-FASE02-DISCOVERY`):** `LOCAL_CODE_VERIFIED` (`D-055` Dual Transport pendiente en `login`/`requireActiveApiUser`/`force-password-change`; `profiles` sin `email` y 9 cols protegidas por trigger; `ride_timeline_insert_policy` permite `INSERT` con `actor_id IS NULL`; `assign/update/surcharge` sin `is_active_account()`; `isRideTicketEligible` bloqueada para `DRIVER`; `get_driver_cash_summary` inexistente en SQL; FCM pendiente).
>   - **Onboarding (`AUD-2026-12-15-ANDROID-ONBOARDING-DISCOVERY`):** `LOCAL_CODE_VERIFIED` (flujo por aprobación `SUPERADMIN/ADMIN/SUPERVISOR` sin registro abierto; preservación de `movil_number` vs `trg_drivers_assign_movil` que sobrescribe en `INSERT`; `drivers.profile_id` nullable sin `UNIQUE`; Storage privado patrón `system-backups`/`company-contracts`; `auth_provisioning_state` y rate limit M-01 reutilizables).
>   - **Paquete SQL Staging (`STAGING_CATALOG_VERIFICATION_PACKAGE_FINAL.md`):** `STAGING_CATALOG_VERIFICATION = PREPARED`, `STAGING_EXECUTION = PENDING`, `PRODUCTION_VERIFICATION = NOT_PERFORMED`.
> - **SIGUIENTE SESIÓN RECOMENDADA (`FASE 02` — PROHIBIDO IMPLEMENTAR HASTA COMPLETAR VERIFICACIONES Y AUTORIZACIÓN):**
>   1. Solicitar y ejecutar bajo autorización expresa el paquete `V0–V5` en modo `READ-ONLY` (`BEGIN READ ONLY; ... ROLLBACK;`) contra Supabase Staging (`sfasatzcowqwrtgsbagh`).
>   2. Contrastar resultados reales de Staging contra `ANDROID_DRIVER_AND_ONBOARDING_DISCOVERY.md` (actualizando niveles de evidencia a `STAGING_VERIFIED`).
>   3. Cerrar la especificación técnica definitiva de **FASE 02** (Core + Onboarding) para someterla a aprobación antes de iniciar **FASE 03**.
>
> **HISTORIAL PREVIO (`2026-12-14` — P0-03 INTEGRADO Y VALIDADO EN STAGING — `01c060d` / IDP incorporado):**
> - **HECHOS CONFIRMADOS (P0-03 EN STAGING — `01c060d`):**
>   - **Commit y publicación:** `01c060dbd6968916079c7ac1223f5ca828c8e1cf` (`fix(finance): complete annual closing persistence`, 6 archivos) publicado en `origin/staging`.
>   - **Backup y migración en Staging (`sfasatzcowqwrtgsbagh`):**
>     - Backup previo completo: `scratch/backups/staging_pre_p0_03_20261214.dump` (`1353815` bytes, SHA-256: `4DE65CDE02929321D31DF49E07DDD91BFB503EA079C0D59E7B02684D3C24CD3B`, `pg_restore` `TOC=1767`, `RESTORE_EXIT=0`).
>     - Migración `20261214000003_p0_03_closing_persistence_and_annual_p0_04.sql` (SHA-256: `781C48E2DCFD7DE558BAECD20F6A8D67507C3FC584C0598F964BF19A9E66B49E`) aplicada (`MIG_EXIT=0`) y reparada en `schema_migrations` (`REPAIR_EXIT=0`, `76/76` totales).
>     - Verificación DB post-migración: columnas P0-04 (`period_corporate_tax`, `unreconciled_overpayments`) preservadas, `98` políticas RLS intactas, `validate_annual_closing_atomic` y `execute_annual_closing_atomic` con `SECURITY DEFINER`, `search_path=public, pg_temp`, `EXECUTE` solo `authenticated`.
>   - **QA PostgreSQL Staging (`BEGIN ... ROLLBACK`, `STAGING_QA_EXIT=0`):**
>     - `BASELINE|3|1|0|0|0` → `STAGING_P003_QA_PASS` (`2023_clamp=true`, `2024_tax=27.94`, `2024_ov=30.00`, `2024_close=114.94`, `2025_open=114.94`, `2025_ov=45.00`, `2025_close=0.00`, `immut=t`, `hash=t`) → `POST_ROLLBACK|3|1|0|0|0`.
>   - **Vercel Preview (`dpl_J3HANsvSWwVEw67mbTwfvF9ukpyF`):** `Ready` (`26s`), alias `https://jatapp-git-staging-daniel-murichis-projects.vercel.app/` activo, tráfico confirmado exclusivamente hacia `sfasatzcowqwrtgsbagh` (`0` reqs a `kttrzfwgccsukwkgogox`), `0` errores HTTP `500` y `0` errores JS; inspección visual `/reports` (`GlobalClosingPanel`) pendiente de sesión `ADMIN`/`SUPERADMIN`.
> - **PRÓXIMO PASO:**
>   - Esperar autorización expresa del usuario para iniciar la implementación local de **P0-05** (`void_company_payment_atomic`), seguido de **P0-02** (`create_company_settlement_atomic` + `_compute_monthly_closing_cut`) y **Bloque 2 — API de Autenticación Móvil (`D-055`)**.
>
> **HISTORIAL PREVIO (`2026-12-14` — Implementación Local P0-03 completada y validada):**
> - **HECHOS CONFIRMADOS (P0-03 LOCAL — sin commit, push ni migración remota):**
>   - **Frontend / Servicios:**
>     - `lib/services/executive-reports.ts`: `savePeriodClosing` y `getHistoricalPeriodClosings` dejan de tragar errores de Supabase y devuelven `{ closing: null, error: new Error(error.message) }` / `{ closings: null, error: new Error(error.message) }`.
>     - `app/(dashboard)/reports/page.tsx`: retirado flujo muerto (`savePeriodClosing`, `isClosingModalOpen`, `isClosingSuccess`, `handleConfirmGlobalClose` y modal muerto); `GlobalClosingPanel` permanece intacto.
>     - `lib/reports/dashboard-kpis.ts`: `evaluateAnnualClosingEligibility()` suma `period_corporate_tax` de los 12 meses y propaga `unreconciled_overpayments` del último mes cerrado.
>   - **Base de datos (`20261214000003_p0_03_closing_persistence_and_annual_p0_04.sql` + rollback exacto a `20261124000002`):**
>     - `validate_annual_closing_atomic(uuid, text)`: agrega `period_corporate_tax`, `unreconciled_overpayments` de diciembre (con delta contra diciembre año previo), continuidad secuencial mensual (`opening_receivables[m] = closing_receivables[m-1]`), conciliación con pagos aplicados (`amount - delta_overpayments`) y campos en `v_cand_snap`/`v_rec_report`.
>     - `execute_annual_closing_atomic(uuid, text)`: persiste `period_corporate_tax` y `unreconciled_overpayments` en `period_closing_snapshots`, preservando SHA-256, inmutabilidad `CLOSED` e idempotencia.
>   - **Validaciones ejecutadas (`6` suites + estática):**
>     - `test_p0_03_closing_persistence_and_annual.mjs`: `P003_EXIT=0` (`12/12` escenarios PG17 + frontend + rollback exacto).
>     - `test_p0_01_dashboard_kpis_fifo.mjs`: `UNIT_EXIT=0`; `test_p0_01_company_payment_tax_mode.mjs`: `P001_EXIT=0`; `test_p0_01_1_effective_tax_mode_fifo.mjs`: `P0011_EXIT=0`; `test_p0_04_global_closing_tax_and_overpayments.mjs`: `P004_EXIT=0`.
>     - `npx tsc --noEmit`: `TSC_EXIT=0`; `npm run lint`: `LINT_EXIT=0` (`0` errores, `5` warnings preexistentes); `npm run build`: `BUILD_EXIT=0` (`35/35`); `git diff --check`: `DIFF_CHECK_EXIT=0`; `apps/jat-demo`: intacto.
>   - **Dependencias con P0-05 y P0-02:** `P0-03` deja lista la base de `period_closings` / `period_closing_snapshots` para implementar **P0-05** (`void_company_payment_atomic` con guardia `CLOSED`) y posteriormente **P0-02** (`create_company_settlement_atomic` + alineación `_compute_monthly_closing_cut`).
> - **PRÓXIMO PASO:**
>   - Esperar autorización expresa para commit/push y aplicación controlada de `20261214000003` (P0-03) en Staging, o para iniciar la implementación local de **P0-05** (`void_company_payment_atomic`) seguido de **P0-02**.
>
> **HISTORIAL PREVIO (`2026-12-14` — Cierre documental P0-01.1/P0-04 + Auditoría Conjunta P0-02/P0-03/P0-05):**
> - **ETAPA 1 (Commit ProjectBrain):** `8ea16e7f8a54356299066783f7c140b065ed1284` (`docs(brain): record P0-01.1 and P0-04 staging validation`) publicado en `origin/staging`.
> - **ETAPA 2 (Inspección visual Staging — PENDIENTE):**
>   - Sesión activa en Chrome: `solifarma1@farmacorp.bo` (`CLIENT_USER / REQUESTER`) en `/company/account`; no se cerró sesión ni se probaron credenciales no autorizadas, por lo que las vistas `ADMIN`/`SUPERADMIN` (`/admin/companies/.../account`, `/reports`, `/admin/global-closing`) quedaron pendientes de sesión autenticada.
>   - Consulta SQL `BEGIN READ ONLY` a Staging (`sfasatzcowqwrtgsbagh`): `3` empresas (`Baneco`, `Bellcos`, `Farmacorp`), `1` carrera (`Farmacorp`, `Efectivo`, `completed`, `30.00`), **`0` carreras `Ticket`**, **`0` `company_payments`**, **`0` `company_settlements`**, **`0` `period_closings`**, **`0` `period_closing_snapshots`**.
>   - Dictamen P0-01.1 / P0-04: **PENDIENTE** de inspección visual `ADMIN`/`SUPERADMIN` con datos de prueba en Staging.
> - **ETAPA 3 (Auditoría Conjunta P0-02 / P0-03 / P0-05 — AUDITADOS, NO IMPLEMENTADOS):**
>   - **P0-03 (`savePeriodClosing` + cierre anual):** `savePeriodClosing` (`executive-reports.ts:803-846`) siempre falla (`42501`/`42P10`/`23502`) pero retorna `{ error: null }` (y `reports/page.tsx:276-286` muestra éxito falso); además `validate_annual_closing_atomic` (`20261124000002:674-730`), `execute_annual_closing_atomic` (`906-935`) y `evaluateAnnualClosingEligibility` (`dashboard-kpis.ts:2105-2170`) no son compatibles con `period_corporate_tax` y `unreconciled_overpayments` de P0-04.
>   - **P0-05 (`void_company_payment_atomic`):** No existe la RPC ni servicio/UI; falta guardia contra `period_closings` `CLOSED`, lock `companies FOR UPDATE`, reversión en `company_credit_movements`, columnas `void_reason`/`void_idempotency_key`/`void_request_fingerprint`, y restricción a DML directo en `company_payments`.
>   - **P0-02 (`create_company_settlement_atomic`):** Regresiones críticas en `20261005000001:74-243`: sin `FOR UPDATE`, sin filtro `'Ticket'`, sin `NOT EXISTS company_settlement_items`, límite `<= p_period_end`, crash `NULL` en primera liquidación, `company_adjustments` sin signo/estado/actualización, `companies.tax_mode` en lugar de `effective_tax_mode` (P0-01.1), `getCompanyAccountMovements` sin filtrar `settlement_status`, y `_compute_monthly_closing_cut` (P0-04) omite el impuesto de carreras ya liquidadas en `company_settlements`.
>   - **Orden de implementación recomendado:** `1) P0-03` → `2) P0-05` → `3) P0-02` (+ ajuste coordinado en `_compute_monthly_closing_cut`).
> - **PRÓXIMO PASO:**
>   - Esperar autorización expresa del usuario para implementar las correcciones en el orden recomendado (`P0-03` → `P0-05` → `P0-02`), y opcionalmente completar la inspección visual de P0-01.1/P0-04 cuando haya sesión `ADMIN`/`SUPERADMIN` y datos en Staging.
>
> **HISTORIAL PREVIO (`2026-12-14` — Cierre P0-01: `register_company_payment_atomic` con `tax_mode` y FIFO acumulado en Staging):**
> - **HECHOS CONFIRMADOS (P0-01 — `20ca449`):**
>   - **Implementación y publicación completadas:** Commit exclusivo `20ca449c839e8926888c7ce5fb6b44f350f47b1e` (`fix(finance): align corporate payment tax and FIFO reporting`, 5 archivos) publicado en `origin/staging` y desplegado en Vercel Preview (`dpl_FS2QfBuWedbbWH8MCoWkbWJ61Uns`, `Ready`, `0` errores de build, `35/35` páginas).
>   - **Migración aplicada y reparada en Staging (`sfasatzcowqwrtgsbagh`):** `20261210000003_p0_01_register_company_payment_tax_mode.sql` (SHA-256: `09289AF827EAA9B694E55101A2E2ACF7623C295A19D9607E1723993716072FA7`), aplicada vía `DATABASE_URL` directo y registrada como `applied` mediante `supabase migration repair --status applied` (`73/73` migraciones totales, `RPC_MD5=bf404517c016d3dfd66a67308b8c9b0c` sin reejecución de SQL). Respaldo previo completo en `scratch/backups/staging_pre_p0_01_20261210.dump` (SHA-256: `E381E3002A79D85EFDA16B72C937813B29D3B246A99FAC513794235A1A8E174C`) + definición previa `staging_pre_p0_01_register_company_payment_atomic.sql` (SHA-256: `14C411F14A013355FBBE2BACC906EA1C9B413394008AF85D6AFFAC3BDA6FFD50`) y rollback exacto (`rollback/20261210000003_..._rollback.sql`, SHA-256: `D156D6FB2F6231D462DC072D46F190FDDF2DAE94801726823E668D80986B696A`).
>   - **QA financiero, concurrencia, idempotencia e invariancia 80/20 (Staging):**
>     - Escenarios controlados en `BEGIN; ... ROLLBACK;` (`SIN_FACTURA`, `IVA_13`, `EFECTIVA_14_94`, exclusión Cash/QR, parciales + nueva carrera post-parcial + sucesivo, `voided` + repago, idempotencia + `23505`, invariancia `driver_settlements`): `QA_EXIT=0`, `POST_ROLLBACK|3|1|0|0|0.00|0|0|0|0`.
>     - QA multi-sesión paralelo + liquidaciones sintéticas (`Promise.all`, 2 sesiones `113.00`): `applied=113.00`, `overpayment=113.00`, imputación FIFO exacta (`56.50` + `56.50`), idempotencia + `23505` OK, snapshot `driver_settlements` / `driver_settlement_items` idéntico (`final_net_balance=80.00`), limpieza FK completa y verificación `ZERO_CHECK|0|0|0|0|0|0|0|0|0|3|1|0|0` (`PHASE_B_EXIT=0`).
>   - **Pruebas locales P0-01 (`20ca449`):** `test_p0_01_company_payment_tax_mode.mjs` (`PG17_EXIT=0`, incluye 1/10/20/100 carreras y desempate UUID), `test_p0_01_dashboard_kpis_fifo.mjs` (`UNIT_EXIT=0`, incluye `buildCompanyIndicatorDetails()` por carrera y orden lexicográfico), `tsc --noEmit` (`TSC_EXIT=0`), `eslint` (`LINT_EXIT=0`, `5` warnings preexistentes), `next build` (`BUILD_EXIT=0`, `35/35`), `git diff --check` (`DIFF_CHECK_EXIT=0`), `apps/jat-demo` intacto.
>   - **Verificación Vercel Preview (`dpl_FS2QfBuWedbbWH8MCoWkbWJ61Uns`):** Alias Staging activo (`https://jatapp-git-staging-daniel-murichis-projects.vercel.app/`), conectado a Supabase Staging (`sfasatzcowqwrtgsbagh`), `0` solicitudes hacia Producción (`kttrzfwgccsukwkgogox`), `0` errores HTTP `500`, `0` errores JS (solo `404` en `/favicon.ico`).
> - **VALIDACIÓN VISUAL PENDIENTE (EXPRESAMENTE DOCUMENTADA):**
>   - La inspección visual de los indicadores financieros desde una sesión `ADMIN`/`SUPERADMIN` (p. ej. `/admin/companies/[id]/account` o `/reports`) **todavía está pendiente** (la sesión verificada en Chrome fue `CLIENT_USER / REQUESTER`, que no muestra saldos contables ni tuvo carreras registradas).
> - **PRÓXIMO PASO:**
>   - Revisión y autorización para implementar **P0-04 (`_compute_monthly_closing_cut`)** tras auditoría técnica, además de completar las correcciones P0 pendientes (`P0-02` `create_company_settlement_atomic`, `P0-03` `savePeriodClosing`, `P0-05` `void_company_payment_atomic`) y **Bloque 2 — API de Autenticación Móvil (`D-055`)**.
>
> **HISTORIAL PREVIO (`2026-12-10` — Cierre BLOQUE 1: Hardening de Identidad y Autorización `A1–A7` en Staging):**
> - **HECHOS CONFIRMADOS (BLOQUE 1 — `5affb3d`):**
>   - **Implementación y publicación completadas:** Commit `5affb3dbd12357aec20023330dab393df3a13105` (`feat(security): harden identity and authorization (block 1)`, 14 archivos) publicado en `origin/staging` y desplegado en Vercel Preview (`dpl_F5dYoCwN9qFR8tFzfWbfPZGckppA`, `Ready`).
>   - **Migración aplicada en Staging (`sfasatzcowqwrtgsbagh`):** `20261210000002_block1_identity_hardening.sql` (SHA-256: `16C18D97F3FA11E8DE9C58C2E8815D4E001222BCB6FBF7564F093A3F74AD1AB2`, `72/72` migraciones totales) + backup previo en scratch y rollback exacto (`20261210000002_block1_identity_hardening_rollback.sql`, SHA-256: `757AE83A175E1B0468D4F6DD46A2BB67E2A9DA0C556E7F5A7D0EE35E196380A6`).
>   - **Evidencias por tipo de prueba:**
>     - *HTTP real en Vercel Preview (`dpl_F5dYoCwN9qFR8tFzfWbfPZGckppA` -> `sfasatzcowqwrtgsbagh.supabase.co`):*
>       - `CLIENT_USER` (`admin@baneco.bo`): `GET /api/admin/settings` → `403`.
>       - `SUPERADMIN` (`murichi@gmail.com`): `GET /api/admin/settings` → `200`; `POST /api/admin/settings` (payload inválido inocuo) → `400` (supera guardia `403` sin mutar); `POST /api/companies/send-liquidation-email` y `send-statement-email` (UUID inexistente) → `404` (superan guardia sin enviar correos); `/admin/settings` y `/operations` → `200`, `0` errores JS.
>       - `CLIENT_USER / REQUESTER` (`solifarma1@farmacorp.bo`): `POST /api/companies/send-liquidation-email` → `403`; `POST /api/companies/send-statement-email` → `403`.
>     - *Integración DB Staging (`BEGIN; ... ROLLBACK;` en `sfasatzcowqwrtgsbagh`):* Primer intento falló con código `1` (`permission denied for table users` / `requester_company` NOT NULL en el bloque de prueba); segundo intento **`STAGING_QA_DB_FULL_PASS`**: `A1` (`DRIVER` `UPDATE` directo `0` filas, `set_driver_availability_atomic` `'offline'`/`'available'` ok, `'baja'` rechazado), `A2` (`DRIVER` `0` `pending`, Central `1` `pending` + `assign_ride_driver_atomic` ok), `A7` (los 5 roles internos `DRIVER`, `OPERATOR`, `SUPERVISOR`, `ADMIN`, `SUPERADMIN` rechazados sin mutar perfil ni invitación).
>     - *Integración PG17 local (`test_block1_identity_hardening_db.mjs`):* `TB1_DB_EXIT=0` (incluye concurrencia dual `assign->avail` & `avail->assign` con `0` deadlocks y rollback exacto `A7` verificado por `pg_get_functiondef`).
>     - *Unitaria/mock y Estática (`test_block1_identity_hardening_api.mjs`, `tsc`, `lint`, `build`, `diff --check`):* `TB1_API_EXIT=0` (`A4`, `A5` `0` fallbacks `user_metadata.role`, `A6` fail-closed `iat=null`/`503`), `TSC_EXIT=0`, `LINT_EXIT=0` (`5` warnings preexistentes), `BUILD_EXIT=0` (`35/35`).
> - **COBERTURA DE QA HTTP PENDIENTE (sin reabrir implementación):**
>   1. `DRIVER` rechazado (`403`) por HTTP real en `GET /api/admin/settings`.
>   2. `PRIMARY_ADMIN` autorizado por HTTP real en endpoints financieros (`send-liquidation-email` / `send-statement-email`, cuando exista prueba controlada).
>   3. Casos de sesión `A6` no cubiertos por HTTP real (`iat` nulo, token anterior a `token_valid_after`, error temporal BD `503` — validados hoy por prueba unitaria/estática).
> - **CHECKLIST DE ESTADO Y PROGRESO:**
>   - *Completado y verificado en Staging:* `BLOCK 4A-1`..`4A-5`, `BLOCK 4B-1`..`4B-4D`, `BLOCK 4E-1`..`4E-4`, `BLOQUE 1` (`A1–A7`, `5affb3d`).
>   - *Auditorías de referencia vigentes:* `PILOT READINESS AUDIT` (`NO-GO` preliminar hasta completar Android Driver + correcciones financieras P0) e `IDENTITY & AUTHORIZATION AUDIT` (`D-054`, `D-055`, `D-056`).
>   - *Pendiente de implementación:* **Bloque 2 — API de Autenticación Móvil (`D-055`)**, correcciones financieras P0 (`register_company_payment_atomic` con `tax_mode`, `create_company_settlement_atomic`, `void_company_payment_atomic`), FCM + Flutter `DRIVER` (`D-056`).
>   - *Bloqueado por dependencias:* promoción a Producción (`.temp/project-ref` apunta a `kttrzfwgccsukwkgogox`, prohibido `supabase db push` sin autorización expresa).
> - **PRÓXIMO PASO RECOMENDADO:**
>   - Iniciar **Bloque 2 — Diseño/Implementación de API de Autenticación Móvil (`POST /api/auth/mobile/login` + `force-password-change` Bearer)** conforme a `D-055` (o ejecutar antes las correcciones financieras P0 si se priorizan sobre móvil).
>
> **HISTORIAL PREVIO (`2026-12-10` — Cierre BLOCK 4E):**
> - **HECHOS CONFIRMADOS (BLOCK 4E):**
>   - **Implementación completada y publicada:** Commit `3892d862399ff8190625cf6f95fb59d5e6056e3f` (`feat(company): complete corporate user management block 4E`, 14 archivos) publicado en `origin/staging` y desplegado en Vercel Preview (`dpl_Erweuvv9QrPh5uGa1LTQCnxNnrxZ`, `Ready`).
>   - **Alcance implementado (`4E-1`, `4E-2`, `4E-3`):** edición de `REQUESTER` por `PRIMARY_ADMIN` (nombre y teléfono editables, correo solo lectura, asignación múltiple de sucursales activas preservando historial de revocaciones, activación/desactivación aislada), invitaciones con `invited_full_name` e `invited_phone` opcionales (TTL `72h`), etiquetas centralizadas en español (`lib/i18n/corporate-labels.ts`), restricciones de administración para `REQUESTER` y aislamiento multitenant.
>   - **Base de datos Staging (`sfasatzcowqwrtgsbagh`):** Migración `20261210000001_block4e_1_corporate_users_management.sql` (SHA-256: `480B1801F680EBD75356F69C74DDE483F4DED31FF931FC5EBA414B6241C3793E`) + rollback local aplicada y registrada en `supabase_migrations.schema_migrations`. RPC nuevo `update_company_requester_atomic(uuid,text,text,uuid[],boolean,text)` y RPCs extendidos `get_company_users_and_invitations_atomic()`, `create_company_invitation_atomic(text,text,uuid[],text,text)` y `accept_company_invitation_atomic(text)` verificados (`SECURITY DEFINER`, `search_path` fijo, `EXECUTE` solo `authenticated`). Políticas RLS sin modificaciones (`13` políticas intactas).
>   - **Validación técnica (`3892d86`):** `test_block4e_1_corporate_users_db.mjs` (`12/12 PASS` PG17 + rollback), `test_block4e_2_corporate_users_api.mjs` (`PASS`), `test_block4e_3_corporate_users_ui.mjs` (`PASS`), `pnpm exec tsc --noEmit` (`0` errores), `pnpm lint` (`0` errores, `5` warnings preexistentes fuera del portal), `pnpm build` (`PASS`, `35/35` páginas), `git diff --check` (`PASS`), Staging RPC E2E (`STAGING_RPC_E2E_PASS`), `apps/jat-demo` sin modificaciones.
>   - **QA visual final en Vercel Preview (`dpl_Erweuvv9QrPh5uGa1LTQCnxNnrxZ`):**
>     - `admin@farmacorp.bo` (`PRIMARY_ADMIN`): `PASS` (listado, invitación sin envío, edición, desactivación/reactivación y restauración exacta de datos iniciales).
>     - `solifarma1@farmacorp.bo` (`REQUESTER`): `PASS` (`7/7` pruebas: menú restringido, redirección server-side desde `/company/users`, `/company/tickets` y `/company/reports` hacia `/company/account`, historial aislado, formulario de nueva carrera).
>     - `admin@baneco.bo` (`PRIMARY_ADMIN`): `PASS` (aislamiento total frente a Farmacorp, listado/edición/invitación exclusivos de Baneco).
>     - `0` defectos funcionales, `0` defectos de permisos/aislamiento, `0` errores HTTP `4xx`/`5xx` inesperados, `0` errores JS; invitaciones reales no enviadas; Producción no consultada ni modificada.
>   - **Observaciones visuales pendientes (deuda independiente, sin reabrir BLOCK 4E):**
>     1. `/company/account`: muestra valores técnicos crudos como `ACTIVE`, `IVA_13` y `SIN_FACTURA`.
>     2. `/company/rides/new`: numeración de secciones salta del `3` al `5`.
> - **CHECKLIST DE ESTADO Y PROGRESO:**
>   - *Completado y verificado en Staging:* `BLOCK 4A-1`..`4A-5` (`D-052`), `BLOCK 4B-1`..`4B-4D` (`b047457`), `BLOCK 4E-1`..`4E-4` (`3892d86`).
>   - *Bloqueado por dependencias:* promoción a Producción (`.temp/project-ref` apunta a `kttrzfwgccsukwkgogox`, prohibido `supabase db push` sin autorización expresa y auditoría previa).
>   - *Fuera de alcance / no planificado:* modificación o eliminación de `apps/jat-demo` (`D-030`).
> - **PRÓXIMO FRENTE DE TRABAJO (SOLO AUDITORÍA INICIAL):**
>   - **JATapp — Mapas, geocodificación y cálculo de carreras.**
>   - El siguiente chat debe comenzar con una **auditoría técnica de solo lectura** del estado actual (sin modificar código, crear migraciones ni realizar escrituras remotas):
>     - Identificar lógica de cálculo de tarifas existente, `company_destinations`, tarifas por empresa y herencia matriz/sucursales.
>     - Identificar APIs, RPCs y servicios existentes, e integraciones actuales de mapas o geocodificación.
>     - Evaluar proveedores y costos para Santa Cruz, Bolivia.
>     - Mantener la cotización manual de Central como alternativa cuando no se pueda calcular ruta o tarifa.
>     - Diseñar una lógica de cálculo centralizada y reutilizable por la web y la futura aplicación Flutter.
>     - Confirmar vigencia y estado de implementación de la fórmula de referencia documentada `MAX(8, 8 + MAX(0, distance_km - 2) * 0.40)` en decisiones y código antes de proponer cambios.
>
> **HISTORIAL PREVIO (`2026-12-10` — Cierre BLOCK 4B-4D + `b047457`):**
> - `BLOCK 4B` (`4B-1`, `4B-1.1`, `4B-2`, `4B-3`) completado al **100% en Staging** (`20261209000005`, `ec08656`, `b047457`, `dpl_A6PwKyTzSPQUDGsYPBy2rj17buqn`).
> - QA E2E Chrome `3/3` perfiles (`4B-4D`) + verificación post-push `b047457` (`8/8 PASS` en `GET /api/company/rides`).
> - **HECHOS CONFIRMADOS:**
>   - `BLOCK 4B` (`4B-1`, `4B-1.1`, `4B-2`, `4B-3`) completado al **100% en Staging** (`20261209000005_block4b_1_rides_history_indexes.sql` aplicada y verificada en `sfasatzcowqwrtgsbagh`; commit inicial `ec086565e704baa345fa40a41db197e29dddeb1a`).
>   - **QA E2E en Chrome Staging (`4B-4D`, solo lectura):**
>     - `PRIMARY_ADMIN` Baneco (`admin@baneco.bo`): `6 PASS`, `1 NO_DATA` (`/company/rides/[id]/ticket`, sin carreras de Baneco en Staging; no es fallo), sin errores funcionales inesperados.
>     - `PRIMARY_ADMIN` Farmacorp (`admin@farmacorp.bo`): `7 PASS` (`TK-2612-000001` validada, comprobante digital e impresión `@media print` verificados, aislamiento multitenant confirmado).
>     - `REQUESTER` Farmacorp (`solifarma1@farmacorp.bo`): `8 PASS` (menú restringido, historial aislado sin `TK-2612-000001`, `/company/users`, `/company/tickets` y `/company/reports` redirigen a `/company/account`, HTTP `404` en `/company/rides/e102160b-cbf3-4f5b-981c-4e725e80ec80/ticket`).
>   - **Corrección `Corporate Ride Projections` (100% validada en Preview):**
>     - Commit `b047457e02cb881a7ef99d11b2a20ba0942e3140` (`fix(company): restrict corporate ride data projections`) publicado en `origin/staging` y desplegado en Vercel Preview (`dpl_A6PwKyTzSPQUDGsYPBy2rj17buqn`, `Ready`).
>     - Se reemplazó `select('*')` por `CORPORATE_RIDE_PUBLIC_COLUMNS` / `CORPORATE_RIDE_SELECT` (`27` columnas explícitas) y `CorporateRideProjection` en `getCompanyRides()`, `getCorporateRideDigitalTicket()` y `createCorporateRide()`, preservando `Ride` y sin modificar RLS ni crear migraciones.
>     - Verificación post-push en `https://jatapp-git-staging-daniel-murichis-projects.vercel.app/` (`admin@farmacorp.bo`, `8 PASS`): `GET /api/company/rides` (`HTTP 200`) devuelve exactamente las `27` columnas + `driver`, `corporate_ticket` y `operational_unit_type`, con ausencia comprobada de `settlement_id`, `is_settled`, `fare_confirmed_by`, `fare_confirmed_at`, `effective_tax_mode`, `created_by` y `cancelled_by`; `TK-2612-000001`, filtros, búsqueda y comprobante digital (`HTTP 200`) operando con `0` errores JS y `0` errores HTTP inesperados.
>   - **Estado Git:** `DECISIONS.md` quedó fuera del commit, no se crearon decisiones `D-0xx`, `apps/jat-demo` intacta y cambios ajenos preexistentes sin incorporar.
> - **EVIDENCIA LOCAL (`b047457`):**
>   - `test_block4b_1_rides_filters_and_isolation.mjs`: `PASS`
>   - `test_block4b_2_corporate_ride_ticket.mjs`: `PASS`
>   - `test_block4b_3_requester_restrictions.mjs`: `PASS`
>   - `pnpm exec tsc --noEmit` (`0` errores), `pnpm lint` (`0` errores, `5` warnings preexistentes), `pnpm build` (`35/35` páginas), `git diff --check` (`PASS`).
> - **CHECKLIST DE ESTADO Y PROGRESO:**
>   - *Completado y verificado:* `BLOCK 4A-1`..`4A-5` (`D-052`), `BLOCK 4B-1`..`4B-4D` (100% Staging) y corrección `Corporate Ride Projections` (`b047457`, 100% Preview).
>   - *Implementado pendiente de validación:* `Block 1` (`e795b21`) y `Block 2` (`da00f1d`) validados localmente (su estado en Producción sigue sin aplicar).
>   - *Pendiente de implementación:* brechas funcionales en `/company/users` (edición, activación/desactivación, gestión de sucursales), módulo financiero/reportes detallados, motor geográfico/tarifario y asignación automática.
>   - *Bloqueado por dependencias:* promoción a Producción (pendiente de auditoría previa y autorización expresa; `.temp/project-ref` apunta a `kttrzfwgccsukwkgogox`, prohibido `supabase db push`).
>   - *Fuera de alcance / no planificado:* modificación o eliminación de `apps/jat-demo` (`D-030`).
> - **PRÓXIMA FASE PROPUESTA (sin autorización de despliegue):**
>   - **BLOCK 5 — AUDITORÍA DE PREPARACIÓN PARA PRODUCCIÓN** (solo lectura inicial: inventario de módulos, comparación Staging vs Producción, migraciones, RLS/permisos, variables/secretos, dependencias externas, Vercel, backup/rollback, smoke tests y criterios de publicación).
>
> *(Los puntos numerados abajo conservan íntegramente el registro cronológico histórico de sesiones anteriores).*

1. **Bloque `D-040` / `D-041` + `SEC-INV-01..04` + `DEF-QA-02` (`VERIFIED` en Staging y Vercel Preview):**
   - Migraciones aplicadas en Staging (`sfasatzcowqwrtgsbagh`): `20261202000001`, `20261202000002`, `20261203000001` (`DEF-QA-02`).
   - Deployment Vercel Preview `d5ae4aa`: `success` (`2026-12-04T19:53:17Z`).
   - **QA-01** (`apps/jat-app/scripts/test_qa01_admin_create_route.mjs`): prueba aislada sobre handler real `POST /api/admin/users` + `lib/rbac/user-management.ts` → `ADMIN -> ADMIN` (`403` PASS), `ADMIN -> SUPERADMIN` (`403` PASS), `createUserCalls = 0`, `fromCalls = 0`, sin red ni BD.
   - **QA-02** (`CREATED`, `audit_seq = 5`, `Antonio Rios` `SUPERVISOR`) y **QA-03** (`ROLE_CHANGED`, `audit_seq = 6`, `Maite Campos` `ADMIN -> SUPERVISOR`).
2. **Investigación Custom Access Token Hook (`B2–B7`):**
   - Completada en Staging (`_tmp_custom_access_token_hook_probe` restaurado a `v5.1`, objetos `_tmp_*` conservados).
   - Revisión en `AIProjectMemory/SESSION_REVOCATION_ARCHITECTURE_REVIEW.md` y `AIProjectMemory/D042_D045_APPROVAL_REVIEW.md` (`D-042`–`D-045` aún `PENDIENTE`).
3. **Formalización Arquitectónica Corporativa (`BRAIN_FORMALIZATION` `2026-12-06`):**
   - Formalizadas en `AIProjectMemory/DECISIONS.md`: `D-018` (`Parcial`), `D-033` (híbrida), `D-038` (confinamiento `LEGACY_SHARED`), `D-039` (aislamiento `REQUESTER` + Variante 5a + `corporate_tickets`), `D-046` (`/company/account` y `/company/users` sin `/company/admin`), `D-047` (`PRIMARY_ADMIN`) y `D-048` (exclusividad financiera).
   - Permanecen como **propuestas pendientes de aprobación formal** en `AIProjectMemory/ARCHITECTURAL_PROPOSALS.md`: Motor Geográfico/Tarifario y Motor de Asignación Automática.
   - Bloqueo de seguridad prioritario registrado en `AIProjectMemory/SECURITY_INVENTORY.md` §7.
4. **Implementación Local y Validación `BLOCK 3` / `3.6` / `3.7` / `3.10` / `3.10.1` (`2026-12-06`, solo local; Staging/Producción intactos):**
   - **`BLOCK 3`:** Resolución server-side de alias (`lib/services/corporate-identity.ts`), login SSR (`POST /api/auth/login`), eliminación de normalización client-side (`lib/services/auth.ts`), gestión de credenciales híbrida (`credentials/route.ts`).
   - **`BLOCK 3.6`:** Hardening `M-02` (`SQLSTATE 23505 -> 409`), `M-03` (anti-enumeración `401` en login público manteniendo `409` en gestión admin), `M-04` (modal habilitado sin NIT), interfaz `M-01` (`lib/security/login-rate-limiter.ts`), y prueba **real** de concurrencia/rollback en PostgreSQL 16 local (`PASS`).
   - **`BLOCK 3.7`:** Integración HTTP **real** local (Next.js + GoTrue `v2.197.0` + PostgREST `v12.2.3` + PostgreSQL 16): cookies SSR reales, login dual NIT/correo hacia mismo `profile_id`, fallback técnico → correo real conservando `auth.users.id`, `LEGACY_SYNTHETIC`, anti-enumeración, revocación por `token_valid_after`, `is_active = false` y logout GoTrue (`PASS`).
   - **`BLOCK 3.10` (M-01 Local):** Implementada arquitectura híbrida L1 In-Memory + L2 PostgreSQL (`LOGGED` `public.auth_login_rate_limits` + 3 RPCs atómicas en `20261206000001_auth_login_rate_limits.sql` + rollback) con Circuit Breaker local por instancia (`503` ante fallo sostenido L2). Verificado en PostgreSQL 16 real (concurrencia paralela 20x = `10` permitidas / `10` bloqueadas, rollback limpio), `test_block3_10_rate_limiting.mjs` (`PASS`), `test_block3_identity_and_login.mjs` (`13/13 PASS`), `test_block3_cp1_profile_login_aliases.mjs` (`PASS`), `tsc --noEmit` (`PASS`), `npm run lint` (`0` errores) y `npm run build` (`PASS`).
   - **`BLOCK 3.10.1` (Integración HTTP Real M-01):** Validado flujo completo `Next.js dev → POST /api/auth/login → HybridPostgresLoginRateLimiter → PostgREST → PostgreSQL 16` + GoTrue en entorno Docker aislado (`ALL_BLOCK3_10_1_HTTP_INTEGRATION_TESTS: PASS`: flujo normal, límites `ip`/`ip_id`/`id`, backoff progresivo, recuperación tras ventana, limpieza selectiva de `ip_id`, timeout L2 + caída real de PostgREST → `503` + recuperación automática, anti-spoofing `X-Forwarded-For`, rechazo `anon`/`authenticated`, compatibilidad `BLOCK 3`). Prueba adicional de independencia entre dos instancias de `HybridPostgresLoginRateLimiter` (`TWO_INSTANCE_INDEPENDENCE_TEST: PASS`).
   - **[HISTÓRICO — SUPERADO por `BLOCK 3.14` / `BLOCK 3.20.2`] Limitaciones registradas (`BLOCK 3.11`):** La integración HTTP real usó `next dev` (no `next start`, porque `next build` inlina `NEXT_PUBLIC_SUPABASE_URL` de `.env.local`); `next dev` modificó localmente `apps/jat-app/next-env.d.ts` y `apps/jat-app/tsconfig.json` (pendientes de restauración antes de commit). `M-01` está validado localmente, **NO verificado en Staging ni Producción**.
   - **`BLOCK 3.14` (Controlled Cleanup & Local Validation — COMPLETADO):** Restaurados únicamente `apps/jat-app/next-env.d.ts` y `apps/jat-app/tsconfig.json` a `HEAD` (`d5ae4aa`), eliminando los artefactos de `next dev` (`./.next/dev/types/*` y `.next/dev/dev/types/**/*.ts`). Validado completamente con `pnpm exec next typegen` (`PASS`, sin re-ensuciar archivos), `pnpm exec tsc --noEmit` (`PASS`), `pnpm run lint` (`0` errores, `5` warnings preexistentes), `test_block3_cp1_profile_login_aliases.mjs` (`PASS`), `test_block3_identity_and_login.mjs` (`13/13 PASS`), `test_block3_10_rate_limiting.mjs` (`PASS`) y `pnpm run build` (`PASS`, `31/31` páginas, `.env.local` verificado con URL activa de Staging y `kttrzfwgccsukwkgogox` bloqueado por `env-guard`).
   - **[HISTÓRICO — SUPERADO por `BLOCK 3.20.2`] Pendientes para `BLOCK 3.15`:** (1) separación en commits limpios (`BLOCK 3–3.10.1`, `CP2D QA tooling`, `AIProjectMemory/`); (2) consulta de solo lectura autorizada en Supabase Staging (`schema_migrations`, `to_regclass`, duplicados NIT) para definir Escenario A vs B antes de aplicar `20261206000001`.

---

## 2. Bloqueo Crítico de Seguridad

- **Aislamiento de carreras por solicitante (`REQUESTER`):** El portal de solicitantes (`/company/users`) **NO debe habilitarse** antes de corregir el aislamiento de datos (`D-039` + `company_users` sub-roles + `GET /api/company/rides` / `getCompanyRides` que hoy usa `service_role` + `rides_select_policy`). **La separación por empresa no sustituye el aislamiento por solicitante.**

---

## 3. Siguiente Etapa Acordada (Implementación / Despliegue Prohibido Hasta Autorización Independiente)

> **NOTA HISTÓRICA (sección de `BLOCK 3.10` / `3.10.1`):** La mención original abajo de que `BLOCK 4A` estaba "sin iniciar" refleja el estado previo a la sesión de `BLOCK 4A`. **`BLOCK 4A-1` ya fue aplicada en Staging (`20261209000001`), `BLOCK 4A-2` cuenta con diseño `V20`, y `LAB-01` quedó cerrado formalmente en `LAB-01.27` (`APROBADO CON OBSERVACIONES`; ver sección final); `BLOCK 4B` permanece sin iniciar.** *(Historial preservado).*

1. **M-01 (`BLOCK 3.10` / `3.10.1`) validado localmente; pendiente validación controlada en Staging** tras autorización expresa para aplicar migraciones (`20261125000001..03`, `20261206000001`) y desplegar en rama `staging` / Vercel Preview.
2. **Preparar validación controlada en Staging**, con autorización independiente (considerando las 3 empresas con >1 `company_users` detectadas en `BLOCK3_PRECHECK` que devolverán `409 CONFLICT` hasta conciliación).
3. **Evaluar posteriormente `BLOCK 4A`** (membresías multi-sucursal, aislamiento `REQUESTER` y seguridad RLS/tickets) y luego **`BLOCK 4B`** (portales corporativos, invitaciones y navegación).
4. **Etapas posteriores pendientes de aprobación/autorización:** Motor geográfico/tarifario (`D-011`, `D-013`, `D-021`–`D-024`, previa decisión `D-031`), integración Kanban, motor de asignación automática (`SUPERADMIN` 2 switches) y QA integral E2E.

---

## 4. Otros Pendientes Vigentes

1. **Decisiones `D-042` a `D-045` (`PENDIENTE` de aprobación humana):** revocación definitiva de `refresh_token` (`D042_D045_APPROVAL_REVIEW.md`).
2. **Decisiones históricas pendientes:** `D-017`, `D-019` (`Ticket` en rutas sin tarifario fijo), `D-031` (proveedores geográficos), `D-032` (auto-asignación favoritos post-cotización manual). *(Nota: `D-018` quedó formalizada el `2026-12-06`).*
3. **Defecto menor `DEF-QA-01`:** `GET /api/admin/permissions` sin `profile_id` devuelve `400` antes de `403`.
4. **Mantenimiento de workspace y fixtures:** decidir limpieza de los 7 fixtures `@qa-fixture.motojat.local` en Staging y archivos locales de tooling QA aún sin commit.

---

## BLOCK 3.15A — SUPABASE STAGING READ-ONLY VERIFICATION

- **Fecha y hora de consulta:** `2026-12-06T15:56:00-04:00`
- **Project ref verificado:** `sfasatzcowqwrtgsbagh` (vía `DATABASE_URL` de `.env.staging`, sesión `default_transaction_read_only=on`; Producción `kttrzfwgccsukwkgogox` no tocada).
- **Historial real de migraciones (`supabase_migrations.schema_migrations >= '20261124000000'`):**
  - `20261124000001` (`save_admin_system_settings_atomic`) — **APLICADA**
  - `20261124000002` (`global_closing_fase_c1`) — **APLICADA**
  - `20261125000001` (`corporate_hierarchy_and_identity`) — **APLICADA**
  - `20261125000002` (`canonical_contracts_and_tariffs_resolution`) — **APLICADA**
  - `20261125000003` (`profile_login_aliases`) — **APLICADA**
  - `20261202000001` (`rbac_users_lifecycle_hardening`) — **APLICADA**
  - `20261202000002` (`sec_inv_03_rls_and_jwt_cutoff_hardening`) — **APLICADA**
  - `20261203000001` (`fix_get_driver_display_names_return_type`) — **APLICADA**
  - `20261206000001` (`auth_login_rate_limits`) — **NO APLICADA**
- **Existencia de objetos:**
  - Existen `public.companies` (con columnas de jerarquía), `public.company_users` (`id, company_id, profile_id, created_at` — sin `is_active`), `public.profiles` (`is_active`, `token_valid_after`, `must_change_password`), `public.profile_login_aliases` (`3` filas `NIT`), `normalize_company_nit(text)`, `set_company_parent_atomic`, `resolve_effective_company_contract`, `resolve_effective_corporate_fare`, `update_ride_status_atomic`, `normalize_profile_login_alias` y triggers asociados.
  - No existe `public.auth_login_rate_limits` ni sus 3 RPCs (`BLOCK 3.10`).
- **NIT duplicados:** `0` filas (sin duplicados normalizados).
- **Empresas multiusuario (`public.company_users`):** `3` empresas con `>1` usuario (`9c7072ec-d6da-45fb-9da0-70bc07373a7a`: `3`, `960337ac-6730-4833-8cac-5013596470d9`: `3`, `f0ed91c3-5580-43ff-ab24-0d7123556b1e`: `2`).
- **Inconsistencias / hallazgos:**
  - `ENVIRONMENTS.md` y `ROADMAP.md` estaban desactualizados respecto a `20261125000001`–`03` (que **sí** están aplicadas en Staging).
  - `apps/jat-app/supabase/.temp/project-ref` local apunta a `kttrzfwgccsukwkgogox` (Producción): **riesgo crítico** si se ejecutara `supabase db push` sin verificar/re-vincular.
- **Escenario:** **ESCENARIO A** (las tres `20261125*` ya están aplicadas y consistentes).
- **Recomendación técnica y pendientes para `BLOCK 3.15B`:**
  - Aplicar únicamente `20261206000001_auth_login_rate_limits.sql` en Staging (`sfasatzcowqwrtgsbagh`) tras autorización expresa, evitando usar `supabase` CLI vinculado a `.temp/project-ref` de Producción; conciliar/decidir manejo de las `3` empresas multiusuario (`409`); preparar commits aislados y despliegue en Vercel Preview.

---

## BLOCK 3.15B — MIGRATION REVIEW & DEPLOYMENT PREPARATION

- **Resultado de auditoría:** **APROBADO CON OBSERVACIONES** (migración `20261206000001_auth_login_rate_limits.sql` y rollback listos técnicamente; despliegue sujeto a autorización expresa y procedimiento seguro sin Supabase CLI).
- **Auditoría SQL, RLS, Privilegios y RPCs:**
  - Tabla `LOGGED` `public.auth_login_rate_limits` (`bucket_key PK`, `scope CHECK ('ip','ip_id','id')`, índice `idx_auth_login_rate_limits_expires_at`, limpieza oportunista `LIMIT 100` sobre expirados).
  - RLS habilitado con política exclusiva `auth_login_rate_limits_service_role_all` para `service_role`; `REVOKE ALL` para `PUBLIC, anon, authenticated` en tabla y las 3 RPCs `SECURITY DEFINER` (`SET search_path = public, pg_temp`, nombres cualificados `public.auth_login_rate_limits`, sin SQL dinámico).
  - Atomicidad garantizada mediante `INSERT ... ON CONFLICT (bucket_key) DO UPDATE`.
- **Compatibilidad TypeScript / SQL (`login-rate-limiter.ts` + `route.ts`):**
  - Coinciden `ip=30`, `ip_id=10`, `windowMs=60000`, `failureWindowMs=900000`, backoff `ip_id` (`8->60s`, `12->300s`, `16->900s`), `id` global (`20->60s`, `30->300s`), `l2TimeoutMs=1500`, Circuit Breaker (`5` fallos/`60s`, abierto `30s`, `503` + `Retry-After`), L1 estricto (`5` IP, `3` IP+ID) y limpieza selectiva de `ip_id` tras login exitoso.
  - **Observación menor (BAJO):** umbrales `12` y `16` están fijos en SQL mientras `p_ip_id_threshold` (`8`) es parametrizable.
- **Rollback (`20261206000001_auth_login_rate_limits_rollback.sql`):** Completo y en orden seguro (`DROP FUNCTION` x3 → `DROP POLICY` → `DROP INDEX` → `DROP TABLE`). Si se ejecuta con datos activos, elimina contadores históricos de rate limit sin afectar otras tablas.
- **Estado Staging (`sfasatzcowqwrtgsbagh`, PostgreSQL `17.12`) y riesgo `project-ref`:**
  - Roles `anon`, `authenticated`, `service_role` (`rolbypassrls = t`), `authenticator`, `postgres` verificados; `auth_login_rate_limits` y las 3 RPCs aún no existen.
  - **Hallazgo CRÍTICO de operación:** `apps/jat-app/supabase/.temp/project-ref` apunta a Producción (`kttrzfwgccsukwkgogox`). Prohibido usar `supabase db push` mientras exista ese vínculo; aplicar exclusivamente vía `psql` con `DATABASE_URL` de `.env.staging` verificado + registro en `supabase_migrations.schema_migrations` (solo tras autorización).
- **Empresas multiusuario (`3` empresas en `company_users`):**
  - Las `3` (`960337ac...`: 3, `9c7072ec...`: 3, `f0ed91c3...`: 2) tienen `CLIENT_USER` y `is_active = TRUE` en `profiles`, y cada una ya posee `1` alias activo en `profile_login_aliases` (`active_alias_count = 1`), por lo que `/api/auth/login` por NIT resuelve vía `alias_nit`, mientras gestión administrativa puede devolver `409` si intenta auto-gestionar credenciales con múltiples candidatos (`D-035`). La migración `20261206000001` no altera este comportamiento.
- **Matriz de pruebas e inventario Git:** Preparados para ejecución futura tras autorización; commits deben separar `BLOCK 3–3.10.1`, `AIProjectMemory/` y `CP2D QA tooling`.

---

## BLOCK 3.15C — FINAL SQL CORRECTNESS & MIGRATION SAFETY AUDIT

- **Verificación `DELETE LIMIT`:** La migración **no** usa `DELETE ... LIMIT 100` directo; implementa subconsulta válida PostgreSQL 17 (`WHERE bucket_key IN (SELECT bucket_key FROM public.auth_login_rate_limits WHERE expires_at < v_now LIMIT 100)`). Validada transaccionalmente en **PostgreSQL 17** (`PG17_TX_AND_CLEANUP_PASS`: borra 100 de 120 expiradas y preserva bloqueos activos).
  - **Hallazgo MEDIO (race teórico bajo `READ COMMITTED`):** Si una transacción concurrente refresca `expires_at` de una fila ya expirada justo entre la subconsulta y el `DELETE` externo, el `DELETE` externo no re-evalúa `AND expires_at < v_now` ni usa `FOR UPDATE SKIP LOCKED`. No bloquea Staging, pero se deja documentada la mejora opcional (`AND expires_at < v_now` / `FOR UPDATE SKIP LOCKED`).
- **`SECURITY DEFINER` y `search_path`:** En Staging (`nspacl` de `public`), solo `pg_database_owner` tiene `CREATE`; `anon` y `authenticated` solo tienen `USAGE` y no pueden invocar las 3 RPCs. `SET search_path = public, pg_temp` (con `pg_temp` al final y tablas cualificadas `public.auth_login_rate_limits`) es seguro en este contexto; mejora opcional futura (`BAJO`): `SET search_path = pg_catalog, public` o `''` con cualificación explícita.
- **Historial `supabase_migrations.schema_migrations`:** Columnas reales en Staging: `version text NOT NULL`, `statements text[]`, `name text`. Como `apps/jat-app/supabase/.temp/project-ref` apunta a Producción (`kttrzfwgccsukwkgogox`), no usar Supabase CLI; al autorizarse `BLOCK 3.16`, ejecutar la migración en transacción única (`BEGIN; ... INSERT INTO supabase_migrations.schema_migrations(version, name) VALUES ('20261206000001', 'auth_login_rate_limits') ON CONFLICT (version) DO NOTHING; COMMIT;`) vía `psql` directo a `DATABASE_URL` de `.env.staging`.
- **Rollback y transacciones:** Tanto la migración como el rollback son 100% transaccionales (`BEGIN; ... COMMIT;` verificado en PG17, `PG17_ROLLBACK_EXIT=0`).
- **Recomendación:** **LISTO PARA AUTORIZACIÓN DE APLICACIÓN EN STAGING** (`20261206000001_auth_login_rate_limits.sql` únicamente vía `psql` a `sfasatzcowqwrtgsbagh`).

---

## BLOCK 3.15D — FINAL HARDENING BEFORE STAGING AUTHORIZATION

- **Correcciones implementadas en `20261206000001_auth_login_rate_limits.sql`:**
  1. Limpieza oportunista en `check_login_rate_limit_atomic` endurecida con `ORDER BY expires_at ASC LIMIT 100 FOR UPDATE SKIP LOCKED` y `AND expires_at < v_now` en el `DELETE` exterior.
  2. `SET search_path = pg_catalog, public` en las 3 RPCs `SECURITY DEFINER`.
- **Evidencia de pruebas PostgreSQL 17 (`postgres:17-alpine` aislado, desechado):**
  - Migración y rollback ejecutados transaccionalmente (`BEGIN; ... COMMIT;`), `PG17_RESIDUAL_OBJECTS: tables=0 functions=0`.
  - `PG17_HARDENED_SCHEMA_AND_CLEANUP_PASS`: `search_path=pg_catalog, public` verificado en las 3 RPCs, ACLs efectivos (`anon`/`authenticated` denegados, `service_role` habilitado), limpieza limitada a 100 filas preservando bloqueos activos.
  - `PG17_CONCURRENCY_PASS`: 20 llamadas paralelas sobre misma cubeta (`10` permitidas, `10` bloqueadas, `attempts = 20`).
- **Verificación READ-ONLY de `supabase_migrations.schema_migrations` en Staging (`sfasatzcowqwrtgsbagh`):**
  - `schema_migrations_pkey` (`PRIMARY KEY (version)`, `UNIQUE INDEX` sobre `version`): `ON CONFLICT (version)` es 100% válido.
  - Registro `20261206000001`: `0 rows` (no aplicada). **Confirmado explícitamente que Staging NO fue modificado.**
- **Pendiente para `BLOCK 3.16`:** Autorización expresa del usuario para aplicar `20261206000001_auth_login_rate_limits.sql` vía `psql` a `sfasatzcowqwrtgsbagh` (sin usar Supabase CLI) y preparar commits/despliegue Preview.

---

## BLOCK 3.16 — CONTROLLED STAGING MIGRATION (COMPLETADA)

- **Migración aplicada en Supabase Staging (`sfasatzcowqwrtgsbagh`):** `20261206000001_auth_login_rate_limits.sql` ejecutada dentro de transacción única `BEGIN; ... COMMIT;` vía `psql` directo usando `.env.staging` (`STAGING_MIGRATION_EXIT=0`, `SCHEMA_MIGRATIONS_INSERT_OK: rows=1`).
- **Evidencia de identidad y recuperación previa:** `db=postgres`, `PostgreSQL 17.12`, `wal_level=logical`, `pg_stat_archiver` (`archived_count=769`, `failed_count=0`).
- **Verificación posterior (`POST_VERIFY_EXIT=0`):**
  - Tabla `public.auth_login_rate_limits` (`LOGGED`, `relrowsecurity=t`), índices `auth_login_rate_limits_pkey` e `idx_auth_login_rate_limits_expires_at`, política `auth_login_rate_limits_service_role_all` (`{service_role}`).
  - Las 3 RPCs (`check_login_rate_limit_atomic`, `record_login_failure_atomic`, `clear_login_failure_atomic`) con `SECURITY DEFINER` y `search_path=pg_catalog, public`.
  - Privilegios efectivos: `anon` y `authenticated` = `false` en tabla y 3 RPCs; `service_role` = `true`.
  - Registro `20261206000001 | auth_login_rate_limits` confirmado en `supabase_migrations.schema_migrations`.
  - Prueba funcional controlada (`STAGING_RPC_SMOKE_TEST_PASS`) ejecutada en Staging dentro de `BEGIN; ... ROLLBACK;` (`rows_after_rollback = 0`).
- **Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo`:** Intactos.
- **Pendiente:** Preparar commits aislados en `staging`, despliegue en Vercel Preview y smoke tests HTTP/E2E en Staging tras autorización expresa.

---

## BLOCK 3.17 — STAGING LOGIN & DISTRIBUTED RATE LIMITING INTEGRATION

- **Estado:** Integración real ejecutada entre **2 instancias locales `next start` (`127.0.0.1:3015` y `3016`, build de producción)** → `POST /api/auth/login` → `HybridPostgresLoginRateLimiter` → **PostgREST Staging (`https://sfasatzcowqwrtgsbagh.supabase.co`)** → **PostgreSQL `17.12` Staging**. *(Vercel Preview `https://jatapp-git-staging-daniel-murichis-projects.vercel.app` sigue en `d5ae4aa`, `GET /api/auth/login -> 302`, sin push de `BLOCK 3–3.10.1` aún).*
- **Resultados `PASS` en Staging real (identificadores sintéticos `b317-*`):**
  - Disponibilidad PostgREST (`200` `service_role`, `401` `anon`) y visibilidad OpenAPI de las 3 RPCs confirmadas.
  - `STAGING_A_B_BACKOFF_AND_PERSISTENCE`: `8` fallos (`401` anti-enumeración) alternando instancias A/B → fila Staging `8|true` (`blocked_until IS NOT NULL`) → 9.º intento HTTP `429` con `Retry-After`.
  - `STAGING_IP_LIMIT_30`: `30` intentos alternando A/B → 31.º intento `429`.
  - `STAGING_GLOBAL_ID_LIMIT_20`: `20` fallos desde `20` IPs distintas alternando A/B → IP 21 `429`.
  - `STAGING_HEADER_ANTI_SPOOFING`: `X-Forwarded-For` rotado no evade `x-real-ip` (`429`).
  - `STAGING_CONCURRENT_A_B`: `12` solicitudes paralelas entre A/B → `10` `401`, `2` `429`.
  - Limpieza sintética verificada: `PRECHECK 0/115` → `deleted=111, remaining=0` en `public.auth_login_rate_limits`.
- **Resultados `PASS` locales (validación técnica y resiliencia):**
  - `test_block3_cp1_profile_login_aliases.mjs` (`PASS`), `test_block3_identity_and_login.mjs` (`13/13 PASS`), `test_block3_10_rate_limiting.mjs` (`PASS`), `pnpm exec tsc --noEmit` (`0`), `pnpm run lint` (`0` errores, `5` warnings), `pnpm run build` (`0`). Resiliencia (timeout L2, Circuit Breaker `503`, recuperación) validada localmente en `BLOCK 3.10.1` / unit tests.
- **`NOT TESTED` en Staging remoto (por restricciones):** login válido/cookies SSR/rutas protegidas/logout (sin cuenta de prueba autorizada sin alterar usuarios) y caída inducida de PostgREST en Staging.
- **Pendiente para `BLOCK 3.18`:** autorización expresa para commits aislados en `staging`, push y validación smoke/E2E sobre Vercel Preview.

---

## BLOCK 3.18 — CONTROLLED GIT PREPARATION & VERCEL PREVIEW READINESS

- **Auditoría Git:** Rama `staging`, `HEAD` `d5ae4aa8ac818a1f8eddeb2f9b313122335974d5`, `git diff --cached` vacío, `36` entradas exactas (`13 M`, `23 ??`), `next-env.d.ts` y `tsconfig.json` limpios.
- **Clasificación completa (`A`–`G`):**
  - **A (Implementación BLOCK 3, 7 archivos):** `app/api/auth/login/route.ts`, `lib/services/corporate-identity.ts`, `lib/security/login-rate-limiter.ts`, `lib/services/auth.ts`, `lib/supabase/env-guard.ts`, `app/api/admin/companies/[companyId]/credentials/route.ts`, `CorporateCredentialsModal.tsx`.
  - **B (Migración + rollback BLOCK 3.10, ya aplicada en Staging):** `20261206000001_auth_login_rate_limits.sql` y `rollback/20261206000001_auth_login_rate_limits_rollback.sql` *(NO re-aplicar en Staging)*.
  - **C (Pruebas BLOCK 3, 2 archivos):** `scripts/test_block3_identity_and_login.mjs`, `scripts/test_block3_10_rate_limiting.mjs`.
  - **D (ProjectBrain `AIProjectMemory/`, 12 archivos):** `4 M` + `8 ??`.
  - **E (CP2D QA tooling & docs, 11 archivos):** `package.json`, `.env.example`, `docs/CP2D/ENV_STRATEGY.md`, `scripts/qa-env-guard.ts`, `run-dev-staging.mjs`, `test_capacity_qa.ts`, `test_etapa1_validation.ts`, `test_reassignment_qa.ts`, `test_def_qa_02_migration.mjs`, `test_qa01_admin_create_route.mjs`, `test_rbac_users_normalization.mjs`.
  - **F (Preexistentes ajenos, 2 archivos):** `apps/jat-app/AGENTS.md`, `apps/jat-app/CLAUDE.md`.
  - **G (Generados/temporales):** `0` en Git.
- **Secuencia propuesta de commits (sin ejecutar):**
  1. `feat(auth): implement hybrid corporate identity and SSR login (BLOCK 3)` (Grupo A, sin dependencias externas).
  2. `feat(db): add distributed login rate limits migration and rollback (BLOCK 3.10)` (Grupo B, ya aplicada en Staging).
  3. `test(auth): add BLOCK 3 identity, login and distributed rate limiting unit tests` (Grupo C).
  4. `chore(qa): isolate CP2D staging QA tooling and env guards` (Grupo E, opcional separado — `test_*_qa.ts` dependen de `qa-env-guard.ts`).
  5. `docs(memory): sync AIProjectMemory through BLOCK 3.18` (Grupo D; Grupo F opcional).
- **Vercel Preview Readiness:** `env-guard.ts` es 100% compatible con Preview (`VERCEL_ENV=preview` bloquea Producción `kttrzfwgccsukwkgogox` y permite `sfasatzcowqwrtgsbagh` HTTPS); push a `staging` despliega Preview sin afectar Producción.
- **Recomendación:** **LISTO PARA AUTORIZACIÓN DE COMMIT/PUSH** *(hacia `staging` / Vercel Preview, sin ejecutar hasta autorización expresa).*

---

## BLOCK 3.19 — CONTROLLED COMMITS & PUSH TO STAGING (COMPLETADO)

- **Commits aislados creados y pusheados a `origin/staging` (`d5ae4aa..88b7452`):**
  1. `1a024345796ce9321b3e9d91533d7da3163ea9d9` — `feat(auth): implement hybrid corporate identity and distributed login protection` (`7` archivos: `app/api/auth/login/route.ts`, `lib/services/corporate-identity.ts`, `lib/security/login-rate-limiter.ts`, `lib/services/auth.ts`, `lib/supabase/env-guard.ts`, `app/api/admin/companies/[companyId]/credentials/route.ts`, `CorporateCredentialsModal.tsx`).
  2. `5a23739093f8da564778861fa9bfed8a414bbb2d` — `feat(db): add distributed login rate limiting migration` (`2` archivos: `20261206000001_auth_login_rate_limits.sql` + rollback).
  3. `6179199696c4010f76f591070f1f56617b72a23e` — `test(auth): add identity login and rate limiting coverage` (`2` archivos: `test_block3_identity_and_login.mjs`, `test_block3_10_rate_limiting.mjs`).
  4. `87a0406e1b0236fecb386b2c065d2460e12493a9` — `docs(memory): document BLOCK 3 authentication implementation` (`12` archivos de `AIProjectMemory/`).
  5. `88b74523a2421ddd8335f5dab0b5e2198a75bb6a` — `chore(qa): isolate staging QA tooling` (`11` archivos `CP2D`).
- **Validaciones pre-push (`VAL_EXITS: t1=0 t2=0 t3=0 tsc=0 lint=0 build=0`):** todas `PASS` (`0` errores).
- **Post-push:** `origin/staging` = `88b74523a2421ddd8335f5dab0b5e2198a75bb6a`; `origin/main` intacto (`098b442edfa260dc060b7362eab6ad4f80b40d29`); Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo` intactos; working tree restante tras el push únicamente `apps/jat-app/AGENTS.md` y `apps/jat-app/CLAUDE.md` (más este registro en `NEXT_SESSION.md`).
- **Vercel Preview:** URL `https://jatapp-git-staging-daniel-murichis-projects.vercel.app` protegida por Vercel SSO (`401 vercel_auth_callback`), sin `vercel` CLI local; verificación visual/dashboard y smoke tests en Preview pendientes tras acceso autenticado en Vercel.

---

## BLOCK 3.20.1 — CORPORATE IDENTITY CONFLICT INVESTIGATION (FARMACORP)

- **Causa raíz confirmada (solo lectura en Staging `sfasatzcowqwrtgsbagh`):**
  - `Farmacorp` (`company_id = 960337ac-6730-4833-8cac-5013596470d9`, `NIT = 123456789`, `email = admin@farmacorp.bo`) tiene **3 usuarios legítimos** en `public.company_users` con `profiles.role = 'CLIENT_USER'`:
    1. `2ecf7ed5-6ef1-438a-80df-3e60810cc10a` (`Admin Farmacorp`, `admin@farmacorp.bo`, con alias `NIT` activo `ccdaa467...`).
    2. `5cbe9853-7eb3-4ae2-8c6c-d93e41b22593` (`Solicitante Farmacorp 1`, `solifarma1@farmacorp.bo`, sin alias).
    3. `6d359936-313f-4b60-8d52-0747abfb5ec0` (`Solicitante Farmacorp 2`, `solifarma2@farmacorp.bo`, sin alias).
  - No son duplicados accidentales ni cuentas `LEGACY_SYNTHETIC`: corresponden a 1 administrador corporativo (`PRIMARY_ADMIN` lógico) + 2 solicitantes (`REQUESTER` lógicos).
  - `resolveDeterministicCorporateProfile()` en `app/api/admin/companies/[companyId]/credentials/route.ts` cuenta todos los `CLIENT_USER` de `company_users` sin consultar `profile_login_aliases` ni existir aún `corporate_role` (`BLOCK 4A`), devolviendo `409 MULTIPLE_CORPORATE_ACCOUNTS_CONFLICT`.
- **Pendiente de decisión/autorización del usuario (sin cambios aplicados):**
  - NO desactivar ni borrar a `Solicitante Farmacorp 1` / `2`.
  - Evaluar autorización para: (a) ajuste en `resolveDeterministicCorporateProfile()` para resolver unívocamente por alias `NIT` activo único en `profile_login_aliases` antes de emitir `409`, y/o (b) implementar `corporate_role` (`PRIMARY_ADMIN` vs `REQUESTER`) en `BLOCK 4A` (`D-018` / `D-047`).

---

## [HISTÓRICO] BLOCK 3.20.2 + BLOCK 4A — ARCHITECTURE AUDIT & IMPLEMENTATION PLAN *(Superado por `BLOCK 4A-1` y `BLOCK 4A-2 V20`, preservado como historial)*

- **BLOCK 3.20.2 (Propuesta técnica auditada, sin implementar):**
  - En `resolveDeterministicCorporateProfile()` (`app/api/admin/companies/[companyId]/credentials/route.ts`), cuando `clientCandidates.length > 1` y la empresa posee `normalizedNit`, consultar `profile_login_aliases` (`alias_type = 'NIT'`, `alias_normalized = normalizedNit`, `is_active = TRUE`, `company_id = companyId`) intersectado con `clientCandidates` activos (`profiles.is_active !== false`). Si hay exactamente `1` coincidencia verificada, resolver exclusivamente ese perfil administrativo; si hay `0` o `>1` coincidencias, conservar `409` (`D-035`). Diseñada matriz de `10` casos unitarios locales sin datos remotos.
- **BLOCK 4A (Auditoría real y plan por fases, sin implementar):**
  - **Estado real en Staging (`sfasatzcowqwrtgsbagh`):** `company_users` solo tiene `(id, company_id, profile_id, created_at)` sin `corporate_role`, `root_company_id`, `customer_id` ni `is_active`; no existen `company_user_branches`, `company_invitations` ni `rides.root_company_id_snapshot`. `/company/users` es actualmente una vista informativa estática y `/api/company/rides` aún filtra por `company_id` sin aislamiento por solicitante (`D-039`).
  - **Decisiones aprobadas aplicables:** `D-018`, `D-025`–`D-028`, `D-033`–`D-039`, `D-046`–`D-048`.
  - **Propuestas nuevas pendientes de aprobación humana:** (1) schema `company_users` + `company_user_branches` + `company_invitations` + `rides.root_company_id_snapshot` trigger/backfill; (2) RPCs transaccionales de invitación/aceptación/revocación y protección del último `PRIMARY_ADMIN` (`D-028`); (3) eliminación del bypass `service_role` en `getCompanyRides()` y RLS `rides`/`corporate_tickets` antes de habilitar UI `/company/users`.
  - **Próximos pasos:** (1) autorizar e implementar `BLOCK 3.20.2` para desbloquear Farmacorp; (2) revisar y aprobar el diseño por fases de `BLOCK 4A` (Fase 4A-1 Datos/RLS → Fase 4A-2 Aislamiento `rides`/`corporate_tickets` → Fase 4A-3 Invitaciones/Membresías/Sucursales API → Fase 4A-4 UI y navegación `D-046`).

---

## BLOCK 3.20.2 — CIERRE DEFINITIVO Y PREPARACIÓN `BLOCK 4A`

- **Estado `BLOCK 3.20.2` (CERRADO):**
  - **Commit y push (`origin/staging`):** `b69c775e46831dbe71179718a9e4b54851ed14d8` (`fix(corporate): resolve company credentials by unique NIT alias`), incluyendo exclusivamente `corporate-identity.ts`, `credentials/route.ts`, `test_block3_20_2_credentials_resolution.mjs` y `NEXT_SESSION.md` (`AGENTS.md` y `CLAUDE.md` preservados sin incluir).
  - **Validación local (`PASS`):** `4` suites de `BLOCK 3` (`test_block3_20_2_credentials_resolution.mjs` `10/10`, `cp1`, `identity_and_login` `13/13`, `rate_limiting`), `tsc` (`0`), `eslint` (`0` errores, `5` warnings), `next build` (`31/31`), auditoría pre-commit `APTO PARA COMMIT`.
  - **Validación en Vercel Preview (`https://jatapp-git-staging-daniel-murichis-projects.vercel.app`, commit `b69c775`):**
    - **Farmacorp (`PASS`):** `1` admin + `2` solicitantes; identifica admin vía NIT, muestra `admin@farmacorp.bo`, cuenta activa, sin `409`; integridad READ-ONLY de las 3 cuentas confirmada en Staging.
    - **Bellcos (`PASS`):** `1` admin + `2` solicitantes; identifica admin vía NIT, muestra `admin@bellcos.bo`, cuenta activa, sin `409` *(integridad de cuentas de Bellcos en BD no auditada por separado)*.
  - **Evidencia consolidada:** ver [CORPORATE_CREDENTIALS_RESOLUTION_QA.md](file:///d:/Antigravity%20Projects/workspace/JATapp/AIProjectMemory/CORPORATE_CREDENTIALS_RESOLUTION_QA.md).
  - **Prueba negativa pendiente:** validar en Staging/Vercel Preview un caso de múltiples `CLIENT_USER` **sin** alias `NIT` único verificando `409 MULTIPLE_CORPORATE_ACCOUNTS_CONFLICT`.
- **Siguiente trabajo (Estado vigente: `BLOCK 4A-1` APLICADA EN STAGING; `BLOCK 4A-2` `V20` + `LAB-01` CERRADO FORMALMENTE EN `LAB-01.27`):**
  - **BLOCK 4A-1:** Migración `20261209000001_block4a_corporate_memberships_and_invitations.sql` (SHA-256 `47E1E2232242F3BC7280BC5D9B4D8E54C266F921CBC61C86F0CF6661E0EA75C7`) aplicada y verificada en Supabase Staging (`sfasatzcowqwrtgsbagh`) sin backfill (`10` membresías históricas con `is_active IS NULL`, `uq_company_users_one_active_per_profile` diferido). Producción (`kttrzfwgccsukwkgogox`) intacta.
  - **BLOCK 4A-2 (Auditoría + Diseño V20 — CIERRE DOCUMENTAL DEFINITIVO PROPUESTO):** Auditoría integral de aislamiento y seguridad completada (dictamen actual de Staging: `NO APTO — REQUIERE REDISEÑO DE SEGURIDAD` hasta corregir `rides_select_policy`, `getCompanyRides()`, `createCorporateRide()`, `sync_offline_ride_atomic`, tablas financieras `*_client_select_policy`, `/api/companies/send-*-email`, `layout.tsx`, `/auth/callback` y RPCs). Documentadas decisiones aprobadas **`D-051`**, **`D-052`** y **`D-053`** en `DECISIONS.md`, y consolidado el diseño V20 en [BLOCK4A_SECURITY_DESIGN_V20.md](file:///d:/Antigravity%20Projects/workspace/JATapp/AIProjectMemory/BLOCK4A_SECURITY_DESIGN_V20.md) (cierre `H-62`–`H-66`: flujo definitivo de idempotencia sin mutación previa + unicidad física ante `offline_id` concurrentes, eliminación de `last_local_seq` en `ride_offline_origins`, trigger `SET search_path = pg_catalog` con verificación de `CREATE=false` en Staging, aclaración `57014`, y pruebas `OFF-96`..`OFF-105`).
  - **BLOCK 4A-2 (`LAB-01` CERRADO EN `LAB-01.27` + CIERRE DOCUMENTAL `LAB-02-DOC-UPDATE-02`):**
    - *Cierre documental `LAB-02-DOC-UPDATE-02`:* Resueltos **`H-28-01`** (reconciliación de evidencia en `CHK-A-01` y `CHK-A-02` sin hash circular), **`H-28-02`** (criterios de salida precisados con Reglas `1`–`6` en `BLOCK4A_LAB02_READINESS_CHECKLIST.md` §G preservando `PASS`/`FAIL`/`INCONCLUSIVE`) y **`H-28-03`** (verificación criptográfica independiente `Get-FileHash` post-edición de los `4` documentos vigentes en el informe de auditoría). `BLOCK4A_LAB_PLAN.md` y `BLOCK4A_LAB_TEST_MATRIX.md` preservados sin cambios en esta fase; `V1`–`V10` intactos; `0` operaciones Docker/PostgreSQL/SQL y `0` pruebas ejecutadas; **`LAB-02` continúa `NO AUTORIZADO`**.
    - *Incorporación oficial `ENV01` (`LAB-02-DOC-UPDATE-01` sobre `LAB-02-READINESS-01`..`04`):* Incorporado diseño aprobado `A`/`B`/`C1`/`C2` (`10/10/5/5` muestras) en `BLOCK4A_LAB_PLAN.md` §1.3.2.C, `BLOCK4A_LAB_TEST_MATRIX.md` §3.5.1, `BLOCK4A_LAB02_READINESS_CHECKLIST.md` y `NEXT_SESSION.md`, incluyendo recuperación uniforme **`recoveryMeanCpuPct <= min(initialRunBaselineCpuPct + 5, 20)`**, `workerOpsPerSec` solo informativo, `os.cpus()` + `process.hrtime.bigint()` y `WARNING`/`INCONCLUSIVE` para scheduler jitter.
    - *Trazabilidad de decisiones y controles:* **`H25-02`** resuelto documentalmente; **`H26-01`** verificado en `LAB-02-READINESS-01` (`CHK-A-03` `VERIFICADO`); **`CHK-D-03`** `VERIFICADO` documentalmente; **`CHK-D-04`** especificado documentalmente y `PENDIENTE` de ejecución real en `LAB-02` (`5` `VERIFICADO`, `32` `PENDIENTE`, `0` `BLOQUEADO`, `0` `NO APLICA`). Pendientes de validación empírica en `LAB-02`: `O-01`, umbrales provisionales `5000`/`60000 ms`, bandas `A`/`B`/`C1`/`C2` y tolerancia `[target-50, target+500] ms` en `C2`. Snapshots `V1`–`V10` intactos.
    - *Dictamen de cierre `LAB-01`:* La auditoría independiente de `LAB-01.26` concluyó **`APROBADO CON OBSERVACIONES`**, quedando **`LAB-01` cerrado formalmente** (`LAB-01.27`) con **`0` pruebas ejecutadas**, **`0` operaciones Docker/PostgreSQL/SQL**, **`0` accesos a Supabase remoto/Vercel**, y trazabilidad completa de snapshots `v1`–`v10` intactos.
    - *Checklist de preejecución `LAB-02`:* Creado [BLOCK4A_LAB02_READINESS_CHECKLIST.md](file:///d:/Antigravity%20Projects/workspace/JATapp/AIProjectMemory/BLOCK4A_LAB02_READINESS_CHECKLIST.md) (`37` controles en bloques `A`–`F`, todos `PENDIENTE`, más criterios objetivos de salida `G`).
    - *Tratamiento de observaciones heredadas a `LAB-02` (sin reabrir `LAB-01`):* **`H25-01`** resuelto (`SQL_PURE` vs `ENVIRONMENT_REAL` vs `LOGIC_DETERMINISTIC`); **`H25-02` (parcial)** -> convertir perfiles `A`/`B`/`C` de `ENV01` en condiciones cuantificables (`CHK-D-03`, `CHK-D-04`) antes de ejecutar `ENV01`; **`H26-01`** -> verificación criptográfica independiente de `V10` (`CHK-A-03`) antes de iniciar `LAB-02`; **`H26-02`** -> discrepancia menor de timestamp aclarada; **`O-01`** -> verificación empírica en `LAB-02` (`CHK-C-01..07`, `CHK-E-01..07`).
    - *Guía de retoma directa para `LAB-02` (cuando sea autorizado expresamente):* (1) Revisar y aprobar [BLOCK4A_LAB02_READINESS_CHECKLIST.md](file:///d:/Antigravity%20Projects/workspace/JATapp/AIProjectMemory/BLOCK4A_LAB02_READINESS_CHECKLIST.md) (incluyendo acuerdo cuantificable de cargas `A`/`B`/`C` y verificación `V10`); (2) ejecutar `LAB-02` estrictamente en PG17 aislado (`127.0.0.1:55432`, `jatapp_b4a2_lab`, `lab_runner` `NOINHERIT`, `0` archivos `.env*`); (3) cubrir `H-32`..`H-35`, `SEC-01`..`SEC-25`, `OFF-01`..`OFF-115` y `LAB-SEC-BOOT-01`..`06` (`N01`–`N15`, `*-BOUNDARY-*`, `P01`–`P06`, `ENV01` `30` muestras).
    - *Auditorías independientes previas:* `LAB-01.6` **APROBADO CON OBSERVACIONES** (`O-01`, `O-02`; `O-03` cerrada para `SEC-25.8`/`SEC-25.9`); `LAB-01.17` (`v2`), `LAB-01.18` (`v3`), `LAB-01.19` (`v4`); `LAB-01.20` (`v5`, `NO APROBADO`: `H-20-01`–`H-20-04`); `LAB-01.21` (`v6`); **`LAB-01.22` completada documentalmente** incorporando `H-21-01` a `LAB-SEC-BOOT-06`, pero su auditoría independiente emitió dictamen **`NO APROBADO`** detectando **`H-22-01`** (estado documental desactualizado entre `BLOCK4A_LAB_PLAN.md` y `NEXT_SESSION.md`) y **`H-22-02`** (semántica formal de validación de `createdAt`).
    - *Consolidación documental previa (`LAB-01.26` — `v10`):*
      - **Snapshots `v10` previos a edición (`BinaryEq=True`):** `BLOCK4A_LAB_PLAN_v10.md` (`60360` bytes, SHA-256 `F1EE4E7168467CA84E22AF3EEE03FFA7F57D70797DCC9A9D9EAEA0E068DF74B9`), `BLOCK4A_LAB_TEST_MATRIX_v10.md` (`76425` bytes, SHA-256 `C24A3939B7CA65431898F8DB49433EC78E237E6A8F04F136F824C01BE233473A`), `NEXT_SESSION_v10.md` (`40350` bytes, SHA-256 `1CAE58F1D81BB56702584EA9915BEEE5B3CEE9A55AFFC0DD8D12B3712B40E132`).
      - **Estado de `H-24` (`LAB-01.25`):** `H-24-01`..`H-24-04` resueltos documentalmente; auditoría independiente detectó `H-25-01` y `H-25-02`.
      - **Estado de `H-25` (`LAB-01.26`):** **`H-25-01`** resuelto (separación explícita `SQL_PURE` vs `ENVIRONMENT_REAL` y subcasos `LOGIC_DETERMINISTIC` en `PLAN` §5 y `MATRIX`); **`H-25-02`** resuelto (protocolo `ENV01` con grupos `A`/`B`/`C` de `10` muestras c/u, independencia total, captura única de `nowMs = Date.now()` por evaluación, `13` campos y umbrales `5000`/`60000` ms provisionales); criterios objetivos de cierre en `PLAN` §6.
    - *Corrección documental previa (`LAB-01.25` — `v9`):*
      - **Snapshots `v9` previos a edición (`BinaryEq=True`, `2026-12-08T23:32:49-04:00`):** `BLOCK4A_LAB_PLAN_v9.md` (`57837` bytes, SHA-256 `53BEB51C12183D244663838137DB56B142AF41328367F81F180C980EACA29CF5`), `BLOCK4A_LAB_TEST_MATRIX_v9.md` (`72900` bytes, SHA-256 `B9F27601CA770E611827D86BAB6807B6A27D9C397B0BA974185AE2949BD6232D`), `NEXT_SESSION_v9.md` (`39179` bytes, SHA-256 `8F794A4916DB4E25EBCC7D2D316190E4DB44816A28CE8F87D0F9C2935A614337`).
      - **Documentos modificados:** `AIProjectMemory/BLOCK4A_LAB_PLAN.md`, `AIProjectMemory/BLOCK4A_LAB_TEST_MATRIX.md`, `AIProjectMemory/NEXT_SESSION.md`.
      - **Hallazgos resueltos documentalmente:** **`H-24-01`** (límites exactos en ms sin redondeo y 4 casos `CLOCK-BOUNDARY-01/02`, `DIR-BOUNDARY-01/02` en `PLAN` y `MATRIX`); **`H-24-02`** (contrato de reloj determinista `nowMs` en pruebas lógicas vs reloj real en `ENV01`, con fixtures explícitos en `MATRIX`); **`H-24-03`** (protocolo reproducible `ENV01` de `30` muestras, 13 campos, 7 criterios de aceptación y estados `PASS`/`FAIL`/`INCONCLUSIVE` en `PLAN` y `MATRIX`); **`H-24-04`** (eliminación de referencias obsoletas a "6 criterios" / `H-22-02` en la especificación vigente de `PLAN` y `MATRIX`).
    - *Corrección documental previa (`LAB-01.24` — `v8`, auditada con hallazgos `H-24-01`..`H-24-04`):*
      - **Snapshots `v8` previos a edición (`BinaryEq=True`):** `BLOCK4A_LAB_PLAN_v8.md` (`55564` bytes, SHA-256 `7D9150A5DD482E524CBE510CE7B1777B736F968C83D60E20383F3A97629403C0`), `BLOCK4A_LAB_TEST_MATRIX_v8.md` (`66030` bytes, SHA-256 `226F22012DE06E94BA258B5908AF1428D829FCBD2AD848259177F051F76315BF`), `NEXT_SESSION_v8.md` (`38164` bytes, SHA-256 `0F5A28C019A43949CBF01C99B6C3B2A6F8FBDB662CD2911962066C2B7F5BF322`).
      - **Documentos modificados:** `AIProjectMemory/BLOCK4A_LAB_PLAN.md`, `AIProjectMemory/BLOCK4A_LAB_TEST_MATRIX.md`, `AIProjectMemory/NEXT_SESSION.md`.
      - **Correcciones:** **`H-23-01`** (separación entre política documental provisional `5000`/`60000` ms, validación empírica futura en `LAB-02` `ENV01` y criterio de aceptación); **`H-23-02`** (submatriz `3.5.1` de `LAB-SEC-BOOT-06` con `N01`–`N15`, `P01`–`P06` y `ENV01` conservando los 11 escenarios previos y especificando gramática ISO-8601); **`H-23-03`** (secuencia estricta de 9 pasos de bootstrap y semántica explícita de `createdAt` vs `birthtimeMs`).
    - *Corrección documental previa (`LAB-01.23` — revisada con observaciones `H-23-01`, `H-23-02`, `H-23-03`):* Snapshots `v7` exactos creados previos a edición; **`H-22-01`** (reconciliación del estado de `LAB-01.22` y `LAB-01.23` entre `BLOCK4A_LAB_PLAN.md` y `NEXT_SESSION.md`); **`H-22-02`** (especificación formal de `createdAt` en `BLOCK4A_LAB_PLAN.md`: `string` ISO-8601 estricto con zona horaria `Z` o `[+-]HH:MM`, calendario real sin rollover, rechazo de futuro `> +5 s`, relación temporal `<= 60 s` respecto a `birthtimeMs` del directorio sin asumir precisión inexistente, y aborto preservando evidencia ante cualquier discrepancia; actualizada `LAB-SEC-BOOT-06` en `BLOCK4A_LAB_TEST_MATRIX.md` conservando los 11 escenarios).
    - *Estado de observaciones:* `O-01` sigue **PENDIENTE DE APROBACIÓN INDEPENDIENTE Y VERIFICACIÓN EMPÍRICA EN `LAB-02`**; `O-02` reconciliada documentalmente; `O-03` cerrada (`SEC-25.8`/`SEC-25.9`). Cobertura: `H-32`..`H-35`, `SEC-01`..`SEC-25` (`SEC-25.1`..`SEC-25.10` con `SEC-25.7A/B/C`), `OFF-01`..`OFF-115` y `LAB-SEC-BOOT-01`..`06`; **`0` pruebas ejecutadas**.
  - **Próximo paso:** Revisión del informe `LAB-02-DOC-UPDATE-02` y autorización humana expresa para iniciar **`LAB-02`** usando [BLOCK4A_LAB02_READINESS_CHECKLIST.md](file:///d:/Antigravity%20Projects/workspace/JATapp/AIProjectMemory/BLOCK4A_LAB02_READINESS_CHECKLIST.md) (`LAB-02` actualmente **`NO AUTORIZADO`**; `O-01` **`PENDIENTE`**), junto con la resolución manual pendiente de los `3` casos `D-052` en Staging.

---

## BLOCK 4A-2 / 4A-3 / D-052 / 4A-5 — CIERRE EN STAGING Y PRÓXIMA SESIÓN PROPUESTA (`2026-12-09`)

### 1. Estado Final Confirmado
- **Repositorio y despliegue:** rama `staging` @ `e358bc324f6d4ee2a290c8dba60bd2ed6254077a` (`e358bc3`), Vercel Preview `dpl_HCGAZp34pEf8tufDGXq3AKvSHWjx` (`Ready`), URL `https://jatapp-git-staging-daniel-murichis-projects.vercel.app`.
- **Migraciones aplicadas en Staging (`sfasatzcowqwrtgsbagh`):**
  1. `20261209000001_block4a_corporate_memberships_and_invitations.sql`
  2. `20261209000002_block4a_corporate_isolation_and_offline_v20.sql`
  3. `20261209000003_block4a_3_company_invitations_lifecycle.sql`
  4. `20261209000004_block4a_5_corporate_portal_hardening.sql`
- **Reconciliación `D-052` en Staging:** ejecutada con éxito (`3` empresas: Baneco, Bellcos, Farmacorp; `8` membresías: `3` `PRIMARY_ADMIN`, `5` `REQUESTER`; `8` clientes corporativos; `1` carrera Farmacorp con snapshot tras backfill administrativo autorizado; `0` asignaciones artificiales de matriz; `2` perfiles QA desactivados preservando `user_lifecycle_audit_log` idéntico).
- **Hallazgos QA corregidos en `BLOCK 4A-5`:**
  1. `/company/users` mostraba `0` miembros por falta de `GRANT SELECT` en `company_invitations` + RLS restrictiva + ocultamiento `|| []` → resuelto con RPC `SECURITY DEFINER` sin parámetros `get_company_users_and_invitations_atomic()` y banner explícito de error en `users/page.tsx`.
  2. Separación clara en UI entre `profiles.role` (`CLIENT_USER`) y `company_users.corporate_role` (`PRIMARY_ADMIN`/`REQUESTER`), ocultando `Usuarios & Solicitantes` en `Sidebar.tsx` para `REQUESTER` (manteniendo validación en servidor).
  3. React `#418` en `/company/rides` → corregido fijando `timeZone: 'America/La_Paz'` en `CompanyRidesList.tsx`.
  4. `HEAD /rest/v1/` `401` cada `15s` → corregido en `lib/offline/status.ts` usando `GET /auth/v1/health` (`200 OK`, sin aceptar `401` como conectividad normal).
- **Seguridad:** Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo` **NO TOCADOS**. No se crearon carreras ni invitaciones de prueba ni se modificaron registros financieros durante el QA en Chrome.

### 2. Secuencia Propuesta para la Próxima Sesión
1. **Paso 1 — Cierre QA Visual BLOCK 4A en Staging (`COMPLETADO`):**
   - `ADMIN` Farmacorp (`PASS`), `REQUESTER` Farmacorp (`6/6 PASS`) y `PRIMARY_ADMIN` Baneco (`6/6 PASS`). Validados aislamiento entre empresas, aislamiento por solicitante y bloqueo server-side de `/company/users`.
2. **Paso 2 (SIGUIENTE FASE INMEDIATA) — Auditoría independiente del módulo financiero (solo lectura inicial):**
   - Alcance: tickets corporativos, balance de empresas, cuentas por cobrar, liquidaciones de motoqueros, distribución 80/20, efectivo/QR, integridad de eventos financieros, conciliación y trazabilidad.
   - Entregable: qué existe realmente, qué es parcial, qué falta, qué funciona en Staging, evidencia y riesgos (sin implementar cambios todavía).
3. **Paso 3 — Brechas y Requisitos Corporativos Pendientes (sin implementar todavía):**
   - *Administración de solicitantes (`/company/users`):* editar datos, activar/desactivar solicitantes, asignar/retirar sucursales a solicitantes existentes y consultar asignaciones actuales (solo `PRIMARY_ADMIN` de matriz, sucursales de la misma matriz, sin sucursales ficticias, sin borrar historial, sin relajar RLS).
   - *Portal `REQUESTER`:* solicitar carreras, historial propio con filtros (día específico, mes específico, mes actual, semestre, año, rango de fechas), acción `"Ver ticket"` al final de la fila de carrera cuando exista comprobante (sin módulo independiente de tickets para `REQUESTER`), y reserva de administración corporativa/financiera a `PRIMARY_ADMIN`.
