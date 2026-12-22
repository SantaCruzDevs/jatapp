# FASE 07B — PLAN TÉCNICO DE IMPLEMENTACIÓN: IDENTIDAD, REGISTRO Y ONBOARDING DRIVER

- **Fecha:** `2026-12-22`
- **Estado:** `FASE 07B — DESIGN AND IMPLEMENTATION PLAN: COMPLETED` · `IMPLEMENTATION: NOT AUTHORIZED`
- **Baseline Git:** Rama `staging` · `HEAD = b51bcb5c7ab2be3c79db2cdc2b1c2ee020d430cc`
- **Entorno objetivo futuro:** Supabase Staging (`sfasatzcowqwrtgsbagh`) · `apps/jat-app` · `apps/jat-driver`
- **Decisiones consolidadas:** `D-064` a `D-070` (en `AIProjectMemory/DECISIONS.md`), `D-040`, `D-055`, `D-060`, `D-063`.

---

## 1. Objetivo y Alcance

Implementar de forma controlada, segura y auditable el sistema de **auto-registro y onboarding de motoqueros (`DRIVER`)** desde `apps/jat-driver` (mediante Email/Password y Google OAuth PKCE) con **revisión, aprobación atómica y rechazo en `/admin/users`** (`apps/jat-app`), sin modificar Producción, sin crear roles adicionales en `profiles_role_check` y preservando todas las protecciones de FASE 05 y `D-063`.

**Fuera de alcance en FASE 07B:**
- Licencia de conducir, SOAT, documento de propiedad/RUAT, color y año de motocicleta (`D-065`).
- Promoción automática de `CLIENT_USER` activo a `DRIVER` o soporte multi-rol (`D-067`).
- Configuración real de credenciales/Client Secret de Google OAuth en el repositorio (`D-069`).
- Cualquier modificación en `apps/jat-demo` o Producción (`kttrzfwgccsukwkgogox`).

---

## 2. Arquitectura Definitiva del Onboarding (Modelo A — `D-064`)

1. **Identidad (`auth.users`):** Supabase Auth GoTrue (`email/password` con verificación obligatoria o `Google OAuth PKCE`).
2. **Perfil temporal (`public.profiles`):** `handle_new_user()` crea `role = 'CLIENT_USER'`, `is_active = false` (`D-064`). Esto bloquea el acceso a todas las tablas operativas y RPCs protegidas por `public.is_active_account()`.
3. **Expediente de solicitud (`public.driver_registration_requests`):** Almacena borradores (`DRAFT`), envíos completos (`PENDING`), revisión (`IN_REVIEW`), aprobaciones (`APPROVED`) y rechazos históricos (`REJECTED`) con `attempt_number`.
4. **Aislamiento vía BFF:** El aspirante interactúa **exclusivamente** con `/api/onboarding/driver/*` usando su `Bearer` JWT validado por un guard dedicado (`requireOnboardingApplicant()`), nunca directamente contra PostgREST operativo.
5. **Aprobación atómica (`D-070`):** RPC `approve_driver_registration_request` convierte la solicitud en `DRIVER` activo (`is_active = true`, `role = 'DRIVER'`), crea la fila en `public.drivers` con `status = 'offline'` (`D-068`) y `movil_number` (`D-063`), y registra auditoría en `user_lifecycle_audit_log`.

---

## 3. Flujo de Registro Email / Password

1. En `apps/jat-driver` (`/register`), el aspirante ingresa correo y contraseña (`>= 8` caracteres).
2. Flutter invoca `supabase.auth.signUp(email, password, emailRedirectTo: ...)`.
3. `public.handle_new_user()` inserta `profiles(id, role = 'CLIENT_USER', is_active = false)`.
4. El aspirante debe confirmar su correo (`email_confirmed_at IS NOT NULL`) antes de acceder al formulario.
5. Al iniciar sesión (`signInWithPassword`), `AuthController` consulta `GET /api/onboarding/driver/status` y enruta al formulario de onboarding (`/onboarding/driver`), pantalla en revisión (`/onboarding/pending`) o pantalla de rechazo (`/onboarding/rejected`).

