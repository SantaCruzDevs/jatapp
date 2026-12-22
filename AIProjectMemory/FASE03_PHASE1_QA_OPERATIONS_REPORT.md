# FASE 03 — Reporte de QA Local de `/operations` (Post-Corrección `PGRST201` y Rotación SSE)

**Fecha:** 2026-12-21  
**Entorno:** Local (`http://localhost:3105`, `next start -p 3105`, detenido al finalizar) conectado exclusivamente a **Supabase Staging (`sfasatzcowqwrtgsbagh`)**  
**Rol utilizado:** `ADMIN` MotoJAT (Central)  
**Rama / HEAD:** `staging` / `730145024b192d4bbbfb7b2302a4b662de8b5731`  

---

## 1. Matriz de Resultados (`PASS` / `FAIL` / `NOT RUN`)

| Prueba | Objetivo | Resultado | Evidencia observada |
|---|---|---|---|
| **QA-OPS-01** | Conexión SSE `/api/realtime/rides` | **`PASS`** | `GET /api/realtime/rides` (`reqid=473`) → HTTP `200`, `Content-Type: text/event-stream`, **1** conexión SSE activa, frame `data: {"type":"status","status":"SUBSCRIBED"}\n\n` sin tokens, cookies ni secretos |
| **QA-OPS-02** | Carga inicial sin duplicados (`reqid=447..486`) | **`PASS`** | Todos **1x** (`200`): `auth/me` (`464`), `rides` (`465`), `drivers` (`466`), `companies` (`467`), `user_permissions` (`468`), `api/realtime/rides` (`473`), `ride_timeline` (`474`), `admin/permissions` (`484`); `0` WS `403`, `0` errores consola |
| **QA-OPS-03** | Búsqueda (`"QA"` → `"Moto"` → `""`) | **`PASS`** | `0` reconexiones SSE (`reqid=473` se mantuvo único durante `reqid=488..517`); `0` consultas periódicas |
| **QA-OPS-04** | Descanso en primer plano (`62 s`) | **`PASS`** | **1** SSE activa (`reqid=473`), `0` polling a `rides`, `0` duplicación de permisos, `0` errores consola; únicamente `1` ping `/auth/v1/health` (`reqid=519`, `200`) |
| **QA-OPS-05** | Rotación preventiva a `240 s` (`reqid=520..530`) | **`PASS`** | `reqid=473` (`17:03:23 GMT`) rotó limpiamente a los **`242 s`** a **1** nuevo `GET /api/realtime/rides` (`reqid=522`, `17:07:25 GMT`, `200`) sin conexiones simultáneas, disparando **1** sola reconciliación (`reqid=523..530`, todos `1x` y `200`), `0` errores consola |
| **QA-OPS-06** | Simulación de cierre y backoff progresivo | **`NOT RUN`** | No se simuló caída forzada de red/servidor para no alterar el entorno ni modificar código |
| **QA-OPS-07** | Cambio a pestaña oculta (`document.hidden`) → regreso | **`NOT RUN`** | Con CDP adjunto en Chrome no se demuestra transición real `document.hidden = true` |

---

## 2. Evidencias de Network y Consola

- **Carga inicial (`reqid=447..486`):** `40` requests, `0` errores de consola (solo `1` issue informativo de Chrome sobre atributo `id`/`name` en un campo de formulario).
- **Búsqueda (`reqid=488..517`):** `0` nuevos `GET /api/realtime/rides`.
- **Reposo `62 s`:** `reqid=519` (`GET .../auth/v1/health`, `200`).
- **Rotación `240 s` (`reqid=520..530`):** `reqid=520..521` (`auth/v1/health`, `200`), `reqid=522` (`GET /api/realtime/rides`, `200`, `17:07:25 GMT`), `reqid=523` (`auth/me`), `reqid=524` (`rpc/get_driver_display_names`), `reqid=525` (`drivers`), `reqid=526` (`companies`), `reqid=527` (`user_permissions`), `reqid=528` (`rides`), `reqid=529` (`ride_timeline`), `reqid=530` (`admin/permissions`) — todos `200` y `1x`.

---

## 3. Limitaciones y Confirmación

- **Limitaciones:** `QA-OPS-06` (backoff por error) y `QA-OPS-07` (`document.hidden` con CDP adjunto) quedaron `NOT RUN`.
- **Confirmación:** Servidor local detenido (`task-12572`). No se modificó código, SQL, RLS, Flutter ni `apps/jat-demo`; no hubo escrituras en Staging ni Producción, ni `deploy`, `commit` o `push`.
