# FASE 08 — ETAPA 6A: AUDITORÍA DIFERENCIAL DE HALLAZGOS
## JATapp Mobile Corporate Experience

- **Fecha:** `2026-12-26`
- **Modalidad:** `READ-ONLY` (sin cambios de código, migraciones, datos ni Staging/Producción)
- **Rama / HEAD:** `staging` @ `e732a2ac94f345bace19b8d49f7a88453fb1ae77`
- **APK Auditado:** `apps/jat-driver/build/app/outputs/flutter-apk/app-debug.apk` (`SHA-256: 88FEA2D49FC9A8A491FB26B40513DDC0E5C3FE69A2B9575603FAA74E2A4D58BC`)
- **Estado de `apps/jat-app`:** Sin cambios locales pendientes.
- **Estado de `apps/jat-driver`:** Cambios locales de Etapa 3 pendientes de commit (`router.dart`, `env_config.dart`, `corporate_*`, `corporate_experience_test.dart`).
- **Baseline Supabase Staging (`sfasatzcowqwrtgsbagh`):** Limpio tras Etapa 5 (`auth_users = 42`, `profiles = 42`, `companies = 3`, `company_users = 8`, `drivers = 21/21`, `rides = 3`, `ride_quotes = 0`, `driver_quote_reservations = 0`, `qa_f08_e5_records = 0`).
- **Dictamen Final:** **`READY FOR REMEDIATION DESIGN APPROVAL`**

---

## 1. Auditoría F08-E5-01 — `observations` en Creación de Carrera

### Causa confirmada (evidencia directa)
1. **Capa que exige `observations`:** Both `POST /api/company/rides` (`apps/jat-app/app/api/company/rides/route.ts:49,101-103`) y `createCorporateRide()` (`apps/jat-app/lib/services/corporate-rides.ts:299,345,375-378`) exigen `observations` (o `delivery_notes`) no vacío tras `.trim()`.
2. **Por contrato vs accidental:** Es **obligatorio por contrato BFF/servicio** (`"Validates mandatory non-empty fields: pickup, destination, cargo, recipient, instructions"`). Si llega `null`, `""` o solo espacios, `.trim()` queda vacío y el BFF responde `HTTP 400` (`"Las instrucciones u observaciones de entrega son obligatorias."`).
3. **Capa PostgreSQL (`20261226000002_f08_b4b_fix_create_corporate_ride_rpc.sql:18`):** `p_observations TEXT DEFAULT NULL` es nullable en SQL, pero `corporate-rides.ts:455` compone la cadena estructurada `"Destinatario: ... | Instrucciones: ... | Solicitante: ... | Pago: ..."`.
4. **Origen del defecto:** Exclusivamente en **Flutter UI/DTO** (`CorporateRideRequestScreen` etiqueta el campo como `Observaciones (opcional)` sin `validator`, y `CreateCorporateRideInput.toJson()` omite `'observations'` cuando está vacío).

### Solución propuesta
- Hacer obligatorio el campo en `CorporateRideRequestScreen` (etiqueta `"Observaciones / instrucciones de entrega"`, `validator` exigiendo texto no vacío) y enviar siempre `'observations': observations!.trim()` en `CreateCorporateRideInput.toJson()`. Sin cambios en BFF ni SQL.

---

## 2. Auditoría F08-E5-02 — `driver = null` en `GET /api/company/rides/[id]` vs `active-sync`

### Causa confirmada (evidencia directa)
1. En `T-10`, `rides.driver_id` existía (`07e0f338-...`) y el conductor `#997` estaba activo (`status = assigned`).
2. `getCorporateRideDetails()` (`apps/jat-app/lib/services/corporate-rides.ts:977-995`) ejecuta con `supabaseUser` (`CLIENT_USER` bajo RLS) un join PostgREST embebido:
   `driver:drivers ( id, movil_number, vehicle_type, vehicle_plate, profile:profiles ( full_name, phone ) )`.
