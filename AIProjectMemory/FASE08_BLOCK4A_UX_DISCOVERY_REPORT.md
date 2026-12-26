# FASE 08 — BLOQUE 4A: DISCOVERY UX, ARQUITECTURA Y DISEÑO DE SOLICITUD DE CARRERAS

**Fecha:** 2026-12-25  
**Rama:** `staging` (`779ab4bf69a2bf068be29486b6e01e31f179599c`)  
**Modalidad:** Discovery UX, auditoría y diseño (sin modificar código, SQL, contratos Backend ni implementar mapas)  
**Dictamen:** **`READY FOR DESIGN APPROVAL`**

---

## 1. Referencias UX Investigadas (Uber, Lyft, Bolt)

El análisis de los patrones modernos de solicitud de movilidad (Uber, Lyft, Bolt) arroja cinco prácticas directamente adaptables al contexto corporativo de MotoJAT:

1. **Entrada directa orientada a la acción (*Action-First*):** La pantalla inicial abre directamente en el flujo de solicitud ("¿A dónde vamos?") en la zona del pulgar, evitando dashboards administrativos intermedios.
2. **Atajos contextuales (1 tap):** Destinos frecuentes o recientes aparecen inmediatamente debajo del buscador para reducir la escritura manual en móvil.
3. **Transparencia tarifaria previa (*Upfront Pricing*):** El usuario conoce el precio cerrado antes de confirmar, o bien sabe explícitamente que la ruta requiere cotización antes de iniciar.
4. **Confirmación compacta y transición clara:** Máximo 4–5 interacciones desde abrir la app hasta emitir la solicitud, pasando inmediatamente a un estado visual de progreso ("Buscando motoquero...") con opción de seguimiento.
5. **Tarjeta de identidad del conductor:** Al asignarse un conductor, se muestra de forma prominente su nombre, móvil/placa, vehículo y teléfono para generar confianza y facilitar la entrega.

---

## 2. Principios de Diseño Propuestos

1. **Solicitud primero (*Request-First*):** Tanto `PRIMARY_ADMIN` como `REQUESTER` aterrizan directamente en **Solicitar**, nunca en un dashboard genérico.
2. **Fricción mínima en rutas frecuentes:** Las rutas del tarifario contractual de la empresa se muestran como atajos seleccionables con 1 tap (autocompletando origen canónico, destino y tarifa exacta en `Bs.`).
3. **Honestidad tarifaria:** Nunca calcular ni mostrar tarifas estimadas no autorizadas en Flutter; distinguir claramente entre **Tarifa contractual confirmada (`Bs. X`)** y **Cotización por Central (`pending_confirmation`)**.
4. **Consistencia Dark-first (`apps/jat-driver/lib/core/theme/`):** Reutilizar `AppColors`, `AppTextStyles`, `FareHighlightBox`, `StatusBadge`, `OperationalBanner` y `action_buttons.dart`.
5. **Arquitectura *Map-Ready*:** Desacoplar el modelo de ubicación (`CorporateLocationPoint`) del mecanismo de selección para enchufar mapas en una entrega futura sin reescribir el flujo.

---

## 3. Flujo Completo de Solicitud (A – G)

