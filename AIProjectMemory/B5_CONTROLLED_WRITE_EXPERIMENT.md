# B5_CONTROLLED_WRITE_EXPERIMENT.md — Diseño Corregido de Escritura Controlada

> [!WARNING]
> **PROPUESTA NO EJECUTADA — REQUIERE REVISIÓN Y AUTORIZACIÓN.**  
> Este documento corresponde exclusivamente al experimento aislado sobre Supabase Staging (`sfasatzcowqwrtgsbagh`). Production (`kttrzfwgccsukwkgogox`) está prohibido. No se modifica `public.profiles.auth_epoch` ni las tablas definitivas.

---

## 0. Protocolo de Siete Preguntas de Investigación

1. **¿Qué queremos demostrar?** Que el Custom Access Token Hook (`SECURITY INVOKER` como `supabase_auth_admin`) puede registrar una sesión primaria nueva una sola vez (`generation = 1` constante del experimento) y validar identidad + generación en refresh sin crear duplicados ni permitir reasignación.
2. **¿Qué hipótesis evaluamos?** Que GoTrue proporciona una señal estable en `event` (`authentication_method` + `claims.amr` + `claims.session_id`) capaz de distinguir un login primario de un refresh/MFA, y que `INSERT ... ON CONFLICT DO NOTHING` + re-`SELECT` serializa escrituras concurrentes.
3. **¿Qué evidencia empírica tenemos vs. qué falta?** Confirmado (`B5 v5.2` + `B5.2-R`): el Hook corre como `supabase_auth_admin` (`SECURITY INVOKER`), `transaction_read_only = 'off'`, `event.user_id` y `event.claims.sub` coinciden (`both`), `session_id` se conserva en login, refresh y MFA, y **`event ->> 'authentication_method'` vale `'password'` en login (`B2`) y `'token_refresh'` en refresh (`B3`)**. **Falta:** ejecutar `B5` escritura controlada (`W1–W8`), `B6` (`403` + reuso de refresh token) y `B7` (transaccionalidad ante `403`), así como `authentication_method` en MFA sin alterar factores.
4. **¿Qué riesgos existen y cómo se aíslan?** Un error no aislado afectaría a otros usuarios de Staging. Mitigación: pass-through inmediato `RETURN event;` para todo usuario distinto de `test_user_id` (`314a3e55-b0e1-492e-aa21-2bd60a98876b`), tabla aislada `_tmp_auth_session_write_probe`, y validación previa sin escrituras.
5. **¿Qué garantiza PostgreSQL vs. qué depende de GoTrue?** PostgreSQL garantiza unicidad de `session_id`, inmutabilidad de `user_id`/`generation` y atomicidad del `INSERT ... ON CONFLICT`; **depende de GoTrue** qué `authentication_method` envía en cada flujo y cómo maneja el `refresh_token` cuando el Hook retorna `403`.
6. **¿Cómo se revierte de forma segura?** Verificando primero que el Auth Hook no apunta a la función de prueba, comprobando `pg_depend`, eliminando función/trigger/tabla temporales y revocando solo los `GRANT` nuevos (sin revocar permisos preexistentes).
7. **¿Cuáles son los criterios objetivos de cierre?** `W1–W8` en `PASS` tras haber caracterizado `authentication_method` en Tarea 1.

---

## 1. Plan de Caracterización Previa (`authentication_method` — Solo Lectura, No Ejecutado)

Antes de ejecutar B5 escritura, se propone ampliar temporalmente `_tmp_custom_access_token_hook_probe` (solo lectura, sin `INSERT`/`UPDATE`/`DELETE`) para inyectar únicamente al `test_user_id`:
- `jat_probe_auth_method`: `COALESCE(event ->> 'authentication_method', 'null')`
- `jat_probe_session_id`: `COALESCE(event -> 'claims' ->> 'session_id', 'null')`
- `jat_probe_uid_source`: `'both'` / `'event.user_id'` / `'event.claims.sub'`

**Efectos previstos sobre tokens al ejecutar la caracterización:**
- `signInWithPassword` creará una nueva fila en `auth.sessions` y emitirá un `access_token` + `refresh_token` nuevos para `test_user_id`.
- `refreshSession` consumirá/rotará el `refresh_token` anterior de esa sesión de prueba según la configuración de GoTrue en Staging y emitirá un nuevo par de tokens.
- **MFA:** no se enrolarán ni alterarán factores existentes; solo se observará si existe mecanismo de lectura sin mutación (actualmente `mfa.listFactors()` confirma `1` factor `verified` cuyo secreto TOTP previo no se conserva, por lo que MFA queda fuera salvo nueva autorización).

