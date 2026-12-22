# ANDROID_DRIVER_AND_ONBOARDING_DISCOVERY.md
## Línea Base Técnica Consolidada — Android Driver Core & Driver Onboarding (`FASE 02`)

- **Fecha de consolidación:** `2026-12-15`
- **Baseline Git:** `staging` @ `e744ff56b5e61a7acbabcaba537a65cf2653df45`
- **Fuentes consolidadas:**
  1. `AUD-2026-12-15-ANDROID-FASE02-IMPLEMENTATION-DISCOVERY` (Android Driver Core)
  2. `AUD-2026-12-15-ANDROID-DRIVER-ONBOARDING-DISCOVERY` (Driver Onboarding)
  3. `STAGING_CATALOG_VERIFICATION_PACKAGE_FINAL.md` (Paquete SQL `V0–V5`)
- **Estado de verificación por ambiente:**
  - `LOCAL_CODE_VERIFIED` (código y migraciones de `apps/jat-app` inspeccionados en modo `READ-ONLY`)
  - `STAGING_CATALOG_VERIFICATION = PREPARED`
  - `STAGING_EXECUTION = PENDING`
  - `PRODUCTION_VERIFICATION = NOT_PERFORMED`

> **Advertencia de evidencia:** Los hallazgos de este documento provienen del código fuente y migraciones locales. Ninguna hipótesis local debe considerarse confirmada en Supabase Staging hasta ejecutar en modo `READ-ONLY` el paquete `V0–V5`.

---

## 1. Android Driver Core (`AUD-2026-12-15-ANDROID-FASE02-IMPLEMENTATION-DISCOVERY`)

### 1.1 Decisiones Aplicables
- **`D-055` (Auth Móvil Dual Transport):** Web conserva cookies `HttpOnly`; Android recibe `access_token` y `refresh_token` en JSON vía Supabase Auth/GoTrue como único proveedor de identidad (sin JWT propio ni tabla paralela de sesiones). Preserva login por NIT, alias o correo, rate limit `M-01`, `is_active`, rol, `must_change_password` (sin acceso normal ni `temp_token` impropio) y revocación/bloqueo efectivo ante desactivación.
- **`D-056` (Opción A — Despacho Directo):** Central asigna directamente (`assign_ride_driver_atomic`); notificación FCM informativa y gestión vía transiciones autorizadas existentes. Sin ofertas, aceptación, rechazo ni selección automática en v1; mantener separación conceptual asignación/notificación/ejecución.
- **`D-060` (Multiperfil, Seguridad PostgreSQL y Separación de Responsabilidades):** App multiperfil con `DRIVER` como primer rol; seguridad aplicada en PostgreSQL (RLS, `GRANT`/`REVOKE`, privilegios por columna y triggers existentes sin duplicación); `ride_timeline` solo lectura directa para `DRIVER` y escrituras únicamente vía RPCs existentes como `update_ride_status_atomic` (sin `advance_ride_status`); prohibido `SUPABASE_SERVICE_ROLE_KEY` o lógica financiera duplicada en Flutter.

### 1.2 Hallazgos Vigentes y Corregidos (`LOCAL_CODE_VERIFIED`)

