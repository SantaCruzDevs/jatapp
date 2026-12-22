# FASE 03 — FASE 1: INFORME DE PREVIEW QA POST-CLEANUP FIX

- **Fecha:** `2026-12-21`
- **Commit publicado:** `e07aee79c0a82c53e203a135dee656905de30ae5` (`e07aee7`, rama `staging`, `git ls-remote` confirmado)
- **Deployment Vercel:** `dpl_GXWURKqWLx7ANTFAFKmrkmHk7JnG` (`Preview`, `● Ready`, `14s`, `iad1`)
- **URL:** `https://jatapp-n94orqmxq-daniel-murichis-projects.vercel.app` (alias `https://jatapp-git-staging-daniel-murichis-projects.vercel.app`)
- **Deployment Protection:** Habilitada (`HTTP 302` → `https://vercel.com/sso-api?...`)
- **Supabase utilizado:** STAGING (`sfasatzcowqwrtgsbagh`) — Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo` intactos
- **Dictamen:** **`PREVIEW QA — PASS WITH CONDITIONS`** *(todos los flujos ejecutados y logs runtime de Vercel `PASS` con `0` errores/`0` recursiones; `ROTATE 240s` en vivo sobre este Preview y visibilidad real `document.hidden` en Chrome CDP quedaron `NOT EXECUTED`)*

---

## 1. Fases 1–3 — Pre-Push, Push y Preview Build

- **Pre-push:** `staging`, `HEAD = e07aee79c0a82c53e203a135dee656905de30ae5`, `HEAD^ = 00449f4a36ecf4929edd375bc2ebc81eb189fa3f`, `0` staged, `apps/jat-demo` intacta, `origin/staging...HEAD = 0 1`.
- **Push:** `git push origin staging` (`00449f4..e07aee7`), `git ls-remote origin refs/heads/staging` = `e07aee79c0a82c53e203a135dee656905de30ae5`.
- **Preview Build (`19:35:36Z` / `15:35:36 -04:00`):** `Cloning github.com/SantaCruzDevs/jatapp (Branch: staging, Commit: e07aee7)`, `next build` `40/40` páginas, `status ● Ready`.

---

## 2. Matriz de Resultados — Fase 4 (Preview QA) y Fase 5 (Limpieza)

| Prueba | Alcance | Clasificación | Evidencia observada |
|---|---|---|---|
| **4A. SSE Operations** | `/operations` (`ADMIN` efímero `4dfee6e1-...`), SSE único, sin WS 403, `searchQuery` (`"QA-F"` → `""`), logout limpio | **PASS** | `/operations` `200` (`reqid=585`), `/api/auth/me` `200` (`reqid=603`), `1` SSE `GET /api/realtime/rides` (`200`, `reqid=608`), `0` WS `403`, `0` errores JS; `searchQuery` mantuvo la misma conexión SSE (`0` recreaciones). |
| **4A. Visibilidad `/operations`** | Transición real `document.hidden === true` → `visible` en Preview | **NOT EXECUTED** | No ejecutada en Chrome CDP (validada previamente en local sobre Edge). |
| **4B. SSE Driver** | `/driver` (`DRIVER A` `#991`, `DRIVER B` `#992`), SSE, asignación y reasignación `QA-F-818192`, aislamiento RLS, sin polling 10s | **PASS** | `A`: `/driver` `200`, `1` SSE (`200`, `reqid=426`), `0` WS `403`, `0` polling en `6 s`. Reasignación `A → B`: `rlsA=HIDDEN`, `rlsB=assigned`; en `48 s` desapareció en `A` vía reconciliación `45 s` (`200`, `reqid=449/450`). `B`: `/driver` `200`, `QA-F-818192` visible, `1` SSE (`200`, `reqid=492`), `0` WS `403`, `0` errores JS. |
| **4C. Ciclo de vida SSE** | `CLOSED` espontáneo, `CLOSED` por `removeChannel()`, `CHANNEL_ERROR`, `TIMED_OUT`, abort cliente, cancelación stream | **PASS** | Validado en harness `11/11 PASS` (`removeChannel=1`, `disconnect=1`, `timersCleared=true`, `eof=true`, `unhandledRejections=0`) + cierres reales por logout/recarga en Preview sin errores en runtime logs. |
| **4C. `ROTATE 240s` en Preview** | Espera continua `240 s` en vivo sobre `dpl_GXWURKqWLx7ANTFAFKmrkmHk7JnG` | **NOT EXECUTED** | Validado previamente en local/QA2 y harness (`NORMAL_ROTATE` `PASS`); no repetido en vivo `240 s` en esta sesión. |
| **4D. Revocación** | Revocación `DRIVER B` (`19:40:36.083Z`, `is_active=false`, `token_valid_after=now()`) | **PASS** | En `110 s` (`15:40:07` → `15:42:42`): `0` reconexiones SSE tras `reqid=492`, `3` `GET /api/auth/me` `403` (`reqid=510, 512, 514`), UI en error de sesión; al recargar redirigió a `/login?error=profile_unavailable`. |
| **4E. Logs Vercel** | `vercel logs --deployment jatapp-n94orqmxq-daniel-murichis-projects.vercel.app --since 15m` | **PASS** | `TOTAL_LOGS=2`, `ERRORS=0`, `RANGE_ERR=0`, `STACK_OVERFLOW=0`, `UNHANDLED_REJ=0`, `CLEANUP_ERR=0` (`BY_PATH={"OPTIONS /":2}`), frente a `63` errores (`71` líneas `RangeError: Maximum call stack size exceeded`) en `dpl_HmJj6QVDwQdoB8wz9dgUvmsqgEfT` (`00449f4`). |
| **5. Limpieza Staging** | Eliminación de `QA-F-818192` y cuentas efímeras | **PASS** | `ACTIVE_RIDES=[]`, `DRIVERS_TOTAL=21`, `AVAILABLE=21`, `QA_USERS_LEFT=[]`, `OUTBOX_IDS` (`2` preexistentes intactas), `FCM_TOKENS` (`1` intacto), `0` flush/FCM enviados. |

---

## 3. Conclusión y Siguiente Paso

La corrección `e07aee7` eliminó por completo la recursión infinita y los `unhandledRejection` en `GET /api/realtime/rides` bajo el runtime de Vercel Preview (`0` errores en `vercel logs`). Queda pendiente únicamente autorización del usuario para iniciar **Fase 2** (o ejecutar una medición adicional de `240 s` si desea cerrar `ROTATE` en vivo en Preview).
