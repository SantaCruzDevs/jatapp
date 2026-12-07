# CUSTOM_ACCESS_TOKEN_HOOK_INVESTIGATION.md — Investigación Empírica B2–B5.2 (JATapp)

**Fecha:** 2026-12-03  
**Rama:** `staging` (`HEAD` local `dc8d21e915e90b7c344f7f41cc21cf98e85d3186`)  
**Origen de la evidencia:** Ejecuciones reales sobre Supabase Staging (`sfasatzcowqwrtgsbagh`) y registros verificados durante esta sesión de investigación (la evidencia primaria de Auth Logs HTTP proviene de los registros capturados en la conversación).

---

## 1. Resumen Ejecutivo

El objetivo de esta investigación es diseñar un mecanismo seguro y determinista de **revocación inmediata de sesiones** tras un restablecimiento administrativo de contraseña (`PASSWORD_RESET`), evitando la ventana de ambigüedad sub-segundo del claim estándar `iat` (resolución de 1 segundo entero).

La arquitectura candidata en evaluación contempla:
- `public.profiles.auth_epoch` (`BIGINT`)
- `public.user_session_generations` (generación inmutable por `session_id`)
- `public.credential_reset_ops` (operación recuperable con estado `PENDING`)
- **Custom Access Token Hook** de Supabase GoTrue
- Validación criptográfica de JWT en Next.js (Middleware y API Routes)
- Serialización de operaciones mediante bloqueos de fila (`FOR UPDATE` / `FOR SHARE`)

> [!IMPORTANT]
> Esta arquitectura **todavía no está implementada ni aprobada definitivamente**. Este documento registra exclusivamente los experimentos diagnósticos `B2–B5.2` ejecutados en Staging.

---

## 2. Entornos y Límites de Seguridad

- **Supabase Staging:** `sfasatzcowqwrtgsbagh` (único entorno remoto utilizado).
- **Supabase Production:** `kttrzfwgccsukwkgogox` (**no** fue utilizado ni tocado en ningún experimento).
- **Usuario aislado de prueba:** `314a3e55-b0e1-492e-aa21-2bd60a98876b` (`probe.auth.staging@motojat.local`).
- **Alcance:** No se realizaron migraciones definitivas ni se modificaron cuentas reales; ninguna prueba temporal debe confundirse con una implementación productiva.
- **Objetos temporales actualmente existentes en Staging (no se ha autorizado su limpieza ni rollback):**
  - `public._tmp_auth_hook_probe_ctrl` (RLS habilitado, política `tmp_probe_ctrl_auth_admin_select`)
  - `public._tmp_auth_hook_probe` (`0` filas)
  - `public._tmp_custom_access_token_hook_probe(jsonb)` (`SECURITY INVOKER`, propietario `postgres`, `search_path = public, pg_temp`)
  - Hook de Auth en Staging habilitado apuntando a `public._tmp_custom_access_token_hook_probe`.

---

## 3. Hipótesis Iniciales

1. Confirmar si GoTrue en Staging invocaba realmente el Custom Access Token Hook configurado.
2. Confirmar si el Hook recibía `event.user_id` y `event.claims.sub`.
3. Confirmar si los claims personalizados retornados por el Hook se incorporaban al `access_token` firmado.
4. Determinar si GoTrue ejecutaba el Hook en modo `READ WRITE` (`transaction_read_only = off`) o `READ ONLY`.
5. Verificar la estabilidad de `session_id` y la evolución de `aal`/`amr` entre login, refresh y MFA/TOTP.
6. Evaluar si errores del Hook bloquean o consumen refresh tokens (**aún pendiente** — `B6`/`B7` no ejecutados).

---

## 4. Cronología de Experimentos (`B2–B5.2`)

### B2 — Login (`signInWithPassword`)
- **Operación:** `client.auth.signInWithPassword` con el usuario de prueba.
- **Resultados iniciales (corrida inicial y `v2`/`v5.1`):** HTTP `200`; GoTrue registró `run_hook` (`grant_type=password`, `action=login`, `success=true`, `error=null`, p. ej. `request_id=01a23a95-0904-7045-ae28-31ba04c418fd`), pero inicialmente no se observaron claims `jat_probe_*` en el JWT.

