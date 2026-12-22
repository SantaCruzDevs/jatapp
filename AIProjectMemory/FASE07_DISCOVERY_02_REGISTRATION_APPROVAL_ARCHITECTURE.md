# FASE 07A — DISCOVERY 02: Arquitectura de Identidad, Registro, Onboarding DRIVER y Aprobación Administrativa

- **Fecha:** 2026-12-22
- **Tipo de sesión:** `CONSOLIDADO — DECISIONES APROBADAS (D-064..D-070)` (plan técnico en `AIProjectMemory/FASE07B_IMPLEMENTATION_PLAN.md`; sin implementación aún)
- **Repositorio / Rama / HEAD:** `JATapp` / `staging` / `b51bcb5c7ab2be3c79db2cdc2b1c2ee020d430cc`
- **Entorno de referencia:** Supabase Staging (`sfasatzcowqwrtgsbagh`, `86/86` migraciones) — Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo` fuera de alcance.
- **Documentos base:**
  - `AIProjectMemory/FASE07_DISCOVERY_01_IDENTITY_AUTH_RBAC_AUDIT.md`
  - `AIProjectMemory/DRIVER_SELF_REGISTRATION_ONBOARDING_DISCOVERY.md`
  - `AIProjectMemory/DECISIONS.md` (`D-055`, `D-056`, `D-060`, `D-063`)
  - `apps/jat-app/app/api/admin/users/route.ts`
  - `apps/jat-app/lib/rbac/user-management.ts`
  - `apps/jat-app/types/database.types.ts`

---

## 1. Resumen Ejecutivo

Esta propuesta define la arquitectura del futuro sistema de **auto-registro, autenticación (Email/Password y Google OAuth), onboarding completo de motoqueros (`DRIVER`) y aprobación administrativa en `/admin/users`** para JATapp, cumpliendo:

1. **Principio de mínimo privilegio:** ningún usuario puede elegir ni elevar su rol. Todo auto-registro nace inactivo (`is_active = false`) y sin acceso operativo.
2. **Separación de capas:**
   - **Identidad (`auth.users`):** email/password y Google OAuth PKCE.
   - **Perfil (`public.profiles`):** estado de activación (`is_active`), rol (`role`), fecha de corte de sesión (`token_valid_after`), cambio de contraseña (`must_change_password`).
   - **Solicitud (`public.driver_registration_requests`, extensible):** estado del expediente (`DRAFT`, `PENDING`, `IN_REVIEW`, `APPROVED`, `REJECTED`), datos del formulario, rutas de fotos privadas y auditoría de revisión.
   - **Entidad operativa (`public.drivers`):** creada **exclusivamente** al aprobar la solicitud mediante RPC atómica + `D-063` (`movil_number` automático/manual) y `user_lifecycle_audit_log`.
3. **Modelo elegido:** **Modelo A** (crear `auth.users` + `profiles(is_active=false)` primero, y luego gestionar la solicitud en `driver_registration_requests`), aislado detrás de endpoints BFF de onboarding (`/api/onboarding/...`) que autentican por `getUser(accessToken)` sin abrir RLS operativa (`is_active_account()` permanece estricto).
4. **Compatibilidad total con FASE 05 y RBAC:** la aprobación y el rechazo sellan `profiles.token_valid_after` y usan `user-management.ts` (`SUPERADMIN` > `ADMIN` > `SUPERVISOR` > `OPERATOR`/`DRIVER`/`CLIENT_USER`).

---

## 2. Comparativa Técnica: Modelo A vs Modelo B

| Criterio | Modelo A: `auth.users` primero (inactivo) + `driver_registration_requests` | Modelo B: `driver_registration_requests` primero; `auth.users` solo al aprobar |
| :--- | :--- | :--- |
| **Autenticación unificada (Email/Password + Google OAuth)** | **Nativa.** Ambos flujos producen un `auth.uid()` real antes del formulario, permitiendo la misma sesión, el mismo guardado de borrador (`DRAFT`) y la misma consulta de estado (`PENDING`/`REJECTED`). | **Compleja y asimétrica.** Google OAuth crea `auth.users` en GoTrue al primer login; exigiría guardar tokens OAuth temporales sin usuario o mezclar dos flujos distintos (con y sin `auth.uid()`). |
| **Subida de fotos privadas a Supabase Storage** | **Segura por `auth.uid()`.** Bucket privado con prefijo `{auth.uid()}/{request_id}/...`; el aspirante autenticado sube vía Signed Upload URL emitida por BFF o RLS por `auth.uid()`. | **Riesgosa.** Sin `auth.users` no hay `auth.uid()`: requeriría subidas anónimas o tokens custom temporales, aumentando superficie de abuso y spam. |
| **Borradores (`DRAFT`) y reanudación en móvil** | **Sencilla.** El aspirante vuelve a abrir `apps/jat-driver`, inicia sesión y recupera su `DRAFT` o ve su estado `PENDING`/`REJECTED` con motivo. | **Frágil.** Requiere códigos mágicos/OTP adicionales o tokens de sesión propios fuera de Supabase Auth. |
| **Aislamiento de tablas operativas (`rides`, `drivers`, `profiles`)** | **Total.** `profiles.is_active = false` hace que `public.is_active_account()` devuelva `FALSE` en todas las tablas operativas y RLS actuales. | **Total**, pero a costa de duplicar autenticación para el aspirante. |
| **Protección contra enumeración / abuso** | Email confirmado en `signUp()` o token Google verificado + rate limit por IP/UID antes de crear/subir. | Requiere CAPTCHA/rate limit en endpoints públicos anónimos y verificación de email propia. |
| **Compatibilidad con `POST /api/admin/users` (`Mode B`)** | Reutiliza la lógica de promoción y `D-063` en un flujo atómico de aprobación sobre un `user_id` existente. | Requiere crear usuario GoTrue + perfil + driver en la aprobación, con riesgo de fallo parcial si el email ya existe en otro rol. |
| **Veredicto** | **RECOMENDADO.** | No recomendado para JATapp con Google OAuth + fotos privadas. |

---

## 3. Modelo de Estados (4 Capas Independientes)

Para evitar mezclar autenticación con autorización operativa, cada usuario/aspirante tiene cuatro estados desacoplados:

1. **Estado de Identidad (`auth.users`):**
   - `unverified` (`email_confirmed_at IS NULL`, solo email/password antes de confirmar correo).
   - `verified` (`email_confirmed_at IS NOT NULL`, o proveedor Google verificado).
2. **Estado de Perfil (`public.profiles`):**
   - `role`: inicialmente `'CLIENT_USER'` (rol neutro de menor privilegio mientras `is_active = false`), promovido a `'DRIVER'` únicamente al aprobar. *(Alternativa a evaluar en §19: mantener `'CLIENT_USER'` inactivo hasta aprobar vs agregar `'APPLICANT'` a `profiles_role_check`)*.
   - `is_active`: `false` durante todo el onboarding (`DRAFT`, `PENDING`, `IN_REVIEW`, `REJECTED`); `true` únicamente en `APPROVED` (o si el usuario ya tenía cuenta activa previa).
3. **Estado de Solicitud (`public.driver_registration_requests.status`):**
   - `DRAFT`: borrador editable por el aspirante.
   - `PENDING`: enviado y completo (todas las validaciones y fotos verificadas). En cola de revisión.
   - `IN_REVIEW`: tomado por un revisor (`SUPERVISOR`/`ADMIN`/`SUPERADMIN`), opcional para bloquear ediciones o mostrar progreso.
   - `APPROVED`: aprobado; `drivers` creado con `movil_number`; solicitud inmutable.
   - `REJECTED`: rechazado con `rejection_reason`; el aspirante puede ver el motivo y opcionalmente crear/reabrir una nueva revisión según política aprobada.
   - `CANCELLED`: cancelado por el usuario o expirado por limpieza de borradores antiguos.
4. **Estado Operativo (`public.drivers.status`):**
   - No existe fila en `public.drivers` hasta `APPROVED`.
   - Al aprobar: se crea fila en `public.drivers` con `movil_number` asignado (`D-063`) y `status = 'offline'` (o `'available'` según regla operativa; se recomienda `'offline'` para que el motoquero se ponga en línea al iniciar turno).

```
[Sin cuenta] --(Email signUp / Google OAuth)--> [auth.users + profiles(is_active=false, role='CLIENT_USER')]
                                                            |
                                              (Crea/Edita formulario + fotos)
                                                            v
                                                    [Request: DRAFT]
                                                            |
                                              (POST /submit: valida 100% campos + fotos en Storage)
                                                            v
                                                   [Request: PENDING]
                                                            |
                                    +-----------------------+-----------------------+
                                    | (Admin toma)                                  | (Rechazo directo)
                                    v                                               v
                            [Request: IN_REVIEW]                           [Request: REJECTED]
                                    |                                      (is_active=false, cutoff=now())
                    +---------------+---------------+
                    | (Aprueba + D-063)             | (Rechaza)
                    v                               v
           [Request: APPROVED]             [Request: REJECTED]
   (profiles: role='DRIVER', is_active=true,       (is_active=false)
    cutoff=now(); drivers: INSERT + movil_number)
