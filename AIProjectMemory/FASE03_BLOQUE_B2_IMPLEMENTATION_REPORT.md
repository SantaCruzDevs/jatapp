# FASE 03 — BLOQUE B2: Informe de Implementación y Validación Local

- **Fecha:** `2026-12-15`
- **Rama / HEAD base:** `staging` / `77868b5b1b03df3a11934d1570a26f8d3124f59c` *(sin commits ni pushes)*
- **Ámbito:** Exclusivamente local (`apps/jat-app`); `apps/jat-demo`, Supabase Staging (`sfasatzcowqwrtgsbagh`) y Producción (`kttrzfwgccsukwkgogox`) intactos.
- **Conclusión:** **`LOCAL_B2_PASS`**

---

## 1. Artefactos Creados

| Tipo | Archivo | SHA-256 |
| :--- | :--- | :--- |
| **Migración B2** | `apps/jat-app/supabase/migrations/20261215000003_f03_b2_rpc_authorization_hardening.sql` | `FE0D545D01EFAF7E11247D581E0DD26E5B06111A83E50A41A886C5161B5DBE35` |
| **Rollback exacto B2** | `apps/jat-app/supabase/migrations/rollback/20261215000003_f03_b2_rpc_authorization_hardening_rollback.sql` | `285B59561BA74E31E273388F2D3FC936AC544ED5DDCF48CA29D032BF1758F280` |
| **Suite PG17** | `apps/jat-app/scripts/test_f03_b2_rpc_authorization_hardening.mjs` | N/A |

*(No se modificó código TypeScript ni UI en `apps/jat-app`; los 3 consumidores `rides.ts:478`, `rides.ts:593` y `corporate-rides.ts:453` ya capturan errores `42501`.)*

---

## 2. Resumen de Endurecimiento Implementado

1. **`public.reassign_ride_driver_atomic(UUID, UUID, VARCHAR, TEXT)`:**
   - Exige `auth.uid() IS NOT NULL` y rechaza `auth.role() = 'service_role'` (`42501`).
   - Exige `public.is_active_account() IS TRUE` (`is_active = TRUE` y `iat >= token_valid_after`, `42501`).
   - Elimina el fallback `NULL -> 'OPERATOR'`; allowlist explícita `('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')` (`42501`) y exige `public.has_permission('rides.reassign') IS TRUE` para `SUPERVISOR`/`OPERATOR`.
   - `OWNER TO postgres`, `SET search_path = public, pg_temp`, `REVOKE ALL FROM PUBLIC, anon, service_role`, `GRANT EXECUTE TO authenticated`.

2. **`public.confirm_ride_fare_atomic(UUID, NUMERIC)`:**
   - Exige `auth.uid() IS NOT NULL`, rechaza `auth.role() = 'service_role'` y exige `public.is_active_account() IS TRUE` (`42501`).
   - Allowlist explícita `('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')` (`42501`).
   - `OWNER TO postgres`, `SET search_path = public, pg_temp`, `REVOKE ALL FROM PUBLIC, anon, service_role`, `GRANT EXECUTE TO authenticated`.

3. **`public.assign_corporate_favorite_driver_atomic(UUID, UUID)`:**
   - Exige `auth.uid() IS NOT NULL`, rechaza `auth.role() = 'service_role'` y exige `public.is_active_account() IS TRUE` (`42501`).
   - Allowlist explícita `('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR', 'CLIENT_USER')` (elimina la rama `ELSE` abierta).
   - Para `CLIENT_USER`: resuelve `v_root_company_id` y exige `company_users.is_active = TRUE`, `root_company_id = v_root_company_id` y `corporate_role IN ('PRIMARY_ADMIN', 'REQUESTER')` (rechaza `LEGACY_SHARED` y membresías inactivas con `42501`); si es `REQUESTER`, exige `v_ride.customer_id IS NOT DISTINCT FROM cu.customer_id` y asignación `ACTIVE` en `company_user_branches` para sucursales (`company_id <> root_company_id`).
   - `OWNER TO postgres`, `SET search_path = public, pg_temp`, `REVOKE ALL FROM PUBLIC, anon, service_role`, `GRANT EXECUTE TO authenticated`.

---

## 3. Rollback Exacto vs Rollback de Emergencia