| Etapa | Experiencia Propuesta | Comportamiento con Contratos Actuales |
|---|---|---|
| **A. Pantalla inicial de solicitud** | Encabezado compacto con nombre de empresa + tarjeta de ruta ("¿Desde dónde?" / "¿A dónde?") + lista rápida de rutas del tarifario contractual + banner si hay una carrera activa. | Consume `GET /api/company/context` (`company`, `destinations`, `ticketAllowed`, `favoriteDrivers`). |
| **B. Selección de punto de recogida** | Si la ruta contractual elegida tiene `origin_address`, se prellena automáticamente (editable). Permite escribir dirección o elegir de direcciones recientes locales. | Mapea a `pickup_address` (`POST /api/company/rides`). |
| **C. Selección de destino** | Selector con búsqueda instantánea sobre `destinations` (mostrando `label`, `destination_address` y `base_fare` en `Bs.`) más opción **"Destino personalizado (Cotización Central)"**. | Mapea a `destination_id` (si es contractual) + `destination_address`. |
| **D. Presentación de precio y método** | Tarjeta destacada (`FareHighlightBox`): muestra `Bs. <base_fare>` (`Tarifa contractual`) o `"Cotización por Central"` (`pending_confirmation`), selector de pago (`Efectivo`, `QR`, `Ticket` bloqueado si `!ticketAllowed`), y selector opcional de motorizado favorito si `favoriteDriversEnabled`. | `resolve_effective_corporate_fare` en backend valida y fija la tarifa autoritativa al confirmar. |
| **E. Confirmación de solicitud** | Hoja/paso de confirmación con campos obligatorios del envío: contenido (presets rápidos + texto), destinatario e instrucciones de entrega. Botón único **"Confirmar Solicitud"** con bloqueo anti-doble-tap. | Llama `POST /api/company/rides` (`create_corporate_ride_atomic`). |
| **F. Pantalla de estado de carrera** | Tras `200 OK`, navega directo al detalle/seguimiento (`/company/rides/:id`) con stepper visual (`Pendiente` -> `Asignada` -> `En camino` -> `Completada` / `Cancelada`), pull-to-refresh, recarga al volver a primer plano y acceso a Comprobante Digital. | Consume `GET /api/company/rides/[id]` y `GET /api/company/rides/[id]/ticket`. |
| **G. Visualización del motoquero asignado** | Cuando `ride.driver != null`, muestra tarjeta destacada con `Móvil #`, `vehicle_type`, `vehicle_plate`, `profile.full_name` y `profile.phone` (con acción de llamada telefónica). | Proviene directamente de `ride.driver` en `GET /api/company/rides/[id]`. |

---

## 4. Propuesta de Pantallas

1. **`CorporateShellScreen`:** Contenedor con `NavigationBar` inferior de 3 pestañas (`Solicitar`, `Mis carreras`, `Cuenta`), reemplazando a `CorporateHomeScreen` provisional.
2. **`CorporateRequestScreen` (`/company/request`):** Pantalla inicial por defecto al iniciar sesión con `CorporateSession`.
3. **`CorporateRideDetailScreen` (`/company/rides/:id`):** Seguimiento de estado, desglose de tarifa/espera/recargos, tarjeta del motoquero asignado y botón **"Ver Comprobante Digital"**.
4. **`CorporateTicketScreen` (`/company/rides/:id/ticket`):** Comprobante digital equivalente a `CorporateDigitalTicketView` (sin `settlement_id`, `D-053`).
5. **`CorporateRidesScreen` (`/company/rides`):** Historial con filtro por estado (`Todas`, `Activas`, `Completadas`, `Canceladas`), búsqueda, paginación y pull-to-refresh.
6. **`CorporateAccountScreen` (`/company/account`):** Datos de la empresa, NIT, rol (`Administrador Principal` / `Solicitante`), estado del convenio `Ticket` y botón de **Cerrar sesión** (logout global FASE 05).

---

## 5. Arquitectura de Navegación

- **Recomendación:** **Bottom `NavigationBar` de 3 pestañas** mediante `StatefulShellRoute.indexedStack` (idéntico patrón arquitectónico a `DriverShellScreen`):
  1. **Solicitar** (`/company/request`) — *rama inicial por defecto (`initialLocation` corporativo)*.
  2. **Mis carreras** (`/company/rides`).
  3. **Cuenta** (`/company/account`).
- **Por qué Bottom Navigation y no menú lateral (Drawer):** En uso móvil con una mano, la barra inferior mantiene acceso de 1 tap en la zona del pulgar y `StatefulShellRoute.indexedStack` preserva el borrador de solicitud si el usuario consulta temporalmente sus carreras.
- **Subrutas fuera de barra (push):** `/company/rides/:id` y `/company/rides/:id/ticket`.

---

## 6. Auditoría Flutter (`CONFIRMADO`)

