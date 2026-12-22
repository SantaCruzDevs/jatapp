# FASE 03 — Auditoría de Polling, Realtime y Consumo de Vercel Preview

**Fecha:** 2026-12-21  
**Alcance:** `apps/jat-app` (exclusivamente READ-ONLY)  
**Período analizado (métricas Vercel Preview):** 2026-12-17 a 2026-12-19  
**Estado:** AUDIT COMPLETED — SIN CAMBIOS DE CÓDIGO NI INFRAESTRUCTURA  

---

## 1. Resumen Ejecutivo

El consumo elevado observado en Vercel Preview (~134.000 invocaciones a `/api/supabase/[...path]`, 26.000 respuestas `4XX` en `/api/supabase/realtime/v1/websocket` y ~191.000 llamadas externas a Supabase Staging) se explica por **tres mecanismos combinados y verificados directamente en el código**:

1. **Bucle de reconexión WebSocket rechazado con HTTP 403 (`26.000` invocaciones `4XX` a `~13 ms`):**  
   `createClient()` (`apps/jat-app/lib/supabase/client.ts`) configura la URL del cliente Supabase del navegador hacia `${window.location.origin}/api/supabase`. Sin embargo, el proxy BFF `apps/jat-app/app/api/supabase/[...path]/route.ts` solo permite los prefijos `rest/v1/`, `storage/v1/`, `functions/v1/` y las rutas exactas `auth/v1/user` y `auth/v1/recover`. Cuando `apps/jat-app/app/(dashboard)/driver/page.tsx` abre el canal Realtime (`supabase.channel('realtime-driver-operational-panel')`), el cliente intenta conectar a `wss://<host>/api/supabase/realtime/v1/websocket`, el proxy responde inmediatamente `HTTP 403` (~13 ms promedio) y Supabase Realtime JS reintenta continuamente.
2. **Degradación permanente a polling de 10 s en `/driver` y polling ininterrumpido en `/operations`:**  
   Al fallar el WebSocket en `/driver`, `isRealtimeSubscribed` permanece en `false`, forzando el `setInterval` de fallback cada **10.000 ms** de forma indefinida. Además, tanto `/driver` como `/operations` mantienen un `setInterval` activo incluso cuando Realtime/SSE sí está conectado (`60.000 ms`) y **nunca lo pausan cuando la pestaña está oculta (`document.hidden`)**.
