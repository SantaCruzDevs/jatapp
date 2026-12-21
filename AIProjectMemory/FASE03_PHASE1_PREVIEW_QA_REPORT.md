# FASE 03 — FASE 1: INFORME DE QA FUNCIONAL DEL PREVIEW EN VERCEL

- **Fecha:** `2026-12-21`
- **Commit verificado:** `00449f4a36ecf4929edd375bc2ebc81eb189fa3f` (`staging`)
- **Deployment Vercel:** `dpl_HmJj6QVDwQdoB8wz9dgUvmsqgEfT` (`Preview`, `● Ready`, `iad1`)
- **URL:** `https://jatapp-capl7i0tm-daniel-murichis-projects.vercel.app` (alias `https://jatapp-git-staging-daniel-murichis-projects.vercel.app`)
- **Supabase utilizado:** STAGING (`sfasatzcowqwrtgsbagh`) — Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo` intactos
- **Dictamen:** **`PREVIEW QA — FAIL`** *(flujos funcionales en navegador completados, pero los logs runtime del Preview registraron `unhandledRejection: RangeError: Maximum call stack size exceeded` en `GET /api/realtime/rides` al ejecutar `cleanup()` → `removeChannel()`)*

---

## 1. Fase A — Preparación y Entorno

- **Deployment vs Commit:** `dpl_HmJj6QVDwQdoB8wz9dgUvmsqgEfT` clonó `staging` @ `00449f4`, target `preview` (no Production).
- **Deployment Protection:** Habilitada (`HTTP 302` → `https://vercel.com/sso-api?...`). Acceso autenticado mediante sesión normal de navegador.
- **Cuentas identificadas en Staging (`sfasatzcowqwrtgsbagh`) sin credenciales:**
  - `ADMIN`: `Fabiana` (`a2e6c88f-...`, `is_active: true`).
  - `DRIVER A` (baseline): `Lionel Messi` (Móvil `#1`, `available`).
  - `DRIVER B` (baseline): `Moto 2` (Móvil `#2`, `available`).
  - Cuentas efímeras creadas exclusivamente para QA y eliminadas al cierre: `OPERATOR` (`7a30a602-...`), `DRIVER A` (`Móvil #991`, `15a21222-...`), `DRIVER B` (`Móvil #992`, `bd1b1267-...`).
- **Estado inicial de Staging:** `ACTIVE_RIDES = []`, `notification_outbox` = `2` filas preexistentes (`8f751c2e-...`, `a887451a-...`), `user_device_tokens` = `1` token Android activo (`210535ea-...`).

---

## 2. Matriz de Resultados por Prueba

| Fase / Prueba | Alcance | Clasificación | Evidencia observada |
|---|---|---|---|
| **FASE A** | Preparación, commit, Preview, SSO, Staging | **PASS** | `00449f4`, `dpl_HmJj6QVDwQdoB8wz9dgUvmsqgEfT`, `sfasatzcowqwrtgsbagh`, `ACTIVE_RIDES=[]`. |
| **FASE B1** | `/operations` acceso `ADMIN` (`Fabiana`) | **PASS** | `/operations` `200`, `/api/auth/me` `200`, `/api/supabase/rest/v1/rides` `200`, `0` errores auth/JS, `0` reqs Prod. |
| **FASE B2** | `/operations` SSE `/api/realtime/rides` | **PASS** | `1` conexión `GET /api/realtime/rides` (`200`, `reqid=85`), `0` reconexiones en `5 s`, `0` `/api/supabase/realtime/v1/websocket`. |
| **FASE B3** | `/operations` búsqueda (`searchQuery`) | **PASS** *(obs. menor)* | `0` recreaciones de `/api/realtime/rides` (total siguió en `1`). Se observaron `4` ciclos de carga (`reqid=109..140`) al variar `"Baneco"` → `"Farmacorp"` → `""`. |
| **FASE B4** | `/operations` visibilidad real `document.hidden` ≥ 60s | **NOT EXECUTED** | No ejecutada en Preview por limitación de CDP en Chrome (ya validada en local sobre Edge en `FASE03_PHASE1_FINAL_VERIFICATION_REPORT.md`). |
| **FASE C** | `/driver` (`DRIVER A` `Móvil #991`): carga, SSE, ausencia WS 403/polling | **PASS** *(parcial en visibilidad)* | `/driver` `200`, muestra `QA-P-537460` (`ASIGNADA`), `1` SSE `GET /api/realtime/rides` (`200`, `reqid=186`), `0` WS `403`, `0` polling en `6 s`, `0` errores JS. Visibilidad `document.hidden` en Preview: `NOT EXECUTED` (limitación CDP). |
| **FASE D** | Asignación (`A`), reasignación (`A → B`), desaparición en `A`, aislamiento RLS | **PASS** | Reasignación `QA-P-537460` de `#991` a `#992`: RLS `rlsA=HIDDEN`, `rlsB=assigned`; en `48 s` desapareció de `/driver` de `A` vía reconciliación `45 s` (`200`, `reqid=204/205`); `B` inició sesión en `/driver`, visualizó `QA-P-537460` con `1` SSE (`200`, `reqid=246`) y `0` WS `403`. |
| **FASE E** | Revocación de sesión Web (`DRIVER B` `Móvil #992`) | **PASS** | Tras `is_active=false` + `token_valid_after=now()`: en `110 s` hubo `0` reconexiones a `/api/realtime/rides`, `3` `GET /api/auth/me` respondieron `403` (`reqid=264, 266, 268`), la UI mostró error de sesión y al recargar redirigió a `/login?error=profile_unavailable` (`200`) con `0` llamadas protegidas posteriores. |
| **FASE F** | Logs y métricas runtime de Vercel Preview | **FAIL** | `vercel logs` (`18:44–19:04Z`, `100` registros devueltos: `68` en `GET /api/realtime/rides`, `18` en `GET /api/auth/me`, `14` en `GET /api/supabase/rest/v1/rides`) registró **`63` errores (`71` líneas con `RangeError: Maximum call stack size exceeded`)** por `unhandledRejection` en `removeChannel` → `subscribe('CLOSED')` → `cleanup()`. |
| **FASE G** | Limpieza de Staging y verificación post-limpieza | **PASS** | Eliminados `ride`, `ride_timeline`, `notification_outbox` sintético, `user_permissions`, `drivers` y usuarios efímeros. `ACTIVE_RIDES=[]`, `DRIVERS_TOTAL=21`, `AVAILABLE=21`, `QA_USERS_LEFT=[]`, `OUTBOX_IDS` (`2` preexistentes intactas), `FCM_TOKENS` (`1` intacto). |

