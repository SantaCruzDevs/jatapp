# FASE 03 — FASE 1: INFORME FINAL DE VERIFICACIÓN Y CIERRE DE QA

- **Fecha:** `2026-12-21`
- **Rama / `HEAD`:** `staging` @ `730145024b192d4bbbfb7b2302a4b662de8b5731`
- **Entorno remoto:** Supabase Staging (`sfasatzcowqwrtgsbagh`) — Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo` intactos
- **Archivos Fase 1 bajo prueba:**
  - `apps/jat-app/app/api/realtime/rides/route.ts`
  - `apps/jat-app/app/(dashboard)/driver/page.tsx`
  - `apps/jat-app/app/(dashboard)/operations/page.tsx`
  - `apps/jat-app/lib/offline/status.ts`
- **Dictamen:** **`FASE 03 — FASE 1: QA COMPLETE (LOCAL)`**

---

## 1. Resumen Ejecutivo

Se completaron las verificaciones pendientes del cierre de QA de Fase 1 (`Prueba B`, `Prueba C` real sin CDP y `Prueba D` en servidor y ambos clientes Web), junto con la validación estática completa (`tsc`, `eslint`, `next build`, `git diff --check`) y la verificación de integridad de Supabase Staging (`sfasatzcowqwrtgsbagh`).

| Prueba | Alcance | Resultado | Evidencia clave |
|---|---|---|---|
| **Prueba A** | `DRIVER` en estado `baja` (`403`) | **PASS** (previo) | Registrado en `FASE03_PHASE1_FINAL_QA_CLOSURE_REPORT.md` |
| **Prueba B** | Revocación `SESSION_REVOKED` + cierre de recursos SSE | **PASS** *(con nota técnica)* | Harness servidor (`EOF=true`, `REMOVED=1`, timers limpios) + vivo `http://localhost:3105` (`task-12756`) |
| **Prueba C (`/driver`)** | `document.hidden === true` real → `visible` (Firefox sin CDP) | **PASS** | ~1,9 min oculto con `0` requests; al volver `1` `eventsource` (`47 B`) + `1` reconciliación |
| **Prueba C (`/operations`)** | `document.hidden === true` real → `visible` (Edge sin CDP) | **PASS** | ~72 s oculto con `0` requests (`eventsource` inicial cerrado a `5.11 s`); al volver `1` `eventsource` (`267 B`) + `1` reconciliación |
| **Prueba D (Servidor)** | `CLOSED`, `CHANNEL_ERROR`, `TIMED_OUT` en `route.ts` | **PASS** | `TEST_CLOSED`, `TEST_CHANNEL_ERROR`, `TEST_TIMED_OUT` → `REMOVED_CHANNELS=1`, `STREAM_EOF=true` |
| **Prueba D (`/driver`)** | Manejo cliente de `CLOSED`, `CHANNEL_ERROR`, `TIMED_OUT` | **PASS** | Proxy `:3106` (`task-12774`) + Chrome: `maxActive=1`, `active=0` antes de cada reconexión, `0` errores JS |
| **Prueba D (`/operations`)** | Manejo cliente de `CLOSED`, `CHANNEL_ERROR`, `TIMED_OUT` + backoff | **PASS** | Proxy `:3106` (`task-12781`) + Chrome: backoff `+1.01s → +2.01s`, `maxActive=1`, `active=0` antes de reconectar, `0` errores JS |

---

## 2. Detalle Técnico de Verificaciones

### 2.1 Prueba B — `SESSION_REVOKED` y Cierre de Recursos SSE

1. **Harness en memoria sobre `apps/jat-app/app/api/realtime/rides/route.ts`:**
   - `MODE=REVOKE`: `HTTP=200`, `FRAMES=["data: {\"type\":\"status\",\"status\":\"SUBSCRIBED\"}",": keepalive",": keepalive",": keepalive","data: {\"type\":\"status\",\"status\":\"SESSION_REVOKED\"}"]`, `EOF=true`, `REMOVED=1`, `INTERVAL_CLEARED=true`, `TIMEOUT_CLEARED=true`.
   - `MODE=EXP`: `HTTP=200`, `FRAMES=["data: {\"type\":\"status\",\"status\":\"SUBSCRIBED\"}","data: {\"type\":\"status\",\"status\":\"SESSION_REVOKED\"}"]`, `EOF=true`, `REMOVED=1`, `INTERVAL_CLEARED=true`, `TIMEOUT_CLEARED=true`.
2. **Prueba en vivo contra `next start -p 3105` con usuario `DRIVER` efímero en Staging (`task-12756`):**
   - `+3.69s`: `SSE_HTTP=200`, `SUBSCRIBED`.
   - `+3.95s`: perfil revocado (`is_active=false`, `token_valid_after=now()`).
   - `+28.38s`, `+53.38s`, `+78.39s`: 3 keepalives.
   - `+104.07s` (4.º heartbeat): `FRAME: data: {"type":"status","status":"SESSION_REVOKED"}`.
   - No se emitió ningún keepalive en `+129s` (confirmando `clearInterval(heartbeat)` en `cleanup()`).
   - Llamadas posteriores con las mismas cookies: `POST_REVOKE_SSE_HTTP=403`, `POST_REVOKE_ME_HTTP=403`.
   - Usuario efímero eliminado (`CLEANED_EPHEMERAL_USER`).
   - **Nota técnica observada:** en `fetch()` de Node contra `next start`, `reader.read()` no recibió EOF de socket antes del abort a `135s` (`STREAM_EOF=false`), aunque `cleanup()` y `controller.close()` sí se ejecutaron (verificado en harness y por ausencia de keepalive a `+129s`) y el cliente `EventSource` ejecuta `closeSse()` inmediatamente al recibir `SESSION_REVOKED`.

