# FASE 03 — BLOQUE 5 — `BLOQUE F`
## Reporte de Corrección Local de `p_period = 'week'` y Revalidación

- **Fecha:** `2026-12-18`
- **Ambiente validado:** PostgreSQL 17 local desechable (`DB` + `DB_RB`) — **NO aplicado a Supabase Staging ni Producción**.
- **Dictamen:** **`LOCAL PASS — READY FOR STAGING REVIEW`**

---

## 1. Archivos Modificados

1. `apps/jat-app/supabase/migrations/20261215000007_f03_f_driver_support_rpcs.sql`
2. `apps/jat-app/scripts/test_f03_f_driver_support_rpcs.mjs`

---

## 2. Corrección Aplicada (`v_period = 'week'`)

En `public.get_driver_cash_summary`, se reemplazó `date_trunc('week', v_local_now) + INTERVAL '7 days'` por la lógica exacta de `getJatOperationalWeek()` (`apps/jat-app/lib/utils/date-helpers.ts:17-55`) en zona horaria `America/La_Paz`, utilizando intervalo semiabierto `[v_start_at, v_end_at)`:
- **Si hoy es domingo (`EXTRACT(ISODOW FROM v_local_now) = 7`):** evalúa la semana operativa anterior `[lunes anterior 00:00:00-04, domingo actual 00:00:00-04)`.
- **Si hoy es lunes a sábado (`ISODOW` 1..6):** evalúa `[lunes actual 00:00:00-04, domingo siguiente 00:00:00-04)`.
- El domingo queda completamente excluido, sin errores de bordes por milisegundos.

---

## 3. Resultados de Investigación de los 3 `WARNING`

1. **Redondeo 80/20 (`SUM(ROUND(total_fare * 0.80, 2))` vs `ROUND(SUM(total_fare) * 0.80, 2)`):**
   - **Demostración:** Con `3` carreras de `10.01` (`gross = 30.03`), el redondeo agregado da `ROUND(30.03 * 0.80, 2) = 24.02`, mientras que el redondeo por carrera da `3 * 8.01 = 24.03`.
   - **Referencia oficial:** `create_driver_settlement_atomic` (`20261215000002:664`) aplica **redondeo por carrera** (`24.03`). Por tanto, `get_driver_cash_summary` mantiene `SUM(ROUND(total_fare * 0.80, 2))` para coincidir centavo a centavo con la liquidación real.
2. **Sincronización Ticket (`rides.is_settled` vs `corporate_tickets.status`):**
   - Verificado en `20261123000002_driver_settlements_fase_b.sql` y `20261215000002:742-753` que `create_driver_settlement_atomic`, `create_and_pay_driver_settlement_atomic` y `void_driver_settlement_atomic` actualizan ambos campos en la **misma transacción SQL** (`REVOKE ALL` impide `UPDATE` directo de `authenticated` sobre `corporate_tickets`). Sin riesgo de desincronización en carreras `completed`.
3. **Período `month` y zona horaria:**
   - WebApp usa el mes local del navegador hasta hoy `23:59:59.999`; la RPC usa `America/La_Paz` (`date_trunc('month', v_local_now)` a `+1 month`). En Bolivia (UTC-4) coinciden y la RPC es determinística sin depender de la zona horaria del dispositivo.

---

## 4. Validaciones Ejecutadas

- **PG17 (`node scripts/test_f03_f_driver_support_rpcs.mjs`):** **`F03_BLOQUE_F_PG17_ALL_PASS`**
  - `13` casos de semana operativa cubiertos: Lunes inicio (`>= start`), Martes, Sábado (`end - 1ms`), Domingo (`= end` y `end + 20h` / `Lunes 00:00 UTC`), Lunes siguiente (`end + 1d`), `-1 microsecond` antes del inicio, cambio de mes (`2026-11-30`..`2026-12-06`), cambio de año (`2025-12-29`..`2026-01-04`), y domingo retrocediendo a semana anterior (`2026-12-14`..`2026-12-20`).
  - Paridad 1:1 redondeo `24.03` contra `create_driver_settlement_atomic`.
  - Sincronización `rides.is_settled = true` + `corporate_tickets.status = 'settled'` en la misma transacción.
  - Rollback independiente en `DB_RB` intacto (`0` funciones residuales).
- **TypeScript / ESLint / Git:** `npx tsc --noEmit` (`0`), `npm run lint` (`0` errores, `5` warnings preexistentes), `git diff --check` (`PASS`).

---

## 5. Restricciones

- `0` cambios en Supabase Staging/Producción, Firebase, Vercel, `apps/jat-driver` o `apps/jat-demo`.
- `0` commits ni push.
