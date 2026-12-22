# FASE 03 — Reporte de Ejecución QA2 RW (`DRIVER A → DRIVER B`)

**Fecha:** 2026-12-21  
**Entorno:** Supabase Staging (`sfasatzcowqwrtgsbagh`) + BFF local (`http://localhost:3105`, detenido al finalizar)  
**Rama / HEAD:** `staging` / `730145024b192d4bbbfb7b2302a4b662de8b5731`  
**Carrera sintética utilizada:** `SJ-2612-000089` (`id = 4f05400b-a77e-445c-9423-2756b2debe1c`, eliminada al finalizar)  

---

## 1. Prechecks Obligatorios (Ejecutados Antes de Escribir)

- **Proyecto confirmado:** `sfasatzcowqwrtgsbagh` (Staging; Producción `kttrzfwgccsukwkgogox` no consultada ni modificada).
- **Carreras activas previas:** `0` (`[]`).
- **DRIVER A (`Móvil #1`):** `d696443d-81e6-4063-a6e6-8965aca79e74` (`status = available`).
- **DRIVER B (`Móvil #2`):** `6a6a8792-540b-47a2-b901-1073395f444d` (`status = available`, token FCM `210535ea-...` activo).
- **`notification_outbox` previo:** `2` filas `PENDING` del `2026-12-18` (`8f751c2e...`, `a887451a...`).
- **Cron y flush:** Cron `/api/cron/notifications-dispatch` (`0 4 * * *` UTC) fuera de ventana (`~11 h`); `0` procesos `/api/notifications/flush` ejecutándose; RPCs invocadas directamente vía PostgREST sin pasar por `rides.ts`.

---

## 2. Resultados por Bloque y Matriz `PASS` / `FAIL` / `BLOCKED` / `NOT RUN`

| Bloque / Prueba | Resultado | Evidencia HTTP / SSE / UI y Tiempos |
|---|---|---|
| **Bloque A (`QA2-02`) — Aislamiento al asignar a DRIVER A** | **`PASS`** | `assign_ride_driver_atomic` → HTTP `200` (`success: true`, `Móvil #1`). `DRIVER A` SSE (`http://localhost:3105/api/realtime/rides`, `200`) recibió `1` evento (`status=assigned`, `driver_id=d696443d-...`, `DRIVER_SAFE_FIELDS` sin secretos) en **`523 ms`**, `0` duplicados. `DRIVER B` (`Móvil #2` en Chrome `pageId 84`) mantuvo **`0` carreras** y **`0` eventos** (`reqid=120` solo `/auth/v1/health`). |
| **Bloque C (`QA2-03`) — Reasignación `DRIVER A → DRIVER B` (Backend/A)** | **`PASS` parcial (Aislamiento A)** | `reassign_ride_driver_atomic` → HTTP `200` (`Móvil #2`). `DRIVER A` recibió **`0` eventos** en su stream SSE y `GET /rest/v1/rides` devolvió `[]` (`Móvil #1` = `available`, `Móvil #2` = `busy`). |
| **Bloque C (`QA2-03`) — Recepción y visualización en DRIVER B (`/driver` Web)** | **`FAIL / BLOCKED`** | **Incidencia 1:** La conexión SSE `reqid=91` de `Móvil #2` (abierta `18 min 38 s` antes) no entregó `SJ-2612-000089` tras la reasignación (`0` peticiones en `pageId 84`). **Incidencia 2 (causa raíz bloqueante en UI):** Al recargar `/driver`, `loadDriverData()` falló en `reqid=150` (`GET /api/supabase/rest/v1/rides`) con **HTTP `300` (`PGRST201`)**: `"Could not embed because more than one relationship was found for 'rides' and 'companies'"` (`rides_company_id_fkey` vs `rides_root_company_id_snapshot_fkey`). Por este bug preexistente en `driver/page.tsx:113-139`, `Móvil #2` no pudo cargar la carrera asignada. |
| **Bloque B (`QA2-04B`) — Polling residual `45 s` con carrera asignada** | **`BLOCKED`** | Bloqueado por `PGRST201` (`reqid=150` HTTP `300`): al no poder poblar `assignedRidesQueue`, la cola permaneció en `0` y el intervalo de `45 s` no pudo activarse para medición. |
| **Bloque D — Restauración Obligatoria y Verificación Final** | **`PASS`** | Eliminados exclusivamente los registros de `4f05400b-...`: `notification_outbox` (`3`), `ride_reassignments` (`1`), `ride_timeline` (`2`), `rides` (`1`), y `Móvil #2` restaurado a `available`. Verificado en Staging: `ACTIVE_RIDES = []`, `Móvil #1/#2 = available`, `2` filas previas de `notification_outbox` intactas (`8f751c2e...`, `a887451a...`), token FCM `210535ea-...` intacto, `0` flush ejecutados. |
| **`QA2-01D` / `QA2-05B` (Cuenta efímera `baja`/revocación)** | **`NOT RUN`** | No ejecutadas en esta ventana (pendiente corrección de `PGRST201` y nueva autorización). |

---

## 3. Incidencias y Hallazgos Críticos

1. **Bug bloqueante preexistente en `/driver` Web (`apps/jat-app/app/(dashboard)/driver/page.tsx:113-139`):**  
   La consulta de carreras activas usa `company:companies(id,business_name)` sin desambiguar la FK, provocando **HTTP `300` (`PGRST201`)** desde la incorporación de `rides_root_company_id_snapshot_fkey` (Block 4A). En contraste, `lib/services/rides.ts` sí utiliza `company:companies!rides_company_id_fkey`. Mientras no se corrija en `driver/page.tsx`, ningún conductor en `/driver` Web podrá visualizar carreras asignadas.
2. **Silencio en stream SSE tras `~18 min` (`reqid=91`):**  
   La conexión SSE de `Móvil #2` abierta a `16:26:45 GMT` no entregó el evento a `16:45:23 GMT` sin recarga (a diferencia de la conexión fresca de `DRIVER A`, que entregó en `523 ms`). Requiere inspección posterior del timeout/keepalive SSE o reconexión preventiva tras corregir `PGRST201`.

---

## 4. Confirmación

- No se modificó código, SQL, RLS, Flutter ni `apps/jat-demo`.
- No hubo `deploy`, `commit`, `push` ni operaciones en Producción.
- Servidor local `next start -p 3105` detenido (`task-12402`).
