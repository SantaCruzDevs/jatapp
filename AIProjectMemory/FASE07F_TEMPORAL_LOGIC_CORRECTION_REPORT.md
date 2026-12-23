# FASE 07F — VERIFICACIÓN DE INTEGRIDAD TEMPORAL EN FCM TOKEN LIFECYCLE

**Fecha:** `2026-12-23`  
**Rama:** `staging` · **HEAD:** `27709052e7501210b2ff426b95678be493577cc1` *(sin commits, push ni deployments)*  
**Dictamen Final:** **`PASS`** *(No se confirmó defecto; la lógica temporal ya era correcta y quedó demostrada empíricamente 9/9 en Staging)*  
**Producción (`kttrzfwgccsukwkgogox`), Vercel, Firebase y `apps/jat-demo`:** INTACTOS

---

## 1. Diagnóstico y Evidencia (No Se Confirmó Defecto)

La inspección completa de `public.register_device_token_atomic()` en [20261223000002_f07f_security_remediation.sql](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-app/supabase/migrations/20261223000002_f07f_security_remediation.sql) y en vivo en Supabase Staging (`sfasatzcowqwrtgsbagh`) confirmó que **no existe inversión lógica**:

- La expresión `COALESCE(p.token_valid_after, '-infinity'::timestamptz) < v_existing_last_seen` forma parte del `SELECT EXISTS (...) INTO v_owner_is_valid`, cuyo resultado booleano asigna **`v_owner_is_valid`** (si el propietario previo sigue **vigente**), **no** `v_reclaimed_stale`.
- Cuando `v_owner_is_valid IS TRUE`:
  - `p_takeover IS NOT TRUE` → rechaza con `42501` (`TOKEN_OWNED_BY_OTHER_ACTIVE_USER`).
  - `p_takeover IS TRUE` con `installation_id` distinta → rechaza con `42501` (`INSTALLATION_MISMATCH`).
  - `p_takeover IS TRUE` con `installation_id` coincidente → `v_explicit_takeover := TRUE`.
- Cuando `v_owner_is_valid IS NOT TRUE` (es `FALSE`):
  - Entra al `ELSE` → **`v_reclaimed_stale := TRUE`** (`STALE_OWNER_RECLAIMED`).
- Además, `profiles.token_valid_after` posee restricción `NOT NULL DEFAULT '-infinity'::timestamptz`, y el `COALESCE(..., '-infinity')` cubre ambos casos (`'-infinity'` y `NULL`).

---

## 2. Migración / Rollback

- **No fue necesaria una nueva migración correctiva** (ni modificar `20261223000001` o `20261223000002`), ya que la definición actual cumple íntegramente los 4 escenarios temporales y el mecanismo anti-hijacking.
- **Comparación Local vs Staging:** `pg_get_functiondef('public.register_device_token_atomic(text,text,text,text,boolean)'::regprocedure)` en `sfasatzcowqwrtgsbagh` coincide 1:1 con [20261223000002_f07f_security_remediation.sql](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-app/supabase/migrations/20261223000002_f07f_security_remediation.sql).

---

## 3. Resultados de Pruebas Empíricas en Staging (`9/9 PASS` + Regresión)

Ejecutado directamente contra `register_device_token_atomic()` en Supabase Staging (`sfasatzcowqwrtgsbagh`) con actores sintéticos (`owner` y `claimer` con JWT reales) y limpieza automática verificada:

| # | Escenario | Resultado Esperado | Resultado Real | Estado |
| :-: | :--- | :--- | :--- | :---: |
| 1 | `token_valid_after < last_seen_at` | Rechazar `42501` | `42501` (`otro usuario activo`) | **`PASS`** |
| 2 | `token_valid_after = last_seen_at` | Permitir reclamación | `reclaimed_stale: true` | **`PASS`** |
| 3 | `token_valid_after > last_seen_at` | Permitir reclamación | `reclaimed_stale: true` | **`PASS`** |
| 4 | `token_valid_after = '-infinity'` *(schema `NOT NULL`, eq. `NULL`)* | Rechazar `42501` | `42501` (`otro usuario activo`) | **`PASS`** |
| 5 | Perfil inactivo (`is_active = false`) | Reclamar obsoleto | `reclaimed_stale: true` | **`PASS`** |
| 6 | Rol distinto de `DRIVER` (`OPERATOR`) | Reclamar obsoleto | `reclaimed_stale: true` | **`PASS`** |
| 7 | Driver con estado `baja` | Reclamar obsoleto | `reclaimed_stale: true` | **`PASS`** |
| 8 | Takeover con instalación diferente | Rechazar `42501` | `42501` (`instalación no coincide`) | **`PASS`** |
| 9 | Takeover con instalación coincidente | Permitir takeover | `explicit_takeover: true` | **`PASS`** |

- **Regresión previa vigente:** `24/24` remediación FASE 07F (`f07f_remediation_suite.mjs`), `13/13` FASE 07F base (`f07f_staging_suite.mjs`), `88/88` `flutter test`, `tsc`/`lint`/`next build` (`45/45`) `PASS`.
- **Impacto sobre Global Logout y Dispatcher:** Sin impacto; `register_global_logout_atomic()` y `fcm-dispatcher.ts` conservan sus garantías intactas.
- **Limpieza:** `0` registros sintéticos residuales en Staging.

---

## 4. Observaciones Pendientes

- Se mantiene la observación menor `RB-01` de `FASE07F_FINAL_SQL_INTEGRITY_REVIEW.md` sobre el rollback aislado de `20261223000002`, y los cambios locales de FASE 07D/07F siguen pendientes de autorización de commit/push para actualizar Vercel Preview.
