# FASE 03 — Reporte de Implementación Controlada de Fase 1

**Fecha:** 2026-12-21  
**Rama:** `staging`  
**HEAD:** `730145024b192d4bbbfb7b2302a4b662de8b5731`  
**Estado:** `IMPLEMENTED LOCALLY — BUILD & STATIC CHECKS PASS — LIVE E2E PENDING`  

---

## 1. Estado Inicial de Git y HEAD

- **Rama:** `staging`
- **HEAD:** `730145024b192d4bbbfb7b2302a4b662de8b5731`
- **Preservación:** Se conservaron intactos todos los archivos modificados y untracked preexistentes (`.gitignore`, `apps/jat-driver/*`, `20261215000007_f03_f_driver_support_rpcs.sql` + rollback, `test_f03_f_driver_support_rpcs.mjs`, `lab/`, `scratch/`, `d052_*` y `AIProjectMemory/*`).

---

## 2. Archivos Funcionales Modificados (Alcance Estricto: 4 archivos)

1. `apps/jat-app/app/api/realtime/rides/route.ts` (`+173/-21`)
2. `apps/jat-app/app/(dashboard)/driver/page.tsx` (`+169/-58`)
3. `apps/jat-app/app/(dashboard)/operations/page.tsx` (`+214/-106`)
4. `apps/jat-app/lib/offline/status.ts` (`+91/-17`)

---

## 3. Descripción Técnica de Cada Cambio

### A. `apps/jat-app/app/api/realtime/rides/route.ts`
- Se amplió la allowlist a `CENTRAL_ROLES` (`SUPERADMIN`, `ADMIN`, `SUPERVISOR`, `OPERATOR`) + `'DRIVER'` (manteniendo `403` para `CLIENT_USER` y cualquier otro rol).
- Para `DRIVER`, se resuelve `public.drivers` (`id, status`) por `profile_id = auth.ctx.userId`; si no existe ficha o `status === 'baja'`, devuelve `403`.
- La suscripción Realtime utiliza exclusivamente `NEXT_PUBLIC_SUPABASE_ANON_KEY` + `realtimeClient.realtime.setAuth(auth.ctx.accessToken)` (sin `SERVICE_ROLE_KEY`), delegando la autorización en `rides_select_policy` (RLS) y aplicando `filter: driver_id=eq.${driver.id}` como optimización.
- Defensa en profundidad antes de `send()`: para `DRIVER`, descarta cualquier frame cuyo `new.driver_id` difiera de `resolvedDriverId` y sanitiza el payload (`DRIVER_SAFE_FIELDS`).
- **Control adicional de sesión:** En cada heartbeat (`25 s`) verifica `exp` del JWT; cada 4 heartbeats (`~100 s`) revalida `profiles.is_active`, `role` y `token_valid_after` (`isTokenIssuedBeforeCutoff`). Si expiró o fue revocada, emite `{ type: 'status', status: 'SESSION_REVOKED' }` y cierra stream + canal.

### B. `apps/jat-app/app/(dashboard)/driver/page.tsx`
- Se eliminó la suscripción directa mediante `createClient()` (`/api/supabase/realtime/v1/websocket`) que producía respuestas `403` en bucle.
- Se conectó a `EventSource('/api/realtime/rides')` mediante un único `eventSourceRef` en `useEffect([])` con refs actualizadas (`loadDriverDataRef`, `handleRealtimePayloadRef`, `driverRef`).
- Al ocultarse la pestaña (`document.hidden === true`) se cierra inmediatamente el `EventSource` y se detienen todos los intervalos; al volver a `visible` se reabre sin duplicados y se ejecuta una única reconciliación (`triggerReconciliation` con guard `inFlightSyncRef` + debounce `1.000 ms` y fallback de `2.000 ms` si no llega `SUBSCRIBED`).
- **Reconciliación por reasignación:** Polling = `0` cuando `document.hidden === true` o cuando `isRealtimeSubscribed && assignedRidesQueue.length === 0`. Se mantiene intervalo residual de `45.000 ms` exclusivamente cuando `assignedRidesQueue.length > 0 && !document.hidden` (o SSE caído y `!document.hidden`).

### C. `apps/jat-app/app/(dashboard)/operations/page.tsx`
- Se desacopló el ciclo de vida de `EventSource('/api/realtime/rides')` en un `useEffect([])` con `eventSourceRef` y `loadDataRef`, evitando que cambios en `searchQuery` cierren o reabran la conexión SSE.
- Cierre inmediato de SSE y detención de polling al pasar a `document.hidden === true`; reconexión única al volver a `visible` con reconciliación única en `SUBSCRIBED` (`inFlightSyncRef` + `lastSyncAtRef`).
- Polling en `0` mientras `isRealtimeSubscribed === true` o `document.hidden === true`; fallback de `45.000 ms` solo si `!isRealtimeSubscribed && !document.hidden`.
- Eliminadas las llamadas redundantes a `loadSettings()` en `SUBSCRIBED` y `visibilitychange`, eliminando la consulta duplicada a `getDispatchSettings()` (`user_permissions`) por evento.

