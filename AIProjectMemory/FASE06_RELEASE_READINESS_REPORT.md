# FASE 06 — RELEASE READINESS & PROMOTION MANIFEST

- **Fecha:** `2026-12-22`
- **Rama / HEAD:** `staging` @ `866dd4c309e4d4977d3e34ccad2eb8c937cf5675` (`origin/staging` sincronizada: `0 ahead, 0 behind`)
- **Entorno verificado:** Local + Supabase Staging (`sfasatzcowqwrtgsbagh`, `86/86` migraciones)
- **Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo`:** Intactos, no tocados
- **Dictamen:** **`READY FOR SELECTIVE COMMITS`** *(Para `origin/staging` + Vercel Preview. La promoción futura a Producción queda `READY WITH CONDITIONS` sujeta a verificación `READ-ONLY` de `schema_migrations` y backup en `kttrzfwgccsukwkgogox`)*

---

## 1. Matriz de las 28 Migraciones Pendientes de Verificación/Promoción en Producción

Todas las `28` migraciones (`20261125000001`..`20261222000001`) están **aplicadas en Staging (`86/86`)** y cuentan con **script de rollback (`28/28`)**. En Producción (`kttrzfwgccsukwkgogox`) no se ha verificado aún `schema_migrations` por restricción de alcance.

| # | Migración | Funcionalidad / Objetos SQL | Rollback | Compat. WebApp actual | Riesgo Prod |
|---|---|---|---|---|---|
| 1 | `20261125000001_corporate_hierarchy_and_identity.sql` | Jerarquía corporativa (`companies`, `company_users`) | Sí | Requerida | Medio |
| 2 | `20261125000002_canonical_contracts_and_tariffs_resolution.sql` | Contratos y resolución canónica de tarifas | Sí | Requerida | Medio |
| 3 | `20261125000003_profile_login_aliases.sql` | Aliases de login por NIT/correo | Sí | Requerida | Bajo |
| 4 | `20261202000001_rbac_users_lifecycle_hardening.sql` | Ciclo de vida perfiles + `protect_profile_security_columns()` | Sí | Requerida | Medio |
| 5 | `20261202000002_sec_inv_03_rls_and_jwt_cutoff_hardening.sql` | `is_active_account()` + 11 políticas RLS `token_valid_after` | Sí | Requerida | Alto (auth) |
| 6 | `20261203000001_fix_get_driver_display_names_return_type.sql` | Fix tipo retorno `get_driver_display_names` | Sí | Requerida | Bajo |
| 7 | `20261206000001_auth_login_rate_limits.sql` | Rate limit login (`auth_login_rate_limits`) | Sí | Requerida | Bajo |
| 8 | `20261209000001_block4a_corporate_memberships_and_invitations.sql` | Membresías e invitaciones corporativas | Sí | Requerida | Medio |
| 9 | `20261209000002_block4a_corporate_isolation_and_offline_v20.sql` | Aislamiento corporativo + `corporate_tickets_requester_v` | Sí | Requerida | Medio |
| 10 | `20261209000003_block4a_3_company_invitations_lifecycle.sql` | Ciclo vida invitaciones corporativas | Sí | Requerida | Medio |
| 11 | `20261209000004_block4a_5_corporate_portal_hardening.sql` | Hardening portal corporativo | Sí | Requerida | Bajo |
| 12 | `20261209000005_block4b_1_rides_history_indexes.sql` | Índices historial corporativo | Sí | Requerida | Bajo |
| 13 | `20261210000001_block4e_1_corporate_users_management.sql` | `update_company_requester_atomic` | Sí | Requerida | Bajo |
| 14 | `20261210000002_block1_identity_hardening.sql` | Hardening `set_driver_availability_atomic`, `assign_ride_driver_atomic` | Sí | Requerida | Medio |
| 15 | `20261210000003_p0_01_register_company_payment_tax_mode.sql` | Pagos corporativos + `tax_mode` | Sí | Requerida | Medio |
| 16 | `20261214000001_p0_01_1_effective_tax_mode_fifo.sql` | FIFO bitemporal pagos corporativos | Sí | Requerida | Medio |
| 17 | `20261214000002_p0_04_global_closing_tax_and_overpayments.sql` | Corte mensual bitemporal + sobrepagos | Sí | Requerida | Medio |
| 18 | `20261214000003_p0_03_closing_persistence_and_annual_p0_04.sql` | Cierre anual + snapshots | Sí | Requerida | Medio |
| 19 | `20261214000004_p0_05_void_and_closed_rectification.sql` | Anulación y rectificación de pagos `CLOSED` | Sí | Requerida | Medio |
| 20 | `20261215000001_f03_a_reactivate_driver_hardening.sql` | Hardening `reactivate_driver` | Sí | Requerida | Bajo |
| 21 | `20261215000002_f03_b_rpc_authorization_hardening.sql` | Hardening RPCs carrera y liquidación | Sí | Requerida | Medio |
| 22 | `20261215000003_f03_b2_rpc_authorization_hardening.sql` | Hardening `reassign_ride_driver_atomic` | Sí | Requerida | Bajo |
| 23 | `20261215000004_f03_c_rls_and_data_access_hardening.sql` | Hardening RLS `ride_timeline`, `driver_settlement_items` | Sí | Requerida | Bajo |
| 24 | `20261215000005_f03_d_realtime_rides_publication.sql` | Publicación Realtime `public.rides` | Sí | Requerida | Bajo |
| 25 | `20261215000006_f03_e_fcm_transactional_outbox.sql` | Outbox FCM + `device_fcm_tokens` | Sí | Requerida | Medio |
| 26 | `20261215000007_f03_f_driver_support_rpcs.sql` | `check_ride_ticket_eligible`, `get_driver_cash_summary` | Sí | Requerida Driver | Bajo |
| 27 | `20261216000001_d063_driver_movil_number_assignment_and_edit.sql` | `movil_number` auto/manual + `update_driver_movil_number_atomic` | Sí | Requerida | Medio |
| 28 | `20261222000001_f05_a_global_logout_session_cutoff.sql` | `auth_logout_operations`, `register_global_logout_atomic`, `is_session_valid_for_cutoff`, `is_active_account()` (`session_id`) | Sí | **Obligatoria antes del deploy Web FASE 05** | Alto (auth) |

*Orden recomendado:* Estricto orden cronológico `1 → 28` tras auditoría `READ-ONLY` de `schema_migrations` y backup completo en Producción.

---

## 2. Inventario Individual de `apps/jat-driver` (`92 ??` + `4 M` = `96` archivos)

| Grupo | Cantidad | Archivos | Fases |
|---|---|---|---|
| **Código de aplicación (`lib/`)** | `47` (`44 ??`, `3 M`) | `lib/main.dart`, `lib/app/{app,router}.dart`, `lib/core/{config,errors,network,storage,theme,widgets}/*`, `lib/features/auth/*` (`auth_controller.dart`, `bff_auth_service.dart`, `must_change_password_screen.dart` `M`), `lib/features/home/*`, `lib/features/notifications/*`, `lib/features/rides/*`, `lib/features/shell/*`, `lib/features/history/*`, `lib/features/tickets/*`, `lib/features/balance/*` | FASE 01, 03 (Bloques 1,3,4,5), 04 (Etapas 6–9), 05 (Bloques A–C) |
| **Tests (`test/`)** | `14` (`13 ??`, `1 M`) | `auth_and_session_test.dart` (`M`), `design_system_test.dart`, `driver_availability_test.dart`, `driver_balance_test.dart`, `driver_tickets_test.dart`, `env_config_test.dart`, `fase05_session_security_test.dart`, `notifications_fcm_test.dart`, `ride_completion_test.dart`, `ride_start_action_test.dart`, `ride_surcharge_test.dart`, `rides_realtime_and_resync_test.dart`, `router_and_fcm_navigation_test.dart`, `shell_and_history_test.dart` | FASE 01, 03, 04, 05 (`75/75 PASS`) |
| **Assets (`assets/fonts/`)** | `6` (`??`) | `Inter-{OFL.txt,Variable.ttf}`, `JetBrainsMono-{OFL.txt,Variable.ttf}`, `Outfit-{OFL.txt,Variable.ttf}` | FASE 03 Bloque 5 Etapa 1 |
| **Configs & Android** | `28` (`??`) | `.gitignore`, `.metadata`, `analysis_options.yaml`, `pubspec.yaml`, `pubspec.lock`, `devtools_options.yaml`, `android/{build.gradle.kts,gradle.properties,settings.gradle.kts,.gitignore,gradle/wrapper/gradle-wrapper.properties,app/...}` (`16` archivos Android/res/manifest/MainActivity) | FASE 01 + 03 Bloque 3 |
| **Documentación** | `1` (`??`) | `apps/jat-driver/README.md` | FASE 01 |
| **Generados / Scratch / Locales** | `0` | Ninguno (`build/`, `.dart_tool/`, `google-services.json` excluidos por `.gitignore`) | — |

---

## 3. Auditoría de `.gitignore`

- **Diff actual:** añade `.vercel` y `.env*` al final de `.gitignore` raíz.
- **Verificación `git check-ignore -v`:**
  - `apps/jat-app/.env.example`: **NO ignorado** (ya está tracked en Git, se versiona normalmente).
  - `apps/jat-app/.env.local`, `.env.staging`, `.env.development.local`, `.vercel`: **ignorados correctamente**.
  - Ningún archivo necesario para CI/CD está oculto.
- **Propuesta opcional no bloqueante:** añadir `!.env.example` debajo de `.env*` si en el futuro se crean nuevos `.env.example` en otros paquetes.

---

## 4. Auditoría `SECURITY DEFINER` (Staging `READ-ONLY` sobre `sfasatzcowqwrtgsbagh`)

- **Propietario, `prosecdef` y `search_path`:** `is_active_account`, `is_session_valid_for_cutoff`, `register_global_logout_atomic` tienen `owner = postgres`, `prosecdef = t`, `proconfig = {"search_path=public, pg_temp"}`.
- **Permisos `CREATE` (anti-shadowing):** `has_schema_privilege` sobre `public` y `auth` para `PUBLIC`, `anon`, `authenticated` y `service_role` = **`false`** en todos los casos. Cero riesgo de shadowing de objetos en `public` o `auth`. Todas las referencias dentro de las funciones están cualificadas (`public.profiles`, `public.auth_logout_operations`, `auth.sessions`).
- **`GRANT` / `REVOKE` efectivos:**
  - `register_global_logout_atomic` e `is_session_valid_for_cutoff`: `EXECUTE` exclusivo `service_role = t` (`PUBLIC/anon/authenticated = f`).
  - `is_active_account`: `authenticated = t`, `service_role = t` (`PUBLIC/anon = f`).

---

## 5. Manifiesto de Commits Selectivos (Sin `git add .` ni `git add -A`)

1. **Commit 1 (`feat/security(jat-app): add FASE 05 session cutoff and Bloque F RPCs`):**
   - `.gitignore`
   - `apps/jat-app/supabase/migrations/20261215000007_f03_f_driver_support_rpcs.sql`
   - `apps/jat-app/supabase/migrations/rollback/20261215000007_f03_f_driver_support_rpcs_rollback.sql`
   - `apps/jat-app/supabase/migrations/20261222000001_f05_a_global_logout_session_cutoff.sql`
   - `apps/jat-app/supabase/migrations/rollback/20261222000001_f05_a_global_logout_session_cutoff_rollback.sql`
   - `apps/jat-app/lib/auth/require-active-user.ts`
   - `apps/jat-app/app/api/auth/logout/route.ts`
   - `apps/jat-app/app/api/auth/force-password-change/route.ts`
   - *Justificación:* `F05_BLOQUE_A_PG17_ALL_PASS`, `F03_BLOQUE_F_PG17_ALL_PASS`, `tsc`/`lint`/`build` `40/40`, Staging `86/86` + `STAGING_F05_BLOQUE_A_E2E_ALL_PASS`.
2. **Commit 2 (`test(jat-app): update auth suites and add Bloque F & FASE 05 PG17 tests`):**
   - `apps/jat-app/scripts/test_f03_bloque1_force_password_change.mjs`
   - `apps/jat-app/scripts/test_f03_bloque1_httponly_web.mjs`
   - `apps/jat-app/scripts/test_f03_f_driver_support_rpcs.mjs`
   - `apps/jat-app/scripts/test_f05_a_global_logout_session_cutoff.mjs`
3. **Commit 3 (`feat(jat-driver): implement Android Driver FASE 03-05`):**
   - Los `96` archivos de `apps/jat-driver/` (`lib/`, `test/`, `assets/`, `android/`, configs, `README.md`).
   - *Justificación:* `flutter analyze` `0`, `flutter test` `75/75 PASS`, QA Staging `PASS`.
4. **Commit 4 (`docs(memory): update ProjectBrain for FASE 03-06`):**
   - `AIProjectMemory/` seleccionado (`DECISIONS.md`, `ROADMAP.md`, `IMPLEMENTATION_INVENTORY.md`, `NEXT_SESSION.md`, `HANDOFF_PACKET.md`, reportes `FASE03_*`..`FASE06_*`).
5. **Excluidos (preservar localmente sin versionar):** `apps/jat-app/scratch/`, `apps/jat-app/lab/block4a/`, `apps/jat-app/scripts/d052_*.sql`, `apps/jat-app/scripts/dry_run_block4a_reconciliation.mjs`, `apps/jat-app/AGENTS.md`, `apps/jat-app/CLAUDE.md`, `apps/jat-demo/`.

---

## 6. Matriz de Release y Rollback

1. **En `staging` / Vercel Preview (inmediato tras autorización):** BD Staging ya está en `86/86` → ejecutar Commits 1–4 → `git push origin staging` → verificar Preview `Ready` → smoke test `/login`, `/api/auth/me`, `/api/auth/logout`, `/operations` → compilar APK Staging.
2. **En Producción futura (requiere autorización independiente):** (1) `READ-ONLY` `schema_migrations` + backup; (2) aplicar migraciones faltantes hasta `20261222000001` **antes** del deploy Web; (3) deploy Vercel Production; (4) smoke test `200`/`401` y logs; (5) distribuir APK Producción; (6) monitoreo de `401`/`503`.
3. **Rollback:** BD vía `rollback/20261222000001_f05_a_global_logout_session_cutoff_rollback.sql` + `git revert` en Git (nunca `reset` destructivo).

---

## 7. Dictamen Final

**`READY FOR SELECTIVE COMMITS`** *(para rama `staging` y Vercel Preview; promoción a Producción queda **`READY WITH CONDITIONS`**)*.
