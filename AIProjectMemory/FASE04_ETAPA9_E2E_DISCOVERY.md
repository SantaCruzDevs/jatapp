# FASE 04 — ETAPA 9: E2E INTEGRAL — ANDROID DRIVER
## DISCOVERY Y PLAN DE PRUEBAS (SOLO LECTURA)

- **Fecha:** 2026-12-22
- **Modalidad:** `READ-ONLY` (`0` cambios de código, SQL, RLS, RPC, Staging o Producción)
- **Baseline Git verificado:** Rama `staging`, `HEAD = 866dd4c309e4d4977d3e34ccad2eb8c937cf5675` (`origin/staging` sincronizada; cambios locales preservados en `AIProjectMemory/`, `apps/jat-driver/` y archivos untracked preexistentes)
- **Dictamen de preparación:** **`READY WITH CONDITIONS`** *(apto para ejecutar E2E Integral en Staging con los 3 hallazgos de seguridad `PARTIAL` documentados para corrección obligatoria antes de Producción)*

---

## 1. Resumen Ejecutivo

`apps/jat-driver` cuenta con todas las piezas funcionales de **Fases 01–04 (Etapas 1–8)** implementadas y validadas a nivel unitario/widget (`64/64` tests `PASS`, `flutter analyze = 0`) y por módulo en Staging (`Etapa 5`, `Etapa 7` y `Etapa 8` `PASS`). El objetivo de **Etapa 9** es validar de extremo a extremo la **integración transversal entre módulos** (`Auth` → `Disponibilidad` → `Realtime` → `Ejecución/Recargo/Finalización` → `Historial` → `Mis Tickets` → `Mi Balance`) junto con WebApp Central y PostgreSQL en Supabase Staging (`sfasatzcowqwrtgsbagh`).

---

## 2. Estado de Cada Etapa

| Etapa / Bloque | Estado | Clasificación |
|---|---|---|
| Auth Dual Transport `D-055` (`Bloque 1`) | Implementado (`AUTH-M01..07 PASS`) | `CONFIRMED` |
| FCM Push (`Bloque 3`) | `CLOSED — PASS` (`FCM-01..05C`) | `CONFIRMED` |
| Realtime & Resync (`Bloque 4`) | `CLOSED — PASS` (`QA-01..06`) | `CONFIRMED` |
| Design System + Disponibilidad + Inicio + Recargos (`Etapas 1–4`) | Implementado y validado (`Etapa 4 STAGING PASS`) | `CONFIRMED` |
| Finalización `Efectivo`/`QR`/`Ticket` (`Etapa 5`) | Implementado + `STAGING QA PASS` | `CONFIRMED` |
| Shell 3 pestañas + Historial (`Bloque 1 / Etapa 6`) | Implementado + `emulator-5554 PASS` | `CONFIRMED` |
| Mis Tickets (`Etapa 7`) | Implementado + `STAGING QA PASS` + `emulator-5554 PASS` | `CONFIRMED` |
| Mi Balance (`Etapa 8`) | Implementado + `STAGING QA PASS 5/5` + `emulator-5554 PASS` | `CONFIRMED` |
| E2E Integral transversal (`Etapa 9`) | Planificado en este documento | `NOT VERIFIED` |

---

## 3. Matriz de Funcionalidades Auditadas (`apps/jat-driver`)