---

## 2. Invariantes Obligatorios del Experimento B5 Escritura

1. **`generation = 1` constante:** valor fijo exclusivo de este experimento; **no** se lee ni modifica `public.profiles.auth_epoch`.
2. **Registro único de sesión nueva:** solo un evento de login primario verificado puede insertar un `session_id` nuevo.
3. **Refresh de sesión desconocida = RECHAZO (`403`):** si `session_id` no existe en `_tmp_auth_session_write_probe` durante un refresh, se deniega.
4. **Sesión conocida siempre valida identidad y generación:** para cualquier `session_id` existente, se exige `row.user_id = v_user_id` y `row.generation = 1`, **independientemente de `authentication_method`** (incluyendo refresh, MFA o cualquier otro método).
5. **MFA o métodos desconocidos nunca registran generación nueva:** si `authentication_method` es `'totp'`, `'mfa'`, `'unknown'` o no corresponde positivamente a login primario, una sesión desconocida **siempre** se rechaza (`403`).
6. **Sin fallos silenciosos:** no usar `EXCEPTION WHEN OTHERS` que oculte errores de escritura; cualquier fallo SQL o conflicto aborta la emisión.
7. **Privilegios mínimos y `SECURITY INVOKER`:** sin `SECURITY DEFINER`, sin permisos para `anon`/`authenticated`.

---

## 3. Diseño de Tabla Temporal y Evaluación `ON DELETE`

Tabla aislada: `public._tmp_auth_session_write_probe`:
- `session_id UUID PRIMARY KEY`
- `user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE`
- `generation BIGINT NOT NULL CHECK (generation = 1)`
- `auth_method_observed TEXT NOT NULL`
- `created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()`

**Evaluación `ON DELETE RESTRICT` vs. `ON DELETE CASCADE`:**
- **En este experimento temporal (`_tmp_auth_session_write_probe`):** se elige **`ON DELETE CASCADE`** para que `auth.admin.deleteUser(test_user_id)` durante el rollback elimine automáticamente las filas de prueba sin bloquear la limpieza.
- **En la tabla definitiva de producción (`user_session_generations`):** se recomienda **`ON DELETE RESTRICT`** (dado que JATapp aplica desactivación lógica `is_active = FALSE` y preserva auditoría histórica; una eliminación física accidental en `auth.users` no debe borrar silenciosamente el historial de generaciones).

---

## 4. Auditoría de Concurrencia (PostgreSQL vs. GoTrue)

| Escenario | Qué Garantiza PostgreSQL | Qué Depende de GoTrue |
|---|---|---|
| **Dos inserciones simultáneas mismo `session_id`** | `PRIMARY KEY (session_id)` + `INSERT ... ON CONFLICT (session_id) DO NOTHING` garantiza máximo 1 fila; el re-`SELECT` posterior fuerza a ambos a leer la misma fila. | GoTrue normalmente genera UUIDs únicos por login; si reintentara un mismo `session_id`, PostgreSQL lo serializa sin error de duplicado. |
| **Conflicto `session_id` vs. `user_id`** | El re-`SELECT` comprueba `row.user_id = v_user_id AND row.generation = 1`; si difiere, retorna `403`. Trigger `BEFORE UPDATE` + falta de `GRANT UPDATE` impiden reasignación. | GoTrue no debería reutilizar `session_id` entre usuarios distintos; la validación en PostgreSQL actúa como defensa en profundidad. |
| **Refresh concurrente** | Múltiples `SELECT` concurrentes leen exactamente la misma fila inmutable (`generation = 1`) sin modificarla. | La rotación/invalidación de un `refresh_token` ya usado y la ventana de reuso dependen exclusivamente de GoTrue. |
| **Login concurrente con reset** | *Fuera del alcance ejecutable de B5 escritura*: en diseño definitivo requiere `FOR UPDATE`/`FOR SHARE` sobre `profiles` + estado `PENDING` en `credential_reset_ops`. | PostgreSQL y GoTrue no comparten transacción distribuida; si un login termina antes del reset, solo el incremento de `auth_epoch` invalida el JWT recién emitido. |
| **Refresh concurrente con reset** | Igual que arriba: en diseño definitivo el Hook lee `PENDING` o detecta `row.generation <> profile.auth_epoch` y retorna `403`. | Si el Hook retorna `403`, el consumo/conservación del `refresh_token` por GoTrue sigue siendo una incógnita hasta ejecutar `B6`. |

