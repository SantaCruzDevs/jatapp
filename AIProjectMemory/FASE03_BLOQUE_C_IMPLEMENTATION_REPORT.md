# FASE 03 — BLOQUE C: Informe de Implementación y Validación Local

- **Fecha:** `2026-12-15`
- **Rama / HEAD base:** `staging` / `77868b5b1b03df3a11934d1570a26f8d3124f59c` *(sin commits ni pushes)*
- **Ámbito:** Exclusivamente local (`apps/jat-app`); `apps/jat-demo`, Supabase Staging (`sfasatzcowqwrtgsbagh`) y Producción (`kttrzfwgccsukwkgogox`) intactos.
- **Conclusión:** **`LOCAL_C_PASS`**

---

## 1. Artefactos Creados

| Tipo | Archivo | SHA-256 |
| :--- | :--- | :--- |
| **Migración C** | `apps/jat-app/supabase/migrations/20261215000004_f03_c_rls_and_data_access_hardening.sql` | `6C0252FC4B27A7231AAC7F1DF693AFEEF67B350ABC7EABF67DBF04112B33D25E` |
| **Rollback exacto C** | `apps/jat-app/supabase/migrations/rollback/20261215000004_f03_c_rls_and_data_access_hardening_rollback.sql` | `960DCDE920D0417797E3D45D7CD468924965BF75F0BB6A1175CBD68C5D1F9950` |
| **Suite PG17** | `apps/jat-app/scripts/test_f03_c_rls_and_data_access_hardening.mjs` | N/A |

*(No se modificó código TypeScript/UI en `apps/jat-app`; los 3 consumidores de `addTimelineEvent` en `rides.ts:239,391,450` conservan su operación legítima.)*

---

## 2. Cambios Implementados

### 2.1 `public.ride_timeline` (`SEC-F02-04`, `OBS-C-01`, `D-060`)
- `REVOKE ALL ON TABLE public.ride_timeline FROM PUBLIC, anon;`
- `REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE public.ride_timeline FROM authenticated;`
- `GRANT SELECT, INSERT ON TABLE public.ride_timeline TO authenticated;`
- Eliminadas políticas `ride_timeline_update_policy` y `ride_timeline_delete_policy`.
- **`ride_timeline_insert_policy` (`FOR INSERT TO authenticated`):** exige `public.is_active_account()`, `public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')` y `actor_id = auth.uid()`.
- **`ride_timeline_select_policy` (`FOR SELECT TO authenticated`):** exige `public.is_active_account()` y (`SUPERADMIN..OPERATOR` o `EXISTS (SELECT 1 FROM public.rides r WHERE r.id = ride_timeline.ride_id)`), aprovechando `rides_select_policy` sin recursión.

### 2.2 `public.driver_settlement_items` (`SEC-F02-05`, `D-048`)
- `REVOKE ALL ON TABLE public.driver_settlement_items FROM PUBLIC, anon;`
- `REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE public.driver_settlement_items FROM authenticated;`
- `GRANT SELECT ON TABLE public.driver_settlement_items TO authenticated;`
- Eliminadas las 3 políticas residuales de escritura (`driver_settlement_items_insert_policy`, `update_policy`, `delete_policy`) y reafirmada `driver_settlement_items_select_policy` (`TO authenticated`, `is_active_account()`).

---

## 3. Resultados de Pruebas (Diferenciados por Entorno)

### 3.1 PostgreSQL 17 Local (`DB` — `test_f03_c_rls_and_data_access_hardening.mjs`) — **PASS (`FASE03_BLOQUE_C_LOCAL_PG17_PASS`)**
- **ACL y RLS:** `ride_timeline` (`rls=true`, `force=false`, `anon=f/f/f/f`, `authenticated=t/t/f/f`, solo `select` + `insert` policies) y `driver_settlement_items` (`rls=true`, `anon=f/f/f/f`, `authenticated=t/f/f/f`, solo `select` policy).
- **`SELECT` sin recursión:** `SUPERVISOR` ve `3/3`; `DRIVER 1` ve `1/3` (solo propia); `PRIMARY_ADMIN` A ve `2/3` (solo Empresa A); `REQUESTER` A1 ve `1/3` (solo `customer_id` propio); cuenta inactiva y JWT revocado ven `0/3`.
- **`INSERT` directo `ride_timeline`:** `OPERATOR` y `SUPERVISOR` con `actor_id = auth.uid()` `PASS`; rechazo (`42501`/`row-level security`) para `actor_id = NULL`, `actor_id` ajeno, `DRIVER`, `CLIENT_USER` y cuenta inactiva. `UPDATE` y `DELETE` por `authenticated` (`SUPERADMIN`) rechazados (`permission denied`).
- **RPCs `SECURITY DEFINER`:** `DRIVER` vía `request_ride_surcharge_atomic` y `update_ride_status_atomic`, y `REQUESTER` vía `assign_corporate_favorite_driver_atomic`, siguen insertando en `ride_timeline` correctamente.
- **`driver_settlement_items`:** `SUPERVISOR` ve `2/2`, `DRIVER 1` ve `1/2`, `CLIENT_USER` ve `0/2`; `INSERT`/`DELETE` directo rechazado (`permission denied`).
- **Regresiones:** BLOQUES **A**, **B** y **B2** `PASS`.

