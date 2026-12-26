# FASE 08 — BLOQUE 2: IMPLEMENTACIÓN BACKEND DUAL TRANSPORT (NEXT.JS BFF)
## Acceso Corporativo, Invitaciones y Solicitud/Detalle/Ticket de Carreras en Staging

**Fecha:** 2026-12-25  
**Rama:** `staging`  
**HEAD de referencia:** `e4f4952d50046bfa50e0a1884c054fea30f79b3e` (cambios locales sin commit ni push, conforme a autorización)  
**Entorno validado:** Supabase Staging (`sfasatzcowqwrtgsbagh`)  
**Dictamen:** `BACKEND BLOQUE 2 PASS — READY FOR BLOCK 3 (FLUTTER) REVIEW`

---

## 1. Archivos Modificados y Creados

### Nuevos archivos (`apps/jat-app`)
1. `apps/jat-app/lib/supabase/user-scoped.ts`:
   - Helper compartido `getUserScopedSupabaseClient(accessToken, transport, context)` que crea un cliente Supabase autenticado con el `Bearer` token del usuario (sin `service_role`) cuando `transport === 'bearer'`, o reutiliza `createServerClient()` (cookies `HttpOnly`) cuando `transport === 'cookie'`.
2. `apps/jat-app/app/api/company/context/route.ts`:
   - Endpoint `GET /api/company/context` (Dual Transport) que valida `CLIENT_USER` activo, `assertPasswordChangeNotRequired`, membresía corporativa activa (`PRIMARY_ADMIN` | `REQUESTER`, rechazando `LEGACY_SHARED`), y devuelve `company`, `corporateRole`, `rootCompanyId`, `ticketAllowed`, `contractWarning`, `destinations`, `favoriteDrivers`, `favoriteDriversEnabled` y `userProfile` mínimo.
3. `apps/jat-app/app/api/company/rides/[id]/route.ts`:
   - Endpoint `GET /api/company/rides/[id]` (Dual Transport) para detalle y seguimiento de una carrera corporativa autorizada mediante `getCorporateRideDetails()` bajo RLS estricto (`D-039`, `D-053`).
4. `apps/jat-app/app/api/company/rides/[id]/ticket/route.ts`:
   - Endpoint `GET /api/company/rides/[id]/ticket` (Dual Transport) para comprobante digital JSON reutilizando `getCorporateRideDigitalTicket()` y `corporate_tickets_requester_v` (`D-039`, `D-053`, sin `settlement_id`).
5. `apps/jat-app/scripts/test_f08_b2_corporate_dual_transport.mjs`:
   - Suite de integración HTTP contra Supabase Staging (`sfasatzcowqwrtgsbagh`) para `PRIMARY_ADMIN`, `REQUESTER`, `DRIVER`, conflictos Dual Transport, invitaciones, `D-039` y `D-053`.

### Archivos modificados (`apps/jat-app`)
1. `apps/jat-app/lib/auth/require-active-user.ts`:
   - Añadida validación anti-conflicto Dual Transport: si llega `Authorization: Bearer <jwt>` y simultáneamente existe una cookie `sb-*` perteneciente a un `user.id` diferente, la petición es rechazada con HTTP `401` (`DUAL_TRANSPORT_IDENTITY_MISMATCH`).
2. `apps/jat-app/lib/services/corporate-rides.ts`:
   - `getCorporatePortalContext`, `createCorporateRide`, `getCompanyRides` y `getCorporateRideDigitalTicket` ahora aceptan `supabaseClient?: SupabaseClient` opcional (conservando `createServerClient()` por defecto para compatibilidad 100% con WebApp SSR).
   - Añadida función `getCorporateRideDetails(rideId, rootCompanyId, supabaseClient?)`.
3. `apps/jat-app/app/api/company/rides/route.ts`:
   - `POST` y `GET` ahora pasan `request` a `requireActiveApiUser('api/company/rides', request)` y operan exclusivamente con `getUserScopedSupabaseClient(...)` (RLS estricto, cero `service_role`).
