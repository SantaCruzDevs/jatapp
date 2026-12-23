# FASE 07F — VERIFICACIÓN FINAL DEL TOKEN FCM ACTIVO EN STAGING

**Fecha:** `2026-12-23`  
**Supabase Staging:** `sfasatzcowqwrtgsbagh` · **Modo:** **`READ-ONLY`** *(sin escrituras ni mutaciones)*  
**Dictamen:** **`FAIL`** *(el único token FCM activo en Staging es un registro residual/huérfano de la prueba sintética FASE 07B Bloque 4; sin conductor ni sesiones)*

---

## 1. Conteo y Resumen de `public.user_device_tokens`

- **`total_tokens`:** `2`
- **`active_tokens`:** `1`
- **`inactive_tokens`:** `1` (`210535ea-...-82f8`, perteneciente a `29cfee42-...-e450` / `Moto 2`, `Móvil #2`, desactivado correctamente el `2026-12-22 13:28:52+00`)

---

## 2. Inspección del Único Token Activo (`68847f9a-...-f02d`)

| Campo / Atributo | Valor Observado (`READ-ONLY`) | Interpretación |
| :--- | :--- | :--- |
| **Token Row ID (enmascarado)** | `68847f9a-...-f02d` | Registro activo único (`is_active = true`) |
| **Propietario (`profile_id` enmascarado)** | `236ab573-...-7e5e` | Cuenta sintética de **FASE 07B Bloque 4** (emulador `emulator-5554`) |
| **`platform` / `installation_id` / `device_id`** | `android` / `NULL` / `NULL` | Creado antes de FASE 07F (`2026-12-22 17:07:48+00`) |
| **`last_seen_at` / `updated_at`** | `2026-12-22 17:08:09.776204+00` | Último registro tras re-login E2E de Bloque 4 |
| **`revoked_at` / `revocation_reason`** | `NULL` / `NULL` | No fue desactivado al limpiar FASE 07B Bloque 4 |
| **`profiles.is_active` / `role`** | `true` / `DRIVER` | Perfil retenido únicamente por FK de auditoría inmutable |
| **`profiles.token_valid_after`** | `2026-12-22 17:08:01+00` | Anterior a `last_seen_at` (`17:08:09`) por el re-login E2E |
| **Fila en `public.drivers`** | **`NO EXISTE`** (`NULL`) | Conductor sintético eliminado en limpieza FASE 07B Bloque 4 |
| **Sesiones en `auth.sessions`** | **`0`** | Sin sesiones activas |

---

## 3. Clasificación y Relación con Pruebas Anteriores

- **Clasificación:** **Cuenta sintética residual no operativa** (FASE 07B Bloque 4, `emulator-5554`).
- **Relación con FASE 07E y FASE 07F:** Este registro `68847f9a-...-f02d` es exactamente el token huérfano que provocó el HTTP `403` (`42501`) en FASE 07E. Gracias a FASE 07F (`register_device_token_atomic()`), ya es reclamable automáticamente (`STALE_OWNER_RECLAIMED` porque `has_driver_row = false`), pero **no es un token operativo legítimo**.

---

## 4. Acción Recomendada y Preparación de Publicación

- **Acción recomendada (`EXECUTED` bajo autorización):**
  Desactivada exclusivamente `68847f9a-...-f02d` (`236ab573-...-7e5e`) con `revocation_reason = 'QA_SYNTHETIC_CLEANUP'` (ver [FASE07F_STAGING_TOKEN_CLEANUP_DECISION.md](FASE07F_STAGING_TOKEN_CLEANUP_DECISION.md)): `total_tokens = 2`, **`active_tokens = 0`**, `inactive_tokens = 2`.
- **¿FASE 07F está lista para commits selectivos y push a `origin/staging`?**
  - **Código, migraciones, rollbacks, tests y documentación en Git:** **SÍ, LISTA** (`PASS`).
  - **Higiene de datos en Staging:** **Requiere autorización** para limpiar el token residual `68847f9a-...-f02d` si se desea iniciar el próximo QA con `active_tokens = 0`.
