# FASE 03 — Reporte de Línea Base de Consumo (Fase 0)

**Fecha:** 2026-12-21  
**Rama:** `staging`  
**HEAD:** `730145024b192d4bbbfb7b2302a4b662de8b5731`  
**Modalidad:** Medición y diagnóstico `READ-ONLY` (sin cambios funcionales)  

---

## 1. Estado del Repositorio

- **Rama actual:** `staging` (`HEAD` = `730145024b192d4bbbfb7b2302a4b662de8b5731`).
- **Cambios locales versionados preservados:** `.gitignore`, `apps/jat-driver/lib/features/auth/application/auth_controller.dart`, `apps/jat-driver/lib/features/auth/presentation/must_change_password_screen.dart` y archivos de `AIProjectMemory/`.
- **Archivos untracked preservados:** `apps/jat-driver/` (módulos Fases 01–03 Bloque 5), `apps/jat-app/supabase/migrations/20261215000007_f03_f_driver_support_rpcs.sql` (+ rollback), `apps/jat-app/scripts/test_f03_f_driver_support_rpcs.mjs`, `apps/jat-app/lab/`, `apps/jat-app/scratch/`, `d052_*` y documentos en `AIProjectMemory/`.
- **`apps/jat-demo` y Producción (`kttrzfwgccsukwkgogox`):** Intactos.

---

## 2. Período de Medición y Fuentes

- **Métricas históricas de Vercel Preview (proporcionadas por el propietario):** período **2026-12-17 a 2026-12-19**.
- **Inspección CLI Vercel (en vivo, 2026-12-21):** `vercel whoami` (`murichi-8120`), `vercel ls --limit 5` y `vercel inspect https://jatapp-rh6batb0i-daniel-murichis-projects.vercel.app` (`dpl_qZC5hG4v6dSiUPaBYmRPGAYnGY6x`, `target: preview`, `status: Ready`, alias `jatapp-git-staging-daniel-murichis-projects.vercel.app`, creada `2026-12-17 21:48:06 GMT-0400`).
- **Inspección estática de código:** `apps/jat-app` y `apps/jat-driver` al `2026-12-21`.

---

## 3. Métricas de Vercel (Preview — Históricas 2026-12-17 a 2026-12-19)

| Ruta / Indicador | Invocaciones | Observaciones verificadas |
|---|---:|---|
| `/api/supabase/[...path]` | `134.000` | Incluye peticiones REST permitidas + rechazos WebSocket `403` |
| `/api/supabase/rest/v1/rides` | `38.000` | Consultada en cada tick de `/operations` y 2 veces en cada tick de `/driver` |
| `/api/supabase/realtime/v1/websocket` | `26.000` | Respuestas `4XX` (`403`), `Error Rate: 0%`, `Timeout: 0%`, `Latencia avg: 13 ms`, `CPU avg: 30 ms` |
| `/api/supabase/rest/v1/drivers` | `25.000` | Consultada en cada tick de `/operations` y `/driver` |
| `/api/supabase/rest/v1/corporate_tickets` | `13.000` | Sin polling automático en código (ver §9) |
| `/api/supabase/rest/v1/user_permissions` | `12.000` | Consultada por `getDispatchSettings()` en `operations/page.tsx` |
| `/api/supabase/rest/v1/companies` | `12.000` | Consultada en cada tick de `/operations` |
| `/api/supabase/rest/v1/ride_timeline` | `8.900` | Consultada dentro de `getRides()` en `/operations` |

- **Preview vs Staging/Production:** Todas las métricas corresponden exclusivamente a **Vercel Preview** (`staging`). No hay métricas de Production mezcladas en esta línea base.

---

## 4. Métricas de Supabase Disponibles

