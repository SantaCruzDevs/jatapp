# FASE 08 — AUDITORÍA DIFERENCIAL
## Cotización Corporativa Existente en WebApp y Preparación de Android para Mapas

**Fecha:** 2026-12-25  
**Rama:** `staging`  
**HEAD / origin/staging:** `779ab4bf69a2bf068be29486b6e01e31f179599c` (`0/0`)  
**Modalidad:** Auditoría técnica READ-ONLY (sin modificar código, SQL, RLS, contratos ni entornos)  
**Dictamen:** **`EXISTING FLOW READY FOR ANDROID REUSE`** *(para el flujo operativo real implementado — Central cotiza y confirma directamente en `confirm_ride_fare_atomic`; la aprobación/rechazo de cotización por parte del cliente no existe hoy ni en WebApp ni en PostgreSQL)*

---

## 1. Estado Git Inicial (`CONFIRMADO`)

- **Rama activa:** `staging`, `HEAD = origin/staging = 779ab4bf69a2bf068be29486b6e01e31f179599c`.
- **Cambios locales preservados (`79` entradas en `git status --short`):** archivos históricos (`env_config.dart`, `NEXT_SESSION.md`, `HANDOFF_PACKET.md`, `BLOCK4A_*`, `FASE06_*`, `FASE07*`, `lab/`, `scratch/`, etc.). Ninguno fue modificado.

---

## 2. Arquitectura Actual de Cotización (`CONFIRMADO`)

La máquina de estados tarifaria vigente en PostgreSQL (`20261027000001`, `20261027000002`, `20261215000003`) contempla **exclusivamente dos estados** en `public.rides.fare_status`:
- `'confirmed'` (tarifa fijada por tarifario contractual o confirmada por Central)
- `'pending_confirmation'` (ruta personalizada sin coincidencia en tarifario; `initial_fare = 0.00`, `total_fare = 0.00`)

No existe estado `'quoted'`, ni tabla de ofertas/vigencia de cotización, ni flujo de aprobación/rechazo por parte del cliente.

---

## 3. Flujo Completo en WebApp y PostgreSQL (`CONFIRMADO`)

| Paso | Comportamiento Real | Archivo / RPC Responsable | Estado Anterior -> Posterior | Actor Autorizado | Evidencia |
|---|---|---|---|---|---|
| **1–2. Solicitud y consulta de tarifario** | Cliente selecciona ruta del tarifario o ruta libre y envía `POST /api/company/rides`. | `CorporateRideRequestForm.tsx`, `app/api/company/rides/route.ts`, `corporate-rides.ts` -> `resolve_effective_corporate_fare` | `—` -> evaluación tarifaria | `PRIMARY_ADMIN` o `REQUESTER` | `corporate-rides.ts` L375–415 |
| **3–4. Ausencia de tarifa y creación** | Si `matched = false` o `base_fare <= 0`, fija `fare_status = 'pending_confirmation'` y crea carrera con `status = 'pending'`, `initial_fare = 0`, `total_fare = 0`. | `create_corporate_ride_atomic` | `—` -> `status='pending'`, `fare_status='pending_confirmation'` | `PRIMARY_ADMIN` / `REQUESTER` | `corporate-rides.ts` L410–425 |
| **4b. Motoquero favorito** | Si el cliente eligió favorito y `fare_status = 'pending_confirmation'`, **difiere** la asignación (`fare_pending: true`) y registra en `ride_timeline`. | `assign_corporate_favorite_driver_atomic` (`20261215000003`) | `status='pending'` (sin asignar) | `CLIENT_USER` vía BFF | `20261215000003` L557–584 |
| **5. Visualización en Kanban** | Aparece en columna `pending` con badge pulsante `TARIFA PENDIENTE DE COTIZACIÓN` y `Por cotizar`. | `app/(dashboard)/operations/page.tsx` | `status='pending'` | `SUPERADMIN`/`ADMIN`/`SUPERVISOR`/`OPERATOR` | `operations/page.tsx` L3882–3926 |
| **6. Cotización por operador** | Operador abre detalle de la carrera, ingresa *Tarifa Base Acordada (Bs.)* y confirma. | `operations/page.tsx` (`handleConfirmFare`) -> `rides.ts` (`confirmRideFare`) -> `confirm_ride_fare_atomic` | `fare_status='pending_confirmation'` -> `'confirmed'` | `SUPERADMIN`, `ADMIN`, `SUPERVISOR`, `OPERATOR` | `operations/page.tsx` L1514–1575; `20261215000003` L284–389 |
| **7–8. Comunicación y aprobación cliente** | **No implementado como flujo interactivo.** El cliente ve `"Por cotizar"` hasta que pasa a `"Bs. X.XX"` tras confirmación de Central. | `CompanyRidesList.tsx` (`L622`) | Sin transición cliente | N/A | `CompanyRidesList.tsx` L622 |
| **9–11. Despacho y ciclo de vida** | Se puede asignar motoquero en `pending`, pero **se bloquea** iniciar viaje (`assigned -> ontheway`) mientras `fare_status = 'pending_confirmation'` o `total_fare <= 0`. Al confirmar tarifa, queda habilitada para `ontheway` -> `completed`. | `operations/page.tsx` (`L1443`, `L3955`) + `update_ride_status_atomic` | `assigned` -> `ontheway` -> `completed` | Operador / Driver | `operations/page.tsx` L1443–1451, L3955 |

