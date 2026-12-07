# SESSION_REVOCATION_ARCHITECTURE_REVIEW.md — Arquitectura Definitiva de Revocación de Sesiones y Reset de Credenciales (JATapp)

**Fecha:** 2026-12-03  
**Rama:** `staging` (`HEAD dc8d21e915e90b7c344f7f41cc21cf98e85d3186` + remediaciones locales `SEC-INV-01..03`)  
**Estado:** **DISEÑO Y AUDITORÍA PARA REVISIÓN HUMANA** — Sin ejecución SQL, sin cambios de código ni migraciones, sin modificar Staging ni Production.  
**Fuentes base:**
- [CUSTOM_ACCESS_TOKEN_HOOK_INVESTIGATION.md](file:///D:/Antigravity%20Projects/workspace/JATapp/AIProjectMemory/CUSTOM_ACCESS_TOKEN_HOOK_INVESTIGATION.md) (`B2–B7` completados en Staging `sfasatzcowqwrtgsbagh`)
- [B5_CONTROLLED_WRITE_EXPERIMENT.md](file:///D:/Antigravity%20Projects/workspace/JATapp/AIProjectMemory/B5_CONTROLLED_WRITE_EXPERIMENT.md) (`B5.2-R` y `B5 W1–W8` 8/8 PASS)
- [SUPABASE_SECURITY_RESEARCH_PLAYBOOK.md](file:///D:/Antigravity%20Projects/workspace/JATapp/AIProjectMemory/SUPABASE_SECURITY_RESEARCH_PLAYBOOK.md)
- [DECISIONS.md](file:///D:/Antigravity%20Projects/workspace/JATapp/AIProjectMemory/DECISIONS.md) (`D-027`, `D-033`–`D-041`)
- [SECURITY_INVENTORY.md](file:///D:/Antigravity%20Projects/workspace/JATapp/AIProjectMemory/SECURITY_INVENTORY.md)

---

## 0. Resumen Ejecutivo (Handoff para Continuación)

La investigación empírica **B2–B7** en Supabase Staging (`sfasatzcowqwrtgsbagh`) demostró que:
1. En Staging, `signInWithPassword` llega al Custom Access Token Hook con `authentication_method = 'password'` (`B2`/`B5.2-R`) y `refreshSession` llega con `authentication_method = 'token_refresh'` (`B3`/`B5.2-R`), conservando el mismo `session_id`.
2. Bajo `SECURITY INVOKER`, propietario `postgres` y `SET search_path = public, pg_temp`, `supabase_auth_admin` puede leer y escribir (`SELECT`/`INSERT`) tablas `public` con RLS siempre que existan políticas explícitas para `supabase_auth_admin` (`B5 W1–W8`: 8/8 PASS).
3. **Hallazgo crítico `B6`:** Cuando el Hook devuelve `{"error":{"http_code":403,...}}` en un refresh, GoTrue devuelve HTTP `403` sin emitir JWTs, **pero NO consume ni revoca el `refresh_token` ni elimina la sesión en `auth.sessions`**.
4. **Hallazgo crítico `B7`:** Cuando el Hook realiza un `INSERT` y luego retorna `{"error":{"http_code":403,...}}` (sin `RAISE EXCEPTION`), GoTrue **revierte (`ROLLBACK`)** esa escritura en PostgreSQL.

> **Advertencia metodológica:** Los comportamientos `B2–B7` son hechos empíricos observados en Staging (`sfasatzcowqwrtgsbagh`); no deben asumirse como garantías contractuales universales de todas las versiones de GoTrue sin validación en pruebas de integración y Smoke Tests tras upgrades.

**Por qué la arquitectura actual (`token_valid_after` únicamente) es insuficiente:**  
Hoy `reset_password` actualiza la contraseña en GoTrue y fija `token_valid_after = clock_timestamp()`. Sin embargo, un atacante o sesión previa que conserve un `refresh_token` válido puede renovarlo en GoTrue y obtener un **nuevo JWT con `iat >= token_valid_after`**, eludiendo el corte temporal. La arquitectura definitiva cierra este vector combinando:
- **`profiles.auth_epoch`** (época monotónica por usuario, incrementada en cada reset).
- **`public.user_session_generations`** (vínculo inmutable `session_id -> generation` creado únicamente en login `'password'`).
- **`public.credential_reset_ops`** (registro transaccional e idempotente de resets administrativos).
- **Validación en 4 capas:** Custom Access Token Hook (`SECURITY INVOKER`), RLS `is_active_account()` (`jat_auth_epoch`), `requireActiveApiUser()` en `/api/*` y `middleware.ts` (`must_change_password` + `auth_epoch`).

---

## 1. Diagrama de Arquitectura

```mermaid
flowchart TD
    Client["Cliente / Navegador"] -->|"1. Login / Refresh"| GoTrue["Supabase GoTrue Auth"]
    GoTrue -->|"2. Invoca como supabase_auth_admin"| Hook["Custom Access Token Hook\n(SECURITY INVOKER)"]
    Hook -->|"FOR SHARE (serializa vs Reset)"| Profiles["public.profiles\n(auth_epoch, is_active, token_valid_after, must_change_password)"]
    Hook -->|"SELECT / INSERT (solo 'password')"| USG["public.user_session_generations\n(session_id PK, user_id, generation)\nInmutable (trigger 42501)"]
    Hook -->|"OK: emite jat_auth_epoch\nError: HTTP 403 (rollback)"| GoTrue

    Client -->|"3. Request HTTP + JWT"| MW["Next.js middleware.ts\n+ requireActiveApiUser()"]
    MW -->|"Valida auth.getUser(), is_active,\niat >= token_valid_after, jat_auth_epoch == auth_epoch,\nmust_change_password"| Profiles
    MW -->|"4. Queries PostgREST / RPC"| PG["PostgreSQL RLS\nis_active_account()"]
    PG -->|"Comprueba is_active, iat >= token_valid_after\ny jat_auth_epoch == profiles.auth_epoch"| Profiles

    Admin["ADMIN / SUPERADMIN"] -->|"5. PATCH reset_password"| ResetAPI["/api/admin/users/[userId]"]
    ResetAPI -->|"FOR UPDATE profiles +\nauth_epoch + 1 +\ntoken_valid_after = now()"| ResetRPC["RPC apply_user_lifecycle_mutation /\ncredential_reset_ops"]
    ResetAPI -->|"Actualiza password +\nsignOut(global) complementario"| GoTrue
```

---

## 2. Secuencia Completa de Restablecimiento Administrativo

```mermaid
sequenceDiagram
    autonumber
    actor Admin as ADMIN / SUPERADMIN
    participant API as PATCH /api/admin/users/[userId]
    participant DB as PostgreSQL (RPC SECURITY DEFINER)
    participant Auth as Supabase GoTrue Admin

    Admin->>API: PATCH { action: "reset_password", idempotency_key }
    API->>API: requireActiveApiUser() + canManageTargetUser()
    API->>DB: RPC start_credential_reset_op(actor_id, target_id, idempotency_key)
    Note over DB: SELECT ... FROM profiles WHERE id = target_id FOR UPDATE<br/>Bloquea logins/refreshes concurrentes (FOR SHARE)<br/>Si idempotency_key ya completó, retorna op existente
    DB->>DB: auth_epoch := auth_epoch + 1<br/>must_change_password := TRUE<br/>token_valid_after := clock_timestamp()<br/>INSERT credential_reset_ops (status='IN_PROGRESS')
    DB-->>API: { op_id, prev_epoch, new_epoch, audit_seq }
    API->>Auth: auth.admin.updateUserById(target_id, { password: tempPassword })
    alt Falla updateUserById en GoTrue
        API->>DB: RPC finalize_credential_reset_op(op_id, 'FAILED', err)
        Note over DB: No revierte auth_epoch si ya invalidó sesiones,<br/>o compensa según política aprobada; retorna 500
        API-->>Admin: HTTP 500 (sin exponer secreto)
    else Exito en GoTrue
        API->>Auth: auth.admin.signOut(target_id, 'global') [best-effort]
        API->>DB: RPC finalize_credential_reset_op(op_id, 'COMPLETED') + user_lifecycle_audit_log
        API-->>Admin: HTTP 200 { temporary_password, must_change_password: true, new_auth_epoch, audit_seq }
    end
```

> **Por qué incrementar `auth_epoch` ANTES (o con bloqueo `FOR UPDATE` previo) de `updateUserById`:** Si una sesión antigua intenta renovarse durante la ventana del reset, el bloqueo `FOR SHARE` del Hook espera a que la transacción de `auth_epoch + 1` confirme, viendo inmediatamente la nueva época y rechazando el refresh antiguo con `403`.

---

## 3. Secuencia de Login y Refresh

```mermaid
sequenceDiagram
    autonumber
    actor User as Usuario
    participant GoTrue as Supabase GoTrue
    participant Hook as Custom Access Token Hook (supabase_auth_admin)
    participant DB as PostgreSQL (profiles + user_session_generations)

    alt Flujo A: Login Primario (authentication_method = 'password')
        User->>GoTrue: signInWithPassword()
        GoTrue->>Hook: event { user_id, authentication_method: 'password', claims: { sub, session_id } }
        Hook->>DB: SELECT auth_epoch, is_active FROM profiles WHERE id = uid FOR SHARE
        alt !FOUND o !is_active
            Hook-->>GoTrue: { error: { http_code: 403, message: 'ACCOUNT_INACTIVE' } }
        else Activo
            Hook->>DB: SELECT user_id, generation FROM user_session_generations WHERE session_id = sid
            alt NO EXISTE
                Hook->>DB: INSERT (sid, uid, v_auth_epoch, 'password') ON CONFLICT DO NOTHING
                Hook->>DB: Re-SELECT y validar user_id = uid AND generation = v_auth_epoch
            else EXISTE con conflicto de uid o generation != v_auth_epoch
                Hook-->>GoTrue: { error: { http_code: 403, message: 'SESSION_CONFLICT' } }
            end
            Hook-->>GoTrue: { claims: { ...claims, jat_auth_epoch: v_auth_epoch } }
            GoTrue-->>User: HTTP 200 (JWT con jat_auth_epoch + refresh_token)
        end
    else Flujo B: Renovación (authentication_method = 'token_refresh' o != 'password')
        User->>GoTrue: refreshSession(refresh_token)
        GoTrue->>Hook: event { user_id, authentication_method: 'token_refresh', claims: { sub, session_id } }
        Hook->>DB: SELECT auth_epoch, is_active FROM profiles WHERE id = uid FOR SHARE
        Hook->>DB: SELECT user_id, generation FROM user_session_generations WHERE session_id = sid
        alt NO EXISTE (sesión desconocida o legacy)
            Hook-->>GoTrue: { error: { http_code: 403, message: 'UNKNOWN_SESSION_REJECTED' } }
        else user_id != uid OR generation != profiles.auth_epoch
            Hook-->>GoTrue: { error: { http_code: 403, message: 'SESSION_EPOCH_REVOKED' } }
            Note over GoTrue: GoTrue devuelve 403 (B6: refresh_token no se revoca,<br/>pero generation es inmutable y auth_epoch monotónico)
        else Válida (generation == profiles.auth_epoch)
            Hook-->>GoTrue: { claims: { ...claims, jat_auth_epoch: v_auth_epoch } }
            GoTrue-->>User: HTTP 200 (nuevo JWT con jat_auth_epoch vigente)
        end
    end
```

---

## 4. Modelo de Datos Definitivo (Propuesta)

1. **`public.profiles` (extensión):**
   - `auth_epoch BIGINT NOT NULL DEFAULT 1 CHECK (auth_epoch >= 1)`
   - Columnas ya existentes en `20261202000001`: `is_active`, `token_valid_after`, `must_change_password`.
   - Trigger `trg_protect_profile_security_columns` ampliado para proteger `auth_epoch` (prohibido modificar por `authenticated`/`anon`; solo `service_role`/`postgres` vía RPC).

2. **`public.user_session_generations` (nueva tabla):**
   - `session_id UUID PRIMARY KEY`
   - `user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE`
   - `generation BIGINT NOT NULL CHECK (generation >= 1)`
   - `auth_method_observed TEXT NOT NULL`
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()`
   - Índice: `idx_user_session_generations_user_gen ON (user_id, generation)`
   - Trigger `BEFORE UPDATE OR DELETE`: lanza `SQLSTATE 42501` (inmutabilidad estricta).

3. **`public.credential_reset_ops` (nueva tabla):**
   - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
   - `idempotency_key UUID NOT NULL` (clave única por operación concreta, no por par actor/usuario)
   - `target_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT`
   - `actor_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT`
   - `status TEXT NOT NULL CHECK (status IN ('PENDING', 'PASSWORD_UPDATED', 'RECONCILIATION_REQUIRED', 'COMPLETED', 'FAILED'))`
   - `epoch_incremented BOOLEAN NOT NULL DEFAULT FALSE` (guarda estricta contra doble incremento de `auth_epoch`)
   - `prev_auth_epoch BIGINT NULL`
   - `new_auth_epoch BIGINT NULL`
   - `audit_seq BIGINT NULL`
   - `error_detail TEXT NULL`
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()`
   - `expires_at TIMESTAMPTZ NOT NULL DEFAULT (clock_timestamp() + interval '2 minutes')`
   - `completed_at TIMESTAMPTZ NULL`
   - Restricciones únicas:
     - `UNIQUE (idempotency_key)` (identifica una operación concreta; futuros resets generan nueva clave).
     - `CREATE UNIQUE INDEX uq_credential_reset_active_lock ON public.credential_reset_ops (target_user_id) WHERE status IN ('PENDING', 'PASSWORD_UPDATED', 'RECONCILIATION_REQUIRED');` (bloqueo único por usuario mientras la operación esté activa o incierta).
   - Trigger `BEFORE DELETE` bloqueado (`42501`); transiciones de `status` permitidas únicamente mediante RPCs `SECURITY DEFINER` según máquina de estados (Sección 15).

---

## 5. Matriz de Permisos y Responsabilidades

| Rol / Identidad | `profiles.auth_epoch` | `user_session_generations` | `credential_reset_ops` | `user_lifecycle_audit_log` | Hook Function |
|---|---|---|---|---|---|
| `anon` | Sin acceso | `REVOKE ALL` | `REVOKE ALL` | `REVOKE ALL` | `REVOKE EXECUTE` |
| `authenticated` | `SELECT` propio (sin `UPDATE` en columnas de seguridad) | `REVOKE ALL` (RLS sin políticas) | `REVOKE ALL` | `REVOKE ALL` | `REVOKE EXECUTE` |
| `supabase_auth_admin` | `SELECT` (RLS explícita para Hook) | `SELECT`, `INSERT` (RLS explícita `supabase_auth_admin`) | Sin acceso | Sin acceso | `GRANT EXECUTE` |
| `service_role` | Vía RPCs `SECURITY DEFINER` (`FOR UPDATE`) | `SELECT` (auditoría/diagnóstico) | Vía RPCs `SECURITY DEFINER` | `SELECT`, `INSERT` (solo vía RPCs) | No invoca |

---

## 6. Análisis de Concurrencia y Transacciones

- **Login vs. Refresh del mismo usuario:** Ambos toman `SELECT ... FROM public.profiles WHERE id = v_uid FOR SHARE`. `FOR SHARE` no bloquea lecturas ni otros `FOR SHARE`, por lo que múltiples sesiones simultáneas del mismo usuario escalan sin contención.
- **Doble login concurrente o doble llamada al mismo `session_id`:** `INSERT ... ON CONFLICT (session_id) DO NOTHING` + re-`SELECT` verificando `user_id` y `generation` (verificado en `B5 W6`).
- **Login/Refresh vs. Reset administrativo concurrente:** El reset toma `SELECT ... FROM public.profiles WHERE id = target_id FOR UPDATE`.
  - Si el reset obtiene `FOR UPDATE` primero: el Hook (`FOR SHARE`) espera a que el reset incremente `auth_epoch` y confirme; luego el Hook lee `new_auth_epoch` (un refresh viejo falla con `403`, un login nuevo con la nueva contraseña recibe `new_auth_epoch`).
  - Si un login viejo obtiene `FOR SHARE` microsegundos antes del reset: podría emitir un JWT con `old_auth_epoch`, **pero** en cuanto el reset confirma `new_auth_epoch` y `token_valid_after`, ese JWT viejo es rechazado inmediatamente en `middleware.ts`, `requireActiveApiUser()` y RLS `is_active_account()`.
- **Transaccionalidad del Hook (`B7`):** Como `B7` demostró que GoTrue ejecuta `ROLLBACK` ante un retorno `http_code: 403`, el Hook **no** debe intentar escribir registros de auditoría en la misma transacción cuando va a devolver `403`.

---

## 7. Estrategia para Sesiones Legacy

Las sesiones emitidas antes de activar el Hook definitivo no existen en `public.user_session_generations` ni poseen `jat_auth_epoch` en su JWT:
1. **Regla fail-closed recomendada (Hard Cutover en ventana controlada):**
   - Activar el Hook definitivo y las validaciones `jat_auth_epoch` en ventana de bajo tráfico.
   - Todo refresh de sesión legacy (ausente en `user_session_generations`) recibirá `403 UNKNOWN_SESSION_REJECTED` en el siguiente refresh.
   - Todo JWT legacy (sin claim `jat_auth_epoch`) será rechazado por `is_active_account()`, `requireActiveApiUser()` y `middleware.ts`, redirigiendo a `/login` para iniciar sesión limpia con `password` y obtener `jat_auth_epoch`.
2. **Alternativa de transición gradual (solo si se requiere cero fricción temporal, no recomendada como estado final):**
   - Ventana acotada (`T_cutover`) aceptando ausencia de `jat_auth_epoch` únicamente si `iat >= token_valid_after`, registrando telemetría y cerrando la ventana tras `JWT_EXPIRY` (1 hora). **Riesgo:** durante `T_cutover`, un refresh legacy podría seguir renovándose si no se exige `user_session_generations`. Por seguridad, se recomienda **Hard Cutover**.

---

## 8. Matriz de Amenazas y Mitigaciones

| Amenaza | Vector | Mitigación en esta arquitectura |
|---|---|---|
| **Reuso de `refresh_token` post-reset** | Usuario/atacante conserva `refresh_token` anterior al reset y llama a `refreshSession` (agravado por `B6`: `403` no revoca `refresh_token`) | `user_session_generations.generation` es inmutable (`42501`); `profiles.auth_epoch` es monotónico. Todo refresh antiguo recibe `403 SESSION_EPOCH_REVOKED` permanentemente + `signOut(global)` complementario. |
| **Bypass por `token_refresh` con sesión forjada** | Intentar registrar una `session_id` desconocida fuera de login primario | Solo `authentication_method = 'password'` puede insertar en `user_session_generations`; cualquier otro método con sesión desconocida retorna `403`. |
| **Uso de JWT previo aún no expirado** | Llamada directa a PostgREST/RPC o `/api/*` con JWT de época anterior | `is_active_account()`, `requireActiveApiUser()` y `middleware.ts` verifican `jat_auth_epoch == profiles.auth_epoch` (fail-closed). |
| **Manipulación por `ADMIN` o `SUPERVISOR`** | Intentar alterar `auth_epoch`, `token_valid_after` o `user_lifecycle_audit_log` vía PostgREST | `trg_protect_profile_security_columns` bloquea cambios directos; `user_lifecycle_audit_log` y `credential_reset_ops` sin acceso `anon`/`authenticated`. |
| **Pérdida de respuesta HTTP en reset** | Timeout o corte de red tras `updateUserById` | `credential_reset_ops` con `(actor_user_id, target_user_id, idempotency_key)` permite reintento seguro sin doble incremento innecesario o estado ambiguo. |
| **Fallo silencioso de RLS en Hook** | `SECURITY INVOKER` sin política RLS devuelve 0 filas (`v_test_uid IS NULL`, hallazgo `B5 v5.1`) | Políticas explícitas para `supabase_auth_admin` verificadas por catálogo y tests positivos/negativos en Staging antes de aprobar. |

---

## 9. Plan de Migraciones (Orden Sugerido, NO Ejecutado)

1. **Migración A (Esquema y Protección):** Añadir `profiles.auth_epoch`, crear `user_session_generations` (con trigger inmutable y políticas RLS para `supabase_auth_admin`), crear `credential_reset_ops`, actualizar `trg_protect_profile_security_columns` y crear RPCs `start_credential_reset_op` / `finalize_credential_reset_op` + rollback completo.
2. **Migración B (Hook y RLS Fail-Closed):** Desplegar función definitiva del Custom Access Token Hook (`SECURITY INVOKER`, propietario `postgres`, `search_path = public, pg_temp`), configurar en Dashboard Auth Hooks y actualizar `is_active_account()` para validar `jat_auth_epoch == profiles.auth_epoch` (en ventana de cutover).
3. **Despliegue Aplicación (`apps/jat-app`):** Actualizar `requireActiveApiUser()`, `middleware.ts`, `PATCH /api/admin/users/[userId]` (`reset_password`) y `POST /api/auth/force-password-change`.
4. **Limpieza controlada:** Eliminar objetos temporales `_tmp_*` de investigación tras validar Staging en producción operativa.

---

## 10. Plan de Pruebas Automatizadas

1. **PG17 / PostgreSQL local (`--network none`):**
   - `is_active_account()` fail-closed ante `jat_auth_epoch` ausente, nulo, no numérico, menor o mayor que `profiles.auth_epoch`.
   - Inmutabilidad (`42501`) en `user_session_generations` y bloqueo de `UPDATE profiles.auth_epoch` desde `authenticated`.
   - Idempotencia de `credential_reset_ops` y bloqueo `FOR UPDATE` vs `FOR SHARE`.
2. **Suite Unit / Integration (`apps/jat-app`):**
   - `requireActiveApiUser()` y `middleware.ts` rechazando JWT con `auth_epoch` obsoleto y exigiendo `must_change_password`.
   - Flujo completo de `PATCH reset_password` + reintento idempotente + fallo simulado de GoTrue.
3. **Smoke E2E en Staging (`sfasatzcowqwrtgsbagh`):**
   - Login -> Refresh (200) -> Reset admin (`auth_epoch` sube) -> Refresh con token viejo (403) -> Request API/PostgREST con JWT viejo (401/403/0 filas) -> Login con temp password (200, nuevo `auth_epoch`, redirige a `/force-password-change`) -> Cambio de contraseña.

---

## 11. Respuesta a las 12 Preguntas de Auditoría

1. **¿Cómo se invalida una sesión antigua aunque conserve un refresh token utilizable?** Incrementando monotónicamente `profiles.auth_epoch`; el Hook compara `user_session_generations.generation` con `profiles.auth_epoch` y rechaza con `403` cualquier refresh cuya generación sea menor, además de ejecutar `signOut(global)` como defensa complementaria.
2. **¿Cómo se garantiza que una sesión nueva se registre exactamente una vez?** `session_id` es `PRIMARY KEY` en `user_session_generations` y el Hook usa `INSERT ... ON CONFLICT (session_id) DO NOTHING` seguido de verificación de `user_id` y `generation` (`B5 W6`).
3. **¿Cómo se impide que un refresh registre una sesión desconocida?** Solo `authentication_method = 'password'` tiene permitido insertar en `user_session_generations`; cualquier otro método con `session_id` inexistente retorna `403`.
4. **¿Cómo se evita resucitar una generación anterior?** `profiles.auth_epoch` solo incrementa (`CHECK` / lógica monotónica, nunca decrementa) y `user_session_generations` es inmutable (`BEFORE UPDATE OR DELETE` lanza `42501`).
5. **¿Cómo se serializan login, refresh y reset mediante bloqueos de PostgreSQL?** Login y refresh toman `FOR SHARE` sobre `profiles(id)` (concurrentes entre sí); el reset toma `FOR UPDATE` sobre `profiles(id)` (exclusivo frente a login/refresh).
6. **¿Cómo se evita que un `ADMIN` o `SUPERVISOR` altere directamente los campos de seguridad?** Trigger `trg_protect_profile_security_columns` + RLS sin políticas de escritura en `user_session_generations`, `credential_reset_ops` y `user_lifecycle_audit_log`; mutaciones únicamente vía RPCs `SECURITY DEFINER` restringidas a `service_role`.
7. **¿Cómo se garantiza que un JWT de generación anterior no pueda acceder a rutas protegidas?** Triple validación: `is_active_account()` en RLS/RPCs, `requireActiveApiUser()` en rutas `/api/*`, y `middleware.ts` en páginas SSR/App Router comparando `jat_auth_epoch === profiles.auth_epoch` e `iat >= token_valid_after`.
8. **¿Qué sucede con sesiones legacy?** Al carecer de fila en `user_session_generations` y de `jat_auth_epoch` en el JWT, son rechazadas fail-closed (Hard Cutover) en el siguiente request/refresh y redirigidas a login limpio.
9. **¿Qué sucede cuando interviene MFA?** El enrolamiento/verificación MFA eleva `aal` (`aal1 -> aal2`) conservando el mismo `session_id` (`B4`). **Pendiente de caracterización:** confirmar empíricamente qué `authentication_method` envía GoTrue al Hook durante `mfa.verify` / refresh tras MFA antes de habilitar flujos MFA productivos.
10. **¿Cómo se garantiza la recuperación si el Hook o una RPC fallan?** Si el Hook falla (`500` o error de escritura `B5 W7`), GoTrue no emite JWT (`fail-closed`); si `updateUserById` falla tras iniciar `credential_reset_ops`, la operación queda en `FAILED` auditable y el admin puede reintentar con nueva contraseña temporal.
11. **¿Qué ocurre si el reset se completa, pero el cliente pierde la respuesta?** `credential_reset_ops` registra `idempotency_key` por `(actor_user_id, target_user_id)`; un reintento con la misma clave devuelve el estado de la operación completada (sin volver a mutar `auth_epoch`), y el administrador puede emitir un nuevo reset explícito si necesita otra contraseña temporal visible.
12. **¿Cómo se auditan los cambios sin permitir manipulación de registros?** `user_lifecycle_audit_log` (secuencia monotónica `audit_seq`) y `credential_reset_ops` son append-only/inmutables ante `anon` y `authenticated`, escritos únicamente dentro de la misma transacción `SECURITY DEFINER` que muta `profiles`.

---

## 12. Decisiones Propuestas para `DECISIONS.md` (PENDIENTES DE APROBACIÓN HUMANA)

> **Nota:** Las siguientes propuestas son **PENDIENTES** y **NO** constituyen decisiones aprobadas hasta contar con confirmación expresa del usuario.

| ID Propuesto | Estado | Propuesta |
|---|---|---|
| **D-042 (Propuesta)** | `PENDIENTE` | Adoptar `profiles.auth_epoch` + `public.user_session_generations` (inmutable) + Custom Access Token Hook (`SECURITY INVOKER`) como mecanismo definitivo de invalidación de sesiones y refresh tokens tras `PASSWORD_RESET`. |
| **D-043 (Propuesta)** | `PENDIENTE` | Aplicar **Hard Cutover** fail-closed para sesiones legacy (sin `user_session_generations` ni `jat_auth_epoch`) en ventana controlada, forzando re-autenticación limpia. |
| **D-044 (Propuesta)** | `PENDIENTE` | Incorporar `public.credential_reset_ops` con `idempotency_key` y bloqueo `FOR UPDATE` sobre `profiles` para serializar resets frente a logins/refreshes (`FOR SHARE`). |
| **D-045 (Propuesta)** | `PENDIENTE` | Validar `jat_auth_epoch == profiles.auth_epoch` de forma fail-closed en `is_active_account()`, `requireActiveApiUser()` y `middleware.ts` como defensa en profundidad ante JWTs previos aún no expirados. |

---

## 13. Criterios de Aceptación y Veredicto Final

### Criterios para declarar cerrada la vulnerabilidad
1. `B2–B7` cerrados y documentados (**COMPLETADO**).
2. Migraciones `A` y `B` + rollbacks probados en PostgreSQL local (`--network none`) con 100% de escenarios fail-closed y concurrencia pasando.
3. Aplicadas en Staging (`sfasatzcowqwrtgsbagh`) y validadas mediante E2E en vivo: refresh antiguo rechazado `403`, JWT antiguo rechazado en API y PostgREST/RLS, login nuevo con contraseña temporal exitoso y cambio obligatorio completado.
4. Verificación explícita de que `must_change_password = true` bloquea rutas de negocio y se desmarca únicamente al completar `/api/auth/force-password-change`.
5. Objetos temporales `_tmp_*` retirados ordenadamente tras verificación final en Staging.

### Veredicto
- **Estado de investigación `B2–B7`:** **CERRADA Y VERIFICADA** en Staging (`sfasatzcowqwrtgsbagh`).
- **Arquitectura recomendada:** Defensa en profundidad basada en `profiles.auth_epoch` + `user_session_generations` + `credential_reset_ops` + Hook `SECURITY INVOKER` + validación fail-closed en RLS, API y Middleware.
- **Riesgos residuales:** (1) Ventana de carrera sub-segundo mitigada por `FOR UPDATE`/`FOR SHARE` + chequeo `auth_epoch` en API/RLS; (2) Comportamiento de `authentication_method` en MFA aún no caracterizado empíricamente; (3) Migraciones `20261202000001`/`000002` aún pendientes de aplicación remota en Staging (`SEC-INV-04`).
- **Orden recomendado de implementación:**
  1. Aprobación humana de decisiones `D-042`–`D-045` (y aplicación de `20261202000001`/`000002` en Staging).
  2. Migración de esquema (`auth_epoch`, `user_session_generations`, `credential_reset_ops`, RPCs) + pruebas PG local + rollback.
  3. Despliegue del Hook definitivo en Staging + hardening `is_active_account()`, `requireActiveApiUser()`, `middleware.ts` y `reset_password`.
  4. Pruebas E2E de revocación en Staging y limpieza de `_tmp_*`.
  5. Despliegue controlado a Production bajo autorización expresa.

---

## 14. Resolución de las 4 Observaciones Arquitectónicas (Pre-Aprobación `D-042`–`D-045`)

### 14.1 Matriz Explícita de `authentication_method`

> **Regla obligatoria invariante:** Una sesión ya registrada en `public.user_session_generations` **NUNCA** puede recibir una generación nueva ni ser actualizada para coincidir con `profiles.auth_epoch` (reforzado estructuralmente por `trg_prevent_session_generation_mutation` con `SQLSTATE 42501`).

- **Lista blanca de métodos primarios permitidos (`ALLOWED_PRIMARY_METHODS`):**
  - Actualmente confirmada empíricamente en Staging (`B2`/`B5.2-R`): **`('password')`**.
  - Cualquier futuro método primario (`magiclink`, `oauth/*`, `sso`, etc.) **solo** podrá añadirse mediante migración explícita tras su caracterización empírica en Staging.
  - Los métodos **MFA** (`totp`, `mfa/*`, etc.) **quedan fuera de `ALLOWED_PRIMARY_METHODS`** y pendientes de caracterización empírica cuando se autorice probar MFA.

| Estado de `session_id` | `authentication_method` | Acción del Hook | Resultado / Código |
|---|---|---|---|
| **Sesión nueva** (no existe en `user_session_generations`) | En `ALLOWED_PRIMARY_METHODS` (`'password'`) | Toma `FOR SHARE` en `profiles(id)`, lee `v_epoch = auth_epoch`, ejecuta `INSERT ... ON CONFLICT (session_id) DO NOTHING`, re-`SELECT` y verifica `user_id = uid` y `generation = v_epoch`. | **200** — Emite JWT con `jat_auth_epoch = v_epoch`. |
| **Sesión existente** (existe en `user_session_generations`) | **Cualquier método** (`'password'`, `'token_refresh'`, `'totp'`, `'unknown'`, etc.) | Toma `FOR SHARE` en `profiles(id)`. Valida `row.user_id = uid` y `row.generation = profiles.auth_epoch`. **Nunca** hace `UPDATE` ni re-inserta. | Si coincide: **200** (`jat_auth_epoch = row.generation`).<br>Si `row.user_id != uid` o `row.generation != profiles.auth_epoch`: **403** (`SESSION_CONFLICT` / `SESSION_EPOCH_REVOKED`). |
| **Sesión desconocida** | `'token_refresh'` | Prohibido insertar. Rechazo inmediato fail-closed. | **403** (`UNKNOWN_SESSION_REJECTED`). |
| **Sesión desconocida** | MFA (`'totp'`, `'mfa/*'`, etc.) | Prohibido insertar. La verificación MFA conserva el `session_id` primario (`B4`); si no existe registro previo, se rechaza fail-closed. *(Caracterización exacta de `authentication_method` MFA pendiente).* | **403** (`UNKNOWN_SESSION_REJECTED`). |
| **Sesión desconocida** | Desconocido, vacío, `NULL` o no clasificado | Prohibido insertar. Rechazo fail-closed. | **403** (`UNKNOWN_SESSION_REJECTED`). |

---

### 14.2 Concurrencia Login / Refresh / Reset: Diagrama, Orden de Bloqueos y Pruebas

> **Nota explícita de alcance:** El experimento `B5` (`W6`) demostró únicamente la idempotencia ante `INSERT` concurrentes del mismo `session_id` (`ON CONFLICT DO NOTHING`). `B5` **NO** demostró concurrencia entre login/refresh y `PASSWORD_RESET` con bloqueos `FOR UPDATE`/`FOR SHARE`, la cual requiere las pruebas específicas diseñadas en esta sección.

#### Por qué ordenamos `updateUserById` ANTES de incrementar `auth_epoch` + bloqueo `FOR UPDATE`

Si incrementáramos `auth_epoch` *antes* de llamar a `auth.admin.updateUserById(tempPassword)`, existiría una micro-ventana donde GoTrue aún aceptaría la contraseña vieja y el Hook podría esperar en `FOR SHARE` hasta leer `new_auth_epoch` y asociar una sesión nacida con la contraseña vieja a `new_auth_epoch`.  
**Solución:**
1. **`start_credential_reset_op`:** bloquea `profiles FOR UPDATE`, valida que no exista otra operación `PENDING` vigente, inserta `credential_reset_ops (status = 'PENDING')` **sin incrementar `auth_epoch` todavía**, y libera la transacción.
2. **`auth.admin.updateUserById(target_id, { password: tempPassword })`:** GoTrue deja de aceptar la contraseña antigua inmediatamente.
3. **`finalize_credential_reset_op`:** vuelve a bloquear `profiles FOR UPDATE`, incrementa atómicamente `auth_epoch := auth_epoch + 1`, fija `token_valid_after := clock_timestamp()`, `must_change_password := TRUE`, marca `credential_reset_ops.status = 'COMPLETED'` e inserta en `user_lifecycle_audit_log`.
4. **`auth.admin.signOut(target_id, 'global')`:** revocación complementaria en GoTrue.

```mermaid
sequenceDiagram
    participant OldLogin as Login Contraseña Vieja
    participant OldRefresh as Refresh Sesión Vieja
    participant Hook as Hook (FOR SHARE)
    participant ResetAPI as Reset Admin
    participant DB as PostgreSQL (profiles / USG)

    Note over ResetAPI,DB: 1. start_credential_reset_op (FOR UPDATE) -> PENDING (sin subir epoch)
    ResetAPI->>GoTrue: 2. updateUserById(tempPassword)
    Note over OldLogin,GoTrue: Todo login viejo posterior falla en GoTrue (Invalid credentials)
    par Login viejo pre-updateUserById
        OldLogin->>Hook: authentication_method='password'
        Hook->>DB: SELECT auth_epoch FOR SHARE (lee old_epoch) -> INSERT USG(old_epoch)
        Hook-->>OldLogin: JWT con old_epoch
    and Reset finaliza
        ResetAPI->>DB: 3. finalize_credential_reset_op (FOR UPDATE): auth_epoch = new_epoch, token_valid_after = now()
    end
    Note over OldLogin,DB: Al confirmar finalize, el JWT con old_epoch muere al instante en middleware, API y RLS is_active_account()
    OldRefresh->>Hook: refreshSession (sesión con old_epoch)
    Hook->>DB: SELECT auth_epoch FOR SHARE -> espera o lee new_epoch; USG.generation = old_epoch != new_epoch
    Hook-->>OldRefresh: HTTP 403 SESSION_EPOCH_REVOKED (irresucitable)
```

**Demostración por orden de bloqueos (por qué ninguna sesión antigua puede sobrevivir):**
- **Caso 1 — Login validado por GoTrue antes de `updateUserById`, Hook termina antes de `finalize`:** obtiene `old_epoch` en JWT y en `user_session_generations`. Al confirmar `finalize`, `profiles.auth_epoch = new_epoch > old_epoch`, por lo que `is_active_account()`, `requireActiveApiUser()` y `middleware.ts` rechazan ese JWT de inmediato, y cualquier refresh futuro falla con `403`.
- **Caso 2 — Hook esperando `FOR SHARE` mientras `finalize` tiene `FOR UPDATE`:** solo ocurre para logins que pasaron GoTrue; si pasó con contraseña vieja antes de `updateUserById`, wait-and-see: al leer `new_epoch`, solo podría ocurrir si el usuario ya estaba validando antes de `updateUserById` — y `signOut(global)` posterior + `must_change_password = TRUE` obligan cambio inmediato (ver Riesgo Residual #1). Para cualquier refresh antiguo que espere `FOR SHARE`, su fila ya existente en `user_session_generations` tiene `old_epoch`, por lo que al leer `new_epoch` **siempre** recibe `403`.
- **Caso 3 — Dos resets administrativos simultáneos:** serializados por `FOR UPDATE` + índice único parcial `WHERE status = 'PENDING'`; el segundo recibe `409 Conflict` (`RESET_IN_PROGRESS`).

#### Matriz de 6 pruebas de concurrencia diseñadas (a ejecutar en PG local / Staging)

| ID Prueba | Escenario | Validación exigida |
|---|---|---|
| **CONC-01** | Login validado en GoTrue justo antes del reset | JWT previo rechazado en `is_active_account()` / `requireActiveApiUser()` tras `finalize`; refresh siguiente rechazado `403`. |
| **CONC-02** | Hook bloqueado esperando `FOR SHARE` mientras `finalize` mantiene `FOR UPDATE` | Tras `COMMIT` de `finalize`, refresh de sesión vieja ve `new_epoch` y devuelve `403` sin timeout excesivo. |
| **CONC-03** | Reset incrementando `auth_epoch` | `auth_epoch` sube exactamente `+1` en `finalize`, `must_change_password = TRUE`, `token_valid_after` actualizado. |
| **CONC-04** | Login concurrente con reset (contraseña vieja vs `tempPassword`) | Contraseña vieja rechazada por GoTrue tras `updateUserById`; `tempPassword` obtiene `new_epoch` y queda atrapado en `/force-password-change`. |
| **CONC-05** | Refresh concurrente con reset | Si termina antes de `finalize`, su JWT muere en API/RLS; si termina después, Hook devuelve `403`. |
| **CONC-06** | Dos resets administrativos simultáneos sobre el mismo usuario | Solo 1 entra en `PENDING` y completa `auth_epoch + 1`; el segundo falla controlado (`409`) sin sobrescribir contraseña ni incrementar doble. |

---

### 14.3 Diseño de Idempotencia de `credential_reset_ops`

1. **Índice único por operación concreta:** `UNIQUE (idempotency_key)` (UUID v4 generado por cada acción del cliente/admin). Así, futuros resets del mismo administrador al mismo usuario generan un `idempotency_key` nuevo y **nunca** quedan bloqueados.
2. **Una sola operación activa o incierta por usuario:** `CREATE UNIQUE INDEX uq_credential_reset_active_lock ON public.credential_reset_ops (target_user_id) WHERE status IN ('PENDING', 'PASSWORD_UPDATED', 'RECONCILIATION_REQUIRED');`.
3. **Comportamiento ante reintentos con el mismo `idempotency_key`:**
   - Si `status = 'COMPLETED'`: retorna el registro existente (`op_id`, `new_auth_epoch`, `audit_seq`, `completed_at`, `already_completed: true`) **sin** llamar de nuevo a `updateUserById` y **sin** incrementar `auth_epoch`. *(Nota: la contraseña temporal nunca se persiste en BD; si el cliente perdió la respuesta HTTP inicial, se indica que el reset ya fue aplicado y, si necesita nueva contraseña temporal visible, el admin debe iniciar un nuevo reset con nuevo `idempotency_key`).*
   - Si `status = 'PASSWORD_UPDATED'`: ejecuta idempotente `finalize_credential_reset_op` (protegido por `epoch_incremented = FALSE`) para completar la transición a `COMPLETED`.
   - Si `status = 'PENDING'` (no expirado) o `'RECONCILIATION_REQUIRED'`: retorna `409 Conflict` con el estado exacto sin liberar el bloqueo ni exponer secretos.
   - Si `status = 'FAILED'` (solo posible cuando se demostró que GoTrue no mutó): retorna el error registrado (`409` / `422`); el admin debe generar un nuevo `idempotency_key` para reintentar.
4. **Recuperación de operaciones `PENDING` expiradas (ver Sección 15):** cada `PENDING` tiene `expires_at = clock_timestamp() + interval '2 minutes'`. Si `PENDING` expira (`expires_at < clock_timestamp()`), **NUNCA** pasa automáticamente a `FAILED`: pasa exclusivamente a **`RECONCILIATION_REQUIRED`**, conservando el bloqueo activo y denegando sesiones antiguas hasta reconciliar.
5. **Momento exacto del incremento de `auth_epoch`:** **exclusivamente** dentro de `finalize_credential_reset_op` cuando `epoch_incremented = FALSE` (bajo `FOR UPDATE` en `profiles`), garantizando cero incrementos duplicados en reintentos o reconciliaciones.

---

### 14.4 Plan de Hard Cutover para Sesiones Legacy y Despliegue

1. **Qué sesiones anteriores quedan invalidadas:** Toda sesión emitida antes del cutover carece de fila en `user_session_generations` y de claim `jat_auth_epoch` en su JWT, quedando invalidada inmediatamente al activar la validación.
2. **Cómo se obliga a iniciar sesión nuevamente:**
   - `middleware.ts` detecta ausencia o invalidez de `jat_auth_epoch`, limpia cookies de sesión SSR y redirige a `/login?reason=session_upgrade`.
   - `requireActiveApiUser()` devuelve HTTP `401` (`Sesión expirada por actualización de seguridad. Inicie sesión nuevamente.`).
   - GoTrue al intentar `refreshSession` recibe `403 UNKNOWN_SESSION_REJECTED` del Hook.
3. **Qué ocurre con los usuarios administradores (`SUPERADMIN`, `ADMIN`, `SUPERVISOR`):** También quedan sujetos al Hard Cutover (su sesión anterior se invalida). Se ejecuta en ventana de bajo tráfico, validando primero en una cuenta de prueba/admin que el login `'password'` emite `jat_auth_epoch` válido; los admins reingresan con su contraseña vigente.
4. **Cómo se valida el rechazo de JWT sin `auth_epoch`:** `is_active_account()`, `requireActiveApiUser()` y `middleware.ts` aplican parsing estricto fail-closed: si `jat_auth_epoch` falta, es vacío, no es entero `>= 1` o no iguala `profiles.auth_epoch`, la validación retorna `FALSE` / `401` / redirección.
5. **Cómo se evita el acceso directo por PostgREST/RLS:** Las 38 tablas `public` y sus 91 políticas (`SECURITY_INVENTORY.md`) delegan en `is_active_account()` (directamente o mediante `get_user_role()` / `has_permission()`). Cualquier petición directa a PostgREST o RPC con un JWT legacy sin `jat_auth_epoch` válido recibe `0` filas / denegación de permiso.
6. **Cómo se comunica la interrupción de sesiones:** Aviso previo operativo a Administración, Central y cuentas corporativas informando ventana de actualización y requerimiento de un único re-login; mensaje claro en `/login?reason=session_upgrade`.

---

### 14.5 Riesgos Residuales, Criterios de Aceptación y Veredicto

- **Riesgos residuales:**
  1. Ventana sub-segundo si un login con contraseña antigua supera GoTrue milisegundos antes de `updateUserById` y espera `FOR SHARE` hasta después de `finalize` (mitigado por `signOut(global)` inmediato y `must_change_password = TRUE`, además de las pruebas `CONC-01..06` antes de pasar a Producción).
  2. Comportamiento de `authentication_method` en flujos MFA pendiente de caracterización empírica antes de activar MFA productivo.
  3. Migraciones `20261202000001` y `20261202000002` pendientes de aplicación remota en Staging (`SEC-INV-04`).
- **Criterios de aceptación adicionales:**
  - `CONC-01` a `CONC-06` ejecutadas y en `PASS`.
  - Pruebas PG local (`--network none`) validando rechazo de JWT sin `jat_auth_epoch` en `is_active_account()`, inmutabilidad `42501` en `user_session_generations` y recuperación de `PENDING` expirado en `credential_reset_ops`.
  - Smoke test de Hard Cutover en Staging validando rechazo de sesión legacy y login limpio de administrador.

### Veredicto Final de Revisión Arquitectónica

**`LISTO PARA APROBACIÓN ARQUITECTÓNICA`** (sujeto a aprobación humana de `D-042`–`D-045` antes de iniciar migraciones/código; ejecución de pruebas `CONC-01..06` y pruebas de máquina de estados de recuperación requeridas antes de Producción).

---

## 15. Máquina de Estados Recuperable de `PASSWORD_RESET`

### 15.1 Análisis del Escenario Crítico Obligatorio

**Escenario:** `start_credential_reset_op` crea `PENDING` → GoTrue ejecuta `updateUserById` con éxito → `finalize_credential_reset_op` falla (o la app cae) → `PENDING` expira.

- **¿Por qué marcar automáticamente `PENDING -> FAILED` sería una vulnerabilidad crítica?**
  1. Como `finalize_credential_reset_op` falló, `profiles.auth_epoch` aún conserva `old_epoch` y `token_valid_after` no avanzó.
  2. Si la recuperación automática marcara la operación como `FAILED` y liberara el bloqueo, **todas las sesiones antiguas (`old_epoch`) seguirían siendo válidas** en `is_active_account()`, `requireActiveApiUser()`, `middleware.ts` y en `refreshSession` del Hook, pese a que la contraseña ya fue cambiada en GoTrue.
- **Regla arquitectónica obligatoria:** Una operación `PENDING` expirada tiene **resultado externo incierto** (pudo haber mutado GoTrue antes de fallar). Por tanto, la expiración de `PENDING` **NUNCA** transiciona a `FAILED`: transiciona exclusivamente a **`RECONCILIATION_REQUIRED`**, manteniendo el bloqueo activo sobre el usuario.

---

### 15.2 Modelo de Máquina de Estados y Justificación

| Estado | Significado | Bloqueo activo (`uq_credential_reset_active_lock`) | Acceso / Refresh de sesiones antiguas | Transiciones válidas |
|---|---|---|---|---|
| **`PENDING`** | Operación iniciada en PostgreSQL; llamada a GoTrue en curso o pendiente de confirmación. | **Sí** | **Bloqueado fail-closed** en Hook (`token_refresh` / MFA) y rutas si existe `PENDING` activo. | `-> PASSWORD_UPDATED`<br>`-> FAILED` *(solo fallo pre-mutación probado)*<br>`-> RECONCILIATION_REQUIRED` *(timeout / expiración)* |
| **`PASSWORD_UPDATED`** | GoTrue confirmó HTTP 200 de `updateUserById`, pero falta completar `finalize_credential_reset_op` en PostgreSQL. | **Sí** | **Bloqueado fail-closed** en Hook, `is_active_account()`, `requireActiveApiUser()` y `middleware.ts`. | `-> COMPLETED` *(reintento / reconciliación idempotente)* |
| **`RECONCILIATION_REQUIRED`** | Resultado externo incierto (timeout de GoTrue, caída entre GoTrue y PostgreSQL, o `PENDING` expirado). | **Sí** | **Bloqueado fail-closed** en Hook, `is_active_account()`, `requireActiveApiUser()` y `middleware.ts`. | `-> COMPLETED` *(reconciliación determinista)*<br>`-> FAILED` *(solo verificación manual `SUPERADMIN` auditada)* |
| **`COMPLETED`** | Terminal exitoso: `auth_epoch + 1` (`epoch_incremented = TRUE`), `token_valid_after = now()`, `must_change_password = TRUE`, `audit_seq` emitido. | **No** (liberado para futuros resets) | Sesiones antiguas invalidadas permanentemente por `old_epoch < new_epoch`. | *(Terminal)* |
| **`FAILED`** | Terminal seguro: demostrado que GoTrue **no** cambió la contraseña (error 4xx/pre-conexión o verificación `SUPERADMIN`). | **No** (liberado) | Sin cambio de contraseña; usuario conserva estado previo. | *(Terminal)* |

---

### 15.3 Diagrama de Recuperación

```mermaid
stateDiagram-v2
    [*] --> PENDING: start_credential_reset_op (FOR UPDATE)
    PENDING --> FAILED: Error GoTrue pre-mutacion probado (4xx / ECONNREFUSED)
    PENDING --> PASSWORD_UPDATED: GoTrue updateUserById HTTP 200
    PENDING --> RECONCILIATION_REQUIRED: Timeout GoTrue o expires_at vencido

    PASSWORD_UPDATED --> COMPLETED: finalize_credential_reset_op (epoch + 1 si !epoch_incremented)
    PASSWORD_UPDATED --> PASSWORD_UPDATED: Error transitorio PG (reintento idempotente)

    RECONCILIATION_REQUIRED --> COMPLETED: Reconciliacion admin (nuevo tempPassword -> GoTrue -> finalize epoch + 1)
    RECONCILIATION_REQUIRED --> FAILED: Solo SUPERADMIN tras confirmar en GoTrue Auth Logs que no muto

    COMPLETED --> [*]
    FAILED --> [*]
```

> **Nota sobre paso directo en flujo nominal:** En el camino feliz sin errores, la app puede invocar `mark_password_updated` + `finalize_credential_reset_op` (o una única RPC `finalize_credential_reset_op` que acepte transición `PENDING | PASSWORD_UPDATED | RECONCILIATION_REQUIRED -> COMPLETED` cuando GoTrue confirmó 200). Registrar `PASSWORD_UPDATED` antes de incrementar `auth_epoch` permite distinguir exactamente si el fallo ocurrió *antes* o *después* de la confirmación de GoTrue.

---

### 15.4 Matriz de Fallos y Recuperación

| Escenario de fallo | Estado resultante en BD | Qué pasa con sesiones antiguas | Mecanismo de recuperación |
|---|---|---|---|
| **1. Concurrencia de dos administradores** | El primero tiene `PENDING` (luego `COMPLETED`); el segundo recibe `409 Conflict` (`uq_credential_reset_active_lock` + `FOR UPDATE`). | Bloqueadas durante la operación y revocadas en `COMPLETED`. | El segundo admin consulta estado actual (`GET reset-status`) sin sobrescribir `tempPassword`. |
| **2. Caída de la app entre GoTrue (200) y PostgreSQL** | Queda en `PENDING` (si cayó antes de registrar `PASSWORD_UPDATED`) o en `PASSWORD_UPDATED`; al vencer `expires_at`, `PENDING -> RECONCILIATION_REQUIRED`. | **Siguen bloqueadas fail-closed** por `PENDING` expirado / `PASSWORD_UPDATED` / `RECONCILIATION_REQUIRED` en Hook, API y RLS. | Reconciliación admin ejecuta nuevo `updateUserById(freshTempPassword)` + `finalize` (`auth_epoch + 1` una sola vez, `epoch_incremented = TRUE`) -> `COMPLETED`. |
| **3. Timeout de GoTrue con resultado desconocido** | App marca inmediatamente `PENDING -> RECONCILIATION_REQUIRED` (nunca `FAILED`). | **Bloqueadas fail-closed** en todas las capas. | Reconciliación determinista (`RECONCILIATION_REQUIRED -> COMPLETED`) o verificación auditada `SUPERADMIN` (`-> FAILED`). |
| **4. Pérdida de respuesta HTTP tras éxito** | Operación ya está en `COMPLETED` (`epoch_incremented = TRUE`). | Revocadas permanentemente (`old_epoch < new_epoch`). | Reintento con mismo `idempotency_key` devuelve `{ status: 'COMPLETED', already_completed: true, new_auth_epoch, audit_seq }` sin mutar ni exponer clave anterior. |
| **5. Recuperación tras reinicio del servidor** | Estado persiste íntegro en PostgreSQL; job/hook de lectura detecta `PENDING` con `expires_at < now()` y lo promueve a `RECONCILIATION_REQUIRED`. | **Bloqueadas fail-closed** tras reinicio. | Visibles en panel admin (`reset_status`) sin pérdida de estado ni reactivación de sesiones antiguas. |
| **6. Operaciones pendientes durante Hard Cutover** | Pre-check de despliegue exige `0` filas en `PENDING` / `PASSWORD_UPDATED` / `RECONCILIATION_REQUIRED`. | Si existiera una fila `RECONCILIATION_REQUIRED` previa, el bloqueo fail-closed se mantiene intacto tras el cutover. | Resolver/reconciliar cualquier operación abierta antes o inmediatamente después de la ventana de cutover. |

---

### 15.5 Garantías de Idempotencia y Cumplimiento de los 6 Invariantes

1. **Invariante 1 (Incertidumbre nunca libera bloqueo):** `PENDING` expirado y timeout de GoTrue solo transicionan a `RECONCILIATION_REQUIRED`, conservando `uq_credential_reset_active_lock` y el bloqueo en Hook, `is_active_account()`, `requireActiveApiUser()` y `middleware.ts`.
2. **Invariante 2 (`auth_epoch` nunca sube dos veces):** `finalize_credential_reset_op` ejecuta `IF NOT v_op.epoch_incremented THEN UPDATE profiles SET auth_epoch = auth_epoch + 1 ...; v_epoch_inc := TRUE; END IF;` bajo `FOR UPDATE`.
3. **Invariante 3 (Reintentos idempotentes):** `UNIQUE (idempotency_key)` + rama de retorno de lectura para `COMPLETED` y continuación segura para `PASSWORD_UPDATED`.
4. **Invariante 4 (Fallo PG post-GoTrue recuperable sin reactivar sesiones):** `PASSWORD_UPDATED` y `RECONCILIATION_REQUIRED` bloquean acceso/refresh hasta que `finalize` o reconciliación completen `COMPLETED`.
5. **Invariante 5 (Sin nueva generación por refresh/MFA):** `user_session_generations` es inmutable (`42501`), solo `ALLOWED_PRIMARY_METHODS` (`'password'`) inserta sesiones nuevas, y cualquier refresh/MFA en sesión antigua o durante bloqueo activo recibe `403`.
6. **Invariante 6 (Estado observable sin secretos):** `credential_reset_ops` **nunca** almacena contraseñas temporales; la consulta administrativa expone únicamente `op_id`, `status`, `prev_auth_epoch`, `new_auth_epoch`, timestamps y `audit_seq`.

---

### 15.6 Criterios de Recuperación, Riesgos Residuales y Veredicto

- **Criterios de verificación obligatorios antes de Producción:**
  1. Test automatizado simulando fallo de PostgreSQL tras HTTP 200 de GoTrue → verificar transición a `RECONCILIATION_REQUIRED`, bloqueo efectivo de sesiones viejas y recuperación a `COMPLETED` con `auth_epoch` incrementado exactamente `+1`.
  2. Test de timeout de GoTrue → verificar que **no** pasa a `FAILED`, mantiene bloqueo y bloquea `refreshSession` con `403`.
  3. Test de reintento idempotente sobre `PASSWORD_UPDATED` y `COMPLETED` → verificar `epoch_incremented = TRUE` sin doble incremento.
- **Riesgos residuales actualizados:**
  - Un usuario en `RECONCILIATION_REQUIRED` queda bloqueado hasta que un administrador complete la reconciliación (trade-off intencional **fail-closed**: prioriza seguridad sobre disponibilidad automática ante estado incierto).
  - La caracterización empírica de `authentication_method` en MFA y la aplicación de `20261202000001`/`000002` en Staging siguen pendientes de autorización.

### Veredicto Final

**`LISTO PARA APROBACIÓN ARQUITECTÓNICA`**


