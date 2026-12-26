# FASE 08 — BLOQUE 4B PREPARATORIO: DISEÑO TÉCNICO DIFERENCIAL
## Cotización y Aceptación Unificada (`MANUAL_OPERATOR` + Futuro `AUTOMATIC_MAP`)

**Fecha:** 2026-12-25  
**Rama:** `staging` (`779ab4bf69a2bf068be29486b6e01e31f179599c`)  
**Modalidad:** Diseño técnico diferencial READ-ONLY (sin modificar código, SQL, RLS, Staging ni Producción)  
**Dictamen:** **`READY FOR IMPLEMENTATION`**

---

## 1. Resumen Ejecutivo

Este documento diseña la extensión controlada de JATapp para incorporar **aceptación o rechazo expreso del cliente** sobre cotizaciones de carreras corporativas fuera de tarifario, unificando en un solo mecanismo:
- **`MANUAL_OPERATOR`:** cotización emitida por Central desde el Kanban `/operations`.
- **`AUTOMATIC_MAP`:** cotización calculada automáticamente mediante mapas en una entrega futura.

La arquitectura extiende `public.rides.fare_status` e introduce `public.ride_quotes` como registro auditable de cotizaciones, bloqueando en PostgreSQL tanto la **asignación de motoquero** (`assign_ride_driver_atomic`) como el **inicio de viaje** (`update_ride_status_atomic`) hasta que exista aceptación expresa del cliente (`fare_status = 'confirmed'`).

---

## 2. Estado Actual Verificado (`CONFIRMADO`)

- `rides.fare_status` solo admite `('confirmed', 'pending_confirmation')` (`20261027000001`).
- `assign_ride_driver_atomic` (`20261215000002` L24–174) **no valida** `fare_status` actualmente (permite asignar motoquero mientras está `pending_confirmation`).
- `update_ride_status_atomic` (`20261215000002` L276) solo bloquea la transición a `'ontheway'` cuando `fare_status = 'pending_confirmation'`.
- `confirm_ride_fare_atomic` (`20261215000003` L284–389) fija `initial_fare`, `total_fare` y `fare_status = 'confirmed'` directamente por Central sin intervención del cliente.
- `assign_corporate_favorite_driver_atomic` (`20261215000003` L557–584) difiere la asignación cuando `fare_status = 'pending_confirmation'` registrándolo en `ride_timeline`.

---

## 3. Diferencias Entre Comportamiento Actual y Requerido

| Aspecto | Comportamiento Actual | Comportamiento Requerido |
|---|---|---|
| Tras cotizar Central | Pasa directo a `fare_status = 'confirmed'` | Pasa a `fare_status = 'quoted'` con monto propuesto pendiente de respuesta del cliente |
| Respuesta del cliente | Inexistente | `PRIMARY_ADMIN` o `REQUESTER` autorizado debe **ACEPTAR** o **RECHAZAR** expresamente |
| Asignación de motoquero (`assign_ride_driver_atomic`) | Permitida aunque `fare_status` esté pendiente | **Bloqueada** si `fare_status <> 'confirmed'` |
| Rechazo del cliente | Inexistente | Cancela atómicamente la carrera (`status = 'cancelled'`, `fare_status = 'rejected'`) |
| Falta de respuesta / expiración | Sin expiración | Expira (`fare_status = 'expired'`); **nunca** se interpreta como aceptación |

---

## 4. Arquitectura Propuesta

1. **Tabla `public.ride_quotes`:** Registro inmutable por intento de cotización con origen unificado (`MANUAL_OPERATOR` | `AUTOMATIC_MAP`), `proposed_fare`, `quote_status`, `created_by`, `expires_at`, `responded_by`, `responded_at`, `response_reason` y `metadata JSONB` (reservado para métricas futuras de mapa como distancia/duración/proveedor).
2. **Referencia en `public.rides`:** Columna `active_quote_id UUID REFERENCES public.ride_quotes(id)` y ampliación del check `rides_fare_status_check` a `('confirmed', 'pending_confirmation', 'quoted', 'rejected', 'expired')`.
3. **Compatibilidad 100% con tarifario contractual:** Las carreras con coincidencia en `resolve_effective_corporate_fare` siguen creándose con `fare_status = 'confirmed'` y `active_quote_id = NULL`, sin pasar por `ride_quotes`.

---

## 5. Modelo de Estados Propuesto

### 5.1. `rides.fare_status`
- `pending_confirmation` -> *(Central cotiza / futuro mapa cotiza)* -> **`quoted`**
- `quoted` -> *(Cliente ACEPTA antes de `expires_at`)* -> **`confirmed`** *(fija `initial_fare`, `total_fare`, habilita despacho)*
- `quoted` -> *(Cliente RECHAZA)* -> **`rejected`** + `rides.status = 'cancelled'`
- `quoted` -> *(Vence `expires_at` sin respuesta o al consultar/responder tras expiración)* -> **`expired`** *(permite re-cotización por Central -> nuevo `ride_quotes`, marcando el anterior como `'SUPERSEDED'`)*

### 5.2. `ride_quotes.quote_status`
- `PENDING_RESPONSE` -> `ACCEPTED` | `REJECTED` | `EXPIRED` | `SUPERSEDED`

---

## 6. Contratos de API Propuestos

### 6.1. `POST /api/company/rides/[id]/quote-response` *(Nuevo, Dual Transport)*
- **Autenticación:** `requireActiveApiUser('api/company/rides/[id]/quote-response', request)` + `getUserScopedSupabaseClient` + `assertPasswordChangeNotRequired`.
- **Request:**
  ```json
  {
    "quote_id": "uuid",
    "decision": "ACCEPT" | "REJECT",
    "reason": "opcional (max 250 chars)"
  }
  ```
- **Acción:** Invoca `respond_corporate_ride_quote_atomic(p_ride_id, p_quote_id, p_decision, p_reason)` con `supabaseUser` (RLS + `auth.uid()`).
- **Response `200`:** `{ success: true, ride_id, quote_id, decision, fare_status, ride_status, initial_fare, total_fare }`.
- **Errores:** `400` (payload inválido), `401` (FASE 05 / conflicto Dual Transport), `403` (rol/aislamiento `D-039`), `404` (carrera/cotización no visible), `409` (`QUOTE_ALREADY_RESPONDED` / `RIDE_ALREADY_CANCELLED`), `410` (`QUOTE_EXPIRED`).

### 6.2. Extensión de `GET /api/company/rides` y `GET /api/company/rides/[id]`
- Incluir proyección `active_quote`: `{ id, quote_source, proposed_fare, quote_status, expires_at, created_at, responded_at }` obtenida vía RLS de `ride_quotes` (sin `service_role`).

---

## 7. Reglas de Autorización

| Rol | Generar Cotización (`MANUAL_OPERATOR`) | Visualizar Cotización | Aceptar / Rechazar Cotización |
|---|---|---|---|
| `SUPERADMIN`, `ADMIN`, `SUPERVISOR`, `OPERATOR` | **Sí** (`quote_ride_fare_atomic`) | Sí (Central) | **No** (`42501` — exclusivo del cliente) |
| `PRIMARY_ADMIN` (`CLIENT_USER` activo) | **No** (`42501`) | Sí (todas las de `root_company_id_snapshot`) | **Sí** (cualquier carrera de su `root_company_id_snapshot`) |
| `REQUESTER` (`CLIENT_USER` activo) | **No** (`42501`) | Sí (solo `rides.customer_id = cu.customer_id`, `D-039`) | **Sí** (solo sus propias carreras `D-039`) |
| `LEGACY_SHARED`, `DRIVER`, inactivos | **No** (`42501`) | **No** | **No** |

---

## 8. Reglas de Integridad Transaccional

1. **Atomicidad y locks pesimistas:** `quote_ride_fare_atomic` y `respond_corporate_ride_quote_atomic` bloquean `public.rides` y `public.ride_quotes` con `FOR UPDATE`.
2. **Anti-doble respuesta:** Si `quote_status <> 'PENDING_RESPONSE'` o `rides.fare_status <> 'quoted'`, devuelve error de conflicto (`409`).
3. **Inmutabilidad tras aceptación:** Una vez `fare_status = 'confirmed'`, ninguna RPC de cotización permite modificar `initial_fare`.
4. **Expiración fail-closed:** Si `expires_at <= clock_timestamp()`, `respond_corporate_ride_quote_atomic` marca `EXPIRED` / `expired` y rechaza la aceptación (`410 QUOTE_EXPIRED`).
5. **Bloqueo de despacho:** Tanto `assign_ride_driver_atomic` como `update_ride_status_atomic` y `assign_corporate_favorite_driver_atomic` exigen `fare_status = 'confirmed'` (nunca `pending_confirmation`, `quoted`, `rejected` ni `expired`).
6. **Auditoría:** Todas las transiciones (`Cotización Emitida`, `Cotización Aceptada por Cliente`, `Cotización Rechazada — Carrera Cancelada`, `Cotización Vencida`) se insertan en `public.ride_timeline`.

---

## 9. Impacto en WebApp (`apps/jat-app`)

- **Kanban `/operations` (`app/(dashboard)/operations/page.tsx`):**
  - Mostrar badges diferenciados para `pending_confirmation` (*"Por cotizar"*), `quoted` (*"Esperando aprobación cliente — Bs. X"*), `expired` (*"Cotización vencida — Recotizar"*).
  - Deshabilitar botón **"Asignar"** y **"En Camino"** cuando `fare_status !== 'confirmed'`.
  - Cambiar acción de operador de `confirmRideFare` a `quoteRideFare` (con selector opcional de vigencia, default `60 min`).
- **Portal Corporativo (`CompanyRidesList.tsx`):**
  - Cuando `ride.fare_status === 'quoted'`, mostrar tarjeta destacada con `active_quote.proposed_fare`, vigencia y botones **"Aceptar Tarifa"** / **"Rechazar y Cancelar"**.

---

## 10. Impacto en Android (`apps/jat-driver`)

- En `CorporateRide` (`domain/`) y `CorporateRideDetailScreen` (`presentation/`):
  - Estado `pending_confirmation`: banner *"Central está cotizando tu ruta"*.
  - Estado `quoted`: tarjeta destacada (`FareHighlightBox`) con `Bs. <proposed_fare>`, indicador de vigencia y botones **"Aceptar Tarifa"** / **"Rechazar"** -> `POST /api/company/rides/[id]/quote-response` -> actualización inmediata del detalle (`confirmed` listo para asignación, o `cancelled` si rechazó).
  - Estado `expired`: mensaje *"La cotización venció sin respuesta; puedes solicitar recotización o cancelar"*.