3. En Staging (`pg_policies`), **`drivers_select_policy`** permite `SELECT` únicamente a `SUPERADMIN`, `ADMIN`, `SUPERVISOR`, `OPERATOR` o `profile_id = auth.uid()`, y **`profiles_select_policy`** restringe `CLIENT_USER` a su propio `id = auth.uid()`. Por tanto, PostgREST devuelve **siempre `driver: null`** para `CLIENT_USER`.
4. En cambio, `GET /api/company/rides/active-sync` invoca `get_corporate_active_rides_sync()` (`20261226000001:1427-1520`), que es **`SECURITY DEFINER`** (`OWNER TO postgres`) con validación interna de `D-039` y retorna `d.movil_number AS driver_movil_number`.
5. **Riesgo de exposición detectado:** `getCorporateRideDetails()` intentaba consultar `profile:profiles ( full_name, phone )`, exponiendo potencialmente `phone` si RLS se relajara. **Nunca se debe abrir `drivers_select_policy` ni `profiles_select_policy` a `CLIENT_USER`.**

### Solución propuesta
- Crear una RPC `SECURITY DEFINER` mínima (ej. `get_corporate_ride_assigned_driver(p_ride_id UUID)`) con `OWNER TO postgres` y `SET search_path = public, pg_temp`, que valide `auth.uid()`, `is_active_account()`, `CLIENT_USER`, membresía activa en `company_users` y aislamiento `D-039` (`PRIMARY_ADMIN` o `REQUESTER` dueño de la carrera/sucursal), devolviendo **únicamente** `{ id, movil_number, vehicle_type, vehicle_plate, full_name }` (sin `phone`, sin CI/documentos, sin otros motoqueros).
- `getCorporateRideDetails()` elimina el join embebido `driver:drivers(..., profile:profiles(...))` y adjunta el DTO mínimo desde esa RPC cuando `ride.driver_id` no sea nulo.

### Hallazgo adicional detectado en la auditoría diferencial (para aprobación conjunta)
- En `apps/jat-app/lib/services/corporate-rides.ts:1022` y `20261226000001:1482`, el estado pendiente en `ride_quotes.quote_status` es **`'PENDING_RESPONSE'`** (no `'PENDING'`).
- En Flutter (`corporate_ride_models.dart:115` y `corporate_ride_detail_screen.dart:288`), actualmente se evalúa `quoteStatus == 'PENDING'`, lo cual impediría mostrar los botones `Aceptar cotización` / `Rechazar` en vivo sobre Staging si `quoteStatus` llega como `'PENDING_RESPONSE'`. Se propone aceptar `quoteStatus == 'PENDING_RESPONSE' || quoteStatus == 'PENDING'` en Flutter.

---

## 3. Auditoría F08-E5-03 — Branding `"JAT Driver"` vs **JATapp Mobile**

| Ubicación | Texto actual | Tipo | Tratamiento propuesto |
|---|---|---|---|
| `apps/jat-driver/android/app/src/main/AndroidManifest.xml:6` | `android:label="jat_driver"` | Launcher Android | Cambiar a `"JATapp Mobile"` |
| `apps/jat-driver/lib/app/app.dart:83` | `title: 'JAT Driver'` | Título App | Cambiar a `'JATapp Mobile'` |
| `apps/jat-driver/lib/app/router.dart:244` | `Text('JAT Driver')` (`_SplashScreen`) | Splash UI | Cambiar a `'JATapp Mobile'` |
| `apps/jat-driver/lib/features/auth/presentation/login_screen.dart:128,134` | `'JAT Driver'` / `'Acceso exclusivo para motoqueros MotoJAT'` | Login UI | Cambiar a `'JATapp Mobile'` / `'Acceso móvil MotoJAT'` |
| `apps/jat-driver/lib/features/home/presentation/driver_home_screen.dart:50` | `Text('JAT Driver')` | AppBar `DRIVER` | Cambiar a `'JATapp Mobile'` |
| `app.dart:23`, `AndroidManifest.xml:63`, `applicationId`, `apps/jat-driver`, paquete `jat_driver` | Identificadores técnicos | Técnico | **Mantener intactos** |

