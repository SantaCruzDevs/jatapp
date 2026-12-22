# FASE 03 — Auditoría Postimplementación de Fase 1 (READ-ONLY)

**Fecha:** 2026-12-21  
**Rama:** `staging`  
**HEAD:** `730145024b192d4bbbfb7b2302a4b662de8b5731`  
**Veredicto:** **`APPROVED WITH CONDITIONS`**  

---

## 1. Resumen Ejecutivo

Se auditó directamente el `git diff` completo de los 4 archivos funcionales modificados en Fase 1 (`app/api/realtime/rides/route.ts`, `app/(dashboard)/driver/page.tsx`, `app/(dashboard)/operations/page.tsx` y `lib/offline/status.ts`), contrastándolo contra `AIProjectMemory/FASE03_PHASE1_IMPLEMENTATION_PLAN.md` (incluidas Revisiones A, B y C) y el estado real del repositorio.

La implementación respeta estrictamente el alcance autorizado, elimina la fuente principal de las `26.000` respuestas `403` WebSocket en `/driver` Web, detiene el polling y cierra SSE en pestañas ocultas, desacopla `searchQuery` de `EventSource` en `/operations`, elimina la doble consulta a `getDispatchSettings()`, y mantiene intacta la seguridad `D-055` y el aislamiento RLS entre conductores.

Se identifican **3 observaciones menores no bloqueantes** y un conjunto obligatorio de **pruebas en vivo** antes de considerar cerrada la Fase 1 en Preview/Staging.

---

## 2. Verificación del Diff y Estado Git

- **Cambios staged (`git diff --cached --stat`):** Ninguno (`0`).
- **Cambios unstaged en `apps/jat-app/`:** Exclusivamente los 4 archivos autorizados:
  - `apps/jat-app/app/api/realtime/rides/route.ts` (`+173/-21`)
  - `apps/jat-app/app/(dashboard)/driver/page.tsx` (`+169/-58`)
  - `apps/jat-app/app/(dashboard)/operations/page.tsx` (`+214/-106`)
  - `apps/jat-app/lib/offline/status.ts` (`+91/-17`)
- **Cambios preexistentes preservados:** `.gitignore`, `apps/jat-driver/` (2 modificados + untracked), `20261215000007_f03_f_driver_support_rpcs.sql` (+ rollback), `lab/`, `scratch/`, `d052_*` y `AIProjectMemory/`.
- **`apps/jat-demo` y migraciones SQL:** Intactos (`0` cambios).

---

## 3. Hallazgos por Archivo

### 3.1 `apps/jat-app/app/api/realtime/rides/route.ts`
- **Conforme al plan y Revisión C:**
  - `requireActiveApiUser('api/realtime/rides', request)` autentica sesión, `is_active` y `token_valid_after`.
  - Allowlist `ALLOWED_ROLES` = `CENTRAL_ROLES` + `'DRIVER'` (`403` para `CLIENT_USER` y otros).
  - Resuelve `public.drivers` por `profile_id = auth.ctx.userId` y rechaza `403` si no existe o `status === 'baja'`.
  - Usa exclusivamente `ANON_KEY` + `realtimeClient.realtime.setAuth(userAccessToken)` (sin `SERVICE_ROLE_KEY`).
  - Aplica `filter: driver_id=eq.${resolvedDriverId}` como optimización sobre `rides_select_policy` (RLS), descarta defensivamente si `newRec.driver_id !== resolvedDriverId` y sanitiza con `DRIVER_SAFE_FIELDS`.
  - Revalida `exp` cada `25 s` y `profiles` (`is_active`, `role`, `token_valid_after`) cada 4 heartbeats (`~100 s`), ejecutando `SESSION_REVOKED` + `cleanup()` + `controller.close()`.
- **Observación:** Un fallo transitorio de red/BD en la revalidación de `~100 s` se ignora intencionalmente (`catch`) y se reintenta en el siguiente ciclo de `~100 s`; ante revocación sin fallo de BD, el cierre ocurre dentro de `<= 100 s`.

### 3.2 `apps/jat-app/app/(dashboard)/operations/page.tsx`
- **Conforme al plan y Revisión A:**
  - `EventSource` gestionado en `useEffect([triggerOperationsReconciliation])` con `eventSourceRef` y `loadDataRef` (sin stale closures; `searchQuery` no reinicia SSE).
  - Cierra SSE y detiene polling cuando `document.visibilityState === 'hidden'`; reconecta al volver a `visible` con `openSse(true)` y reconcilia en `SUBSCRIBED` (respaldo `2.000 ms`, guard `inFlightSyncRef` + debounce `1.000 ms`).
  - Eliminadas las llamadas duplicadas a `loadSettings()` en `SUBSCRIBED` y `visibilitychange`.
- **Eventos que producen vs no producen SSE:**
  - **Producen SSE:** `INSERT`, `UPDATE`, `DELETE` en `public.rides` (única tabla en `supabase_realtime`, `20261215000005`).
  - **NO producen SSE:** cambios de disponibilidad en `public.drivers` hechos desde Android (`available`/`offline`), cambios en `public.companies` o `public.user_permissions`.