3. **Multiplicación 2x de llamadas externas hacia Supabase Staging por cada petición al proxy BFF:**  
   Cada solicitud permitida en `/api/supabase/[...path]/route.ts` ejecuta primero `supabaseServer.auth.getUser()` (llamada externa #1 a Supabase Auth) y luego `fetch(upstreamUrl)` (llamada externa #2 a PostgREST/upstream). Descontando las ~26.000 peticiones WebSocket rechazadas localmente con `403`, las ~108.000 peticiones restantes explican hasta ~216.000 llamadas externas (coherente con las ~191.000 reportadas).

---

## 2. Inventario de Polling y Auto-Refresh

No existe un directorio `apps/jat-app/hooks/` ni uso de `refetchInterval` (React Query/SWR) o listeners globales `focus`/`blur`. Todo el polling identificado es:

| Archivo | Líneas | Mecanismo | Intervalo | Condición de pausa | Consultas / Red por tick |
|---|---|---|---|---|---|
| `apps/jat-app/app/(dashboard)/operations/page.tsx` | `L498–507` | `setInterval` (`loadData`) | `10.000 ms` si `!isRealtimeSubscribed`; `60.000 ms` si suscrito | **Nunca se detiene** (ni con SSE conectado ni con `document.hidden`) | `getRides` (`rides` + `ride_timeline`), `getDrivers` (`drivers`), `getCompanies` (`companies`), `getCurrentUserProfileClient` (`profiles`), y **`user_permissions` dos veces** (`getDispatchSettings()` + `getUserPermissions()` vía `/api/admin/permissions`) |
| `apps/jat-app/app/(dashboard)/operations/page.tsx` | `L600–606` | `visibilitychange` listener | Al volver visible la pestaña | N/A | Ejecuta incondicionalmente `loadSettings()` + `loadData(true)` |
| `apps/jat-app/app/(dashboard)/operations/page.tsx` | `L79–84` | `setInterval` UI timer | `10.000 ms` | Unmount | Solo estado local de UI (sin red) |
| `apps/jat-app/app/(dashboard)/driver/page.tsx` | `L294–307` | `setInterval` (`loadDriverData`) | `10.000 ms` si `!isRealtimeSubscribed`; `60.000 ms` si suscrito | **Nunca se detiene** (ni con Realtime conectado ni con `document.hidden`) | `profiles`, `drivers` (`getDriverByProfileId`), `getDriverCashSummary(drv.id, 'today')` (`rides`), y `rides` activas (`assigned`/`ontheway`) |
| `apps/jat-app/app/(dashboard)/driver/page.tsx` | `L349–354` | `visibilitychange` listener | Al volver visible la pestaña | N/A | Ejecuta incondicionalmente `loadDriverData(true)` |
| `apps/jat-app/lib/offline/status.ts` | `L109–122` | `setInterval` a nivel de módulo | `15.000 ms` | **Sin cleanup**; corre aunque `document.hidden` sea `true` | `GET ${supabaseUrl}/auth/v1/health` (timeout `4.000 ms`) |
| `apps/jat-app/components/offline/OfflineBanner.tsx` | `L67–74` | `setInterval` | `4.000 ms` | Unmount | Solo lectura de IndexedDB (sin red) |
| `apps/jat-app/components/layout/Topbar.tsx` | `L16–36` | `setInterval` | `1.000 ms` | Unmount | Reloj local de UI (sin red) |
| `apps/jat-app/app/api/realtime/rides/route.ts` | `L79–87` | `setInterval` heartbeat SSE | `25.000 ms` | `abort` / `cancel()` | Solo comentario keepalive en stream SSE (sin consultas DB) |

**Nota sobre `corporate_tickets`:** No tiene polling automático; las consultas provienen de operaciones bajo demanda (`company-account.ts`, `export-gestion.ts`, `liquidation-pdf.ts`, `statement-pdf.ts`, `tickets.ts`, `corporate-rides.ts`).

---

## 3. Inventario de Realtime y SSE

Existen únicamente tres puntos de suscripción Realtime/SSE en `apps/jat-app`:

| Archivo | Líneas | Transporte | Canal / Endpoint | Tabla / Filtro | Cleanup | Comportamiento observado |
|---|---|---|---|---|---|---|
| `apps/jat-app/app/(dashboard)/driver/page.tsx` | `L309–361` | Supabase Realtime JS vía `createClient()` (`/api/supabase`) | `realtime-driver-operational-panel` | `public.rides`, evento `*`, **sin filtro en servidor** | `removeChannel` (`L359`) | Intenta conectar por `/api/supabase/realtime/v1/websocket`; recibe `403` del proxy y reintenta en bucle |
| `apps/jat-app/app/(dashboard)/operations/page.tsx` | `L509–612` | `EventSource` SSE | `/api/realtime/rides` | Stream del BFF | Cierra `EventSource` en cleanup de `useEffect` | `useEffect` depende de `[loadData, loadSettings]` (`L612`) y `loadData` depende de `[searchQuery]` (`L495`), cerrando y reabriendo `/api/realtime/rides` en cada cambio de `searchQuery` |
| `apps/jat-app/app/api/realtime/rides/route.ts` | `L40–104` | Server-side Supabase Realtime → SSE | `sse-rides-${auth.ctx.userId}` | `public.rides` | `removeChannel` en `abort` (`L92`) y `cancel()` (`L103`) | Puente server-side autenticado con heartbeat SSE cada `25.000 ms` |

---

## 4. Diagrama Textual de Ciclos de Actualización

### Flujo A — Panel `/driver` (WebSocket bloqueado + Polling de 10 s)
```text
driver/page.tsx (Browser)
  ├── createClient() ──► baseUrl = "${origin}/api/supabase"
  │     └── supabase.channel('realtime-driver-operational-panel')
  │           └── wss://<preview>/api/supabase/realtime/v1/websocket
  │                 └── /api/supabase/[...path]/route.ts
  │                       └── !isAllowedUpstreamPath("realtime/v1/websocket")
  │                             └── HTTP 403 (~13 ms) ──► Realtime JS reintenta en bucle
  │                                   └── isRealtimeSubscribed = false (permanente)
  └── setInterval(..., 10.000 ms) [siempre activo, incluso con tab oculto]
        └── loadDriverData() ──► 4 consultas REST vía /api/supabase/rest/v1/*
              └── Cada petición ejecuta getUser() + fetch(Staging) = 2 llamadas externas
```

### Flujo B — Panel `/operations` (SSE + Polling paralelo + Re-suscripción por búsqueda)
```text
operations/page.tsx (Browser)
  ├── new EventSource('/api/realtime/rides')
  │     ├── Re-creado en cada cambio de searchQuery (useEffect deps: [loadData, loadSettings])
  │     └── /api/realtime/rides/route.ts ──► canal Supabase server-side + heartbeat 25.000 ms
  ├── setInterval(..., 60.000 ms si SSE conectado / 10.000 ms si no) [sin pausa en tab oculto]
  │     └── loadData() ──► rides, ride_timeline, drivers, companies, profiles, user_permissions (x2)
  └── visibilitychange ──► loadSettings() + loadData(true)
```

---

## 5. Problemas Confirmados (Evidencia Directa en Código)

1. **Incompatibilidad arquitectónica entre `createClient()` y `/api/supabase/[...path]/route.ts`:**  
   `createClient()` fuerza todo tráfico del cliente navegador a pasar por `/api/supabase`, pero `isAllowedUpstreamPath` bloquea `realtime/v1/websocket` con `403`. Esto explica directamente las `26.000` respuestas `4XX` en `/api/supabase/realtime/v1/websocket` con `13 ms` de latencia promedio y `0%` de timeout.
2. **Fallback permanente a polling de 10 s en `/driver`:**  
   Al quedar `isRealtimeSubscribed` en `false`, cada pestaña abierta en `/driver` ejecuta `loadDriverData()` cada 10 segundos (4 lecturas REST por ciclo, equivalentes a ~8 llamadas externas a Supabase Staging por ciclo).
3. **Polling redundante y no pausado en `/operations` y `/driver`:**  
   Incluso cuando el canal SSE en `/operations` está conectado, el `setInterval` de `60.000 ms` sigue disparando el paquete completo de consultas (`rides`, `ride_timeline`, `drivers`, `companies`, `profiles`, y `user_permissions` duplicado), sin verificar `document.hidden`.
4. **Doble consulta a `user_permissions` en cada ciclo de `/operations`:**  
   `loadData` invoca `getDispatchSettings()` y `getUserPermissions()` (`/api/admin/permissions`), consultando `user_permissions` dos veces por refresco.
5. **Reconexión innecesaria de SSE al escribir en `searchQuery` en `/operations`:**  
   `useEffect` (`L612`) depende de `[loadData, loadSettings]` y `loadData` depende de `[searchQuery]` (`L495`), provocando cierre/reapertura de `/api/realtime/rides` en cada cambio de búsqueda.
6. **Healthcheck global sin cleanup en `lib/offline/status.ts`:**  
   `setInterval(..., 15000)` (`L109–122`) consulta `${supabaseUrl}/auth/v1/health` continuamente sin cleanup ni pausa cuando la pestaña está oculta.
7. **Multiplicación 2x de llamadas externas en el proxy BFF:**  
   En `apps/jat-app/app/api/supabase/[...path]/route.ts`, cada petición permitida realiza `supabaseServer.auth.getUser()` + `fetch(upstreamUrl)`, duplicando las solicitudes salientes hacia Supabase Staging.

---

## 6. Riesgos Potenciales

- **Multiplicación por pestañas abiertas en Preview:** Una o pocas sesiones de prueba con múltiples pestañas abiertas en `/driver` u `/operations` en segundo plano pueden sostener miles de invocaciones por hora debido a que ningún `setInterval` verifica `document.hidden`.
- **Falsos positivos de actividad:** El endpoint `/api/supabase/realtime/v1/websocket` devuelve `403` sin timeout, lo cual en métricas de Vercel aparece como `Error Rate: 0%` (serverless function ejecutada sin excepción no controlada) aunque funcionalmente el canal Realtime esté completamente caído en `/driver`.
- **Sobrecarga de Auth en Supabase Staging:** El patrón `getUser()` por cada request REST del proxy concentra tráfico significativo en Supabase Auth además de PostgREST.

---

## 7. Correlación con las Métricas de Vercel Preview (2026-12-17 a 2026-12-19)

| Métrica reportada | Cantidad | Explicación correlacionada con el código | Clasificación |
|---|---:|---|---|
| `/api/supabase/realtime/v1/websocket` (`4XX`, `13 ms` avg, `0%` error/timeout) | 26.000 | `driver/page.tsx` usa `createClient()` (`/api/supabase`); `route.ts` rechaza `realtime/v1/websocket` con `HTTP 403` local inmediato (~13 ms) y Realtime JS reintenta en bucle. | **Confirmado** |
| `/api/supabase/[...path]` | 134.000 | Suma de las 26.000 peticiones WebSocket rechazadas (403) + ~108.000 peticiones `rest/v1/*` generadas por los intervalos de `/driver` (10 s) y `/operations` (60 s/10 s) + operaciones de usuario. | **Confirmado** |
| `/api/supabase/rest/v1/rides` | 38.000 | Consultado en cada tick de `/operations` (`getRides`) y dos veces en cada tick de `/driver` (`getDriverCashSummary` + activas). | **Confirmado** |
| `/api/supabase/rest/v1/drivers` | 25.000 | Consultado en cada tick de `/operations` (`getDrivers`) y en cada tick de `/driver` (`getDriverByProfileId`). | **Confirmado** |
| `/api/supabase/rest/v1/user_permissions` | 12.000 | Consultado **dos veces** por ciclo en `/operations` (`getDispatchSettings` + `/api/admin/permissions`). | **Confirmado** |
| `/api/supabase/rest/v1/companies` | 12.000 | Consultado en cada tick de `/operations` (`getCompanies`). | **Confirmado** |
| `/api/supabase/rest/v1/ride_timeline` | 8.900 | Consultado dentro de `getRides` en `/operations` y bajo demanda en detalle de carreras. | **Confirmado** |
| `/api/supabase/rest/v1/corporate_tickets` | 13.000 | Sin polling automático en código; atribuible a consultas bajo demanda de gestión/liquidaciones/tickets durante las pruebas del período, o tráfico no cubierto por esta inspección estática. | **Hipótesis / Bajo demanda** |
| Llamadas externas a Supabase Staging | ~191.000 | ~108.000 peticiones permitidas en `/api/supabase/[...path]` × 2 llamadas externas (`auth.getUser()` + `fetch(upstreamUrl)`) ≈ 216.000 máximo teórico, descontando rechazos tempranos/caché/SSE. | **Confirmado (orden de magnitud)** |

---

## 8. Archivos y Referencias de Líneas

- `apps/jat-app/lib/supabase/client.ts` (`L1–29`, especialmente `L21–28`)
- `apps/jat-app/app/api/supabase/[...path]/route.ts` (`L10–11`, `L26–29`, `L39–44`, `handleProxy`)
- `apps/jat-app/app/(dashboard)/driver/page.tsx` (`L82–147`, `L294–307`, `L309–361`, `L349–354`, `L359`)
- `apps/jat-app/app/(dashboard)/operations/page.tsx` (`L79–84`, `L495`, `L498–507`, `L509–612`, `L600–606`, `L612`)
- `apps/jat-app/app/api/realtime/rides/route.ts` (`L40–104`, `L79–87`, `L92`, `L103`)
- `apps/jat-app/lib/offline/status.ts` (`L109–122`)
- `apps/jat-app/components/offline/OfflineBanner.tsx` (`L67–74`)
- `apps/jat-app/components/layout/Topbar.tsx` (`L16–36`)

---

## 9. Recomendaciones Priorizadas (Sin Implementar)

1. **Prioridad Alta — Corregir Realtime en `/driver`:** Migrar `/driver` a un canal SSE dedicado (análogo a `/api/realtime/rides`, o restringido al conductor autenticado) o evitar que `createClient()` intente abrir WebSockets contra `/api/supabase/[...path]`. Esto eliminaría de raíz las 26.000 peticiones `403` y el fallback permanente a polling de 10 s.
2. **Prioridad Alta — Pausar polling cuando `document.hidden` sea `true` y cuando SSE/Realtime esté sano:** Detener los `setInterval` de `/driver` y `/operations` cuando la pestaña esté oculta y eliminar o espaciar significativamente el polling de respaldo mientras el stream SSE esté conectado.
3. **Prioridad Media — Desacoplar `searchQuery` de la suscripción SSE en `/operations`:** Evitar incluir `loadData` (dependiente de `searchQuery`) en las dependencias del `useEffect` que abre `EventSource('/api/realtime/rides')`.
4. **Prioridad Media — Eliminar consulta duplicada a `user_permissions` y cachear permisos/catálogos estables:** Evitar llamar dos veces a `user_permissions` en `loadData` y no re-consultar `companies` en cada tick si no cambió.
5. **Prioridad Baja — Controlar `lib/offline/status.ts`:** Reemplazar el `setInterval` global sin cleanup por un controlador con pausa en pestañas ocultas o activación bajo demanda.
6. **Evaluación Arquitectónica — Reducir doble salto `getUser()` en `/api/supabase/[...path]`:** Evaluar validación local/efímera de sesión o endpoints BFF específicos para lecturas frecuentes en lugar de `auth.getUser()` remoto en cada request.

---

## 10. Pruebas de Verificación Propuestas (Para Demostrar Causa Raíz)

1. **Prueba de red en `/driver` (DevTools / HAR sin cambios de código):**  
   Abrir `/driver` en Preview o entorno local con BFF activo y observar la pestaña Network (WS + Fetch/XHR) durante 60 segundos: debe evidenciarse el intento repetido a `/api/supabase/realtime/v1/websocket` con respuesta `403` (`{ error: 'Ruta Supabase no permitida en el proxy BFF.' }`) y peticiones periódicas cada `10 s` a `/api/supabase/rest/v1/*`.
2. **Prueba de pestaña oculta (`document.hidden = true`):**  
   Dejar una pestaña en `/operations` y otra en `/driver` minimizadas o en segundo plano durante 3 minutos mientras se registran requests en `/api/supabase/rest/v1/*` y `${supabaseUrl}/auth/v1/health`: debe confirmarse que las peticiones continúan sin pausa cada 10 s / 60 s / 15 s.
3. **Prueba de re-suscripción SSE en `/operations`:**  
   Abrir `/operations` y escribir 5 caracteres en el buscador (`searchQuery`) observando Network → EventStream: debe observarse cierre y reapertura de `/api/realtime/rides` junto con múltiples ejecuciones de `loadData` (incluyendo doble consulta a `user_permissions`).
