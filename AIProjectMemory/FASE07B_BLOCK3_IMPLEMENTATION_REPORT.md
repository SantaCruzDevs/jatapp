# FASE 07B — BLOQUE 3: IMPLEMENTACIÓN ANDROID FLUTTER Y VALIDACIÓN VISUAL BLOQUE 2

**Fecha:** `2026-12-22`  
**Rama:** `staging` · **HEAD:** `b51bcb5c7ab2be3c79db2cdc2b1c2ee020d430cc` *(sin commits/push)*  
**Entornos:** Local (`apps/jat-app` BFF `:3105`, `emulator-5554`) + Supabase Staging (`sfasatzcowqwrtgsbagh`)  
**Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo`:** INTACTOS / NO TOCADOS

---

## 1. Resumen Ejecutivo

- **Validación visual obligatoria de Bloque 2 (`/admin/users`):** **`PASS`** en navegador real (`http://127.0.0.1:3105/admin/users`, pestaña **Solicitudes Motoqueros**).
- **Implementación Bloque 3 (`apps/jat-driver`):** **`COMPLETED`** (`flutter analyze` `0`, `flutter test` `78/78 PASS`, APK Debug Staging compilado e instalado en `emulator-5554`).
- **Validación E2E en emulador (`emulator-5554` contra Staging):** **`PASS`** (login aspirante → `/onboarding` 5 pasos → guardado de borrador → carga de 2 fotografías vía URL firmada → envío → estado `PENDIENTE` → aprobación administrativa → transición automática a `/home` como `Móvil #23` en estado `offline` `NO DISPONIBLE` `D-068`).
- **Integridad final de Staging (`sfasatzcowqwrtgsbagh`):** **`39/39/21` intacto, `0` residuos** (`drr_total = 0`, `docs_total = 0`, `audit_onboarding_total = 0`).

---

## 2. Validación Visual de Bloque 2 (`/admin/users`)

Ejecutada con subagente de navegador contra `http://127.0.0.1:3105` conectado a Staging (`sfasatzcowqwrtgsbagh`):

1. Autenticación `ADMIN` sintético en `/login` y navegación a `/admin/users` → pestaña `SOLICITUDES MOTOQUEROS`.
2. Filtro `Pendientes` + búsqueda `VIS496876` (`Carlos Visual QA`) y apertura de detalle (`Revisar`).
3. Verificación de secciones: datos personales, motocicleta, contacto de emergencia e historial de intentos.
4. Verificación de ambas fotografías privadas cargadas vía Signed URL (`img.complete === true && img.naturalWidth === 10`).
5. Verificación de selector de zona inicial vacío (`"— Seleccione una zona —"`, botón `APROBAR SOLICITUD` deshabilitado hasta seleccionar zona).
6. Selección de zona `"Centro"` y aprobación confirmada (`"Solicitud de Carlos Visual QA aprobada. Móvil #22 asignado en zona Centro (estado inicial offline)."`).
7. Verificación de movimiento a pestaña `Aprobadas` y aparición en `USUARIOS Y ROLES` (`MOTOQUERO`, `ACTIVO`, `Móvil #22`).
8. **Consola y red:** `0` errores de consola, `0` respuestas HTTP `500`.
9. **Responsive (`390x844`):** `horizontalOverflow: false` *(observación menor: badge de placa envuelve en celda angosta de tabla)*.

---

## 3. Implementación en `apps/jat-driver` (Bloque 3)

### 3.1 Archivos Creados / Modificados

