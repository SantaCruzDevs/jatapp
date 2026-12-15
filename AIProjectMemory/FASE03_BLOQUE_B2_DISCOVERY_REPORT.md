# FASE 03 — BLOQUE B2: Discovery, Impacto y Diseño de Endurecimiento de RPCs

- **Fecha:** `2026-12-15`
- **Entorno de referencia:** Supabase Staging `sfasatzcowqwrtgsbagh` (`READ-ONLY`, `79/79` migraciones) | Rama `staging` (`HEAD = 77868b5b1b03df3a11934d1570a26f8d3124f59c`)
- **Alcance:** Exclusivamente lectura, análisis de compatibilidad y diseño (sin modificar código, migraciones ni bases de datos).
- **Origen:** Hallazgos detectados en la auditoría de cierre de diseño de BLOQUE C (`FASE03_BLOQUE_C_DISCOVERY_REPORT.md` §6) sobre las 3 RPCs `SECURITY DEFINER` que escriben en `public.ride_timeline` sin validación completa de identidad/autorización:
  1. `public.reassign_ride_driver_atomic(UUID, UUID, VARCHAR, TEXT)`
  2. `public.confirm_ride_fare_atomic(UUID, NUMERIC)`
  3. `public.assign_corporate_favorite_driver_atomic(UUID, UUID)`

---

## 1. Modelo Real de Roles y Permisos (`profiles` vs `company_users`)

- **`public.profiles.role`** (`20260907000001:40`): admite únicamente 6 valores:
  `SUPERADMIN`, `ADMIN`, `SUPERVISOR`, `OPERATOR`, `DRIVER`, `CLIENT_USER`.
- **`REQUESTER` NO es un `profiles.role`:** es un valor de **`public.company_users.corporate_role`** (`PRIMARY_ADMIN`, `REQUESTER`, `LEGACY_SHARED`) sobre cuentas con `profiles.role = 'CLIENT_USER'` (`20261209000002`, `20261210000002:111-123`).
  - `PRIMARY_ADMIN`: opera sobre toda su matriz (`root_company_id`) y sucursales.
  - `REQUESTER`: opera solo sobre carreras donde `rides.customer_id = cu.customer_id` y, en sucursales (`company_id <> root_company_id`), requiere asignación `ACTIVE` en `public.company_user_branches`.
  - `LEGACY_SHARED`: tiene acceso denegado al portal (`42501`).
- **`rides.reassign` (`public.has_permission` — `20261202000001:122`):** retorna `TRUE` para `SUPERADMIN` y `ADMIN`, y para `SUPERVISOR`/`OPERATOR` consulta `public.user_permissions` (`profile_id = auth.uid()`).

---

## 2. Brechas Confirmadas en Staging (`sfasatzcowqwrtgsbagh`)

| RPC | Definición actual | Brechas confirmadas |
| :--- | :--- | :--- |
| **`reassign_ride_driver_atomic`** | `20261116120000:352-614` | (1) No llama `is_active_account()` ni valida `token_valid_after`. (2) Fallback inseguro `IF v_user_role IS NULL THEN v_user_role := 'OPERATOR'` (`L393-395`). (3) `GRANT EXECUTE TO service_role`. (4) Rechaza con JSON `false` en lugar de `ERRCODE = '42501'` ante falta de auth/permiso. |
| **`confirm_ride_fare_atomic`** | `20261027000002:18-119` | (1) No llama `is_active_account()` ni valida `token_valid_after`. (2) `GRANT EXECUTE TO service_role`. (3) Rechaza con JSON `false` ante falta de auth/rol. |
| **`assign_corporate_favorite_driver_atomic`** | `20261027000002:131-395` | (1) No llama `is_active_account()` ni valida `token_valid_after`. (2) Solo excluye `'DRIVER'`; cualquier otro rol cae en `ELSE` (`v_user_company_id := v_ride.company_id`) sin allowlist explícita. (3) Para `CLIENT_USER`, consulta `company_users` sin validar `is_active = TRUE`, `corporate_role IN ('PRIMARY_ADMIN', 'REQUESTER')` (ni bloqueo a `LEGACY_SHARED`), `root_company_id` para sucursales, ni `customer_id`/`company_user_branches` para `REQUESTER`. (4) `GRANT EXECUTE TO service_role`. |

