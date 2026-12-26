# FASE 08 — BLOQUE 4B: ANÁLISIS DE TRANSICIÓN COORDINADA SQL ↔ WEBAPP (READ-ONLY)

**Fecha:** 2026-12-26  
**Rama:** `staging` (`779ab4bf69a2bf068be29486b6e01e31f179599c`)  
**Modalidad:** Auditoría **READ-ONLY** (sin migraciones, sin cambios de código, sin commits ni deploy)  
**Dictamen Final:** **`READY FOR COORDINATED STAGING RELEASE`** *(sujeto a implementar Etapa 2 WebApp/BFF en Local antes de aplicar Etapa 1 SQL + push coordinado a Staging)*

---

## 1. Flujo Actual de Confirmación Verificado en WebApp (`apps/jat-app`)

### Consumidores Exactos de `confirm_ride_fare_atomic` y `fare_status`
- **Servicio (`apps/jat-app/lib/services/rides.ts` L604–624):** `confirmRideFare(rideId, newFare)` invoca `supabase.rpc('confirm_ride_fare_atomic', { p_ride_id, p_new_fare })`.
- **Kanban `/operations` (`apps/jat-app/app/(dashboard)/operations/page.tsx`):**
  - `L1519–1580` (`handleConfirmFare`): solicita confirmación `window.confirm`, invoca `confirmRideFare()` y actualiza estado local a `fare_status: 'confirmed'`.
  - `L1443`, `L2744`, `L2775`, `L3882`, `L3923`, `L3955`: evalúan **exclusivamente** `fare_status === 'pending_confirmation'` para mostrar el formulario de cotización y deshabilitar el despacho.
- **Portal Corporativo (`apps/jat-app/components/corporate/`):**
  - `CompanyRidesList.tsx` (`L622`): evalúa `fare_status === 'pending_confirmation'` (no contempla `'quoted'`, `'rejected'`, `'expired'` ni acciones Aceptar/Rechazar).
  - `CorporateRideRequestForm.tsx` (`L171`, `L312`, `L357`): muestra aviso cuando la carrera recién creada queda en `pending_confirmation` (compatible sin cambios).
- **Tests:** `apps/jat-app/scripts/test_f03_b2_rpc_authorization_hardening.mjs` (`L299–505`).

---

## 2. Nuevo Contrato SQL y Cambios Requeridos en WebApp (Etapa 2)

| Aspecto | Contrato Actual | Contrato Nuevo (`20261226000001`) | Cambio Requerido en WebApp |
|---|---|---|---|
| **RPC de Central** | `confirm_ride_fare_atomic(p_ride_id, p_new_fare)` | `quote_ride_fare_atomic(p_ride_id, p_proposed_fare, p_expires_in_minutes=10, p_quote_source='MANUAL_OPERATOR', p_metadata={})` *(y `confirm_ride_fare_atomic` deshabilitada `42501`)* | Reemplazar `confirmRideFare` por `quoteRideFare` en `rides.ts` y `handleConfirmFare` en `/operations` |
| **Estado tras cotizar** | `fare_status = 'confirmed'` inmediato | `fare_status = 'quoted'` + `ride_quotes` (`PENDING_RESPONSE`, TTL `10m`) + `ride_timeline` (`Cotización Emitida`) | Kanban `/operations`: distinguir `pending_confirmation` (*Por cotizar*), `quoted` (*Esperando cliente*), `expired` (*Vencida — Recotizar*) |
| **Bloqueo de despacho** | UI solo chequea `=== 'pending_confirmation'` (`L3955`) | SQL exige `fare_status === 'confirmed'` en `assign_ride_driver_atomic`, `reassign_ride_driver_atomic` y trigger | Kanban `/operations`: deshabilitar asignación/inicio siempre que `fare_status !== 'confirmed'` |
| **Respuesta del cliente** | Inexistente | `respond_corporate_ride_quote_atomic(p_ride_id, p_quote_id, p_decision, p_reason)` | Nuevo endpoint Dual Transport `POST /api/company/rides/[id]/quote-response` + botones **Aceptar / Rechazar** en `CompanyRidesList.tsx` |
| **Reservas de favoritos** | Sin reserva en `pending_confirmation` | `driver_quote_reservations` (`10m`) + `release_driver_quote_reservation_atomic(p_ride_id, p_reason)` | Mostrar badge de reserva en Kanban + botón de liberación excepcional con motivo |
| **Polling Android** | N/A | `get_corporate_active_rides_sync()` | Nuevo endpoint `GET /api/company/rides/active-sync` (`Cache-Control: private, no-store`) |