---

## 4. Diseño de Prueba Real — `T-08` (Expiración de Reserva de 10 Minutos)

1. Preparar actores sintéticos `QA_F08_E5_*` (`PRIMARY_ADMIN`, `OPERATOR`, `DRIVER` `#997` disponible, empresa con `favorite_drivers_enabled = true`).
2. `PRIMARY_ADMIN` solicita carrera fuera de tarifario con favorito `#997` (`t = 0`).
3. Confirmar `active_reservation.status = 'ACTIVE'` (`reservation_expires_at = t + 10 min`).
4. Esperar **3 minutos** reales (`t = 3 min`) y luego `OPERATOR` emite cotización vía `quote_ride_fare_atomic(..., p_expires_in_minutes => 15)` (vence en `t = 18 min`, garantizando cotización vigente cuando expire la reserva en `t = 10 min`).
5. Esperar hasta `t = 10 min 20 s` (expiración real de la reserva sin alterar timestamps).
6. Confirmar en `GET /api/company/rides/[id]` que la cotización sigue vigente y `active_reservation` expiró.
7. `PRIMARY_ADMIN` acepta la cotización (`POST /api/company/rides/[id]/quote-response`, `ACCEPT`).
8. Verificar: `HTTP 200`, `fare_status = 'confirmed'`, `reservation_outcome = 'EXPIRED'`, `assigned_on_accept = false`, `ride_status = 'pending'`.
9. `OPERATOR` asigna manualmente `#997` con `assign_ride_driver_atomic` y se verifica reflejo en `active-sync` / detalle Android.
10. Limpieza controlada de todos los registros sintéticos.

---

## 5. Matriz de Remediación Consolidada

| ID | Causa raíz | Archivos afectados | Capas | Riesgo | Solución propuesta | Pruebas | Regresión | Migración | Seguridad |
|---|---|---|---|---|---|---|---|---|---|
| **F08-E5-01** | Flutter marca `observations` como opcional mientras BFF lo exige obligatorio | `corporate_ride_request_screen.dart` | Flutter | Bajo | Hacer obligatorio `observations` en UI y DTO | Widget test + E2E | Corporate | No | Sin impacto |
| **F08-E5-02** | `getCorporateRideDetails` usa join PostgREST bloqueado por `drivers_select_policy` / `profiles_select_policy` | Nueva migración RPC + `corporate-rides.ts` | DB + BFF | Medio | RPC `SECURITY DEFINER` con `D-039` y DTO mínimo sin `phone` | PG17 + BFF + E2E | `DRIVER` / Corporate | **Sí** | Mantiene `drivers`/`profiles` cerradas; elimina proyección `phone` |
| **F08-E5-03** | Textos visibles heredados `"JAT Driver"` | `AndroidManifest.xml`, `app.dart`, `router.dart`, `login_screen.dart`, `driver_home_screen.dart` | Flutter / Android | Bajo | Actualizar textos visibles a `"JATapp Mobile"` | Widget tests + APK visual | `DRIVER` / Corporate | No | Sin impacto |
| **Extra (Audit)** | Flutter verifica `'PENDING'` en lugar de `'PENDING_RESPONSE'` en `CorporateRideQuote` | `corporate_ride_models.dart`, `corporate_ride_detail_screen.dart` | Flutter | Medio | Aceptar `'PENDING_RESPONSE'` (y `'PENDING'`) en `isPending` / `canRespond` | Unit + Widget + E2E | Corporate | No | Sin impacto |

**Dictamen Final:** **`READY FOR REMEDIATION DESIGN APPROVAL`**