---

## 11. Preparación para Mapas

- Cuando en una fase futura el motor cartográfico calcule una tarifa automática, creará la carrera junto con un registro `ride_quotes` con `quote_source = 'AUTOMATIC_MAP'`, `proposed_fare` calculado y `metadata = { distance_km, duration_min, provider }` usando `CorporateLocationPoint`, entrando exactamente al mismo flujo de aceptación/rechazo (`respond_corporate_ride_quote_atomic`) sin duplicar estados ni pantallas.

---

## 12. Migraciones Necesarias (`apps/jat-app/supabase/migrations/`)

1. Nueva migración SQL + rollback:
   - Crear tabla `public.ride_quotes` + índices + RLS (`SELECT` por roles internos y `CLIENT_USER` bajo `D-039`, sin `INSERT`/`UPDATE`/`DELETE` directo desde cliente).
   - `ALTER TABLE public.rides`: ampliar `rides_fare_status_check` y agregar `active_quote_id`.
   - Crear `public.quote_ride_fare_atomic(p_ride_id, p_proposed_fare, p_expires_in_minutes)` (y mantener compatibilidad controlada o reemplazar `confirm_ride_fare_atomic`).
   - Crear `public.respond_corporate_ride_quote_atomic(p_ride_id, p_quote_id, p_decision, p_reason)`.
   - Actualizar `public.assign_ride_driver_atomic` y `public.update_ride_status_atomic` para exigir `fare_status = 'confirmed'` en cualquier asignación o inicio.

---

## 13. Plan de Pruebas

1. **PG17 Local (`DB` + `DB_RB`):** RBAC de `quote_ride_fare_atomic` y `respond_corporate_ride_quote_atomic`, aislamiento `REQUESTER` (`D-039`), concurrencia (`FOR UPDATE`), doble aceptación (`409`), expiración (`410`), rechazo -> cancelación, bloqueo en `assign_ride_driver_atomic` y `update_ride_status_atomic` cuando `fare_status IN ('pending_confirmation', 'quoted', 'rejected', 'expired')`.
2. **BFF Staging HTTP:** `POST /api/company/rides/[id]/quote-response` en Dual Transport (Bearer + Cookie), conflicto Dual Transport (`401`), `DRIVER` (`403`), `REQUESTER` ajeno (`404`).
3. **WebApp + Flutter:** `tsc`, `eslint`, `next build`, `flutter analyze`, `flutter test` y QA E2E en `emulator-5554` contra Staging.

---

## 14. Riesgos y Dependencias

- **Compatibilidad Kanban / tests heredados:** Actualizar `test_f03_b2_rpc_authorization_hardening.mjs` si `confirm_ride_fare_atomic` cambia de semántica (`pending_confirmation -> confirmed` vs `quoted`), o mantener `quote_ride_fare_atomic` como nueva RPC principal.
- **Notificación de cotización al cliente en Android:** Al no haber Push FCM para `CLIENT_USER` en este MVP, el cliente verá la cotización al refrescar/reanudar detalle o lista.

---

## 15. Archivos y Componentes Afectados (Referencia Futura)

- **SQL:** nueva migración + rollback en `apps/jat-app/supabase/migrations/`.
- **Backend/Web:** `lib/services/rides.ts`, `lib/services/corporate-rides.ts`, `app/api/company/rides/route.ts`, `app/api/company/rides/[id]/route.ts`, nuevo `app/api/company/rides/[id]/quote-response/route.ts`, `app/(dashboard)/operations/page.tsx`, `components/corporate/CompanyRidesList.tsx`.
- **Android:** `apps/jat-driver/lib/features/corporate/` (modelos, `HttpCorporateBffService`, pantallas de solicitud y detalle).

---

## 16. Estrategia de Implementación Incremental

1. **Etapa 1 (SQL + PG17 + Staging DB):** Migración `ride_quotes` + RPCs + guardas de asignación, validada en PG17 y Staging.
2. **Etapa 2 (BFF + WebApp):** Endpoint `/api/company/rides/[id]/quote-response`, actualización Kanban (`/operations`) y `CompanyRidesList.tsx` + pruebas HTTP en Staging.
3. **Etapa 3 (Flutter Bloque 4B–4D):** Shell corporativo, solicitud, historial, detalle con aceptación/rechazo de cotización, comprobante digital y QA E2E en `emulator-5554`.

---

## 17. Architectural Review Remediation

Esta sección resuelve las siete observaciones de la revisión arquitectónica final, incorporando la **preasignación protegida de motoqueros favoritos** para carreras fuera de tarifario.

### 17.1. OBSERVACIÓN 1 — Integridad entre `rides` y `ride_quotes`

- **Evidencia del estado actual:** `public.rides` no tiene columna `active_quote_id` ni existe aún `public.ride_quotes`. Una FK simple `rides.active_quote_id -> ride_quotes(id)` permitiría por error o bug apuntar a una cotización cuyo `ride_id` pertenezca a otra carrera.
- **Problema identificado:** Riesgo de desalineación referencial (`ride_A.active_quote_id -> quote_de_ride_B`) y posibilidad de múltiples cotizaciones en estado `PENDING_RESPONSE` para la misma carrera.
- **Alternativa evaluada:** Validar únicamente en código PL/pgSQL dentro de las RPCs vs. imponer invariantes nativos en PostgreSQL.
- **Decisión arquitectónica:** Imponer integridad referencial compuesta y unicidad parcial directamente en PostgreSQL:
  1. En `public.ride_quotes`: `CONSTRAINT uq_ride_quotes_id_ride UNIQUE (id, ride_id)`.
  2. En `public.rides`: `CONSTRAINT fk_rides_active_quote_same_ride FOREIGN KEY (active_quote_id, id) REFERENCES public.ride_quotes (id, ride_id)` (`MATCH SIMPLE`: cuando `active_quote_id IS NULL` no exige fila; cuando es no nulo, garantiza `ride_quotes.id = rides.active_quote_id` **y** `ride_quotes.ride_id = rides.id`).
  3. Índice único parcial anti-múltiples cotizaciones activas: `CREATE UNIQUE INDEX uq_ride_quotes_one_pending_per_ride ON public.ride_quotes (ride_id) WHERE quote_status = 'PENDING_RESPONSE';`.
- **Componentes afectados / Impacto:** Solo esquema SQL (`public.ride_quotes`, `public.rides`) y migración Bloque 4B. Sin impacto extra en WebApp/Android.
- **Riesgos y pruebas:** Probar en PG17 inserción de FK cruzada entre dos carreras (debe fallar con `23503`) y doble `PENDING_RESPONSE` para una misma carrera (debe fallar con `23505`).

---

### 17.2. OBSERVACIÓN 2 — Protección contra confirmación directa

- **Evidencia del estado actual:**
  - `public.confirm_ride_fare_atomic(UUID, NUMERIC)` (`20261215000003` L284–395) es `SECURITY DEFINER` con `GRANT EXECUTE ... TO authenticated` (y `REVOKE ... FROM PUBLIC, anon, service_role`), permitiendo a `SUPERADMIN`, `ADMIN`, `SUPERVISOR` y `OPERATOR` pasar `fare_status = 'pending_confirmation'` directo a `'confirmed'`.
  - Es invocada por `confirmRideFare()` (`apps/jat-app/lib/services/rides.ts` L604) desde `handleConfirmFare()` (`apps/jat-app/app/(dashboard)/operations/page.tsx` L1536).
  - `create_corporate_ride_atomic` solo fija `confirmed` en creación cuando `resolve_effective_corporate_fare` encuentra tarifa contractual; `assign_ride_driver_atomic` y `update_ride_status_atomic` no modifican `fare_status`.
- **Problema identificado:** Si `confirm_ride_fare_atomic` sigue habilitada o si una operadora/cliente con sesión `authenticated` realiza un `UPDATE` directo sobre `rides` (bajo `rides_update_policy`), podría saltar la aceptación expresa del cliente.
- **Alternativa evaluada:** Cambiar solo el botón en WebApp vs. cerrar el bypass en PostgreSQL.
- **Decisión arquitectónica:**
  1. **Deshabilitar confirmación directa en BD:** Reemplazar `confirm_ride_fare_atomic` para que rechace la operación con `ERRCODE = '42501'` (`'Confirmación directa deshabilitada: utilice quote_ride_fare_atomic y espere aceptación del cliente'`) y revocar `EXECUTE` a `authenticated` (o eliminarla tras actualizar `test_f03_b2_rpc_authorization_hardening.mjs`).
  2. **Trigger de guarda sobre `public.rides` (`BEFORE UPDATE`):** Impedir mutaciones directas de `initial_fare`, `total_fare` (salvo recargos/tiempo de espera vía sus RPCs autorizadas) o transiciones de `fare_status` hacia `'confirmed'` cuando `OLD.fare_status IN ('pending_confirmation', 'quoted', 'rejected', 'expired')` si no existe variable de sesión transaccional `current_setting('jat.quote_rpc_authorized', true) = '1'` seteada exclusivamente mediante `SET LOCAL` dentro de `respond_corporate_ride_quote_atomic`.
  3. **Preservación contractual:** Las carreras con coincidencia en `resolve_effective_corporate_fare` nacen directamente con `fare_status = 'confirmed'` en `INSERT` (fuera de este trigger de `UPDATE`), conservando 100% su flujo actual.
- **Impacto:** SQL/RPC (`confirm_ride_fare_atomic`, trigger guarda, nuevas RPCs), `rides.ts` (`quoteRideFare` en lugar de `confirmRideFare`), `/operations` Kanban.
- **Riesgos y pruebas:** Verificar en PG17 que ni `OPERATOR`/`ADMIN` ni `CLIENT_USER` pueden hacer `UPDATE public.rides SET fare_status = 'confirmed'` ni llamar a `confirm_ride_fare_atomic` sobre una carrera fuera de tarifario.

---

### 17.3. OBSERVACIÓN 3 — Expiración coherente sin procesos costosos