---

## 4. Flujo de Registro Google OAuth (`D-069`)

1. En `apps/jat-driver` (`/login` y `/register`), el botón **"Continuar con Google"** ejecuta `supabase.auth.signInWithOAuth(OAuthProvider.google, redirectTo: 'com.motojat.driver://login-callback')` usando **PKCE**.
2. Android captura el callback mediante `<intent-filter>` en `AndroidManifest.xml` y entrega la sesión a `supabase_flutter`.
3. Si es usuario nuevo, `handle_new_user()` crea `profiles(role = 'CLIENT_USER', is_active = false)`.
4. `AuthController` consulta `GET /api/onboarding/driver/status`:
   - Si `is_active = true` y `role = 'DRIVER'`: entra al shell operativo `/home`.
   - Si `is_active = true` y otro rol (`CLIENT_USER`, `OPERATOR`, `SUPERVISOR`, `ADMIN`, `SUPERADMIN`): muestra pantalla informativa **"Esta cuenta pertenece a otro rol/portal. Use una cuenta independiente para registrarse como motoquero"** (`D-067`) con botón de cierre de sesión.
   - Si `is_active = false`: entra al flujo de onboarding.

---

## 5. Convergencia de Ambos Métodos en el Formulario Común

- Ambos métodos (`Email/Password` confirmado y `Google OAuth`) terminan con un `auth.uid()` válido y `profiles.is_active = false`.
- Ambos consumen **exactamente los mismos endpoints** (`/api/onboarding/driver/status`, `draft`, `upload-url`, `submit`) y la **misma pantalla Flutter** de onboarding.
- Ningún dato del perfil de Google (nombre, avatar, correo) sustituye los campos obligatorios ni omite la subida de las 2 fotografías privadas (`D-069`).

---

## 6. Modelo de Datos Propuesto (`public.driver_registration_requests`)

