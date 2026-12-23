# FASE 07F — FINAL SQL INTEGRITY REVIEW

**Fecha:** `2026-12-23`  
**Rama:** `staging` · **HEAD base:** `27709052e7501210b2ff426b95678be493577cc1`  
**Modo:** **`READ-ONLY`** *(sin modificaciones de archivos, migraciones, Staging ni Producción)*  
**Dictamen Final:** **`PASS WITH OBSERVATIONS`** *(0 Críticos · 0 Altos · 0 Medios · 1 Bajo en rollback de `20261223000002`)*

---

## 1. Condiciones Temporales de `token_valid_after` (`PASS`)

Contexto evaluado en `register_device_token_atomic()`:
`COALESCE(p.token_valid_after, '-infinity'::timestamptz) < v_existing_last_seen`

| Condición | Evaluación SQL | Interpretación | Efecto sobre Anti-Hijacking |
| :--- | :---: | :--- | :--- |
| `token_valid_after < last_seen_at` | **`TRUE`** | Token registrado/renovado **después** del último logout global | Propietario **VIGENTE** → protegido (`42501` sin takeover válido) |
| `token_valid_after = last_seen_at` | **`FALSE`** | Logout ocurrido en el mismo instante que `last_seen_at` | Propietario **OBSOLETO** → elimina ventana sub-segundo |
| `token_valid_after > last_seen_at` | **`FALSE`** | Logout global posterior al último `last_seen_at` | Propietario **OBSOLETO** → reclamable (`STALE_OWNER_RECLAIMED`) |
| `token_valid_after IS NULL` | **`TRUE`** (`'-infinity' < last_seen_at`) | Cuenta sin cutoff de logout global previo | Propietario **VIGENTE** → protegido (`42501`) |

---

## 2. Tabla de Verdad: Propietario Vigente vs Obsoleto (`PASS`)

Un propietario previo (`v_existing_profile_id`) solo se considera **VIGENTE** (`v_owner_is_valid = TRUE`) si cumple **todas** las condiciones simultáneamente:

| `profiles.is_active` | `profiles.role` | `drivers.status` | `token_valid_after < last_seen_at` | Resultado | Comportamiento |
| :---: | :---: | :---: | :---: | :---: | :--- |
| `TRUE` | `'DRIVER'` | `<> 'baja'` | `TRUE` | **VIGENTE** | Bloqueado con `42501` salvo `p_takeover=TRUE` con `installation_id` coincidente |
| `FALSE` | cualquiera | cualquiera | cualquiera | **OBSOLETO** | Reclamable (`STALE_OWNER_RECLAIMED`) |
| `TRUE` | `<> 'DRIVER'` (o `NULL`) | cualquiera | cualquiera | **OBSOLETO** | Reclamable |
| `TRUE` | `'DRIVER'` | `'baja'` o sin fila | cualquiera | **OBSOLETO** | Reclamable (`JOIN public.drivers` fail-closed) |
| `TRUE` | `'DRIVER'` | `<> 'baja'` | `FALSE` | **OBSOLETO** | Reclamable |

---

## 3. Anti-Hijacking (`PASS`)

- Exige `auth.uid() IS NOT NULL`, `auth.role() <> 'service_role'`, `is_active_account() IS TRUE`, `profiles.role = 'DRIVER'` y `drivers.status <> 'baja'`.
- Si `v_owner_is_valid = TRUE` y `p_takeover IS NOT TRUE`: rechaza con `42501` (`TOKEN_OWNED_BY_OTHER_ACTIVE_USER`).
- Si `p_takeover = TRUE`: exige `p_installation_id IS NOT NULL` y rechaza con `42501` (`INSTALLATION_MISMATCH`) si `existing.installation_id` existe y difiere de `p_installation_id`.

---

## 4. Concurrencia y Deadlocks (`PASS`)

- **Orden de bloqueo consistente:**
  - `register_global_logout_atomic()`: bloquea `public.profiles` (`FOR UPDATE`) → inserta `auth_logout_operations` → actualiza `public.user_device_tokens`.
  - `register_device_token_atomic()`: lee `public.profiles` / `public.drivers` (sin `FOR UPDATE`) → bloquea `public.user_device_tokens` (`FOR UPDATE` sobre `fcm_token`) → `INSERT ... ON CONFLICT (fcm_token) DO UPDATE`.
- No existe ciclo de locks (`profiles` ↔ `user_device_tokens`), evitando deadlocks.
- `UNIQUE(fcm_token)` impide que dos cuentas mantengan `is_active = TRUE` simultáneamente sobre el mismo token.
- Reintento idempotente de `register_global_logout_atomic` retorna inmediatamente sin modificar `user_device_tokens` registrados tras un nuevo login.

---

## 5. Auditoría de Rollback (`PASS WITH OBSERVATIONS` — 1 Bajo)

- `20261222000001_f05_a_global_logout_session_cutoff_rollback.sql`: revierte solo FASE 05 sin borrar `user_device_tokens` ni auditoría.
- `20261223000001_f07f_fcm_device_token_lifecycle_rollback.sql`: revierte columnas, índice y firma 3-args de `register_device_token_atomic` y 1-arg de `deactivate_device_token_atomic` sin eliminar auditoría.
- **Hallazgo Bajo (`RB-01`):** `20261223000002_f07f_security_remediation_rollback.sql` restaura `register_global_logout_atomic()` al estado de FASE 05, pero no restaura explícitamente `register_device_token_atomic()` a la versión previa `20261223000001` (solo relevante si se revirtiera `20261223000002` aisladamente sin revertir `20261223000001`).

---

## 6. Comparación Local vs Supabase Staging (`READ-ONLY` — `PASS`)

Verificado en `sfasatzcowqwrtgsbagh` mediante `BEGIN READ ONLY; ... ROLLBACK;`:
- **Migraciones registradas:** `20261222000001`, `20261223000001`, `20261223000002` presentes.
- **Funciones (`pg_proc`):** las 5 funciones (`register_device_token_atomic`, `register_global_logout_atomic`, `deactivate_device_token_atomic`, `is_session_valid_for_cutoff`, `is_active_account`) coinciden en firma, `prosecdef = t`, `search_path=public, pg_temp` y `proacl` (`PUBLIC`/`anon` revocados; `authenticated` en RPCs cliente; `service_role` en logout/cutoff).
- **Constraints / Índices / RLS en `user_device_tokens`:** `UNIQUE (fcm_token)`, `idx_user_device_tokens_profile_active`, `idx_user_device_tokens_profile_install_active` y política `user_device_tokens_select_own` (`profile_id = auth.uid() AND is_active_account() IS TRUE`) verificados.

---

## 7. Hallazgos y Severidad

| ID | Hallazgo | Severidad | Impacto en Staging / Publicación |
| :--- | :--- | :---: | :--- |
| **RB-01** | `20261223000002_f07f_security_remediation_rollback.sql` no restaura `register_device_token_atomic()` a la versión `20261223000001` si se revierte aisladamente. | **Bajo** | Ninguno en operación normal ni en publicación a Staging; solo aplica ante rollback parcial de `20261223000002` sin `20261223000001`. |

- **Dictamen Final:** **`PASS WITH OBSERVATIONS`** — Las garantías de FASE 05 y FASE 07F están verificadas en Staging y listas para autorizar publicación en Staging Preview.
