# FASE 03 — Informe de Integración en Supabase Staging (`B2 + C + D`)

- **Fecha:** `2026-12-15`
- **Entorno integrado:** Supabase Staging **`sfasatzcowqwrtgsbagh`** (PostgreSQL `17.12`) + Vercel Preview **`dpl_2Y2qrnKCVTeGBUt9sWNKkcZfz8VB`**
- **Commit publicado:** `51c99b1e0130ed35354d25461beb31ffcc080e7d` en `origin/staging` (`77868b5..51c99b1`)
- **Excluidos:** Supabase Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo` (intactos)
- **Resultado:** **`STAGING_B2_C_D_PASS`**

---

## 1. Backup Obligatorio Pre-Integración

- **Archivo:** `apps/jat-app/scratch/backups/staging_pre_f03_b2_c_d_20261215.dump`
- **Tamaño:** `1,416,101` bytes
- **SHA-256:** `9EEDF71FAAFC7BF15C07EC2ABC731132EE0A4460F9724F11D3B05A551ABBCB91`
- **Verificación (`pg_restore --list`):** Archivo `CUSTOM` válido (`TOC Entries: 1769`, `Dumped from database version: 17.12`, `2026-12-15 18:20:24 UTC`).

---

## 2. Migraciones Aplicadas en Staging (`82/82` en `supabase_migrations.schema_migrations`)

| Orden | Versión | Archivo | SHA-256 | Estado |
| :---: | :---: | :--- | :--- | :---: |
| **1 (B2)** | `20261215000003` | `20261215000003_f03_b2_rpc_authorization_hardening.sql` | `FE0D545D01EFAF7E11247D581E0DD26E5B06111A83E50A41A886C5161B5DBE35` | **Aplicada** |
| **2 (C)** | `20261215000004` | `20261215000004_f03_c_rls_and_data_access_hardening.sql` | `6C0252FC4B27A7231AAC7F1DF693AFEEF67B350ABC7EABF67DBF04112B33D25E` | **Aplicada** |
| **3 (D)** | `20261215000005` | `20261215000005_f03_d_realtime_rides_publication.sql` | `CEB5417D4CFE8868986066839854E3A9F847F2DD0050E2B4E5FD52C4F7E9ECF9` | **Aplicada** |

---

## 3. Evidencias de Validación en Staging

### 3.1 SQL y Catálogo (`sfasatzcowqwrtgsbagh`)
- **B2 (`80/80`):** `reassign_ride_driver_atomic`, `confirm_ride_fare_atomic` y `assign_corporate_favorite_driver_atomic` verificadas con `prosecdef = t`, `owner = postgres`, `proconfig = {"search_path=public, pg_temp"}`, `exec_anon = f`, `exec_auth = t`, `exec_svc = f`, `pub_exec = f`, `has_is_active = t`.
- **C (`81/81`):** `ride_timeline` con `relrowsecurity = t`, `relforcerowsecurity = f`, `anon_s = f`, `auth_s/i/u/d = t/t/f/f`, 2 políticas `{authenticated}` (`select`, `insert`); `driver_settlement_items` con `t/f/f/f` y 1 política `{authenticated}` (`select`). Prueba transaccional `ROLLBACK` (`STAGING_BLOQUE_C_SQL_TESTS_PASS`) confirmó `0` filas en `ride_timeline` sin claims, `UPDATE`/`DELETE` denegados en `ride_timeline` e `INSERT` denegado en `driver_settlement_items`.
- **D (`82/82`):** `pg_publication_tables` para `supabase_realtime` contiene **únicamente `public.rides`** (`user_permissions`, `drivers`, `ride_timeline` fuera); `rides.relreplident = 'd'` (`DEFAULT`) y `relrowsecurity = t`.

### 3.2 Regresiones HTTP PostgREST (`A + B + B2 + C`) — `STAGING_HTTP_REGRESSIONS_PASS`
- `reactivate_driver`: `anon = 401`.
- `assign_ride_driver_atomic`, `update_ride_status_atomic`, `request_ride_surcharge_atomic`, `create_driver_settlement_atomic`: `anon = 401`, `service_role = 403`.
- `reassign_ride_driver_atomic`, `confirm_ride_fare_atomic`, `assign_corporate_favorite_driver_atomic`: `anon = 401`, `service_role = 403`.
- `ride_timeline` y `driver_settlement_items`: `anon_select = 401`, `anon_insert = 401`.

### 3.3 Aplicación y Vercel Preview (`dpl_2Y2qrnKCVTeGBUt9sWNKkcZfz8VB`)
- **Validaciones locales previas al commit:** `npx tsc --noEmit` (`exit 0`), `npm run lint` (`exit 0`, `0` errores), `npm run build` (`exit 0`).
- **Vercel Preview (`51c99b1`):** Estado `Ready` (`22s`) en `https://jatapp-p6egfqd7o-daniel-murichis-projects.vercel.app/` y alias `https://jatapp-git-staging-daniel-murichis-projects.vercel.app/operations`.
- **Inspección `/operations` autenticado (`SUPERADMIN`):** HTTP `200`, `0` errores de consola en navegación (`74/74` requests OK; solo `favicon.ico` 404 en hard reload), `rest/v1/rides`, `rest/v1/ride_timeline` y `rest/v1/user_permissions` `200`.
- **Supabase Realtime en Preview:** WebSocket `wss://sfasatzcowqwrtgsbagh.supabase.co/realtime/v1/websocket` (`readyState: 1`, `open`), canal `realtime:realtime-rides-kanban` (`public.rides`, `event: "*"`) con respuesta `phx_reply status: "ok"` y `Subscribed to PostgreSQL`.

---

## 4. Pendientes Explícitos (No Ejecutados en esta Fase)

- Pruebas E2E operativas en navegador de flujo completo `Driver A → Driver B` y latencia Realtime desde sesión `DRIVER` en `/driver`.
- Inicio de **BLOQUE E** (FCM Transactional Outbox), sujeto a autorización expresa.