```sql
CREATE TABLE public.driver_registration_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  requested_role TEXT NOT NULL DEFAULT 'DRIVER' CHECK (requested_role IN ('DRIVER')),
  attempt_number INTEGER NOT NULL DEFAULT 1 CHECK (attempt_number >= 1),
  previous_request_id UUID NULL REFERENCES public.driver_registration_requests(id),
  status TEXT NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'PENDING', 'IN_REVIEW', 'APPROVED', 'REJECTED', 'CANCELLED')),

  -- Datos personales obligatorios para submit (D-065)
  full_name TEXT,
  national_id TEXT,
  birth_date DATE,
  phone TEXT,
  blood_type TEXT CHECK (blood_type IS NULL OR blood_type IN ('O+','O-','A+','A-','B+','B-','AB+','AB-')),

  -- Fotografías privadas en bucket driver-onboarding-docs
  driver_photo_path TEXT,
  moto_photo_path TEXT,

  -- Datos de motocicleta
  moto_brand TEXT,
  moto_model TEXT,
  moto_displacement_cc INTEGER CHECK (moto_displacement_cc IS NULL OR (moto_displacement_cc BETWEEN 50 AND 2500)),
  moto_plate TEXT,

  -- Contacto de emergencia
  emergency_contact_name TEXT,
  emergency_contact_phone TEXT,
  emergency_contact_relation TEXT,

  -- Extensibilidad futura
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,

  -- Revisión y trazabilidad (D-066, D-070)
  submitted_at TIMESTAMPTZ,
  reviewed_by UUID REFERENCES public.profiles(id),
  reviewed_at TIMESTAMPTZ,
  rejection_reason TEXT,
  assigned_movil_number INTEGER,

  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

**Índices clave:**
- `UNIQUE (user_id) WHERE status IN ('DRAFT', 'PENDING', 'IN_REVIEW')` — máximo 1 solicitud abierta por usuario.
- `UNIQUE (user_id, attempt_number)` — secuencia determinista de intentos (`D-066`).
- `UNIQUE (upper(btrim(national_id))) WHERE status IN ('PENDING', 'IN_REVIEW', 'APPROVED')` — evita duplicidad de CI en solicitudes activas/aprobadas.
- `UNIQUE (upper(btrim(moto_plate))) WHERE status IN ('PENDING', 'IN_REVIEW', 'APPROVED')` — evita duplicidad de placa en solicitudes activas/aprobadas.

---

## 7. Estados y Ciclo de Vida de las Solicitudes

- `DRAFT`: creada/editada por el aspirante vía `PUT /api/onboarding/driver/draft`.
- `PENDING`: enviada vía `POST /api/onboarding/driver/submit` tras validar 100% campos + fotos.
- `IN_REVIEW`: opcional cuando un admin abre/toma el expediente para evitar ediciones o marcar revisión en curso.
- `APPROVED`: estado final inmutable tras `approve_driver_registration_request` (`D-070`).
- `REJECTED`: estado final del intento con `rejection_reason`, `reviewed_by`, `reviewed_at` preservados (`D-066`). Al reenviar, el aspirante crea un nuevo registro `DRAFT` con `attempt_number = anterior + 1` y `previous_request_id = anterior.id`.
- `CANCELLED`: borrador abandonado o cancelado manualmente.

---

## 8. Validaciones Obligatorias del Backend

En `POST /api/onboarding/driver/submit` + RPC `submit_driver_registration_request`:
1. **Personales:** `full_name` (`3..120` chars), `national_id` (`5..20` chars alfanuméricos normalizados), `birth_date` (edad `>= 18` años calculada en servidor), `phone` (`8..15` dígitos), `blood_type` en `('O+','O-','A+','A-','B+','B-','AB+','AB-')`.
2. **Motocicleta:** `moto_brand` (`2..50`), `moto_model` (`1..50`), `moto_displacement_cc` (`50..2500`), `moto_plate` (`4..15` normalizada uppercase, verificada también contra `public.drivers.vehicle_plate` donde `status <> 'baja'`).
3. **Emergencia:** `emergency_contact_name` (`3..120`), `emergency_contact_phone` (`8..15` dígitos, distinto a `phone`), `emergency_contact_relation` (`2..40`).
4. **Fotografías:** `driver_photo_path` y `moto_photo_path` deben iniciar con `{user_id}/{request_id}/` y **existir realmente en `storage.objects`** dentro del bucket `driver-onboarding-docs` con `size <= 5 MB` y MIME permitido (`image/jpeg`, `image/png`, `image/webp`).
5. **Rechazo fail-closed (`422`):** si falta cualquier campo o archivo, no transiciona a `PENDING`.

---

## 9. Protección de Fotografías y Documentos

- **Cero URLs públicas:** jamás almacenar ni devolver URLs públicas permanentes.
- **Subida:** BFF `POST /api/onboarding/driver/upload-url` valida JWT y tamaño/MIME, y emite una **Signed Upload URL** de `60–120 s` para la ruta `{user_id}/{request_id}/{driver_photo|moto_photo}.{ext}`.
- **Lectura administrativa:** BFF `GET /api/admin/driver-requests/[id]/attachments` valida `requireActiveApiUser()` + `canAssignTargetRole(role, 'DRIVER')` y genera **Signed Read URLs** de `60–120 s` bajo demanda.
- **Datos sensibles (`blood_type`, `national_id`, fotos, contacto de emergencia):** excluidos de logs, respuestas de listado masivo innecesarias y de roles `OPERATOR`/`CLIENT_USER`/`DRIVER` terceros.

---

## 10. Storage Privado y Políticas RLS

- **Bucket:** `driver-onboarding-docs` (`public = false`, `file_size_limit = 5242880`, `allowed_mime_types = ['image/jpeg','image/png','image/webp']`), siguiendo el patrón de `company-contracts` verificado en Staging.
- **RLS en `storage.objects`:**
  - `SELECT`/`INSERT`/`DELETE` para `service_role` (operado vía Signed URLs desde BFF).
  - Sin política `anon` ni `authenticated` abierta, evitando que un usuario lea o liste carpetas de otros aspirantes.
- **RLS en `public.driver_registration_requests`:**
  - `ENABLE ROW LEVEL SECURITY` sin políticas permisivas para `anon`/`authenticated` operativo; acceso controlado vía BFF (`supabaseAdmin`) y RPCs `SECURITY DEFINER` con `REVOKE ALL FROM PUBLIC`.

---

## 11. Endpoints BFF Propuestos (`apps/jat-app`)

### Rutas de Aspirante (`requireOnboardingApplicant()`)
1. `GET /api/onboarding/driver/status`: estado de cuenta, último intento (incluyendo `rejection_reason` si `REJECTED`) y borrador activo si existe.
2. `PUT /api/onboarding/driver/draft`: crea nuevo `DRAFT` (incrementando `attempt_number` si viene de `REJECTED`) o actualiza el `DRAFT` abierto.
3. `POST /api/onboarding/driver/upload-url`: genera Signed Upload URL en `driver-onboarding-docs`.
4. `POST /api/onboarding/driver/submit`: ejecuta validaciones completas y transiciona `DRAFT -> PENDING`.

### Rutas Administrativas (`requireActiveApiUser()` + RBAC `SUPERADMIN`/`ADMIN`/`SUPERVISOR`)
5. `GET /api/admin/driver-requests`: lista paginada y filtrable por `status`.
6. `GET /api/admin/driver-requests/[id]`: detalle completo de la solicitud + historial de intentos del `user_id`.
7. `GET /api/admin/driver-requests/[id]/attachments`: genera Signed Read URLs (`90 s`) para las 2 fotos.
8. `POST /api/admin/driver-requests/[id]/approve`: invoca RPC atómica `approve_driver_registration_request` (`D-070`, `D-063`, `D-068`).
9. `POST /api/admin/driver-requests/[id]/reject`: invoca RPC `reject_driver_registration_request` con motivo obligatorio.

---

## 12. Protección de Cuentas Inactivas y Compatibilidad con FASE 05

- `requireActiveApiUser()` (`apps/jat-app/lib/auth/require-active-user.ts`) **permanece intacto** para las 21 rutas operativas/admin: rechaza `is_active === false` con `403`.
- Nuevo helper `requireOnboardingApplicant()` en `lib/auth/require-onboarding-applicant.ts`:
  - Extrae `Bearer` token y valida con `supabaseAdmin.auth.getUser(token)`.
  - Verifica `user.email_confirmed_at != null` (obligatorio para email/password; Google OAuth lo trae confirmado).
  - Consulta `profiles` (`role, is_active, token_valid_after`):
    - Si `is_active === true` -> devuelve estado `ACTIVE_ACCOUNT` para que `/status` redirija o bloquee (`D-067`), **bloqueando** `draft`/`upload-url`/`submit` con `403`.
    - Valida `token_valid_after` + `is_session_valid_for_cutoff` exactamente igual que FASE 05 para respetar revocaciones globales y `POST /api/auth/logout`.
- Al **aprobar (`D-070`)**: `is_active` pasa a `true` y `role` a `'DRIVER'`; en el siguiente refresco o verificación en móvil, `validateActiveDriverAccount` pasa a exitoso.

---

## 13. Flujo de Revisión y Aprobación Administrativa (`/admin/users`)

1. Nueva pestaña **"Solicitudes de Motoqueros"** en `apps/jat-app/app/(dashboard)/admin/users/page.tsx` con badge de pendientes.
2. Tabla de solicitudes con filtro por estado (`PENDING`, `IN_REVIEW`, `APPROVED`, `REJECTED`).
3. Modal/panel de detalle mostrando:
   - Datos personales, grupo sanguíneo, contacto de emergencia y datos de moto.
   - Visor seguro de las 2 fotografías (cargadas vía Signed URLs temporales).
   - Historial de intentos anteriores del mismo usuario (si `attempt_number > 1`).
   - Selector `D-063`: **Automático** (menor libre) o **Manual** (número entero `>= 1`).
   - Botones **"Aprobar"** (confirmación explícita) y **"Rechazar"** (motivo obligatorio `10..500` chars).

---

## 14. Compatibilidad con RBAC

- Reutiliza `apps/jat-app/lib/rbac/user-management.ts`:
  - Acceso a cola y endpoints: `canAccessUserManagement(actorRole)` y `canAssignTargetRole(actorRole, 'DRIVER')` (`SUPERADMIN`, `ADMIN`, `SUPERVISOR`).
  - `OPERATOR`, `DRIVER`, `CLIENT_USER`: `403 Forbidden`.
- Tanto la capa BFF como la RPC `approve_driver_registration_request` y `reject_driver_registration_request` validan el rol del actor en servidor/BD.

---

## 15. Asignación de Móvil según `D-063`

- Dentro de `approve_driver_registration_request`:
  - Si `p_movil_mode = 'manual'`: valida `p_movil_number >= 1` y que no exista otro conductor activo (`status <> 'baja'`) con ese número; lo asigna en `INSERT INTO public.drivers`.
  - Si `p_movil_mode = 'auto'`: inserta `movil_number = NULL` para que `trg_drivers_assign_movil` (`pg_advisory_xact_lock(987654321)`) asigne atómicamente el menor entero libre, o usa `_next_available_movil_number()` dentro de la misma transacción.
  - Si el `movil_number` manual colisiona concurrentemente, el índice `idx_drivers_active_movil_unique` aborta la transacción completa (`D-070`), revirtiendo perfil, driver, solicitud y auditoría.

---

## 16. Rechazo y Reenvío de Solicitudes (`D-066`)

1. Al rechazar (`reject_driver_registration_request`):
   - `WHERE id = p_request_id AND status IN ('PENDING', 'IN_REVIEW')` con `FOR UPDATE`.
   - Fija `status = 'REJECTED'`, `rejection_reason = p_reason`, `reviewed_by = p_actor_id`, `reviewed_at = now()`.
   - `profiles.is_active` permanece `false`.
2. Al reenviar desde `apps/jat-driver`:
   - El aspirante ve su motivo de rechazo en `/onboarding/rejected` y pulsa **"Corregir y volver a postular"**.
   - `PUT /api/onboarding/driver/draft` crea una **nueva fila** (`attempt_number = max + 1`, `previous_request_id = last_rejected.id`, `status = 'DRAFT'`), pre-llenando los datos anteriores (opcionalmente desde el cliente) sin modificar la fila `REJECTED` histórica.

---

## 17. Auditoría

- **Aprobación (`D-070`):** inserta evento en `public.user_lifecycle_audit_log` (acción `'ONBOARDING_APPROVED'` o `'CREATED'`/`'ROLE_CHANGED'` compatible con el check/esquema actual — verificar constraint de `action` antes de escribir migración) con `actor_id`, `target_user_id`, `movil_number`, `request_id` y `attempt_number`.
- **Rechazo:** registra evento `'ONBOARDING_REJECTED'` (o equivalente en `user_lifecycle_audit_log`) + columnas `reviewed_by`/`reviewed_at`/`rejection_reason` en `driver_registration_requests`.

---

## 18. Google OAuth y Configuración de Staging (`D-069`)

- **Preparación en código (permitida en futura fase de implementación):**
  - `apps/jat-driver/android/app/src/main/AndroidManifest.xml`: agregar `<intent-filter>` para deep link `com.motojat.driver://login-callback`.
  - `SupabaseAuthGateway`: agregar `signInWithGoogle()` usando `OAuthProvider.google` + `LaunchMode.externalApplication`.