---

## 3. Evaluación de Alternativas de Transición y Estrategia Recomendada

| Alternativa | Evaluación | Dictamen |
|---|---|---|
| **A. Actualizar WebApp antes que SQL** | La WebApp nueva invocaría RPCs (`quote_ride_fare_atomic`, `respond_corporate_ride_quote_atomic`, `get_corporate_active_rides_sync`) inexistentes en Staging, rompiendo cotizaciones y portal. | **RECHAZADA** |
| **B. Mantener temporalmente `confirm_ride_fare_atomic`** | Permitiría confirmar tarifas fuera de tarifario sin aceptación del cliente, violando la regla de negocio y el bloqueo de seguridad de Bloque 4B. | **RECHAZADA** |
| **C. Liberación coordinada SQL + WebApp en secuencia controlada** | Se implementa y valida **Etapa 2 (WebApp/BFF)** en Local primero. Luego, en una ventana coordinada de Staging: (1) backup `pg_dump`, (2) aplicar migración SQL `20261226000001`, (3) push inmediato de WebApp/BFF a `origin/staging` (Vercel Preview `Ready`). | **RECOMENDADA (ÚNICA SEGURA)** |

**Justificación:** En Staging existen actualmente `3` carreras (`confirmed/completed`) y `0` carreras `pending_confirmation`, por lo que la ventana coordinada `SQL → push WebApp` evita por completo que el Kanban pierda capacidad de cotizar o que quede abierto un bypass.

---

## 4. Plan de Rollback Ante Escenarios de Fallo

1. **Migración SQL aplicada, pero despliegue WebApp falla:**
   - Como Staging no tiene flujo operativo continuo, primero intentar corregir el build de WebApp en minutos. Si se requiere revertir de inmediato al estado anterior: ejecutar `20261226000001_..._rollback.sql` + restaurar desde el `pg_dump` previo (para recuperar las definiciones `20261215000002`/`20261215000003` de las 4 RPCs modificadas).
2. **WebApp desplegada, pero migración SQL falla:**
   - `20261226000001` ejecuta dentro de `BEGIN; ... COMMIT;`; si falla, PostgreSQL revierte atómicamente todo cambio en BD. Revertir el commit de WebApp en `staging` si es necesario mientras se corrige.
3. **Rollback tras pruebas con datos en `ride_quotes` / `driver_quote_reservations`:**
   - Respaldar filas si contienen datos legítimos (o limpiar datos QA sintéticos), normalizar en `rides` cualquier fila `quoted`/`rejected`/`expired` a `pending_confirmation` (`active_quote_id = NULL`), aplicar `rollback` y restaurar `pg_dump` / cuerpos RPC previos.

---

## 5. Criterios de Aceptación para la Liberación Coordinada en Staging

1. **Pre-Staging (Local):** Etapa 2 (BFF + Kanban `/operations` + `CompanyRidesList.tsx` + tests) compilada y aprobada (`tsc`, `eslint`, `next build`, tests unitarios y PG17 `PASS`).
2. **Ventana Staging:** Backup `pg_dump` verificado → aplicación `20261226000001` (`92/92`) → push de WebApp/BFF a `origin/staging` con Preview `Ready`.
3. **Post-Staging (E2E):** Validar en Preview que Kanban cotiza (`quoted`), cliente corporativo acepta/rechaza (`quote-response`), despacho se bloquea hasta `confirmed`, y `GET /api/company/rides/active-sync` responde `<= 4` ops Supabase.

---

**Dictamen Final:** **`READY FOR COORDINATED STAGING RELEASE`** *(El siguiente paso lógico recomendado es autorizar la implementación local de **Etapa 2 (BFF + WebApp)** antes de ejecutar la ventana coordinada `SQL + WebApp` en Staging).*