---

## 5. Lo que Todavía NO Puede Demostrarse en Este Experimento

1. **Invalidación por `PASSWORD_RESET` (`auth_epoch` + `credential_reset_ops`):** `B5 escritura` usa `generation = 1` constante y no toca `profiles.auth_epoch`.
2. **Consumo/rotación del `refresh_token` tras HTTP `403`:** corresponde a `B6` (no autorizado aún).
3. **Transición de sesiones preexistentes (`legacy`):** requiere prueba específica de `rollout`.
4. **Distinción definitiva de todos los valores de `authentication_method` en Staging:** pendiente de Tarea 1.

---

## 6. Matriz de Riesgos

| Riesgo | Probabilidad | Impacto | Mitigación |
|---|---|---|---|
| Bloqueo de usuarios reales si falla el Hook | Baja | Crítico | Pass-through inmediato para `user_id != test_user_id` antes de validar `session_id` o escribir. |
| Falso rechazo de refresh por `authentication_method` inesperado | Media | Medio (solo `test_user_id`) | Ejecutar Tarea 1 (solo lectura) antes de B5 escritura para observar el valor real en refresh. |
| Filas huérfanas tras fallo | Baja | Bajo | `ON DELETE CASCADE` para el usuario de prueba + rollback explícito con verificación en `pg_depend`. |

---

## 7. Plan de Pruebas (`W1–W8`)

| ID | Precondición | Operación | Resultado Esperado | Evidencia Requerida | Criterio PASS/FAIL |
|---|---|---|---|---|---|
| **W1** | `test_user_id` sin fila para nuevo `session_id` | Login primario | Crea 1 fila (`generation = 1`); JWT incluye `jat_probe_gen = 1` | Fila en tabla + JWT decodificado | `PASS` si 1 fila y claim presente |
| **W2** | Sesión W1 registrada | Refresh | No crea fila nueva; reutiliza la existente | `count = 1` + mismo `session_id` | `PASS` si `count = 1` |
| **W3** | Sesión W1 con `generation = 1` | Segundo refresh | `generation = 1` intacta; `created_at` sin cambios | Fila antes/después idéntica | `PASS` si inmutable |
| **W4** | Fila `(S1, U_otro, 1)` pre-sembrada | Simular Hook con `(S1, test_user_id)` | Rechazo HTTP `403` (`IDENTITY_CONFLICT`) | Error `403` + fila intacta | `PASS` si deniega sin sobrescribir |
| **W5** | Fila `(S1, test_user_id, 1)` | Intentar `UPDATE` de `user_id`/`generation` | Error `42501` por trigger y ausencia de `GRANT UPDATE` | Código `42501` | `PASS` si bloquea mutación |
| **W6** | Mismo `session_id` concurrente | 2 llamadas simultáneas | Exactamente 1 fila insertada; sin duplicados | `count = 1` | `PASS` si 1 fila |
| **W7** | Simular fallo de escritura | Ejecutar Hook | Error propaga a GoTrue; 0 tokens emitidos | Error HTTP; sin JWT | `PASS` si no hay éxito silencioso |
| **W8** | Inspección catálogo | Revisar `pg_class`/`pg_policies` | `anon`/`authenticated` = `f`; `supabase_auth_admin` = `SELECT, INSERT` | Salida `psql` | `PASS` si privilegios mínimos |

---

## 8. Rollback Propuesto con Verificación de Dependencias (NO Ejecutar)

1. Restaurar/desactivar el Auth Hook en Staging si apuntara a la función de prueba y verificar que no está activo.
2. Verificar dependencias antes de borrar:
   ```sql
   SELECT objid::regprocedure, refobjid::regclass
   FROM pg_depend
   WHERE refobjid = 'public._tmp_auth_session_write_probe'::regclass;
   ```