---

## 4. Estados y Transiciones Reales

- **Estados de carrera (`status`):** `pending` -> `assigned` -> `ontheway` -> `completed` | `cancelled`.
- **Estados tarifarios (`fare_status`):** `pending_confirmation` -> `confirmed` (única transición permitida, ejecutada exclusivamente por `confirm_ride_fare_atomic`).
- **Regla de bloqueo de despacho:** `ontheway` requiere `fare_status = 'confirmed'` y `total_fare > 0`.

---

## 5. Auditoría de Aprobación y Rechazo por el Cliente (`CONFIRMADO`)

- **¿Puede el cliente aprobar o rechazar la cotización en WebApp?** **No.** No existe botón, endpoint ni RPC para aprobación o rechazo de tarifa por parte de `PRIMARY_ADMIN` o `REQUESTER`.
- **Atomicidad y doble confirmación:** `confirm_ride_fare_atomic` sí es atómica (`FOR UPDATE`), valida `fare_status = 'pending_confirmation'` (impidiendo doble confirmación), protege `initial_fare` / `total_fare` preservando `wait_time_cost` y recargos aprobados, registra `fare_confirmed_by`/`fare_confirmed_at` e inserta en `ride_timeline` (`'Tarifa Cotizada y Confirmada'`).
- **Vigencia de cotización:** No existe campo ni validación de expiración de cotización.
- **Diferencias `PRIMARY_ADMIN` vs `REQUESTER`:** Ninguna en cotización; ninguno cotiza ni aprueba tarifas.

---

## 6. Auditoría del Kanban (`/operations`) (`CONFIRMADO`)

- **Identificación:** Badge amarillo pulsante `TARIFA PENDIENTE DE COTIZACIÓN` en la tarjeta (`L3882`) y texto `Por cotizar` (`L3923`). No tiene columna separada (vive en `pending` / `assigned`).
- **Asignación previa vs inicio:** En `pending`, el botón **"Asignar"** no está bloqueado; lo que está bloqueado en UI y SQL es **"En Camino"** (`assigned -> ontheway`, `L1443`, `L3955`).
- **Después de confirmar precio (`confirm_ride_fare_atomic`):** La carrera pasa a `fare_status = 'confirmed'` y queda inmediatamente habilitada para iniciar viaje (`ontheway`), sin pasos adicionales.
- **Favorito:** Si el cliente seleccionó favorito en una carrera `pending_confirmation`, la asignación automática no se ejecuta al crear la carrera; queda registrada en `ride_timeline` para que Central asigne tras cotizar.

---

## 7. Pruebas Históricas Encontradas (`CONFIRMADO`)

- `apps/jat-app/scripts/test_f03_b2_rpc_authorization_hardening.mjs` (`L484–515`, ejecutado en PG17 y Staging):
  - Verifica que `anon`, `service_role`, usuario inactivo, JWT revocado, `DRIVER`, `CLIENT_USER` y rol nulo reciben `42501` al invocar `confirm_ride_fare_atomic`.
  - Verifica que `OPERATOR` y `SUPERVISOR` confirman `pending_confirmation` -> `confirmed`, recalculando `total_fare = new_fare + wait_time_cost + surcharge_approved`.
  - Verifica `assign_corporate_favorite_driver_atomic` (incluyendo aislamiento `D-039` por sucursales y diferimiento cuando `fare_status = 'pending_confirmation'`).
