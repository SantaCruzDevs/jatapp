# D042_D045_APPROVAL_REVIEW.md — Revisión Crítica de Aprobación Arquitectónica (`D-042` a `D-045`)

**Fecha:** 2026-12-03  
**Rama:** `staging` (`HEAD dc8d21e915e90b7c344f7f41cc21cf98e85d3186`)  
**Alcance:** Revisión documental independiente de las decisiones propuestas `D-042` a `D-045` antes de su aprobación formal.  
**Fuentes inspeccionadas:**
- [DECISIONS.md](file:///D:/Antigravity%20Projects/workspace/JATapp/AIProjectMemory/DECISIONS.md)
- [SESSION_REVOCATION_ARCHITECTURE_REVIEW.md](file:///D:/Antigravity%20Projects/workspace/JATapp/AIProjectMemory/SESSION_REVOCATION_ARCHITECTURE_REVIEW.md)
- [CUSTOM_ACCESS_TOKEN_HOOK_INVESTIGATION.md](file:///D:/Antigravity%20Projects/workspace/JATapp/AIProjectMemory/CUSTOM_ACCESS_TOKEN_HOOK_INVESTIGATION.md)
- [B5_CONTROLLED_WRITE_EXPERIMENT.md](file:///D:/Antigravity%20Projects/workspace/JATapp/AIProjectMemory/B5_CONTROLLED_WRITE_EXPERIMENT.md)
- [SECURITY_INVENTORY.md](file:///D:/Antigravity%20Projects/workspace/JATapp/AIProjectMemory/SECURITY_INVENTORY.md)

> [!IMPORTANT]
> `DECISIONS.md` **no** ha sido modificado. `D-042`, `D-043`, `D-044` y `D-045` permanecen en estado **`PENDIENTE`**.

---

## 1. Resumen Ejecutivo

La arquitectura propuesta cierra la brecha crítica de la implementación actual (`token_valid_after` + `updateUserById`), en la cual un `refresh_token` previo al restablecimiento administrativo podía seguir renovando JWTs con `iat >= token_valid_after`.

Sin embargo, una revisión crítica independiente muestra que **ninguna de las cuatro decisiones debe aprobarse de forma incondicional**:
- La mecánica base del Hook en GoTrue Staging (`B2–B7`) está **empíricamente demostrada** (`password` vs `token_refresh`, `SECURITY INVOKER` + RLS para `supabase_auth_admin`, no revocación de `refresh_token` en `403`, y `ROLLBACK` en `403`).
- Existen **condiciones arquitectónicas y de prueba obligatorias** que aún no están probadas empíricamente: (a) concurrencia real login/refresh vs. `PASSWORD_RESET` (`CONC-01..06`), (b) comportamiento de `authentication_method` en MFA y flujos de recuperación (`type=recovery`), (c) aplicación previa de `20261202000001`/`000002` en Staging (`SEC-INV-04`), y (d) exposición explícita del bloqueo `PENDING`/`PASSWORD_UPDATED`/`RECONCILIATION_REQUIRED` hacia `Hook`, `is_active_account()`, `requireActiveApiUser()` y `middleware.ts`.

| Decisión | Veredicto | Condición principal |
|---|---|---|
| **D-042** (`auth_epoch` + `user_session_generations` + Hook) | **`APROBAR CON CONDICIONES`** | Ejecutar `CONC-01..06` antes de Producción; mantener MFA y flujos no-`password` deshabilitados/bloqueados hasta caracterizar su `authentication_method`. |
| **D-043** (Hard Cutover sesiones legacy) | **`APROBAR CON CONDICIONES`** | Limpieza determinista de cookies sin bucle de redirección en `middleware.ts`; eliminar fallbacks permisivos; ejecutar en ventana controlada con `0` ops abiertas. |
| **D-044** (`credential_reset_ops` 5 estados + idempotencia) | **`APROBAR CON CONDICIONES`** | Materializar bloqueo en runtime (`reset_lock_active` o consulta en `Hook`/`is_active_account()`); definir endpoint/runbook de reconciliación; probar inyección de fallos GoTrue/PG. |
| **D-045** (Enforcement `jat_auth_epoch` en RLS, API y Middleware) | **`APROBAR CON CONDICIONES`** | Aplicar antes `20261202000001`/`000002` en Staging; verificar Server Actions y Realtime; probar `is_active_account()` fail-closed en PG local. |

*(Nota: si se pretendiera habilitar MFA o recuperación por correo dentro del mismo despliegue sin caracterización previa, **D-042** y **D-043** pasarían a **`REQUIERE MÁS INVESTIGACIÓN`**).*

---

## 2. Evaluación Individual (`D-042` a `D-045`)

### D-042 — Auth Epoch + Session Generations + Custom Access Token Hook
- **Veredicto:** **`APROBAR CON CONDICIONES`**
- **Integridad de `profiles.auth_epoch`:** Monotónico (`BIGINT >= 1`), protegido contra edición directa por `trg_protect_profile_security_columns` y `FOR UPDATE` en RPC `SECURITY DEFINER`.
- **Registro inmutable por `session_id`:** `PRIMARY KEY (session_id)` + trigger `BEFORE UPDATE OR DELETE` (`42501`) impide actualizar o resucitar una sesión antigua para igualar un nuevo `auth_epoch`.
- **Comportamiento `SECURITY INVOKER`:** Confirmado en Staging (`B5.2-R`, `B5 W1–W8`) con propietario `postgres`, `search_path = public, pg_temp` y políticas RLS explícitas para `supabase_auth_admin` (`SELECT`, `INSERT`).
- **`authentication_method` (login, refresh, MFA, desconocido):** Solo `ALLOWED_PRIMARY_METHODS = ('password')` puede insertar nuevas sesiones; `token_refresh`, MFA y métodos desconocidos/vacíos sobre sesión inexistente reciben `403`. **Brecha:** `B4` verificó continuidad de `session_id` en TOTP, pero **no** se ha observado el valor exacto de `authentication_method` en MFA ni en `type=recovery` (mencionado en `middleware.ts`).
- **Carrera login vs. reset y registro de sesión antigua tras inicio de reset:** El diseño mitiga esto ejecutando `updateUserById(tempPassword)` antes de `finalize_credential_reset_op` (`auth_epoch + 1`). Sin embargo, **persiste una ventana teórica sub-segundo**: si un login con contraseña antigua supera GoTrue milisegundos antes de `updateUserById` y su Hook espera en `FOR SHARE` hasta después de `finalize`, podría leer `new_epoch`. Se mitiga parcialmente con `signOut(global)` posterior y `must_change_password = TRUE`, pero **no** ha sido probado aún (`CONC-01..06` pendientes).

### D-043 — Hard Cutover
- **Veredicto:** **`APROBAR CON CONDICIONES`**
- **Sesiones legacy y JWT sin `jat_auth_epoch`:** Rechazados de forma coherente por el Hook (`403 UNKNOWN_SESSION_REJECTED`), `is_active_account()` (`FALSE`), `requireActiveApiUser()` (`401`) y `middleware.ts` (redirección a `/login?reason=session_upgrade`).
- **Limpieza de cookies y recuperación:** `middleware.ts` debe limpiar explícitamente las cookies de sesión de Supabase (`sb-*-auth-token*`) al detectar falta/invalidez de `jat_auth_epoch` para evitar bucles de redirección entre `/login` y rutas protegidas.
- **Riesgos de bloqueo de usuarios legítimos:** Toda sesión activa (incluidos `DRIVER` en campo, `OPERATOR` y `ADMIN`) será cerrada una sola vez en el cutover. Requiere ventana programada, prueba previa con cuenta admin en Staging y verificación de `0` operaciones abiertas en `credential_reset_ops`.
- **Compatibilidad con MFA y refresh:** Compatible con refresh `'password'` estándar; incompatible con sesiones MFA si MFA emitiera un `authentication_method` no permitido o rotara `session_id` (por ello MFA debe permanecer deshabilitado/condicionado).

### D-044 — Credential Reset Operations (`public.credential_reset_ops`)
- **Veredicto:** **`APROBAR CON CONDICIONES`**
- **Máquina de 5 estados (`PENDING`, `PASSWORD_UPDATED`, `RECONCILIATION_REQUIRED`, `COMPLETED`, `FAILED`):** Resuelve correctamente el problema sin transacciones distribuidas 2PC.
- **Garantía sobre estado incierto:** Un `PENDING` expirado o timeout de GoTrue **nunca** pasa automáticamente a `FAILED`, sino a `RECONCILIATION_REQUIRED`, manteniendo `uq_credential_reset_active_lock` (`WHERE status IN ('PENDING', 'PASSWORD_UPDATED', 'RECONCILIATION_REQUIRED')`).
- **Garantía de incremento único de `auth_epoch`:** Guarda `epoch_incremented BOOLEAN NOT NULL DEFAULT FALSE` dentro de `finalize_credential_reset_op` bajo `FOR UPDATE`.
- **Concurrencia de dos administradores e idempotencia:** Serializados por `FOR UPDATE` en `profiles` + `uq_credential_reset_active_lock`; `UNIQUE (idempotency_key)` identifica la operación concreta sin bloquear resets futuros.
- **Condición crítica detectada en revisión:** Para que `PENDING`, `PASSWORD_UPDATED` y `RECONCILIATION_REQUIRED` bloqueen realmente a sesiones antiguas en tiempo de ejecución, **`profiles` debe reflejar el bloqueo (p. ej. `reset_lock_active BOOLEAN` actualizado atómicamente en las RPCs de `credential_reset_ops`) o el Hook e `is_active_account()` deben consultarlo explícitamente**. Sin ese enlace en runtime, el bloqueo en `credential_reset_ops` solo impediría nuevos resets, pero no detendría un JWT o refresh antiguo tras un fallo entre GoTrue y PostgreSQL.

### D-045 — Enforcement de Auth Epoch
- **Veredicto:** **`APROBAR CON CONDICIONES`**
- **`is_active_account()`, `requireActiveApiUser()`, `middleware.ts`:** En código actual (`SECURITY_INVENTORY.md`), 17/17 rutas API de usuario usan `requireActiveApiUser()` y 38/38 tablas `public` (91 políticas) usan `is_active_account()` / `get_user_role()` / `has_permission()`.
- **Condiciones:**
  1. Eliminar en `requireActiveApiUser()` y `middleware.ts` cualquier fallback permisivo ante ausencia de columnas o claims una vez desplegada la arquitectura.
  2. Auditar Next.js **Server Actions** y suscripciones **Realtime** para confirmar que no omiten `jat_auth_epoch` (y depender de `signOut(global)` para cerrar WebSockets Realtime ya abiertos).
  3. Aplicar previamente `20261202000001` y `20261202000002` en Staging (`SEC-INV-04`), ya que `D-045` extiende directamente `is_active_account()`.

---

## 3. Matriz de Evidencia

| Afirmación / Garantía | Clasificación | Base / Referencia |
|---|---|---|
| Login envía `authentication_method = 'password'` y refresh `'token_refresh'` con mismo `session_id` | **Probado empíricamente** | `B2`, `B3`, `B5.2-R` en Staging (`sfasatzcowqwrtgsbagh`) |
| `supabase_auth_admin` puede ejecutar `SELECT`/`INSERT` con RLS bajo `SECURITY INVOKER` | **Probado empíricamente** | `B5 W1–W3, W8` (8/8 PASS) |
| Trigger `42501` impide `UPDATE`/`DELETE` y `ON CONFLICT DO NOTHING` evita error `23505` en inserts duplicados | **Probado empíricamente** | `B5 W5, W6` *(nota: no prueba concurrencia login/reset)* |
| HTTP `403` del Hook no consume ni revoca `refresh_token` ni borra `auth.sessions` | **Probado empíricamente** | `B6` (Intento 1, Intento 2 y reuso post-restauración `200`) |
| HTTP `403` del Hook revierte (`ROLLBACK`) un `INSERT` previo dentro del Hook | **Probado empíricamente** | `B7-A` / `B7-B` / `B7-C` |
| `is_active_account()` fail-closed ante `iat < token_valid_after`, `NULL` o JSON inválido | **Probado empíricamente (local)** | `PG17_FAIL_CLOSED_11_SCENARIOS_PASSED` (`SEC-INV-03`); remoto `PENDING` |
| Serialización `FOR UPDATE` vs `FOR SHARE` entre `PASSWORD_RESET` y login/refresh concurrente | **Documentado pero no probado** | Diseño en `SESSION_REVOCATION_ARCHITECTURE_REVIEW.md` §14.2 (`CONC-01..06`) |
| Máquina de 5 estados de `credential_reset_ops` y recuperación `RECONCILIATION_REQUIRED` | **Documentado pero no probado** | Diseño en `SESSION_REVOCATION_ARCHITECTURE_REVIEW.md` §15 |
| Bloqueo de sesiones antiguas en `Hook`/`is_active_account()` mediante `reset_lock_active` durante fallo PG post-GoTrue | **Inferencia arquitectónica** | Requiere implementarse en SQL/código y probarse con inyección de fallos |
| Valor de `authentication_method` en MFA (`totp`) y en flujo `type=recovery` | **Pendiente de investigación** | `B4` verificó `session_id`/`aal2`, no `authentication_method` |

---

## 4. Matriz de Riesgos

| Decisión | Riesgo | Escenario de fallo / explotación | Impacto | Mitigación | Evidencia | Prueba necesaria antes de implementar / desplegar |
|---|---|---|---|---|---|---|
| **D-042** | Carrera login pre-`updateUserById` | Login con clave vieja pasa GoTrue ms antes de `updateUserById`, espera `FOR SHARE` y lee `new_epoch` tras `finalize`. | **Alto** (sesión nacida con clave vieja obtendría `new_epoch`) | `updateUserById` antes de `finalize` + `signOut(global)` + `must_change_password=TRUE` | Documentado, no probado | `CONC-01` a `CONC-06` en PG/Staging |
| **D-042** | Flujo MFA / Recovery bloqueado | `mfa.verify` o `type=recovery` llega con `authentication_method != 'password'` sobre sesión no registrada. | **Medio** (rechazo `403` a usuarios legítimos) | Mantener MFA/recovery deshabilitados o caracterizarlos antes | `B4` parcial; `B5.2-R` sin MFA | Caracterización de `authentication_method` en MFA/recovery |
| **D-043** | Bucle de redirección / lockout en Cutover | `middleware.ts` redirige a `/login` sin borrar cookies legacy o falla login admin. | **Alto** (indisponibilidad temporal) | Borrado explícito de cookies `sb-*` y smoke test admin previo | Inferencia arquitectónica | Smoke test de Hard Cutover en Staging |
| **D-044** | Desfase GoTrue vs PG sin bloqueo efectivo | GoTrue cambia contraseña (`200`), falla `finalize` en PG, y `Hook`/`is_active_account()` solo miran `auth_epoch` (aún sin subir). | **Crítico** (sesiones viejas seguirían activas) | Enlazar bloqueo activo (`reset_lock_active` o consulta `credential_reset_ops`) en `Hook`, `is_active_account()`, `requireActiveApiUser()`, `middleware.ts` | Documentado (§15), no probado | Test de inyección de fallo PG tras HTTP 200 de GoTrue + timeout |
| **D-045** | Rutas o Server Actions sin validar `jat_auth_epoch` | Server Action o fallback permisivo omite verificar `jat_auth_epoch == profiles.auth_epoch`. | **Alto** (uso de JWT previo hasta expirar `exp`) | Eliminar fallbacks tras cutover y cubrir Server Actions / Realtime | `SECURITY_INVENTORY.md` (`17/17` API, `91` RLS) | Tests unitarios + PG17 `--network none` de `jat_auth_epoch` |

---

## 5. Dependencias y Contradicciones

- **Orden estricto de dependencias:**
  1. **Prerrequisito (`SEC-INV-04`):** Aplicar `20261202000001` y `20261202000002` en Staging (definen `is_active_account()`, `token_valid_after`, `user_lifecycle_audit_log` y `trg_protect_profile_security_columns`).
  2. **`D-042` + `D-044` (Esquema y RPCs):** `D-044` depende de `profiles.auth_epoch` (`D-042`) y `D-042` requiere `credential_reset_ops` / `reset_lock_active` (`D-044`) para mantener el bloqueo fail-closed durante fallos parciales.
  3. **`D-045` (Enforcement en RLS, API y Middleware):** Depende de que `D-042` emita `jat_auth_epoch` en todo login antes de exigir el claim de forma fail-closed.
  4. **`D-043` (Hard Cutover):** Es el paso operativo final de activación que enlaza `D-042` + `D-045` y requiere `0` operaciones abiertas en `D-044`.
- **Contradicciones detectadas:** Ninguna contradicción estructural tras la revisión de Sección 15, salvo recordar que los **fallbacks permisivos** hoy presentes en `requireActiveApiUser.ts` (líneas 74–87) y `middleware.ts` (tolerancia a columna ausente) son transicionales previos a `20261202000001`/`000002` y **deben retirarse** para cumplir `D-043` y `D-045`.

---

## 6. Recomendación de Orden de Implementación

1. Aprobación humana formal de `D-042`–`D-045` con sus condiciones y respuestas a las preguntas de Sección 7.
2. Aplicar en Staging `20261202000001` y `20261202000002` (`SEC-INV-04`).
3. Desarrollar Migración A (`auth_epoch`, `reset_lock_active`, `user_session_generations`, `credential_reset_ops`, RPCs de 5 estados, rollback) y validarla en PostgreSQL local (`--network none`).
4. Desarrollar Migración B (Hook definitivo + `is_active_account()` con `jat_auth_epoch` y `reset_lock_active`) + cambios en `requireActiveApiUser()`, `middleware.ts`, `PATCH reset_password` y panel de reconciliación.
5. Ejecutar en Staging: `CONC-01..06`, pruebas de inyección de fallo GoTrue/PG, smoke test Hard Cutover y limpieza de objetos `_tmp_*`.
6. Despliegue controlado a Production bajo autorización expresa.

---

## 7. Preguntas que Requieren Decisión Humana

1. **¿Se autoriza mantener MFA y `type=recovery` deshabilitados/bloqueados hasta caracterizar empíricamente su `authentication_method`, o se requiere probar MFA en Staging antes de implementar `D-042`?**
2. **¿Al completar `/api/auth/force-password-change`, debe incrementarse también `profiles.auth_epoch` (para invalidar cualquier otra sesión con la contraseña temporal) o basta con desmarcar `must_change_password = FALSE`?**
3. **¿Quién tendrá permiso para ejecutar la transición manual excepcional `RECONCILIATION_REQUIRED -> FAILED` tras revisar Auth Logs de GoTrue (exclusivamente `SUPERADMIN`)?**
4. **¿Cuál es la ventana operativa autorizada para ejecutar el Hard Cutover (`D-043`) y notificar el re-login único a usuarios y empresas?**

---

## 8. Pruebas de Aceptación Pendientes

- **PG local (`--network none`):** `is_active_account()` fail-closed con `jat_auth_epoch` ausente/nulo/no numérico/distinto y con `reset_lock_active = TRUE`; inmutabilidad `42501` en `user_session_generations`; guarda `epoch_incremented` e índice `uq_credential_reset_active_lock` en `credential_reset_ops`; rollback completo.
- **Concurrencia:** `CONC-01` a `CONC-06` (incluyendo carrera login pre-`updateUserById` vs. `finalize` y doble reset simultáneo).
- **Resiliencia / Fallos:** inyección de fallo PostgreSQL tras HTTP 200 de GoTrue (`PASSWORD_UPDATED` / `RECONCILIATION_REQUIRED` bloqueando sesiones viejas) y timeout de GoTrue.
- **Integración / E2E Staging:** Hard Cutover (rechazo de JWT/cookie/PostgREST legacy sin bucle de redirección), reset admin → rechazo `403` de refresh previo → login temporal → `/force-password-change`.
