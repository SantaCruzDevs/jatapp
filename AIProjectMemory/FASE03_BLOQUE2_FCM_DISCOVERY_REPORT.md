# FASE03_BLOQUE2_FCM_DISCOVERY_REPORT.md
## BLOQUE 2 — Backend FCM: Implementation Discovery & Diseño de Integración

- **Fecha:** `2026-12-15`
- **Commit base:** `6656947be6b6dbb87e0b891f877006b2c6c46610` (`staging`, BLOQUE 1 `CLOSED — PASS`)
- **Entorno de referencia:** Supabase Staging **`sfasatzcowqwrtgsbagh`** (`82/82` migraciones) | Producción **`kttrzfwgccsukwkgogox`** y `apps/jat-demo` intactos.
- **Modalidad:** Exclusivamente `READ-ONLY` (sin cambios de código, migraciones, commits ni push).

---

## 1. Estado Real de `BLOQUE E` (Base Local Preservada)

El trabajo previo de `BLOQUE E` fue preservado intacto fuera del commit `6656947` y cuenta con **`FASE03_BLOQUE_E_LOCAL_PASS`**:
- **Implementado y validado localmente:** Migración `20261215000006` + rollback (`F03_BLOQUE_E_PG17_ALL_PASS`), `fcm-dispatcher.ts` (`firebase-admin 14.7.0`), `/api/mobile/device-tokens`, `/api/notifications/flush`, `/api/cron/notifications-dispatch`, `rides.ts` (flush best-effort) y `test_f03_e_api_and_dispatcher_unit.mjs` (`PASS`).
- **Pendiente para completar BLOQUE 2:** Endurecimientos puntuales post-BLOQUE 1 (`CSRF` en `/api/notifications/flush`, `timingSafeEqual` en `CRON_SECRET`), definición de `vercel.json` (si se requiere cron automático en Preview), provisión de credenciales `FIREBASE_*` + `CRON_SECRET` en Vercel Preview, backup + aplicación de `20261215000006` en Supabase Staging (`83/83`), commit/push selectivo a `origin/staging` y QA E2E en Staging/Preview.

---

## 2. Inventario de Archivos Locales de `BLOQUE E`

| Archivo | Estado | Rol |
| :--- | :---: | :--- |
| `apps/jat-app/supabase/migrations/20261215000006_f03_e_fcm_transactional_outbox.sql` | Local (sin aplicar en Staging) | Secuencia, `user_device_tokens`, `notification_outbox` (lease `120s` + `lock_token`), 4 RPCs y trigger `trg_enqueue_ride_fcm_outbox`. |
| `apps/jat-app/supabase/migrations/rollback/20261215000006_f03_e_fcm_transactional_outbox_rollback.sql` | Local | Rollback idempotente completo. |
| `apps/jat-app/package.json` / `package-lock.json` | Modificado local | Añade `firebase-admin` (`14.7.0`). |
| `apps/jat-app/lib/services/fcm-dispatcher.ts` | Local (sin commit) | Inicialización servidor `firebase-admin`, `claim_notification_outbox_batch`, envío `at-least-once`, desactivación `UNREGISTERED`/`INVALID` y `mark_notification_outbox_result`. |
| `apps/jat-app/app/api/mobile/device-tokens/route.ts` | Local (sin commit) | `POST`/`DELETE` con Dual Transport `Bearer` (`D-055`), piloto `platform = 'android'`, cliente user-scoped sobre RPCs. |
| `apps/jat-app/app/api/notifications/flush/route.ts` | Local (sin commit) | `POST` Central (`SUPERADMIN..OPERATOR`), cooldown `2000ms`, `batch_size <= 25`. |
| `apps/jat-app/app/api/cron/notifications-dispatch/route.ts` | Local (sin commit) | `GET`/`POST` protegido por `CRON_SECRET` + `createValidatedAdminClient`. |
| `apps/jat-app/lib/services/rides.ts` | Modificado local | `triggerNotificationFlushBestEffort()` en `assign`, `reassign`, `approveSurcharge`, `rejectSurcharge`, `cancelled`. |
| `apps/jat-app/scripts/test_f03_e_fcm_transactional_outbox.mjs` | Local (sin commit) | Suite PG17 `DB` + `DB_RB` (`F03_BLOQUE_E_PG17_ALL_PASS`). |
| `apps/jat-app/scripts/test_f03_e_api_and_dispatcher_unit.mjs` | Local (sin commit) | Suite unitaria mock FCM/rutas. |

