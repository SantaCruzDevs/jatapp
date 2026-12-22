# FASE 03 — Informe de Validación Funcional Integrada en Staging

- **Fecha:** `2026-12-15`
- **Entorno validado:** Supabase Staging **`sfasatzcowqwrtgsbagh`** (`82/82` migraciones) + Vercel Preview **`dpl_2Y2qrnKCVTeGBUt9sWNKkcZfz8VB`** (`https://jatapp-p6egfqd7o-daniel-murichis-projects.vercel.app/` / alias `https://jatapp-git-staging-daniel-murichis-projects.vercel.app/`)
- **Rama y commit integrado:** `staging` @ `51c99b1e0130ed35354d25461beb31ffcc080e7d`
- **Excluidos e intactos:** Supabase Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo` (`0` modificaciones)
- **Resultado final:** **`FASE03_FUNCTIONAL_VALIDATION_PASS`**

---

## 1. Migraciones y Hashes Verificados (Staging `82/82`)

| Bloque | Versión | Migración | SHA-256 / Referencia | Commit |
| :---: | :---: | :--- | :--- | :---: |
| **A** | `20261215000001` | `20261215000001_f03_a_reactivate_driver_hardening.sql` | Validado en `sfasatzcowqwrtgsbagh` (`78/78`) | `f9fc45b` |
| **B** | `20261215000002` | `20261215000002_f03_b_rpc_authorization_hardening.sql` | `B404839D...` (`79/79`) | `77868b5` |
| **B2** | `20261215000003` | `20261215000003_f03_b2_rpc_authorization_hardening.sql` | `FE0D545D01EFAF7E11247D581E0DD26E5B06111A83E50A41A886C5161B5DBE35` (rollback `285B59561BA74E31E273388F2D3FC936AC544ED5DDCF48CA29D032BF1758F280`) | `51c99b1` |
| **C** | `20261215000004` | `20261215000004_f03_c_rls_and_data_access_hardening.sql` | `6C0252FC4B27A7231AAC7F1DF693AFEEF67B350ABC7EABF67DBF04112B33D25E` (rollback `960DCDE920D0417797E3D45D7CD468924965BF75F0BB6A1175CBD68C5D1F9950`) | `51c99b1` |
| **D** | `20261215000005` | `20261215000005_f03_d_realtime_rides_publication.sql` | `CEB5417D4CFE8868986066839854E3A9F847F2DD0050E2B4E5FD52C4F7E9ECF9` (rollback `E1E1B20B4B1827658F8DDDB9BEB497F186F3276226AADF3CF18D8FB99B3B4665`) | `51c99b1` |

---

## 2. Resultados Funcionales Consolidados (Bloques A–F de Validación)

### Bloque A — Reactivación de conductores (`reactivate_driver`)
- **Staging + Preview (`f9fc45b`, `dpl_5eZsqdk88wBy7BYuUVp8fjyqwz4u`) + Regresión (`51c99b1`):** `anon` rechazado (`401`), `DRIVER`/`OPERATOR` rechazados (`403`/`42501`), `SUPERADMIN` operando `/drivers` (`200`), PG17 `DB`+`DB_RB` `PASS`. **Estado: PASS.**

### Bloque B — RPC Authorization (`assign_ride_driver_atomic`, `update_ride_status_atomic`, `request_ride_surcharge_atomic`, `create_driver_settlement_atomic`)
- **Staging HTTP + PG17 + Regresión (`51c99b1`):** `anon = 401`, `service_role = 403` (`42501`), concurrencia dual en `assign_ride_driver_atomic` sobre `ride1Id` (`okCount = 1`, `failCount = 1`), `request_ride_surcharge_atomic` y `update_ride_status_atomic` como `DRIVER B` `PASS`. **Estado: PASS.**

### Bloque B2 — RPC Authorization (`reassign_ride_driver_atomic`, `confirm_ride_fare_atomic`, `assign_corporate_favorite_driver_atomic`)
- **PG17 (`DB` + `DB_RB` 1:1) + Staging HTTP (`JWT` reales en `task-8229`):**
  - `reassign_ride_driver_atomic`: `OPERATOR` con `rides.reassign` `PASS` (`200`); `OPERATOR` sin permiso (`42501`), `DRIVER` (`42501`), `anon` (`401`), `service_role` (`403`) rechazados.
  - `confirm_ride_fare_atomic`: `OPERATOR` `PASS` (`200`); cuenta `is_active = false` (`42501`), JWT revocado (`iat < token_valid_after`, `42501`), `anon` (`401`), `service_role` (`403`) rechazados.
  - `assign_corporate_favorite_driver_atomic`: `anon = 401`, `service_role = 403` en Staging HTTP; aislamiento empresarial y sucursales validado en PG17 (`FASE03_BLOQUE_B2_LOCAL_PG17_PASS`). **Estado: PASS.**

### Bloque C — Data Access Hardening (`ride_timeline`, `driver_settlement_items`)
- **PG17 (`DB` + `DB_RB` 1:1 + 6 RPCs `SECURITY DEFINER` `LOCAL_C_INTEGRATION_COMPLETE`) + Staging HTTP/SQL (`task-8229`):**
  - `DRIVER B` vía RPC (`request_ride_surcharge_atomic`, `update_ride_status_atomic`) registra eventos en `ride_timeline` con `actor_id = drvBUser.id` (`tlBCount = 5`); `DRIVER A` ve `0` filas de la carrera de `DRIVER B` (`tlACount = 0`).
  - `INSERT` directo por `DRIVER` en `ride_timeline` rechazado (`42501`); `UPDATE` y `DELETE` directos por `OPERATOR` rechazados (`42501`).
  - `anon` rechazado (`401`) en `ride_timeline` y `driver_settlement_items`. **Estado: PASS.**

### Bloque D — Realtime (`public.rides` en `supabase_realtime`)
- **Vercel Preview (`/operations`, `dpl_2Y2qrnKCVTeGBUt9sWNKkcZfz8VB`):** `SUPERADMIN` HTTP `200`, `0` errores de consola en navegación (`74/74` requests OK), WebSocket `wss://sfasatzcowqwrtgsbagh.supabase.co/realtime/v1/websocket` (`open`), canal `realtime:realtime-rides-kanban` (`public.rides`, `event: "*"`) con `Subscribed to PostgreSQL`.
- **Realtime Live WebSocket con 3 JWT reales (`task-8229`):** `OPERATOR` (`opEvents = 4`), `DRIVER B` (`drvBEvents = 3`) y `DRIVER A` (`drvAEventsOnReassign = 0` tras reasignar `A → B`, comportamiento esperado `RT-F02-02`), más reconexión limpia de canal `OPERATOR` sin duplicados. `user_permissions`, `drivers` y `ride_timeline` fuera de `supabase_realtime`. **Estado: PASS.**

