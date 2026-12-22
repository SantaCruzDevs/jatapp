# REALTIME_ARCHITECTURE_DISCOVERY.md
## Investigación de Arquitectura Supabase Realtime y Fallback (`FASE 02`)

- **Fecha:** `2026-12-15`
- **Project Reference Staging verificado:** `sfasatzcowqwrtgsbagh` (`V2-01A` y `V5-03` en `STAGING_VERIFICATION_RESULTS_2026-12-15.md`)
- **Alcance:** Investigación `READ-ONLY` de Prioridad 4 (sin alterar publicaciones, configuraciones ni código).

---

## 1. Estado Actual: Local vs Supabase Staging

### Evidencia Local
- **Migraciones SQL (`apps/jat-app/supabase/migrations/`):** `0` ocurrencias de `supabase_realtime`, `ALTER PUBLICATION` o `REPLICA IDENTITY`.
- **`apps/jat-app/REALTIME_HANDOFF.md:41-44`:** Documenta que la publicación de `public.rides` en `supabase_realtime` y `REPLICA IDENTITY FULL` fueron configuradas manualmente en Supabase Cloud Dashboard (no versionadas en migraciones).
- **Consumidores Realtime en Next.js (`2` páginas únicamente):**
  1. `apps/jat-app/app/(dashboard)/operations/page.tsx:504-619` (`canal: 'realtime-rides-kanban'`): escucha `postgres_changes` (`event: '*'`) sobre `public.rides` y `public.user_permissions`.
  2. `apps/jat-app/app/(dashboard)/driver/page.tsx:158-346` (`canal: 'realtime-driver-operational-panel'`): escucha `postgres_changes` (`event: '*'`) sobre `public.rides`, con buffer previo a carga de perfil (`pendingRealtimeEventsRef`) y manejo de `Case A` (cancelación por Central) y `Case B` (reasignación a otro motoquero).
- **Autenticación y Fallback:** Ambas páginas llaman `supabase.realtime.setAuth(session.access_token)` al montar y en `onAuthStateChange`, usan polling adaptativo (`60,000 ms` si `isRealtimeSubscribed === true`, **`10,000 ms`** si `false`) y recarga en `visibilitychange`.

### Evidencia Staging (`V2-01A` y `V5-03`)
- **`V5-03` (`pg_publication_tables` para `supabase_realtime`):** **`0` filas** — ni `public.rides` ni `public.user_permissions` (ni `drivers` / `ride_timeline`) están publicadas en `supabase_realtime` en Staging.
- **`V2-01A` (`pg_class.relreplident`):** Todas las tablas (`rides`, `drivers`, `ride_timeline`, etc.) tienen `replica_identity = d` (`DEFAULT`).

---

## 2. Hallazgos Clasificados

### `RT-F02-01` — `public.rides` y `public.user_permissions` ausentes en `supabase_realtime` (`CONFIRMED_CONFIGURATION_GAP` — Severidad: ALTA)
- **Descripción:** Al haber `0` tablas en `supabase_realtime` en Staging y ninguna migración que las registre, las suscripciones de `/operations` y `/driver` no reciben eventos `postgres_changes` y permanecen permanentemente en **polling fallback de 10 segundos**.
- **Impacto / Riesgo:** Latencia de hasta `10s` en el tablero de Central y panel del conductor, consumo innecesario de consultas REST cada `10s` por cliente, y **no disparo de avisos operativos `Case A`** (cancelación por Central) en `driver/page.tsx` porque el polling reemplaza la cola sin calcular diff de carreras removidas.
- **Corrección recomendada:** Versionar en migración SQL (FASE 03) la inclusión idempotente de `public.rides` (y `public.user_permissions` para `/operations`) en `supabase_realtime`.

### `RT-F02-02` — Límite de RLS en reasignación de carreras (`DESIGN_GAP` — Severidad: ALTA para Android Driver)
- **Descripción:** `rides_select_policy` (`20261210000002:102-125`) restringe al `DRIVER` a leer solo filas donde `driver_id` sea suyo. En Supabase Realtime, las políticas `SELECT` se evalúan sobre la fila `NEW` en `UPDATE`.
- **Impacto / Riesgo:** Si Central reasigna una carrera de **Driver A → Driver B**, `NEW.driver_id` pasa a ser Driver B; Driver A falla `rides_select_policy` y **nunca recibe el evento `UPDATE` por Realtime** (ni siquiera con `REPLICA IDENTITY FULL`). Por ello `Case B` en `driver/page.tsx:235-251` es inalcanzable vía `postgres_changes` para `DRIVER`, y en Android Driver ocurriría lo mismo.
- **Corrección recomendada:** No relajar `rides_select_policy`. Mantener `postgres_changes` para nuevas asignaciones (`Driver B`) y actualizaciones sobre carreras propias (`cancelled` → `Driver A`), y **notificar al `Driver A` desplazado mediante FCM** desde Central/BFF en `reassign_ride_driver_atomic` + sincronización en app al abrir/refrescar.

### `RT-F02-03` — `REPLICA IDENTITY DEFAULT` vs `FULL` (`POTENTIAL_RISK` — Severidad: BAJA)
- **Descripción:** En Staging, `rides` tiene `REPLICA IDENTITY = d` (`DEFAULT`), por lo que en `UPDATE`/`DELETE` `payload.old` solo incluye `id` (PK).
- **Impacto:** Los handlers actuales de `/operations` y `/driver` solo leen `oldRide?.id` (funcionan con `DEFAULT`), pero `REALTIME_HANDOFF.md:43` contemplaba `FULL`. Para Android Driver, leer solo `payload.new` + `old.id` con `DEFAULT` es suficiente y evita sobrecarga de WAL, siempre que no se requieran columnas anteriores de `payload.old`.
- **Pruebas necesarias (`NEEDS_RUNTIME_VALIDATION`):** Prueba E2E en Staging tras publicar `public.rides` verificando recepción `SUBSCRIBED`, latencia `< 1s` en `INSERT`/`UPDATE`, aislamiento RLS entre Driver A y Driver B, y disparo FCM en reasignación.

---

## 3. Arquitectura Objetivo Recomendada (Central + Android Driver)

| Tabla | ¿Publicar en `supabase_realtime`? | `REPLICA IDENTITY` | Rol en Arquitectura |
| :--- | :---: | :---: | :--- |
| **`public.rides`** | **Sí** *(en migración controlada)* | `DEFAULT` *(suficiente para `new` + `old.id`)* | Central (`/operations`) y Android Driver (solo asignadas vía `rides_select_policy`) |
| **`public.user_permissions`** | **Sí** *(para `/operations`)* | `DEFAULT` | Refresco de configuración operativa en Central |
| **`public.drivers`** | **No necesario en v1** | `DEFAULT` | El driver muta su propio estado vía `set_driver_availability_atomic` |
| **`public.ride_timeline`** | **No necesario en v1** | `DEFAULT` | Se consulta bajo demanda al abrir detalle de carrera |

- **Complemento obligatorio para Android (`D-056` / `D-060`):**
  - **App en primer plano:** `Supabase Realtime` (`rides`) + refresh en `AppLifecycleState.resumed` + fallback polling moderado si el socket cae.
  - **App en segundo plano / cerrada / reasignación fuera de RLS:** **FCM** (`device_tokens` + envío servidor en `assign_ride_driver_atomic` y `reassign_ride_driver_atomic`) exclusivamente como señal de notificación; al abrir, Flutter consulta Supabase como fuente de verdad.
