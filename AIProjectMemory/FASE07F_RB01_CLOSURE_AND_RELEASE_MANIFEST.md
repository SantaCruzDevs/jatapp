# FASE 07F — CIERRE DE RB-01 Y MANIFIESTO DE PUBLICACIÓN

**Fecha:** `2026-12-23`  
**Rama:** `staging` · **HEAD / `origin/staging`:** `27709052e7501210b2ff426b95678be493577cc1` (`0 0`)  
**Dictamen Final:** **`PASS`** *(RB-01 cerrado y validado en PG17 aislado; listo para revisión y autorización de commits selectivos)*  
**Producción (`kttrzfwgccsukwkgogox`), Vercel, `apps/jat-demo` y archivos históricos untracked:** INTACTOS

---

## 1. Diagnóstico y Corrección de RB-01 (Bloque A)

- **Diagnóstico:** [20261223000002_f07f_security_remediation.sql](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-app/supabase/migrations/20261223000002_f07f_security_remediation.sql) modificó dos funciones (`register_global_logout_atomic()` y `register_device_token_atomic()`), pero su rollback solo restauraba la primera.
- **Corrección:** Actualizado [20261223000002_f07f_security_remediation_rollback.sql](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-app/supabase/migrations/rollback/20261223000002_f07f_security_remediation_rollback.sql) para restaurar exactamente ambas funciones:
  1. `register_global_logout_atomic()` al estado exacto de `20261222000001_f05_a_global_logout_session_cutoff.sql` (`OWNER TO postgres`, `REVOKE PUBLIC/anon/authenticated`, `GRANT service_role`).
  2. `register_device_token_atomic()` al estado exacto de `20261223000001_f07f_fcm_device_token_lifecycle.sql` (`OWNER TO postgres`, `REVOKE PUBLIC/anon/service_role`, `GRANT authenticated`).
  - Sin eliminar columnas ni índices de `20261223000001` y sin tocar migraciones históricas ni Staging.

---

## 2. Validación de Rollback en PG17 Aislado (Bloque B)

Ejecutado en contenedor PostgreSQL 17 efímero aislado (`jatapp_f07f_rb_pg17`, eliminado tras la prueba; **Staging no fue tocado**):
- **Antes de `20261223000002` (`20261223000001` + `20261222000001`):**
  - `register_device_token_atomic` MD5: `b79e8898e3cd0f493698fc856acb866f` (`{postgres=X/postgres,authenticated=X/postgres}`)
  - `register_global_logout_atomic` MD5: `ee1168188f9433addd156fd669eacc50` (`{postgres=X/postgres,service_role=X/postgres}`)
- **Tras `20261223000002`:**
  - `register_device_token_atomic` MD5: `bde04046d01c066b4381a40aeb942fa6`
  - `register_global_logout_atomic` MD5: `842c245e5ea7b42d0bb4d3470c6b5582`
- **Tras `20261223000002_f07f_security_remediation_rollback.sql`:**
  - `register_device_token_atomic` MD5: **`b79e8898e3cd0f493698fc856acb866f`** *(coincidencia 100% exacta)*
  - `register_global_logout_atomic` MD5: **`ee1168188f9433addd156fd669eacc50`** *(coincidencia 100% exacta)*
  - Columnas `installation_id`, `revoked_at`, `revocation_reason` (`3/3`) e índice `idx_user_device_tokens_profile_install_active` (`1/1`) **preservados**.

---

## 3. Regresión y Estado de Staging (Bloque C)

- **Unit/API Dispatcher (`test_f03_e_api_and_dispatcher_unit.mjs`):** **`UNIT PASS`**.
- **Flutter (`apps/jat-driver`):** `flutter analyze` **`No issues found!`**, `flutter test` **`88/88 All tests passed!`**.
- **Web (`apps/jat-app`):** `npx tsc --noEmit` (`0`), `npm run lint` (`0` errores, `5` warnings preexistentes), `npm run build` (`45/45`, `0` errores).
- **Supabase Staging (`sfasatzcowqwrtgsbagh`, `BEGIN READ ONLY; ... ROLLBACK;`):** Migraciones `20261222000001`, `20261223000001` y `20261223000002` aplicadas; `user_device_tokens` (`total_tokens = 2`, `active_tokens = 0` tras limpieza autorizada de `68847f9a-...-f02d`), `0` residuos sintéticos de FASE 07F.

