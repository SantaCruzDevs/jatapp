# FASE 07F — DECISIÓN DE LIMPIEZA CONTROLADA DE TOKEN FCM EN STAGING

**Fecha:** `2026-12-23`  
**Supabase Staging:** `sfasatzcowqwrtgsbagh` · **Estado:** **`EXECUTED — PASS`**

---

## 1. Origen y Evidencia del Token Residual

- **Registro modificado exclusivamente:** `public.user_device_tokens` (`id = 68847f9a-...-f02d`, `profile_id = 236ab573-...-7e5e`).
- **Origen:** Creado el `2026-12-22 17:07:48+00` y actualizado el `17:08:09+00` durante el E2E interactivo de **FASE 07B Bloque 4** en el emulador `emulator-5554`.
- **Por qué permaneció activo:** Durante la limpieza de FASE 07B Bloque 4 se eliminaron su fila en `public.drivers` y sus `auth.sessions`, mientras `profiles` permaneció retenido por la FK `ON DELETE RESTRICT` de `user_lifecycle_audit_log`. Al no haberse desactivado `user_device_tokens`, el registro quedó huérfano con `is_active = true` y provocó el HTTP `403` (`42501`) detectado en FASE 07E.
- **Precondiciones verificadas antes de modificar:** Mismo `profile_id`, `is_active = true`, `updated_at = 2026-12-22 17:08:09.776204+00`, `drivers = 0`, `auth.sessions = 0`.

---

## 2. Justificación Técnica de la Operación

- **Por qué desactivar y no eliminar:** Conservar la fila inactiva (`is_active = false`, `revoked_at`, `revocation_reason = 'QA_SYNTHETIC_CLEANUP'`) preserva la trazabilidad histórica sin alterar `profiles`, `drivers`, `auth.users`, `auth.sessions` ni `user_lifecycle_audit_log`.
- **Por qué no se ejecutó logout global:** `deactivate_device_token_atomic` requiere JWT activo (`auth.uid()`) y el perfil `236ab573-...-7e5e` tiene `0` sesiones y no posee fila en `drivers`; ejecutar logout global habría sido innecesario e inadecuado frente a un `UPDATE` transaccional acotado exactamente a `(id, profile_id, is_active = TRUE)`.

---

## 3. Resultado Antes y Después

| Indicador (`public.user_device_tokens`) | Antes | Después |
| :--- | :---: | :---: |
| **Tokens totales** | `2` | `2` |
| **Tokens activos** | `1` | **`0`** |
| **Tokens inactivos** | `1` | **`2`** |

- **`68847f9a-...-f02d`:** `is_active = false`, `revoked_at` establecido, `revocation_reason = 'QA_SYNTHETIC_CLEANUP'`.
- **`210535ea-...-82f8` (`Moto 2`):** Sin cambios. **Cero cuentas legítimas afectadas.**