---

## 3. Diseño de Corrección de Autorización (BLOQUE B2)

### 3.1 Contrato común (mínimo privilegio + `SECURITY DEFINER`, `OWNER postgres`, `SET search_path = public, pg_temp`)
1. **Identidad humana autenticada:** `v_user_id := auth.uid(); IF v_user_id IS NULL THEN RAISE EXCEPTION ... USING ERRCODE = '42501'; END IF;` (rechaza explícitamente `anon`, `service_role` y contexto desconocido).
2. **Cuenta activa y JWT vigente:** `IF public.is_active_account() IS NOT TRUE THEN RAISE EXCEPTION ... USING ERRCODE = '42501'; END IF;` (valida `profiles.is_active = TRUE` y `iat >= token_valid_after`).
3. **Rol autoritativo sin fallback:** `v_user_role := UPPER(COALESCE(public.get_user_role(), ''));` (elimina cualquier fallback a `'OPERATOR'`).
4. **Privilegios `EXECUTE`:** `REVOKE ALL ON FUNCTION ... FROM PUBLIC, anon, service_role; GRANT EXECUTE ON FUNCTION ... TO authenticated;`.

### 3.2 Reglas específicas por RPC
- **`reassign_ride_driver_atomic(UUID, UUID, VARCHAR, TEXT)`:**
  - Allowlist: `v_user_role IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')`; si es vacío o distinto (`DRIVER`, `CLIENT_USER`, etc.) → `42501`.
  - Permiso: `SUPERADMIN`/`ADMIN` permitidos; `SUPERVISOR`/`OPERATOR` requieren `public.has_permission('rides.reassign') IS TRUE` (else `42501`).
  - Preserva locks deterministas de carrera/conductores, capacidad (`ontheway`/`assigned`), `ride_reassignments` y `ride_timeline` (`actor_id = v_user_id`).
- **`confirm_ride_fare_atomic(UUID, NUMERIC)`:**
  - Allowlist: `v_user_role IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')` (else `42501`).
  - Preserva validación `p_new_fare > 0 AND <= 99999.99`, `FOR UPDATE`, `fare_status = 'pending_confirmation'`, recálculo `total_fare` y `ride_timeline` (`actor_id = v_user_id`).
- **`assign_corporate_favorite_driver_atomic(UUID, UUID)`:**
  - Allowlist explícita: `v_user_role IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR', 'CLIENT_USER')` (rechaza `DRIVER`, vacío/NULL y cualquier otro rol con `42501`).
  - Tras `SELECT * INTO v_ride FROM public.rides WHERE id = p_ride_id FOR UPDATE` y validar `status = 'pending'` y `company_id IS NOT NULL`:
    - Si `v_user_role = 'CLIENT_USER'`:
      - Resolver `v_root_company_id := COALESCE(c.parent_company_id, c.id)` desde `public.companies c WHERE c.id = v_ride.company_id`.
      - Consultar `public.company_users cu WHERE cu.profile_id = v_user_id AND cu.is_active = TRUE`.
      - Exigir `FOUND`, `cu.root_company_id = v_root_company_id` y `cu.corporate_role IN ('PRIMARY_ADMIN', 'REQUESTER')` (rechaza `LEGACY_SHARED`, membresía inactiva o empresa ajena con `42501`).
      - Si `cu.corporate_role = 'REQUESTER'`: exigir `v_ride.customer_id IS NOT DISTINCT FROM cu.customer_id` y, si `v_ride.company_id <> v_root_company_id` (sucursal), existencia de fila `ACTIVE` en `public.company_user_branches` para `(cu.id, v_ride.company_id)` (else `42501`).
      - Fijar `v_user_company_id := v_ride.company_id`.
    - Si `v_user_role IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')`: fijar `v_user_company_id := v_ride.company_id`.
  - Preserva validación de `favorite_drivers_enabled`, `company_favorite_drivers`, `pending_confirmation`, disponibilidad/capacidad del conductor y `ride_timeline` (`actor_id = v_user_id`).

### 3.3 Rollback seguro (`DB_RB`)
- Restaura las definiciones históricas exactas (`20261116120000` y `20261027000002`) con `OWNER TO postgres` y `REVOKE ALL ... FROM PUBLIC, anon, authenticated, service_role;` (sin reabrir permisos vulnerables; requiere *forward-fix*).