---

## 4. Estado Git y Manifiesto Selectivo de Publicación (Bloque D)

- **Git actual:** Rama `staging`, `HEAD = origin/staging = 27709052e7501210b2ff426b95678be493577cc1` (`0 0`), `0` staged.

### A. Manifiesto FASE 07F (Commits propuestos cuando se autoricen)

| Archivo | Estado Git | Motivo de inclusión |
| :--- | :---: | :--- |
| `apps/jat-app/supabase/migrations/20261223000001_f07f_fcm_device_token_lifecycle.sql` | Nuevo (`??`) | Migración lifecycle FCM (`installation_id`, rotación, stale owner, takeover) |
| `apps/jat-app/supabase/migrations/20261223000002_f07f_security_remediation.sql` | Nuevo (`??`) | Remediación SR-01, SR-02, SR-03 |
| `apps/jat-app/supabase/migrations/rollback/20261223000001_f07f_fcm_device_token_lifecycle_rollback.sql` | Nuevo (`??`) | Rollback de `20261223000001` |
| `apps/jat-app/supabase/migrations/rollback/20261223000002_f07f_security_remediation_rollback.sql` | Nuevo (`??`) | Rollback corregido de `20261223000002` (cierre RB-01) |
| `apps/jat-app/app/api/mobile/device-tokens/route.ts` | Modificado (`M`) | Soporte `installation_id`/`takeover` + códigos `403` |
| `apps/jat-app/lib/services/fcm-dispatcher.ts` | Modificado (`M`) | Validación de perfil activo y `token_valid_after` en despacho |
| `apps/jat-app/scripts/test_f03_e_api_and_dispatcher_unit.mjs` | Modificado (`M`) | Mock actualizado para validación de `profiles` en dispatcher |
| `apps/jat-driver/lib/core/errors/app_exception.dart` | Modificado (`M`) | `DeviceTokenConflictException` |
| `apps/jat-driver/lib/features/notifications/domain/fcm_contract.dart` | Modificado (`M`) | `InstallationIdentityStore` y contrato `DeviceTokenRegistrar` |
| `apps/jat-driver/lib/features/notifications/data/bff_device_token_registrar.dart` | Modificado (`M`) | Envío `installation_id`/`takeover` y mapeo `403` |
| `apps/jat-driver/lib/features/notifications/application/notification_controller.dart` | Modificado (`M`) | Manejo `403` sin reintento y `confirmDeviceTakeover()` |
| `apps/jat-driver/test/*` (11 archivos excluyendo `env_config_test.dart`) | Modificados (`M`) | Stubs `DeviceTokenRegistrar` + nuevos tests en `notifications_fcm_test.dart` |
| `AIProjectMemory/FASE07F_*.md` (6 informes FASE 07F) | Nuevos (`??`) | Auditorías, remediación, verificación temporal y cierre RB-01 |
| `AIProjectMemory/{IMPLEMENTATION_INVENTORY,NEXT_SESSION,HANDOFF_PACKET}.md` | Modificados (`M`) | Memoria operativa actualizada |

### B. Cambios Ajenos a FASE 07F (Preservados para decisión separada)
- **FASE 07D/07E:** `apps/jat-driver/lib/core/config/env_config.dart`, `apps/jat-driver/test/env_config_test.dart` (M-02) y reportes `AIProjectMemory/FASE07{C,D,E}_*.md`.
- **Históricos untracked:** `AIProjectMemory/BLOCK4A_*`, `AIProjectMemory/NEXT_SESSION_v*`, `AIProjectMemory/FASE06_STAGING_POST_PUSH_VALIDATION_REPORT.md`, `apps/jat-app/{AGENTS.md,CLAUDE.md,lab/,scratch/}`, `apps/jat-app/scripts/d052_*`, `apps/jat-app/scripts/dry_run_block4a_reconciliation.mjs` (conservar íntegramente fuera del commit).

---

## 5. Observaciones Restantes y Siguiente Paso

- **Observación:** Ninguna observación técnica bloqueante pendiente en FASE 07F.
- **Siguiente paso:** Revisar el manifiesto y autorizar explícitamente los commits selectivos y `git push origin staging` para actualizar Vercel Preview y proceder a la validación final en dispositivo Android físico.
