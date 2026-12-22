# FASE 03 — Reporte Final de Ejecución QA2 RW (Post-Corrección `PGRST201` y SSE)

**Fecha:** 2026-12-21  
**Entorno:** Supabase Staging (`sfasatzcowqwrtgsbagh`) + BFF local (`http://localhost:3105` y `http://127.0.0.1:3105`, detenido al finalizar)  
**Rama / HEAD:** `staging` / `730145024b192d4bbbfb7b2302a4b662de8b5731`  
**Carrera sintética utilizada:** `SJ-2612-000090` (`id = 62fb63d6-6aac-4925-9a57-302194b064b1`, eliminada al finalizar)  
**Dictamen:** **`QA2 RW PASS`** *(ambos bloqueos previos `PGRST201` y entrega SSE resueltos y validados en navegador para `DRIVER A` y `DRIVER B`)*  

---

## 1. Matriz de Resultados (`PASS` / `FAIL` / `NOT RUN`)

| Prueba | Resultado | Evidencia observada en navegador y Staging |
|---|---|---|
| **Prechecks Staging** | **`PASS`** | `sfasatzcowqwrtgsbagh`, `0` carreras activas, `Móvil #1/#2` `available`, `2` filas previas en `notification_outbox` (`8f751c2e...`, `a887451a...`), token FCM `210535ea...` activo |
| **Bloque C (Pasos 1–4) — Asignación a `DRIVER A` (`Móvil #1`) e Isolación** | **`PASS`** | `assign_ride_driver_atomic` → HTTP `200` (`17:16:18.421Z`). **`Móvil #1` (`pageId 88`, `127.0.0.1:3105/driver`)** mostró `SJ-2612-000090` inmediatamente vía SSE (`0` refetches REST, `0` errores consola). **`Móvil #2` (`pageId 84`, `localhost:3105/driver`)** mantuvo **`0` carreras** y **`0` eventos** (`reqid=707` solo `/auth/v1/health`) |
| **Bloque C (Pasos 5–10) — Reasignación `DRIVER A → DRIVER B` en ambos navegadores** | **`PASS`** | `reassign_ride_driver_atomic` → HTTP `200` (`17:17:00.574Z`). **`Móvil #2` (`pageId 84`)** recibió y mostró `SJ-2612-000090` **inmediatamente vía SSE** sin recargar (`0` refetches REST, `0` errores consola). **`Móvil #1` (`pageId 88`)** recibió `0` eventos de B y eliminó `SJ-2612-000090` de su UI en su reconciliación residual de `45 s` (`reqid=91..95`, todos `200`, `0` errores consola) |
| **Bloque B (`QA2-04B`) — Polling residual `45 s` con carrera asignada (`Móvil #2`)** | **`PASS`** | Tras reautenticar `Móvil #2` en `pageId 84` (`reqid=746..774`, `PGRST201` eliminado → `reqid=773` `HTTP 200`), en ventana de `96 s` (`reqid=775..792`) ejecutó 3 lotes residuales (`17:21:45`, `17:22:31` `+46 s`, `17:23:15` `+44 s`), todos `200`, `0` polling de `10 s`, `0` SSE duplicadas (`reqid=768` única), `2` pings `/auth/v1/health` (`780, 787`) y `0` errores consola |
| **Verificación `PGRST201`** | **`PASS`** | `GET /api/supabase/rest/v1/rides?...companies!rides_company_id_fkey...` devolvió **HTTP `200`** tanto en `Móvil #1` (`reqid=94`) como en `Móvil #2` (`reqid=773, 778, 785, 791`) |
| **Protección FCM y `notification_outbox`** | **`PASS`** | `0` ejecuciones de `/api/notifications/flush`; `0` envíos FCM reales; token `210535ea-...` intacto; `2` filas previas del `2026-12-18` intactas |
| **Restauración Obligatoria y Verificación Final** | **`PASS`** | Eliminados exclusivamente los registros de `62fb63d6-...`: `notification_outbox` (`3`), `ride_reassignments` (`1`), `ride_timeline` (`2`), `rides` (`1`), y `Móvil #2` restaurado a `available`. Verificado: `ACTIVE_RIDES = []`, `Móvil #1/#2 = available`, `FINAL_QA_RIDE_EXISTS = []` |
| **`QA2-01D` / `QA2-05B` (Cuenta efímera `baja`/revocación)** | **`NOT RUN`** | Fuera de la autorización actual |

---

## 2. Nota Observada Durante la Ejecución

- En la primera ventana del Bloque C, a los `~50 s` de la reasignación, `pageId 84` (`Móvil #2` en `localhost:3105`) recibió `401` (`reqid=709`, `711..715`) porque en la preparación previa se había ejecutado `Cerrar Sesión` (`signOut({ scope: 'global' })`) sobre `Móvil #2` en la segunda pestaña (`127.0.0.1:3105`). Tras reiniciar sesión limpiamente de `Móvil #2` en `localhost:3105`, se completó el **Bloque B** íntegro durante `96 s` con `0` errores HTTP ni de consola.

---

## 3. Confirmación

- Servidor local detenido (`task-12613`).
- No se modificó código funcional, SQL, RLS, Flutter ni `apps/jat-demo`.
- No hubo `deploy`, `commit`, `push` ni operaciones en Producción.