### B3 — Refresh (`refreshSession`)
- **Operación:** `client.auth.refreshSession` con el `refresh_token` de B2.
- **Resultados iniciales:** HTTP `200`; se conservó exactamente el mismo `session_id` que en B2 (`5f3a898b-...`, `16d8b04e-...`, `34d91fcc-...`, `6bc84988-...`); `amr` conservó el método/timestamp original del login; GoTrue registró `run_hook` (`grant_type=refresh_token`, `auth_event.action=token_revoked`, `success=true`, `error=null`, p. ej. `request_id=01a23a95-141e-7716-b7ee-c328199a8ab1`), pero inicialmente no se observaron claims `jat_probe_*`.

### B4 — MFA/TOTP
- **Evidencia observada (corrida inicial):** se enroló y verificó un factor TOTP sobre el usuario de prueba (`factor_id = 16635180-0d44-4b13-9329-e0f887d43063`).
- Se conservó el mismo `session_id` (`5f3a898b-5747-487f-882c-040a51654d09`), `aal` pasó de `aal1` a `aal2` y `amr` incorporó `{"method":"totp","timestamp":1796277228}` junto a `password`.
- En comprobaciones posteriores, `mfa.listFactors()` confirmó `1` factor TOTP `verified` preexistente (no se volvió a enrolar).

### B5 — Evolución de la Instrumentación
- **Corrida inicial (con `INSERT`):** `_tmp_auth_hook_probe` terminó con `0` filas; la inspección posterior con `pg_get_functiondef()` demostró que la función usó `xact_start` (columna inexistente como identificador SQL nativo, error `42703`), capturado silenciosamente por `EXCEPTION WHEN OTHERS THEN RETURN event;`.
- **v2 / v3 (sin `INSERT`):** se removieron las escrituras y luego el `EXCEPTION` exterior, manteniendo `jsonb_set(event, '{claims}', v_claims, true)`. B2 y B3 siguieron devolviendo HTTP `200` sin `jat_probe_*`.
- **v4 / v5 / v5.1:** auditoría del contrato oficial (`jsonb_build_object('claims', v_claims)` y manejo seguro de Rama A devolviendo `event` si ambos UUID faltan). En `v5.1`, B2 (`06:48:41Z`) y B3 (`06:48:44Z`) devolvieron HTTP `200` sin `jat_probe_*`, descartando el formato de retorno como causa.
- **Inspección de solo lectura posterior a v5.1:** reveló que `public._tmp_auth_hook_probe_ctrl` tenía `rowsecurity = t` sin políticas RLS.
- **v5.2:** se creó la política RLS mínima para `supabase_auth_admin` y se repitieron B2 y B3 con éxito total.

---

## 5. Causa Raíz de B5 v5.1

- **Hechos comprobados en PostgreSQL Staging:**
  1. `public._tmp_auth_hook_probe_ctrl` tenía `rowsecurity = true` y **0 políticas RLS** (`pg_policies`).
  2. La función `_tmp_custom_access_token_hook_probe(jsonb)` era `SECURITY INVOKER`.
  3. GoTrue ejecuta el Hook como `supabase_auth_admin` (sin `BYPASSRLS`).
  4. Al leer `_tmp_auth_hook_probe_ctrl WHERE id = 1` sin política RLS, PostgreSQL devolvió **0 filas** (`v_test_uid IS NULL`) sin lanzar error SQL.
  5. La guarda `IF v_test_uid IS NULL THEN RETURN event; END IF;` devolvió el evento intacto, por lo que GoTrue registró `success = true, error = null` y firmó el JWT sin `jat_probe_*`.
- **Mecanismo de activación de RLS:** el hecho de que `staging_deploy_probe.sql` no contuviera `ENABLE ROW LEVEL SECURITY` y la tabla apareciera con `rowsecurity = true` se presenta como **comportamiento atribuido a la configuración/auto-RLS de Supabase** en el proyecto Staging (no se inspeccionó el event trigger específico).

---

## 6. Corrección Aplicada en B5 v5.2

