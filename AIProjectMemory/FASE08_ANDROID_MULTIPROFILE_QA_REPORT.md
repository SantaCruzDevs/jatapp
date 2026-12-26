# FASE 08 — REPORTE DE QA FUNCIONAL ANDROID MULTIPERFIL
## Validación de Bloques 2 y 3 antes del Bloque 4

**Fecha:** 2026-12-25  
**Rama:** `staging` (`07c1448869a23fa837bb4fb9b1a2e14d98310161`)  
**Entorno:** Supabase Staging (`sfasatzcowqwrtgsbagh`) + Vercel Preview (`https://staging.motojat.santacruzdevs.com`, `dpl_EQ76fAtMfphr8pzQz5RNSwqP4YUe`)  
**Dispositivo:** Android Emulator `emulator-5554` (`sdk_gphone64_x86_64`, API 37)  
**Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo`:** **NO TOCADOS / INTACTOS**  
**Dictamen final:** **`FAIL`** *(Regresión `0` en `DRIVER`; todos los contratos remotos del BFF Staging `PASS`; fallo en `SupabaseAuthGateway` en Android al autenticar `CLIENT_USER`)*

---

## 1. Resumen Ejecutivo

La ejecución controlada en `emulator-5554` con actores sintéticos en **Supabase Staging** confirmó:
1. **`DRIVER` intacto (`QA-01`, `QA-02`, `QA-07` `DRIVER`: `PASS`):** El APK Debug Staging inicia correctamente, conecta Realtime (`En vivo`), autentica `DRIVER` (`Móvil #99`) y ejecuta logout retornando a `LoginScreen`.
2. **Backend remoto Staging (`Bloque 2`) 100% operativo (`PASS`):** Las llamadas HTTP reales a `https://staging.motojat.santacruzdevs.com` confirmaron `403` para `DRIVER`, `200` para `PRIMARY_ADMIN`, `200` para `REQUESTER`, `403` para `must_change_password = true`, `200` para `POST /api/auth/accept-invitation`, `200` para `POST /api/auth/logout` y `401` posterior al logout global (FASE 05).
3. **Defecto bloqueante detectado en Android (`QA-03`: `FAIL`):** Al iniciar sesión en `emulator-5554` con `CLIENT_USER` (`PRIMARY_ADMIN`), `SupabaseAuthGateway._validateActiveDriverAccountInternal` lanza `_CorporateRoleDetected`, pero esa clase interna **no implementa `AppException`** y no tiene un `on _CorporateRoleDetected { rethrow; }` antes del `catch (e) { if (e is AppException) rethrow; throw ErrorMapper.map(e); }`, por lo que convierte la bifurcación corporativa en `UnknownAppException` (*"Ocurrió un error inesperado al comunicarse con MotoJAT"*). Por esta causa, `QA-03` falla en la app Android y bloquea la ejecución en UI de `QA-04`..`QA-08` para `CLIENT_USER`.

---

## 2. Identificación del APK y Actores Sintéticos

- **APK:** `apps/jat-driver/build/app/outputs/flutter-apk/app-debug.apk`
- **SHA-256 verificado:** `EC354BD5151215162409839A79D4C2494D649E9443964C2B10A61CA2B2C78D85`
- **Recursos sintéticos creados temporalmente en `sfasatzcowqwrtgsbagh` (sin contraseñas ni tokens en este reporte):**
  - Empresa sintética: `6e973e02-2685-4f89-a485-9a30e1be3378` (`QA F08 Android Corp f08qa_854479`)
  - Actor `DRIVER`: `84f5afc9-3e85-451f-a31a-e59db991b7df` (`qa_f08_drv_f08qa_854479@motojat.test`, `drivers.id = 57e7f50f-7e7f-4ecb-8f8f-6a483ace6023`, `Móvil #99`)
  - Actor `PRIMARY_ADMIN`: `e7835dd2-68e3-4b17-a1b8-ee4742249d02` (`qa_f08_adm_f08qa_854479@motojat.test`)
  - Actor `REQUESTER`: `64a924b1-2a45-4e17-aa66-4a09ce8cd4c7` (`qa_f08_req_f08qa_854479@motojat.test`)
  - Actor `must_change_password = true`: `c7596dcb-76c9-4d8c-a688-af59b1482d32` (`qa_f08_pwd_f08qa_854479@motojat.test`)
  - Actor invitado + Invitación: `dfdb3d97-9677-4011-a04d-29082f47afb9` (`qa_f08_inv_f08qa_854479@motojat.test`, `company_invitations.id = 6609ffc2-5fab-4f67-9356-dafd4fb568f4`)

---

## 3. Matriz Completa QA-01 a QA-08

