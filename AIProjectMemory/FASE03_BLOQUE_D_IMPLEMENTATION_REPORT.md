# FASE 03 — BLOQUE D: Informe de Implementación y Validación Local

- **Fecha:** `2026-12-15`
- **Rama / HEAD base:** `staging` / `77868b5b1b03df3a11934d1570a26f8d3124f59c` *(sin commits ni pushes)*
- **Ámbito:** Exclusivamente local (`apps/jat-app`); `apps/jat-demo`, Supabase Staging (`sfasatzcowqwrtgsbagh`) y Producción (`kttrzfwgccsukwkgogox`) intactos.
- **Conclusión:** **`LOCAL_D_PASS`**

---

## 1. Artefactos Creados / Modificados

| Tipo | Archivo | SHA-256 / Cambio |
| :--- | :--- | :--- |
| **Migración D** | `apps/jat-app/supabase/migrations/20261215000005_f03_d_realtime_rides_publication.sql` | `CEB5417D4CFE8868986066839854E3A9F847F2DD0050E2B4E5FD52C4F7E9ECF9` |
| **Rollback D** | `apps/jat-app/supabase/migrations/rollback/20261215000005_f03_d_realtime_rides_publication_rollback.sql` | `E1E1B20B4B1827658F8DDDB9BEB497F186F3276226AADF3CF18D8FB99B3B4665` |
| **Suite PG17** | `apps/jat-app/scripts/test_f03_d_realtime_rides_publication.mjs` | Pruebas `DB`, `DB_RB`, idempotencia y regresiones `A + B + B2 + C` |
| **UI Central** | `apps/jat-app/app/(dashboard)/operations/page.tsx` (`L586-594`) | Retirado exclusivamente el listener `postgres_changes` de `public.user_permissions`; conservados `loadSettings()` en `SUBSCRIBED` y `visibilitychange`, y polling `loadData()`. |

---

## 2. Resultados de Pruebas (Diferenciados: Ejecutadas vs Preparadas)

### 2.1 Ejecutadas y Aprobadas Localmente
- **PostgreSQL 17 Local (`DB` — `test_f03_d_realtime_rides_publication.mjs`):** **`FASE03_BLOQUE_D_LOCAL_PG17_PASS`**
  - Aplicación idempotente (`2x`) de `20261215000005`: `pg_publication_tables` para `supabase_realtime` contiene **únicamente `public.rides`** (`user_permissions`, `drivers`, `ride_timeline` ausentes); `relreplident = 'd'` (`DEFAULT`) y `relrowsecurity = true`.
  - **Regresiones:** BLOQUES **A**, **B**, **B2** y **C** `PASS`.
- **PostgreSQL 17 Local (`DB_RB` — Rollback idempotente):** **PASS**
  - Estado previo (`[]`, `relreplident = 'd'`) -> migración D (`['public.rides']`) -> rollback D aplicado `2x` -> `assert.deepEqual(postRbMeta, preDMeta)` **1:1 PASS**.
- **Aplicación (`apps/jat-app`):**
  - `npx tsc --noEmit`: `exit 0`.
  - `npm run lint`: `exit 0` (`0` errores, `5` warnings preexistentes en `login/page.tsx` y `admin/users/page.tsx`).
  - `npm run build` (`Next.js 16.3.8 Turbopack`): `exit 0`.

### 2.2 Preparadas (Pendientes de Staging / Preview)
- Verificación en Supabase Staging (`sfasatzcowqwrtgsbagh`) de `pg_publication_tables` tras aplicar la migración.
- Pruebas WebSocket E2E en Vercel Preview (`/operations` y `/driver` alcanzando `SUBSCRIBED`, latencia `< 2s`, `Case A` cancelación y `Driver A → Driver B` con `0` eventos Realtime en `Driver A`).