| ID | Componente / Archivo | Hallazgo Comprobado | Estado / Evidencia | Impacto Android Driver |
| :--- | :--- | :--- | :---: | :--- |
| **`H-A01`** | `app/api/auth/login/route.ts:17-187`, `lib/services/corporate-identity.ts:103-269`, `lib/security/login-rate-limiter.ts:193-413` | Login valida M-01 L1+L2, NIT/alias/correo, `is_active`, rol y `must_change_password`, pero **solo emite cookies SSR** (`:175-177`) y no entrega `access_token`/`refresh_token` en JSON. | `NEEDS_FIX` · `LOCAL_CODE_VERIFIED` | Bloqueante para login móvil (`D-055`). |
| **`H-A02`** | `lib/auth/require-active-user.ts:21-135`, `lib/supabase/server.ts:5-38` | `requireActiveApiUser` lee sesión exclusivamente de cookies (`cookieStore.getAll()`); no soporta `Authorization: Bearer <jwt>`. | `NEEDS_FIX` · `LOCAL_CODE_VERIFIED` | Bloqueante para BFF móvil (`force-password-change`, registro FCM). |
| **`H-A03`** | `app/api/auth/force-password-change/route.ts:13-190`, `middleware.ts:239-244` | `force-password-change` llama `requireActiveApiUser` y vuelve a llamar `createServerClient().auth.getUser()` (`:21-28`); verifica `currentPassword` con cliente `persistSession: false` y actualiza `must_change_password = false`. | `NEEDS_FIX` · `LOCAL_CODE_VERIFIED` | Adaptar a `Bearer` para que `DRIVER` cambie contraseña inicial sin `temp_token`. |
| **`H-A04`** | `app/api/admin/users/[userId]/route.ts:171-238`, `20261202000001:360-383` | `deactivate` aplica `ban_duration: '876000h'` en GoTrue y `is_active = FALSE` + `token_valid_after = clock_timestamp()` vía `apply_user_lifecycle_mutation`, **sin llamar `auth.admin.signOut`**. | `IMPLEMENTED` *(depende de cutoff)* · `LOCAL_CODE_VERIFIED` | Todo endpoint `Bearer` y toda RPC/RLS debe validar `is_active` + `token_valid_after` frente a `iat`. |
| **`H-B01`** | `public.profiles` (`20260904000000:27-35`, `20261014000002`, `20261202000001:18-25`) | **Corregido respecto a FASE 01:** la columna `email` **no existe** en `public.profiles`. | `IMPLEMENTED` · `LOCAL_CODE_VERIFIED` | Elimina supuesto riesgo de auto-edición de `email` en `profiles`. |
| **`H-B02`** | `protect_profile_security_columns()` & `enforce_profile_update_security()` (`20261202000001:186-262`) | **Corregido respecto a FASE 01:** `protect_profile_security_columns()` ya bloquea (`42501`) desde `authenticated`/`anon` las 9 columnas sensibles (`must_change_password`, `password_changed_at`, `is_active`, `token_valid_after`, `deactivated_*`, `reactivated_*`); `enforce_profile_update_security()` protege `role`. 3 triggers sin duplicidad. | `IMPLEMENTED` · `LOCAL_CODE_VERIFIED` | `token_valid_after` e `is_active` están protegidas por trigger; verificar en Staging (`V4-01`/`V4-03`). |
| **`H-B03`** | `profiles_update_policy` (`20261202000001:426-444`) | `full_name`, `phone` y `avatar_url` son auto-editables por `DRIVER`; no existen `GRANT UPDATE(col)` explícitos en migraciones. | `NEEDS_VALIDATION` · `LOCAL_CODE_VERIFIED` | Evaluar privilegios columnares tras verificar catálogo Staging (`V3-02`, `V3-04`). |
| **`H-C01`** | `ride_timeline_select_policy` (`20261202000002:217-230`) | `DRIVER` lee eventos de sus carreras asignadas o filas donde `actor_id = auth.uid()`. | `IMPLEMENTED` · `LOCAL_CODE_VERIFIED` | Reutilizable en Flutter para historial de carrera. |
| **`H-C02`** | `ride_timeline_insert_policy` (`20261202000002:233-246`) | Permite `INSERT` directo de `DRIVER` sobre carreras asignadas e incluso con `actor_id IS NULL`; sin `REVOKE INSERT` para `authenticated`. *(En TS, `addTimelineEvent` solo se llama desde Central en `rides.ts:239,391,450`).* | `NEEDS_FIX` · `LOCAL_CODE_VERIFIED` | Viola `D-060`; restringir `INSERT` directo a Central y mantener escrituras `DRIVER` vía RPCs. |
| **`H-D01`** | `set_driver_availability_atomic` (`20261210000002:21-85`), `assign_ride_driver_atomic` (`20261009120001:11-164`), `update_ride_status_atomic` (`20261125000002:371-603`), `request_ride_surcharge_atomic` (`20261029000001:116-254`) | `set_driver_availability_atomic` valida `is_active_account()`. En cambio, `assign_ride_driver_atomic`, `update_ride_status_atomic` y `request_ride_surcharge_atomic` leen `profiles.role` **sin llamar `is_active_account()` ni validar `token_valid_after`** (y las dos primeras hacen `COALESCE(v_user_role, 'OPERATOR')`). | `NEEDS_FIX` · `LOCAL_CODE_VERIFIED` | Un `DRIVER` desactivado con JWT vigente podría operar `update_ride_status_atomic` o `request_ride_surcharge_atomic` hasta expirar el token. |
| **`H-E01`** | `app/(dashboard)/driver/page.tsx:105-131`, `customers`/`companies` RLS (`20261209000002`, `20261202000002`) | Joins `customer:customers` y `company:companies` retornan `null` para `DRIVER` por RLS; todos los campos operativos requeridos ya existen en `rides` (salvo `customer.phone`). | `PARTIAL` · `LOCAL_CODE_VERIFIED` | Flutter debe consumir columnas de `public.rides` sin pedir acceso amplio a `customers`/`companies`. |
| **`H-E02`** | `isRideTicketEligible` (`lib/services/tickets.ts:566-590`), `resolve_effective_company_contract` (`20261014000001:419-485`) | `resolve_effective_company_contract` lanza `42501` para `DRIVER` y `customers` está bloqueada por RLS; `isRideTicketEligible` siempre devuelve `false` en cliente para `DRIVER`, aunque `update_ride_status_atomic` sí valida `'Ticket'` server-side. | `NEEDS_FIX` · `LOCAL_CODE_VERIFIED` | Requiere RPC estrecha `SECURITY DEFINER` (`check_ride_ticket_eligible`) retornando solo boolean. |
| **`H-F01` / `H-F02`** | `lib/services/driver-settlements.ts:516-657`, `create_driver_settlement_atomic` (`20261123000002:260-307`) | **No existe RPC `get_driver_cash_summary` en migraciones.** El cálculo TS (`gross * 0.80`) difiere del redondeo por carrera de `create_driver_settlement_atomic` (`SUM(ROUND(total_fare * 0.80, 2))`) y consulta `corporate_tickets` (bloqueada por RLS para `DRIVER`). | `NEEDS_FIX` · `LOCAL_CODE_VERIFIED` | Crear RPC SQL `get_driver_cash_summary` alineada 1:1 con `create_driver_settlement_atomic` (cero cálculo 80/20 en Dart). |
| **`H-F03`** | `driver_settlements` & `driver_settlement_items` (`20261202000002:132-154`, `driver/balance/page.tsx`) | `DRIVER` lee sus propios settlements e items históricos por RLS (snapshots 80/20 inmutables). `driver_obligation_events` bloqueada para `DRIVER`. | `IMPLEMENTED` · `LOCAL_CODE_VERIFIED` | Reutilizable en Flutter (evitar join a `profiles` de admins). |
| **`H-G01`** | FCM / Push (`apps/jat-app`) | `0` tablas, endpoints o código Firebase/FCM existentes; Realtime en `rides` pendiente confirmar `REPLICA IDENTITY` en Staging. | `MISSING` · `LOCAL_CODE_VERIFIED` | Implementar `device_tokens` + envío FCM servidor en fase dedicada (`FASE 03`). |