```sql
CREATE POLICY tmp_probe_ctrl_auth_admin_select
  ON public._tmp_auth_hook_probe_ctrl
  FOR SELECT
  TO supabase_auth_admin
  USING (id = 1);
```

Verificaciones posteriores confirmadas en Staging:
- `rls_enabled = t` en `_tmp_auth_hook_probe_ctrl`.
- Política dirigida exclusivamente a `{supabase_auth_admin}`, comando `SELECT`, condición `(id = 1)`.
- `auth_admin_select = t`, `auth_admin_insert = f`, `auth_admin_update = f`, `auth_admin_delete = f`.
- `authenticated_select = f`, `anon_select = f`.

---

## 7. Resultados Definitivos de B5 v5.2

| Dato | B2 Login | B3 Refresh |
|---|---|---|
| HTTP | 200 | 200 |
| `session_id` | `6bfc5d86-fde1-4d3e-b1d9-06e7125b44cf` | Mismo (`6bfc5d86-fde1-4d3e-b1d9-06e7125b44cf`) |
| `iat` | `1796315772` | `1796315775` |
| `jat_probe_invoked` | `true` | `true` |
| `jat_probe_uid_source` | `both` | `both` |
| `jat_probe_read_only` | `off` | `off` |
| `jat_probe_phase` | `B5_V5_2_LOGIN` | `B5_V5_2_REFRESH` |

**Correlación temporal en `auth.sessions`:**
- **B2:** `created_at = 2026-12-03 16:36:12.833561+00`
- **B3:** `refreshed_at = 2026-12-03 16:36:15.658075` (`updated_at = 2026-12-03 16:36:15.65816+00`)

**Conclusiones confirmadas:**
1. El Hook se ejecuta en el contexto real de GoTrue.
2. El Hook puede leer la tabla con RLS y política mínima dirigida a `supabase_auth_admin`.
3. El Hook puede incorporar claims personalizados al JWT firmado (`jsonb_build_object('claims', v_claims)`).
4. `event.user_id` y `event.claims.sub` están presentes simultáneamente (`both`).
5. `transaction_read_only = off` en ambas operaciones (login y refresh).
6. Login y refresh conservan exactamente el mismo `session_id`.

---

## 8. Lecciones Técnicas Reutilizables

1. Una función SQL probada como `postgres` puede comportarse distinto (y fallar silenciosamente) bajo el rol efectivo de GoTrue (`supabase_auth_admin`).
2. `SECURITY INVOKER` respeta estrictamente los privilegios y las políticas RLS del rol invocador.
3. Una consulta bloqueada por RLS devuelve **0 filas** sin error SQL; las guardas `IF NULL THEN RETURN event` pueden ocultar fallos de autorización durante días.
4. Que Auth Logs muestre `run_hook` con `success = true` no demuestra que los claims hayan sido modificados: siempre debe decodificarse el JWT firmado devuelto por GoTrue.
5. Las pruebas de login y refresh deben diferenciarse explícitamente (`probe_phase`) y nunca reutilizar tokens cacheados.
6. Las políticas RLS de tablas leídas o escritas por Hooks deben diseñarse específicamente para `supabase_auth_admin`, sin conceder permisos amplios ni deshabilitar RLS.
7. La instrumentación temporal debe mantenerse aislada de la arquitectura definitiva y sin `EXCEPTION WHEN OTHERS` que oculten errores de diagnóstico.

---

## 9. Aspectos Pendientes

- ~~Escritura controlada (`INSERT`) desde el Hook~~ — **Completado en Staging (`B5 W1–W8`: 8/8 PASS)**; ver `B5_CONTROLLED_WRITE_EXPERIMENT.md` Sección 11.
- ~~Comportamiento real ante error HTTP `403` del Hook (`B6`) y consumo/rotación del refresh token~~ — **Completado en Staging (`B6`)**; ver Sección 10 abajo.
- ~~Transaccionalidad del Custom Access Token Hook (`B7`: persistencia vs. rollback tras escritura seguida de HTTP `403`)~~ — **Completado en Staging (`B7`)**; ver Sección 11 abajo.
- Concurrencia entre `PASSWORD_RESET` y login / refresh (diseño definitivo pendiente de autorización).
- Caracterización de `authentication_method` en flujo MFA sin alterar factores (pendiente de autorización).
- Protección de RPCs `SECURITY DEFINER` y validación de `must_change_password` en PostgreSQL.
- Verificación criptográfica JWT (`ES256` / JWKS vía `getClaims()`) en Next.js Middleware y API Routes.
- Estrategia de transición (`rollout`) para sesiones existentes y política de incremento de `auth_epoch` tras completar `force-password-change`.

