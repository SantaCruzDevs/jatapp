# FASE03_BLOQUE_B_PRE_STAGING_REVIEW.md
## Revisión Técnica Independiente Pre-Staging — FASE 03 / BLOQUE B

- **Fecha:** `2026-12-15`
- **Alcance revisado:**
  - Migración: `apps/jat-app/supabase/migrations/20261215000002_f03_b_rpc_authorization_hardening.sql`
    - **SHA-256:** `B404839D2E8E404F735EC7DF46603D69E68112C224F1F62668D7F0E9BA557CD0`
  - Rollback seguro: `apps/jat-app/supabase/migrations/rollback/20261215000002_f03_b_rpc_authorization_hardening_rollback.sql`
    - **SHA-256:** `CB244E47611DFF4FB8FBFEB74A4FA716C84653AC9D5ABDEA7C9281F5F7197B5F`
  - Pruebas PG17: `apps/jat-app/scripts/test_f03_b_rpc_authorization_hardening.mjs`
  - Consumidores: `apps/jat-app/lib/services/rides.ts`, `apps/jat-app/lib/services/driver-settlements.ts`

---

## 1. Revisión por RPC y Comparación de Reglas de Negocio

Comparación línea por línea contra las definiciones históricas (`20261009120001`, `20261125000002`, `20261029000001`, `20261123000002`):

| RPC | Cambios realizados | Reglas de negocio preservadas 1:1 |
| :--- | :--- | :--- |
| **`assign_ride_driver_atomic(UUID, UUID)`** | `SET search_path = public, pg_temp`; exige `v_user_id IS NOT NULL`, `is_active_account() IS TRUE` y `UPPER(COALESCE(get_user_role(), '')) IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')` (`42501`); elimina `v_user_role := 'OPERATOR'` ante `NULL`. | Bloqueos `FOR UPDATE` en `rides` y `drivers`, estado `pending`, rechazo `baja`/`offline`, límite `assigned < 1` y total `< 2`, evento `ride_timeline`, retorno JSONB. |
| **`update_ride_status_atomic(UUID, VARCHAR, VARCHAR, TEXT)`** | `SET search_path = public, pg_temp`; exige `v_user_id IS NOT NULL`, `is_active_account() IS TRUE` y `UPPER(COALESCE(get_user_role(), '')) IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR', 'DRIVER')` (`42501`); elimina fallback `NULL → 'OPERATOR'`; eleva rechazo de `DRIVER` en carrera ajena o intento de cancelación a `ERRCODE = '42501'`. | 1 `ontheway` activo con `FOR UPDATE`, máquina de estados, guardrails `fare_status` / `total_fare > 0` / `surcharge_status`, elegibilidad Ticket (`_resolve_effective_company_contract_internal` / `customers`), códigos `TK-`/`SJ-`, `corporate_tickets`, liberación condicional de `drivers`, `ride_timeline`. |
| **`request_ride_surcharge_atomic(UUID, NUMERIC, TEXT)`** | Exige `v_user_id IS NOT NULL`, `is_active_account() IS TRUE` y `UPPER(COALESCE(get_user_role(), '')) = 'DRIVER'` (`42501`); eleva rechazo por carrera ajena a `ERRCODE = '42501'`. | Validaciones `0 < amount <= 5000`, motivo obligatorio, `FOR UPDATE`, estados `assigned`/`ontheway`, control de `surcharge_status IS NULL`, actualización `rides` y `ride_timeline`. |
| **`create_driver_settlement_atomic(...)`** | Exige `v_user_id IS NOT NULL`, `is_active_account() IS TRUE` y `v_user_role != '' AND v_user_role IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR')` (`42501`), cerrando el bug `NULL NOT IN (...)`. | Validación de porcentajes/bonos/descuentos, idempotencia (`pg_advisory_xact_lock`, `idempotency_key`, `request_fingerprint`), bloqueo `FOR UPDATE`, redondeo `SUM(ROUND(total_fare * pct/100, 2))`, clasificación `motojat_paga`/`motoquero_rinde`/`conciliado`, `created_by`/`settled_by` y snapshot `driver_settlement_items`. |

---

## 2. Matriz de Autorización, `NULL`-Safety y ACLs

- **Zero condiciones vulnerables a `NULL`:** Todas las RPCs asignan `v_user_role := UPPER(COALESCE(public.get_user_role(), ''))` y comprueban explícitamente `v_user_role = ''` (o `IS DISTINCT FROM 'DRIVER'`) antes de cualquier `NOT IN (...)`.
- **Sin `current_user = 'postgres'`:** Verificado 0 apariciones en las 4 funciones.
- **ACLs de mínimo privilegio (`OWNER TO postgres`, `SECURITY DEFINER`):**
  - `PUBLIC`: Denegado (`REVOKE ALL`)
  - `anon`: Denegado (`exec_anon = false`)
  - `service_role`: Denegado (`exec_service_role = false`)
  - `authenticated`: Permitido (`exec_authenticated = true`, filtrado internamente por `auth.uid()`, `is_active_account()`, `token_valid_after` y RBAC).

---

## 3. Cobertura de Pruebas y Rollback

- **PG17 (`test_f03_b_rpc_authorization_hardening.mjs` → `FASE03_BLOQUE_B_LOCAL_PG17_PASS`):** Cubre roles permitidos y rechazados, cuenta inactiva, JWT revocado, perfil ausente, `role IS NULL`, `anon`, `service_role`, contexto desconocido, carrera propia/ajena, cupo/concurrencia `Promise.all`, idempotencia, cuadre 80/20 con tarifas impares y regresiones (`set_driver_availability_atomic`, `sync_offline_ride_atomic`).
- **Rollback (`20261215000002_..._rollback.sql`):** Verificado 1:1 en `DB_RB` contra las definiciones históricas (`matchesHistoricalDef = true`), `OWNER TO postgres`, `search_path` original, y `REVOKE ALL FROM PUBLIC, anon, authenticated, service_role` (`exec_anon=false`, `exec_authenticated=false`, `exec_service_role=false`).

---

## 4. Compatibilidad de Consumidores y Alcance

- **WebApp (`rides.ts:266-345`, `driver-settlements.ts:369-372`):** Todos los llamadores verifican `if (rpcErr || error) return { error: new Error(...) }`; los rechazos `42501` se propagan correctamente y generan HTTP `401`/`403` en PostgREST.
- **Android (`D-055`, `D-060`):** Totalmente compatible con el contrato Bearer/Supabase Auth y rechazo inmediato tras `deactivate`.
- **Alcance Git:** `0` cambios en `apps/jat-demo`, `0` cambios en RPCs fuera de alcance, `0` cambios remotos, `tsc`/`lint`/`next build`/`git diff --check` en verde.

---

## 5. Riesgos Encontrados

- **Operativo (esperado):** Sesiones desactivadas o con `iat < token_valid_after` pasarán a recibir `42501` en despacho, estados, recargos y liquidaciones.
- **Rollback (documentado):** En caso de rollback de emergencia, despacho, estados, recargos y liquidaciones quedan temporalmente bloqueados (`42501`) hasta aplicar *forward-fix*, evitando reabrir permisos vulnerables.
- **No bloqueante:** RPCs auxiliares fuera de BLOQUE B (ej. `create_and_pay_driver_settlement_atomic`) no fueron modificadas por alcance.

---

## 6. Dictamen Final

**`APPROVED`** — **BLOQUE B** está técnicamente verificado y aprobado para solicitar autorización de aplicación controlada en **Supabase Staging (`sfasatzcowqwrtgsbagh`)**.