### Bloque E — Settlement Isolation (`driver_settlement_items` — `STAGING_E_AND_F_SQL_PASS`)
- **Prueba transaccional `BEGIN ... ROLLBACK` en Staging (`sfasatzcowqwrtgsbagh`):**
  - `DRIVER 1` ve solo su propio item (`v_cnt = 1`) y `0` del `DRIVER 2`.
  - `DRIVER 2` ve solo su propio item (`v_cnt = 1`) y `0` del `DRIVER 1`.
  - `INSERT`, `UPDATE` y `DELETE` directos sobre `driver_settlement_items` rechazados (`insufficient_privilege`). **Estado: PASS.**

### Bloque F — Corporate Isolation (`D-048`, `D-053` — `STAGING_E_AND_F_SQL_PASS`)
- **Prueba transaccional `BEGIN ... ROLLBACK` en Staging (`sfasatzcowqwrtgsbagh`):**
  - `PRIMARY_ADMIN A` visualiza las `2` carreras de `QA_CORP_A`; `PRIMARY_ADMIN B` visualiza `0`.
  - `REQUESTER 1` (`v_cust1`) visualiza solo `1` carrera (`v_r1`), `0` carreras de `v_cust2` y `0` registros de `company_settlements`. **Estado: PASS.**

---

## 3. Incidencias, Reintentos Fallidos y Estado de Limpieza

- **`task-8213`..`task-8225` (4 intentos previos fallidos en setup sintético):** `SUPERADMIN` protegido contra desactivación por `enforce_profile_update_security()`, y columnas `NOT NULL` en `drivers` (`vehicle_type`, `vehicle_plate`, `zone`). Resueltos en `task-8229` (`exit code 0`), con limpieza ejecutada en `finally` en todos los intentos.
- **`task-8235` (cancelada):** parser PowerShell con `/` sobrante dejó `$dbUrl = $null` (`psql` intentó conexión por defecto sin alcanzar Staging ni ejecutar `INSERT`). Corregido con validación explícita (`sfasatzcowqwrtgsbagh` obligatorio, rechazo de vacío, `localhost` y Producción).
- **Verificación de limpieza (`BEGIN READ ONLY`):** `qa_auth_users = 0`, `total_drivers = 20`, `total_rides = 1`, `total_companies = 3`, `total_settlements = 0`, `idle_in_tx_sessions = 0`. *(Nota: `ride_financial_events = 14` conserva el rastro append-only generado por `trg_capture_ride_financial_event` durante `task-8229`, sin filas operativas remanentes; cuenta `SUPERADMIN` intacta.)*

---

## 4. Pruebas Pendientes (Fuera de Alcance B2/C/D)

- Implementación y pruebas de **BLOQUE E** (FCM Transactional Outbox) y **BLOQUE F** de remediación (`check_ride_ticket_eligible`, `get_driver_cash_summary`), además de la futura app Flutter (`apps/jat-driver`).
- Inspección visual interactiva adicional en navegador desde sesión `DRIVER` en `/driver` (cubierta en esta validación mediante 2 clientes WebSocket/JWT reales `DRIVER A` y `DRIVER B`).