### D. `apps/jat-app/lib/offline/status.ts`
- Reemplazado el `setInterval(..., 15000)` global sin cleanup por un monitor singleton (`ensureMonitorInitialized`, `stopConnectionMonitor`).
- Detiene el ticker inmediatamente cuando `document.visibilityState !== 'visible'` o `listeners.size === 0`; reanuda al volver a `visible` (ejecutando `checkRealBackendHealth()` si está en contingencia o pasaron `>= 30 s`), con intervalo de `60.000 ms` en estado sano y `15.000 ms` en contingencia visible.

---

## 4. Problemas Corregidos

1. Eliminado intento WebSocket `403` desde `driver/page.tsx` contra `/api/supabase/realtime/v1/websocket`.
2. Eliminado polling continuo en pestañas ocultas (`driver/page.tsx`, `operations/page.tsx`, `lib/offline/status.ts`).
3. Eliminado cierre/reapertura de SSE en `operations/page.tsx` al escribir en `searchQuery`.
4. Eliminada consulta duplicada de `getDispatchSettings()` (`user_permissions`) en `SUBSCRIBED` y `visibilitychange`.

---

## 5. Pruebas Ejecutadas y Resultados

- `node scripts/test_f03_bloque1_httponly_web.mjs`: **`PASS`** (`HTTPONLY_TEST_EXIT=0`, contratos `HttpOnly`, CSRF y ausencia de tokens en navegador).
- Pruebas en vivo / navegador (`DRIVER A`/`DRIVER B` SSE, `401`/`403` runtime, pestaña oculta en Chrome, reasignación en vivo): **`NOT RUN`** en esta sesión local (sin despliegue ni arranque de servidor; pendientes de QA controlado).

---

## 6. Validaciones de Seguridad

- Verificado en código que `app/api/realtime/rides/route.ts` exige `requireActiveApiUser`, valida allowlist de roles, verifica `drivers.status !== 'baja'`, usa `ANON_KEY` + JWT de usuario (sin `SERVICE_ROLE_KEY`), filtra defensivamente por `driver_id` y revalida `exp`/`is_active`/`token_valid_after` en el stream.
- `test_f03_bloque1_httponly_web.mjs`: **`PASS`**.

---

## 7. Resultados de TypeScript, ESLint y Build

- `npx tsc --noEmit`: **`PASS`** (`TSC_EXIT=0`).
- `npm run lint`: **`PASS`** (`LINT_EXIT=0`, `0` errores, `5` warnings preexistentes en `login/page.tsx` y `admin/users/page.tsx`).
- `npm run build` (`Next.js 16.3.8 Turbopack`): **`PASS`** (`BUILD_EXIT=0`, `40/40` páginas estáticas generadas, `/api/realtime/rides` compilado).
- `git diff --check -- apps/jat-app/`: **`PASS`** (`exit code 0`).

---

## 8. Limitaciones Conocidas y Riesgos Pendientes

- En una conexión SSE abierta, la revocación de sesión (`is_active = false` o `token_valid_after`) se detecta en la siguiente revalidación periódica (`~100 s`) o al expirar `exp` del JWT (`25 s` check).
- En **Driver Web**, una reasignación hacia otro móvil mientras `DRIVER A` mantiene la pestaña visible depende de la reconciliación residual de `45 s` (hasta implementar Broadcast privado en Fase 3).
- El consumo real reducido en Vercel/Supabase solo podrá confirmarse mediante medición en Preview/Staging tras autorizar despliegue/QA.

---

## 9. Comparación Esperada Frente a Línea Base (`FASE03_BASELINE_CONSUMPTION_REPORT.md`)

| Indicador | Baseline (`2026-12-17..19`) | Esperado tras Fase 1 *(a validar en medición post-despliegue)* |
|---|---:|---|
| WebSocket `403` (`/api/supabase/realtime/v1/websocket`) | `26.000` | `0` |
| Polling y SSE en pestaña oculta | Activo (`10 s` / `60 s` / `15 s`) | `0` |
| Reconexiones SSE por `searchQuery` | `1` por cambio | `0` |
| Consulta duplicada `getDispatchSettings` en `/operations` | Duplicada en `SUBSCRIBED` y `visibilitychange` | Eliminada |

---

## 10. Archivos Preexistentes Preservados y Confirmación

- Todos los archivos untracked y cambios locales preexistentes en `apps/jat-driver/`, `apps/jat-app/lab/`, `apps/jat-app/scratch/`, migración `20261215000007` y `AIProjectMemory/` fueron preservados intactos.
- **Confirmación expresa:** No se realizó `deploy`, `git commit`, `git push`, migraciones SQL ni cambios en `apps/jat-demo`, Supabase o Producción.
