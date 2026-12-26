# FASE 08 — REPORTE DE REMEDIACIÓN F08-QA-01 Y REPETICIÓN DE QA EN STAGING

**Fecha:** 2026-12-25  
**Rama:** `staging` (corrección local en `apps/jat-driver` sin commit, push ni deploy todavía)  
**Entorno:** Supabase Staging (`sfasatzcowqwrtgsbagh`) + Vercel Preview (`https://staging.motojat.santacruzdevs.com`, `dpl_EQ76fAtMfphr8pzQz5RNSwqP4YUe`)  
**Dispositivo:** Android Emulator `emulator-5554` (`sdk_gphone64_x86_64`, API 37)  
**Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo`:** **NO MODIFICADOS / INTACTOS**  
**Dictamen final:** **`PASS`** *(con 2 observaciones menores de copy en UI para Bloque 4)*

---

## 1. Causa Raíz y Corrección Implementada

- **Causa raíz (`F08-QA-01`):** En `apps/jat-driver/lib/features/auth/data/supabase_auth_gateway.dart` (`_validateActiveDriverAccountInternal`), la excepción interna `_CorporateRoleDetected` se lanzaba para bifurcar a `CLIENT_USER` activo, pero al no implementar `AppException` ni contar con un `on _CorporateRoleDetected { rethrow; }`, el `catch (e)` interno la transformaba mediante `ErrorMapper.map(e)` en `UnknownAppException`.
- **Archivo funcional modificado:** `apps/jat-driver/lib/features/auth/data/supabase_auth_gateway.dart` (`+2` líneas: `on _CorporateRoleDetected { rethrow; }`).
- **Archivo de pruebas añadido:** `apps/jat-driver/test/features/auth/supabase_auth_gateway_test.dart` (`3` pruebas directas sobre `SupabaseAuthGateway` + `SupabaseClient` con `MockClient`):
  - `CLIENT_USER` activo lanza `CorporateCandidateException` en `signInWithPassword` y `validateSessionForSignIn`.
  - `DRIVER` activo conserva su flujo y devuelve `DriverSession`.
  - `CLIENT_USER` inactivo (`OnboardingCandidateException`), roles internos (`UnauthorizedRoleException`) y credenciales inválidas (`ErrorMapper` -> `AuthCredentialsException`) mantienen su comportamiento exacto.

---

## 2. Resultados Flutter (`Fase C`)

- `flutter analyze`: **`PASS`** (`No issues found`, `2.0 s`).
- `flutter test`: **`PASS`** (**`100/100` pruebas aprobadas**, `0` fallos, sin regresiones en `DRIVER`, FASE 05, FCM, Realtime, Onboarding, Surcharge, Completion, Historial, Tickets o Balance).

---

## 3. Identificación del Nuevo APK Debug Staging (`Fase D`)

- **Ruta:** `apps/jat-driver/build/app/outputs/flutter-apk/app-debug.apk`
- **Tamaño:** `254,152,944` bytes
- **SHA-256:** `C0538DE32F2027FD0F974EB0CFE7DF0041DEBCD992220104C46B4D958CDCC975`
- **Configuración efectiva:** `JAT_ENV=staging`, `BFF_BASE_URL=https://staging.motojat.santacruzdevs.com`, `SUPABASE_URL=https://sfasatzcowqwrtgsbagh.supabase.co`, Firebase `motojat-staging`, `applicationId=bo.motojat.jat_driver`, `bo.motojat.jatdriver://login-callback`.

---

## 4. Actores Sintéticos Temporales en Staging (`sfasatzcowqwrtgsbagh`)

- Empresa: `b8dfc55f-a802-4997-85e3-01abc3127a88` (`QA F08 Retest r2_529778`)
- `DRIVER`: `29a2d0c0-8d4b-4396-90c3-90fe5a14c253` (`qa_f08_drv_r2_529778@motojat.test`, `drivers.id = 7c644ab6-d105-49cb-af3f-f7aaf64e256c`, `Móvil #98`)
- `PRIMARY_ADMIN`: `67fa5eae-fba9-450b-9884-11811cdec010` (`qa_f08_adm_r2_529778@motojat.test`)
- `REQUESTER`: `738cde8c-1a7b-4224-999b-23cc5bcdaa25` (`qa_f08_req_r2_529778@motojat.test`)
- `must_change_password = true`: `16e153bb-9a0e-4c46-a359-ac42aa909071` (`qa_f08_pwd_r2_529778@motojat.test`)
- Invitado + Invitación: `dd2cd720-2e61-40b5-84ab-dd1824f33421` (`qa_f08_inv_r2_529778@motojat.test`, `invitationId = 8ffa1e17-d1c1-41a6-8ecd-d148c3d98ef7`)