---

## 10. Experimento B6: HTTP 403 y Refresh Token (2026-12-03 — Staging `sfasatzcowqwrtgsbagh`)

> **Alcance:** comportamiento empírico observado en Supabase Staging (`sfasatzcowqwrtgsbagh`) sobre el usuario de prueba `314a3e55-b0e1-492e-aa21-2bd60a98876b`; no debe extrapolarse como garantía contractual universal de todas las versiones de GoTrue sin validación explícita.

- **Objetivo:** determinar qué ocurre cuando el Custom Access Token Hook devuelve `{"error": {"http_code": 403, "message": ...}}` durante `grant_type=refresh_token` respecto a la respuesta HTTP, consumo/rotación del refresh token, estado de `auth.sessions` y continuidad del `session_id`.
- **Hipótesis inicial:** GoTrue propaga HTTP `403` sin emitir tokens; estaba por comprobar si el refresh token se consumía/revocaba antes de invocar el Hook o si permanecía intacto al fallar la emisión.
- **Operaciones realizadas:**
  1. Login base bajo `v5.1` (`force_403 = false`) obteniendo sesión aislada `S_b6 = 742246cc-55a4-45ce-926c-b756a5e9a85a` (`auth.refresh_tokens.id = 143`, `revoked = false`, `auth.sessions.refreshed_at = null`).
  2. Activación temporal de `force_403 = true` (`PROBE_B6_FORCED_403`) exclusivamente para `test_user_id` (con pass-through intacto para el resto de usuarios).
  3. **Intento 1** (`grant_type=refresh_token` con `rt_0`) bajo `403` e inspección inmediata de `auth.sessions` y `auth.refresh_tokens`.
  4. **Intento 2** (reutilización del **mismo `rt_0`**) bajo `403` e inspección de BD.
  5. Restauración inmediata (`force_403 = false` + `b5_2r_restore.sql` a `v5.1`).
  6. **Comprobación post-restauración** con el mismo `rt_0` para confirmar empíricamente si `rt_0` había quedado utilizable.

### Evidencias y resultados observados

| Paso | HTTP | Tokens emitidos | `auth.sessions` (`742246cc-...`) | `auth.refresh_tokens` (`id = 143`) |
|---|---|---|---|---|
| **Login base (`v5.1`)** | `200` | `access_token` + `refresh_token` (`rt_0`) | `created_at = 17:15:45.596Z`, `refreshed_at = null` | `total = 1`, `id = 143`, `revoked = false` |
| **Intento 1 (bajo `403`)** | `403` (`PROBE_B6_FORCED_403`) | `access = false`, `refresh = false` | Sin cambios (`refreshed_at = null`, `updated_at = 17:15:45.596Z`) | Sin cambios (`total = 1`, `id = 143`, `revoked = false`) |
| **Intento 2 mismo `rt_0` (bajo `403`)** | `403` (`PROBE_B6_FORCED_403`) | `access = false`, `refresh = false` | Sin cambios (`refreshed_at = null`) | Sin cambios (`total = 1`, `id = 143`, `revoked = false`) |
| **Post-restauración `v5.1` (mismo `rt_0`)** | `200` | Nuevos `access_token` + `refresh_token` (mismo `session_id`, `iat = 1796318155`) | `refreshed_at = 17:15:55.852947`, `updated_at = 17:15:55.853Z` | `total = 2`: `id = 143` (`revoked = true`), `id = 146` (`revoked = false`, `parent = d4feltulwhpf`) |

### Respuesta a las 10 preguntas de B6