- **Evidencia del estado actual:** No existe mecanismo de expiración de cotizaciones ni columna `expires_at`.
- **Problema identificado:** Si una cotización vence sin respuesta, `rides.fare_status` y `ride_quotes.quote_status` podrían quedar desincronizados o requerir cron jobs/polling agresivo para materializar el vencimiento.
- **Alternativa evaluada:** `pg_cron` / worker periódico por minuto vs. **expiración lazy fail-closed por reloj autoritativo (`clock_timestamp()`) + materialización atómica en escritura**.
- **Decisión arquitectónica:**
  1. **Fuente de verdad temporal:** `ride_quotes.expires_at` (`TIMESTAMPTZ`).
  2. **Lectura (cero escrituras en `GET`):** `GET /api/company/rides`, `GET /api/company/rides/[id]` y la consulta de `/operations` proyectan `is_expired = (active_quote.quote_status = 'PENDING_RESPONSE' AND clock_timestamp() >= active_quote.expires_at)` y `effective_fare_status = CASE WHEN fare_status = 'quoted' AND is_expired THEN 'expired' ELSE fare_status END`.
  3. **Escritura fail-closed en `respond_corporate_ride_quote_atomic`:** Si `v_quote.quote_status = 'PENDING_RESPONSE'` y `clock_timestamp() >= v_quote.expires_at`, actualiza atómicamente `ride_quotes.quote_status = 'EXPIRED'`, `rides.fare_status = 'expired'`, libera la reserva de motoquero (`driver_quote_reservations.status = 'EXPIRED'`), registra `'Cotización Vencida'` en `ride_timeline` y retorna `410 QUOTE_EXPIRED`.
  4. **Re-cotización en `quote_ride_fare_atomic`:** Si existe una cotización previa `PENDING_RESPONSE` (vigente o ya vencida), la cierra como `'EXPIRED'` (si `expires_at <= clock_timestamp()`) o `'SUPERSEDED'` (si aún estaba vigente), inserta la nueva cotización `'PENDING_RESPONSE'` (conservando íntegro el historial de `ride_quotes`) y actualiza `rides.active_quote_id` y `rides.fare_status = 'quoted'`.
- **Impacto:** SQL (`quote_ride_fare_atomic`, `respond_corporate_ride_quote_atomic`), BFF (`effective_fare_status`), WebApp y Android (countdown informativo + manejo `410`).
- **Riesgos y pruebas:** Probar en PG17 aceptación tras `expires_at`, consulta en lectura post-expiración y re-cotización verificando conservación del historial.

---

### 17.4. OBSERVACIÓN 4 — Preasignación de motoqueros favoritos

- **Evidencia del estado actual verificada:**
  - `drivers.status` usa `'available'`, `'busy'`, `'offline'`, `'baja'`.
  - `assign_ride_driver_atomic` (`20261215000002` L94–112) y `assign_corporate_favorite_driver_atomic` (`20261215000003` L616–645) aplican límite de capacidad: **máximo 1 carrera `'ontheway'` y máximo 1 carrera `'assigned'`** (total máximo 2 activas).
  - `assign_corporate_favorite_driver_atomic` (L557–584), cuando `v_ride.fare_status = 'pending_confirmation'`, **no persiste `preferred_driver_id` ni reserva disponibilidad**; solo escribe un evento en `ride_timeline`.
  - **Brecha RLS detectada en `drivers_select_policy` (`20261202000002` L158):** solo permite `SELECT` en `public.drivers` a `SUPERADMIN`, `ADMIN`, `SUPERVISOR`, `OPERATOR` o al propio `profile_id = auth.uid()`. Actualmente `corporate-rides.ts` (L217–240) consulta `company_favorite_drivers` con join a `drivers` usando `supabaseUser` (`CLIENT_USER`) y solo filtra `status !== 'baja'`, sin validar `'offline'` ni capacidad ocupada.
- **Problema identificado:** Guardar un `driver_id` en `rides` no reserva capacidad ni evita colisiones entre operadoras; además, `CLIENT_USER` no puede ver disponibilidad real de favoritos bajo el RLS actual de `drivers`, y asignar `rides.status = 'assigned'` antes de aceptar la cotización violaría el bloqueo de despacho.
- **Alternativa evaluada:**
  - *A:* Guardar solo `preferred_driver_id` en `rides` sin bloqueo de capacidad (no protege contra colisiones).
  - *B:* Tabla dedicada `public.driver_quote_reservations` con bloqueo pesimista `FOR UPDATE` sobre `public.drivers` y conteo explícito en evaluación de capacidad.
- **Decisión arquitectónica (Alternativa B):**
  1. **Tabla `public.driver_quote_reservations`:**
     - Columnas: `id`, `ride_id` (FK `rides`), `quote_id` (nullable hasta que Central cotice), `driver_id` (FK `drivers`), `company_id`, `status` (`'ACTIVE' | 'CONSUMED' | 'RELEASED' | 'EXPIRED' | 'UNAVAILABLE_AT_ACCEPT'`), `reserved_at`, `expires_at`, `released_at`, `release_reason`.
     - Restricciones: `UNIQUE (ride_id) WHERE status = 'ACTIVE'` y `UNIQUE (driver_id) WHERE status = 'ACTIVE'` (un motoquero solo puede tener **una** reserva activa de cotización a la vez, impidiendo reservas simultáneas incompatibles).
  2. **Disponibilidad segura para Android (`GET /api/company/context`):**
     - Nuevo RPC `SECURITY DEFINER` `get_corporate_favorite_drivers_availability(p_company_id UUID)` que valida pertenencia activa del `CLIENT_USER`, filtra `company_favorite_drivers.is_active = TRUE` y retorna únicamente proyección segura (`driver_id`, `movil_number`, `full_name`, `vehicle_type`, `vehicle_plate`, `is_eligible_now`) sin abrir `SELECT` global de `drivers`.
     - `is_eligible_now = TRUE` solo cuando `d.status NOT IN ('baja', 'offline')`, `count_assigned = 0`, `total_active < 2` y **no existe** reserva `'ACTIVE'` vigente (`expires_at > clock_timestamp()`) para ese `driver_id`.
  3. **Registro de preasignación (`create_corporate_ride_atomic` / `reserve_favorite_driver_for_quote_atomic`):**
     - Bloquea `public.drivers` (`FOR UPDATE`), verifica elegibilidad real y crea la reserva `'ACTIVE'` con `expires_at = NOW() + interval '60 minutes'` (configurable). Si el motoquero dejó de estar elegible en ese instante, la carrera igual se crea en `pending_confirmation` sin reserva y se notifica al cliente.
  4. **Protección contra asignaciones incompatibles y concurrencia:**
     - `assign_ride_driver_atomic` (despacho normal) y `assign_corporate_favorite_driver_atomic` (tarifario) bloquean `public.drivers` (`FOR UPDATE`) y verifican si existe una reserva `'ACTIVE'` vigente (`expires_at > clock_timestamp()` y `ride_id <> p_ride_id`). Si el motoquero tiene una reserva activa vigente, rechazan la asignación normal incompatible con mensaje claro (*"El motoquero está reservado temporalmente para una cotización pendiente hasta HH:MM"*), evitando condiciones de carrera entre operadoras. *(Nota: Central conserva una acción explícita de liberación si requiere reasignar manualmente por contingencia, registrando en `ride_timeline`.)*
  5. **Conversión o liberación en `respond_corporate_ride_quote_atomic`:**
     - **ACCEPT (cotización vigente):** Bloquea `rides`, `ride_quotes`, `driver_quote_reservations` y `drivers` (`FOR UPDATE`). Siempre confirma la tarifa (`fare_status = 'confirmed'`). Si existe reserva `'ACTIVE'` y el motoquero sigue disponible (`status NOT IN ('baja', 'offline')`, `count_assigned = 0`, `total_active < 2`), convierte atómicamente la reserva en asignación (`rides.driver_id = v_res.driver_id`, `rides.status = 'assigned'`, `drivers.status = 'busy'`, `reservation.status = 'CONSUMED'`). Si el motoquero dejó de estar disponible o perdió capacidad antes de la aceptación, marca `reservation.status = 'UNAVAILABLE_AT_ACCEPT'`, **mantiene la tarifa confirmada**, deja `rides.status = 'pending'` y `driver_id = NULL` para despacho manual de Central, y registra el evento en `ride_timeline`.
     - **REJECT:** Cancela la carrera (`status = 'cancelled'`, `fare_status = 'rejected'`), marca `reservation.status = 'RELEASED'` y conserva historial.
     - **EXPIRED:** Marca `reservation.status = 'EXPIRED'` y `quote_status = 'EXPIRED'`, liberando al motoquero.
- **Impacto:** SQL (nueva tabla, RLS, `get_corporate_favorite_drivers_availability`, actualización de `assign_ride_driver_atomic`, `assign_corporate_favorite_driver_atomic`, `quote_ride_fare_atomic`, `respond_corporate_ride_quote_atomic`), BFF (`getCorporatePortalContext`, `createCorporateRide`, `quote-response`), Kanban (`/operations` mostrando badge de reserva), Android (selector de favoritos solo elegibles).
- **Riesgos y pruebas:** Pruebas PG17 de concurrencia entre dos operadoras/clientes sobre el mismo motoquero, conversión a `assigned` tras `ACCEPT`, liberación tras `REJECT`/`EXPIRED`, y degradación segura a `pending` cuando el motoquero pasa a `offline` antes de `ACCEPT`.

---

### 17.5. OBSERVACIÓN 5 — Consistencia de estados

- **Evidencia y problema:** Evitar fuentes de verdad duplicadas entre `rides.fare_status`, `ride_quotes.quote_status`, `rides.status`, `rides.active_quote_id` y `driver_quote_reservations.status`.
- **Decisión arquitectónica (Matriz de Estados Válidos):**