---

## 3. Componentes Reutilizables (Ya en `origin/staging` `6656947`)

- `lib/auth/require-active-user.ts` (`D-055` Dual Transport `Bearer` + cookies `HttpOnly`, corte `token_valid_after`).
- `lib/supabase/cookie-options.ts` (`isSameOriginRequest` para protección CSRF en endpoints con cookies `HttpOnly`).
- `lib/supabase/env-guard.ts` (`assertSafeSupabaseUrl` y `createValidatedAdminClient`).
- `apps/jat-driver/lib/features/notifications/` (`PersistentEventDeduplicator` y `BffDeviceTokenRegistrar`).

---

## 4. Brechas Identificadas

1. **CSRF en `/api/notifications/flush` (post-BLOQUE 1 `HttpOnly`):** `POST /api/notifications/flush` es invocado desde navegador con cookies `HttpOnly`, pero aún no valida `isSameOriginRequest(req)`.
2. **Comparación de `CRON_SECRET`:** `/api/cron/notifications-dispatch` usa `!==` en lugar de comparación en tiempo constante (`crypto.timingSafeEqual`).
3. **Ausencia de `vercel.json`:** No existe configuración de Vercel Cron para `/api/cron/notifications-dispatch` en `apps/jat-app/`.
4. **Credenciales y secretos faltantes:** `.env.local` y Vercel Preview requieren `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY` (o `FIREBASE_SERVICE_ACCOUNT_JSON`) y `CRON_SECRET` (actualmente ausentes en `.env.local`).
5. **Despliegue pendiente:** Ni `20261215000006` (Staging `82/82` → `83/83`) ni los archivos Next.js de `BLOQUE E` están desplegados.
6. **Alcance de rol en `/api/mobile/device-tokens`:** Actualmente permite cualquier cuenta activa (`is_active_account()`); aunque el trigger solo encola para `drivers.profile_id`, conviene confirmar si en piloto se restringe `POST /api/mobile/device-tokens` a `DRIVER` (o se mantiene multiperfil `D-060`).

---

## 5. Riesgos Técnicos y de Seguridad

- **Exposición de credenciales Firebase:** Mitigado manteniendo `firebase-admin` exclusivamente en Next.js server-side y variables solo en Vercel Preview (nunca en `apps/jat-driver`).
- **Payload sensible en push:** Verificado en `20261215000006` y `fcm-dispatcher.ts`: el payload solo contiene `{ event_type, ride_id, status, driver_id/previous_driver_id/surcharge_status }` y texto genérico (`"Nueva carrera asignada"`), sin datos de clientes, direcciones ni tarifas.
- **Workers concurrentes / caídos y duplicados:** Mitigado con `FOR UPDATE SKIP LOCKED`, lease `120s` + `lock_token` único, `DEAD_LETTER` a `max_attempts = 5` y entrega explícita `at-least-once` (deduplicación en Android por `data.event_key` y lectura de `public.rides` como fuente de verdad).
- **Tokens inválidos / compartidos:** `ON CONFLICT (fcm_token)` transfiere propiedad al usuario autenticado actual y `UNREGISTERED`/`INVALID` desactiva `is_active = FALSE`.

---

## 6. Arquitectura Propuesta y 7. Secuencia de Implementación