| Módulo | Funcionalidad Principal | Fuente de Verdad | Estado |
|---|---|---|---|
| **A. Autenticación** | Login, restore, `mustChangePassword`, cutoff `iat`, logout | Supabase Auth + `/api/auth/force-password-change` | `CONFIRMED` *(con 3 `PARTIAL` pre-Prod)* |
| **B. Disponibilidad** | `available` ↔ `offline`, `busy` solo lectura durante carrera | `set_driver_availability_atomic` + `public.drivers` | `CONFIRMED` |
| **C. Recepción** | Asignación Central → Driver, Realtime `public.rides`, resync | `assign_ride_driver_atomic` + `SupabaseRideRealtimeService` | `CONFIRMED` |
| **D. Ejecución** | `assigned` → `ontheway` → recargo → `completed` | `update_ride_status_atomic`, `request_ride_surcharge_atomic` | `CONFIRMED` |
| **E. Métodos de pago** | `Efectivo`, `QR`, `Ticket` (`check_ride_ticket_eligible`) | PostgreSQL RPCs (`SECURITY DEFINER`) | `CONFIRMED` |
| **F. Historial** | Lista `completed`, filtros `UTC-4`, cursor `(created_at, id)`, detalle | `SELECT public.rides` (RLS) | `CONFIRMED` |
| **G. Mis Tickets** | `Pendientes`/`Liquidados`, `ticket_pending_amount` | `rides` + `driver_settlements` + `get_driver_cash_summary` | `CONFIRMED` |
| **H. Mi Balance** | Resumen 80/20, historial liquidaciones, detalle bajo demanda, anulaciones | `get_driver_cash_summary` + `driver_settlements` + `driver_settlement_items` | `CONFIRMED` |

---

## 4. Dependencias Entre Módulos (Flujo Transversal)

Al completar una carrera en **Inicio / Detalle (`Etapa 5`)**:
1. **`Efectivo`:** `rides.status = 'completed'`, `payment_method = 'Efectivo'`, `drivers.status = 'available'` (si no quedan activas) → aparece en **Historial** (`Etapa 6`) → suma en `cash_amount` y reduce `net_balance` en **Mi Balance** (`Etapa 8`) → **no** aparece en **Mis Tickets** (`Etapa 7`).
2. **`QR`:** Idéntico a `Efectivo`, sumando en `qr_amount` en **Mi Balance** (`Etapa 8`) y excluido de **Mis Tickets** (`Etapa 7`).
3. **`Ticket`:** `update_ride_status_atomic` convierte `ride_code` a `TK-*` e inserta en `corporate_tickets` (`pending`) → aparece en **Historial** (`Etapa 6`), en **Mis Tickets (`Pendientes`)** y en `ticket_pending_amount` (`get_driver_cash_summary`) → aumenta `driver_share_80` y `net_balance` (`motojat_paga`) en **Mi Balance** (`Etapa 8`).
4. **Liquidación / Anulación desde Central:** `create_driver_settlement_atomic` mueve las carreras fuera de `get_driver_cash_summary('all', true)`, pasa tickets a `Liquidados` y crea cabecera en `driver_settlements` (`Mi Balance`); `void_driver_settlement_atomic` revierte las carreras a pendientes (`Mi Balance` + `Mis Tickets`).

*Observación de sincronización entre pestañas:* `History`, `Tickets` y `Balance` cargan bajo demanda (`loadInitial()` única) y se actualizan mediante `refresh()` / pull-to-refresh para evitar polling y consultas repetitivas.

---

## 5. Auditoría de Seguridad (Hallazgos Verificados)

| Hallazgo | Evidencia en Código | Clasificación | Impacto |
|---|---|---|---|
| **1. `DriverRidesController._executeSync()` ante `401`/`42501`** | `driver_rides_controller.dart:318-329` captura cualquier error y muestra mensaje genérico sin invocar `ErrorMapper.map` ni `authControllerProvider.notifier.signOut()` (a diferencia de Etapas 6, 7 y 8 que sí lo hacen). | **`PARTIAL`** | **Obligatorio antes de Producción.** Si se revoca la sesión en runtime, Inicio no cierra sesión automáticamente. |
| **2. `SignOutScope.local` en logout** | `supabase_auth_gateway.dart:197-207` ejecuta únicamente `signOut(scope: SignOutScope.local)`. | **`PARTIAL`** | **Obligatorio antes de Producción.** El refresh token permanece válido en GoTrue hasta expirar si no se intenta `SignOutScope.global` con fallback local. |
| **3. `token_valid_after` en `force-password-change`** | `apps/jat-app/app/api/auth/force-password-change/route.ts:147-155` no actualiza `token_valid_after`; `auth_controller.dart:184` llama `restoreSession(refreshToken)` sin forzar nuevo `iat`. | **`PARTIAL`** | **Obligatorio antes de Producción** si se habilita revocación de sesiones previas al cambiar contraseña. |
| **4. Aislamiento RLS y RPCs `SECURITY DEFINER`** | `rides_select_policy`, `driver_settlements_select_policy`, `driver_settlement_items_select_policy`, `get_driver_cash_summary`, `check_ride_ticket_eligible`, `corporate_tickets_select_policy` (denegada a `DRIVER`). | **`CONFIRMED`** | Barrera real en PostgreSQL verificada en Etapas 5, 7 y 8. |
| **5. Cierre de canal Realtime en logout** | `DriverRidesController._handleAuthState` ejecuta `_resetSession()` → `_realtime.disconnect()` (`removeChannel`). | **`CONFIRMED`** | Sin fugas de suscripción tras logout explícito. |