---

## 4. Compatibilidad con Consumidores Actuales (`apps/jat-app`)

| RPC | Consumidor | Contexto / Roles | Parámetros / Retorno | Compatibilidad |
| :--- | :--- | :--- | :--- | :--- |
| `reassign_ride_driver_atomic` | `lib/services/rides.ts:478` (`reassignRideDriver`) | Navegador Central (`/operations`) | `(p_ride_id, p_new_driver_id, p_reason_category, p_reason_detail)` | **100% compatible.** `L485` captura `error` (`42501`) y retorna `{ success: false, error }`. |
| `confirm_ride_fare_atomic` | `lib/services/rides.ts:593` (`confirmRideFare`) | Navegador Central (`/operations`) | `(p_ride_id, p_new_fare)` | **100% compatible.** `L598` captura `error` (`42501`) y retorna `{ success: false, error }`. |
| `assign_corporate_favorite_driver_atomic` | `lib/services/corporate-rides.ts:453` (`createCorporateRide`) | Navegador Portal Corporativo (`PRIMARY_ADMIN` y `REQUESTER` en matriz o sucursal) | `(p_ride_id, p_preferred_driver_id)` | **100% compatible.** `L460` captura `assignErr` (`42501`); mejora soporte a `PRIMARY_ADMIN`/`REQUESTER` en sucursales vía `root_company_id`. |

---

## 5. Matriz de Pruebas PG17 (`DB` + `DB_RB`)

1. **`reassign_ride_driver_atomic`:**
   - Permitidos: `SUPERADMIN`, `ADMIN`, `SUPERVISOR` con `rides.reassign`, `OPERATOR` con `rides.reassign` (conserva liberación de móvil previo, `ride_reassignments` y `ride_timeline`).
   - Rechazados (`42501`): `SUPERVISOR`/`OPERATOR` sin `rides.reassign`, `DRIVER`, `CLIENT_USER`, usuario sin perfil/rol (verifica ausencia de fallback `OPERATOR`), cuenta `is_active = false`, JWT revocado (`iat < token_valid_after`), `service_role` y `anon`.
2. **`confirm_ride_fare_atomic`:**
   - Permitidos: `SUPERADMIN`, `ADMIN`, `SUPERVISOR`, `OPERATOR` activos (conserva recálculo `total_fare` con recargos aprobados y `ride_timeline`).
   - Rechazados (`42501`): `DRIVER`, `CLIENT_USER`, sin rol, cuenta inactiva, JWT revocado, `service_role`, `anon`.
3. **`assign_corporate_favorite_driver_atomic`:**
   - Permitidos: `SUPERADMIN..OPERATOR`; `CLIENT_USER` `PRIMARY_ADMIN` (matriz y sucursal propia); `CLIENT_USER` `REQUESTER` (carrera propia en matriz y en sucursal asignada `ACTIVE`), conservando `fare_pending`, `driver_unavailable`, `capacity_full`, asignación y `ride_timeline`.
   - Rechazados (`42501`): `CLIENT_USER` de empresa ajena, `CLIENT_USER` con membresía `company_users.is_active = false`, `CLIENT_USER` `LEGACY_SHARED`, `REQUESTER` sobre carrera de otro `customer_id`, `REQUESTER` en sucursal sin asignación `ACTIVE`, `DRIVER`, sin rol, cuenta inactiva, JWT revocado, `service_role`, `anon`.
4. **ACL & Rollback (`DB_RB`):** verificar `exec_anon=f`, `exec_service_role=f`, `pub_exec=f`, `exec_authenticated=t` en `DB`; tras rollback en `DB_RB`, verificar definiciones históricas exactas y `exec_anon=f`, `exec_authenticated=f`, `exec_service_role=f`, `pub_exec=f`.

---

## 6. Conclusión

**`READY_FOR_LOCAL_IMPLEMENTATION`** — Diseño completo, compatible con todos los consumidores actuales de Central y Portal Corporativo (`PRIMARY_ADMIN` y `REQUESTER`), y listo para autorizar implementación local + validación PG17 (`DB` + `DB_RB`) de **BLOQUE B2**.