---

## 2. Driver Onboarding (`AUD-2026-12-15-ANDROID-DRIVER-ONBOARDING-DISCOVERY`)

### 2.1 Reglas del Flujo Objetivo
- **Sin registro abierto ni activación automática:** Los interesados envían solicitud desde Android (`PENDING`), sin crear cuenta `auth.users`/`profiles`/`drivers`, sin acceso operativo ni lectura de datos internos de MotoJAT, y sin asignar `movil_number` automáticamente.
- **Datos de solicitud:** Nombre completo, teléfono personal, documento de identidad; placa, marca/modelo y foto de motocicleta; foto del conductor; contacto de emergencia (nombre, teléfono, parentesco) y otros datos futuros. Distinción estricta entre **teléfono personal** y **`movil_number` operativo** asignado por MotoJAT.
- **Revisión WebApp (`Gestión de motoqueros → Solicitudes de alta`):** Exclusiva de `SUPERADMIN`, `ADMIN` y `SUPERVISOR` (consultar, revisar documento/fotos/contacto, aprobar asignando `movil_number`, rechazar con motivo o solicitar información adicional, todo auditado).
- **Activación transaccional:** Crear/habilitar identidad (`role = 'DRIVER'`, reglas de contraseña/`must_change_password`), vincular con `drivers` existente (sin duplicar registros ni regenerar numeración) y habilitar acceso a Android.