- **Configuración externa requerida en Staging (fuera de repo, sin secretos en Git):**
  - Crear OAuth Client ID en Google Cloud Console (Android + Web redirect de Supabase `https://sfasatzcowqwrtgsbagh.supabase.co/auth/v1/callback`).
  - Habilitar proveedor Google en Supabase Dashboard (Staging) y registrar `com.motojat.driver://login-callback` en Redirect URLs.

---

## 19. Pruebas Unitarias, Integración, Seguridad y E2E

1. **PG17 / SQL (`DB` + `DB_RB`):**
   - `handle_new_user()` ignora `raw_user_meta_data->>'role'` (`OPERATOR`/`DRIVER`/`SUPERADMIN` -> siempre `CLIENT_USER`, `is_active = false`).
   - `approve_driver_registration_request` atomicidad: rollback completo ante `movil_number` duplicado, doble aprobación concurrente (`409`/error), rechazo por `OPERATOR`/`DRIVER`, asignación `status = 'offline'`, `D-063` auto y manual.
   - `reject_driver_registration_request` + creación de `attempt_number = 2` preservando intento 1.
2. **Seguridad / BFF (`apps/jat-app`):**
   - Aspirante inactivo bloqueado (`403`) en `/api/admin/*`, `/api/rides/*`, `/api/auth/me` operativo y PostgREST `is_active_account()`.
   - `POST /api/onboarding/driver/submit` rechaza (`422`) si falta cualquier campo o si no existen ambas fotos en `storage.objects`.
   - `upload-url` y `attachments` rechazan rutas ajenas y roles no autorizados.
   - Regresión de `POST /api/admin/users` (crea usuarios activos) y `accept_company_invitation_atomic`.