- **Dependencias:** `apps/jat-driver/pubspec.yaml` y `pubspec.lock` (`image_picker: ^1.2.4`).
- **Dominio y validación:** `apps/jat-driver/lib/features/onboarding/domain/onboarding_models.dart` (`kBloodTypes`, `kMaxOnboardingPhotoBytes = 5 MB`, `kAllowedPhotoMimes`, `OnboardingRequestStatus`, `DriverRegistrationRequest`, `DriverOnboardingStatus`, `OnboardingUploadTicket`, `OnboardingValidator` con reglas `D-065` incluyendo mayoría de edad `>= 18` y teléfono personal distinto al de emergencia).
- **Servicio BFF:** `apps/jat-driver/lib/features/onboarding/data/onboarding_bff_service.dart` (`OnboardingBffException`, `HttpOnboardingBffService` consumiendo `GET /api/onboarding/driver/status`, `PUT /api/onboarding/driver/draft`, `POST /api/onboarding/driver/upload-url`, `PUT` binario a `signedUrl`, `POST /api/onboarding/driver/submit`).
- **Estado / Controlador:** `apps/jat-driver/lib/features/onboarding/application/onboarding_controller.dart` (`onboardingBffServiceProvider`, `onboardingControllerProvider`, manejo de `401` con cierre de sesión y `ACCOUNT_ALREADY_ACTIVE` con `restoreSession()`).
- **Pantallas:**
  - `apps/jat-driver/lib/features/onboarding/presentation/register_account_screen.dart` (registro `signUp` con confirmación de correo y retorno a `/login`).
  - `apps/jat-driver/lib/features/onboarding/presentation/onboarding_wizard_screen.dart` (`OnboardingHostScreen` + wizard de 5 pasos: Datos Personales, Motocicleta, Contacto de Emergencia, Fotografías `Cámara`/`Galería`, Revisión y Envío).
  - `apps/jat-driver/lib/features/onboarding/presentation/onboarding_status_screen.dart` (estados `PENDING`, `IN_REVIEW`, `REJECTED` con motivo de rechazo y botón `"Corregir y Nuevo Intento"`, `APPROVED` con `"Ingresar como Motoquero"`).
- **Auth & Router:** `driver_session.dart` (`AuthStatus.onboarding`), `supabase_auth_gateway.dart` (`OnboardingCandidateException`), `auth_controller.dart` (`_tryEnterOnboardingOrReject`), `login_screen.dart` (`"¿Quieres ser motoquero? Regístrate aquí"` → `/register`), `router.dart` (`/register`, `/onboarding`).
- **Pruebas:** `apps/jat-driver/test/driver_onboarding_test.dart`.

---

## 4. Verificación Técnica y E2E en Emulador (`emulator-5554`)

| Verificación | Resultado | Detalle |
| :--- | :---: | :--- |
| `flutter analyze` | `PASS` | `No issues found!` (`0` errores/warnings) |
| `flutter test` | `PASS` | `78/78 All tests passed!` |
| `flutter build apk --debug` (Staging) | `PASS` | `APK_BUILD=0`, instalado en `emulator-5554` |
| Navegación `LoginScreen` ↔ `RegisterAccountScreen` | `PASS` | Enlace `"¿Quieres ser motoquero? Regístrate aquí"` funcional |
| Login aspirante → `/onboarding` | `PASS` | `qa-emu-app` redirigido automáticamente a Paso 1 de 5 |
| Pasos 1–3 + guardado de borrador | `PASS` | `"Borrador guardado correctamente."` confirmado |
| Paso 4: carga de `driver_photo` y `moto_photo` | `PASS` | Selección vía Android Photo Picker (`Galería`) y subida a URL firmada (`CARGADA`) *(nota: `Cámara` no ejercitada en emulador por ausencia de cámara física; preview `Image.network` de `qa_sample.png` 10x10 mostró `Could not decompress image.` sin afectar la carga real en Storage)* |
| Paso 5: resumen, confirmación y envío | `PASS` | Transición a `OnboardingStatusScreen` (`PENDIENTE`, Intento #1) |
| Aprobación BFF → transición a `/home` (`D-068`) | `PASS` | Tras aprobación (`Móvil #23`, `Centro`), al pulsar `"Actualizar Estado"` el código `ACCOUNT_ALREADY_ACTIVE` ejecutó `restoreSession()` y llevó al conductor a `/home` en estado `NO DISPONIBLE` (`offline`) con barra `Historial` / `Inicio` / `Balance` |

---

## 5. Limpieza e Integridad de Staging (`sfasatzcowqwrtgsbagh`)

Eliminados los 3 actores sintéticos de QA (`qa-vis-adm`, `qa-vis-app`, `qa-emu-app`), sus solicitudes, conductores asignados (`#22`, `#23`), registros de auditoría y objetos en Storage, además de los archivos temporales en `apps/jat-app/scratch/` y `emulator-5554`:

- `auth.users`: `39`
- `public.profiles`: `39`
- `public.drivers`: `21`
- `public.driver_registration_requests`: `0`
- `storage.objects` (`driver-onboarding-docs`): `0`
- `public.user_lifecycle_audit_log` (`action LIKE 'DRIVER_REQUEST_%'`): `0`
