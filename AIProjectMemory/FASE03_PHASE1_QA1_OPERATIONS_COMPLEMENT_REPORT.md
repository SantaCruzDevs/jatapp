# FASE 03 — QA 1 Complementario: Operations (`/operations`)

**Fecha:** 2026-12-21  
**Entorno:** Local (`http://localhost:3105`, `next start -p 3105`) conectado exclusivamente a **Supabase Staging (`sfasatzcowqwrtgsbagh`)**  
**Rama / HEAD:** `staging` / `730145024b192d4bbbfb7b2302a4b662de8b5731`  
**Cuenta utilizada:** `ADMIN` (Operations)  

---

## 1. Resumen de Pruebas (`PASS` / `FAIL` / `NOT RUN`)

| Prueba | Resultado | Evidencia observada |
|---|---|---|
| Carga inicial única (`1x` por endpoint/dataset) | **`PASS`** | `reqid=76..115`: cada endpoint inicial ejecutado exactamente **1x** |
| Una sola conexión `GET /api/realtime/rides` | **`PASS`** | `1x` (`reqid=102`, HTTP `200`, `text/event-stream`) |
| `0` solicitudes a `/api/supabase/realtime/v1/websocket` | **`PASS`** | `0` intentos WebSocket |
| Sin duplicación de `user_permissions`, `/api/admin/permissions` ni `auth/me` | **`PASS`** | Todos **1x** en carga inicial |
| Cambio de `searchQuery` (`"QA"` → `"Moto"` → `""`) sin reconexión SSE | **`PASS`** | `0` nuevas conexiones `GET /api/realtime/rides`; `reqid=102` permaneció único |
| Pestaña oculta (`document.hidden === true`) → regreso (`visible`) | **`NOT RUN`** *(visibilidad real no observada en pestaña con CDP)* | Tras cambio de pestaña y regreso (`reqid=146..147`), `reqid=102` siguió abierto y solo se observaron 2 pings `/auth/v1/health` (`200`), sin cierre/reapertura SSE ni reconciliación (CDP activo o cambio entre ventanas impidió transición `document.hidden`) |

---

## 2. Evidencia Detallada de Red y Conteos

### A. Carga Inicial (`/operations`, `reqid=76..115`, `40` requests, `0` errores consola)
- **Autenticación y perfil:** `GET /api/auth/me` (`reqid=93`, `200`) — **1x**.
- **Datos iniciales de despacho:**
  - `GET /api/supabase/rest/v1/rides` (`reqid=94`, `200`) — **1x**.
  - `GET /api/supabase/rest/v1/drivers` (`reqid=95`, `200`) — **1x**.
  - `GET /api/supabase/rest/v1/companies` (`reqid=96`, `200`) — **1x**.
  - `GET /api/supabase/rest/v1/user_permissions` (`DISPATCH_CFG:%`, `reqid=97`, `200`) — **1x**.
  - `GET /api/supabase/rest/v1/ride_timeline` (`reqid=104`, `200`) — **1x**.
  - `GET /api/admin/permissions` (`reqid=108`, `200`) — **1x**.
- **Realtime SSE:** `GET /api/realtime/rides` (`reqid=102`, `200`) — **1x**.
- **WebSocket BFF:** `/api/supabase/realtime/v1/websocket` — **0**.
- **Prefetch / estáticos:** documento `/operations` (`reqid=76`), CSS/JS/fuentes/avatar (`reqid=77..92`) y prefetches RSC `?_rsc=...` (`reqid=98..101, 103, 105..107, 109..115`).

### B. Prueba de Búsqueda (`searchQuery`: `"QA"` → `"Moto"` → `""`, `reqid=116..145`, `30` requests, `0` errores consola)
- **Reconexiones SSE (`GET /api/realtime/rides`):** **`0`** (`reqid=102` se mantuvo abierto sin interrupción).
- **Solicitudes provocadas por el usuario (4 ciclos de búsqueda/limpieza):**
  - `GET /api/auth/me` (`200`): `4x` (`reqid=116, 123, 130, 138`)
  - `POST /api/supabase/rest/v1/rpc/get_driver_display_names` (`200`): `4x` (`reqid=117, 124, 131, 139`)
  - `GET /api/supabase/rest/v1/drivers` (`200`): `4x` (`reqid=118, 125, 132, 140`)
  - `GET /api/supabase/rest/v1/companies` (`200`): `4x` (`reqid=119, 126, 133, 141`)
  - `GET /api/supabase/rest/v1/user_permissions` (`200`): `4x` (`reqid=120, 127, 134, 142`)
  - `GET /api/supabase/rest/v1/rides` (`200`): `4x` (`reqid=121, 128, 135, 143`)
  - `GET /api/supabase/rest/v1/ride_timeline` (`200`): `2x` (`reqid=136, 144`)
  - `GET /api/admin/permissions` (`200`): `4x` (`reqid=122, 129, 137, 145`)

### C. Prueba de Pestaña Oculta (`reqid=146..147`)
- Tras el cambio manual de pestaña y regreso:
  - `reqid=102` (`GET /api/realtime/rides`) permaneció como única conexión SSE; no se observó cierre ni reapertura (`0` nuevos `GET /api/realtime/rides`, `0` reconciliaciones).
  - Se registraron únicamente `reqid=146` y `reqid=147` (`GET .../auth/v1/health`, `200`), confirmando que `document.hidden` no transitó a `true` en la pestaña mientras el inspector CDP estaba adjunto (o el cambio ocurrió sin ocultar `pageId 78`). Se clasifica **`NOT RUN`**.

---

## 3. Estado Git y Confirmación

- Servidor local `next start -p 3105` detenido (`task-12301`).
- Rama `staging`, `HEAD = 730145024b192d4bbbfb7b2302a4b662de8b5731`.
- **Confirmación:** Sin cambios en código, SQL, RLS, `apps/jat-driver` ni `apps/jat-demo`; sin escrituras en Staging o Producción; sin deploy, commit ni push.
