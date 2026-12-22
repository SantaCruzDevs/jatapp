# FASE 03 — BLOQUE 5 — AUDITORÍA DIFERENCIAL `READ-ONLY`
## Revisión de Equivalencia WebApp ↔ `BLOQUE F` (`20261215000007_f03_f_driver_support_rpcs.sql`)

- **Fecha:** `2026-12-18`
- **Modalidad:** Exclusivamente lectura y análisis (`0` modificaciones de código, SQL, datos, Staging o Producción).
- **Objetos auditados:**
  - `public.check_ride_ticket_eligible(p_ride_id UUID)` vs `isRideTicketEligible` (`apps/jat-app/lib/services/tickets.ts:566-590`) + `resolve_effective_company_contract` (`20261014000001_resolve_effective_company_contract.sql:419-488`).
  - `public.get_driver_cash_summary(p_period TEXT, p_only_pending BOOLEAN)` vs `getDriverCashSummary` (`apps/jat-app/lib/services/driver-settlements.ts:517-658`), `getJatOperationalWeek` (`apps/jat-app/lib/utils/date-helpers.ts:17-55`) y `create_driver_settlement_atomic` (`20261215000002_f03_b_rpc_authorization_hardening.sql:549-755`).
- **Dictamen Final:** **`BLOCKED — FUNCTIONAL DIFFERENCES`** *(1 `BLOCKER` funcional en `p_period = 'week'` frente a `getJatOperationalWeek()` y 3 `WARNING`s documentados; corrección mínima propuesta antes de aplicar en Staging).*

---

## 1. Qué se Inspeccionó

- **ProjectBrain:** `DECISIONS.md`, `IMPLEMENTATION_INVENTORY.md`, `NEXT_SESSION.md`, `HANDOFF_PACKET.md`, `FASE03_REMEDIATION_DESIGN.md`, `FASE03_BLOQUE5_DRIVER_OPERATIONS_DISCOVERY_REPORT.md`, `FASE03_BLOQUE5_DRIVER_OPERATIONS_TECHNICAL_DESIGN.md`, `FASE03_BLOQUE5_ETAPA1_BLOQUE_F_IMPLEMENTATION_REPORT.md`.
- **WebApp (`apps/jat-app`):** `lib/services/tickets.ts`, `lib/services/company-contracts.ts`, `lib/services/driver-settlements.ts`, `lib/utils/date-helpers.ts`, `lib/services/drivers.ts`, `lib/services/rides.ts`, `lib/services/ride-timeline.ts`.
- **SQL:** `20261014000001_resolve_effective_company_contract.sql`, `20261125000002_canonical_contracts_and_tariffs_resolution.sql`, `20261215000002_f03_b_rpc_authorization_hardening.sql`, `20261215000007_f03_f_driver_support_rpcs.sql` y su rollback.

---

## 2. Auditoría A — Ticket Eligibility (`check_ride_ticket_eligible`)

1. **Precedencia `company_id` sobre `customer_id` (`PASS`):**
   - En WebApp (`tickets.ts:574-589`), si `ride.company_id` está presente, llama `resolveEffectiveCompanyContract(ride.company_id)` y **retorna inmediatamente** `Boolean(resolved?.ticket_allowed)` sin hacer fallback a `customer_id`.
   - En `check_ride_ticket_eligible` (`20261215000007:71-81`), `IF v_ride.company_id IS NOT NULL THEN ... RETURN COALESCE(v_ticket_allowed, FALSE); END IF;` reproduce exactamente esa precedencia sin fallback a `customer_id`.
2. **Contrato efectivo y fecha comercial (`PASS`):**
   - `resolve_effective_company_contract` (`20261014000001:475`) calcula `v_today := (NOW() AT TIME ZONE 'America/La_Paz')::DATE` y delega a `_resolve_effective_company_contract_internal(p_company_id, v_today, 0)`.
   - `check_ride_ticket_eligible` (`20261215000007:72-75`) usa exactamente `(NOW() AT TIME ZONE 'America/La_Paz')::DATE` y la misma función interna.
3. **Cliente sin empresa (`customer_id`, `PASS`):**
   - WebApp (`tickets.ts:579-587`): `customer && customer.uses_ticket_contract && customer.is_active !== false`.
   - RPC (`20261215000007:83-92`): `c.uses_ticket_contract IS TRUE AND COALESCE(c.is_active, TRUE) IS TRUE`.