- **Listo y sin cambios necesarios:** `AppSession` (`DriverSession` | `CorporateSession`), `AuthController` (login, `restoreSession`, `tokenRefreshed`, `mustChangePassword`, App Links, logout global FASE 05) y `SupabaseAuthGateway` (`F08-QA-01` corregido). El flujo `DRIVER` permanece 100% aislado.
- **Requiere actualización en Bloque 4B:**
  - `router.dart`: cambiar ruta inicial corporativa de `/company/home` a `/company/request` dentro de `CorporateShellScreen` (`StatefulShellRoute`), manteniendo bloqueo estricto contra rutas `DRIVER`.
  - `CorporateContextPayload` (`corporate_context.dart`): actualmente solo guarda `destinationCount` y `favoriteDriverCount`; debe modelar y parsear las listas completas `destinations` y `favoriteDrivers` que ya entrega `GET /api/company/context`.
  - `HttpCorporateBffService` (`corporate_bff_service.dart`): añadir métodos `createRide()`, `listRides()`, `getRideDetail(id)` y `getRideTicket(id)`.
  - **Observación menor de copy (QA):** ajustar subtítulo de `LoginScreen` y saludo de `MustChangePasswordScreen` para no decir *"exclusivo para motoqueros"* / *"Hola, Motoquero"* a cuentas corporativas.

---

## 7. Auditoría de Contratos Backend (`CONFIRMADO`)

| Funcionalidad | Estado en Backend Actual | Detalle |
|---|---|---|
| Contexto corporativo, tarifario (`destinations`), convenio `Ticket` y favoritos | **Disponible** | `GET /api/company/context` (Dual Transport Bearer + RLS). |
| Crear solicitud de carrera (`Efectivo` / `QR` / `Ticket`, favorito) | **Disponible** | `POST /api/company/rides` (`create_corporate_ride_atomic`, `resolve_effective_corporate_fare`, `assign_corporate_favorite_driver_atomic`). |
| Listado paginado, filtros y detalle/seguimiento con conductor | **Disponible** | `GET /api/company/rides` y `GET /api/company/rides/[id]` (`D-039`, `D-053`). |
| Comprobante digital corporativo | **Disponible** | `GET /api/company/rides/[id]/ticket` (`corporate_tickets_requester_v`). |
| Coordenadas `lat`/`lng`, `place_id`, geocoding / autocompletado de mapa | **No disponible** | No existen columnas/endpoints de mapas ni proveedor configurado. |
| Dirección física de la empresa (`company.address`) en contexto | **No proyectado** | `GET /api/company/context` no incluye `company.address` hoy (solo `id, business_name, trade_name, nit, status, favorite_drivers_enabled`). |
| Direcciones recientes persistidas en servidor | **No disponible** | Se pueden derivar localmente en Flutter a partir de las últimas carreras consultadas (`GET /api/company/rides`) o almacenamiento local de direcciones recientes no sensibles. |
| SSE / Realtime o Push FCM para `CLIENT_USER` | **No disponible** | Fuera del MVP actual; se cubre con pull-to-refresh + recarga al reanudar app/pantalla. |

---

## 8. Preparación para Mapas (`CorporateLocationPoint`)

Para incorporar mapas en una entrega futura sin reconstruir el flujo de solicitud, el módulo corporativo de Flutter utilizará un modelo unificado de ubicación:

```dart
enum LocationOrigin { tariff, recent, manual, mapPin, gps }

class CorporateLocationPoint {
  final String address;          // Disponible hoy (pickup_address / destination_address)
  final String? reference;       // Mapeable hoy a observaciones/instrucciones
  final double? latitude;        // Futuro (null en MVP sin mapas)
  final double? longitude;       // Futuro (null en MVP sin mapas)
  final String? placeId;         // Futuro
  final String? provider;        // Futuro (sin acoplar proveedor hoy)
  final double? accuracyMeters;  // Futuro
  final LocationOrigin origin;   // Origen de la selección
}
```

- **Compatibilidad actual:** Al enviar `POST /api/company/rides`, el adaptador serializa `address` (y opcionalmente `reference`). Cuando en una fase posterior el Backend añada soporte opcional de coordenadas, el mismo modelo y pantallas enviarán `latitude`, `longitude` y `placeId` sin cambios de UX.

---

## 9. Evaluación de Alternativas de Cálculo de Tarifas