### 3.2 PostgreSQL 17 Local (`DB_RB` — Rollback exacto) — **PASS**
- Estado previo capturado -> aplicada migración C (`3` políticas) -> aplicado rollback C -> `assert.deepEqual(postRbMeta, preCMeta)` **1:1 PASS** (mismas `8` políticas exactas, `roles`, `cmd`, `qual`, `with_check` y privilegios `ride_timeline` `t/t/t/t`, `driver_settlement_items` `t/f/f/f`).

### 3.3 Validación de Aplicación (`apps/jat-app`) — **PASS**
- `npx tsc --noEmit`: `exit 0`.
- `npm run lint`: `exit 0` (`0` errores, `5` warnings preexistentes).
- `npm run build` (`Next.js 16.3.8 Turbopack`): `exit 0`.
- *Nota:* No se ejecutaron pruebas unitarias/E2E adicionales contra Supabase remoto ni navegador.

---

## 4. Hallazgos Pendientes y Riesgos Residuales

- **`OBS-C-02` (informativa, fuera de alcance C):** `public.driver_settlements` conserva `INSERT/UPDATE/DELETE` para `authenticated` (controlado por RLS `SUPERADMIN/ADMIN`) por métodos legacy en `driver-settlements.ts:737,776`.
- **Pendiente de despliegue:** Aplicar `BLOQUE B2` (`20261215000003`) y `BLOQUE C` (`20261215000004`) en Supabase Staging cuando se autorice, y ejecutar pruebas HTTP/Preview.

---

## 5. Verificación Complementaria de Integración (6 RPCs `SECURITY DEFINER` post-BLOQUE C)

Ejecutada en PostgreSQL 17 local con migraciones `A + B + B2 + C` aplicadas y cada prueba aislada en transacción `BEGIN ... ROLLBACK` (`0` mutaciones persistentes en `public.ride_timeline` tras finalizar):

| RPC `SECURITY DEFINER` | Rol invocador | `ride_id` | `actor_id` (`= auth.uid()`) | `event_title` insertado | Resultado |
| :--- | :--- | :--- | :--- | :--- | :---: |
| `assign_ride_driver_atomic` | `OPERATOR` (`...0004`) | `...0001` | `...0004` | `Motoquero Asignado` | **PASS (1 fila)** |
| `update_ride_status_atomic` | `DRIVER` (`...0005`) | `...0002` | `...0005` | `En Camino / En Curso` | **PASS (1 fila)** |
| `request_ride_surcharge_atomic` | `DRIVER` (`...0005`) | `...0002` | `...0005` | `Sobrecargo Solicitado` | **PASS (1 fila)** |
| `reassign_ride_driver_atomic` | `OPERATOR` (`...0004`) | `...0002` | `...0004` | `Carrera Reasignada` | **PASS (1 fila)** |
| `confirm_ride_fare_atomic` | `OPERATOR` (`...0004`) | `...0003` | `...0004` | `Tarifa Cotizada y Confirmada` | **PASS (1 fila)** |
| `assign_corporate_favorite_driver_atomic` | `CLIENT_USER` `REQUESTER` (`...0008`) | `...0004` | `...0008` | `Motoquero Favorito Asignado` | **PASS (1 fila)** |

- **`sync_offline_ride_atomic` (`20261209000002` v20):** **Excluida** — verificado que la definición vigente no referencia ni inserta en `public.ride_timeline`.
- **Confirmación técnica:** Las restricciones directas sobre `authenticated` (`ride_timeline_insert_policy` restringida a Central y `REVOKE UPDATE/DELETE`) no interfieren con ninguna de las 6 RPCs porque todas ejecutan como `OWNER postgres` (`BYPASSRLS`) con `relforcerowsecurity = false`, preservando trazabilidad y reglas de negocio.
- **Conclusión de integración local:** **`LOCAL_C_INTEGRATION_COMPLETE`**.
