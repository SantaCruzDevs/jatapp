# FASE 07B — BLOQUE 2: REPORTE DE IMPLEMENTACIÓN (BFF NEXT.JS Y ADMINISTRACIÓN WEB)

- **Fecha:** `2026-12-22`
- **Estado:** **`COMPLETED`**
- **Rama / HEAD:** `staging` · `b51bcb5c7ab2be3c79db2cdc2b1c2ee020d430cc`
- **Entornos validados:** Local (`tsc`, `eslint`, `next build`, servidor `:3105`) + Supabase Staging (`sfasatzcowqwrtgsbagh`)
- **Producción (`kttrzfwgccsukwkgogox`), `apps/jat-demo` y Android Bloque 3:** Intactos / no tocados. Sin commits, `git push` ni deployments.

---

## 1. Arquitectura de Seguridad y Guards

- **`apps/jat-app/lib/auth/require-onboarding-applicant.ts`:**
  - `requireOnboardingApplicant(context, req)`: Dual Transport (`Bearer` o Cookie SSR), verifica JWT con `supabaseAdmin.auth.getUser()`, exige `email_confirmed_at != null`, perfil existente con `role === 'CLIENT_USER'`, `is_active === false`, sin baja administrativa (`deactivated_at IS NULL && deactivation_reason IS NULL`), y compatibilidad FASE 05 (`token_valid_after`, `session_id`). Bloquea con `403` cuentas activas (`DRIVER`, `CLIENT_USER`, internos).
  - `createUserScopedClient(ctx)`: instancia cliente Supabase con el JWT del usuario para invocar RPCs `SECURITY DEFINER` respetando `auth.uid()`.
- **`apps/jat-app/lib/onboarding/driver-request-validation.ts`:**
  - `sanitizeDraftPayload()`: validación de longitudes, formato CI, edad `>= 18`, teléfono `8..15` dígitos, `blood_type`, `moto_displacement_cc` (`50..2500`), placa uppercase, y contacto de emergencia.
  - `mapOnboardingRpcError()`: traduce errores de RPC sin exponer detalles internos de PostgreSQL.
- `requireActiveApiUser()`, `is_active_account()`, FASE 05 y RBAC existente permanecen intactos.

---

## 2. Endpoints BFF Implementados (`apps/jat-app/app/api/`)

### Onboarding de Solicitante (`/api/onboarding/driver/*`)
1. **`GET /api/onboarding/driver/status`** (`status/route.ts`): retorna estado actual, número de intento, datos de borrador, fecha de envío y motivo de rechazo únicamente del solicitante autenticado.
2. **`PUT /api/onboarding/driver/draft`** (`draft/route.ts`): crea o actualiza `DRAFT`; tras `REJECTED` crea un nuevo intento (`attempt_number + 1`, `previous_request_id`); rechaza `409` si la solicitud ya está `PENDING`/`IN_REVIEW`/`APPROVED`.
3. **`POST /api/onboarding/driver/upload-url`** (`upload-url/route.ts`): valida `kind IN ('driver_photo','moto_photo')`, `contentType IN ('image/jpeg','image/png','image/webp')` y `sizeBytes` (`1..5MB`); genera Signed Upload URL en `driver-onboarding-docs` bajo `{userId}/{requestId}/{kind}.{ext}`; bloquea con `409` si la solicitud no está en `DRAFT`.
4. **`POST /api/onboarding/driver/submit`** (`submit/route.ts`): invoca `public.submit_driver_registration_request(p_request_id)` como `auth.uid()`.

### Administración (`/api/admin/driver-requests/*` — `SUPERADMIN`, `ADMIN`, `SUPERVISOR`)
5. **`GET /api/admin/driver-requests`** (`route.ts`): bandeja paginada con filtros (`PENDING`, `IN_REVIEW`, `APPROVED`, `REJECTED`, `ALL`), búsqueda controlada, ordenamiento y listado real de `availableZones` desde `public.drivers`.
6. **`GET /api/admin/driver-requests/[id]`** (`[id]/route.ts`): detalle completo + historial de intentos del solicitante + `availableZones` + Signed Read URLs de `90 s` para ambas fotografías.
7. **`POST /api/admin/driver-requests/[id]/approve`** (`[id]/approve/route.ts`): exige `zone` obligatorio (`2..100` chars, sin default inventado), `movil_mode` (`auto`/`manual` `D-063`) e invoca `public.approve_driver_registration_request(p_request_id, p_zone, p_movil_mode, p_movil_number)`.
8. **`POST /api/admin/driver-requests/[id]/reject`** (`[id]/reject/route.ts`): exige `reason` (`10..500` chars) e invoca `public.reject_driver_registration_request(p_request_id, p_reason)`.

---

## 3. Interfaz Administrativa Web (`apps/jat-app`)

- **`apps/jat-app/components/admin/DriverRequestsPanel.tsx`** + integración en **`apps/jat-app/app/(dashboard)/admin/users/page.tsx`** (pestaña **"Solicitudes Motoqueros"**):
  - Bandeja con búsqueda, filtro por estado y paginación.
  - Modal de detalle organizado en Información Personal, Motocicleta, Contacto de Emergencia, Fotografías (Signed URLs temporales de `90 s`) e Historial de Intentos.
  - Aprobación con selector obligatorio de zona (desde `availableZones`, sin preseleccionar `Centro` ni `Sin asignar`), modo `D-063` (`auto`/`manual`), confirmación explícita y bloqueo de doble envío.
  - Rechazo con motivo obligatorio (`>= 10` chars) y confirmación explícita.

---

## 4. Pruebas y Verificaciones Ejecutadas

- **TypeScript / ESLint / Build:** `npx tsc --noEmit` (`0`), `npx eslint` sobre los 12 archivos de Bloque 2 (`0` errores) y `npm run build` (`next build` `45/45` rutas, `FINAL_BUILD=0`).
- **Suite HTTP y Seguridad Staging ([test_f07b_b2_http_and_security.mjs](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-app/scripts/test_f07b_b2_http_and_security.mjs)):** **`HTTP_F07B_B2_ALL_PASS`**:
  - Seguridad BFF (`401` sin sesión, `403` para `DRIVER`/activo/desactivado/`OPERATOR`/`CLIENT_USER`, `200` `SUPERVISOR`/`ADMIN`, `401` sesión revocada FASE 05).
  - Flujo solicitante (`status`, `draft` incompleto, `submit` `422`, `upload-url` `400` MIME/`>5MB` y `200` válido + `PUT` real a Storage, `submit` `200` `PENDING`, bloqueo `409` post-envío).
  - Flujo administrativo (`GET` bandeja y detalle con Signed Read URLs `200`, `reject` `400`/`200`, reenvío `attempt 2`, `approve` `400` sin zona/inválida, `200` válido `offline` + `D-063` + `Equipetrol`, doble aprobación `409`).
- **Integridad final Staging (`sfasatzcowqwrtgsbagh`):** `auth.users = 39`, `public.profiles = 39`, `public.drivers = 21`, `driver_registration_requests = 0`, `storage.objects (driver-onboarding-docs) = 0`, `audit_onboarding_total = 0`.

---

## 5. Hallazgos Pendientes

- La UI Web `/admin/users` fue validada en compilación (`next build` + `eslint` + `tsc`) y mediante pruebas HTTP directas contra todos sus endpoints; la interacción visual en navegador de `/admin/users` con un usuario `ADMIN` sobre solicitudes sintéticas se validará junto con el E2E integral tras el Bloque 3 (Android).