1. **¿GoTrue devuelve HTTP 403 al cliente?** Sí (`403`, `{"code": 403, "error_code": "unknown", "msg": "PROBE_B6_FORCED_403"}`).
2. **¿Se consume el refresh token utilizado?** **No.** Mientras el Hook devolvió `403`, `id = 143` permaneció con `revoked = false`.
3. **¿Puede reutilizarse exactamente el mismo refresh token?** **Sí.** Tanto en el Intento 2 bajo `403` (volvió a alcanzar el Hook) como tras restaurar `v5.1` (emitió nuevos tokens con HTTP `200`).
4. **¿Se emite un nuevo access token?** No (`false`).
5. **¿Se emite un nuevo refresh token?** No (`false`).
6. **¿La sesión permanece en `auth.sessions`?** Sí, intacta.
7. **¿Se modifica `refreshed_at`?** No (`null` tras ambos rechazos `403`).
8. **¿Se invalida o revoca la sesión?** **No.**
9. **¿Qué sucede con un refresh token anterior después del rechazo?** Sigue activo (`revoked = false`) y funcional si el rechazo desaparece.
10. **¿El comportamiento es consistente en intentos sucesivos?** Sí: Intento 1 e Intento 2 produjeron exactamente la misma respuesta `403` y el mismo estado inalterado en PostgreSQL.

### Respuesta a las 7 preguntas del protocolo de experimentación (contexto B6)

1. **Acceso RLS `supabase_auth_admin` bajo `SECURITY INVOKER`:** confirmado operativo sobre `_tmp_auth_hook_probe_ctrl` (`SELECT`) para leer `force_403`.
2. **Transacciones de lectura/escritura en login/refresh:** durante un rechazo `403` del Hook en refresh, GoTrue no confirma ninguna rotación ni actualización de `auth.sessions` / `auth.refresh_tokens`.
3. **Persistencia antes de emitir JWT:** cuando el Hook rechaza con `403`, no se emite JWT ni se confirma rotación en BD.
4. **Distinción login vs refresh:** preservada; el rechazo `403` ocurrió específicamente en `grant_type=refresh_token` con el `session_id` existente.
5. **Concurrencia / reintentos:** reintentos sucesivos con el mismo `rt_0` bajo `403` no provocaron detección de reuso (`reuse detection`) ni revocación de familia, porque `rt_0` nunca fue consumido.
6. **Propagación de error y no emisión de JWT:** confirmada (HTTP `403` al cliente, cero tokens emitidos).
7. **Aislamiento de usuarios reales:** pass-through intacto para todo `user_id != test_user_id`; sin impacto en usuarios reales.

### Conclusiones, Riesgos, Decisiones y Pendientes de B6

- **Conclusión y riesgo descubierto:** un rechazo HTTP `403` desde el Custom Access Token Hook **bloquea la emisión del JWT en ese request, pero NO revoca el `refresh_token` ni elimina la sesión en `auth.sessions`**. Si la condición de rechazo fuera reversible (o si el Hook se deshabilitara), el `refresh_token` antiguo seguiría siendo utilizable.
- **Decisión arquitectónica derivada:** la revocación por cambio de generación / `auth_epoch` debe ser **monotónica e irreversible** hacia atrás y complementarse con revocación explícita de sesiones/refresh tokens en operaciones administrativas o de reset de credenciales (`B7`).
- **Pendientes:** ejecutar `B7` y `MFA` únicamente tras autorización humana; mantener intactos todos los objetos temporales (`_tmp_auth_hook_probe`, `_tmp_auth_hook_probe_ctrl`, `_tmp_auth_session_write_probe`, triggers y políticas RLS).

---

## 11. Experimento B7: Transaccionalidad del Custom Access Token Hook (2026-12-03 — Staging `sfasatzcowqwrtgsbagh`)

> **Alcance:** comportamiento empírico observado en Supabase Staging (`sfasatzcowqwrtgsbagh`) sobre el usuario de prueba `314a3e55-b0e1-492e-aa21-2bd60a98876b` cuando el Hook ejecuta un `INSERT` y luego retorna un objeto JSON estructurado `{"error":{"http_code":403,"message":"PROBE_B7_TRANSACTIONALITY_403"}}` (sin lanzar excepción SQL). No debe extrapolarse sin evidencia a otros tipos de errores ni a todas las versiones de GoTrue.

