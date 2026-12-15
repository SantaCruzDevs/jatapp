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
  - **Bloque B2 (`LOCAL_B2_PASS` — Validado localmente, pendiente Staging):** `20261215000003_f03_b2_rpc_authorization_hardening.sql` (`FE0D545D...`) + rollback exacto (`285B5956...`) validados en PG17 (`DB` + `DB_RB` 1:1, `FASE03_BLOQUE_B2_LOCAL_PG17_PASS`), regresiones A/B y `tsc/lint/build` `PASS` (`FASE03_BLOQUE_B2_IMPLEMENTATION_REPORT.md`).
  - **Bloque C (`LOCAL_C_PASS` + `LOCAL_C_INTEGRATION_COMPLETE` — Validado localmente, pendiente Staging):** `20261215000004_f03_c_rls_and_data_access_hardening.sql` (`6C0252FC...`) + rollback exacto (`960DCDE9...`) validados en PG17 (`DB` + `DB_RB` 1:1, `FASE03_BLOQUE_C_LOCAL_PG17_PASS`), 6 RPCs `SECURITY DEFINER` verificadas transaccionalmente (`ROLLBACK`), regresiones A/B/B2 y `tsc/lint/build` `PASS` (`FASE03_BLOQUE_C_IMPLEMENTATION_REPORT.md`).
  - **Bloque D (`LOCAL_D_PASS` — Validado localmente, pendiente Staging):** `20261215000005_f03_d_realtime_rides_publication.sql` (`CEB5417D...`) + rollback idempotente (`E1E1B20B...`) + limpieza listener `user_permissions` en `operations/page.tsx` validados en PG17 (`DB` + `DB_RB` 1:1, `FASE03_BLOQUE_D_LOCAL_PG17_PASS`), regresiones A/B/B2/C y `tsc/lint/build` `PASS` (`FASE03_BLOQUE_D_IMPLEMENTATION_REPORT.md`).
  - **Bloque E:** FCM Transactional Outbox (`user_device_tokens`, `notification_outbox` con `FOR UPDATE SKIP LOCKED`) + Dual Transport `D-055`.
  - **Bloque F:** RPCs `check_ride_ticket_eligible` y `get_driver_cash_summary`.
- **Riesgo menor detectado:** `apps/jat-app/app/(dashboard)/drivers/page.tsx` (`L798`, `L823`) incluye `'CEO'` en el filtro UI (sin impacto en BD; limpieza pendiente de autorización).
- **Siguiente paso recomendado:** Autorizar backup + integración controlada de **BLOQUE B2 + C + D** en Supabase Staging + Vercel Preview (`FASE03_STAGING_INTEGRATION_DISCOVERY_REPORT.md`, `STAGING_INTEGRATION_DISCOVERY_PASS`), o iniciar discovery de **BLOQUE E**.