| ID | Prueba | Estado | Evidencia (UI `emulator-5554` + HTTP BFF remoto Staging) |
|---|---|---|---|
| **QA-01** | Instalación y arranque | **`PASS`** | APK instalado (`Success`), `FirebaseApp initialization successful`, `LoginScreen` con `AMBIENTE: STAGING`, `pm get-app-links` -> `staging.motojat.santacruzdevs.com: verified`. |
| **QA-02** | Autenticación `DRIVER` | **`PASS`** | Login `qa_f08_drv_...` en `emulator-5554` -> `DriverHomeScreen` (`#99`, `QA F08 DRIVER`, `NO DISPONIBLE`, `STAGING`, `En vivo`). BFF `/api/company/context` -> `403`. |
| **QA-03** | Autenticación `CLIENT_USER` (`PRIMARY_ADMIN` / `REQUESTER`) | **`FAIL` (UI) / `PASS` (BFF)** | En `emulator-5554`, `PRIMARY_ADMIN` muestra *"Ocurrió un error inesperado al comunicarse con MotoJAT"* por bug `_CorporateRoleDetected` en `SupabaseAuthGateway`. En BFF remoto `https://staging.motojat.santacruzdevs.com`: `PRIMARY_ADMIN` -> `200`, `REQUESTER` -> `200`. |
| **QA-04** | Restauración de sesión | **`BLOCKED`** | Bloqueado en UI corporativa por el fallo de **QA-03** (`CLIENT_USER` no completa login en el APK actual). |
| **QA-05** | Cambio obligatorio de contraseña | **`BLOCKED` (UI) / `PASS` (BFF)** | Bloqueado en UI por **QA-03**. En BFF remoto: `GET /api/company/context` con `must_change_password = true` responde `403`. |
| **QA-06** | Aceptación de invitación (App Link + Bearer) | **`BLOCKED` (UI) / `PASS` (BFF)** | App Link OS `verified` confirmado (`QA-01`); flujo UI bloqueado por **QA-03**. En BFF remoto: `POST /api/auth/accept-invitation` (Bearer) -> `200`, seguido de `GET /api/company/context` -> `200`. |
| **QA-07** | Logout global FASE 05 | **`PASS` (`DRIVER` UI + BFF)** | Logout `DRIVER` en `emulator-5554` vuelve a `LoginScreen`. En BFF remoto para `CLIENT_USER`: `POST /api/auth/logout` -> `200` y `GET /api/company/context` posterior -> `401`. |
| **QA-08** | Aislamiento de perfiles | **`PASS` (BFF) / `BLOCKED` (UI `CLIENT_USER`)** | En BFF remoto: `DRIVER` -> `403` en `/api/company/context`; `PRIMARY_ADMIN` y `REQUESTER` -> `200` con su rol exacto. |

---

## 4. Causa Raíz del Defecto Encontrado (`F08-QA-01`)

- **Archivo:** `apps/jat-driver/lib/features/auth/data/supabase_auth_gateway.dart` (método `_validateActiveDriverAccountInternal`, bloque `try { ... } catch (e)`).
- **Causa:** `_CorporateRoleDetected` es una clase privada que implementa `Exception`, pero **no** `AppException`. Al lanzarse dentro de `_validateActiveDriverAccountInternal`, el `catch (e)` verifica `if (e is AppException) rethrow;` y al no cumplirse lo envuelve en `ErrorMapper.map(e)`.
- **Por qué no falló en unit tests:** Los tests usaron `_FakeAuthGateway` en lugar de instanciar `SupabaseAuthGateway` directamente.
- **Corrección requerida (antes de Bloque 4):** Agregar `on _CorporateRoleDetected { rethrow; }` en `_validateActiveDriverAccountInternal` (sin modificar código en esta sesión QA) y añadir una prueba unitaria directa sobre `SupabaseAuthGateway` + recompilar APK Debug Staging y repetir QA-03..QA-08.

---

## 5. Resultado de Limpieza Controlada (`CONFIRMADO`)

Se eliminaron exclusivamente los recursos sintéticos creados (`company_invitations`, `company_users`, `customers`, `company_tax_mode_history`, `companies`, `drivers`, los 5 usuarios en `auth.users`, archivos temporales en `scratch/` y datos de app en `emulator-5554`):

- `users_count = 42` *(baseline inicial: `42`)*
- `profiles_count = 42` *(baseline inicial: `42`)*
- `drivers_count = 21` *(baseline inicial: `21`)*
- `companies_count = 3` *(baseline inicial: `3`)*
- `invitations_count = 0` *(baseline inicial: `0`)*

**Confirmación:** Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo` permanecieron intactos.

---

## 6. Siguiente Paso Recomendado

Solicitar autorización expresa para corregir el `rethrow` de `_CorporateRoleDetected` en `supabase_auth_gateway.dart`, agregar test unitario directo sobre `SupabaseAuthGateway`, recompilar el APK Debug Staging y repetir **QA-03 a QA-08** en `emulator-5554` antes de iniciar el Bloque 4.
