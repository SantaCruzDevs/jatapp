# FASE 03 — Reporte de Ejecución QA2 Bloque Read-Only

**Fecha:** 2026-12-21  
**Entorno:** Local (`http://localhost:3105`, `next start -p 3105`) conectado exclusivamente a **Supabase Staging (`sfasatzcowqwrtgsbagh`)**  
**Rama / HEAD:** `staging` / `730145024b192d4bbbfb7b2302a4b662de8b5731`  
**Alcance:** Exclusivamente pruebas RO (`QA2-01A`, `QA2-01B`, `QA2-01C`, `QA2-04A`, `QA2-04C`, `QA2-05A`). Ninguna prueba RW ejecutada.  

---

## 1. Matriz de Resultados (`PASS` / `FAIL` / `NOT RUN`)

| ID | Cuenta / Rol | Endpoint y Método | Esperado | Observado | Resultado |
|---|---|---|---|---|---|
| **QA2-01A** | Sin sesión (Anónimo) | `GET /api/realtime/rides` | `401` | HTTP `401` (`{"error":"Usuario no autenticado. Inicie sesión."}`) | **`PASS`** |
| **QA2-01B** | `CLIENT_USER` (`admin@baneco.bo`) | `GET /api/realtime/rides` | `403` | HTTP `403` (`application/json`, `{"error":"Rol no autorizado para Realtime."}`) | **`PASS`** |
| **QA2-01C (Central)** | `ADMIN` (`/operations`) | `GET /api/realtime/rides` | `200` SSE, `1` conexión, `0` WS `403` | HTTP `200` (`text/event-stream`), `1` SSE, `0` WS `403` | **`PASS`** |
| **QA2-01C (Driver)** | `DRIVER` (`Móvil #2`, `0` carreras) | `GET /api/realtime/rides` | `200` SSE, `1` conexión, `1x` carga inicial, `0` WS `403` | HTTP `200` (`text/event-stream`), `1` SSE (`reqid=23`), `1x` (`auth/me`, `drivers`, `rides` hoy/activas, `corporate_tickets`), `0` WS `403`, `0` errores consola | **`PASS`** |
| **QA2-04A** | `DRIVER` (`Móvil #2`, `0` carreras) | Red en reposo `60 s` (visible, SSE conectado) | `0` polling a `rides` o `/api/auth/me` | `0` polls a `rides` o `/api/auth/me` en `60 s`; `1` ping `/auth/v1/health` (`200`, `reqid=31`) | **`PASS`** |
| **QA2-04C** | `ADMIN` / `DRIVER` (`Móvil #2`) | Transición real `document.hidden` → `visible` | Cierre SSE al ocultar, `1` SSE + `1` reconciliación al volver | **`NOT RUN`** *(sin evidencia de transición `hidden → visible`: en `/driver` `pageId 84`, `reqid=91` `GET /api/realtime/rides` abierto a `16:26:45 GMT` permaneció único sin cierre/reapertura ni nueva reconciliación, y `auth/v1/health` `reqid=98..101` mostró 4 pings del ticker de `60 s` mientras CDP mantuvo activa la pestaña)* | **`NOT RUN`** |
| **QA2-05A** | `ADMIN` y `DRIVER` (`Móvil #2`) | `GET /api/realtime/rides` (inspección de frames) | Sin tokens, cookies, PII ni secretos | Frame inicial exacto `data: {"type":"status","status":"SUBSCRIBED"}\n\n`; `0` secretos/tokens/PII | **`PASS`** |

---

## 2. Hallazgos de Seguridad e Incidencias

- **Seguridad SSE:** Confirmado rechazo `401` sin sesión, rechazo `403` para `CLIENT_USER`, acceso `200` para `ADMIN` y `DRIVER` activo, ausencia de tokens/cookies/PII en el payload SSE inicial y `0` intentos WebSocket hacia `/api/supabase/realtime/v1/websocket`.
- **Observación `QA2-04C` (`pageId 84`, `reqid=69..101`):** El servidor local `next start -p 3105` no registra access logs HTTP por petición en consola. En Chrome Network (`pageId 84`) se observó una única conexión SSE (`reqid=91`, `16:26:45 GMT`), `1x` carga inicial (`reqid=87, 94..97`), `0` cierres/reaperturas SSE, `0` reconciliaciones posteriores y `4` solicitudes `GET .../auth/v1/health` (`200`, `reqid=98..101`) consistentes con el ticker de `60 s` en estado visible (`~5 min` transcurridos). No hubo evidencia de transición real `document.hidden → visible` mientras CDP permanecía adjunto, por lo que `QA2-04C` permanece **`NOT RUN`**.
- **Incidencia preexistente ajena a Fase 1 (no modificada):** Al iniciar sesión con `admin@baneco.bo` con `must_change_password = true`, `apps/jat-app/app/(auth)/force-password-change/page.tsx:50-56` llama a `createClient().auth.getUser()` (que con `persistSession: false` devuelve `user: null` localmente y redirige a `/login`), entrando en bucle silencioso con `middleware.ts` (`Verificando estado de seguridad de la cuenta...`). Queda documentado para corrección independiente (migrar a `/api/auth/me`).

---

## 3. Datos Preservados y Confirmación

- **Datos intactos en Staging (`sfasatzcowqwrtgsbagh`):** `21` conductores `available`, `0` carreras activas, cuentas y sesiones sin modificaciones ni escrituras.
- **Servidor local:** `next start -p 3105` detenido (`task-12360`).
- **Git (`staging`, `HEAD = 730145024b192d4bbbfb7b2302a4b662de8b5731`):** sin cambios adicionales en código, SQL, RLS, `apps/jat-driver` ni `apps/jat-demo`; sin deploy, commit ni push.
- **Pruebas RW (`QA2-01D`, `QA2-02`, `QA2-03`, `QA2-04B`, `QA2-05B`):** **NO EJECUTADAS** (requieren autorización expresa para escritura controlada en Staging).