### Tabla temporal aislada

Se creó `public._tmp_b7_tx_probe` (`marker_id UUID PRIMARY KEY`, `user_id`, `session_id`, `scenario`, `probe_phase`, `created_at`) con RLS habilitado y políticas explícitas `SELECT`/`INSERT` exclusivamente para `supabase_auth_admin`.

### Evidencia por escenario

- **B7-A (Control positivo — `probe_phase = 'B7_A_POSITIVE'`, `force_403 = false`):**
  - `signInWithPassword` devolvió HTTP `200`, emitió JWT con `session_id = e02ff621-e1e7-4cb9-a79c-344214e703c8` y `jat_probe_b7_marker_id = e3f413ad-fe47-445c-b783-bafaac41e294`.
  - Desde una conexión independiente, `public._tmp_b7_tx_probe` registró `1` fila persistida (`marker_id = e3f413ad-fe47-445c-b783-bafaac41e294`, `scenario = 'B7-A'`, `created_at = 2026-12-03T17:20:06.905514+00:00`).
- **B7-B (Escritura seguida de HTTP `403` — `probe_phase = 'B7_B_WRITE_THEN_403'`, `force_403 = true`):**
  - `grant_type=refresh_token` sobre `e02ff621-e1e7-4cb9-a79c-344214e703c8` invocó el Hook, que ejecutó `INSERT INTO public._tmp_b7_tx_probe` (`scenario = 'B7-B'`) y posteriormente retornó `{"error":{"http_code":403,"message":"PROBE_B7_TRANSACTIONALITY_403"}}` (retorno normal PL/pgSQL sin `RAISE EXCEPTION`).
  - GoTrue devolvió HTTP `403` (`{"code": 403, "error_code": "unknown", "msg": "PROBE_B7_TRANSACTIONALITY_403"}`), con `access_token_issued = false` y `refresh_token_issued = false`.
  - La consulta inmediata desde conexión independiente devolvió **`0` filas** para `scenario = 'B7-B'` (`survived_403 = false`): **la escritura realizada antes de retornar el error `403` fue revertida (`ROLLBACK`)**.
- **B7-C (Verificación posterior):**
  - En `public._tmp_b7_tx_probe` solo persistió el marcador de `B7-A` (`e3f413ad-fe47-445c-b783-bafaac41e294`).
  - En `auth.sessions`, la sesión `e02ff621-e1e7-4cb9-a79c-344214e703c8` permaneció intacta (`refreshed_at = null`, `updated_at = 2026-12-03T17:20:06.872847+00:00`).
  - En `auth.refresh_tokens`, el refresh token permaneció activo (`total_count = 1`, `active_count = 1`, `revoked_count = 0`).

### Respuesta a las 7 preguntas del protocolo