| Escenario | `rides.status` | `rides.fare_status` | `rides.active_quote_id` | `ride_quotes.quote_status` | `driver_quote_reservations.status` |
|---|---|---|---|---|---|
| Tarifario contractual (sin favorito) | `pending` / `assigned` / `ontheway` / `completed` | `confirmed` | `NULL` | *(sin fila)* | *(sin fila)* |
| Fuera de tarifario, esperando cotización | `pending` | `pending_confirmation` | `NULL` | *(sin fila)* | `ACTIVE` (opcional) / *(sin fila)* |
| Cotizada, esperando respuesta cliente | `pending` | `quoted` | `<quote_id>` | `PENDING_RESPONSE` | `ACTIVE` (opcional) / *(sin fila)* |
| Aceptada (con favorito disponible) | `assigned` | `confirmed` | `<quote_id>` | `ACCEPTED` | `CONSUMED` |
| Aceptada (sin favorito o no disponible) | `pending` | `confirmed` | `<quote_id>` | `ACCEPTED` | `UNAVAILABLE_AT_ACCEPT` / *(sin fila)* |
| Rechazada por cliente | `cancelled` | `rejected` | `<quote_id>` | `REJECTED` | `RELEASED` / *(sin fila)* |
| Cotización vencida | `pending` | `expired` | `<quote_id>` | `EXPIRED` | `EXPIRED` / *(sin fila)* |
| Re-cotizada tras vencimiento/reemplazo | `pending` | `quoted` | `<new_quote_id>` | previa `EXPIRED`/`SUPERSEDED`, nueva `PENDING_RESPONSE` | `ACTIVE` (si vigente) / *(sin fila)* |

- **Combinaciones explícitamente INVÁLIDAS (prohibidas por RPCs/constraints):**
  - `rides.status IN ('assigned', 'ontheway', 'completed')` con `rides.fare_status <> 'confirmed'`.
  - `rides.fare_status = 'quoted'` con `rides.active_quote_id IS NULL` o apuntando a `quote_status <> 'PENDING_RESPONSE'`.
  - `rides.status = 'cancelled'` con `driver_quote_reservations.status = 'ACTIVE'`.

```mermaid
stateDiagram-v2
    [*] --> pending_confirmation : "Fuera de tarifario (reserva ACTIVE opcional)"
    pending_confirmation --> quoted : "quote_ride_fare_atomic()"
    quoted --> confirmed : "respond(...ACCEPT) -> assigned si favorito disponible"
    quoted --> rejected : "respond(...REJECT) -> cancelled + reserva RELEASED"
    quoted --> expired : "clock >= expires_at -> reserva EXPIRED"
    expired --> quoted : "quote_ride_fare_atomic() (nueva cotización)"
```

---

### 17.6. OBSERVACIÓN 6 — Vigencia configurable

- **Evidencia del estado actual:** El diseño previo mencionaba 60 minutos sin rango ni origen centralizado.
- **Decisión arquitectónica:**
  1. **Configuración centralizada:** Variable/parámetro de entorno en BFF (`QUOTATION_EXPIRY_MINUTES`, default `60`) o tabla de configuración de plataforma, validada siempre en PostgreSQL.
  2. **Límites estrictos en PostgreSQL (`quote_ride_fare_atomic`):**
     - `MIN_EXPIRY_MINUTES = 5`, `MAX_EXPIRY_MINUTES = 1440` (24 horas), `DEFAULT_EXPIRY_MINUTES = 60`.
     - Si `p_expires_in_minutes IS NULL` o inválido/fuera de rango: si viene de configuración inválida hace fallback seguro a `60` (o rechaza entrada manual fuera de `[5, 1440]` con error de validación).
  3. **Protección contra manipulación desde cliente:** Los endpoints corporativos (`POST /api/company/rides`, `POST /api/company/rides/[id]/quote-response`) **nunca aceptan** `expires_at` ni TTL del cliente. Solo roles Central (`SUPERADMIN`, `ADMIN`, `SUPERVISOR`, `OPERATOR`) pueden ajustar el TTL dentro de `[5, 1440]`.
  4. **Sincronización con reserva del motoquero:**
     - Previo a cotización (`pending_confirmation`): la reserva inicial nace con `expires_at = NOW() + 60 min` (para no retener indefinidamente a un motoquero si Central demora).
     - Al cotizar (`quote_ride_fare_atomic`): si la reserva sigue `ACTIVE`, su `expires_at` se alinea exactamente al `expires_at` de la cotización (`v_quote_expires_at`), evitando que venza antes o después que la cotización.

---

### 17.7. OBSERVACIÓN 7 — Actualización Android

- **Evidencia del estado actual:** `apps/jat-driver/lib/features/rides/application/driver_rides_controller.dart` implementa Supabase Realtime + `Timer.periodic` fallback polling para `DRIVER`, mientras `apps/jat-driver/lib/features/corporate/` aún no cuenta con pantallas de detalle ni sincronización periódica (y FCM corporativo está fuera del alcance MVP).
- **Problema identificado:** Sin FCM corporativo, Android necesita detectar nueva cotización, aceptación/rechazo, expiración y cambios de disponibilidad de favoritos de forma confiable y con bajo consumo.
- **Decisión arquitectónica:**
  1. **Polling inteligente en primer plano (sin FCM):** En `CorporateRideDetailScreen` y lista activa de carreras corporativas, usar `Timer.periodic` cada `12 segundos` únicamente cuando:
     - La app está en `AppLifecycleState.resumed` (`WidgetsBindingObserver`), **y**
     - La carrera está en estado no terminal (`status IN ('pending', 'assigned', 'ontheway')` o `fare_status IN ('pending_confirmation', 'quoted')`).
     - Al pasar a background (`paused`/`inactive`), cancelar el timer; al volver a `resumed`, ejecutar `refreshNow()` inmediato.
  2. **Refresh inmediato post-acción:** Tras `POST /api/company/rides` y `POST /api/company/rides/[id]/quote-response`, refrescar inmediatamente el detalle y el historial.
  3. **Countdown local informativo:** Calcular tiempo restante en UI contra `active_quote.expires_at` (sin confiar en el reloj local para validez: al llegar a `00:00`, disparar `refreshNow()` para sincronizar con el backend).
  4. **Disponibilidad de favoritos al solicitar:** Refrescar `GET /api/company/context` (`Cache-Control: no-store`) al abrir el selector de motoquero favorito y manejar graciosamente si al confirmar la solicitud el motoquero dejó de estar disponible en ese instante.

---

## 18. Ajustes Finales: Reservas de 10 Minutos, Polling Android (12s) y Análisis de Consumo

Esta sección incorpora las decisiones definitivas sobre el límite temporal de reservas de motoqueros, la estrategia de actualización Android en `12 segundos` y el análisis técnico de capacidad y consumo previo a cualquier implementación.

### 18.1. Decisión: Reserva Temporal del Motoquero (Máximo 10 Minutos)

Se establece un límite máximo estricto de **10 minutos** para la reserva temporal del motoquero favorito seleccionado en una carrera fuera de tarifario, con **dos temporizadores independientes**:

- **`reservation_expires_at`:** `reserved_at + INTERVAL '10 minutes'` (inicia cuando el cliente selecciona al motoquero disponible en `POST /api/company/rides`). **No se permite renovación automática** ni extensión al emitirse la cotización.
- **`quote_expires_at`:** `quoted_at + INTERVAL '10 minutes'` (inicia cuando Central emite la cotización en `quote_ride_fare_atomic`).

#### Reglas Operativas y Transaccionales
1. **Bloqueo de asignaciones incompatibles:** Mientras exista una fila en `public.driver_quote_reservations` con `status = 'ACTIVE'` y `reservation_expires_at > clock_timestamp()`, `assign_ride_driver_atomic` y `assign_corporate_favorite_driver_atomic` rechazan asignar ese motoquero a otra carrera incompatible, evitando condiciones de carrera mediante bloqueo pesimista `FOR UPDATE` sobre `public.drivers`.
2. **No constituye asignación operativa definitiva:** `rides.driver_id` permanece `NULL` y `rides.status = 'pending'` hasta la aceptación expresa del cliente y verificación de vigencia/elegibilidad.
3. **Independencia entre aceptación económica y vigencia de reserva:**
   - Si el cliente **ACEPTA** cuando `reservation_expires_at > clock_timestamp()` y el motoquero sigue elegible (`status NOT IN ('baja', 'offline')`, `count_assigned = 0`, `total_active < 2`): `respond_corporate_ride_quote_atomic` confirma la tarifa (`fare_status = 'confirmed'`) y convierte la reserva en asignación efectiva (`rides.driver_id = v_res.driver_id`, `rides.status = 'assigned'`, `drivers.status = 'busy'`, `reservation.status = 'CONSUMED'`).
   - Si el cliente **ACEPTA** cuando la cotización sigue vigente (`quote_expires_at > clock_timestamp()`) **pero la reserva ya venció** (`reservation_expires_at <= clock_timestamp()`) o el motoquero dejó de estar disponible/perdió capacidad: **se conserva la aceptación económica** (`fare_status = 'confirmed'`, `initial_fare` y `total_fare` fijados), la reserva pasa a `'EXPIRED'` o `'UNAVAILABLE_AT_ACCEPT'`, y la carrera queda en `status = 'pending'`, `driver_id = NULL` para asignación manual por Central.
4. **Liberación ante rechazo o vencimiento de cotización:**
   - Si el cliente **RECHAZA**: carrera pasa a `status = 'cancelled'`, `fare_status = 'rejected'`, reserva pasa inmediatamente a `status = 'RELEASED'`.
   - Si la **cotización vence** (`quote_expires_at <= clock_timestamp()`): cotización pasa a `'EXPIRED'`, `rides.fare_status = 'expired'`, y cualquier reserva `'ACTIVE'` asociada pasa a `'EXPIRED'` liberando al motoquero.
5. **Liberación excepcional por Central:** Nuevo RPC `release_driver_quote_reservation_atomic(p_ride_id, p_reason)` autorizado solo para `SUPERADMIN`, `ADMIN`, `SUPERVISOR` y `OPERATOR`, con motivo obligatorio, marcando `status = 'RELEASED'`, `released_by`, `released_at`, `release_reason` e insertando evento en `public.ride_timeline`.

#### Matriz de Estados y Expiración Independiente (`10 min` / `10 min`)