### 2.2 Prueba C — Visibilidad Real `document.hidden` (Sin CDP)

1. **`/driver` en Firefox (`http://127.0.0.1:3105/driver`, Móvil #2):**
   - Captura de Red (`Finalizado: 1,78 min`, `23 solicitudes`): brecha vacía de ~1,9 min sin `rides`, `health` ni reconexiones `eventsource` mientras la pestaña permaneció oculta.
   - Al regresar: `1` nueva conexión `GET /api/realtime/rides` (`eventsource`, `47 B`) y `1` reconciliación (`drivers`, `rides` activas, `rides` completadas, `corporate_tickets`).
2. **`/operations` en Microsoft Edge (`http://127.0.0.1:3105/operations`, ADMIN):**
   - Captura de Red (`Finish: 1.4 min`, `49 requests`): `eventsource` inicial cerrado a `5.11 s`; brecha vacía desde ~`10 s` hasta ~`82 s` (~72 s oculto) con `0` requests.
   - Al regresar: `health` (`252 ms`), `1` conexión `GET /api/realtime/rides` (`eventsource`, `267 B`, `1.22 s`) y `1` reconciliación (`me`, `rides`, `drivers`, `companies`, `user_permissions`, `ride_timeline`).

### 2.3 Prueba D — Estados Terminales (`CLOSED`, `CHANNEL_ERROR`, `TIMED_OUT`)

1. **Servidor (`route.ts` harness):**
   - `TEST_CLOSED`: `HTTP=200`, `FIRST=SUBSCRIBED`, `FRAMES=["data: {\"type\":\"status\",\"status\":\"CLOSED\"}"]`, `REMOVED_CHANNELS=1`, `STREAM_EOF=true`.
   - `TEST_CHANNEL_ERROR`: `HTTP=200`, `FIRST=SUBSCRIBED`, `FRAMES=["data: {\"type\":\"status\",\"status\":\"CHANNEL_ERROR\"}"]`, `REMOVED_CHANNELS=1`, `STREAM_EOF=true`.
   - `TEST_TIMED_OUT`: `HTTP=200`, `FIRST=SUBSCRIBED`, `FRAMES=["data: {\"type\":\"status\",\"status\":\"TIMED_OUT\"}"]`, `REMOVED_CHANNELS=1`, `STREAM_EOF=true`.
2. **Cliente `/driver` (`task-12774` + navegador Chrome en proxy `:3106`):**
   - Secuencia `CLOSED` → `CHANNEL_ERROR` → `TIMED_OUT` → `SUBSCRIBED` completada con `maxActive=1`, cierre limpio (`active=0`) antes de cada `SSE_OPEN`, página `/driver` renderizada sin crashes ni errores JS sin capturar, usuario efímero eliminado.
3. **Cliente `/operations` (`task-12781` + navegador Chrome en proxy `:3106`):**
   - Secuencia `CLOSED` (`+15.47s`) → `CHANNEL_ERROR` (`+16.48s`, `+1.01s`) → `TIMED_OUT` (`+18.75s`, `+2.01s`) → `SUBSCRIBED` (`+20.98s`), `maxActive=1`, `active=0` antes de cada `SSE_OPEN`, tablero `/operations` renderizado sin crashes ni errores JS sin capturar, usuario efímero eliminado.

---

## 3. Validación Estática e Integridad Final

- `tsc --noEmit` (`apps/jat-app/tsconfig.json`): **`TSC_EXIT=0`**
- `npm --prefix apps/jat-app run lint`: **`LINT_EXIT=0`** (`0` errores, `5` warnings preexistentes)
- `npm --prefix apps/jat-app run build`: **`BUILD_EXIT=0`** (`40/40` páginas)
- `git diff --check -- AIProjectMemory/ apps/jat-app/`: **`DIFF_CHECK_EXIT=0`**
- **Supabase Staging (`sfasatzcowqwrtgsbagh`) Read-Only:**
  - `ACTIVE_RIDES=[]`
  - `DRIVERS_TOTAL=21`, `AVAILABLE=21`
  - `QA_EPHEMERAL_USERS=null`
  - `OUTBOX_COUNT=2`, `ACTIVE_FCM_COUNT=1`
- Servidor local `next start -p 3105` (`task-12736`) detenido correctamente.

---

## 4. Siguiente Paso

Fase 1 queda completamente validada en local. Pendiente únicamente autorización expresa del usuario para:
1. `commit` y `push` controlado a `origin/staging` (y medición en Vercel Preview), o
2. Inicio de **Fase 2** según `AIProjectMemory/FASE03_REALTIME_TARGET_ARCHITECTURE.md`.