| Alternativa | Precisión | Complejidad | Costo Operativo | Dependencias Externas | Compatibilidad Contratos / Liquidaciones |
|---|---|---|---|---|---|
| **1. Tarifario contractual existente** (`resolve_effective_corporate_fare`) | Muy alta (tarifa pactada) | Baja (ya implementado) | Nulo | Ninguna | **100% compatible** (`initial_fare`, `confirmed`, liquidación 80/20). |
| **2. Matriz de tarifas por zonas** | Media | Media (requiere definir polígonos/zonas y UI admin) | Bajo | Baja (o ninguna si es catálogo manual) | Requeriría nueva tabla/RPC y migración SQL. |
| **3. Distancia aproximada por coordenadas** | Media-Alta | Alta (ruteo vial vs línea recta, tarifas dinámicas) | Medio/Alto (APIs de rutas) | Google/Mapbox/OSRM | Riesgo de discrepancia frente a convenios fijos corporativos. |
| **4. Cotización manual desde Central** (`pending_confirmation`) | Alta (operador cotiza según ruta real) | Baja (ya implementado) | Operativo humano en Central | Ninguna | **100% compatible** (`fare_status = 'pending_confirmation'`). |

### Estrategia Híbrida Recomendada
Mantener **1 (Tarifario contractual existente)** como prioridad autoritativa automática + **4 (Cotización manual desde Central)** para rutas fuera de tarifario en esta etapa (cero cambios SQL, cero costos de APIs externas, cero impacto en liquidaciones `80/20`). Si en el futuro el volumen de rutas no contractuales crece, incorporar **2 (Matriz por zonas)** como respaldo intermedio antes de depender de tarificación automática por distancia.

---

## 10. Recomendación de Arquitectura (`apps/jat-driver`)

Organizar `apps/jat-driver/lib/features/corporate/` en capas limpias:
- `domain/`: `corporate_context.dart` (ampliado con `CorporateDestination`, `CorporateFavoriteDriver`), `corporate_location.dart` (`CorporateLocationPoint`), `corporate_ride.dart` (`CorporateRide`, `CorporateRideTicket`, `CreateCorporateRideInput`).
- `data/`: `corporate_bff_service.dart` (consumo completo de `/api/company/*`), `recent_locations_store.dart` (opcional, últimas 5 direcciones usadas en dispositivo).
- `application/`: `corporate_context_controller.dart`, `corporate_request_controller.dart`, `corporate_rides_controller.dart`.
- `presentation/`: `corporate_shell_screen.dart`, `corporate_request_screen.dart`, `corporate_rides_screen.dart`, `corporate_ride_detail_screen.dart`, `corporate_ticket_screen.dart`, `corporate_account_screen.dart`.

---

## 11. Riesgos y Dependencias

1. **Rutas fuera de tarifario sin precio previo:** Mitigado mostrando claramente `"Cotización por Central"` antes de confirmar para evitar expectativas erróneas.
2. **Ausencia de Realtime/Push para `CLIENT_USER`:** Mitigado mediante recarga automática al abrir detalle, botón de refresco, pull-to-refresh y recarga en `AppLifecycleState.resumed`.
3. **Diferencias `PRIMARY_ADMIN` vs `REQUESTER` en historial (`D-039`):** La app nunca filtra en cliente; confía en el aislamiento aplicado por PostgreSQL RLS vía `GET /api/company/rides` y `GET /api/company/rides/[id]`.

---

## 12. Propuesta de Implementación por Etapas

1. **Bloque 4B — Modelos, BFF Client y Shell de Navegación Corporativo:**
   - Ampliar modelos (`CorporateDestination`, `CorporateFavoriteDriver`, `CorporateLocationPoint`, `CorporateRide`, `CorporateRideTicket`) y `HttpCorporateBffService`.
   - Implementar `CorporateShellScreen` (3 pestañas: `Solicitar`, `Mis carreras`, `Cuenta`) + actualización de `router.dart` y pruebas unitarias.
2. **Bloque 4C — Experiencia de Solicitud de Carreras (`Solicitar`):**
   - Implementar `CorporateRequestScreen` (atajos contractuales, origen/destino, presentación de precio, métodos de pago por convenio, favorito, datos de entrega, confirmación anti-doble-tap) + pruebas de widget.
3. **Bloque 4D — Historial, Seguimiento, Comprobante Digital y Cuenta + QA Staging:**
   - Implementar `CorporateRidesScreen`, `CorporateRideDetailScreen` (tarjeta motoquero + stepper), `CorporateTicketScreen` y `CorporateAccountScreen` + QA funcional en `emulator-5554` contra Staging.

---

**Dictamen Final:** **`READY FOR DESIGN APPROVAL`**