4. **Sin `company_id` ni `customer_id` (`PASS`):** Ambos retornan `FALSE`.
5. **Aislamiento y roles (`PASS`):** `resolve_effective_company_contract` (`20261014000001:462`) bloquea a `DRIVER` (`42501`); `check_ride_ticket_eligible` habilita a `DRIVER` solo sobre carreras propias (`v_ride.driver_id = v_driver_id`, `42501` en ajenas) y mantiene `OPERATOR`/`SUPERVISOR`/`ADMIN`/`SUPERADMIN` sin exponer tablas corporativas.

---

## 3. Auditoría B — Cash Summary (`get_driver_cash_summary`)

1. **Participación 80/20 y Redondeo (`WARNING` respecto a JS WebApp / `PASS` respecto a Liquidación oficial):**
   - `create_driver_settlement_atomic` (`20261215000002:664, 690`) calcula `SUM(ROUND(total_fare * 0.80, 2))` (redondeo por carrera) y `comm_20 = gross - driver_80`.
   - `get_driver_cash_summary` (`20261215000007:167-168`) usa exactamente esa misma fórmula SQL.
   - `driver-settlements.ts:630` en WebApp usa `Number((gross * 0.80).toFixed(2))` (redondeo agregado), pudiendo diferir en `±0.01` frente a la liquidación real. Se clasifica como `WARNING` favorable (la RPC es fiel a la liquidación real).
2. **`net_balance` (`PASS`):**
   - WebApp (`driver-settlements.ts:632`), `create_driver_settlement_atomic` (`20261215000002:691`) y `get_driver_cash_summary` (`20261215000007:190`) calculan `driver_share_80 - cash_amount - qr_amount`. `Ticket` se excluye intencionalmente porque el conductor no cobra efectivo en esos viajes.
3. **Ticket pendiente y liquidado (`WARNING`):**
   - WebApp (`driver-settlements.ts:601-626`) usa `corporate_tickets.status === 'settled'`; la RPC (`20261215000007:172-173`) usa `rides.is_settled`. En el flujo atómico (`create_driver_settlement_atomic:742-753`) ambos se actualizan juntos, pero podrían divergir si un ticket se liquidara por fuera.
4. **`p_only_pending` (`PASS`):**
   - WebApp (`driver-settlements.ts:587-589`) y la RPC (`20261215000007:186`) filtran `is_settled = false` sobre **todas** las carreras completadas (Efectivo, QR y Ticket), sin doble contabilización.
5. **Períodos y fechas:**
   - **Campo fecha (`PASS`):** WebApp, `create_driver_settlement_atomic` y la RPC filtran por **`created_at`** (no `completed_at`).
   - **`today` (`PASS`):** WebApp (`driver-settlements.ts:537-542`) y la RPC (`20261215000007:149-151`) usan día calendario en `America/La_Paz` (`>= 00:00` y `< +1 day`).
   - **`week` (`BLOCKER`):** WebApp (`driver-settlements.ts:549-552` → `getJatOperationalWeek` en `date-helpers.ts:17-55`) define la semana operativa de **Lunes 00:00:00 a Sábado 23:59:59.999** (**domingo excluido**; si hoy es domingo, evalúa lunes→sábado de la semana anterior). La RPC (`20261215000007:152-154`) usa `date_trunc('week', v_local_now)` hasta `+7 days` (**Lunes→Domingo**, incluyendo el domingo).
   - **`month` (`WARNING`):** WebApp usa el mes local del navegador hasta hoy `23:59:59.999`; la RPC usa el mes completo en `America/La_Paz` (`date_trunc('month', ...)` a `+1 month`).

---

## 4. Auditoría C — Autorización y Aislamiento (`PASS` con `WARNING` menor)

- Ambas RPC usan `SECURITY DEFINER`, `OWNER TO postgres`, `SET search_path = public, pg_temp`, `REVOKE ALL FROM PUBLIC, anon, service_role`, `GRANT EXECUTE TO authenticated`, `auth.uid() IS NOT NULL`, `is_active_account() IS TRUE` y derivan `driver_id` desde `auth.uid()`.
- `WARNING` menor: `check_ride_ticket_eligible` no incluye `AND d.status <> 'baja'` al resolver `drivers` (mitigado por `is_active_account()` + propiedad de la carrera, pero conviene alinearlo con `get_driver_cash_summary`).

---

## 5. Matriz de Equivalencia