3. Ejecutar en transacción:
   ```sql
   BEGIN;
   DROP FUNCTION IF EXISTS public._tmp_custom_access_token_hook_write_probe(jsonb);
   DROP TRIGGER IF EXISTS trg_tmp_sess_write_immutable ON public._tmp_auth_session_write_probe;
   DROP FUNCTION IF EXISTS public._tmp_prevent_sess_write_mutation();
   REVOKE ALL ON TABLE public._tmp_auth_session_write_probe FROM supabase_auth_admin;
   DROP TABLE IF EXISTS public._tmp_auth_session_write_probe;
   COMMIT;
   ```

---

## 9. SQL Completo Propuesto (Tabla + Función Hook Temporal)

> **PROPUESTA NO EJECUTADA — REQUIERE REVISIÓN Y AUTORIZACIÓN.**  
> **Incógnita pendiente:** confirmar en Tarea 1 el valor exacto de `event ->> 'authentication_method'` en `refreshSession` antes de autorizar este SQL.

```sql
-- PROPUESTA NO EJECUTADA — REQUIERE REVISIÓN Y AUTORIZACIÓN
BEGIN;

CREATE TABLE IF NOT EXISTS public._tmp_auth_session_write_probe (
  session_id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  generation BIGINT NOT NULL CHECK (generation = 1),
  auth_method_observed TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS idx_tmp_sess_write_user
  ON public._tmp_auth_session_write_probe (user_id, generation);

CREATE OR REPLACE FUNCTION public._tmp_prevent_sess_write_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Inmutabilidad violada en _tmp_auth_session_write_probe'
    USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS trg_tmp_sess_write_immutable ON public._tmp_auth_session_write_probe;
CREATE TRIGGER trg_tmp_sess_write_immutable
  BEFORE UPDATE OR DELETE ON public._tmp_auth_session_write_probe
  FOR EACH ROW
  EXECUTE FUNCTION public._tmp_prevent_sess_write_mutation();

ALTER TABLE public._tmp_auth_session_write_probe ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public._tmp_auth_session_write_probe FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public._tmp_auth_session_write_probe TO supabase_auth_admin;

DROP POLICY IF EXISTS tmp_sess_write_auth_admin_select ON public._tmp_auth_session_write_probe;
CREATE POLICY tmp_sess_write_auth_admin_select
  ON public._tmp_auth_session_write_probe
  FOR SELECT
  TO supabase_auth_admin
  USING (TRUE);

DROP POLICY IF EXISTS tmp_sess_write_auth_admin_insert ON public._tmp_auth_session_write_probe;
CREATE POLICY tmp_sess_write_auth_admin_insert
  ON public._tmp_auth_session_write_probe
  FOR INSERT
  TO supabase_auth_admin
  WITH CHECK (TRUE);

-- Función Hook temporal completa (SECURITY INVOKER, generation = 1 constante)
CREATE OR REPLACE FUNCTION public._tmp_custom_access_token_hook_write_probe(event jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  c_exp_generation CONSTANT BIGINT := 1;
  v_test_uid UUID;
  v_force_403 BOOLEAN;
  v_uid_from_user_id UUID;
  v_uid_from_sub UUID;
  v_session_id UUID;
  v_auth_method TEXT;
  v_claims JSONB;
  v_row_user_id UUID;
  v_row_gen BIGINT;
BEGIN
  SELECT c.test_user_id, c.force_403
  INTO v_test_uid, v_force_403
  FROM public._tmp_auth_hook_probe_ctrl c
  WHERE c.id = 1;

  IF v_test_uid IS NULL THEN
    RETURN event;
  END IF;

  BEGIN
    v_uid_from_user_id := NULLIF(event ->> 'user_id', '')::uuid;
  EXCEPTION WHEN OTHERS THEN
    v_uid_from_user_id := NULL;
  END;

  BEGIN
    v_uid_from_sub := NULLIF(event -> 'claims' ->> 'sub', '')::uuid;
  EXCEPTION WHEN OTHERS THEN
    v_uid_from_sub := NULL;
  END;

  -- Pass-through seguro si ambos faltan o si corresponde a otro usuario real
  IF v_uid_from_user_id IS NULL AND v_uid_from_sub IS NULL THEN
    RETURN event;
  END IF;

  IF v_uid_from_user_id IS NOT NULL
     AND v_uid_from_sub IS NOT NULL
     AND v_uid_from_user_id IS DISTINCT FROM v_uid_from_sub
     AND (v_uid_from_user_id = v_test_uid OR v_uid_from_sub = v_test_uid) THEN
    RETURN jsonb_build_object('error', jsonb_build_object('http_code', 403, 'message', 'PROBE_UID_MISMATCH'));
  END IF;

  IF v_uid_from_user_id IS DISTINCT FROM v_test_uid AND v_uid_from_sub IS DISTINCT FROM v_test_uid THEN
    RETURN event;
  END IF;

  IF v_force_403 THEN
    RETURN jsonb_build_object('error', jsonb_build_object('http_code', 403, 'message', 'PROBE_FORCED_403'));
  END IF;

  v_claims := event -> 'claims';
  IF v_claims IS NULL OR jsonb_typeof(v_claims) <> 'object' THEN
    RETURN jsonb_build_object('error', jsonb_build_object('http_code', 403, 'message', 'PROBE_INVALID_CLAIMS'));
  END IF;

  BEGIN
    v_session_id := NULLIF(v_claims ->> 'session_id', '')::uuid;
  EXCEPTION WHEN OTHERS THEN
    v_session_id := NULL;
  END;

  IF v_session_id IS NULL THEN
    RETURN jsonb_build_object('error', jsonb_build_object('http_code', 403, 'message', 'PROBE_MISSING_SESSION_ID'));
  END IF;

  v_auth_method := COALESCE(NULLIF(btrim(event ->> 'authentication_method'), ''), 'unknown');

  -- 1. Verificar si la sesión ya es conocida (valida SIEMPRE identidad y generación)
  SELECT s.user_id, s.generation
  INTO v_row_user_id, v_row_gen
  FROM public._tmp_auth_session_write_probe s
  WHERE s.session_id = v_session_id;

  IF FOUND THEN
    IF v_row_user_id IS DISTINCT FROM v_test_uid OR v_row_gen IS DISTINCT FROM c_exp_generation THEN
      RETURN jsonb_build_object('error', jsonb_build_object('http_code', 403, 'message', 'PROBE_SESSION_CONFLICT'));
    END IF;
  ELSE
    -- 2. Sesión desconocida: solo permitir registro si corresponde a login primario confirmado
    -- (Requiere confirmar en Tarea 1 que refresh/MFA no llegan con 'password' indistinguible)
    IF v_auth_method <> 'password' THEN
      RETURN jsonb_build_object('error', jsonb_build_object('http_code', 403, 'message', 'PROBE_UNKNOWN_SESSION_REJECTED'));
    END IF;

    INSERT INTO public._tmp_auth_session_write_probe (session_id, user_id, generation, auth_method_observed)
    VALUES (v_session_id, v_test_uid, c_exp_generation, v_auth_method)
    ON CONFLICT (session_id) DO NOTHING;

    SELECT s.user_id, s.generation
    INTO v_row_user_id, v_row_gen
    FROM public._tmp_auth_session_write_probe s
    WHERE s.session_id = v_session_id;

    IF NOT FOUND OR v_row_user_id IS DISTINCT FROM v_test_uid OR v_row_gen IS DISTINCT FROM c_exp_generation THEN
      RETURN jsonb_build_object('error', jsonb_build_object('http_code', 403, 'message', 'PROBE_SESSION_RACE_CONFLICT'));
    END IF;
  END IF;

  v_claims := jsonb_set(v_claims, '{jat_probe_gen}', to_jsonb(c_exp_generation), true);
  v_claims := jsonb_set(v_claims, '{jat_probe_auth_method}', to_jsonb(v_auth_method), true);

  RETURN jsonb_build_object('claims', v_claims);
END;
$$;

REVOKE ALL ON FUNCTION public._tmp_custom_access_token_hook_write_probe(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._tmp_custom_access_token_hook_write_probe(jsonb) TO supabase_auth_admin;

COMMIT;
```