1. **Ajustes mínimos locales (código):** Añadir `isSameOriginRequest(req)` a `POST /api/notifications/flush` y `timingSafeEqual` en `/api/cron/notifications-dispatch`; definir `vercel.json` si se habilita cron automático.
2. **Validación local completa:** Re-ejecutar `test_f03_e_fcm_transactional_outbox.mjs` (PG17), `test_f03_e_api_and_dispatcher_unit.mjs`, `test_f03_bloque1_httponly_web.mjs`, `tsc`, `eslint`, `next build`.
3. **Supabase Staging (`sfasatzcowqwrtgsbagh`):** Backup previo obligatorio → aplicar `20261215000006` (`83/83`) → verificar catálogo, ACL, RLS y pruebas `ROLLBACK`.
4. **Publicación & Vercel Preview:** Commit selectivo de BLOQUE 2 → push a `origin/staging` → configurar `FIREBASE_*` y `CRON_SECRET` en Vercel Preview → verificar HTTP real en Preview.

---

## 8. Plan de Pruebas y 9. Impacto sobre Android y Web

- **Pruebas:** PG17 `DB`+`DB_RB` (ya `PASS`), unitarias mock FCM + CSRF `403` + `CRON_SECRET`, Staging SQL `ROLLBACK`, y Preview HTTP real (`/api/mobile/device-tokens` con `DRIVER` Bearer `200`, `ios` `400`, `anon` `401`; `/api/notifications/flush` `OPERATOR` `200`, `DRIVER` `403`, cross-origin `403`; `/api/cron/notifications-dispatch` `CRON_SECRET` `200` / inválido `401`).
- **Impacto Web:** Central (`rides.ts`) ejecuta `triggerNotificationFlushBestEffort()` en segundo plano sin bloquear la UI; `HttpOnly` cookies y proxy `/api/supabase/*` permanecen intactos.
- **Impacto Android:** `apps/jat-driver` ya tiene `BffDeviceTokenRegistrar` y `PersistentEventDeduplicator` listos (`D-055`/`D-056`); la integración nativa `firebase_core` / `firebase_messaging` corresponde al **BLOQUE 3** posterior.

---

## 10. Recomendación

**Apto para autorizar implementación de ajustes mínimos + validación local + integración controlada en Staging/Preview de BLOQUE 2**, confirmando previamente: (a) si `/api/mobile/device-tokens` se restringe a `DRIVER` o se mantiene para cualquier usuario activo (`D-060`), y (b) disponibilidad de credenciales Firebase del proyecto Staging y `CRON_SECRET` para Vercel Preview.

---

## 11. Estado de Ejecución BLOQUE 2 (`2026-12-15`)

- **Correcciones implementadas (`D-062`):**
  1. `/api/mobile/device-tokens` (`POST`/`DELETE`) + `register_device_token_atomic` / `deactivate_device_token_atomic` restringidos a `DRIVER` activo (`403`/`42501`), con bloqueo de secuestro de tokens activos pertenecientes a otro `profile_id`.
  2. `POST /api/notifications/flush` protegido con `isSameOriginRequest(req)` (CSRF `403`).
  3. `/api/cron/notifications-dispatch` validado con `isValidCronSecret` (`crypto.timingSafeEqual` + verificación de longitud).
  4. `fcm-dispatcher.ts` con validación estructural de credenciales Firebase (`@` y `BEGIN/END PRIVATE KEY`), sin exposición de tokens/secretos en logs.
  5. `apps/jat-app/vercel.json` creado con cron `0 4 * * *` (compatible con Vercel Hobby tras fallo de build `931d576` con `*/5 * * * *`; el envío primario es inmediato vía `triggerNotificationFlushBestEffort()` en `rides.ts` → `POST /api/notifications/flush`, y `/api/cron/notifications-dispatch` protegido por `CRON_SECRET` actúa como respaldo diario).