| Estado de Reserva (`reservation_expires_at`) | Estado de Cotización (`quote_expires_at`) | Acción / Evento | Resultado en `rides` | Resultado en `driver_quote_reservations` |
|---|---|---|---|---|
| `ACTIVE` (vigente) | *(sin cotizar `pending_confirmation`)* | Central cotiza (`quote_ride_fare_atomic`) | `fare_status = 'quoted'`, `status = 'pending'` | Sigue `ACTIVE` manteniendo su `reservation_expires_at` original |
| `ACTIVE` (vigente) | `PENDING_RESPONSE` (vigente) | Cliente `ACCEPT` (motoquero disponible) | `fare_status = 'confirmed'`, **`status = 'assigned'`** | **`CONSUMED`** |
| `ACTIVE` (vigente) | `PENDING_RESPONSE` (vigente) | Cliente `ACCEPT` (motoquero offline/sin cupo) | `fare_status = 'confirmed'`, **`status = 'pending'`** | **`UNAVAILABLE_AT_ACCEPT`** |
| `EXPIRED` (`> 10 min`) | `PENDING_RESPONSE` (vigente) | Cliente `ACCEPT` | `fare_status = 'confirmed'`, **`status = 'pending'`** | **`EXPIRED`** |
| `ACTIVE` o `EXPIRED` | `PENDING_RESPONSE` (vigente) | Cliente `REJECT` | `fare_status = 'rejected'`, `status = 'cancelled'` | **`RELEASED`** |
| `ACTIVE` | `PENDING_RESPONSE` (`> 10 min`) | Cotización vence (`EXPIRED`) | `fare_status = 'expired'`, `status = 'pending'` | **`EXPIRED`** |

---

### 18.2. Decisión: Polling Android Cada 12 Segundos y Arquitectura Consolidada

Se aprueba la frecuencia objetivo de **12 segundos** para el MVP corporativo (sin FCM corporativo en esta fase), **condicionada obligatoriamente** a reemplazar el uso de `GET /api/company/rides` completo por un **endpoint consolidado y liviano** (`GET /api/company/rides/active-sync`), desacoplado para permitir migrar a push FCM en una fase posterior sin rehacer la lógica de UI.

#### 18.2.1. Auditoría de Endpoint Existente vs. Endpoint Consolidado

- **Costo verificado del endpoint actual (`GET /api/company/rides` en `app/api/company/rides/route.ts` + `corporate-rides.ts` + `require-active-user.ts`):**
  1. `requireActiveApiUser`: `1` llamada a Supabase Auth (`auth.getUser`) + `1` consulta `profiles` (+ `1` RPC `is_session_valid_for_cutoff` si `token_valid_after` está definido).
  2. `getCorporatePortalContext`: `7–8` consultas/RPCs SQL redundantes para polling (`profiles`, `company_users`, `resolve_effective_company_contract`, `company_contracts`, `customers`, `resolve_effective_company_destinations`, `company_favorite_drivers`).
  3. `getCompanyRides`: `2–3` consultas SQL (`rides` paginado con `count: 'exact'`, posible segundo `count`, y `corporate_tickets_requester_v`).
  - **Total actual:** **`~11 a 13` operaciones Supabase (Auth + SQL/RPC) por cada solicitud HTTP.**
- **Diseño del endpoint consolidado (`GET /api/company/rides/active-sync`):**
  - Reutiliza `requireActiveApiUser` (Dual Transport + `token_valid_after` + `session_id`), omitiendo completamente `getCorporatePortalContext` (sin `customers`, `destinations`, `company_favorite_drivers`, `contracts` ni `corporate_tickets_requester_v`).
  - Ejecuta **1 única consulta/RPC consolidada (`get_corporate_active_rides_sync`)** con aislamiento estricto por `root_company_id_snapshot` y `customer_id` (`D-039`), filtrando exclusivamente carreras no terminales:
    `WHERE status IN ('pending', 'assigned', 'ontheway') OR fare_status IN ('pending_confirmation', 'quoted', 'expired')`.
  - Proyecta únicamente campos mínimos de seguimiento (`id`, `ride_code`, `status`, `fare_status`, `effective_fare_status`, `initial_fare`, `total_fare`, `active_quote_id`, `proposed_fare`, `quote_expires_at`, `reservation_status`, `reservation_expires_at`, `driver_movil_number`, `updated_at`), respaldada por un **índice parcial** en `public.rides`.
  - **Total optimizado:** `1` llamada Auth + `2–3` operaciones SQL ligeras por solicitud HTTP (**reducción estimada del ~75%–80% en carga SQL** respecto a `GET /api/company/rides`).

#### 18.2.2. Análisis de Consumo y Estimación de Carga

**Datos históricos confirmados (Incidente Diciembre 2026 — referencia de riesgo):**
- `~313.000` invocaciones en Vercel; `6 h 50 min` de Fluid Active CPU frente a un límite de `4 horas`; actividad elevada en rutas Preview; `~191.000` llamadas en Supabase Staging (con antecedente documentado en `FASE03_VERCEL_PREVIEW_POLLING_REALTIME_AUDIT.md` de bucles en `/api/supabase/[...path]` y polling continuo sin pausa en `document.hidden`).

**Estimación teórica de peor caso (polling continuo cada 12s = `300` reqs HTTP/hora/usuario):**

| Usuarios simultáneos | Reqs HTTP/hora (Vercel) | Ops Supabase/h (Endpoint Actual `~12 ops`) | Ops Supabase/h (Consolidado `~3 ops`) | Acumulado Consolidado `1h` / `4h` / `8h` (Vercel inv. \| Ops Supabase) |
|---:|---:|---:|---:|---|
| **10** | `3.000` | `36.000` | `9.000` | `3.000 \| 9k` / `12.000 \| 36k` / `24.000 \| 72k` |
| **25** | `7.500` | `90.000` | `22.500` | `7.500 \| 22.5k` / `30.000 \| 90k` / `60.000 \| 180k` |
| **50** | `15.000` | `180.000` | `45.000` | `15.000 \| 45k` / `60.000 \| 180k` / `120.000 \| 360k` |
| **100** | `30.000` | `360.000` | `90.000` | `30.000 \| 90k` / `120.000 \| 360k` / `240.000 \| 720k` |

> **Nota sobre supuestos vs. datos reales:** La tabla asume el **peor caso** (todos los usuarios simultáneos manteniendo una carrera activa en primer plano de forma ininterrumpida durante 1, 4 u 8 horas). En operación real, al detenerse el polling en background y al finalizar/cancelar la carrera, el consumo esperado por carrera (~10–20 min activos) es una fracción del worst-case; sin embargo, el endpoint actual (`~12 ops/req`) alcanzaría `360.000` ops/h con 100 usuarios, lo que confirma que **es obligatorio usar el endpoint consolidado**.

#### 18.2.3. Optimización, Caché Seguro y Protecciones del Cliente Android

- **Seguridad HTTP:** `Cache-Control: private, no-store` obligatorio (prohibido caché compartida/CDN para evitar exposición entre empresas). Opcionalmente `ETag` privado calculado por usuario (`hash(userId + max(updated_at) + count)`) únicamente tras validar `requireActiveApiUser`, permitiendo respuestas `304` sin serializar JSON cuando no hay cambios.
- **Protecciones obligatorias en Android (`CorporateActiveRidesSyncController`):**
  1. Un **único `Timer`** por sesión corporativa (sin timers por tarjeta/carrera).
  2. **Lock anti-concurrencia (`_isSyncInFlight`):** nunca superponer dos solicitudes HTTP simultáneas.
  3. **Control de ciclo de vida (`WidgetsBindingObserver`):** cancelar inmediatamente el timer y abortar espera al pasar a background; ejecutar `syncNow()` único al volver a `resumed`.
  4. **Detención automática:** apagar el timer inmediatamente cuando la lista de carreras no terminales quede vacía (`activeRides.isEmpty`).
  5. **Refresh inmediato post-acción:** tras `POST /api/company/rides` o `POST /api/company/rides/[id]/quote-response`.
  6. **Timeout y Backoff exponencial ante errores:** timeout HTTP de `10s`; ante fallos consecutivos (`5xx`/red), escalar espera (`24s -> 48s -> 60s`) y restablecer a `12s` exactos en la primera respuesta `200` exitosa.

#### 18.2.4. Presupuesto de Consumo y Criterios de Aceptación del MVP

- **Presupuesto objetivo en QA Staging (antes de Producción):**
  - `<= 4` llamadas Supabase totales (Auth + SQL) por solicitud de `active-sync`.
  - `0` invocaciones de `active-sync` cuando la app está en background o sin carreras no terminales.
  - `Fluid Active CPU` promedio por invocación medido en Vercel Logs/Observability dentro de margen seguro para la concurrencia esperada del piloto.
- **Métricas a monitorear obligatoriamente en QA y Post-Release:**
  - **Vercel:** Invocaciones totales en `/api/company/rides/active-sync`, duración promedio (`ms`) y consumo acumulado de `Fluid Active CPU` (vs. tope del plan).
  - **Supabase:** Llamadas a `auth.getUser`, ejecuciones/latencia de `get_corporate_active_rides_sync` y ausencias de bucles `4XX` en logs.

---

### 18.3. Matriz de Decisiones Consolidadas

| Elemento | Decisión |
|---|---|
| Reserva máxima del motoquero | 10 minutos desde la selección |
| Renovación automática | No permitida |
| Vigencia máxima de cotización | 10 minutos desde emisión |
| Aceptación de tarifa sin reserva vigente | Permitida; asignación manual posterior |
| Polling Android | Cada 12 segundos |
| Polling en segundo plano | No permitido |
| Polling sin carreras activas | No permitido |
| Solicitudes concurrentes | No permitidas |
| Endpoint | Consolidado y optimizado (`GET /api/company/rides/active-sync`) |
| FCM corporativo | Fuera del MVP |
| Análisis de consumo | Obligatorio antes de implementar (completado en §18.2) |

---

**Dictamen Final de Diseño Funcional:** **`READY FOR IMPLEMENTATION`** *(Sujeto a implementar obligatoriamente el endpoint consolidado `GET /api/company/rides/active-sync` — prohibido usar `GET /api/company/rides` completo para polling — y validar las métricas de consumo de §18.2.4 y §19 durante el QA en Staging antes de promover a Producción).*

---

## 19. Análisis de Capacidad, Consumo y Eficiencia del Polling Corporativo

Este análisis evalúa la viabilidad operativa del polling cada `12 segundos` en Android (`CLIENT_USER`) sobre `GET /api/company/rides/active-sync` + `get_corporate_active_rides_sync`, contrastando el diseño contra la evidencia histórica del incidente de diciembre de 2026 y sin modificar código ni infraestructura.

### 19.1. Evidencia Histórica del Incidente (Diciembre 2026)

