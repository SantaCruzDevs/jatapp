# FASE 03 — Reporte de QA 1 Local de Fase 1

**Fecha:** 2026-12-21  
**Entorno:** Local (`http://localhost:3105`, `next start -p 3105`) conectado exclusivamente a **Supabase Staging (`sfasatzcowqwrtgsbagh`)**  
**Rama / HEAD:** `staging` / `730145024b192d4bbbfb7b2302a4b662de8b5731`  
**Cuentas de prueba utilizadas:** (1) `ADMIN` (Operations); (2) `DRIVER` (`Móvil #2`, 0 carreras asignadas)  
**Dictamen:** **`QA1 PASS WITH CONDITIONS`**  

---

## 1. Resumen de Pruebas (PASS / FAIL / NOT RUN)

| Prueba | Resultado | Evidencia observada |
|---|---|---|
| Seguridad sin sesión: `GET /api/realtime/rides` | **`PASS`** | HTTP `401 Unauthorized` (`{"error":"Usuario no autenticado. Inicie sesión."}`) |
| Operations: carga inicial y `GET /api/realtime/rides` | **`PASS`** | HTTP `200`, `Content-Type: text/event-stream`, **1** conexión SSE (`reqid=69`), `0` errores de consola |
| Operations: payload SSE sin tokens/secretos | **`PASS`** | Frame inicial `data: {"type":"status","status":"SUBSCRIBED"}\n\n`; sin tokens ni cookies |
| Operations: `0` requests a `/api/supabase/realtime/v1/websocket` | **`PASS`** | `0` intentos WebSocket |
| Operations: `searchQuery` sin reconexión SSE | **`PASS`** | Al escribir `"QA"` y limpiar, el SSE (`reqid=69`) permaneció único (`1` conexión) |
| Operations: ausencia de polling en reposo (`20,5 s` visible) | **`PASS`** | `0` requests periódicos a `rides` ni `admin/permissions` |
| Driver Web (`Móvil #2`): `0` intentos WebSocket `403` | **`PASS`** | `0` requests a `/api/supabase/realtime/v1/websocket` |
| Driver Web (`Móvil #2`): conexión SSE `/api/realtime/rides` | **`PASS`** | HTTP `200`, `Content-Type: text/event-stream`, **1** conexión SSE (`reqid=193`), `0` errores consola/auth |
| Driver Web (`Móvil #2`): `0` polling en reposo (`>60 s`, `0` carreras) | **`PASS`** | `0` requests a `rides` o `/api/auth/me` durante `>60 s` |
| Offline Status (`lib/offline/status.ts`): intervalo saludable en visible | **`PASS`** | `1` petición `GET .../auth/v1/health` (`200`) en ventana `>60 s` (frente a `15 s` del baseline) |
| Cierre/reconexión SSE y pausa `/auth/v1/health` en `document.hidden === true` | **`NOT RUN` (limitación CDP)** | CDP `select_page(..., bringToFront: true)` no dispara `visibilitychange` / `document.hidden = true` en Chrome |
| Driver Web: polling residual `45 s` con carrera asignada y reasignación `A → B` | **`NOT RUN`** | `Móvil #2` tenía `0` carreras asignadas y estaba prohibido crear/reasignar carreras |
| Seguridad negativa `CLIENT_USER` (`403`), `DRIVER` `baja`, y aislamiento 2 drivers (`A` vs `B`) | **`NOT RUN`** | Sin sesión `CLIENT_USER` ni mutaciones de carreras/cuentas en QA 1 |

---

## 2. Evidencias de Network y Consola

- **Operations (`http://localhost:3105/operations`, `ADMIN`):**
  - `GET /api/realtime/rides`: `200`, `1` conexión SSE (`reqid=69`), `0` WS `403`, `0` errores de consola.
  - Carga inicial (`47` requests): `rides`, `drivers`, `companies`, `user_permissions`, `ride_timeline`, `/api/auth/me`, `/api/admin/permissions` ejecutados `x2` (confirma observación menor `OBS-P1-01`).
  - `searchQuery` (`"QA"` → limpiar): `14` requests REST (`reqid=94..107`), `0` cierres/reaperturas de SSE.
  - Reposo `20,5 s` visible: `0` polls a `rides`/`admin/permissions`; `1` `GET .../auth/v1/health` (`200`, `reqid=108`).
- **Driver Web (`http://localhost:3105/driver`, `DRIVER` `Móvil #2`, `0` carreras):**
  - `GET /api/realtime/rides`: `200`, `1` conexión SSE (`reqid=193`), `0` WS `403`, `0` errores de consola (`<no console messages found>`).
  - Carga inicial (`35` requests `reqid=174..208`): `/api/auth/me`, `drivers`, `rides` (hoy y activas), `corporate_tickets` ejecutados `x2` (confirma `OBS-P1-02`).
  - Reposo `>60 s` visible: `0` requests a `rides` o `/api/auth/me`; `1` `GET .../auth/v1/health` (`200`, `reqid=208`).

---

## 3. Hallazgos de Sincronización y Limitaciones

1. **Doble carga inicial (`OBS-P1-01` y `OBS-P1-02`):** Confirmado en Network de `/operations` y `/driver` (`x2` requests al montar porque el `useEffect` inicial no actualiza `lastSyncAtRef` antes de que llegue `SUBSCRIBED`). No afecta operación ni genera polling continuo.
2. **Limitación CDP en `visibilitychange`:** El cambio automatizado de pestaña en Chrome vía CDP `bringToFront` no dispara `document.hidden === true`; requiere verificación manual en Chrome (clic en otra pestaña o minimizar ventana) o prueba unitaria JSDOM/Playwright con visibilidad emulada.
3. **Datos no cubiertos por SSE:** En `/operations`, cambios en `public.drivers` realizados desde Android sin mutar `rides` permanecen estáticos hasta recarga, búsqueda o cambio de pestaña (comportamiento esperado de Fase 1).

---

## 4. Veredicto y Siguiente Paso

**Veredicto:** **`QA1 PASS WITH CONDITIONS`**  
El servidor local `next start -p 3105` fue detenido al finalizar (`task-12222` cerrado). No se modificó código, SQL, RLS ni datos en Staging. Queda pendiente de autorización del propietario para: (1) verificar manualmente `document.hidden` / `CLIENT_USER` / reasignación en QA 2 (Preview) o (2) corregir `OBS-P1-01/02` antes de publicar en `staging`.
