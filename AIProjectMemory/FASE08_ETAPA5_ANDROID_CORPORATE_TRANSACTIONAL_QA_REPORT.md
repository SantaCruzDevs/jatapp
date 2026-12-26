# FASE 08 — ETAPA 5: QA FUNCIONAL Y TRANSACCIONAL ANDROID CORPORATIVO
## JATapp Mobile — Supabase Staging

- **Fecha:** `2026-12-26`
- **Rama / HEAD:** `staging` @ `e732a2ac94f345bace19b8d49f7a88453fb1ae77` (con cambios locales de Etapa 3 en `apps/jat-driver`)
- **APK Auditado:** `apps/jat-driver/build/app/outputs/flutter-apk/app-debug.apk` (`SHA-256: 88FEA2D49FC9A8A491FB26B40513DDC0E5C3FE69A2B9575603FAA74E2A4D58BC`)
- **Entornos:** `https://staging.motojat.santacruzdevs.com` + Supabase Staging (`sfasatzcowqwrtgsbagh`) + `emulator-5554`
- **Código modificado:** Ninguno (Producción `kttrzfwgccsukwkgogox`, `apps/jat-app` y `apps/jat-demo` intactos)
- **Dictamen Final:** **`PASS WITH NON-BLOCKING ISSUES`**

---

## 1. FASE A — Inventario Inicial de Staging (`BEGIN READ ONLY`)

| Métrica | Conteo Inicial | Conteo Final Post-Limpieza |
|---|---:|---:|
| `auth.users` | 42 | 42 |
| `public.profiles` | 42 | 42 |
| `public.companies` | 3 | 3 |
| `public.company_users` | 8 | 8 |
| `public.company_destinations` | 0 | 0 |
| `public.company_favorite_drivers` | 0 | 0 |
| `public.drivers` (total / `available`) | 21 / 21 | 21 / 21 |
| `max(movil_number)` | 21 | 21 |
| `public.rides` | 3 | 3 |
| `public.ride_quotes` | 0 | 0 |
| `public.driver_quote_reservations` | 0 | 0 |
| Registros `QA_F08_E5_*` | 0 | **0** |

---

## 2. FASE B — Actores Sintéticos Creados (y Limpiados)

- **Empresa QA:** `QA_F08_E5_Corp_9bdd9c` (`231aa288-ffb8-4941-bb1e-ac4fc9848ed2`), `uses_ticket_contract = true`, `favorite_drivers_enabled = true`, contrato activo (`6d42643a-b346-44b6-a471-0af40391d0b9`), destino contractual (`a340d12e-55b4-455d-a77b-e621f65db827`, Bs. 28.00).
- **`PRIMARY_ADMIN`:** `73424865-2a36-489f-b062-455aaf1a810f` (`CLIENT_USER`, `PRIMARY_ADMIN`).
- **`REQUESTER`:** `6de0964c-0b1b-4524-b029-7bd58a0d3458` (`CLIENT_USER`, `REQUESTER`).
- **`OPERATOR`:** `a53e5f5f-c18a-4a4c-a41b-710ffe9673d7` (`OPERATOR`).
- **`DRIVER` disponible:** `07e0f338-123c-42d3-a458-8876743f11c1` (`Móvil #997`, `available`, favorito).
- **`DRIVER` offline (para validar filtrado):** `e78b6978-e16b-4816-a1b1-405b0de20d1a` (`Móvil #996`, `offline`, favorito).

*(Credenciales temporales generadas en memoria/scratch local y nunca registradas en logs ni reportes.)*

---

## 3. FASE C y FASE D — Autenticación, Contexto, Aislamiento y `active-sync`