4. `apps/jat-app/app/api/auth/accept-invitation/route.ts`:
   - Adaptado a Dual Transport:
     - `Cookie` (WebApp): mantiene lectura obligatoria de cookie `HttpOnly` `jat_invitation_token`.
     - `Bearer` (Android): valida JWT, rechaza si existe cookie `sb-*` de identidad distinta (`401 DUAL_TRANSPORT_IDENTITY_MISMATCH`), lee `{ token }` del body JSON y ejecuta `accept_company_invitation_atomic(p_raw_token)` con `supabaseUser`.
     - Mantiene todas las guardas de `CLIENT_USER`, `deactivated_at`, FASE 05 (`token_valid_after` + `session_id` + `is_session_valid_for_cutoff`).

---

## 2. Pruebas Ejecutadas y Resultados

### 2.1. Verificación Estática y Build (`apps/jat-app`)
- `npx tsc --noEmit`: **`PASS`** (`0` errores).
- `npm run lint`: **`PASS`** (`0` errores, `5` warnings preexistentes en `login/page.tsx` y `admin/users/page.tsx`).
- `npm run build`: **`PASS`** (`46/46` rutas compiladas incluyendo `/api/company/context`, `/api/company/rides`, `/api/company/rides/[id]`, `/api/company/rides/[id]/ticket` y `/api/auth/accept-invitation`).

### 2.2. Pruebas de Integración en Supabase Staging (`sfasatzcowqwrtgsbagh`)
Ejecutado `node scripts/test_f08_b2_corporate_dual_transport.mjs` contra `next start -p 3106` conectado a `https://sfasatzcowqwrtgsbagh.supabase.co`:
- **Resultado:** **`F08_BLOQUE2_STAGING_INTEGRATION_ALL_PASS`** (`ExitCode = 0`).
- Casos verificados en vivo:
  1. Emisión de invitación por `PRIMARY_ADMIN` vía cookie Web (`201`).
  2. Rechazo de conflicto Dual Transport (`Bearer` `REQUESTER` + cookie `PRIMARY_ADMIN` -> `401 DUAL_TRANSPORT_IDENTITY_MISMATCH`) tanto en `/api/auth/accept-invitation` como en `/api/company/context`.
  3. Rechazo de aceptación de invitación por `DRIVER` (`403`).
  4. Aceptación de invitación por `REQUESTER` vía `Bearer` + `{ token }` (`200`) y bloqueo anti-replay (`409`).
  5. `GET /api/company/context`: `401` sin auth, `403` para `DRIVER`, `200` para `PRIMARY_ADMIN` y `200` para `REQUESTER`.
  6. `POST /api/company/rides` vía `Bearer`: creación exitosa para `PRIMARY_ADMIN` y `REQUESTER` (`200`).
  7. `GET /api/company/rides` vía `Bearer` (`D-039`): `PRIMARY_ADMIN` visualiza ambas carreras; `REQUESTER` visualiza exclusivamente su propia carrera.
  8. `GET /api/company/rides/[id]` y `GET /api/company/rides/[id]/ticket` vía `Bearer` (`D-039`, `D-053`): `REQUESTER` obtiene `200` en su carrera/ticket (sin `settlement_id`) y `404` al consultar la carrera/ticket del otro miembro; `PRIMARY_ADMIN` obtiene `200` en ambas.
- **Limpieza Staging verificada:** `leftover_companies = 0`, `leftover_rides = 0` y usuarios sintéticos `qa_f08_*@motojat.test` eliminados (`6` usuarios residuales de corridas abortadas previas también limpiados).

---

## 3. Riesgos Pendientes y Siguiente Paso

- **Riesgos:** Ninguno bloqueante en Backend. No se requirieron migraciones SQL (`0` cambios en esquema/RLS). No se ejecutaron commits, push ni deploy a Vercel Preview todavía.
- **Siguiente paso:** Esperar revisión y autorización expresa del usuario para iniciar el **Bloque 3 (Flutter — Arquitectura Multiperfil, `AppSession`, Invitaciones / App Links y UI Corporativa MVP)**.