3. **Flutter (`apps/jat-driver`):**
   - `flutter analyze` (`0`), `flutter test` (estados de `AuthController` para `onboardingDraft`, `pending`, `rejected`, `activeDriver`, `wrongRole`), validaciones de formulario y flujo completo en emulador contra Staging.

---

## 20. Estrategia de Rollback

- Cada migración SQL de FASE 07B tendrá su script `rollback` exacto y probado en PG17 (`DB` + `DB_RB`).
- Si se requiere revertir antes de abrir el registro público:
  1. Deshabilitar botón de registro / Google OAuth en `apps/jat-driver` (feature flag o build).
  2. Revertir endpoints `/api/onboarding/*` y `/api/admin/driver-requests/*`.
  3. Ejecutar rollback de RPCs y tabla `driver_registration_requests` (respaldando antes si existieran datos en Staging).
  4. **Nota de seguridad:** nunca revertir el endurecimiento de `handle_new_user()` mientras exista cualquier registro público o OAuth activo.

---

## 21. Dependencias Técnicas Verificadas y Riesgos

Verificación directa sobre el repositorio actual (`staging` @ `b51bcb5`):

| Componente verificado | Estado real observado | Discrepancia / Riesgo detectado | Acción requerida en implementación |
| :--- | :--- | :--- | :--- |
| **`public.handle_new_user()`** (`20260907000001_rbac_and_customers.sql:243-267`) | Acepta `raw_user_meta_data->>'role'` (`OPERATOR`, `DRIVER`, `CLIENT_USER`) e inserta `is_active` por defecto (`true`). | **Riesgo crítico** de auto-asignación de rol y activación inmediata. | Endurecer para insertar siempre `role = 'CLIENT_USER'`, `is_active = false`. |
| **`POST /api/admin/users` Mode A** (`route.ts:267-276`) | Hace `upsert({ id, full_name, phone, role: targetRole })` **sin** especificar `is_active: true`. | Si `handle_new_user()` cambia a `is_active = false`, Mode A crearía usuarios inactivos. | Añadir explícitamente `is_active: true` en el `upsert` de Mode A. |
| **`accept_company_invitation_atomic`** (`20261210000002:157`) | Exige `public.is_active_account() IS TRUE` antes de aceptar invitación. | Si un usuario nuevo invitado entra vía `signUp()` y `handle_new_user()` lo deja en `is_active = false`, la invitación fallaría con `42501 UNAUTHORIZED`. | Verificar/actualizar el flujo de registro por invitación para activar el perfil al validar el token de invitación (o vía `raw_app_meta_data` controlado server-side). |
| **`POST /api/admin/users` Mode B (`complete_driver_profile`)** (`route.ts:133-155`) | Inserta `drivers` con `status: 'available'` y soporta `D-063`. | D5 (`D-068`) exige `status: 'offline'` para onboarding. | Mantener Mode B manual como está y crear RPC dedicada `approve_driver_registration_request` con `status = 'offline'`. |
| **Triggers en `profiles`** (`20261202000001`) | `trg_protect_profile_security_columns` y `trg_enforce_profile_update_security` restringen columnas sensibles a `service_role`/`postgres`. | Compatible: nuestra RPC `SECURITY DEFINER` (owned by `postgres`) y BFF (`service_role`) operan sin bloqueos. | Verificar `SET search_path = pg_catalog, public, auth`. |
| **`requireActiveApiUser()`** (`require-active-user.ts:182-260`) | Exige `is_active !== false` + FASE 05 (`token_valid_after`, `session_id`). | Bloquea correctamente a aspirantes con `is_active = false`. | Crear `requireOnboardingApplicant()` separado; no relajar `requireActiveApiUser()`. |
| **`AndroidManifest.xml`** (`apps/jat-driver`) | Solo tiene `MAIN`/`LAUNCHER`; **no** tiene `<intent-filter>` de deep links para OAuth. | Sin deep link, Google OAuth no podrá retornar a la app Android. | Añadir `<intent-filter>` `VIEW`/`BROWSABLE` con scheme/host dedicado. |
| **`router.dart`** (`apps/jat-driver`) | `AuthStatus` solo contempla `initial`, `loading`, `unauthenticated`, `mustChangePassword`, `authenticated`. | No existen rutas ni estados para onboarding/revisión/rechazo. | Extender `AuthStatus` o estado de onboarding + rutas `/register`, `/onboarding/*`. |
| **`user_lifecycle_audit_log`** | Exclusiva `service_role`, audita ciclo de vida de usuarios. | Verificar constraint `CHECK` de columna `action` antes de usar `'ONBOARDING_APPROVED'`/`'ONBOARDING_REJECTED'`. | Revisar constraint en migración `20261202000001` al redactar Migración 3. |

