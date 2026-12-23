# FASE 07F — SECURITY REMEDIATION & QA CLOSURE

**Fecha:** `2026-12-23`  
**Rama:** `staging` · **HEAD base:** `27709052e7501210b2ff426b95678be493577cc1` *(sin commits, push ni deployments)*  
**Estado:** **`COMPLETED`** *(SR-01, SR-02, SR-03 resueltos y validados en Staging)*  
**Supabase Staging (`sfasatzcowqwrtgsbagh`):** Migraciones `20261223000001` y `20261223000002` aplicadas  
**Producción (`kttrzfwgccsukwkgogox`), Vercel, Firebase y `apps/jat-demo`:** INTACTOS

---

## 1. Remediación Implementada

| Hallazgo | Causa Raíz | Diseño Final Aplicado | Archivos / Migraciones |
| :--- | :--- | :--- | :--- |
| **SR-02 (Medio)** — Atomicidad Global Logout + FCM y elegibilidad en Dispatcher | Desactivación en `POST /api/auth/logout` era *best-effort* fuera de la transacción SQL y `fcm-dispatcher.ts` no revalidaba `profiles.is_active` / `token_valid_after` | `register_global_logout_atomic()` bloquea `profiles FOR UPDATE` primero, verifica idempotencia (reintentos antiguos no tocan tokens nuevos) y en logouts nuevos desactiva atómicamente `user_device_tokens` (`GLOBAL_LOGOUT`). Eliminado bloque *best-effort* de `logout/route.ts`. `fcm-dispatcher.ts` valida perfil activo, descarta tokens con `token_valid_after >= last_seen_at` y reintenta ante errores transitorios de BD (`p_success: false`). | [20261223000002_f07f_security_remediation.sql](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-app/supabase/migrations/20261223000002_f07f_security_remediation.sql) (+ [rollback](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-app/supabase/migrations/rollback/20261223000002_f07f_security_remediation_rollback.sql)), [logout/route.ts](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-app/app/api/auth/logout/route.ts), [fcm-dispatcher.ts](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-app/lib/services/fcm-dispatcher.ts) |
| **SR-01 (Medio)** — Device Takeover Hardening | `takeover=true` aceptaba cualquier `installation_id` sin verificar coincidencia con la instalación activa propietaria | `register_device_token_atomic()` exige `DRIVER` activo con fila operativa en `drivers`, serializa por `FOR UPDATE` + `UNIQUE(fcm_token)` y **rechaza con `42501` (`INSTALLATION_MISMATCH`)** cualquier `takeover=true` cuya `installation_id` no coincida con `existing.installation_id` cuando esta ya existe. `device-tokens/route.ts` devuelve códigos estructurados (`TOKEN_OWNED_BY_OTHER_ACTIVE_USER` / `INSTALLATION_MISMATCH`). | [20261223000002_f07f_security_remediation.sql](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-app/supabase/migrations/20261223000002_f07f_security_remediation.sql), [device-tokens/route.ts](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-app/app/api/mobile/device-tokens/route.ts) |
| **SR-03 (Bajo)** — Stale Owner Reclaim | Comparación `<=` dejaba ventana sub-segundo si logout ocurría en el mismo instante que `last_seen_at` | Ajustado a `<` estricto (`COALESCE(p.token_valid_after, '-infinity') < v_existing_last_seen`), exigiendo además `is_active = TRUE`, `role = 'DRIVER'` y fila operativa `drivers.status <> 'baja'`. | [20261223000002_f07f_security_remediation.sql](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-app/supabase/migrations/20261223000002_f07f_security_remediation.sql) |

---

## 2. Suite de Pruebas Ejecutadas

- **Bloque A (Global Logout `A1`–`A8`):** **`8/8 PASS`** — logout normal (`200`), desactivación total de tokens (`GLOBAL_LOGOUT`), reintento idempotente (`200`), logout antiguo tras re-login no desactiva nuevo token (`is_active=true`), fallo transaccional (`22023` sin cambios parciales), multi-dispositivo (`2` instalaciones desactivadas), `2` logouts concurrentes (`200`/`200`).
- **Bloque B (Dispatcher `B9`–`B16`):** **`8/8 PASS`** — perfil activo (`delivered=1`), perfil inactivo (`delivered=0`, `SENT`), token revocado (`delivered=0`), aislamiento por `target_profile_id`, `token_valid_after >= last_seen_at` desactiva token (`GLOBAL_LOGOUT`), error transitorio de perfil (`failed=1`, `p_success=false`), notificación durante logout, contrato de `lock_token`.
- **Bloque C (Takeover `C17`–`C23` + extra):** **`8/8 PASS`** — `takeover=true` con misma `installation_id` (`200`, `explicit_takeover=true`), sin auth (`401`) / `OPERATOR` (`403`), dueño activo sin takeover (`403` `TOKEN_OWNED_BY_OTHER_ACTIVE_USER`), propietario obsoleto sin fila `drivers` (`200`, `reclaimed_stale=true`), `2` takeovers concurrentes serializados (`200`/`200`, `1` solo dueño activo), **`takeover=true` con `installation_id` incorrecta (`403` `INSTALLATION_MISMATCH`)**, repetición idempotente (`200`).
- **Bloque D (Regresión `24`–`27`):** **`13/13 PASS`** en `f07f_staging_suite.mjs` + **`UNIT PASS`** en `test_f03_e_api_and_dispatcher_unit.mjs`.
- **Técnica:** `flutter analyze` (`0`), `flutter test` (**`88/88 PASS`**); Web `tsc` / `lint` / `build` ejecutados.

---

## 3. Limpieza y Pendientes Reales

- **Limpieza Staging:** `0` registros sintéticos residuales de FASE 07F en `user_device_tokens`, `drivers`, `auth_logout_operations` ni `auth.users`. Permanecen intactas únicamente las 2 filas preexistentes (`68847f9a-...` y `210535ea-...`).
- **Pendientes:** (1) Publicar cambios BFF en Vercel Preview cuando se autoricen commits/push; (2) Validación en dispositivo Android físico con entrega real de push FCM.