1. **¿Qué queríamos demostrar?** Si una escritura PostgreSQL ejecutada dentro del Custom Access Token Hook sobrevive o se revierte (`ROLLBACK`) cuando el Hook devuelve posteriormente un error JSON estructurado HTTP `403` (sin excepción SQL).
2. **¿Qué pensábamos que ocurría?** Hipótesis: al ejecutarse el Hook dentro de una transacción controlada por GoTrue, devolver un objeto `error` haría que GoTrue abortara/revirtiera la transacción en lugar de confirmarla; sin embargo, no podía asumirse sin prueba empírica frente a la posibilidad de commit independiente.
3. **¿Qué hicimos realmente?** Desplegamos `public._tmp_b7_tx_probe` con RLS para `supabase_auth_admin`, ejecutamos `B7-A` (control positivo con `INSERT` + retorno `claims`) y `B7-B` (`INSERT` + retorno `{"error":{"http_code":403,"message":"PROBE_B7_TRANSACTIONALITY_403"}}` en `refresh_token`), verificamos en conexión independiente (`B7-C`) y restauramos inmediatamente `v5.1` + `force_403 = false`.
4. **¿Qué evidencia obtuvimos?** `B7-A` persistió `1` fila (`e3f413ad-fe47-445c-b783-bafaac41e294`) con HTTP `200`; `B7-B` devolvió HTTP `403` sin tokens y dejó `0` filas `B7-B` en `public._tmp_b7_tx_probe`, manteniendo intactos `auth.sessions` y `auth.refresh_tokens`.
5. **¿Qué descubrimos?** **Hecho verificado:** en Staging, GoTrue revierte (`ROLLBACK`) la transacción del Hook cuando este devuelve un error estructurado `http_code: 403`, incluso cuando la función PL/pgSQL finalizó sin `RAISE EXCEPTION`. **Diferenciación:** el error estructurado del Hook provoca rechazo HTTP `403` en GoTrue y rollback transaccional en PostgreSQL sin necesidad de excepción SQL, a la vez que tampoco revoca el `refresh_token` previo (consistente con `B6`).
6. **¿Qué decisiones tomamos?** No depender de efectos secundarios escritos dentro del Hook cuando la misma invocación va a rechazar con `403` (p. ej., no registrar auditorías o revocaciones dentro del mismo Hook que retorna `403`, porque serán revertidas); cualquier auditoría o revocación persistente ante rechazo debe ocurrir fuera de esa transacción o en una operación administrativa separada.
7. **¿Qué queda pendiente de demostrar?** Flujo MFA (`authentication_method` sin alterar factores) y transición/implementación definitiva (`profiles.auth_epoch`, `user_session_generations`, `credential_reset_ops`), todo pendiente de autorización humana.

---

## 12. Cierre Formal de la Fase Experimental (`B2–B7`)