---

## 22. Secuencia de Implementación por Bloques (Futura Fase Autorizada)

1. **Bloque 0 — Hardening Previo de Identidad y Regresión (SQL + BFF):**
   - Migración `handle_new_user()` (`role = 'CLIENT_USER'`, `is_active = false`).
   - Ajuste `is_active: true` en `POST /api/admin/users` y compatibilidad de invitaciones corporativas.
   - Pruebas de regresión PG17 + BFF.
2. **Bloque 1 — Esquema BD, Bucket Privado y RPCs Atómicas (SQL):**
   - Tabla `driver_registration_requests`, índices únicos parciales, RLS y bucket `driver-onboarding-docs`.
   - RPCs `submit_driver_registration_request`, `approve_driver_registration_request` (`D-070`, `D-063`, `D-068`) y `reject_driver_registration_request` (`D-066`).
   - Pruebas PG17 (`DB` + `DB_RB`) incluyendo concurrencia y rollback.
3. **Bloque 2 — Endpoints BFF Onboarding + Admin Web (`/admin/users`):**
   - `requireOnboardingApplicant()` y rutas `/api/onboarding/driver/{status,draft,upload-url,submit}`.
   - Rutas `/api/admin/driver-requests/*` y UI de pestaña "Solicitudes de Motoqueros" en `/admin/users`.
   - Pruebas unitarias y de seguridad BFF.
4. **Bloque 3 — App Android (`apps/jat-driver`) + Preparación OAuth:**
   - Deep link en `AndroidManifest.xml`, `AuthController` + `router.dart`, pantallas de Registro (Email + Google), Formulario completo con captura/subida de 2 fotos, Estado en Revisión y Rechazo/Reenvío.
   - Pruebas `flutter analyze`, `flutter test` y compilación Debug Staging.
5. **Bloque 4 — Configuración OAuth en Staging + QA E2E Integral:**
   - Configuración de Google OAuth en Staging por parte del usuario/equipo (sin secretos en repo).
   - QA E2E completo: Email/Password + Google OAuth + subida de fotos + rechazo + reenvío + aprobación atómica `D-063` + login operativo `offline` -> `available` + compatibilidad FASE 05.
