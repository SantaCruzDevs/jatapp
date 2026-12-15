# FASE 03 — Discovery Técnico de Integración B2 + C + D en Supabase Staging

- **Fecha:** `2026-12-15`
- **Entorno objetivo:** Supabase Staging **`sfasatzcowqwrtgsbagh`** | Rama **`staging`** (`HEAD = 77868b5b1b03df3a11934d1570a26f8d3124f59c`)
- **Excluidos:** Supabase Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo`
- **Resultado:** **`STAGING_INTEGRATION_DISCOVERY_PASS`**

---

## 1. Verificación Git y Causa del `exit code 1` en Preflight BLOQUE D (Evidencia Comprobada)

- **Causa exacta del `exit code 1`:** En el preflight de BLOQUE D, el comando PowerShell `git status --short -- apps/jat-app/app/(dashboard)/operations/page.tsx` incluyó `(dashboard)` sin comillas; PowerShell 5.1 interpretó `(dashboard)` como subexpresión/comando (`CommandNotFoundException: The term 'dashboard' is not recognized...`) antes de invocar `git status`. Previamente en la misma línea, `git branch --show-current` (`staging`) y `git rev-parse HEAD` (`77868b5b1b03df3a11934d1570a26f8d3124f59c`) ejecutaron con éxito.
- **Estado Git real verificado:**
  - `branch`: `staging` | `HEAD` local = `origin/staging` = `77868b5b1b03df3a11934d1570a26f8d3124f59c` (`0` commits de diferencia).
  - **Archivos tracked modificados (`8`):** `7` documentos en `AIProjectMemory/` + `apps/jat-app/app/(dashboard)/operations/page.tsx` (BLOQUE D).
  - **Archivos untracked nuevos de B2/C/D (`9`):** `3` migraciones (`20261215000003..05`), `3` rollbacks, `3` scripts PG17 (`test_f03_b2*`, `test_f03_c*`, `test_f03_d*`), más los reportes en `AIProjectMemory/`.
  - **Integridad:** `0` archivos perdidos o sobrescritos; `apps/jat-demo` y archivos untracked preexistentes (`BLOCK4A_*`, `NEXT_SESSION_v*`, `d052_*`, `lab/`, `scratch/`, etc.) intactos.

---

## 2. Auditoría de Migraciones, Rollbacks y Hashes SHA-256 (Evidencia Comprobada)

| Orden | Bloque | Migración | SHA-256 Migración | Rollback | SHA-256 Rollback |
| :---: | :---: | :--- | :--- | :--- | :--- |
| **1** | **B2** | `20261215000003_f03_b2_rpc_authorization_hardening.sql` | `FE0D545D01EFAF7E11247D581E0DD26E5B06111A83E50A41A886C5161B5DBE35` | `20261215000003_f03_b2_rpc_authorization_hardening_rollback.sql` | `285B59561BA74E31E273388F2D3FC936AC544ED5DDCF48CA29D032BF1758F280` |
| **2** | **C** | `20261215000004_f03_c_rls_and_data_access_hardening.sql` | `6C0252FC4B27A7231AAC7F1DF693AFEEF67B350ABC7EABF67DBF04112B33D25E` | `20261215000004_f03_c_rls_and_data_access_hardening_rollback.sql` | `960DCDE920D0417797E3D45D7CD468924965BF75F0BB6A1175CBD68C5D1F9950` |
| **3** | **D** | `20261215000005_f03_d_realtime_rides_publication.sql` | `CEB5417D4CFE8868986066839854E3A9F847F2DD0050E2B4E5FD52C4F7E9ECF9` | `20261215000005_f03_d_realtime_rides_publication_rollback.sql` | `E1E1B20B4B1827658F8DDDB9BEB497F186F3276226AADF3CF18D8FB99B3B4665` |

- **Dependencias:** `B2` debe aplicarse antes de `C` para garantizar que `reassign_ride_driver_atomic`, `confirm_ride_fare_atomic` y `assign_corporate_favorite_driver_atomic` validen `is_active_account()` y allowlists antes de endurecer `ride_timeline`. `D` no tiene conflictos con `B2`/`C`. Todas las funciones helper (`is_active_account()`, `get_user_role()`, `has_permission(varchar)`) existen ya en Staging (`OWNER postgres`, `SECURITY DEFINER`, `search_path=public, pg_temp`).

---

## 3. Estado Real de Supabase Staging (`sfasatzcowqwrtgsbagh`, `BEGIN READ ONLY`)

- **Historial de migraciones:** **`79/79`** aplicadas (`20260904000000` .. `20261215000002`). Ninguna de `20261215000003..05` está aplicada.
- **Estado B2 en Staging:** `reassign_ride_driver_atomic`, `confirm_ride_fare_atomic` y `assign_corporate_favorite_driver_atomic` tienen `has_is_active = f`, `exec_svc = t`, `search_path = "public, pg_temp, auth"`.
- **Estado C en Staging:** `ride_timeline` tiene `authenticated` `S/I/U/D = t/t/t/t` y 4 políticas `{public}` (`select`, `insert`, `update`, `delete`); `driver_settlement_items` tiene `authenticated` `t/f/f/f` y 4 políticas `{public}` (incluyendo 3 residuales de escritura).
- **Estado D en Staging:** `pg_publication_tables` para `supabase_realtime` tiene **`0` filas**; `rides` tiene `relreplident = 'd'` y `relrowsecurity = t`.
- **Hallazgo:** `0` conflictos de esquema; Staging coincide exactamente con el baseline esperado previo a B2 + C + D.

---

## 4. Plan Detallado de Integración en Staging

### 4.1 Secuencia recomendada de despliegue
1. **Preflight y Backup:** Confirmar `sfasatzcowqwrtgsbagh`, SHA-256 de los 6 archivos SQL y generar backup completo recuperable (`pg_dump` pre-B2/C/D).
2. **Aplicar migraciones en orden estricto:** `20261215000003` (**B2**) → `20261215000004` (**C**) → `20261215000005` (**D**) y registrar en `supabase_migrations.schema_migrations` (`82/82`).
3. **Commit selectivo y Push a `origin/staging`:** Incluir exclusivamente los archivos autorizados de B2 + C + D (`operations/page.tsx`, 3 migraciones, 3 rollbacks, 3 tests PG17 y documentación ProjectBrain) para disparar Vercel Preview.

### 4.2 Validaciones obligatorias post-despliegue
- **SQL (`BEGIN READ ONLY` / `ROLLBACK` en Staging):**
  - **B2:** `proowner=postgres`, `proconfig=["search_path=public, pg_temp"]`, `exec_anon=f`, `exec_service_role=f`, `exec_authenticated=t`, `has_is_active=t` en las 3 RPCs.
  - **C:** `ride_timeline` (`auth_s/i/u/d = t/t/f/f`, 2 políticas `authenticated`), `driver_settlement_items` (`t/f/f/f`, 1 política `authenticated`), pruebas transaccionales `ROLLBACK` de `SELECT`/`INSERT` por rol y 6 RPCs `SECURITY DEFINER`.
  - **D:** `pg_publication_tables` (`supabase_realtime` = `['public.rides']` únicamente) y `relreplident = 'd'`.
- **HTTP PostgREST (`/rest/v1/rpc/*` y tablas):** `anon` (`401`), `service_role` (`403`/`42501` en RPCs B2), `DRIVER` intentando `INSERT` en `ride_timeline` (`403`/`42501`), `OPERATOR` sin `rides.reassign` (`403`).
- **Vercel Preview E2E:** Confirmar `NEXT_PUBLIC_SUPABASE_URL` apuntando exclusivamente a `sfasatzcowqwrtgsbagh`; `/operations` y `/driver` alcanzando `SUBSCRIBED` sin listener `user_permissions`, `Case A` cancelación y prueba `Driver A → Driver B`.

### 4.3 Riesgos y Procedimiento de Rollback
- **Riesgos:** (1) `Driver A` desplazado en reasignación no recibe Realtime (`RT-F02-02`, cubierto por polling hasta BLOQUE E); (2) cambios de `user_permissions` en `/operations` se refrescan vía polling `60s`/`visibilitychange` y se validan en DB (`42501`).
- **Rollback ordenado (orden inverso):** `20261215000005_rollback.sql` (**D**) → `20261215000004_rollback.sql` (**C**) → `20261215000003_rollback.sql` (**B2**), más revert del commit en `origin/staging` si aplica.

---

## 5. Conclusión

**`STAGING_INTEGRATION_DISCOVERY_PASS`** — Staging (`sfasatzcowqwrtgsbagh`) está en `79/79`, sin conflictos ni bloqueos, listo para autorizar backup + integración controlada de **B2 + C + D**.