*Ninguno de los 3 hallazgos `PARTIAL` bloquea la ejecución controlada de E2E en Staging, pero todos deben corregirse antes de Producción.*

---

## 6. Matriz de Escenarios E2E (`E2E-01` .. `E2E-10`)

| ID | Escenario | Flujo / Validaciones Clave |
|---|---|---|
| **E2E-01** | **Ciclo completo Efectivo** | Login `DRIVER A` → `available` → `OPERATOR` asigna → Realtime entrega → `ontheway` → `completed ('Efectivo')` → `drivers.status='available'` → visible en **Historial** y `cash_amount` en **Mi Balance** (ausente en **Mis Tickets**). |
| **E2E-02** | **Ciclo completo QR** | Asignación → `ontheway` → `completed ('QR')` → visible en **Historial** y `qr_amount` en **Mi Balance** (ausente en **Mis Tickets**). |
| **E2E-03** | **Ciclo completo Ticket** | Carrera elegible (`uses_ticket_contract=true`) → `ontheway` → `check_ride_ticket_eligible=true` → `completed ('Ticket')` → `TK-*` + `corporate_tickets` (`pending`) → visible en **Historial**, **Mis Tickets (`Pendientes`)** y `ticket_pending_amount` / `motojat_paga` en **Mi Balance**. |
| **E2E-04** | **Recargo** | `ontheway` → `DRIVER A` solicita recargo (`pending`) → finalización bloqueada → Central resuelve (`approved` / `rejected`) → Android actualiza importe/estado → finaliza con éxito. |
| **E2E-05** | **Liquidación** | `ADMIN` ejecuta `create_driver_settlement_atomic` + pago → **Mi Balance** actualiza pendiente a `conciliado`, muestra liquidación `PAGADO` y detalle `driver_settlement_items`; **Mis Tickets** mueve tickets a `Liquidados`. |
| **E2E-06** | **Anulación** | Nueva carrera → liquidación cerrada → `void_driver_settlement_atomic` → liquidación pasa a `ANULADO` (`void_reason`), ítems `is_voided=true`, carrera regresa a pendiente en **Mi Balance** y **Mis Tickets**. |
| **E2E-07** | **Aislamiento (`DRIVER A` vs `DRIVER B`)** | `DRIVER B` no ve carreras, detalle `/rides/:id`, tickets ni liquidaciones/ítems de `DRIVER A` vía RLS ni RPC (`42501`). |
| **E2E-08** | **Realtime y conectividad** | Desconexión temporal → asignación/cambio desde Central → reconexión / `onAppResumed` → `resync` recupera estado sin duplicar canales. |
| **E2E-09** | **Seguridad de sesión** | Sesión expirada / `is_active=false` / `token_valid_after` → `401`/`42501` en Historial/Tickets/Balance dispara `signOut()` *(documentando comportamiento `PARTIAL` en `DriverRidesController._executeSync`)*. |
| **E2E-10** | **Resistencia a duplicados** | Doble toque en inicio/recargo/finalización/refresh/loadMore, `single-flight`, `_epoch` anti-obsoletos e idempotencia RPC (`update_ride_status_atomic` sobre `completed` rechazada). |

