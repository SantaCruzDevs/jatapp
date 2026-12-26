# FASE 08 — ETAPA 7: SMOKE TEST FINAL ANDROID — JATapp Mobile

- **Fecha:** `2026-12-26`
- **APK Auditado:** `apps/jat-driver/build/app/outputs/flutter-apk/app-debug.apk`
- **SHA-256:** `7F32814D61D9682964C032FE0A081E7387A6E6F2DEB476E7532152E87A19B3CE` (coincide 100% con el esperado)
- **Entornos:** `emulator-5554` + `https://staging.motojat.santacruzdevs.com` + Supabase Staging (`sfasatzcowqwrtgsbagh`, `94/94`)
- **Código modificado:** Ninguno (Producción y `apps/jat-demo` intactos; sin commits/push/deploy)
- **Dictamen Final:** **`PASS WITH NON-BLOCKING ISSUES`**

---

## 1. FASE A — Verificación del APK (`PASS`)

| Verificación | Resultado | Evidencia |
|---|---|---|
| SHA-256 | **PASS** | `7F32814D61D9682964C032FE0A081E7387A6E6F2DEB476E7532152E87A19B3CE` (`MATCH=True`) |
| `applicationId` / Launcher | **PASS** | `bo.motojat.jat_driver`, `application-label:'JATapp Mobile'`, `MainActivity` |
| Endpoints embebidos | **PASS** | `HAS_STAGING_SUPA=True` (`sfasatzcowqwrtgsbagh.supabase.co`), `HAS_STAGING_BFF=True` (`staging.motojat.santacruzdevs.com`), `PROD_URL_PRESENT=False` |
| Instalación y arranque en `emulator-5554` | **PASS** | `adb install -r` → `Success`; arranque limpio sin crash |

---

## 2. FASE B — Branding `JATapp Mobile` (`PASS`)

- **Launcher (`AndroidManifest.xml`):** `application-label:'JATapp Mobile'` verificado por `aapt2`.
- **Login Screen (`emulator-5554`):** Captura [qa_f08_e7_login.png](file:///C:/Users/Murichi/.gemini/antigravity/brain/ad14f20f-202e-4b97-9d62-e15171d8ccde/qa_f08_e7_login.png) confirma **`JATapp Mobile`**, **`Acceso móvil MotoJAT · Conductores y Empresas`** y badge **`AMBIENTE: STAGING`**, sin textos `"JAT Driver"`.
- **Splash / AppBar / Home DRIVER:** Verificados en código y pruebas `flutter test` (`107/107 PASS`); identificadores técnicos (`bo.motojat.jat_driver`, `apps/jat-driver`, `jat_driver`, `MethodChannel`, canal FCM) preservados intactos.

---

## 3. FASES C, D, E y F — Resultados por Perfil y Flujo

| Bloque | Resultado | Evidencia |
|---|---|---|
| **FASE C — `PRIMARY_ADMIN` + `observations` + Detalle Conductor** | **PASS (BFF/RPC) / PARTIAL UI** | `POST /api/company/rides` rechaza `observations: "   "` (`HTTP 400`) y acepta texto válido (`0b1fbd78-...`, Bs. 28.00); RPC `get_corporate_ride_assigned_driver` retorna `{ driver_id, movil_number: 997, full_name, vehicle_type, vehicle_plate }` **sin `phone`**. *Observación:* `GET /api/company/rides/[id]` remoto en Vercel Preview devolvió `driver: null` porque el código local de `corporate-rides.ts` (Etapa 6B) aún no ha sido publicado/desplegado en Preview. |
| **FASE D — Cotizaciones `PENDING_RESPONSE`** | **PASS** | `quote_status = 'PENDING_RESPONSE'` verificado en 2 carreras separadas: aceptación (`ef8b5bbc-...`, `HTTP 200`, `fare_status = confirmed`) y rechazo (`f421ef3a-...`, `HTTP 200`, `ride_status = cancelled`). |
| **FASE E — `REQUESTER` (aislamiento `D-039` y Ticket `D-053`)** | **PASS** | Carrera propia completada (`afddcb1a-...`), `GET /api/company/rides/:id/ticket` `HTTP 200` sin `settlement_id`; lista `REQUESTER` excluye carrera de `PRIMARY_ADMIN`; detalle ajeno `404`; `/api/admin/users` `401`; consulta directa a `drivers` `0` filas. |
| **FASE F — `DRIVER` regresión** | **PASS (Unit/Widget) / INFRA INTERRUPTED ON EMULATOR** | Suite `flutter test` (`107/107 PASS`, incluyendo regresión `DRIVER`) y transiciones `ontheway` → `completed` → `available` en Staging con `#997` aprobadas. La captura UI interactiva post-login en `emulator-5554` se interrumpió tras el cierre gráfico del emulador en el host (`Guest Angle` en API 37 con GPU `GT 710`). |

---

## 4. FASE G — Limpieza Controlada (`PASS`)

- Limpiados exclusivamente los registros sintéticos creados (`QA_F08_E5_4e2e05`), sin desactivar RLS ni triggers.
- **Verificación final Staging:** `auth_users = 42`, `profiles = 42`, `companies = 3`, `company_users = 8`, `company_destinations = 0`, `company_favorite_drivers = 0`, `drivers_total = 21`, `drivers_available = 21`, `rides = 3`, `ride_quotes = 0`, `driver_quote_reservations = 0`, **`qa_f08_e5_records = 0`**.

---

## 5. Observaciones No Bloqueantes

1. **Despliegue pendiente en Vercel Preview (`corporate-rides.ts`):** La migración `94/94` (`get_corporate_ride_assigned_driver`) ya está activa en Supabase Staging, pero `https://staging.motojat.santacruzdevs.com` sigue en `e732a2a` hasta que se autorice el commit/push/deploy de Etapa 6B.
2. **Estabilidad gráfica de `emulator-5554`:** El AVD API 37 cerró la sesión gráfica durante las capturas post-login (`Guest Angle` / GPU `GT 710`), sin afectar la validez del APK ni los resultados de `flutter test` (`107/107 PASS`) y BFF/RPC Staging.

**Dictamen Final:** **`PASS WITH NON-BLOCKING ISSUES`**