Según `FASE03_VERCEL_PREVIEW_POLLING_REALTIME_AUDIT.md` (análisis del período `2026-12-17` a `2026-12-19`) y los registros históricos reportados:
- **Hechos confirmados:** Se observaron `~313.000` invocaciones en Vercel, `6 h 50 min` de *Fluid Active CPU* frente a un límite de `4 horas`, actividad elevada en Preview (`~134.000` invocaciones a `/api/supabase/[...path]`, `26.000` respuestas `4XX` en `/api/supabase/realtime/v1/websocket`) y `~191.000` llamadas externas a Supabase Staging.
- **Factores verificados en código (multicausal):** (1) bucle WebSocket `403` en `/driver` degradando permanentemente a polling cada `10s`; (2) `setInterval` activos incluso con Realtime/SSE conectado y **sin pausa en `document.hidden`**; (3) multiplicación `2x` en `/api/supabase/[...path]` (`auth.getUser()` + `fetch(upstream)`); (4) consultas repetitivas en `/operations` (`user_permissions` doble, `rides`, `drivers`, `companies`, `profiles`).
- **Lección directa para FASE 08:** El riesgo no proviene únicamente del intervalo (`12s`), sino de multiplicar **consultas redundantes × ausencia de pausa en background × tormentas de reconexión**.

### 19.2. Desglose Exacto de Operaciones por Solicitud (`active-sync`)

Inspección directa de `apps/jat-app/lib/auth/require-active-user.ts` y `apps/jat-app/lib/supabase/user-scoped.ts`:

| Paso | Componente | Tipo de operación | Condición |
|---|---|---|---|
| 1 | `requireActiveApiUser` → `supabaseAdmin.auth.getUser(bearerToken)` | Llamada HTTP a Supabase Auth (GoTrue) | Siempre (`1`) |
| 2 | `requireActiveApiUser` → `SELECT role, is_active, token_valid_after FROM profiles` | Consulta PostgreSQL (PostgREST) | Siempre (`1`) |
| 3 | `requireActiveApiUser` → `rpc('is_session_valid_for_cutoff', ...)` | RPC PostgreSQL | Condicional: solo si `token_valid_after` no es `NULL`/`-infinity` (`0` o `1`) |
| 4 | `getUserScopedSupabaseClient(..., 'bearer')` | Construcción local de cliente | `0` llamadas externas/SQL |
| 5 | `rpc('get_corporate_active_rides_sync')` | RPC PostgreSQL consolidada | Siempre (`1`) |

**Resultado verificado (estimación pendiente de medición en Staging):**
- **`3` operaciones Supabase** (`1` Auth + `2` PostgreSQL) cuando `token_valid_after` es nulo/`-infinity`.
- **`4` operaciones Supabase** (`1` Auth + `3` PostgreSQL) cuando existe `token_valid_after` activo (p. ej. tras logout global o cambio de contraseña).
- Frente a `GET /api/company/rides` actual (`~11–13` ops por incluir `getCorporatePortalContext` y `corporate_tickets_requester_v`), `active-sync` reduce la carga entre **~69% y ~75%**.

### 19.3. Escenarios de Capacidad (Peor Caso Continuo: 8 Horas, `300 req/h/usuario`)

| Escenario | Usuarios | HTTP/h (Vercel) | HTTP 8h (Vercel) | Ops Supabase/h (`3` / `4` ops) | Ops Supabase 8h (`3` / `4` ops) | SQL PostgreSQL/h (`2` / `3` SQL) | SQL PostgreSQL 8h (`2` / `3` SQL) |
|---|---:|---:|---:|---:|---:|---:|---:|
| **Bajo** | 10 | `3.000` | `24.000` | `9.000` / `12.000` | `72.000` / `96.000` | `6.000` / `9.000` | `48.000` / `72.000` |
| **Medio** | 25 | `7.500` | `60.000` | `22.500` / `30.000` | `180.000` / `240.000` | `15.000` / `22.500` | `120.000` / `180.000` |
| **Alto** | 50 | `15.000` | `120.000` | `45.000` / `60.000` | `360.000` / `480.000` | `30.000` / `45.000` | `240.000` / `360.000` |
| **Estrés** | 100 | `30.000` | `240.000` | `90.000` / `120.000` | `720.000` / `960.000` | `60.000` / `90.000` | `480.000` / `720.000` |

> **Supuesto de peor caso vs. uso operativo real:** La tabla asume que el 100% de los usuarios mantienen una carrera activa en primer plano durante 8 horas seguidas sin pausa. Con un ciclo real promedio de `15 min` activos por carrera (`duty cycle = 25%`), la carga efectiva se reduce a ~¼ del peor caso (`~7.500 req/h` en escenario de `100` usuarios). Por el contrario, si ocurrieran errores `5xx` sin backoff o reintentos concurrentes, la carga podría multiplicarse.

### 19.4. Análisis de Vercel (Invocaciones y Modelo de *Fluid Active CPU*)

- **Invocaciones:** `1` invocación de Serverless/Fluid Function por cada solicitud HTTP `GET /api/company/rides/active-sync`.
- **Modelo de estimación de *Fluid Active CPU*:** No existe medición real todavía para esta ruta; no debe asumirse un valor fijo. Modelo para validar en QA:
  `Fluid_Active_CPU_horas = (Invocaciones_totales × CPU_activo_promedio_ms) / 3.600.000`
  *(Referencia paramétrica ilustrativa para `240.000` invocaciones en 8h: a `10 ms` de CPU activo = `0.67 h`; a `30 ms` = `2.00 h`; a `60 ms` = `4.00 h`.)*
- **Respuesta sin cambios vs. con cambios:** Aunque una respuesta sea mínima o `304`, la función Vercel **sí se invoca** y ejecuta `requireActiveApiUser` + consulta de versión/estado; el ahorro de `304` o payload mínimo ocurre en serialización JSON y ancho de banda, no en eliminación de invocaciones.
- **Impacto Preview vs. Production:** Evitar dejar dispositivos de QA/emuladores corriendo indefinidamente contra Preview (`staging.motojat.santacruzdevs.com`), ya que el consumo de invocaciones y CPU de Preview comparte cuota de cuenta/proyecto según el plan contratado *(límites exactos del plan pendientes de verificación)*.
- **Métricas a observar en Vercel QA:** Invocaciones en `/api/company/rides/active-sync`, duración promedio y `p95`, porcentaje de errores `4XX`/`5XX` y consumo de *Fluid Active CPU* en Vercel Observability/Logs.

### 19.5. Análisis de Supabase y Seguridad de `get_corporate_active_rides_sync`

- **Carga y conexiones:** PostgREST/Supavisor multiplexa las consultas cortas de solo lectura (`SELECT` sin transacciones largas ni `FOR UPDATE`), evitando bloqueos sobre `rides`, `ride_quotes` o `driver_quote_reservations`.
- **Invariantes obligatorios de `get_corporate_active_rides_sync`:**
  1. **Solo lectura:** `STABLE` (nunca `VOLATILE` con `INSERT`/`UPDATE`/`DELETE` durante sincronización).
  2. **Aislamiento corporativo (`D-039`):** Filtra por `auth.uid()` → `company_users` (`is_active = TRUE`, excluyendo `LEGACY_SHARED`): `PRIMARY_ADMIN` ve carreras de su `root_company_id_snapshot`; `REQUESTER` ve únicamente `rides.customer_id = cu.customer_id` y sucursales activas asignadas.
  3. **Sin datos estáticos:** No consulta `customers`, `company_destinations`, `company_favorite_drivers`, `company_contracts` ni `corporate_tickets_requester_v`.
  4. **Solo carreras no terminales:** `status IN ('pending', 'assigned', 'ontheway') OR fare_status IN ('pending_confirmation', 'quoted', 'expired')`.

### 19.6. Evaluación de Optimizaciones

| Optimización | Evaluación y decisión |
|---|---|
| **A. Endpoint consolidado** | **Obligatoria.** Una sola llamada `GET /api/company/rides/active-sync` sustituye múltiples consultas y evita `getCorporatePortalContext`. |
| **B. Respuestas sin cambios (`ETag` / hash)** | **Opcional de bajo impacto en CPU.** Un `ETag` privado (`hash(userId + max(updated_at) + count)`) permite responder `304 Not Modified` reduciendo egress, pero **no evita** la invocación en Vercel ni la validación `requireActiveApiUser` + consulta de versión en PostgreSQL. |
| **C. Caché** | **Solo `Cache-Control: private, no-store`.** Prohibido `s-maxage`, `public` o caché en CDN/Edge que pueda mezclar respuestas entre empresas o usuarios. |
| **D. Índices PostgreSQL** | **Recomendado (sin crear aún):** Índice parcial `idx_rides_corp_active_sync ON public.rides (root_company_id_snapshot, customer_id, updated_at DESC) WHERE status IN ('pending', 'assigned', 'ontheway') OR fare_status IN ('pending_confirmation', 'quoted', 'expired')`. |
| **E. Sincronización futura** | **Compatible sin reconstrucción.** `CorporateActiveRidesSyncController` encapsula la fuente de actualización; en fase futura puede suscribirse a Supabase Realtime privado o FCM corporativo para disparar `syncNow()` por evento y reducir el polling a fallback. |

### 19.7. Backoff, Jitter y Prevención de Tormentas de Reconexión

- **Secuencia ante errores (`5xx` / timeout `10s` / red):** `12s` (normal) → `24s` (error 1) → `48s` (error 2) → `60s` tope (error 3+).
- **Jitter obligatorio:** Agregar jitter positivo (`+0` a `+2s` en ciclo normal / reanudación, y `+0%` a `+20%` en cada paso de backoff) para evitar que múltiples dispositivos que recuperen red o vuelvan al primer plano simultáneamente golpeen el backend en el mismo milisegundo (*thundering herd*).
- **Control estricto:** `_isSyncInFlight` impide solicitudes duplicadas; al pasar a background se cancela el timer y la espera pendiente; al volver a primer plano se ejecuta un único `syncNow()` coalescido.

### 19.8. Presupuesto Técnico de Consumo (MVP) y Datos Pendientes de Medición

