# HANDOFF_PACKET.md — Paquete de Contexto Autocontenido (Sanitizado)

> **Advertencia obligatoria:** Ante cualquier contradicción, prevalecen las decisiones aprobadas de `DECISIONS.md` y la evidencia actual del repositorio. Las propuestas no constituyen decisiones aprobadas.
> **Protocolo IDP obligatorio:** `BRAIN_BOOT` → `IMPLEMENTATION DISCOVERY` (consultar `IMPLEMENTATION_INVENTORY.md` + código/DB real) → `IMPACT ANALYSIS` → `DESIGN` → `AUTHORIZED IMPLEMENTATION` → `TESTING` → `DOCUMENTATION` → `HANDOFF`.

- **Fecha de generación:** 2026-12-15
- **Baseline y estado Git confirmado:** Rama `staging` @ `e744ff56b5e61a7acbabcaba537a65cf2653df45` (`origin/staging` sincronizada `0/0`). Cambios locales sin commit: `apps/jat-app/lib/services/drivers.ts`, `20261215000001_f03_a_reactivate_driver_hardening.sql`, su rollback seguro, `test_f03_a_reactivate_driver_hardening.mjs`, y documentos en `AIProjectMemory/` (preservando archivos preexistentes `BLOCK4A_*`, `lab/`, `scratch/`, `d052_*`).
- **Estado de ambientes:**
  - **Supabase Staging (`sfasatzcowqwrtgsbagh`):** PostgreSQL 17.12, **`78/78`** migraciones aplicadas hasta `20261215000001_f03_a_reactivate_driver_hardening.sql` (`FASE 03 / BLOQUE A`).
  - **Vercel Preview:** `dpl_3dtAfx46U8FUy9xZdh9k4nohkkjr` (`Ready`, aún sin el cambio local de `drivers.ts`).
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
  - HTTP real (`POST /rest/v1/rpc/reactivate_driver`): `anon` → `401` (`42501`); `service_role` (UUID inexistente) → `400` (`P0001`).
- **Dictamen Bloque A:** **`STAGING_BLOQUE_A_PARTIAL`** — BD Staging protegida; pendiente commit/deploy a Vercel Preview de `drivers.ts` + prueba HTTP con JWT `DRIVER`/`SUPERADMIN` y E2E `/drivers`.

---

## 3. Estado de FASE 03 (Bloques B–F Pendientes) y Siguiente Paso

- **Bloques pendientes (`FASE03_REMEDIATION_DESIGN.md` / `FASE03_REMEDIATION_TEST_PLAN.md`):**
  - **Bloque B:** Endurecer `assign_ride_driver_atomic`, `update_ride_status_atomic`, `request_ride_surcharge_atomic`, `create_driver_settlement_atomic` (`is_active_account()`, quitar `COALESCE(..., 'OPERATOR')`, preservar 80/20).
  - **Bloque C:** Restringir `ride_timeline_insert_policy` a Central y limpiar políticas residuales de `driver_settlement_items`.
  - **Bloque D:** Publicar `public.rides` en `supabase_realtime` (`REPLICA IDENTITY DEFAULT`).
  - **Bloque E:** FCM Transactional Outbox (`user_device_tokens`, `notification_outbox` con `FOR UPDATE SKIP LOCKED`) + Dual Transport `D-055`.
  - **Bloque F:** RPCs `check_ride_ticket_eligible` y `get_driver_cash_summary`.
- **Riesgo menor detectado:** `apps/jat-app/app/(dashboard)/drivers/page.tsx` (`L798`, `L823`) incluye `'CEO'` en el filtro UI (sin impacto en BD; limpieza pendiente de autorización).
- **Siguiente paso recomendado:** Autorizar commit/deploy de Bloque A a `staging` (para cerrar verificación E2E en Vercel Preview) o autorizar implementación local + PG17 de **BLOQUE B**.