```

---

## 4. Arquitectura de Identidad y Endurecimiento de `handle_new_user()`

### Problema actual confirmado en Discovery 01
- `public.handle_new_user()` actualmente lee `NEW.raw_user_meta_data->>'role'` y permite asignar `'OPERATOR'` o `'DRIVER'` desde metadata controlada por el cliente, además de insertar `is_active = true` por defecto de columna.

### Diseño propuesto
1. **Endurecer `public.handle_new_user()`:**
   - Ignorar completamente `raw_user_meta_data->>'role'` y `is_active`.
   - Insertar siempre `role = 'CLIENT_USER'`, `is_active = false`, `must_change_password = false` (o `COALESCE` solo cuando provenga de flujo backend autorizado vía `upsert` posterior).
   - Extraer únicamente datos informativos seguros (`full_name` desde `raw_user_meta_data->>'full_name'` o `'name'` de Google, `avatar_url` si aplica).
2. **Preservar flujos existentes sin regresiones:**
   - **`POST /api/admin/users` (`apps/jat-app/app/api/admin/users/route.ts`):** ya ejecuta inmediatamente `supabaseAdmin.from('profiles').upsert({ id: newUserId, role: targetRole, ... })` después de `createUser()`. Solo debe asegurarse de incluir explícitamente `is_active: true` en ese `upsert` para que las cuentas creadas por un administrador nazcan activas.
   - **Invitaciones corporativas (`/api/company/invitations` / `accept-invitation`):** verificar/asegurar en implementación que su `upsert` establezca explícitamente `role: 'CLIENT_USER', is_active: true`.
3. **Resolución de usuario con cuenta previa (ej. `CLIENT_USER` activo que quiere ser `DRIVER`):**
   - Si `profiles.is_active = true` y `profiles.role != 'DRIVER'`, **no** se debe desactivar su cuenta actual durante el borrador ni promoverlo automáticamente; su solicitud requiere revisión y **decisión explícita** (bloquear doble rol en misma cuenta o permitir promoción explícita por `ADMIN`/`SUPERADMIN` con advertencia). Se recomienda inicialmente rechazar o bloquear en `/api/onboarding/driver/*` si el usuario ya tiene `role IN ('SUPERADMIN','ADMIN','SUPERVISOR','OPERATOR','DRIVER')`, y decidir si un `CLIENT_USER` activo puede solicitar cambio a `DRIVER` o debe usar un correo distinto (ver §19).

---

## 5. Arquitectura de Solicitudes (`driver_registration_requests`)

- **Tabla dedicada y extensible:** `public.driver_registration_requests` (o `public.user_registration_requests` con `requested_role TEXT NOT NULL DEFAULT 'DRIVER'` + `payload JSONB` / columnas tipadas para `DRIVER`).
- **Recomendación:** usar columnas tipadas obligatorias para `DRIVER` (integridad SQL, índices únicos parciales en `national_id` y `moto_plate` para solicitudes activas, y consultas rápidas en `/admin/users`) más `requested_role TEXT NOT NULL DEFAULT 'DRIVER'` y `metadata JSONB` para extensibilidad futura a otros roles.
- **Unicidad de solicitud activa por usuario:**
  - `UNIQUE (user_id) WHERE status IN ('DRAFT', 'PENDING', 'IN_REVIEW')` — un aspirante solo puede tener una solicitud abierta a la vez.
- **¿Por qué BFF en lugar de PostgREST directo para el aspirante?**
  - Porque `public.is_active_account()` exige `profiles.is_active = true`. Si un aspirante inactivo consultara PostgREST directamente, sus políticas RLS (y futuras consultas cruzadas) quedarían bloqueadas o exigirían debilitar `is_active_account()`.
  - Con BFF (`/api/onboarding/driver/*`), `requireOnboardingApplicant()` valida el JWT con `supabaseAdmin.auth.getUser(token)`, comprueba que el usuario no está bloqueado/baneado y opera con `supabaseAdmin` únicamente sobre el `user_id` del token. Las tablas operativas (`rides`, `drivers`, `profiles`, `driver_settlements`) **no se tocan** ni cambian su RLS.

---

## 6. Flujo Google OAuth (`apps/jat-driver`)

1. **Inicio de sesión / registro con Google:**
   - Flutter ejecuta `supabase.auth.signInWithOAuth(OAuthProvider.google, redirectTo: 'com.motojat.driver://login-callback', ...)` con **PKCE** habilitado.
   - El `redirectTo` debe registrarse explícitamente en Supabase Auth (`Redirect URLs`) para Staging y Producción.
   - Supabase GoTrue crea o recupera el usuario en `auth.users` con identidad `google` (`email_verified = true` por Google).
2. **Prevención de Account Takeover (secuestro de cuenta por email):**
   - Mantener **deshabilitada** la vinculación automática insegura si existiera un usuario previo con contraseña sin verificación, o depender exclusivamente de la verificación estricta de email de GoTrue (Google siempre entrega `email_verified: true`; además en `handle_new_user()` no se otorgan privilegios).
   - Si un usuario con cuenta `ADMIN`/`OPERATOR`/`DRIVER` existente inicia sesión con Google usando el mismo email: el backend consulta `profiles` por `user.id`:
     - Si `is_active = true` y `role = 'DRIVER'`: entra directo al shell operativo de Driver.
     - Si `is_active = true` y `role IN ('SUPERADMIN','ADMIN','SUPERVISOR','OPERATOR','CLIENT_USER')`: la app móvil muestra pantalla informativa de que esa cuenta pertenece a otro rol/portal y ofrece cerrar sesión (o seguir flujo definido si es `CLIENT_USER`).
     - Si `is_active = false`: entra al flujo de Onboarding Driver (recuperando su `DRAFT`/`PENDING`/`REJECTED` o iniciando el formulario).
3. **Convergencia obligatoria al formulario completo:**
   - Completar Google OAuth **nunca** convierte al usuario en `DRIVER`. Solo lo autentica como aspirante (`is_active = false`) y lo lleva al mismo formulario único de `DRIVER`.

---

## 7. Flujo Email / Password (`apps/jat-driver`)

1. **Registro:**
   - El aspirante ingresa email y contraseña (política mínima: `>= 8` caracteres, validación de formato) en Flutter.
   - `supabase.auth.signUp(email, password, emailRedirectTo: ...)` con confirmación de email **obligatoria** antes de emitir sesión operativa / habilitar el envío del formulario.
   - `handle_new_user()` crea `profiles(id, role='CLIENT_USER', is_active=false)`.
2. **Verificación y login:**
   - Mientras `email_confirmed_at IS NULL`, no puede subir fotos ni enviar solicitud (`requireOnboardingApplicant()` exige `email_confirmed_at != null`).
   - Tras confirmar correo e iniciar sesión (o al volver del deep link de verificación), entra exactamente al mismo flujo `/onboarding/driver` que Google OAuth.
3. **Recuperación de contraseña:**
   - Reutiliza el flujo estándar de Supabase (`resetPasswordForEmail`) con deep link móvil seguro y actualización de `token_valid_after` si cambia contraseña.

---

## 8. Formulario Completo `DRIVER` y Validaciones (Frontend + Backend)

Basado en `DRIVER_SELF_REGISTRATION_ONBOARDING_DISCOVERY.md` y el contrato de `public.drivers`:

### Campos obligatorios para pasar de `DRAFT` a `PENDING`
| Bloque | Campo | Validación Frontend & Backend |
| :--- | :--- | :--- |
| **Datos personales** | `full_name` | String `3..120` chars, normalizado (trim/espacios). |
| | `national_id` (CI / DNI) | String alfanumérico normalizado `5..20` chars; único entre solicitudes `PENDING`/`IN_REVIEW`/`APPROVED` y `drivers` activos (si existe columna). |
| | `birth_date` | Fecha válida; edad mínima `>= 18` años calculada en servidor (`UTC`/zona local Bolivia `-04:00`). |
| | `phone` | Formato teléfono válido (`8..15` dígitos); normalizado E.164 o local BO. |
| | `blood_type` | Enum estricto: `O+`, `O-`, `A+`, `A-`, `B+`, `B-`, `AB+`, `AB-`. |
| **Fotos privadas** | `driver_photo_path` | Archivo existente en bucket privado `driver-onboarding-docs` bajo `{user_id}/{request_id}/...`; MIME `image/jpeg` o `image/png` o `image/webp`; tamaño `<= 5 MB`. |
| | `moto_photo_path` | Archivo existente en bucket privado `driver-onboarding-docs` bajo `{user_id}/{request_id}/...`; MIME `image/jpeg`/`png`/`webp`; tamaño `<= 5 MB`. |
| **Datos de motocicleta** | `moto_brand` | String `2..50` chars. |
| | `moto_model` | String `1..50` chars. |
| | `moto_displacement_cc` | Entero `50..2500` cc. |
| | `moto_plate` | Placa normalizada uppercase sin espacios extra (`4..15` chars); verificada contra duplicados en `drivers.vehicle_plate` y solicitudes activas. |
| **Contacto de emergencia** | `emergency_contact_name` | String `3..120` chars. |
| | `emergency_contact_phone` | Teléfono válido (`8..15` dígitos), distinto al teléfono del aspirante (recomendado). |
| | `emergency_contact_relation` | String/enum controlado (`Madre`, `Padre`, `Cónyuge`, `Hermano/a`, `Otro`, etc.). |

### Campos opcionales / pendientes de decisión de negocio (§19)
- Licencia de conducir (número, categoría, vencimiento, foto), SOAT (vigencia, foto), documento de propiedad/RUAT, color y año de moto: **no** se exigen como bloqueantes hasta aprobación expresa del negocio. Si se aprueban después, el esquema `driver_registration_requests` puede añadir columnas o leer `metadata JSONB` sin romper el flujo.

### Regla de integridad en transición `DRAFT -> PENDING`
- El endpoint `POST /api/onboarding/driver/submit` (y la RPC transaccional) **rechaza** (`422 Unprocessable Entity`) cualquier envío si falta **al menos un** campo obligatorio o si `storage.objects` no confirma la existencia real de `driver_photo_path` y `moto_photo_path` pertenecientes al `user_id` del solicitante.

---

## 9. Storage Privado, URLs Firmadas y Protección de Datos Sensibles

1. **Nuevo bucket privado:** `driver-onboarding-docs` (`public = false`, `file_size_limit = 5242880` [5 MB], `allowed_mime_types = ['image/jpeg', 'image/png', 'image/webp']`).
   - Reutiliza el patrón verificado en Staging para `company-contracts` (`public = false`). No usar `avatars` porque `avatars` es `public = true`.
2. **Convención de rutas:** `{user_id}/{request_id}/driver_photo.{ext}` y `{user_id}/{request_id}/moto_photo.{ext}`.
3. **Acceso de subida (aspirante):**
   - El BFF `/api/onboarding/driver/upload-url` verifica sesión (`requireOnboardingApplicant()`), valida `kind IN ('driver_photo','moto_photo')`, `contentType` y `sizeBytes <= 5MB`, y genera una **Signed Upload URL** (`createSignedUploadUrl`) con TTL corto (`60–120 s`) para la ruta exacta del usuario. El aspirante nunca escribe rutas arbitrarias.
4. **Acceso de lectura (revisores en `/admin/users`):**
   - Nunca exponer URLs públicas ni rutas permanentes.
   - El BFF `/api/admin/driver-requests/[id]/attachments` valida RBAC (`SUPERADMIN`/`ADMIN`/`SUPERVISOR` + `requireActiveApiUser()`) y genera **Signed Read URLs** con TTL corto (`60–120 s`) solo bajo demanda al abrir el detalle de la solicitud.
5. **Privacidad y retención:**
   - `blood_type`, `national_id`, teléfono de emergencia y fotos son datos personales/sensibles: solo visibles en `/admin/users` para roles autorizados (`SUPERADMIN`, `ADMIN`, `SUPERVISOR`); **no** deben exponerse en listados públicos, ni en `OPERATOR`, ni en `CLIENT_USER`, ni en logs/telemetría.
   - En rechazo definitivo o limpieza de `DRAFT` abandonados (`> 30` días), programar purga de archivos en Storage.

---

## 10. Flujo de Aprobación y Rechazo en `/admin/users`

1. **Cola de solicitudes en `/admin/users`:**
   - Nueva pestaña o sección **"Solicitudes de Motoqueros"** visible exclusivamente para roles con permiso de crear/gestionar `DRIVER` (`SUPERADMIN`, `ADMIN`, `SUPERVISOR`).
   - Lista filtrable por estado (`PENDING`, `IN_REVIEW`, `APPROVED`, `REJECTED`), mostrando nombre, CI, teléfono, placa, cilindrada, fecha de envío y estado.
2. **Vista de detalle:**
   - Muestra todos los datos personales, contacto de emergencia, datos de motocicleta y las 2 fotos mediante Signed Read URLs temporales.
   - Incluye selector de `movil_number` conforme a `D-063`:
     - **Automático** (por defecto: siguiente disponible).
     - **Manual** (número positivo disponible, validado contra `drivers.movil_number`).
3. **Aprobación atómica (`POST /api/admin/driver-requests/[id]/approve` -> RPC `approve_driver_registration_request`):**
   - Verifica `requireActiveApiUser()` + `canAssignTargetRole(actorRole, 'DRIVER')` (`SUPERADMIN`, `ADMIN`, `SUPERVISOR`).
   - Bloqueo optimista/fila (`SELECT ... FOR UPDATE` + `WHERE status IN ('PENDING', 'IN_REVIEW')`): **impide doble aprobación concurrente** (si otro admin ya aprobó, retorna `409 Conflict`).
   - Actualiza `public.profiles`: `role = 'DRIVER'`, `is_active = true`, `full_name`, `phone`, `token_valid_after = now()` (o `GREATEST(COALESCE(token_valid_after, 0), EXTRACT(EPOCH FROM now())::bigint)` si se desea forzar re-emisión limpia de JWT).
   - Inserta en `public.drivers`: `profile_id`, `movil_number` (`D-063`), `vehicle_type = 'Moto'`, `vehicle_plate = moto_plate`, `vehicle_brand`, `vehicle_model`, `vehicle_displacement_cc`, `status = 'offline'`, etc.
   - Marca la solicitud `status = 'APPROVED'`, `reviewed_by = actor_id`, `reviewed_at = now()`, `assigned_movil_number`.
   - Registra evento en `public.user_lifecycle_audit_log`.
4. **Rechazo (`POST /api/admin/driver-requests/[id]/reject`):**
   - Exige `rejection_reason` obligatorio (`10..500` chars).
   - Marca `status = 'REJECTED'`, `reviewed_by`, `reviewed_at`, `rejection_reason`.
   - Mantiene `profiles.is_active = false`, actualiza `token_valid_after` si corresponde, y registra en `user_lifecycle_audit_log`.

---

## 11. Integración con Matriz RBAC y Confirmación sobre `REQUESTER`

- **Roles reales verificados en Staging (`profiles_role_check`) y `types/database.types.ts`:**
  `SUPERADMIN`, `ADMIN`, `SUPERVISOR`, `OPERATOR`, `DRIVER`, `CLIENT_USER`.
- **Confirmación sobre `REQUESTER`:** `REQUESTER` **no es un rol de `profiles`**; es un sub-rol funcional de cliente corporativo (`CLIENT_USER`) en el portal de empresas (`company_users`). No requiere cambios en `profiles_role_check`.
- **Alineación con `apps/jat-app/lib/rbac/user-management.ts`:**
  - `canAccessUserManagement`: permite `SUPERADMIN`, `ADMIN`, `SUPERVISOR`.
  - `getCreatableRolesForActor`:
    - `SUPERADMIN` -> `['ADMIN', 'SUPERVISOR', 'OPERATOR', 'DRIVER', 'CLIENT_USER']` (nunca `SUPERADMIN`).
    - `ADMIN` -> `['SUPERVISOR', 'OPERATOR', 'DRIVER', 'CLIENT_USER']`.
    - `SUPERVISOR` -> `['OPERATOR', 'DRIVER', 'CLIENT_USER']`.
    - `OPERATOR`, `DRIVER`, `CLIENT_USER` -> `[]`.
  - Por tanto, **`SUPERADMIN`, `ADMIN` y `SUPERVISOR`** pueden aprobar o rechazar solicitudes de `DRIVER` usando exactamente `canAssignTargetRole(actor.role, 'DRIVER')`. `OPERATOR`, `DRIVER` y `CLIENT_USER` reciben `403 Forbidden`.
- **Extensibilidad a otros roles en el futuro:**
  - `driver_registration_requests` (o `user_registration_requests`) con `requested_role` permite validar dinámicamente `canAssignTargetRole(actor.role, req.requested_role)` en el backend de aprobación, manteniendo la jerarquía intacta sin reescribir la cola ni los endpoints.

---

## 12. Compatibilidad con FASE 05 (`session_id`, `token_valid_after`, Logout Global)

1. **`requireActiveApiUser()` (`apps/jat-app/lib/auth/require-active-user.ts`):**
   - **No se relaja** para rutas operativas ni administrativas (`21` rutas actuales siguen exigiendo `is_active === true` y validación de `token_valid_after` + `session_id`).
   - Los endpoints de onboarding (`/api/onboarding/...`) usan un guard separado (`requireOnboardingApplicant()`), que valida `getUser(token)`, `email_confirmed_at != null` y `is_active === false` (o estado permitido) + `is_session_valid_for_cutoff`, sin abrir acceso a rutas operativas.
2. **Transición de estado al aprobar (`PENDING -> APPROVED`):**
   - Al promover a `DRIVER` (`is_active = true`), si la RPC actualiza `token_valid_after = now()`, cualquier sesión antigua anterior al corte queda invalidada en PostgREST/BFF y el móvil renueva limpiamente su sesión (o se re-autentica) obteniendo acceso operativo inmediato sin residuos de sesión previa. *(Nota: si se prefiere que la sesión actual del móvil pase a operativa tras hacer `refreshSession()`, la actualización de `token_valid_after` debe usar el mismo criterio de `FASE05` para no invalidar la sesión recién refrescada, o bien dejar `token_valid_after` sin cambio en aprobación ya que el usuario no tenía privilegios previos y reservar el cutoff para rechazo/revocación/cambio de contraseña).*
3. **Rechazo o baja posterior (`REJECTED` / `deactivate_driver`):**
   - Fija `profiles.is_active = false` y actualiza `token_valid_after` (o registra revocación), bloqueando de inmediato PostgREST (`is_active_account()`), RPCs, Realtime y BFF.
4. **Logout global en `apps/jat-driver` durante onboarding:**
   - Un aspirante en pantalla de "Solicitud en revisión" puede cerrar sesión usando el mismo flujo `POST /api/auth/logout` + `SignOutScope.local` + limpieza de `SecureSessionStorage`.

---

## 13. Riesgos y Mitigaciones

| Riesgo | Impacto | Mitigación |
| :--- | :--- | :--- |
| **1. `handle_new_user()` acepta `role` en metadata** | Crítico (escalación de privilegios a `DRIVER`/`OPERATOR` al registrarse). | Endurecer `handle_new_user()` **antes** de habilitar auto-registro o Google OAuth: forzar `role = 'CLIENT_USER'`, `is_active = false`. |
| **2. Doble aprobación simultánea por dos admins** | Alto (duplicado en `drivers` o colisión de `movil_number`). | RPC transaccional con `SELECT ... FOR UPDATE` + `WHERE status IN ('PENDING','IN_REVIEW')` + `UNIQUE(profile_id)` en `drivers`. |
| **3. Carga de fotos arbitrarias o sin validar** | Alto (spam en Storage, archivos corruptos o ajenos). | Bucket privado + Signed Upload URL emitida por BFF con ruta `{user_id}/{request_id}/...`, límite `5 MB`, verificación de existencia en `storage.objects` al hacer `submit`. |
| **4. Exposición de datos sensibles (`blood_type`, CI, fotos)** | Alto (privacidad). | Cero lectura pública/anon; BFF con `requireActiveApiUser()` + RBAC (`SUPERADMIN`/`ADMIN`/`SUPERVISOR`) y Signed Read URLs de `60–120 s`. |
| **5. Aspirante usa mismo email que una cuenta administrativa existente** | Medio (confusión de UX o bloqueo de acceso). | Al autenticar en `apps/jat-driver`, verificar `profiles.role` e `is_active`; impedir crear solicitud sobre roles internos (`ADMIN`/`SUPERVISOR`/`OPERATOR`/`SUPERADMIN`). |
| **6. Desincronización de `POST /api/admin/users` o invitaciones tras cambiar `handle_new_user()`** | Alto (usuarios creados por admin quedarían inactivos). | Asegurar `is_active: true` explícito en el `upsert` de `POST /api/admin/users` y de aceptación de invitaciones corporativas. |

---

## 14. Diagramas de Flujo Completos

### Flujo A: Registro / Onboarding en `apps/jat-driver`
```
Usuario abre jat-driver
  ├── Elige "Continuar con Google" -> OAuth PKCE -> Callback -> Sesión válida
  └── Elige "Registrarse con Email" -> signUp() -> Confirma email -> Inicia sesión
        │
        ▼
  GET /api/onboarding/driver/status (Bearer JWT)
        ├── role='DRIVER' & is_active=true  ──> Shell Operativo (Inicio / Historial / Balance)
        ├── role interno activo             ──> Pantalla "Cuenta pertenece a otro rol" + Logout
        └── is_active=false                 ──> Flujo Onboarding:
              ├── sin solicitud / DRAFT     ──> Formulario completo + subida fotos (Signed URL)
              │                                  └── POST /submit -> status='PENDING'
              ├── PENDING / IN_REVIEW       ──> Pantalla "Solicitud en revisión" (auto-refresh / logout)
              └── REJECTED                  ──> Pantalla "Solicitud rechazada" + motivo
```

### Flujo B: Revisión y Aprobación en `/admin/users` (`apps/jat-app`)
```
SUPERADMIN / ADMIN / SUPERVISOR abre /admin/users -> Tab "Solicitudes Motoqueros"
  ├── GET /api/admin/driver-requests?status=PENDING
  ├── Abre detalle -> GET /api/admin/driver-requests/[id]/attachments (Signed URLs 90s)
  ├── Selecciona asignación de móvil (Auto / Manual D-063)
  ├── Clic "Aprobar" -> POST /api/admin/driver-requests/[id]/approve
  │     └── RPC atómica: lock fila -> profiles(DRIVER, active=true) -> drivers(INSERT + movil) -> audit log
  └── Clic "Rechazar" + motivo -> POST /api/admin/driver-requests/[id]/reject
        └── Actualiza REJECTED + rejection_reason -> audit log
```

---

## 15. Posibles Tablas y RPCs Futuras (Propuesta de Diseño — NO Ejecutar Aún)

1. **Tabla `public.driver_registration_requests`:**
   - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
   - `user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE`
   - `requested_role TEXT NOT NULL DEFAULT 'DRIVER'`
   - `status TEXT NOT NULL CHECK (status IN ('DRAFT','PENDING','IN_REVIEW','APPROVED','REJECTED','CANCELLED')) DEFAULT 'DRAFT'`
   - `full_name TEXT`, `national_id TEXT`, `birth_date DATE`, `phone TEXT`, `blood_type TEXT`
   - `driver_photo_path TEXT`, `moto_photo_path TEXT`
   - `moto_brand TEXT`, `moto_model TEXT`, `moto_displacement_cc INTEGER`, `moto_plate TEXT`
   - `emergency_contact_name TEXT`, `emergency_contact_phone TEXT`, `emergency_contact_relation TEXT`
   - `metadata JSONB NOT NULL DEFAULT '{}'::jsonb` (para documentos futuros opcionales)
   - `submitted_at TIMESTAMPTZ`, `reviewed_by UUID REFERENCES public.profiles(id)`, `reviewed_at TIMESTAMPTZ`, `rejection_reason TEXT`, `assigned_movil_number INTEGER`
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`
   - Índice único parcial: `(user_id) WHERE status IN ('DRAFT','PENDING','IN_REVIEW')`.
   - RLS estricta: habilitada con `DENY` por defecto para `anon` y `authenticated` operativo, o acceso exclusivamente vía BFF (`service_role`) + RPCs `SECURITY DEFINER` auditadas.
2. **RPCs transaccionales sugeridas:**
   - `public.submit_driver_registration_request(p_request_id UUID)` — valida completitud y estado `DRAFT -> PENDING`.
   - `public.approve_driver_registration_request(p_request_id UUID, p_actor_id UUID, p_movil_mode TEXT, p_movil_number INTEGER DEFAULT NULL)` — atómica con `FOR UPDATE`, `D-063`, `profiles` + `drivers` + `user_lifecycle_audit_log`.
   - `public.reject_driver_registration_request(p_request_id UUID, p_actor_id UUID, p_reason TEXT)` — atómica con `FOR UPDATE` + `user_lifecycle_audit_log`.

---

## 16. APIs / Contratos Propuestos (Next.js BFF `apps/jat-app`)

### Endpoints de Aspirante (Bearer JWT, `requireOnboardingApplicant()`)
- `GET /api/onboarding/driver/status`: retorna `{ accountState, role, isActive, request }` (sin datos sensibles de terceros).
- `PUT /api/onboarding/driver/draft`: crea o actualiza la solicitud en estado `DRAFT` (valida tipos/longitudes parciales).
- `POST /api/onboarding/driver/upload-url`: valida tipo/tamaño y emite Signed Upload URL en `driver-onboarding-docs` bajo `{user_id}/{request_id}/...`.
- `POST /api/onboarding/driver/submit`: verifica 100% campos obligatorios + existencia de 2 fotos en `storage.objects` y transiciona `DRAFT -> PENDING`.

### Endpoints Administrativos (`/admin/users`, `requireActiveApiUser()` + RBAC)
- `GET /api/admin/driver-requests`: lista paginada y filtrable por `status` (`SUPERADMIN`/`ADMIN`/`SUPERVISOR`).
- `GET /api/admin/driver-requests/[id]/attachments`: genera Signed Read URLs de `60–120 s` para foto de conductor y foto de moto.
- `POST /api/admin/driver-requests/[id]/approve`: ejecuta aprobación atómica + `D-063`.
- `POST /api/admin/driver-requests/[id]/reject`: exige motivo y marca `REJECTED`.

---

## 17. Archivos Existentes Reutilizables

| Archivo | Rol en la nueva arquitectura |
| :--- | :--- |
| `apps/jat-app/lib/rbac/user-management.ts` | Fuente única de verdad para jerarquía (`canAccessUserManagement`, `canAssignTargetRole`, `getCreatableRolesForActor`). |
| `apps/jat-app/lib/auth/require-active-user.ts` | Guard BFF para endpoints administrativos (`/api/admin/driver-requests/*`) y referencia de patrón Bearer/Cookie + `token_valid_after` + `session_id`. |
| `apps/jat-app/app/api/admin/users/route.ts` | Patrón de validación `D-063` (`movil_number` auto/manual), `drivers` insert y rollback; requiere asegurar `is_active: true` en su `upsert`. |
| `apps/jat-app/app/(dashboard)/admin/users/` (y vistas asociadas) | UI administrativa existente donde integrar la cola de solicitudes. |
| `apps/jat-driver/lib/features/auth/` | `AuthController`, `SecureSessionStorage`, `HttpBffAuthService` (`logoutGlobal` + `SignOutScope.local`). |
| `apps/jat-driver/lib/core/router/` | `router.dart` para enrutar entre `/login`, `/onboarding/driver`, `/onboarding/pending` y el shell operativo `/home`. |

---

## 18. Migraciones Futuras Necesarias (Planificación — NO Creadas Aún)

1. **Migración 1 — Hardening de identidad (`handle_new_user()`):**
   - Actualizar `public.handle_new_user()` para ignorar `raw_user_meta_data->>'role'` e insertar `role = 'CLIENT_USER'`, `is_active = false`.
2. **Migración 2 — Tabla `driver_registration_requests` + índices + RLS + bucket `driver-onboarding-docs`:**
   - Crear tabla, constraints, índices únicos parciales (`user_id`, `national_id`, `moto_plate`) y bucket privado + políticas Storage.
3. **Migración 3 — RPCs de flujo (`submit`, `approve` con `D-063`, `reject`) y auditoría:**
   - Crear funciones `SECURITY DEFINER` con `SET search_path = public, auth`, `REVOKE ALL FROM PUBLIC` y `GRANT EXECUTE` restringido según corresponda (`service_role` si se invoca desde BFF).
4. **Migración 4 (Opcional según decisión §19):**
   - Ajuste a `profiles_role_check` o columnas adicionales de documentos (Licencia/SOAT/RUAT) si el negocio aprueba hacerlos obligatorios.

---

## 19. Decisiones Aprobadas por el Usuario (`D-064` – `D-070`)

Las 6 recomendaciones de diseño más el requisito de aprobación atómica fueron **expresamente aprobadas** el 22/12/2026 y registradas en `AIProjectMemory/DECISIONS.md`:

1. **`D-064` (`D1`) — Identidad temporal del solicitante:** Mantener `profiles.role = 'CLIENT_USER'` con `is_active = false` (sin agregar `APPLICANT` a `profiles_role_check`), sin acceso a funciones de `CLIENT_USER` y operando solo vía BFF `/api/onboarding/driver/*`.
2. **`D-065` (`D2`) — Documentación obligatoria MVP:** Exigir exclusivamente los campos base (personales + grupo sanguíneo + 2 fotos privadas + datos de moto + contacto de emergencia). Licencia, SOAT, documento de propiedad y color quedan fuera de esta primera versión.
3. **`D-066` (`D3`) — Reenvío después del rechazo:** Permitido mediante nuevo intento (`attempt_number` incremental) preservando el historial de solicitudes rechazadas (`rejection_reason`, `reviewed_by`, `reviewed_at`).
4. **`D-067` (`D4`) — Separación `CLIENT_USER` y `DRIVER`:** En el MVP, un `CLIENT_USER` activo existente debe usar una cuenta independiente; sin promoción automática. Soporte multi-rol queda documentado para evolución futura.
5. **`D-068` (`D5`) — Estado inicial del motoquero:** Todo `DRIVER` aprobado vía onboarding inicia con `drivers.status = 'offline'`.
6. **`D-069` (`D6`) — Google OAuth en Staging:** Autorizada la preparación en el plan de implementación (PKCE, sin credenciales en repo), convergiendo en el mismo formulario sin sustituir datos obligatorios.
7. **`D-070` (`D7`) — Aprobación atómica:** Única operación transaccional en PostgreSQL (`approve_driver_registration_request`) con rollback total ante cualquier fallo.

---

## 20. Recomendación Arquitectónica Final (Consolidada)

Arquitectura consolidada bajo **Modelo A** (`auth.users` + `profiles(is_active=false, role='CLIENT_USER')` + `public.driver_registration_requests` + BFF `/api/onboarding/driver/*` + bucket privado `driver-onboarding-docs` + RPC atómica `approve_driver_registration_request` con `D-063` y `status='offline'` en `/admin/users`), cuya secuencia detallada de ejecución por bloques se encuentra en `AIProjectMemory/FASE07B_IMPLEMENTATION_PLAN.md`.

---

**Confirmación de cumplimiento `READ-ONLY`:** En esta sesión no se modificó código fuente, no se ejecutaron escrituras SQL, no se modificaron migraciones, RLS, usuarios ni configuraciones de Google/Supabase, y no se realizaron commits, push ni despliegues.