- **Android (`emulator-5554`):**
  - Login `PRIMARY_ADMIN` validado en vivo: aterrizaje directo en `Solicitar carrera` (`/company/request`), visualización de `QA_F08_E5_Corp_9bdd9c · Administrador principal`, `Contrato propio vigente.`, botones `Efectivo`, `QR`, `Ticket` y navegación de 3 pestañas (`Solicitar`, `Mis carreras`, `Cuenta`) ([qa_f08_e5_pa2.png](file:///C:/Users/Murichi/.gemini/antigravity/brain/ad14f20f-202e-4b97-9d62-e15171d8ccde/qa_f08_e5_pa2.png)).
  - Restauración de sesión tras reinicio completo del emulador verificada ([qa_f08_e5_pa_restored.png](file:///C:/Users/Murichi/.gemini/antigravity/brain/ad14f20f-202e-4b97-9d62-e15171d8ccde/qa_f08_e5_pa_restored.png)).
  - *Nota de infraestructura:* `emulator-5554` presentó inestabilidad de arranque gráfico (`Guest Angle` / `swiftshader_indirect` en API 37), por lo que las pruebas `T-01`..`T-10` se ejecutaron contra los endpoints reales del BFF Staging y Supabase Staging.
- **Contexto BFF (`GET /api/company/context`):**
  - `PRIMARY_ADMIN` (`HTTP 200`): `ticketAllowed = true`, `favoriteDriversEnabled = true`, `destinationsCount = 1`, `favoritesTotal = 2`, `favoritesEligible = 1`.
  - `REQUESTER` (`HTTP 200`): `ticketAllowed = true`, `favoriteDriversEnabled = true`, `destinationsCount = 1`, `favoritesTotal = 2`, `favoritesEligible = 1`.
- **Aislamiento `D-039` y Ticket `D-053`:**
  - `GET /api/company/rides` para `REQUESTER` devolvió únicamente su propia carrera (`09d2359c-...`) y excluyó la de `PRIMARY_ADMIN` (`c272d9b8-...`).
  - `GET /api/company/rides/09d2359c-.../ticket` respondió `HTTP 200` sin exponer `settlement_id`.
- **Sincronización `active-sync` (FASE D):**
  - `GET /api/company/rides/active-sync` devolvió `HTTP 200` con `ETag: W/"RluzvYEHL3t9BIXMicpEX-60"`; la petición posterior con `If-None-Match` respondió **`HTTP 304 Not Modified`**.
  - Bearer inválido respondió **`HTTP 401`**; token `DRIVER` en `/api/company/rides/active-sync` respondió **`HTTP 403`**.

---

## 4. FASE E — Resultados Transaccionales `T-01` a `T-10`

| ID | Escenario | Resultado | Evidencia / UUID |
|---|---|---|---|
| **T-01** | Carrera contractual (`PRIMARY_ADMIN` + `REQUESTER` + Ticket `D-053`) | **PASS** | `c272d9b8-4669-4433-ad11-2893d19abf6f` y `09d2359c-e1e6-49cf-b6b4-b9f46f71153d`: `fare_status = confirmed`, `total_fare = 28`, ticket `200` |
| **T-02** | Carrera fuera del tarifario | **PASS** | `ee2a4120-541f-4954-bc53-5d0e102cb52c`: `fare_status = pending_confirmation`, `active-sync` `ETag` + `304` |
| **T-03** | Selección de favorito elegible | **PASS** | `199d9e9c-52e7-4bde-8104-414967853541`: `favorite_assignment.reserved = true` |
| **T-04** | Reserva temporal 10 min + bloqueo en Central | **PASS** | Reserva `6ae43a7a-f7d8-4bc2-b24b-d7d3a36c0c28` `ACTIVE`; `assign_ride_driver_atomic` bloqueado (`success: false`) |
| **T-05** | Cotización de Central + Aceptación cliente | **PASS** | Quote `b3ee960f-c08a-4cb2-95d9-ca070bd9167e`: `HTTP 200`, `assigned_on_accept = true`, `movil_number = 997`, `ride_status = assigned` |
| **T-06** | Rechazo de cotización | **PASS** | `4e855b54-5f9f-4297-8fc2-4d5d37718ff3` / Quote `07a1ebb9-cb98-4475-8e2f-5c997901b7fe`: `HTTP 200`, `ride_status = cancelled` |
| **T-07** | Expiración real de cotización (`p_expires_in_minutes = 1`, espera 65s) | **PASS** | `fbd01f99-9578-4d42-88b8-85635b63c951` / Quote `e3f91efe-a8eb-4fd9-b00c-f1b007ab1a5c`: **`HTTP 410 QUOTE_EXPIRED`** |
| **T-08** | Expiración de reserva (`10 min` fijos) | **NOT EXECUTED** | No se esperaron 10 minutos reales ni se alteraron timestamps (validado previamente en PG17 Etapa 1) |
| **T-09** | Pérdida de elegibilidad del motoquero (`offline`) | **PASS** | `b098b99e-837f-4947-aea2-7f493c743b8e`: `HTTP 200`, `fare_status = confirmed`, `assigned_on_accept = false`, `reservation_outcome = UNAVAILABLE_AT_ACCEPT`, `ride_status = pending` |
| **T-10** | Asignación manual posterior por Central | **PASS** | `b098b99e-837f-4947-aea2-7f493c743b8e`: `assign_ride_driver_atomic` → `status = assigned`, `active-sync` `driver_movil_number = 997` |

---

## 5. Defectos y Hallazgos Documentados (Sin Modificación de Código)

1. **`F08-E5-01` (Menor — Validación formulario Flutter vs BFF):** `POST /api/company/rides` devuelve `HTTP 400` (`"Las instrucciones u observaciones de entrega son obligatorias."`) cuando `observations` está vacío, mientras que `CorporateRideRequestScreen` en `apps/jat-driver` etiqueta el campo como `Observaciones (opcional)` y omite enviarlo si está vacío.
2. **`F08-E5-02` (Menor — BFF detalle de carrera):** En `GET /api/company/rides/[id]` (observado en `T-10`), `ride.driver` puede retornar `null` aun cuando `ride.driver_id` y `status = assigned` están persistidos, mientras que `GET /api/company/rides/active-sync` sí expone `driver_movil_number`.
3. **`F08-E5-03` (Deuda visual conocida):** `LoginScreen` y `_SplashScreen` conservan temporalmente `"JAT Driver"`.

---

## 6. FASE F — Limpieza Controlada

| Indicador | Resultado |
|---|---:|
| Registros sintéticos creados | 1 empresa, 1 contrato, 1 destino, 2 favoritos, 5 usuarios (`auth.users`/`profiles`), 2 conductores (`#997`, `#996`), 6 carreras, 4 cotizaciones, 3 reservas |
| Registros sintéticos limpiados | Todos (`100%`) |
| Residuos sintéticos | **0** |
| Registros preexistentes afectados | **0** |
| Triggers / RLS modificados | **0** |

**Dictamen Final:** **`PASS WITH NON-BLOCKING ISSUES`**