| Área | WebApp actual | RPC nueva | ¿Equivalente? | Evidencia | Clasificación |
| :--- | :--- | :--- | :---: | :--- | :---: |
| Elegibilidad Ticket | `tickets.ts:566-590` | `check_ride_ticket_eligible` | **Sí** | `20261215000007:19-96` | **`PASS`** |
| Prioridad empresa/cliente | `if (company_id) return` | `IF company_id IS NOT NULL THEN RETURN` | **Sí** | `tickets.ts:574-577`, `:71-81` | **`PASS`** |
| Contrato efectivo | `resolve_effective_company_contract` | `_resolve_effective_company_contract_internal` | **Sí** | `20261014000001:475`, `:72-76` | **`PASS`** |
| Participación 80/20 | `gross * 0.80` (`ts`) / `ROUND(fare*0.80,2)` (SQL) | `SUM(ROUND(total_fare * 0.80, 2))` | **Parcial (`ts`) / Exacta (SQL)** | `driver-settlements.ts:630`, `20261215000002:664` | **`WARNING`** |
| Redondeo | `.toFixed(2)` agregado (`ts`) / por carrera (SQL) | `ROUND(..., 2)` por carrera | **Exacta con liquidación** | `20261215000002:664`, `:167` | **`PASS`** |
| `net_balance` | `driver80 - cash - qr` | `v_driver_share_80 - v_cash - v_qr` | **Sí** | `driver-settlements.ts:632`, `:190` | **`PASS`** |
| Ticket pendiente | `corporate_tickets.status != 'settled'` | `is_settled = FALSE` | **Equivalente en flujo atómico** | `driver-settlements.ts:625`, `:172` | **`WARNING`** |
| Ticket liquidado | `corporate_tickets.status == 'settled'` | `is_settled = TRUE` | **Equivalente en flujo atómico** | `driver-settlements.ts:625`, `:173` | **`WARNING`** |
| `p_only_pending` | `is_settled = false` (todas) | `COALESCE(is_settled, FALSE) = FALSE` | **Sí** | `driver-settlements.ts:588`, `:186` | **`PASS`** |
| Período `today` | `America/La_Paz` día completo | `date_trunc('day', v_local_now)` a `+1 day` | **Sí** | `driver-settlements.ts:540-542`, `:149` | **`PASS`** |
| Período `week` | `getJatOperationalWeek`: **Lun→Sáb (sin dom)** | `date_trunc('week')` a `+7 days` (**Lun→Dom**) | **NO** | `date-helpers.ts:17-55`, `:152-154` | **`BLOCKER`** |
| Período `month` | Mes local navegador | Mes `America/La_Paz` | **Por zona** | `driver-settlements.ts:554`, `:155` | **`WARNING`** |
| Zona horaria | `America/La_Paz` (`today`) / local (`week`/`month`) | `America/La_Paz` uniforme | **Mejorada** | `driver-settlements.ts:540`, `:147` | **`PASS`** |
| Aislamiento DRIVER | RLS + `driver_id` | `auth.uid()` → `drivers.id` | **Sí** | `:60-68`, `:138-144` | **`PASS`** |
| Autorización | Cookies + RLS | `SECURITY DEFINER` + `is_active_account()` + `42501` | **Sí** | `:32-50`, `:119-137` | **`PASS`** |

---

## 6. Corrección Mínima Propuesta (Sin Implementar)

Para resolver el **`BLOCKER`** de `v_period = 'week'` en `public.get_driver_cash_summary` (sin tocar otros objetos):
- Si `EXTRACT(ISODOW FROM v_local_now) = 7` (domingo en `America/La_Paz`), calcular el lunes anterior (`date_trunc('day', v_local_now) - INTERVAL '6 days'`) hasta el domingo `00:00` (`date_trunc('day', v_local_now)`).
- Si `ISODOW` es `1..6` (lunes a sábado), usar `date_trunc('week', v_local_now)` hasta `date_trunc('week', v_local_now) + INTERVAL '6 days'` (excluyendo el domingo), replicando exactamente `getJatOperationalWeek()`.
- *(Opcional `WARNING`)*: agregar `AND d.status <> 'baja'` en `check_ride_ticket_eligible`.

---

## 7. Dictamen Final

**`BLOCKED — FUNCTIONAL DIFFERENCES`** — No aplicar `20261215000007_f03_f_driver_support_rpcs.sql` en Staging hasta corregir `v_period = 'week'` conforme a `getJatOperationalWeek()`.
