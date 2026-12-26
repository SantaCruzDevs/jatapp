# FASE 08 — ETAPA 6B: REMEDIACIÓN DE HALLAZGOS Y REGRESIÓN
## JATapp Mobile Corporate Experience

- **Fecha:** `2026-12-26`
- **Rama / HEAD:** `staging` @ `e732a2ac94f345bace19b8d49f7a88453fb1ae77` (cambios locales sin commit/push)
- **APK Staging recompilado:** `apps/jat-driver/build/app/outputs/flutter-apk/app-debug.apk` (`SHA-256: 7F32814D61D9682964C032FE0A081E7387A6E6F2DEB476E7532152E87A19B3CE`)
- **Supabase Staging:** `sfasatzcowqwrtgsbagh` (**`94/94` migraciones**, backup `staging_pre_f08_e6b_94.dump` `1,552,457` bytes, `SHA-256: 8F5B56574954247F5FBE01C4C7FAA643E36F79CB8891CA7D28DBC3B4FA5B4A2B`)
- **Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo`:** Intactos (`D-030`).
- **Dictamen Final:** **`PASS — FASE 08 CORPORATE EXPERIENCE REMEDIATED`**

---

## 1. Remediaciones Implementadas por Bloque

### Bloque 6B-1 — `F08-E5-01` (`observations` obligatorio)
- [corporate_ride_request_screen.dart](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-driver/lib/features/corporate/presentation/corporate_ride_request_screen.dart): Etiqueta cambiada a `'Observaciones obligatorias'`, validador contra vacío/espacios (`Ingresa las observaciones o instrucciones de entrega.`).
- [corporate_ride_models.dart](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-driver/lib/features/corporate/domain/corporate_ride_models.dart): `CreateCorporateRideInput.observations` requerido y serializado siempre con `.trim()`.

### Bloque 6B-2 — `F08-E5-02` (`driver` mínimo en detalle de carrera)
- Nueva migración [20261226000003_f08_e6b_corporate_ride_assigned_driver_rpc.sql](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-app/supabase/migrations/20261226000003_f08_e6b_corporate_ride_assigned_driver_rpc.sql) + rollback [20261226000003_f08_e6b_corporate_ride_assigned_driver_rpc_rollback.sql](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-app/supabase/migrations/rollback/20261226000003_f08_e6b_corporate_ride_assigned_driver_rpc_rollback.sql):
  - `public.get_corporate_ride_assigned_driver(p_ride_id UUID)` (`STABLE SECURITY DEFINER`, `OWNER TO postgres`, `REVOKE ALL` de `PUBLIC`/`anon`/`service_role`, `GRANT EXECUTE` a `authenticated`).
  - Valida `auth.uid()`, `is_active_account()`, `CLIENT_USER`, membresía activa en `company_users` y aislamiento `D-039` (`PRIMARY_ADMIN` / `REQUESTER` dueño de carrera/sucursal).
  - Retorna exclusivamente `{ driver_id, movil_number, full_name, vehicle_type, vehicle_plate }` (**sin `phone`**, sin documentos ni datos personales). `drivers` y `profiles` permanecen cerradas a `CLIENT_USER`.
- [corporate-rides.ts](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-app/lib/services/corporate-rides.ts): `getCorporateRideDetails()` elimina el join PostgREST bloqueado y consulta `get_corporate_ride_assigned_driver` cuando `row.driver_id` no es nulo.

### Bloque 6B-3 — `F08-E5-03` (Branding `"JATapp Mobile"`)
- Actualizados exclusivamente textos visibles en:
  - [AndroidManifest.xml](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-driver/android/app/src/main/AndroidManifest.xml#L6) (`android:label="JATapp Mobile"`)
  - [app.dart](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-driver/lib/app/app.dart#L83) (`title: 'JATapp Mobile'`)
  - [router.dart](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-driver/lib/app/router.dart#L244) (`_SplashScreen` `Text('JATapp Mobile')`)
  - [login_screen.dart](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-driver/lib/features/auth/presentation/login_screen.dart#L127-L135) (`'JATapp Mobile'` / `'Acceso móvil MotoJAT · Conductores y Empresas'`)
  - [driver_home_screen.dart](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-driver/lib/features/home/presentation/driver_home_screen.dart#L50) (`AppBar` `'JATapp Mobile'`)
- Preservados intactos: `applicationId` (`bo.motojat.jat_driver`), `apps/jat-driver`, paquete `jat_driver`, `MethodChannel` y canal FCM.

### Bloque 6B-4 — Hallazgo `quote_status` (`PENDING_RESPONSE` vs `PENDING`)
- [corporate_ride_models.dart](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-driver/lib/features/corporate/domain/corporate_ride_models.dart) y [corporate_ride_detail_screen.dart](file:///d:/Antigravity%20Projects/workspace/JATapp/apps/jat-driver/lib/features/corporate/presentation/corporate_ride_detail_screen.dart): `CorporateRideQuote.isPending` acepta `'PENDING_RESPONSE'` y `'PENDING'` (cuando `!isExpired`), manteniendo `ACCEPTED`, `REJECTED`, `EXPIRED` y estados desconocidos no accionables.

---

## 2. Evidencia de Regresión y Seguridad (Bloque 6B-5)

| Suite / Verificación | Resultado |
|---|---|
| `flutter analyze` (`apps/jat-driver`) | `0` errores, `0` warnings (`3` infos `prefer_initializing_formals`) |
| `flutter test` (`apps/jat-driver`) | **`107/107 PASS`** (incluye tests `6B-1` y `6B-4`) |
| `flutter build apk --debug` (Staging) | **`PASS`** (`apkBuildExit=0`, `SHA-256: 7F32814D...`) |
| `npx tsc --noEmit` (`apps/jat-app`) | **`PASS`** (`0` errores) |
| `npm run lint` (`apps/jat-app`) | **`PASS`** (`0` errores, `5` warnings preexistentes) |
| `npm run build` (`apps/jat-app`) | **`PASS`** (`47/47` páginas) |
| `test_f08_b4b_bff_contracts.mjs` | **`PASS`** (`F08_B4B_WEBAPP_CONTRACTS_PASS`) |
| `test_f08_b4b_sql_pg17.mjs` (PG17) | **`PASS`** (`F08_B4B_PG17_ALL_PASS`) |
| `test_f08_e6b_assigned_driver_pg17.mjs` (PG17) | **`PASS`** (`F08_E6B_PG17_ALL_PASS`: `PRIMARY_ADMIN`, `REQUESTER` propio, `REQUESTER` ajeno=0, otra empresa=0, inactivo=`42501`, `DRIVER`=`42501`, sin conductor=0, UUID arbitrario=0, sin `phone`, privilegios `f|f|t|f|t`, rollback OK) |

---

## 3. Staging y Prueba Real `T-08` (Bloque 6B-6)

- **Migración `94/94` aplicada en Staging:** `pub_exec=false`, `anon_exec=false`, `auth_exec=true`, `svc_exec=false`, `secdef=true`.
- **Secuencia `T-08` ejecutada con expiración real de 10 minutos:**
  - `T+0`: Carrera `30bb2cd0-3ae3-4825-a4d8-f36f25eaed35` con favorito `#997` (`reservationExpiresAt = 21:09:27Z`).
  - `T+3:00`: Cotización `3aa6d241-5c35-438c-af2e-35b94e068024` emitida con `p_expires_in_minutes = 10` (máximo permitido por `quote_ride_fare_atomic`; vigente hasta `21:12:28Z`).
  - `T+10:25`: Aceptación `POST /api/company/rides/30bb2cd0-.../quote-response` → **`HTTP 200`**, `fare_status = 'confirmed'`, `reservation_outcome = 'EXPIRED'`, `assigned_on_accept = false`, `ride_status = 'pending'`.
  - Asignación manual posterior por Central (`assign_ride_driver_atomic`) → `active-sync` `driver_movil_number = 997` y `get_corporate_ride_assigned_driver` retornando `{ movil_number: 997, full_name: 'QA_F08_E5 Driver Disponible', vehicle_type: 'Motocicleta', vehicle_plate: 'QA-997' }` (sin `phone`).
- **Limpieza post-`T-08`:** Baseline exacto restaurado (`42` `auth.users`, `42` `profiles`, `3` `companies`, `8` `company_users`, `21/21` `drivers`, `3` `rides`, `0` `ride_quotes`, `0` `driver_quote_reservations`, `qa_f08_e5_records = 0`).

**Dictamen Final:** **`PASS — FASE 08 CORPORATE EXPERIENCE REMEDIATED`**
