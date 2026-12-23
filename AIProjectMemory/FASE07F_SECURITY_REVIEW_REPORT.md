# FASE 07F — SECURITY REVIEW Y VALIDACIÓN FINAL

**Fecha:** `2026-12-23`  
**Rama:** `staging` · **HEAD base:** `27709052e7501210b2ff426b95678be493577cc1`  
**Modo:** **`READ-ONLY`** *(sin modificaciones de código, migraciones, BD ni configuración)*  
**Dictamen Global:** **`PASS WITH OBSERVATIONS`** *(0 Críticos · 0 Altos · 2 Medios · 1 Bajo)*

---

## 1. Matriz de Hallazgos

| ID | Área | Hallazgo | Severidad | Evidencia Concreta | Impacto | Recomendación | Requiere Modificación |
| :--- | :--- | :--- | :---: | :--- | :--- | :--- | :---: |
| **SR-01** | **Takeover** | `takeover=true` acepta cualquier `installation_id` (>=8 chars) sin exigir coincidencia con la instalación previa | **Medio** | [device-tokens/route.ts](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-app/app/api/mobile/device-tokens/route.ts) y [20261223000001](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-app/supabase/migrations/20261223000001_f07f_fcm_device_token_lifecycle.sql) (`v_installation_id IS NOT NULL`) | Un `DRIVER` autenticado que obtuviera el `fcm_token` de otro `DRIVER` (secreto de 142 chars nunca expuesto por API/RLS) podría silenciar sus push (`DoS`), aunque **nunca** recibiría notificaciones ajenas (`notification_outbox` filtra por `target_profile_id`). | Aceptable para piloto; en fase posterior exigir coincidencia de `installation_id` cuando la fila previa ya lo tenga o rate-limit a `takeover=true`. | Opcional (post-piloto) |
| **SR-02** | **Logout / Despacho** | Desactivación de tokens en `POST /api/auth/logout` es *best-effort* fuera de la transacción SQL y `fcm-dispatcher.ts` no revalida `token_valid_after` | **Medio** | [logout/route.ts](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-app/app/api/auth/logout/route.ts) (`try/catch` best-effort) y [fcm-dispatcher.ts](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-app/lib/services/fcm-dispatcher.ts) (`L224-228` solo filtra `is_active = true`) | Si el cliente falla `DELETE /api/mobile/device-tokens` por red y además falla el `update` best-effort en `logout/route.ts`, el token seguiría activo en `user_device_tokens` pese a tener `token_valid_after` actualizado. | Mover la desactivación de `user_device_tokens` dentro de `register_global_logout_atomic` (solo cuando `idempotent = false`) y filtrar en `fcm-dispatcher.ts` por `profiles.is_active = true`. | Recomendado (cuando se autorice) |
| **SR-03** | **Propietarios Obsoletos** | Condición `token_valid_after <= v_existing_last_seen` usa `<=` en lugar de `<` para `STALE_OWNER_RECLAIMED` | **Bajo** | [20261223000001](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-app/supabase/migrations/20261223000001_f07f_fcm_device_token_lifecycle.sql) (`L119`) | Ventana teórica sub-segundo si un logout global ocurre exactamente en el mismo instante que `last_seen_at`. | Mantener o ajustar a `<` en futura limpieza SQL. | Opcional |

---

## 2. Evaluación por Dominio Auditado

### A. Takeover (`PASS WITH OBSERVATIONS` — SR-01)
- **Quién puede ejecutar `takeover=true`:** Exclusivamente usuarios autenticados (`Bearer` o cookie) validados por `requireActiveApiUser()`, con `role = 'DRIVER'`, `is_active_account() IS TRUE` y fila operativa en `drivers` (`status <> 'baja'`).
- **Apropiación silenciosa:** Bloqueada (`403` / `42501` `TOKEN_OWNED_BY_OTHER_ACTIVE_USER`) tanto en PostgreSQL (`p_takeover IS NOT TRUE`) como en Flutter (`DeviceTokenConflictException`, sin reintentos).
- **Concurrencia entre dos takeovers:** Serializada mediante `SELECT ... FROM public.user_device_tokens WHERE fcm_token = v_token FOR UPDATE` e índice `UNIQUE(fcm_token)`. Dos cuentas nunca pueden poseer simultáneamente `is_active = TRUE` sobre el mismo token.