- **Rollback exacto implementado (`20261215000003_f03_b2_rpc_authorization_hardening_rollback.sql`):** restaura 1:1 las definiciones históricas (`20261116120000` y `20261027000002`), `OWNER TO postgres`, `search_path = public, pg_temp, auth` y los ACL previos exactos (`authenticated` y `service_role`, sin `PUBLIC` ni `anon`).
- **Rollback de emergencia (bloqueo total — documentado, no aplicado por defecto):** en caso de requerir cierre total inmediato ante un incidente tras revertir código, ejecutar `REVOKE ALL ON FUNCTION ... FROM PUBLIC, anon, authenticated, service_role;` sobre las 3 firmas hasta aplicar un *forward-fix*.

---

## 4. Resultados de Pruebas (Diferenciados por Entorno)

### 4.1 PostgreSQL 17 Local (`DB` — `test_f03_b2_rpc_authorization_hardening.mjs`) — **PASS (`FASE03_BLOQUE_B2_LOCAL_PG17_PASS`)**
- **ACL post-B2:** `prosecdef = true`, `owner = postgres`, `search_path = public, pg_temp`, `exec_anon = false`, `exec_service_role = false`, `pub_exec = false`, `exec_authenticated = true` en las 3 RPCs.
- **`reassign_ride_driver_atomic`:** `OPERATOR` con `rides.reassign` y `ADMIN` `PASS`; rechazo (`42501`/`permission denied`) para `anon`, `service_role`, `service_role` spoofeado, `sub` ausente, `is_active = false`, JWT revocado, rol `NULL` (sin fallback `OPERATOR`), usuario inexistente, `DRIVER`, `CLIENT_USER`, `SUPERVISOR` sin permiso y `OPERATOR` sin permiso.
- **`confirm_ride_fare_atomic`:** `OPERATOR` y `SUPERVISOR` `PASS` (incluye recálculo `total_fare`); rechazo para `anon`, `service_role`, `is_active = false`, JWT revocado, `DRIVER`, `CLIENT_USER` y rol `NULL`.
- **`assign_corporate_favorite_driver_atomic`:** `CLIENT_USER` `PRIMARY_ADMIN` (matriz), `CLIENT_USER` `REQUESTER` (sucursal asignada `ACTIVE`) y Central `OPERATOR` (`capacity_full`) `PASS`; rechazo para `anon`, `service_role`, `is_active = false`, JWT revocado, `DRIVER`, rol `NULL`, empresa ajena (`PRIMARY_ADMIN B`), membresía `company_users.is_active = false`, `LEGACY_SHARED`, `REQUESTER` con `customer_id` ajeno y `REQUESTER` en sucursal no asignada.
- **Regresiones:** Bloque A (`reactivate_driver` rechazando `OPERATOR`) y Bloque B (`assign_ride_driver_atomic` rechazando `service_role`) `PASS`.

### 4.2 PostgreSQL 17 Local (`DB_RB` — Rollback exacto) — **PASS**
- Estado inicial capturado -> aplicada migración B2 (`exec_service_role = false`, `exec_authenticated = true`) -> aplicado rollback B2 -> `assert.deepEqual(postRbMeta, preB2Meta)` **1:1 PASS** (mismo `def_norm_md5`, `owner = postgres`, `proconfig`, `effective_acl` y privilegios `exec_anon = false`, `exec_authenticated = true`, `exec_service_role = true`, `pub_exec = false`).

### 4.3 Validación de Aplicación (`apps/jat-app`) — **PASS**
- `npx tsc --noEmit`: `exit 0`.
- `npm run lint`: `exit 0` (`0` errores, `5` warnings preexistentes en `login/page.tsx` y `admin/users/page.tsx`).
- `npm run build` (`Next.js 16.3.8 Turbopack`): `exit 0`.

### 4.4 Pruebas Pendientes (Fuera de Alcance Local)
- Despliegue y verificación HTTP/SQL en Supabase Staging (`sfasatzcowqwrtgsbagh`).
- E2E en navegador sobre Vercel Preview para los 3 flujos (`reassignRideDriver`, `confirmRideFare`, `createCorporateRide`).
- Implementación de **BLOQUE C** (desbloqueado en diseño tras B2, pendiente de autorización expresa).