### 2.2 Hallazgos Clave y Brechas (`LOCAL_CODE_VERIFIED`)

1. **Esquema `public.drivers` y `profile_id` (`20260904000000:38-49`):**
   - `drivers.profile_id` es **nullable y no tiene restricción `UNIQUE`** en PostgreSQL (permite filas operativas sin perfil vinculado, pero tampoco impide duplicidad si no se agrega índice único parcial `WHERE profile_id IS NOT NULL`).
   - No existen columnas de documento de identidad, contacto de emergencia ni rutas de documentos privados.
2. **Numeración operativa y `trg_drivers_assign_movil` (`20261006000000:17-61`):**
   - Existe `idx_drivers_active_movil_unique ON public.drivers (movil_number) WHERE status != 'baja'`.
   - **Hallazgo crítico:** El trigger `BEFORE INSERT` `trg_drivers_assign_movil` (`assign_next_movil_number_trigger()`) adquiere `pg_advisory_xact_lock(987654321)` y **sobrescribe incondicionalmente `NEW.movil_number`** con el menor entero libre en todo `INSERT`.
   - Consecuencia: si el motoquero ya tiene fila en `drivers`, se debe **vincular (`UPDATE`)** sin hacer `INSERT`; si el motoquero usa un `movil_number` operativo fuera de BD sin fila previa en `drivers`, el trigger actual impediría insertar ese número salvo que se adapte para respetar un `NEW.movil_number` explícito autorizado.
3. **Storage Privado (`lib/services/storage.ts`, `20260922000002`, `app/api/admin/backups/`):**
   - `avatars` es público y sin migración RLS (no apto para fotos/documentos de identidad).
   - `company-contracts` y `system-backups` son `public = false` con RLS / subida server-side y `createSignedUrl` efímero (patrón reutilizable para un bucket privado `driver-onboarding-docs`).
4. **Provisión de Cuentas y RBAC (`app/api/admin/users/route.ts`, `lib/rbac/user-management.ts`, `20261209000001/03`):**
   - `POST /api/admin/users` tiene Modo A (full create, deja `must_change_password = FALSE` por defecto) y Modo B (`complete_driver_profile`).
   - `lib/rbac/user-management.ts` habilita `SUPERADMIN | ADMIN | SUPERVISOR` para `DRIVER`, pero `drivers_insert_policy` (`20260907000001:356-360`) excluye a `SUPERVISOR` en RLS directo; por ello la aprobación debe ejecutarse vía BFF (`supabaseAdmin`) + RPC `SECURITY DEFINER` que autorice a los 3 roles.
   - Patrones reutilizables: `auth_provisioning_state` (`company_invitations`), `HybridPostgresLoginRateLimiter` (`20261206000001`, anti-abuso L1+L2 por IP/teléfono/CI) y `user_lifecycle_audit_log`.