- **Dato histórico reportado (Staging `sfasatzcowqwrtgsbagh`):** `~191.000` llamadas externas hacia Supabase Staging durante `2026-12-17` a `2026-12-19`.
- **Correlación verificada en código:** En `apps/jat-app/app/api/supabase/[...path]/route.ts`, cada petición permitida ejecuta `supabaseServer.auth.getUser()` (llamada externa #1 a Supabase Auth) + `fetch(upstreamUrl)` (llamada externa #2 a PostgREST). Descontando las `26.000` peticiones `403` de WebSocket, las `~108.000` peticiones REST permitidas explican hasta `~216.000` llamadas externas (consistente con `~191.000`).

---

## 5. Actividad por Endpoint y Origen en Código

1. **`/api/supabase/[...path]` (`route.ts:10-44`):**
   - Rechaza `realtime/v1/websocket` con `403` (`Ruta Supabase no permitida en el proxy BFF.`).
   - Cada llamada REST permitida genera 2 llamadas salientes a Staging (`getUser()` + `fetch`).
2. **`/api/realtime/rides` (`route.ts:15-114`):**
   - Puente SSE exclusivo de `CENTRAL_ROLES` (`SUPERADMIN`, `ADMIN`, `SUPERVISOR`, `OPERATOR`).
   - Suscripción server-side a `postgres_changes` en `public.rides` con heartbeat cada `25.000 ms` (sin consultas DB en el heartbeat).
3. **`/api/auth/me` (`route.ts:4-41`):**
   - Llamado por `getCurrentUserProfileClient()` en cada `loadData` de `/operations` (`L386`) y cada `loadDriverData` de `/driver` (`L87`).
4. **`/api/admin/permissions` (`lib/services/permissions.ts:3-15`):**
   - Llamado por `getUserPermissions()` en cada `loadData` de `/operations` (`L410`).

---

## 6. Frecuencia de Polling Identificada

| Pantalla / Módulo | Intervalo conectado | Intervalo desconectado | Pausa en `document.hidden` | Consultas de red por tick |
|---|---:|---:| :---: |---|
| `operations/page.tsx` (`L498-507`) | `60.000 ms` | `10.000 ms` | **No** | `rides`, `ride_timeline`, `drivers`, `companies`, `/api/auth/me`, `user_permissions` (`getDispatchSettings`), `/api/admin/permissions` (`7` requests HTTP por tick) |
| `driver/page.tsx` (`L294-307`) | `60.000 ms` | **`10.000 ms` (permanente)** | **No** | `/api/auth/me`, `drivers`, `getDriverCashSummary` (`rides`), `rides` activas (`4` requests HTTP por tick) |
| `lib/offline/status.ts` (`L109-122`) | `15.000 ms` | `15.000 ms` | **No** | `GET ${supabaseUrl}/auth/v1/health` (global, sin cleanup) |
| `driver/balance/page.tsx` | Sin polling | Sin polling | N/A | Solo al montar |
| `app/(company)/*` | Sin polling | Sin polling | N/A | Solo bajo demanda |

---

## 7. Comportamiento Realtime Actual

- **Web `/driver` (`driver/page.tsx:310-361`):** Intenta abrir WebSocket por `/api/supabase/realtime/v1/websocket` usando `createClient()` (`persistSession: false`). Recibe `403` continuo, mantiene `isRealtimeSubscribed = false` y queda atrapado en polling de `10 s`.
- **Web `/operations` (`operations/page.tsx:509-612`):** Usa `EventSource('/api/realtime/rides')`. Sin embargo, `useEffect` depende de `[loadData, loadSettings]` (`L612`) y `loadData` depende de `[searchQuery]` (`L495`), cerrando y reabriendo el stream SSE cada vez que cambia `searchQuery`. Además, al recibir `SUBSCRIBED` (`L524-526`) o `visibilitychange` (`L601-603`), llama a `loadSettings()` y `loadData(true)` secuencialmente, consultando `getDispatchSettings()` (`user_permissions`) **dos veces**.
- **Flutter Android (`apps/jat-driver`):** `SupabaseRideRealtimeService` (`ride_realtime_service.dart:99-168`) conecta **directamente** a Supabase Realtime (`driver-rides:$driverId` con `driver_id=eq.$driverId`), sin pasar por Vercel, con debounce `300 ms`, epoch anti-stale y fallback `45 s`. No es la causa de las `26.000` invocaciones `403` en Vercel.

---

## 8. Hallazgos Confirmados

1. Las `26.000` respuestas `4XX` en `/api/supabase/realtime/v1/websocket` provienen de `driver/page.tsx` Web (no de Flutter).
2. `driver/page.tsx` Web opera degradado permanentemente a polling de `10 s`.
3. Ni `operations/page.tsx`, ni `driver/page.tsx`, ni `lib/offline/status.ts` suspenden timers cuando `document.hidden === true`.
4. `operations/page.tsx` duplica `getDispatchSettings()` en `SUBSCRIBED` y `visibilitychange`, y re-crea `EventSource` al cambiar `searchQuery`.
5. No existe polling automático en Portal Corporativo (`app/(company)/*`) ni en `driver/balance/page.tsx`.

---

## 9. Hipótesis Pendientes de Validar

1. **Origen de `13.000` hits a `/api/supabase/rest/v1/corporate_tickets`:** Al no existir polling automático en código, se presume tráfico de pruebas funcionales/E2E del período `2026-12-17..19` o consultas repetidas en sesión manual; requiere verificación con logs por timestamp en Vercel/Supabase.
2. **Impacto exacto de sesiones con pestañas en segundo plano:** Cuantificar qué porcentaje de los `38.000` hits de `rides` provino de pestañas olvidadas abiertas en Preview.

---

## 10. Limitaciones de Medición

- La CLI de Vercel (`vercel ls`, `vercel inspect`) no expone métricas históricas agregadas de invocaciones por ruta, Active CPU ni distribución de códigos HTTP por endpoint; esas cifras provienen del resumen del Dashboard de Vercel Preview (`2026-12-17..19`) entregado por el usuario.
- No se dispone de acceso de lectura a métricas agregadas por tabla de Supabase Dashboard vía CLI local en esta sesión; las llamadas externas se correlacionaron mediante inspección directa del código del proxy BFF.
- No se ejecutaron pruebas de red ni escrituras en Staging/Preview durante Fase 0 por restricción de alcance.

---

## 11. Línea Base Oficial para Comparar Fase 1

| Indicador | Baseline Histórico (Preview `2026-12-17..19` / Código actual) |
|---|---|
| Invocaciones `/api/supabase/[...path]` | `134.000` |
| WebSocket `403` (`/api/supabase/realtime/v1/websocket`) | `26.000` (`13 ms` avg, `30 ms` CPU avg) |
| Polling en segundo plano (`document.hidden = true`) | Activo cada `10 s` (`/driver`), `60 s`/`10 s` (`/operations`) y `15 s` (`status.ts`) |
| Reconexiones SSE por búsqueda (`searchQuery`) | `1` cierre + reapertura de `/api/realtime/rides` por cada cambio de `searchQuery` |
| Consultas duplicadas por ciclo/evento en `/operations` | `getDispatchSettings()` (`user_permissions`) llamado 2 veces en `SUBSCRIBED` y `visibilitychange` |
| Llamadas externas Supabase Staging | `~191.000` |