- **Objetivo de diseño MVP:** Hasta `25–50` usuarios corporativos simultáneos activos (`7.500–15.000 req/h` en peor caso continuo, `~22.500–60.000 ops Supabase/h`), operando con `<= 4` operaciones Supabase totales por solicitud (`<= 3` SQL en PostgreSQL).
- **Objetivos de latencia del endpoint:** Mediana `< 250 ms`, Percentil 95 (`p95`) `< 600 ms`, timeout cliente `10.000 ms`.
- **Umbrales de alerta recomendados:** Tasa de errores `5XX > 2%`, `p95 > 1.000 ms`, llamadas a `GET /api/company/rides` completo desde user-agent móvil `> 0`, o incremento anómalo de invocaciones en Preview fuera de ventanas de QA.
- **Datos pendientes de verificación/medición real:**
  1. Límites exactos del plan contratado actualmente en Vercel (*Fluid Active CPU* / invocaciones) y Supabase (*Auth MAU/rate limits*, conexiones, egress).
  2. *Fluid Active CPU* promedio real (`ms/req`) de `/api/company/rides/active-sync` medido en Vercel Staging QA.
  3. Latencia real (`ms`) y plan de ejecución (`EXPLAIN ANALYZE`) de `get_corporate_active_rides_sync` en Staging.

### 19.9. Criterios de Aceptación para Autorizar Implementación y Promoción

**Verificables por análisis estático / revisión de código y SQL:**
- `apps/jat-driver` **no** invoca `GET /api/company/rides` para polling periódico (usa exclusivamente `GET /api/company/rides/active-sync`).
- Lock anti-concurrencia (`_isSyncInFlight`), único `Timer` por sesión, pausa en background (`WidgetsBindingObserver`) y detención automática sin carreras no terminales.
- `get_corporate_active_rides_sync` es de solo lectura, aplica aislamiento `D-039` (`root_company_id_snapshot` / `customer_id`) y no consulta tablas estáticas.
- Respuesta HTTP con `Cache-Control: private, no-store`.

**Verificables únicamente mediante pruebas reales en Staging QA:**
- Verificación en logs de Vercel/Supabase de `<= 4` operaciones Supabase por tick de `active-sync` y `0` solicitudes emitidas en background o sin carreras activas.
- Medición de `p95 < 600 ms` y *Fluid Active CPU* por invocación dentro del presupuesto tras prueba sostenida en `emulator-5554` / dispositivo físico contra Staging antes de autorizar Producción.

---

**Dictamen sobre viabilidad del polling de 12 segundos:** **`READY WITH CONDITIONS`** *(Viable para el MVP corporativo únicamente bajo el endpoint consolidado `GET /api/company/rides/active-sync` + `get_corporate_active_rides_sync`, índice parcial, protecciones Android con backoff/jitter y validación obligatoria de consumo real en Staging QA antes de Producción. No se autoriza ni inicia la Etapa 1 SQL hasta aprobación expresa).*

---

## 20. Remediación Documental de Hallazgos Arquitectónicos (`H-01..H-03`, `M-01..M-03`)

Esta sección incorpora las correcciones de diseño obligatorias derivadas de `FASE08_BLOCK4B_FINAL_ARCHITECTURAL_REVIEW.md` antes de iniciar la **Etapa 1 SQL**.

### 20.1. `H-01` — Protección de Reservas en `reassign_ride_driver_atomic`
- **Estado anterior:** `reassign_ride_driver_atomic` (`20261215000003` L23–175) validaba `drivers.status` y capacidad (`ontheway` / `assigned`), sin consultar `driver_quote_reservations`.
- **Corrección de diseño:** Tras bloquear `public.drivers` (`FOR UPDATE`, `ORDER BY id`), `reassign_ride_driver_atomic` debe verificar si `p_new_driver_id` posee una reserva vigente (`status = 'ACTIVE' AND reservation_expires_at > clock_timestamp() AND ride_id <> p_ride_id`). Si existe, rechaza la reasignación incompatible con mensaje explícito, salvo liberación excepcional previa vía `release_driver_quote_reservation_atomic`.
- **Prueba necesaria:** Reasignación manual sobre motoquero con reserva `ACTIVE` vigente → rechazada; tras vencimiento o liberación excepcional → permitida.
- **Riesgo residual:** Ninguno tras aplicar la guarda y el orden global de bloqueos.

### 20.2. `H-02` — Materialización Atómica de Reservas Vencidas
- **Estado anterior:** Bajo expiración lazy, una fila vencida (`reservation_expires_at <= clock_timestamp()`) que aún tuviera `status = 'ACTIVE'` bloquearía con `23505` (`UNIQUE (driver_id) WHERE status = 'ACTIVE'`) al siguiente cliente que intente reservar al mismo motoquero.
- **Corrección de diseño:** En toda RPC que cree una reserva (`create_corporate_ride_atomic` / `assign_corporate_favorite_driver_atomic`):
  1. Bloquear la fila del motoquero en `public.drivers` (`FOR UPDATE`).
  2. Ejecutar `UPDATE public.driver_quote_reservations SET status = 'EXPIRED', released_at = clock_timestamp(), release_reason = 'TTL_EXPIRED_ON_REALLOCATION' WHERE driver_id = p_driver_id AND status = 'ACTIVE' AND reservation_expires_at <= clock_timestamp();`.
  3. Verificar elegibilidad actual del motoquero (`status NOT IN ('baja', 'offline')`, `count_assigned = 0`, `total_active < 2`, sin otra reserva `ACTIVE` vigente).
  4. Insertar la nueva reserva `ACTIVE` (`reservation_expires_at = clock_timestamp() + INTERVAL '10 minutes'`, sin renovación automática).
- **Prueba necesaria:** Concurrencia de 2 clientes sobre el mismo motoquero + reserva vencida seguida de nueva reserva sin error `23505`.
- **Riesgo residual:** Ninguno; la serialización `FOR UPDATE` sobre `drivers` + índice único parcial impiden doble reserva.

### 20.3. `H-03` — Protección Infalsificable Contra Escrituras Directas Sobre `rides`
- **Estado anterior:** `rides_update_policy` (`20261029000001` L85–95) permite `UPDATE` directo REST a roles internos, y la propuesta inicial sugería `SET LOCAL jat.quote_rpc_authorized = '1'`, lo cual es vulnerable si un usuario autenticado logra invocar `set_config` o una sesión SQL directa.
- **Evidencia verificada en código:** Búsqueda estática en `apps/jat-app` (`app/`, `lib/`, `components/`) confirmó **cero llamadas directas `.from('rides').update(...)`**; toda mutación legítima ocurre mediante RPCs `SECURITY DEFINER` propiedad de `postgres`.
- **Corrección de diseño (defensa en profundidad sin GUC falsificable):**
  1. **Privilegios a nivel de columna en `public.rides`:**
     `REVOKE UPDATE (initial_fare, total_fare, fare_status, active_quote_id, fare_confirmed_by, fare_confirmed_at, driver_id, status) ON public.rides FROM PUBLIC, anon, authenticated;`
     Esto bloquea cualquier `PATCH /rest/v1/rides` desde PostgREST con `42501` sin afectar a las RPCs `SECURITY DEFINER` (`postgres`).
  2. **Trigger `BEFORE UPDATE` (`trg_protect_ride_quote_integrity`) basado en `current_user` + invariantes:**
     - Exige `current_user = 'postgres'` (infalsificable desde sesiones `authenticated`, `anon` o `service_role`) para modificar `fare_status`, `active_quote_id`, `fare_confirmed_by`, `fare_confirmed_at`, o `initial_fare`.
     - Impone invariante estructural independientemente del llamador: `NEW.status IN ('assigned', 'ontheway', 'completed')` requiere `NEW.fare_status = 'confirmed'`.
     - Impone inmutabilidad de `initial_fare` una vez `OLD.fare_status = 'confirmed'`.
     - Conserva intactas las RPCs de recargos y tiempo de espera (`SECURITY DEFINER` propiedad de `postgres`), que solo ajustan `total_fare` sobre carreras ya `confirmed`.
- **Prueba necesaria:** `UPDATE` directo REST/SQL como `OPERATOR`/`ADMIN`/`CLIENT_USER` e intento de `set_config` desde sesión `authenticated` → ambos rechazados (`42501`).
- **Riesgo residual:** Ninguno en rutas `authenticated`/`anon`/`service_role`.

### 20.4. `M-01` — Orden Transaccional en Recotización (`quote_ride_fare_atomic`)
- **Corrección de diseño:** Orden estricto: (1) `SELECT ... FROM public.rides FOR UPDATE`; (2) exigir `v_ride.status = 'pending' AND v_ride.fare_status IN ('pending_confirmation', 'quoted', 'expired')` (rechazando `cancelled`, `rejected`, `confirmed`); (3) si existe cotización `PENDING_RESPONSE` previa, bloquearla `FOR UPDATE` y actualizarla a `'EXPIRED'` (si `expires_at <= clock_timestamp()`) o `'SUPERSEDED'` **antes** del `INSERT`; (4) insertar nueva `ride_quotes` `'PENDING_RESPONSE'` (`quote_expires_at = clock_timestamp() + INTERVAL '10 minutes'`); (5) actualizar `rides.active_quote_id` y `fare_status = 'quoted'`; (6) insertar evento en `ride_timeline`.
- **Riesgo residual:** Ninguno.

### 20.5. `M-02` — Creación de Carrera y Reserva en Transacción Única
- **Evidencia:** `corporate-rides.ts` (L429–461) ejecutaba `create_corporate_ride_atomic` y luego `assign_corporate_favorite_driver_atomic` en dos llamadas separadas.
- **Corrección de diseño:** Extender/envolver en **una única RPC atómica** (`create_corporate_ride_atomic` con parámetros opcionales o wrapper transaccional) que cree la carrera y, si se solicitó `p_preferred_driver_id`, bloquee `public.drivers FOR UPDATE` en la misma transacción para asignar (si tarifario) o crear la reserva `ACTIVE` de `10 min` (si `pending_confirmation`). Si el motoquero perdió elegibilidad en ese instante, la transacción **conserva la carrera creada** en `pending_confirmation` sin reserva y retorna `reserved = false, reason = 'driver_unavailable'`.
- **Riesgo residual:** Ninguno.