---

## 3. Verificación de Catálogo en Supabase Staging (`STAGING_CATALOG_VERIFICATION_PACKAGE_FINAL.md`)

- **Estado formal:**
  - `STAGING_CATALOG_VERIFICATION = PREPARED`
  - `STAGING_EXECUTION = PENDING`
  - `PRODUCTION_VERIFICATION = NOT_PERFORMED`
- **Cobertura por bloques (`V0–V5`, exclusivamente `SELECT`, sin ejecución aún):**
  - **Bloque 0 (`V0-01A/B`, `V0-02`):** Conteo total, primera/última migración frente al baseline `77` (`20261214000004`) e inventario real de tablas (incluyendo ausencia de `driver_onboarding*`).
  - **Bloque 1 (`V1-01..03`):** Columnas de `profiles`, `drivers`, `ride_timeline`, constraints y `idx_drivers_active_movil_unique` / `drivers.profile_id`.
  - **Bloque 2 (`V2-01A/B`, `V2-02A/B`):** RLS, `FORCE RLS` y `REPLICA IDENTITY` separados entre tablas de negocio (`public`) y `storage.objects`/`storage.buckets` (`storage`).
  - **Bloque 3 (`V3-01..05`):** ACL explícitas (`PUBLIC` OID `0` vía `aclexplode`), privilegios efectivos vía `has_table_privilege()`, `has_column_privilege()` y membresías directas (`pg_auth_members`) sobre roles reales (`anon`, `authenticated`, `service_role`, aclarando herencia desde `PUBLIC` y límites sobre transitividad).
  - **Bloque 4 (`V4-01..04`):** Triggers activos, inventario de funciones `SECURITY DEFINER` con `proconfig`, `proacl` (`PUBLIC` OID `0`), `has_function_privilege(..., p.oid, 'EXECUTE')` por sobrecarga, `pg_get_functiondef` (evaluando referencias reales si falta `search_path`) y verificación de presencia/ausencia (`get_driver_cash_summary` = `MISSING_IN_CATALOG` esperado).
  - **Bloque 5 (`V5-01..03`):** Configuración de `storage.buckets`, claves en `user_permissions` y publicación `supabase_realtime`.
- **Limitaciones no verificables vía SQL:** Route Handlers Next.js (`D-055`), variables de entorno Vercel (FCM), configuración GoTrue/TTL y entrega runtime de Realtime/FCM.

---

## 4. Protocolo Operativo Consolidado para Futuras Implementaciones (`IDP` + Actualización Continua)

1. **Antes de cualquier nueva funcionalidad (Descubrimiento Incremental):**
   1) Ejecutar `BRAIN_BOOT`; 2) Leer inventario relacionado; 3) Identificar decisiones aplicables; 4) Identificar componentes reutilizables; 5) Consultar hallazgos/evidencias existentes; 6) Verificar únicamente los componentes afectados; 7) Identificar cambios de esquema/contratos; 8) Realizar análisis incremental de impacto; 9) Actualizar Brain tras implementar y validar.
2. **Cuándo repetir auditoría completa:** Solo ante cambios mayores de arquitectura, migración de infraestructura, inconsistencias entre código y ambiente desplegado, incidentes de seguridad, pérdida de confiabilidad de evidencias o cambios transversales multi-módulo.
3. **Regla de Actualización Continua:** Toda implementación autorizada debe registrar en ProjectBrain qué se implementó, qué se reutilizó, qué cambió, migraciones aplicadas, pruebas ejecutadas, ambiente verificado, hallazgos cerrados, pendientes y nuevas decisiones aprobadas. Ningún componente pasa a `IMPLEMENTED` sin evidencia de validación acorde a su alcance.
