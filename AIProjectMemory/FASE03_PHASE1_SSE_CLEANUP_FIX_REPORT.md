# FASE 03 — FASE 1: INFORME DE CORRECCIÓN DE CLEANUP SSE (`route.ts`)

- **Fecha:** `2026-12-21`
- **Rama / `HEAD`:** `staging` @ `00449f4a36ecf4929edd375bc2ebc81eb189fa3f`
- **Archivo funcional modificado:** `apps/jat-app/app/api/realtime/rides/route.ts` (único archivo modificado en `apps/jat-app/`)
- **Dictamen:** **`FIX — PASS`** *(recursión eliminada y validada en local; pendiente autorización para commit/push y revalidación en Vercel Preview)*

---

## 1. Defecto Original y Causa Raíz

Durante el Preview QA (`dpl_HmJj6QVDwQdoB8wz9dgUvmsqgEfT`, commit `00449f4`), `vercel logs` (`nodejs24.x`) registró `63` errores (`71` líneas con `RangeError: Maximum call stack size exceeded` por `unhandledRejection`) en `/api/realtime/rides` al cerrar canales.

**Causa raíz confirmada en `apps/jat-app/app/api/realtime/rides/route.ts`:**
- `cleanup()` invocaba `realtimeClient.removeChannel(channel)` **antes** de asignar `channel = null;` y sin bandera de reentrada (`cleaningUp`).
- Cuando `removeChannel()` ejecutaba `unsubscribe()` y disparaba sincrónicamente `subscribe((status) => ...)` con `status === 'CLOSED'`, el callback volvía a invocar `cleanup()`, donde `channel` seguía siendo no nulo, entrando en recursión infinita hasta desbordar la pila (`Maximum call stack size exceeded`).

---

## 2. Corrección Aplicada

En `apps/jat-app/app/api/realtime/rides/route.ts`:
1. **Guarda de reentrada (`cleaningUp`):** `cleanup()` verifica `if (cleaningUp) return;` y marca `cleaningUp = true; closed = true;` al inicio.
2. **Desreferenciación previa de `channel`:** captura `const activeChannel = channel; channel = null;` **antes** de llamar a `realtimeClient.removeChannel(activeChannel)`.
3. **Cortocircuito en `subscribe`:** `.subscribe((status) => { if (closed || cleaningUp) return; ... })` ignora cualquier `CLOSED` emitido durante la limpieza.
4. **Manejo seguro de errores y socket:** envuelve `Promise.resolve(realtimeClient.removeChannel(activeChannel)).catch(() => {})` en `try/catch` (evitando `unhandledRejection` tanto sincrónico como asincrónico) y llama a `realtimeClient.realtime.disconnect()` en `try/catch`.
5. **Limpieza de timers y listener:** limpia `heartbeat`, `rotateTimer` y remueve `abortHandler` de `request.signal`.

---

## 3. Pruebas y Validaciones Ejecutadas

### 3.1 Suite de Lifecycle (`11/11 PASS`, `unhandledRejections=0`)
Ejecutada en harness Node directo sobre `apps/jat-app/app/api/realtime/rides/route.ts`:

| Escenario | Resultado | Evidencia |
|---|---|---|
| `SPONTANEOUS_CLOSED` | **PASS** | `removeChannel=1`, `disconnect=1`, `timersCleared=true`, `eof=true` |
| `REMOVE_TRIGGERS_SYNC_CLOSED` | **PASS** | `removeChannel=1`, `disconnect=1`, `timersCleared=true`, `eof=true`, `0` recursión |
| `REMOVE_TRIGGERS_ASYNC_CLOSED` | **PASS** | `removeChannel=1`, `disconnect=1`, `timersCleared=true`, `eof=true`, `0` recursión |
| `CHANNEL_ERROR` | **PASS** | `removeChannel=1`, `disconnect=1`, `timersCleared=true`, `eof=true` |
| `TIMED_OUT` | **PASS** | `removeChannel=1`, `disconnect=1`, `timersCleared=true`, `eof=true` |
| `CLIENT_ABORT` | **PASS** | `removeChannel=1`, `disconnect=1`, `timersCleared=true`, `abortListenersLeft=0`, `eof=true` |
| `NORMAL_ROTATE` | **PASS** | Frame `ROTATE`, `removeChannel=1`, `disconnect=1`, `timersCleared=true`, `eof=true` |
| `STREAM_CANCEL` | **PASS** | `removeChannel=1`, `disconnect=1`, `timersCleared=true`, `eof=true` |
| `REPEATED_CLEANUP_AND_ABORT` | **PASS** | `removeChannel=1`, `disconnect=1`, `timersCleared=true`, `abortListenersLeft=0`, `eof=true` |
| `REMOVE_THROWS_SYNC` | **PASS** | `removeChannel=1`, `disconnect=1`, `timersCleared=true`, `eof=true`, `unhandledRejections=0` |
| `REMOVE_REJECTS_ASYNC` | **PASS** | `removeChannel=1`, `disconnect=1`, `timersCleared=true`, `eof=true`, `unhandledRejections=0` |

### 3.2 Validación Estática y Build
- `tsc --noEmit` (`apps/jat-app/tsconfig.json`): **`TSC_EXIT=0`**
- `eslint app/api/realtime/rides/route.ts` (en `apps/jat-app`): **`ESLINT_EXIT=0`** (`0` errores, `0` warnings)
- `npm --prefix apps/jat-app run build`: **`BUILD_EXIT=0`** (`40/40` páginas)
- `git diff --check -- apps/jat-app/app/api/realtime/rides/route.ts`: **`0`** errores

---

## 4. Limitaciones y Pendientes

- La corrección está validada en local; queda pendiente autorización expresa del usuario para `commit`, `push` a `origin/staging` y revalidación en el nuevo Vercel Preview (`vercel logs`).