*(Para cada escenario en ejecución se validarán precondiciones, actores efímeros, registros en PostgreSQL, visibilidad en WebApp/Android, conteo de llamadas y limpieza posterior.)*

---

## 7. Datos Sintéticos Necesarios en Staging

- **Actores efímeros (0 tokens FCM):** `1 OPERATOR` / `ADMIN` (`qa.e2e.adm.*`), `2 DRIVER` (`qa.e2e.drvA.*` móvil `#997`, `qa.e2e.drvB.*` móvil `#998`).
- **Cliente efímero:** `1 customer` (`uses_ticket_contract = true`, `is_active = true`, `company_id = null`).
- **Registros transaccionales:** carreras con prefijo `SJ-QA9-*` / `TK-QA9-*` y liquidaciones con `idempotency_key = qa9-*`.
- **Protección estricta:** prohibido tocar `Moto 1`, `Moto 2`, `SJ-2612-000086`, `SJ-2612-000087`, `TK-2612-000001`, los `2` registros preexistentes en `notification_outbox` y el token FCM preexistente; prohibido ejecutar `/api/notifications/flush` o enviar FCM.

---

## 8. Estrategia de Ejecución

1. **Preflight read-only:** confirmar Staging `sfasatzcowqwrtgsbagh` y baseline (`3` rides, `21/21` drivers, `0` tickets, `0` settlements).
2. **Suite automatizada E2E en Staging (`E2E-01`..`E2E-10`):** ejecutar flujos reales con JWTs de `ADMIN`, `DRIVER A` y `DRIVER B`, verificando PostgreSQL + RLS + RPCs.
3. **Verificación en Flutter / Emulador (`emulator-5554`):** validar flujo completo en UI (`flutter analyze`, `flutter test` `64/64` + navegación en emulador).
4. **Limpieza obligatoria (`finally`) y auditoría post-QA:** borrar en orden seguro (`corporate_tickets`, `ride_timeline`, `driver_settlements` → cascada `driver_settlement_items`, `rides`, `notification_outbox` QA, `customers`, `drivers`, `profiles`, `auth.users`) y verificar baseline exacto.

---

## 9. Controles de Costos

Criterios de fallo automático si se detectan regresiones:
- Consultas desde `build()`, `Timer.periodic` o polling en Historial/Tickets/Balance.
- `> 2` llamadas en carga inicial/refresh de Balance o Tickets.
- `> 0` llamadas al cambiar de pestaña del Shell o filtros locales (`Pendientes`/`Liquidados`, `Todas`/`Cerradas`/`Anuladas`).
- `> 1` llamada en `loadMore()` o en detalle no cacheado (`0` si ya está cacheado).
- Consultas N+1 o canales Realtime duplicados.

---

## 10. Riesgos y Bloqueantes

- **Bloqueantes para ejecutar E2E en Staging:** **Ninguno (`0` BLOCKER).**
- **Riesgos pre-Producción (`PARTIAL`):** los 3 puntos de seguridad de sesión listados en la Sección 5 deben resolverse antes de liberar a Producción.

---

## 11. Criterios de Aceptación (para la ejecución de Etapa 9)

1. `10/10` escenarios (`E2E-01`..`E2E-10`) ejecutados y documentados (`PASS` o hallazgo documentado).
2. Consistencia 100% entre `Inicio`, `Historial`, `Mis Tickets`, `Mi Balance` y PostgreSQL.
3. `0` regresiones de consumo/polling/N+1.
4. Limpieza de Staging verificada al 100% (`3` rides preexistentes, `21/21` drivers, `0` tickets, `0` settlements).
5. `flutter analyze` (`0`) y `flutter test` (`64/64 PASS`).

---

## 12. Recomendación de Ejecución y Dictamen Final

- **Dictamen de preparación:** **`READY WITH CONDITIONS`**
- **Recomendación:** Autorizar la ejecución controlada de **Etapa 9 (E2E Integral en Staging)** conforme a este plan, y posteriormente programar un bloque breve de **Hardening de Sesión Móvil** para cerrar los 3 `PARTIAL` antes de Producción.