### B. Propietarios Obsoletos (`PASS` — obs. menor SR-03)
- `STALE_OWNER_RECLAIMED` solo se activa si `NOT v_owner_is_valid`, es decir, cuando el propietario previo incumple **al menos una** de estas condiciones:
  1. `profiles.is_active = FALSE` (cuenta desactivada).
  2. `profiles.role <> 'DRIVER'` (cambio de rol).
  3. Sin fila operativa en `drivers` (`status <> 'baja'`).
  4. Sesión globalmente revocada posterior a `last_seen_at` (`token_valid_after > last_seen_at`).
- Ningún usuario activo con conductor operativo y sesión vigente puede ser desplazado como obsoleto.

### C. Logout y FASE 05 (`PASS WITH OBSERVATIONS` — SR-02)
- `register_global_logout_atomic` mantiene intacta la revocación monotónica de `token_valid_after` y validación por `session_id` sin permitir que un reintento idempotente antiguo (`idempotent = true`) desactive tokens registrados tras un nuevo login.
- `logout/route.ts` desactiva `user_device_tokens` del usuario solo en el flujo autenticado normal (no en el reintento idempotente `!authCheck.ok`), evitando que un logout antiguo afecte una sesión posterior.
- **Brecha detectada (SR-02):** Al ser *best-effort* en Node.js fuera de la transacción de `register_global_logout_atomic`, un fallo transitorio tras actualizar `token_valid_after` dejaría el token activo hasta el siguiente login o rechazo `Unregistered` de FCM.

### D. Despacho FCM (`PASS` — obs. SR-02)
- `fcm-dispatcher.ts` consulta exclusivamente `user_device_tokens` con `profile_id = event.target_profile_id` y `is_active = true`: **imposible cruzar notificaciones entre cuentas** (el destinatario viene fijado por `fn_enqueue_ride_fcm_outbox` desde `rides.driver_id -> drivers.profile_id`).
- Desactiva tokens inválidos (`messaging/registration-token-not-registered`, `messaging/invalid-registration-token`) sin reactivar asociaciones revocadas.
- Idempotencia y concurrencia del outbox preservadas (`claim_notification_outbox_batch` con `FOR UPDATE SKIP LOCKED` + lease `120s` + `lock_token`).

### E. Seguridad PostgreSQL (`PASS`)
- `SECURITY DEFINER`, `SET search_path = public, pg_temp`, `OWNER TO postgres` verificados en las 4 RPCs (`register_device_token_atomic`, `deactivate_device_token_atomic`, `claim_notification_outbox_batch`, `mark_notification_outbox_result`).
- `PUBLIC`, `anon` y `service_role` revocados en las RPCs de cliente (`authenticated` únicamente); `PUBLIC`, `anon` y `authenticated` revocados en las RPCs del outbox (`service_role` únicamente).
- RLS habilitada en `user_device_tokens` (`SELECT` propio + `is_active_account()`) y `notification_outbox` (sin acceso cliente).

---

## 3. Propuesta de Corrección (pendiente de autorización)

Si el usuario desea cerrar **SR-02** antes de publicar en Staging/Producción:
1. Actualizar `register_global_logout_atomic` para ejecutar dentro de la misma transacción (cuando no es idempotente) `UPDATE public.user_device_tokens SET is_active = FALSE, revoked_at = now(), revocation_reason = 'GLOBAL_LOGOUT' WHERE profile_id = p_user_id AND is_active = TRUE;`.
2. En `fcm-dispatcher.ts`, validar que el `target_profile_id` tenga `profiles.is_active = true` antes de despachar push.
3. **Impacto:** Bajo y aditivo; no altera `EnvConfig`, Flutter ni el contrato HTTP de FASE 05.