- **Validaciones Locales (`PASS`):** `test_f03_e_api_and_dispatcher_unit.mjs`, `test_f03_bloque1_httponly_web.mjs`, `test_f03_e_fcm_transactional_outbox.mjs` (`F03_BLOQUE_E_PG17_ALL_PASS`), `tsc --noEmit` (`0`), `npm run lint` (`0` errores), `npm run build` (`39/39`).
- **Migración Staging (`sfasatzcowqwrtgsbagh`):** Respaldo `apps/jat-app/scratch/backups/staging_pre_f03_bloque2_fcm_outbox.sql` (`1,290,102` bytes) → `20261215000006` aplicada y verificada (`83/83`, RLS activo, trigger y ACL conformes).
- **Redeploy & QA HTTP Preview (`2026-12-16`, `dpl_6oqPkb7AqaXybQNYsWpnFqwAQ414` `Ready` en `816ba4d`):**
  - URL: `https://jatapp-49w0th8wk-daniel-murichis-projects.vercel.app/` (`0` reqs Prod, `FIREBASE_*` + `CRON_SECRET` + `sfasatzcowqwrtgsbagh` presentes en Preview).
  - Baseline Staging antes y después: `notification_outbox = 0`, `user_device_tokens = 0`.
  - **PASS (no autenticadas / secreto inválido):** `POST /api/mobile/device-tokens` (sin auth `401`), `GET /api/cron/notifications-dispatch` (sin auth `401` y `Bearer` inválido `401`), `POST /api/notifications/flush` (sin sesión `401`).
  - **PASS (autenticadas `OPERATOR` en Chrome `/operations`, ejecución `2026-12-16`):** `POST /api/notifications/flush` same-origin → **`200`** (`{"success":true,"ok":true,"configured":true,"claimed":0,"sent":0,"failed":0,"deactivatedTokens":0}`, `x-vercel-id: gru1::iad1::pm6nk-1797474889736-3b02aaf90097`); `POST /api/mobile/device-tokens` (`OPERATOR`, payload sintético Android) → **`403`** (`{"error":"Permiso denegado: solo el rol DRIVER puede registrar dispositivos."}`, `x-vercel-id: gru1::iad1::m55xl-1797474890749-d1a5e6595479`).
  - **Corrección local previa a reanudar pruebas B/C/D de FCM (`2026-12-16`):** Se implementó `GET /api/auth/me` (`requireActiveApiUser`, `Cache-Control: no-store`, sin tokens/cookies) y se migraron los consumidores cliente Web (`lib/services/auth.ts`, `admin/users`, `admin/settings`, `operations`, `admin/companies/[companyId]/account`, `rides.ts`, `settings.ts`, `driver-settlements.ts`, `company-account.ts`, `companies.ts`, `company-contracts.ts`, `executive-reports.ts`) fuera de `supabase.auth.getUser()` en navegador (`persistSession: false` + `HttpOnly`), resolviendo la etiqueta `Protegido` universal y el error de sesión en `/driver`. Validado localmente (`test_auth_me_and_httponly_clients.mjs`, `httponly_web`, `force_password_change 7/7`, `fcm_unit`, `flutter test 20/20`, `tsc`, `lint`, `next build 40/40`); pendiente autorización de commit/deploy Preview y QA en vivo.
    - **PRUEBA A (`POST /api/notifications/flush` cross-origin `403`):** **`BLOCKED`** — En navegador desde `https://jatapp-git-staging-daniel-murichis-projects.vercel.app` hacia `https://jatapp-49w0th8wk-daniel-murichis-projects.vercel.app`, la petición se envió con `sec-fetch-site: cross-site`, pero Chrome bloqueó la respuesta por CORS (`net::ERR_FAILED` sin `Access-Control-Allow-Origin`) ocultando el código HTTP del servidor, y Vercel Deployment Protection bloquea `curl` externo (`401`). *(Cubierto localmente en `test_f03_e_api_and_dispatcher_unit.mjs`.)*
    - **PRUEBAS B, C, D (`POST`/`DELETE /api/mobile/device-tokens` como `DRIVER`: `200`/`400`/`200`):** **`BLOCKED`** — Sin sesión `DRIVER` autenticada ni contraseña de `qa_driver_b1@motojat.test` en el repo (prohibido modificar cuentas o exponer tokens en logs). *(Cubierto localmente en PG17 `F03_BLOQUE_E_PG17_ALL_PASS`.)*
    - **PRUEBA E (`GET /api/cron/notifications-dispatch` con `CRON_SECRET` válido → `200`):** **`BLOCKED`** — `CRON_SECRET` reside exclusivamente en Vercel Preview (enmascarado; prohibido revelar secretos). *(Cubierto localmente en `test_f03_e_api_and_dispatcher_unit.mjs`.)*