---

## 5. Matriz QA Actualizada (`emulator-5554` + Staging Remoto)

| ID | Prueba | Estado | Evidencia Verificada |
|---|---|---|---|
| **QA-01** | Instalación y arranque | **`PASS`** | APK instalado (`Success`), `AMBIENTE: STAGING`, `pm get-app-links` -> `staging.motojat.santacruzdevs.com: verified`. |
| **QA-02** | Regresión `DRIVER` | **`PASS`** | Login `qa_f08_drv_r2_...` en `emulator-5554` -> `DriverHomeScreen` (`NO DISPONIBLE`, `STAGING`, `En vivo`). |
| **QA-03** | Autenticación `CLIENT_USER` (`PRIMARY_ADMIN` y `REQUESTER`) | **`PASS`** | `PRIMARY_ADMIN` -> `CorporateHomeScreen` (`Administrador Principal`, `QA F08 Retest r2_529778`, `QA F08 ADMIN`). `REQUESTER` -> `CorporateHomeScreen` (`Solicitante`, `Mis Carreras Solicitadas`, `QA F08 REQUESTER`). |
| **QA-04** | Restauración de sesión | **`PASS`** | `am force-stop` + `am start` con `REQUESTER` activo -> restaura automáticamente `CorporateHomeScreen` (`Solicitante`, `QA F08 REQUESTER`) sin errores concurrentes. |
| **QA-05** | Cambio obligatorio de contraseña | **`PASS`** | Login `qa_f08_pwd_r2_...` -> `MustChangePasswordScreen` (`Cambio de contraseña requerido`, `Actualizar contraseña`), sin llamada prematura a `/api/company/context` ni cierre inesperado. |
| **QA-06** | Aceptación de invitación por App Link | **`PASS`** | `am start -a android.intent.action.VIEW -d "https://staging.motojat.santacruzdevs.com/auth/accept-invitation#token=..."` abrió `bo.motojat.jat_driver`; tras login de `qa_f08_inv_r2_...`, aceptó vía Bearer y resolvió `CorporateHomeScreen` (`Solicitante`, `QA F08 INVITED`). Confirmado en Staging DB: `company_users = { corporate_role: "REQUESTER", is_active: true }`. |
| **QA-07** | Logout global FASE 05 | **`PASS`** | Logout desde `CorporateHomeScreen` + `am force-stop` + `am start` permanece en `LoginScreen` (sin restauración). Revocación global `401` verificada contra BFF remoto. |
| **QA-08** | Aislamiento de perfiles | **`PASS`** | `DRIVER` recibe `403` en `/api/company/context` y no entra a `/company/*`; `PRIMARY_ADMIN` y `REQUESTER` reciben su subtipo exacto del BFF y no entran a rutas `DRIVER`. |

### Observaciones menores de copy (no bloqueantes, para Bloque 4)
1. `LoginScreen` muestra aún el subtítulo *"Acceso exclusivo para motoqueros MotoJAT"*.
2. `MustChangePasswordScreen` muestra *"Hola, Motoquero"* también para usuarios corporativos.

---

## 6. Limpieza Controlada y Estado Final de Staging (`CONFIRMADO`)

- Eliminados exclusivamente los recursos sintéticos de la repetición (`company_invitations`, `company_users`, `customers`, `company_tax_mode_history`, `companies`, `drivers`, los 5 usuarios en `auth.users` y archivos temporales en `scratch/`).
- Baseline Staging restaurado exactamente:
  - `users_count = 42`
  - `profiles_count = 42`
  - `drivers_count = 21`
  - `companies_count = 3`
  - `invitations_count = 0`
- **Producción (`kttrzfwgccsukwkgogox`)** y `apps/jat-demo` permanecieron intactos.

---

## 7. Siguiente Paso

Quedo a la espera de tu revisión y autorización para:
1. Publicar la corrección `F08-QA-01` + `supabase_auth_gateway_test.dart` + este reporte en `staging` (cuando lo indiques), y/o
2. Iniciar **FASE 08 — Bloque 4** (pantallas corporativas MVP en `apps/jat-driver`).