- **Estado:** Los experimentos **B2, B3, B4 (inicial), B5.2-R, B5 (`W1–W8`), B6 y B7** están **COMPLETADOS** en Supabase Staging (`sfasatzcowqwrtgsbagh`).
- **Estado de Staging:** Hook `_tmp_custom_access_token_hook_probe` restaurado a `v5.1` (`force_403 = false`, `SECURITY INVOKER`, `postgres`, `search_path = public, pg_temp`), con todos los objetos temporales (`_tmp_auth_hook_probe`, `_tmp_auth_hook_probe_ctrl`, `_tmp_auth_session_write_probe`, `_tmp_b7_tx_probe`) conservados intactos.
- **Documento de arquitectura definitiva:** Ver [SESSION_REVOCATION_ARCHITECTURE_REVIEW.md](file:///D:/Antigravity%20Projects/workspace/JATapp/AIProjectMemory/SESSION_REVOCATION_ARCHITECTURE_REVIEW.md) (pendiente de revisión y aprobación humana antes de implementar código o migraciones).

---

## 13. `BRAIN_CHECKPOINT` — Arquitectura de Revocación de Sesiones y Recuperación (`2026-12-03`)

> **Fuente única de verdad del diseño:** [SESSION_REVOCATION_ARCHITECTURE_REVIEW.md](file:///D:/Antigravity%20Projects/workspace/JATapp/AIProjectMemory/SESSION_REVOCATION_ARCHITECTURE_REVIEW.md) (especialmente **Sección 15: Máquina de Estados Recuperable de `PASSWORD_RESET`**).

### 13.1 Resumen de la Máquina de Estados y Garantías Fail-Closed

- **Estados de `public.credential_reset_ops`:**
  1. `PENDING` — operación iniciada bajo `FOR UPDATE` en `profiles`; ante timeout de GoTrue o vencimiento de `expires_at`, **nunca** transiciona automáticamente a `FAILED`, sino a `RECONCILIATION_REQUIRED`.
  2. `PASSWORD_UPDATED` — GoTrue confirmó HTTP 200 de `updateUserById`, pendiente de finalizar `auth_epoch` en PostgreSQL; mantiene bloqueo fail-closed.
  3. `RECONCILIATION_REQUIRED` — resultado externo incierto (timeout, caída entre GoTrue y PostgreSQL, o `PENDING` expirado); mantiene bloqueo activo (`uq_credential_reset_active_lock`) y rechaza sesiones/refresh antiguos en todas las capas.
  4. `COMPLETED` — incrementa `profiles.auth_epoch` **una sola vez** (`epoch_incremented = TRUE`), fija `token_valid_after`, `must_change_password = TRUE`, registra `audit_seq` y libera el bloqueo para futuros resets.
  5. `FAILED` — libera el bloqueo **únicamente** cuando se demuestra que GoTrue no mutó (error 4xx / pre-conexión o verificación auditada de `SUPERADMIN` en logs de GoTrue).
- **Idempotencia:** `UNIQUE (idempotency_key)` por operación concreta + guarda `epoch_incremented BOOLEAN` en `finalize_credential_reset_op` para impedir incrementos duplicados en reintentos o reconciliaciones.

### 13.2 Resultado de la Investigación

- **Veredicto:** **`LISTO PARA APROBACIÓN ARQUITECTÓNICA`** *(propuesta preparada para revisión y aprobación humana; **NO** aprobada todavía).*
- **Decisiones pendientes (`DECISIONS.md` sin modificar):** `D-042`, `D-043`, `D-044` y `D-045` permanecen en estado **`PENDIENTE`**.

### 13.3 Checkpoint Obligatorio (7 Preguntas)

1. **¿Qué queríamos probar?** Cómo invalidar de forma fail-closed e irreversible todas las sesiones y `refresh_token` previos tras un `PASSWORD_RESET` administrativo (incluyendo fallos parciales entre GoTrue y PostgreSQL), cerrando la investigación `B2–B7` del Custom Access Token Hook.
2. **¿Qué creíamos inicialmente?** Que fijar `token_valid_after` + `signOut` era suficiente, o que un HTTP `403` del Hook revocaría el `refresh_token` y que un `PENDING` expirado podía marcarse automáticamente como `FAILED`.
3. **¿Qué hicimos?** Ejecutamos `B2–B7` en Staging (`sfasatzcowqwrtgsbagh`), restauramos el Hook temporal a `v5.1`, auditamos la arquitectura completa en `SESSION_REVOCATION_ARCHITECTURE_REVIEW.md` y diseñamos la máquina de 5 estados recuperable (Sección 15).
4. **¿Qué evidencia obtuvimos?** `B5.2-R` (`password` vs `token_refresh`), `B5 W1–W8` (8/8 PASS), `B6` (HTTP `403` del Hook **no** consume ni revoca `refresh_token`), `B7` (HTTP `403` del Hook revierte por `ROLLBACK` un `INSERT` previo dentro del Hook), y demostración arquitectónica de por qué `PENDING -> FAILED` automático reactivaría sesiones antiguas.
5. **¿Qué descubrimos?** Que solo la combinación de `profiles.auth_epoch` monotónico + `user_session_generations` inmutable + `credential_reset_ops` con estado `RECONCILIATION_REQUIRED` + validación en 4 capas (Hook, RLS `is_active_account()`, `requireActiveApiUser()`, `middleware.ts`) cierra el vector sin depender de efectos secundarios en errores `403` ni de `signOut(global)` únicamente.
6. **¿Qué decisiones quedaron establecidas y cuáles siguen pendientes?** Quedaron establecidos como línea base los hechos empíricos `B2–B7` y los invariantes de diseño en `SESSION_REVOCATION_ARCHITECTURE_REVIEW.md`; permanecen **`PENDIENTE`** de aprobación humana **`D-042`**, **`D-043`**, **`D-044`** y **`D-045`** (además de la caracterización pendiente de `authentication_method` en MFA).
7. **¿Qué queda por hacer?** Obtener aprobación humana de `D-042`–`D-045`, aplicar `20261202000001`/`000002` en Staging (`SEC-INV-04`), implementar migraciones y código, ejecutar pruebas `CONC-01..06`, pruebas de máquina de estados y E2E en Staging, limpiar objetos `_tmp_*` tras validación y desplegar a Producción bajo autorización.

### 13.4 Límites y Estado del Proyecto

- Sin cambios de código ni migraciones.
- Sin ejecución de SQL remoto en esta fase de cierre.
- Sin cambios en Supabase Staging ni Production.
- `apps/jat-demo` intacto.
- Rama `staging`, sin commits ni push; `DECISIONS.md` sin modificar.