---

## 12. Ejecución E2E Controlada en Vercel Preview + Supabase Staging (`2026-12-17`)

- **Script ejecutado:** `apps/jat-app/scratch/run_f03_bloque2_fcm_e2e.ps1` (SHA-256 verificado: `8BD39AA1D114A32CEB7B56F08166E401D9BBE8A761596366B020905946C7630D`).
- **Entornos:** Vercel Preview (`https://jatapp-rh6batb0i-daniel-murichis-projects.vercel.app`) + Supabase Staging (`sfasatzcowqwrtgsbagh`). Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo` intactos.
- **Resultados reales reportados (`ExitCode = 0`):**
  - **Prueba A — CSRF cross-origin (`POST /api/notifications/flush`):** **`PASS`** (`HTTP POST=403`, `Content-Type=application/json`).
  - **Prueba B — Registro `DRIVER` + rechazo `ios` (`POST /api/mobile/device-tokens`):** **`PASS`** (`POST=200`, `ios=400`).
  - **Prueba C — Anti-hijacking (`POST /api/mobile/device-tokens`):** **`PASS`** (`hijack=403`, `ownB=200`).
  - **Prueba D — Eliminación, aislamiento y ciclo de vida (`DELETE`/`POST /api/mobile/device-tokens`):** **`PASS`** (`delByB=200`, `delByA=200`, `reregA=200`).
  - **Prueba E — `CRON_SECRET` (`GET /api/cron/notifications-dispatch`):** **`BLOCKED` (deliberado por diseño)** (`noAuth=401 PASS`, `badAuth=401 PASS`, `validAuth=OMITIDO` por ventana TOCTOU sin `dry_run`).
  - **Prueba F — Integridad final en Staging:** **`PASS`** (`outbox=200`, `tokens=200`, `synth=200`).
- **Análisis de evidencia y alcance:**
  - *Protección CSRF, restricción a `DRIVER`, anti-hijacking y ciclo de vida (`A–D`):* confirmados directamente por los códigos HTTP y aserciones de BD integradas en el script auditado.
  - *Revocación de sesiones efímeras, ausencia de tokens sintéticos residuales y ausencia de registros en `notification_outbox`:* los códigos `outbox=200, tokens=200, synth=200` por sí solos solo acreditan respuestas HTTP `200`, pero la lógica fail-closed verificada del script (`8BD39AA1...`, `L790`) únicamente permite `F = PASS` y `ExitCode = 0` cuando `$allCreatedSessionsRevoked = $true`, `$cleanupErrors.Count = 0` y los tres conteos (`outbox`, `tokens`, `synth`) son `0`.
  - *Ausencia de envíos Firebase reales:* confirmada por no invocarse `/api/notifications/flush` con sesión autorizada en `A–D`, omitirse `validAuth` en `E`, y exigirse `notification_outbox = 0` para `F = PASS`.
- **Pendientes y estado de cierre:**
  - **Protección temporal de Vercel (`Protection Bypass for Automation`):** **revocada manualmente por el usuario** (confirmación expresa recibida).
  - **Prueba `E` (`validAuth`):** omitida deliberadamente por diseño (ventana TOCTOU sin `dry_run`); no constituye `FAIL` ni queda como pendiente de ejecución obligatoria en Preview. No se ejecutó prueba positiva de `CRON_SECRET` en Preview.
- **Estado formal del bloque:** **`FASE 03 — BLOQUE 2: CLOSED — PASS`** (`A–D PASS`, `E` omitida deliberadamente por diseño, `F PASS`, `ExitCode=0`, bypass temporal de Vercel revocado, Producción `kttrzfwgccsukwkgogox` y `apps/jat-demo` intactos).
- **Próximo bloque:** **`FASE 03 — BLOQUE 3: FCM FLUTTER / ANDROID DRIVER`** — iniciar con **DISCOVERY y auditoría diferencial** (sin modificar código, Firebase, Supabase ni Vercel hasta autorización expresa), respetando `D-055`, `D-056` y `D-060`, sin mapas/GPS ni ofertas de carreras.
