# FASE 03 — Reporte de Corrección de Doble Carga Inicial (`OBS-P1-01` y `OBS-P1-02`)

**Fecha:** 2026-12-21  
**Rama / HEAD:** `staging` / `730145024b192d4bbbfb7b2302a4b662de8b5731`  
**Estado:** `COMPLETADO` *(verificado `1x` en vivo en `/driver`; `tsc`/`eslint`/`next build` `PASS`)*  

---

## 1. Causa Confirmada de la Doble Carga

1. En `apps/jat-app/app/(dashboard)/operations/page.tsx`, `useEffect(() => { void loadData(); }, [loadData])` ejecutaba `loadData()` directamente sin registrar `inFlightSyncRef` ni `lastSyncAtRef`.
2. En `apps/jat-app/app/(dashboard)/driver/page.tsx`, `hasInitialLoadedRef` ejecutaba `loadDriverDataRef.current()` directamente sin registrar `inFlightSyncRef` ni `lastSyncAtRef`.
3. Simultáneamente, `openSse(false)` abría `EventSource('/api/realtime/rides')`, y al llegar el primer frame `SUBSCRIBED` (~100–1500 ms después), ambos módulos llamaban a `triggerReconciliation()` / `triggerOperationsReconciliation()`, provocando una segunda carga completa al inicio.

---

## 2. Solución Aplicada (Exclusivamente en 2 Archivos)

1. **`apps/jat-app/app/(dashboard)/operations/page.tsx`:**
   - La carga inicial y los cambios de `searchQuery` ahora pasan por `triggerOperationsReconciliation(false, true, true)` con un helper interno `executeSync` que coordina `inFlightSyncRef`, `lastSyncAtRef` y `pendingSearchSyncRef` (si `searchQuery` cambia mientras hay una petición en curso, encola una única recarga posterior sin duplicar ni perder la búsqueda).
   - Se incorporó `needsReconcileOnSubscribeRef` (inicializado en `false` al montar). Solo pasa a `true` cuando SSE se cierra/cae (`closeSse`, `onerror`, `CLOSED`, `CHANNEL_ERROR`, `TIMED_OUT`) o al reabrir desde pestaña oculta (`openSse(true)`). Por tanto, el `SUBSCRIBED` inicial nunca duplica la carga, mientras que las reconexiones posteriores sí reconcilian una sola vez.
2. **`apps/jat-app/app/(dashboard)/driver/page.tsx`:**
   - La carga inicial (`hasInitialLoadedRef`) pasa por `triggerReconciliation(false, true)` coordinado con `inFlightSyncRef` y `lastSyncAtRef`.
   - Incorporado `needsReconcileOnSubscribeRef` (`false` al montar; `true` en `closeSse`, `onerror`, `CLOSED`, `CHANNEL_ERROR`, `TIMED_OUT`, `openSse(true)`).
   - Preservado intacto el intervalo residual de `45.000 ms` cuando `(!isRealtimeSubscribed || assignedRidesQueue.length > 0) && document.visibilityState === 'visible'` y `0` cuando `assignedRidesQueue.length === 0` o `document.hidden === true`.

---

## 3. Pruebas y Validaciones Técnicas

### Validaciones estáticas y build (`apps/jat-app`)
- `npx tsc --noEmit`: **`PASS`** (`TSC_EXIT=0`).
- `npm run lint`: **`PASS`** (`LINT_EXIT=0`, `0` errores, `5` warnings preexistentes).
- `npm run build` (`Next.js 16.3.8 Turbopack`): **`PASS`** (`BUILD_EXIT=0`, `40/40` páginas).
- `git diff --check -- AIProjectMemory/ apps/jat-app/`: **`PASS`** (`exit code 0`).

### Pruebas en vivo (`http://localhost:3105` → Staging)
- **Driver Web (`/driver`, sesión `moto2`, recarga + espera `5 s` tras `SUBSCRIBED`):** **`PASS`**
  - `/api/auth/me`: **`1`** (`200`)
  - `/api/supabase/rest/v1/drivers`: **`1`** (`200`)
  - `/api/supabase/rest/v1/rides`: **`1x`** completadas hoy (`200`) + **`1x`** activas (`300`) *(antes `2x` cada una)*
  - `/api/supabase/rest/v1/corporate_tickets`: **`1`** (`200`)
  - `/api/realtime/rides`: **`1`** (`200`)
  - `/api/supabase/realtime/v1/websocket`: **`0`**; errores de consola: **`0`**.
- **Operations (`/operations` en vivo):** **`NOT RUN`** tras el fix (la sesión activa en Chrome pertenecía a `DRIVER` `moto2`; lógica homóloga verificada por inspección y compilación, verificable recargando `/operations` en Chrome con cuenta Central y contando `1x` por endpoint en Network).

---

## 4. Limitaciones Pendientes y Confirmación

- Quedan pendientes de ejecución en vivo (para QA 2): recarga `/operations` con `1x` en vivo, prueba manual `document.hidden === true` → `visible`, `CLIENT_USER` `403`, polling `45 s` con carrera asignada y reasignación `DRIVER A → DRIVER B`.
- **Confirmación:** Servidor local detenido (`task-12280`). No hubo `deploy`, `git commit`, `git push`, migraciones SQL ni escrituras en Staging o Producción; `apps/jat-demo`, `apps/jat-driver`, `route.ts` y `status.ts` no fueron modificados en esta intervención.