### 20.6. `M-03` — Compatibilidad Heredada
- **Dependencias identificadas:** `confirm_ride_fare_atomic` (`20261215000003`), `confirmRideFare` (`apps/jat-app/lib/services/rides.ts:604`), Kanban (`apps/jat-app/app/(dashboard)/operations/page.tsx:1536`) y `test_f03_b2_rpc_authorization_hardening.mjs`.
- **Corrección de diseño:** En **Etapa 1 SQL** se deshabilita `confirm_ride_fare_atomic` (rechazo `42501` / `REVOKE EXECUTE`) y se actualiza `test_f03_b2_rpc_authorization_hardening.mjs` para verificar el nuevo flujo `quote_ride_fare_atomic` → `respond_corporate_ride_quote_atomic`. En **Etapa 2 BFF/Web** se migran `rides.ts` y `/operations` a `quoteRideFare`.

### 20.7. Matriz de Orden Global de Bloqueos (Prevención de Deadlocks)

Orden jerárquico obligatorio en todas las RPCs:
`1. public.rides (ORDER BY id)` → `2. public.ride_quotes` → `3. public.driver_quote_reservations` → `4. public.drivers (ORDER BY id)`

| RPC | Orden de Locks (`FOR UPDATE`) | Registros en competencia |
|---|---|---|
| `create_corporate_ride_atomic` (+ reserva) | *(Inserta `rides` nueva)* → `drivers` → `driver_quote_reservations` | Dos clientes reservando el mismo motoquero (serializados en `drivers`) |
| `quote_ride_fare_atomic` | `rides` → `ride_quotes` | Dos operadores cotizando la misma carrera (serializados en `rides`) |
| `respond_corporate_ride_quote_atomic` | `rides` → `ride_quotes` → `driver_quote_reservations` → `drivers` | Aceptación vs expiración / rechazo vs aceptación / asignación Central (serializados en `rides` y `drivers`) |
| `assign_ride_driver_atomic` | `rides` → `driver_quote_reservations` (vía `drivers`) → `drivers` *(Nota: siempre `rides` antes que `drivers`)* | Operadora asignando vs cliente aceptando/reservando |
| `reassign_ride_driver_atomic` | `rides` → `drivers (ORDER BY id)` → `driver_quote_reservations` | Reasignación recíproca o sobre motoquero reservado |
| `release_driver_quote_reservation_atomic` | `rides` → `driver_quote_reservations` → `drivers` | Liberación manual vs aceptación/asignación |

### 20.8. Escenarios de Pruebas Obligatorios (`PG17` / `BFF` / `E2E`)
1. Dos clientes intentando reservar simultáneamente el mismo motoquero (solo uno obtiene `ACTIVE`).
2. Reserva vencida (`> 10 min`) seguida de nueva reserva por otro cliente (expiración previa y alta limpia sin `23505`).
3. Reasignación manual (`reassign_ride_driver_atomic`) sobre motoquero con reserva `ACTIVE` vigente (rechazada).
4. Aceptación simultánea con expiración de cotización (`410 QUOTE_EXPIRED`, reserva liberada).
5. Rechazo simultáneo con aceptación (`FOR UPDATE` en `rides`: uno gana, el segundo recibe `409`).
6. Dos operadores cotizando la misma carrera (`FOR UPDATE` en `rides`: segunda cotización marca `SUPERSEDED` la primera sin `23505`).
7. Intento de `UPDATE` directo sobre `rides` desde REST/PostgREST (`42501` por privilegio de columna y trigger).
8. Intento de falsificar contexto (`set_config` en sesión `authenticated`) → rechazado por trigger (`current_user <> 'postgres'`).
9. Recotización de una carrera cancelada o ya confirmada → rechazada.
10. Carrera creada cuando el motoquero pierde elegibilidad en el último instante → carrera creada sin reserva (`reserved: false`).
11. Asignación normal mientras se libera una reserva (`release_driver_quote_reservation_atomic`) → serializada correctamente.
12. Concurrencia cruzada entre `respond_corporate_ride_quote_atomic` y `assign_ride_driver_atomic` → cero deadlocks gracias al orden global `rides` → `drivers`.

---

**Dictamen Final Consolidado:** **`READY FOR SQL IMPLEMENTATION`** *(Diseño completo con remediación de `H-01..H-03`, `M-01..M-03` y protección multicapa de `public.rides` verificada en §21. Esperar autorización expresa del responsable del proyecto para iniciar Etapa 1 SQL).*

---

## 21. Auditoría Final de Protección de Columnas Críticas de `public.rides`

### 21.1. Permisos Efectivos de PostgreSQL (`20261029000001` L244–250)
- **Evidencia verificada:** `20261029000001_harden_rides_rls_security.sql` ejecuta:
  - `REVOKE ALL ON TABLE public.rides FROM PUBLIC, anon, authenticated;`
  - `GRANT SELECT, INSERT, UPDATE ON TABLE public.rides TO authenticated;`
  - `GRANT ALL ON TABLE public.rides TO service_role;`
- **Conclusión sobre §20.3:** El `REVOKE UPDATE (col1, col2, ...)` por columnas **no es suficiente** por sí solo, porque `authenticated` posee **`UPDATE` concedido a nivel de tabla**. En PostgreSQL, un permiso a nivel de tabla prevalece y no es eliminado por revocaciones a nivel de columna.
- **Corrección SQL obligatoria en Etapa 1:**
  1. Revocar `UPDATE` a nivel de tabla: `REVOKE UPDATE ON TABLE public.rides FROM PUBLIC, anon, authenticated;`
  2. Conceder `UPDATE` explícito **únicamente** sobre columnas no protegidas que requieran edición operativa legítima (p. ej. `observations`, `priority`, `cargo_description`, `pickup_address`, `destination_address`), dejando **sin privilegio `UPDATE`** a `initial_fare`, `total_fare`, `fare_status`, `active_quote_id`, `fare_confirmed_by`, `fare_confirmed_at`, `driver_id`, `status`, `is_settled`, `settlement_id`, `root_company_id_snapshot`, `company_id`, `customer_id`.

### 21.2. Vías de Modificación Auditadas en el Repositorio
- **Cliente/BFF (`apps/jat-app`):** `0` llamadas `.from('rides').update(...)` en `app/`, `lib/` y `components/` (todas las operaciones directas son `.select()` o `.insert()`).
- **RPCs `SECURITY DEFINER` (`OWNER TO postgres`, `search_path` fijo, `GRANT EXECUTE TO authenticated`):** `assign_ride_driver_atomic`, `update_ride_status_atomic`, `request_ride_surcharge_atomic`, `create_driver_settlement_atomic`, `reassign_ride_driver_atomic`, `confirm_ride_fare_atomic` *(a deshabilitar)*, `assign_corporate_favorite_driver_atomic`, `create_corporate_ride_atomic` (`INSERT`) y `sync_offline_ride_atomic` (restringida a `ride_offline_origins`).

### 21.3. Análisis de `current_user = 'postgres'` y Protección Multicapa Robusta
- **Limitación de `current_user = 'postgres'`:** Todas las RPCs `SECURITY DEFINER` propiedad de `postgres` satisfacen `current_user = 'postgres'`, por lo que sirve como comprobación de contexto (excluye sesiones directas PostgREST `authenticated`/`anon`/`service_role`), pero **no** sustituye invariantes de estado ante otras RPCs privilegiadas.
- **Arquitectura de 3 capas independientes:**
  1. **Permisos SQL:** `REVOKE UPDATE ON TABLE public.rides` + `GRANT UPDATE (<columnas_no_protegidas>) TO authenticated` (bloquea REST/PostgREST con `42501`).
  2. **Autorización de negocio en RPC:** Validación de `auth.uid()`, `is_active_account()`, rol permitido y aislamiento `D-039` en cada RPC.
  3. **Trigger `BEFORE UPDATE` (`trg_protect_ride_quote_integrity`) con invariantes verificables en BD:**
     - Si `current_user <> 'postgres'`, prohíbe modificar columnas protegidas.
     - **Invariante de despacho:** `NEW.status IN ('assigned', 'ontheway', 'completed')` exige `NEW.fare_status = 'confirmed'`.
     - **Invariante de inmutabilidad:** si `OLD.fare_status = 'confirmed'`, `NEW.initial_fare` es inmutable y `NEW.fare_status` no puede salir de `'confirmed'`.
     - **Invariante de aceptación verificable (anti-bypass incluso entre RPCs `postgres`):** cualquier transición `OLD.fare_status IN ('pending_confirmation', 'quoted', 'rejected', 'expired')` → `NEW.fare_status = 'confirmed'` exige `NEW.active_quote_id IS NOT NULL` y una fila en `public.ride_quotes` con `(id = NEW.active_quote_id, ride_id = NEW.id, quote_status = 'ACCEPTED', proposed_fare = NEW.initial_fare)`. *(Las carreras con tarifario contractual nacen en `INSERT` directamente con `fare_status = 'confirmed'`, sin verse afectadas.)*

### 21.4. Pruebas Obligatorias de Protección (12 Escenarios)
1. `UPDATE` directo de `fare_status` por `authenticated` (`42501`).
2. `UPDATE` directo de `initial_fare` por `authenticated` (`42501`).
3. `UPDATE` directo de `total_fare` por `authenticated` (`42501`).
4. `UPDATE` directo de `active_quote_id` por `authenticated` (`42501`).
5. `UPDATE` directo de `driver_id` por `authenticated` (`42501`).
6. `UPDATE` directo de `status` por `authenticated` (`42501`).
7. Modificación autorizada mediante `quote_ride_fare_atomic` → `respond_corporate_ride_quote_atomic(ACCEPT)` (`PASS`).
8. Creación y confirmación de tarifa contractual (`INSERT` directo `confirmed`, `active_quote_id = NULL`, `PASS`).
9. Intento de modificar `initial_fare` después de `confirmed` (rechazado por trigger).
10. Intento de asignar o iniciar carrera con `fare_status <> 'confirmed'` (rechazado por RPC y trigger).
11. Ejecución de otras RPCs `SECURITY DEFINER` legítimas (`update_ride_status_atomic`, `request_ride_surcharge_atomic`, `create_driver_settlement_atomic`, `reassign_ride_driver_atomic`) sin interferencia (`PASS`).
12. `UPDATE` directo por `authenticated` autorizado sobre columnas no protegidas (`observations`) respetando RLS (`PASS`).

---

**Dictamen Final de Auditoría:** **`READY FOR SQL IMPLEMENTATION`**  
**Pendiente para autorizar Etapa 1 SQL:** Únicamente la **autorización expresa del responsable del proyecto** para crear y aplicar la migración SQL de Bloque 4B en Local PG17 y Supabase Staging (`sfasatzcowqwrtgsbagh`).