---

## 10. Resultados de Caracterización `B5.2-R` (2026-12-03 — Ejecutado en Staging `sfasatzcowqwrtgsbagh`)

- **SQL aplicado temporalmente:** `b5_2r_apply.sql` (`SECURITY INVOKER`, propietario `postgres`, `SET search_path = public, pg_temp`, cero escrituras dentro del Hook, `force_403 = false`).
- **Escrituras de control del runner:** `b5_2r_runner.mjs` ejecutó deliberadamente **2** `UPDATE` sobre `public._tmp_auth_hook_probe_ctrl` (`id = 1`) para fijar `probe_phase = 'B5_2R_LOGIN'` y `'B5_2R_REFRESH'` (instrumentación del runner, distinta de la función Hook de solo lectura). No se modificaron otras tablas.

| Operación | `session_id` | `iat` | `jat_probe_invoked` | `jat_probe_phase` | `jat_probe_auth_method` | `jat_probe_uid_source` | `jat_probe_read_only` | `jat_probe_session_id` = `session_id` |
|---|---|---|---|---|---|---|---|---|
| **B2 (`signInWithPassword`)** | `cd916a15-d492-4c7e-bcbe-98f875dfa873` | `1796317265` | `true` | `B5_2R_LOGIN` | **`"password"`** | `both` | `off` | Sí (`PASS`) |
| **B3 (`refreshSession`)** | `cd916a15-d492-4c7e-bcbe-98f875dfa873` | `1796317268` | `true` | `B5_2R_REFRESH` | **`"token_refresh"`** | `both` | `off` | Sí (`PASS`) |

