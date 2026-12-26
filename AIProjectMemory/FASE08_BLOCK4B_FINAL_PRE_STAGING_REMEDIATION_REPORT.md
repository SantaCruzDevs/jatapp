# FASE 08 — BLOQUE 4B: REMEDIACIÓN FINAL PRE-STAGING

**Fecha:** 2026-12-26  
**Rama:** `staging` (`779ab4bf69a2bf068be29486b6e01e31f179599c`, sin commits, push ni deploy)  
**Entorno ejecutado:** Local (`apps/jat-app` + PostgreSQL 17 Docker; **Staging y Producción intactos**)  
**Dictamen Final:** **`READY FOR COORDINATED STAGING RELEASE`**

---

## 1. `L-01` — Endurecimiento de `GET /api/company/rides/active-sync`

- **Cambio aplicado (`apps/jat-app/app/api/company/rides/active-sync/route.ts`):**
  - Incorporado `assertPasswordChangeNotRequired(activeCheck.ctx.userId, supabaseUser)` inmediatamente después de `getUserScopedSupabaseClient`, devolviendo `HTTP 403` cuando `must_change_password = true`, alineado con `GET /api/company/context`, `POST /api/company/rides` y `POST /api/company/rides/[id]/quote-response`.
- **Cobertura de autorización verificada:**
  - Usuario activo normal (`CLIENT_USER`): permitido (`200` / `304`).
  - `must_change_password = true`: bloqueado (`403` vía `assertPasswordChangeNotRequired`).
  - Usuario inactivo / sesión revocada / identidad Bearer-cookie conflictiva: bloqueado (`401`/`403` vía `requireActiveApiUser`).

---

## 2. `L-02` — Actualización de `test_f03_b2_rpc_authorization_hardening.mjs`

- **Cambio aplicado (`apps/jat-app/scripts/test_f03_b2_rpc_authorization_hardening.mjs`):**
  - Conservadas íntegramente todas las pruebas históricas de `20261215000003` + rollback exacto `DB_RB`.
  - Incorporada la sección **5B (`FASE 08 Bloque 4B Hardening`)** aplicando `20261226000001_f08_b4b_quotation_acceptance_and_reservations.sql` sobre `DB` y verificando:
    - `confirm_ride_fare_atomic` bloqueada (`42501` / `permission denied`) incluso para `OPERATOR` y `SUPERVISOR`.
    - `quote_ride_fare_atomic` restringida a roles Central (rechaza `anon`, `service_role`, `DRIVER`, `CLIENT_USER`).
    - `assign_corporate_favorite_driver_atomic` y `reassign_ride_driver_atomic` conservan todas las restricciones RBAC y `D-039`.
- **Resultado:** `node apps/jat-app/scripts/test_f03_b2_rpc_authorization_hardening.mjs` → **`FASE03_BLOQUE_B2_LOCAL_PG17_PASS` (`ExitCode = 0`)**.

---

## 3. Atomicidad de Creación y Reserva (`CorporateRideRequestForm` → `create_corporate_ride_atomic` → `assign_corporate_favorite_driver_atomic`)

- **Comportamiento verificado:**
  - `createCorporateRide` (`apps/jat-app/lib/services/corporate-rides.ts` L429–490) ejecuta `create_corporate_ride_atomic` y luego `assign_corporate_favorite_driver_atomic` en **dos transacciones secuenciales**.
  - **Garantías verificadas:**
    1. Si el motoquero sigue elegible (`pending_confirmation`), `assign_corporate_favorite_driver_atomic` crea la reserva `ACTIVE` de `10 min` (`reserved: true`, `reservation_expires_at`).
    2. Si el motoquero perdió elegibilidad o fue reservado en el ínterin, la RPC retorna `{ success: true, assigned: false, reserved: false, reason: 'driver_unavailable' | 'capacity_full' | 'driver_reserved' }` y **nunca** crea una segunda reserva incompatible (`FOR UPDATE` + `uq_dqr_one_active_per_driver`).
    3. `app/api/company/rides/route.ts` ahora distingue explícitamente `favorite_assignment?.reserved` vs `!favorite_assignment.reserved` en el mensaje devuelto al cliente, asegurando que nunca se presente una reserva fallida como confirmada y que la carrera quede en estado consistente (`pending_confirmation` para despacho Central).

---

## 4. Validaciones Finales (`PASS`)

| Validación | Comando | Resultado |
|---|---|---|
| TypeScript | `./apps/jat-app/node_modules/.bin/tsc -p apps/jat-app/tsconfig.json --noEmit` | **PASS** (`0` errores) |
| ESLint | `npm --prefix apps/jat-app run lint` | **PASS** (`0` errores, `5` warnings preexistentes) |
| Next.js Build | `npm --prefix apps/jat-app run build` | **PASS** (`47/47` rutas) |
| PG17 Herencia + B4B | `node apps/jat-app/scripts/test_f03_b2_rpc_authorization_hardening.mjs` | **PASS** (`FASE03_BLOQUE_B2_LOCAL_PG17_PASS`) |
| PG17 Bloque 4B Integral | `node apps/jat-app/scripts/test_f08_b4b_sql_pg17.mjs` | **PASS** (`F08_B4B_PG17_ALL_PASS`) |
| Contratos BFF/WebApp | `node apps/jat-app/scripts/test_f08_b4b_bff_contracts.mjs` | **PASS** (`F08_B4B_WEBAPP_CONTRACTS_PASS`) |

---

## 5. Dictamen Final

**`READY FOR COORDINATED STAGING RELEASE`**

Quedo detenido a la espera de **autorización expresa** para ejecutar la liberación coordinada en Staging (**Alternativa C**: `pg_dump` → migración SQL `20261226000001` en Staging → commit selectivo + push WebApp/BFF → validación E2E en Staging Preview).