- **Observación menor (OBS-P1-01):** En el montaje inicial, `useEffect([loadData])` dispara `loadData()` y `openSse(false)` dispara `SUBSCRIBED` ~200–1.500 ms después, ejecutando `triggerOperationsReconciliation()` porque el primer `loadData()` no actualiza `lastSyncAtRef.current`. Puede generar 2 cargas iniciales al abrir `/operations` (no afecta operación ni genera polling continuo).

### 3.3 `apps/jat-app/app/(dashboard)/driver/page.tsx`
- **Conforme al plan y Revisión B:**
  - Eliminado `supabase.channel(...)` vía `/api/supabase`. Consume `EventSource('/api/realtime/rides')`.
  - `assignedRidesQueue` contiene únicamente carreras `.in('status', ['assigned', 'ontheway']).eq('driver_id', drv.id)`, representando exactamente las carreras activas que requieren sincronización.
  - Polling = `0` cuando `document.hidden === true` o cuando `isRealtimeSubscribed && assignedRidesQueue.length === 0`.
  - Intervalo residual de `45.000 ms` activo únicamente cuando `(!isRealtimeSubscribed || assignedRidesQueue.length > 0) && document.visibilityState === 'visible'`, garantizando que una reasignación de `DRIVER A` → `DRIVER B` desaparezca de `DRIVER A` en `<= 45 s` incluso con SSE conectado.
- **Observación menor (OBS-P1-02):** Mismo comportamiento que `OBS-P1-01` en el montaje inicial: `hasInitialLoadedRef` dispara `loadDriverDataRef.current()` sin actualizar `lastSyncAtRef`, por lo que `SUBSCRIBED` puede disparar una segunda lectura inicial única.

### 3.4 `apps/jat-app/lib/offline/status.ts`
- **Conforme al plan:**
  - Singleton real (`monitorInitialized`), limpieza de intervalos (`stopHealthTicker`), limpieza de los 3 listeners (`stopConnectionMonitor`), dedup de requests (`inFlightHealthCheck`), pausa en `document.hidden`, reanudación en `visible` (`60 s` sano / `15 s` contingencia).

---

## 4. Riesgos Funcionales y de Seguridad

- **Riesgo funcional 1 (aceptado en Fase 1):** Cambios de estado de conductores en `public.drivers` hechos desde Android sin mutar `public.rides` no se reflejarán en la barra lateral de `/operations` hasta la siguiente acción, cambio de pestaña o recarga.
- **Riesgo funcional 2 (aceptado en Fase 1):** En Driver Web, una reasignación hacia otro móvil tarda hasta `45 s` en desaparecer si `DRIVER A` mantiene la pestaña visible sin cambiar de pestaña (resuelto en Fase 3 con Broadcast privado).
- **Riesgo de seguridad:** Ventana máxima de `~100 s` entre revocación administrativa (`is_active = false` / `token_valid_after`) y cierre proactivo de un stream SSE ya abierto (mitigado por `is_active_account()` en toda petición REST/RPC posterior).

---

## 5. Clasificación de Pruebas

- **Ejecutadas y `PASS`:**
  - `npx tsc --noEmit` (`TSC_EXIT=0`)
  - `npm run lint` (`LINT_EXIT=0`, `0` errores)
  - `npm run build` (`BUILD_EXIT=0`, `40/40` páginas)
  - `node scripts/test_f03_bloque1_httponly_web.mjs` (`HTTPONLY_TEST_EXIT=0`)
  - `git diff --check -- AIProjectMemory/ apps/jat-app/` (`exit code 0`)
- **Ejecutadas y `FAIL`:** Ninguna (`0`).
- **No ejecutadas (pendientes para QA en vivo tras autorización):**
  - *Automatizables sin escribir datos reales:* prueba HTTP `GET /api/realtime/rides` contra servidor local/Preview (`401` sin sesión, `403` `CLIENT_USER`, `200` `OPERATOR`, `200` `DRIVER`).
  - *Manuales en navegador (Chrome DevTools):*
    1. `/driver`: `0` requests a `/api/supabase/realtime/v1/websocket`; SSE `200`; `0` tráfico en pestaña oculta; `0` polling con `0` carreras; polling `45 s` con carrera activa; reasignación `DRIVER A` → `DRIVER B` desaparece de `A` (`<= 45 s`) y aparece en `B`.
    2. `/operations`: `1` SSE estable; `searchQuery` no reconecta SSE; `0` tráfico en pestaña oculta; `1` reconciliación al volver visible; sin doble consulta `user_permissions`.
    3. `status.ts`: `0` pings `/auth/v1/health` con pestaña oculta y banner offline funcional.
    4. Seguridad negativa con 2 conductores (`DRIVER A` no recibe eventos de `DRIVER B`) + conductor `baja`/inactivo (`403`).

---

## 6. Recomendaciones y Veredicto

- **Recomendaciones (no bloqueantes para QA):**
  1. Antes o durante el cierre de Fase 1, actualizar `lastSyncAtRef.current = Date.now()` en la carga inicial de `/operations` y `/driver` para evitar la doble lectura inicial (`OBS-P1-01/02`).
  2. Ejecutar la matriz de pruebas manuales y negativas en entorno local/Preview antes de medir la nueva línea base de consumo en Vercel.

### Veredicto Final: **`APPROVED WITH CONDITIONS`**
> Puede pasar a pruebas locales / Preview (`staging`) cumpliendo la ejecución obligatoria de las pruebas en vivo y negativas listadas en la §5 antes de declarar cerrada la Fase 1.