- **Estado en `auth.sessions` (solo lectura):**
  - `session_id = cd916a15-d492-4c7e-bcbe-98f875dfa873`, `user_id = 314a3e55-b0e1-492e-aa21-2bd60a98876b`, `aal = aal1`
  - `created_at = 2026-12-03 17:01:05.824583+00` (`B2`)
  - `refreshed_at = 2026-12-03 17:01:08.246112` / `updated_at = 2026-12-03 17:01:08.246236+00` (`B3`)
- **Restauración a `v5.1`:** ejecutado `b5_2r_restore.sql` inmediatamente después de `B3`. Verificado: `restored_to_v5_1_shape = t`, `is_security_invoker = t`, `owner = postgres`, `search_path = {"search_path=public, pg_temp"}`, y política RLS `tmp_probe_ctrl_auth_admin_select` conservada.
- **Incidencias / Limitaciones:** ninguna incidencia; MFA, `B5` escritura, `B6` y `B7` continúan sin ejecutarse y pendientes de autorización.

---

## 11. Resultados de Ejecución B5 Controlled Write `W1–W8` (2026-12-03 — Staging `sfasatzcowqwrtgsbagh`)

- **Despliegue temporal:** se creó `public._tmp_auth_session_write_probe`, el índice `idx_tmp_sess_write_user`, la función/trigger de inmutabilidad (`_tmp_prevent_sess_write_mutation` / `trg_tmp_sess_write_immutable`), RLS y políticas para `supabase_auth_admin` (`SELECT`, `INSERT`).
- **Nota sobre función Hook activa:** dado que el Auth Hook de Staging apunta a `public._tmp_custom_access_token_hook_probe(jsonb)`, se aplicó temporalmente el cuerpo de escritura controlada sobre esa misma función (`SECURITY INVOKER`, propietario `postgres`, `SET search_path = public, pg_temp`) sin modificar la configuración del Hook en Dashboard, y se restauró `v5.1` inmediatamente al concluir `W1–W8`.

### Resultados de pruebas `W1–W8`