- **Nota:** No existen pruebas históricas de aprobación/rechazo de cotización por el cliente porque esa funcionalidad no existe.

---

## 8. Contratos Reutilizables por Android y Brechas Existentes

| Endpoint Staging (Ya Dual Transport Bearer) | Reutilizable en Bloque 4B–4D | Brechas para Flujo Corporativo Android |
|---|---|---|
| `GET /api/company/context` | Sí | Ya entrega `destinations` y `favoriteDrivers`; `CorporateContextPayload` en Flutter solo necesita parsearlos. No proyecta `company.address`. |
| `POST /api/company/rides` | Sí | Soporta tarifario y ruta libre (`pending_confirmation`), `Efectivo`/`QR`/`Ticket` y favorito. |
| `GET /api/company/rides` | Sí | Soporta paginación, filtros y aislamiento `D-039` / `D-053`. |
| `GET /api/company/rides/[id]` | Sí | Devuelve detalle, `fare_status`, `driver` asignado y `corporate_ticket`. |
| `GET /api/company/rides/[id]/ticket` | Sí | Devuelve `DigitalTicket` sin `settlement_id` (`D-053`). |

---

## 9. Preparación Arquitectónica para Mapas (`apps/jat-driver`)

El modelo actual de WebApp/SQL utiliza únicamente `pickup_address` (`TEXT`), `destination_address` (`TEXT`) y `observations` (`TEXT`), sin columnas de latitud/longitud ni `place_id`.

Se propone desacoplar en Flutter (`apps/jat-driver/lib/features/corporate/`):
1. **Modelo de ubicación (`CorporateLocationPoint`):**
   - `address` (`String`), `reference` (`String?`), `latitude` (`double?`), `longitude` (`double?`), `placeId` (`String?`), `provider` (`String?`), `accuracyMeters` (`double?`), `origin` (`tariff` | `recent` | `manual` | `mapPin` | `gps`).
   - Hoy serializa `address` (+ `reference` opcional en instrucciones/observaciones) hacia `POST /api/company/rides`.
2. **Selector abstracto (`CorporateLocationPicker`):** Interfaz desacoplada que hoy resuelve por tarifario/recientes/texto y mañana puede abrir una vista de mapa sin modificar el controlador de solicitud.
3. **Presentación cartográfica futura:** Reservada como slot visual/pantalla opcional sin dependencias (`google_maps_flutter` / `mapbox`) en esta etapa.
4. **Controlador de solicitud:** Trabaja sobre `CorporateLocationPoint`, no sobre `TextEditingController` acoplados a la vista.

---

## 10. Recomendaciones y Archivos/RPC a Reutilizar

1. **No duplicar máquina de estados:** Android debe consumir exactamente `fare_status` (`'confirmed'` | `'pending_confirmation'`), mostrando el precio en `Bs.` cuando sea `'confirmed'` y `"Cotización por Central"` cuando sea `'pending_confirmation'`, con pull-to-refresh y recarga al reanudar pantalla.
2. **Si en el futuro se requiere aprobación/rechazo del cliente sobre la cotización de Central:** Requerirá una extensión controlada de Backend (nuevo estado `'quoted'` en `rides_fare_status_check`, RPC `client_respond_quote_atomic` y notificación push). No implementarlo en Bloque 4B–4D para no romper el flujo actual.
3. **Archivos/RPC reutilizados por Android:** `GET /api/company/context`, `POST/GET /api/company/rides`, `GET /api/company/rides/[id]`, `GET /api/company/rides/[id]/ticket` -> `create_corporate_ride_atomic`, `resolve_effective_corporate_fare`, `assign_corporate_favorite_driver_atomic`, `corporate_tickets_requester_v`.

---

**Dictamen Final:** **`EXISTING FLOW READY FOR ANDROID REUSE`** *(para el flujo vigente de cotización y confirmación por Central, sin cambios de Backend requeridos para iniciar Bloque 4B).*