---

## 3. Hallazgo Crítico en Preview (`FASE F`)

- **Error observado en `vercel logs` (`dpl_HmJj6QVDwQdoB8wz9dgUvmsqgEfT`, `nodejs24.x`):**
  ```text
  unhandledRejection: RangeError: Maximum call stack size exceeded
    at eP.unsubscribe -> eI.removeChannel -> Object.callback -> eg.trigger
  ```
- **Causa raíz localizada en `apps/jat-app/app/api/realtime/rides/route.ts` (`L135-138`):**
  ```ts
  if (channel) {
    realtimeClient.removeChannel(channel);
    channel = null;
  }
  ```
  Al invocarse `cleanup()` desde el callback `channel.subscribe((status) => ...)` (o al cerrar la conexión), `realtimeClient.removeChannel(channel)` ejecuta `unsubscribe()` y vuelve a disparar sincrónicamente el callback con `status === 'CLOSED'` **antes** de asignar `channel = null;`, provocando recursión infinita hasta `Maximum call stack size exceeded` (`unhandledRejection` en la función serverless de Vercel).
- **Métricas de consumo:** No disponibles con granularidad completa (`Active CPU` / duración por ruta) desde `vercel logs`; además, la presencia de `63` logs de error por recursión en `cleanup()` invalida cualquier conclusión de optimización de consumo hasta corregir el defecto.

---

## 4. Limitaciones y Pruebas No Ejecutadas

- **Visibilidad real `document.hidden === true` (`FASE B4` y `FASE C`):** `NOT EXECUTED` en Preview dentro de Chrome controlado por CDP (validado previamente en local con Firefox y Edge).
- **Métricas agregadas de Vercel (`Active CPU`, duración por invocación):** no expuestas directamente por `vercel logs` CLI (`100` registros en la ventana `18:44:23Z–19:04:23Z`).

---

## 5. Siguiente Acción Recomendada

1. Esperar autorización expresa del usuario para corregir el orden de limpieza en `apps/jat-app/app/api/realtime/rides/route.ts` (`const ch = channel; channel = null; if (ch) void realtimeClient.removeChannel(ch).catch(() => {});` más `realtimeClient.realtime.disconnect()`), validarlo en local y repetir QA en Preview.
2. No iniciar Fase 2 hasta cerrar `PREVIEW QA — PASS`.

---

## 6. Iteración Correctiva Posterior (`2026-12-21` — `FIX — PASS` en Local)

- **Informe detallado:** `AIProjectMemory/FASE03_PHASE1_SSE_CLEANUP_FIX_REPORT.md`
- **Archivo modificado:** `apps/jat-app/app/api/realtime/rides/route.ts` (sin modificar otros archivos funcionales).
- **Corrección implementada:** bandera de reentrada `cleaningUp`, asignación `channel = null` previa a `removeChannel()`, cortocircuito en `subscribe` (`if (closed || cleaningUp) return;`), captura de errores sincrónicos y promesas rechazadas en `removeChannel()`, limpieza de `abortHandler` y `realtimeClient.realtime.disconnect()`.
- **Validación local:** `11/11` escenarios de lifecycle `PASS` (`removeChannel=1`, `unhandledRejections=0`, `0` recursión), `tsc` (`0`), `eslint` (`0`), `next build` (`40/40`), `git diff --check` (`0`).
- **Estado:** El dictamen histórico de `dpl_HmJj6QVDwQdoB8wz9dgUvmsqgEfT` permanece **`PREVIEW QA — FAIL`**; pendiente autorización para commit/push y revalidación en nuevo Preview.