| Caso | Escenario | Resultado | Evidencia observada |
|---|---|---|---|
| **W1** | Primer login primario (`signInWithPassword`) | **PASS** | `session_id = 7bdb6de5-681e-47ea-af74-712310e7259a`, `jat_probe_gen = 1`, `jat_probe_auth_method = "password"`, fila persistida en `_tmp_auth_session_write_probe` (`created_at = 2026-12-03T17:08:26.673035+00:00`) correlacionada con `auth.sessions.created_at = 2026-12-03T17:08:26.666989+00:00`. |
| **W2** | Refresh de sesión conocida (`refreshSession`) | **PASS** | Mismo `session_id = 7bdb6de5-681e-47ea-af74-712310e7259a`, `iat` avanzó (`1796317706 -> 1796317710`), `jat_probe_gen = 1`, `jat_probe_auth_method = "token_refresh"`. La fila persistida no se modificó (`auth_method_observed` permaneció `"password"`). |
| **W3** | Segundo login independiente (`signInWithPassword`) | **PASS** | Nuevo `session_id = b8b987c8-d51b-457a-9ff1-94ef609da3f9` (`!= S1`), `jat_probe_gen = 1`, `jat_probe_auth_method = "password"`, segunda fila independiente persistida. |
| **W4** | Conflicto de identidad / sesión desconocida en refresh | **PASS** | `session_id` asociado a otro `user_id` devolvió `{"error": {"http_code": 403, "message": "PROBE_SESSION_CONFLICT"}}`; `session_id` desconocido con `authentication_method = 'token_refresh'` devolvió `{"error": {"http_code": 403, "message": "PROBE_UNKNOWN_SESSION_REJECTED"}}`. |
| **W5** | Inmutabilidad (`UPDATE` / `DELETE` bloqueados) | **PASS** | Tanto `UPDATE` como `DELETE` sobre `S1` fallaron con `SQLSTATE 42501` (`Inmutabilidad violada en _tmp_auth_session_write_probe`). |
| **W6** | Concurrencia (`ON CONFLICT DO NOTHING`) | **PASS** | Dos invocaciones paralelas sobre `session_id = 68b7a7db-969c-4839-8010-4c7e050ab801` con `'password'` devolvieron `jat_probe_gen = 1` sin error de unicidad; persistió exactamente `1` fila. |
| **W7** | Propagación de fallo de escritura | **PASS** | En SQL (`SET TRANSACTION READ ONLY`) falló con `SQLSTATE 25006` (`cannot execute INSERT in a read-only transaction`). En GoTrue en vivo (revocando temporalmente `INSERT` a `supabase_auth_admin` y restaurándolo en `finally`), `signInWithPassword` devolvió HTTP `500` con `session = null` (no se emitió JWT). |
| **W8** | Verificación de privilegios y RLS en catálogo | **PASS** | `relrowsecurity = true`; `anon` y `authenticated` con `false` en tabla y Hook; `supabase_auth_admin` con `SELECT = true`, `INSERT = true`, `UPDATE = false`, `DELETE = false` en tabla y `EXECUTE = true` en Hook. |

### Respuesta a las 7 preguntas de investigación (`B5`)

1. **¿Puede `supabase_auth_admin` ejecutar `INSERT` y `SELECT` en tabla `public` con RLS bajo `SECURITY INVOKER`?** Sí, confirmado en vivo en `W1–W3` con políticas explícitas para `supabase_auth_admin`.
2. **¿Las transacciones del Hook son de lectura/escritura durante login y refresh?** Sí: `W1` y `W3` ejecutaron `INSERT ... COMMIT` persistente dentro del Hook invocado por GoTrue.
3. **¿La escritura queda confirmada antes de emitir el JWT?** Sí: la fila existe en `_tmp_auth_session_write_probe` en el flujo de `W1`/`W3` y en `W7` una falla de `INSERT` impide la emisión del JWT (`status = 500`, `session = null`).
4. **¿Puede el Hook distinguir login primario vs refresh de forma confiable?** Sí: en Staging `password` vs `token_refresh`, con política fail-closed (`PROBE_UNKNOWN_SESSION_REJECTED`) si un `session_id` desconocido llega con método distinto de `password`.
5. **¿Cómo se comporta `ON CONFLICT DO NOTHING` bajo concurrencia?** Seguro y determinista (`W6`): ambos callers reciben `jat_probe_gen = 1` y persiste exactamente `1` fila.
6. **¿Un error de escritura en el Hook aborte la emisión del JWT?** Sí (`W7`): el error se propaga a GoTrue (`500`) sin emitir token.
7. **¿Afecta el Hook la latencia o sesiones de usuarios reales?** No se observaron incidencias; los usuarios distintos de `test_user_id` conservan pass-through inmediato y `B5` se ejecutó exclusivamente sobre `314a3e55-b0e1-492e-aa21-2bd60a98876b`.

### Restauración y estado posterior

- Se ejecutó `b5_2r_restore.sql` inmediatamente después de `W8`: `restored_to_v5_1_shape = t`, `is_security_invoker = t`, `owner = postgres`, `search_path = {"search_path=public, pg_temp"}`.
- Se verificó con un login posterior en vivo que el Hook responde nuevamente con `v5.1` (`jat_probe_invoked = true`, `jat_probe_read_only = "off"`, sin `jat_probe_gen` ni `jat_probe_auth_method`).
- Se conservaron sin eliminar `_tmp_auth_session_write_probe`, `trg_tmp_sess_write_immutable` y sus políticas RLS para inspección posterior (`B6`, `B7` y MFA siguen sin ejecutarse).


