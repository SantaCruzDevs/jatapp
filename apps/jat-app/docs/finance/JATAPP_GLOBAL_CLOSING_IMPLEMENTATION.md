# JATapp — Implementación Técnica de Cierre Global Mensual y Anual

**Estado al:** 23/11/2026 (UTC) / 22/11/2026 (America/La_Paz)  
**Entorno desplegado:** JatApp-Staging (`sfasatzcowqwrtgsbagh`) — PostgreSQL `17.12`  
**Producción (`kttrzfwgccsukwkgogox`):** No conectada ni modificada.

---

## 1. Arquitectura e Implementación

### 1.1 Objetivo del Cierre Global
Proveer un mecanismo auditable, versionado, idempotente y criptográficamente verificable para congelar cortes financieros mensuales y anuales de MotoJAT sin alterar datos operativos históricos ni recalcular períodos cerrados sobre el estado mutable actual.

### 1.2 Diferencia entre implementación estructural y validación funcional
- **Implementación estructural (COMPLETADA EN STAGING):** DDL de tablas bitemporales, triggers de captura e inmutabilidad, columnas `voided_at`, 13 RPCs públicas, 9 funciones auxiliares, políticas RLS, registro de migraciones (`54` totales) y exposición OpenAPI en PostgREST.
- **Validación funcional completa (PENDIENTE EN STAGING):** Ejecución de ciclos completos de negocio (preparar, validar, invalidar, revalidar, ejecutar, reabrir, cierre anual, concurrencia, roles e interfaz con datos reales) bajo autorización de escritura en Staging.

### 1.3 Arquitectura de ledgers bitemporales
Los ledgers implementan registro **append-only** con doble eje temporal:
- `effective_at`: fecha/hora económica en la que ocurrió o surtió efecto el hecho financiero.
- `recorded_at`: marca de tiempo de registro en el ledger (`clock_timestamp()`).
- `event_sequence`: secuencia monotónica `BIGINT GENERATED ALWAYS AS IDENTITY` para desempate determinista ante eventos simultáneos.

### 1.4 Relación entre carreras, pagos, liquidaciones y cierres
- `public.rides` → alimenta `public.ride_financial_events` (tarifa inicial, esperas, recargos, total, método de pago y `effective_tax_mode`).
- `public.company_payments`, `public.company_payment_allocations` y `public.company_adjustments` → alimentan `public.company_financial_events` (cobros empresariales, asignaciones a tickets/carreras y ajustes).
- `public.driver_settlements` → alimenta `public.driver_obligation_events` (liquidaciones a motoqueros, bonos, descuentos, retenciones y estado de pago).
- `public.companies` → alimenta `public.company_tax_mode_history` (vigencia histórica del régimen tributario).
- `_compute_monthly_closing_cut()` reconstruye el corte mensual a partir de los eventos bitemporales hasta `cutoff_recorded_at`, evitando mutaciones retroactivas.

### 1.5 Cierre mensual y cierre anual
- **Cierre mensual:** Flujo de estados `draft` → `validated` → `closed` (con transiciones de control hacia `draft` por invalidación o `reopened` por reapertura). Congela resumen agregado (`period_closing_snapshots`) y detalle por conductor (`period_closing_driver_balances`).
- **Cierre anual:** Consolida exactamente 12 cierres mensuales cerrados (`annual_closing_sources`), valida continuidad de saldos y emite su propio snapshot anual inmutable.

### 1.6 Snapshots inmutables, historial, versionamiento, auditoría e idempotencia
- **Inmutabilidad:** `prevent_closing_artifact_mutation()` bloquea `UPDATE` y `DELETE` sobre `period_closing_snapshots`, `period_closing_driver_balances`, `annual_closing_sources`, `period_closing_audit_log` y `reserve_fund_movements`.
- **Lifecycle:** `protect_period_closings_lifecycle()` controla transiciones válidas y protege columnas históricas en `period_closings` (incluyendo `previous_version_id` para versionamiento `V1`, `V2`, etc.).
- **Auditoría:** `period_closing_audit_log` registra transiciones, actores y `reconciliation_report`.
- **Idempotencia:** `global_closing_idempotency_log` almacena claves `p_idempotency_key` para evitar doble ejecución ante reintentos de red (sin acceso directo desde `PUBLIC`, `anon` o `authenticated`).

### 1.7 Permisos, seguridad e integración con PostgREST
- Las 13 RPCs públicas están declaradas con `SECURITY DEFINER`, `owner = postgres`, `search_path = public, pg_temp`, `REVOKE ALL ... FROM PUBLIC, anon` y `GRANT EXECUTE ... TO authenticated`.
- Autorización granular evaluada internamente mediante `has_global_closing_capability(TEXT)` y `has_reserve_fund_permission(TEXT)`.
- Todas las tablas (`35/35` en `public`) tienen RLS habilitado.
- Las 13 RPCs están expuestas en el esquema OpenAPI de PostgREST (`/rest/v1/`).

---

## 2. Migraciones Aplicadas

### 2.1 Etapa 1 — Ledgers Bitemporales
- **Archivo:** `apps/jat-app/supabase/migrations/20261121000001_bitemporal_event_ledgers.sql`
- **SHA-256:** `629f596eb07967a2085f69de0b416a47e77a5f6a6cf46bf67e763633d7fc3804`
- **Rollback:** `apps/jat-app/supabase/migrations/rollback/20261121000001_bitemporal_event_ledgers_rollback.sql`
- **SHA-256 del rollback:** `574eed464bf46b20cc343342d00a6dffebbb926ce1b2ab1c14dcd132773e27e`

**Contenido estructural:**
- **4 tablas nuevas:** `public.company_tax_mode_history`, `public.ride_financial_events`, `public.company_financial_events`, `public.driver_obligation_events`.
- **Columnas agregadas:** `public.rides.effective_tax_mode`, `public.company_payments.voided_at`, `public.company_adjustments.voided_at`, `public.driver_settlements.voided_at`.
- **12 funciones y 12 triggers:** `protect_*_economic_dates()` (5 triggers de protección de fechas económicas originales), `set_ride_effective_tax_mode()` (1 trigger) y `capture_*` (6 triggers pasivos de captura bitemporal).
- **Backfill idempotente:** carga inicial de registros existentes (`2` en `company_tax_mode_history`, `57` en `ride_financial_events`, `9` en `company_financial_events`, `2` en `driver_obligation_events`).
- **Marcador `BACKFILL_BASELINE_VOIDED_UNKNOWN_DATE`:** previsto para anulaciones históricas sin `voided_at` previo; en Staging resultó en **`0` registros** en los cuatro ledgers.
- **Políticas RLS:** RLS habilitado en las 4 tablas con política `SELECT` dedicada y revocación de escrituras directas.

### 2.2 Etapa 2 — Cierre Global + Fondo de Reserva
- **Archivo:** `apps/jat-app/supabase/migrations/20261122000001_global_closing_stage2.sql`
- **SHA-256:** `96e0cae280a268cf3b18783a49687f96f301f576b900c9f26c43d79329aa9fe3`
- **Rollback:** `apps/jat-app/supabase/migrations/rollback/20261122000001_global_closing_stage2_rollback.sql`
- **SHA-256 del rollback:** `eb3ad95a6a21d328a6ce0f5719282e8caf2b9cd6839cb02e7fde415e03729ec3`

**Contenido estructural:**
- **6 tablas nuevas:** `public.period_closing_snapshots`, `public.period_closing_driver_balances`, `public.annual_closing_sources`, `public.period_closing_audit_log`, `public.reserve_fund_movements`, `public.global_closing_idempotency_log`.
- **Ampliación de `public.period_closings`:** columnas de versionamiento, actores (`prepared_by`, `validated_by`, `executed_by`, `reopened_by`, `invalidated_by`), `reconciliation_report`, constraints e índices.
- **10 RPCs de Cierre Global:** `prepare_monthly_closing_preview`, `prepare_monthly_closing_atomic`, `validate_monthly_closing_atomic`, `invalidate_validated_closing_atomic`, `execute_monthly_closing_atomic`, `reopen_global_closing_atomic`, `prepare_annual_closing_atomic`, `validate_annual_closing_atomic`, `execute_annual_closing_atomic`, `get_global_closing_history`.
- **3 RPCs de Fondo de Reserva (capa backend conservada, no expuesta en UI):** `register_reserve_fund_contribution_atomic`, `register_reserve_fund_advance_atomic`, `register_reserve_fund_recovery_atomic`.
- **9 funciones auxiliares/triggers:** `has_global_closing_capability`, `has_reserve_fund_permission`, `resolve_global_closing_bounds`, `_compute_monthly_closing_cut` (privada `REVOKE ALL`), `_build_candidate_canonical_document` (privada `REVOKE ALL`), `_register_reserve_fund_movement_atomic` (privada `REVOKE ALL`), `validate_user_permission_assignment` (actualizada para permisos granulares), `prevent_closing_artifact_mutation`, `protect_period_closings_lifecycle`.
- **Claves foráneas críticas:** `period_closing_driver_balances_driver_id_fkey` y `reserve_fund_movements_driver_id_fkey` referencian `public.drivers(id) ON DELETE RESTRICT`.
- **Métodos de pago en `_compute_monthly_closing_cut()`:** normalizados con `LOWER(COALESCE(payment_method, ''))` para reconocer `'Efectivo'`/`'cash'`, `'QR'`/`'qr'` y `'Ticket'`/`'ticket'`.

---

## 3. Estado Confirmado de JatApp-Staging

- **Proyecto Supabase:** `sfasatzcowqwrtgsbagh` (PostgreSQL `17.12`).
- **Migraciones registradas:** `54` (`20261121000001` y `20261122000001` aplicadas y verificadas).
- **Tablas en `public`:** `35` tablas, `35/35` con RLS habilitado.
- **RPC públicas de Etapa 2:** `13/13` creadas y con `EXECUTE` para `authenticated` (`anon` revocado).
- **Funciones auxiliares de Etapa 2:** `9/9` presentes con restricciones de seguridad esperadas.
- **9 RPC financieras protegidas:** `9/9` intactas (verificadas bit a bit por `def_sha256`, argumentos, retorno, `owner = postgres`, `prosecdef = t` y `proconfig`).
- **PostgREST OpenAPI:** `91` rutas expuestas; las `13` RPCs de Etapa 2 (incluida `/rpc/get_global_closing_history`) figuran activas en `/rest/v1/`.
- **Producción (`kttrzfwgccsukwkgogox`):** no fue conectada ni modificada durante estos despliegues.

---

## 4. Respaldo de Seguridad Pre-Despliegue

- **Archivo:** `apps/jat-app/scratch/backups/staging_pre_global_closing_20261122.dump` (`685871` bytes).
- **SHA-256:** `f9bba46153a3b8b979c6c8ea6fdf39064c47799f4fd79e98eb0f7db37fa5276a`.
- **Restauración aislada verificada:**
  - Contenedor: `jat_staging_backup_restore_20261122` (`postgres:17-alpine`, puerto `127.0.0.1:5436->5432`).
  - Base de datos: `jat_staging_restore_verify`.
  - Volumen independiente: `jat_staging_backup_restore_20261122_data`.
- **Alcance y limitaciones:**
  - Incluye esquemas `public`, `auth`, metadatos de `storage` y `supabase_migrations`.
  - No incluye archivos binarios de Storage S3 ni esquemas administrados internos de Supabase (`vault`, `pgsodium`, `realtime`, etc.); no constituye una clonación integral de plataforma Supabase.
  - Las `25` tablas originales de `public` coincidieron exactamente en conteo de filas durante la restauración y las `9` RPC financieras protegidas conservaron exactamente sus hashes `def_sha256`.

---

## 5. Reglas Financieras del Negocio

1. **80%** del importe bruto de la carrera corresponde al motoquero.
2. **20%** del importe bruto corresponde a MotoJAT (comisión bruta, no utilidad neta).
3. El motoquero debe recibir la totalidad de su participación (`80%` más bonos menos descuentos aplicables).
4. Los cobros en **Efectivo** y **QR** ya recibidos directamente por el motoquero deben considerarse al calcular el saldo pendiente de liquidación (no confundir participación bruta del 80% con saldo pendiente de pago).
5. Los pagos mediante **Ticket** representan cuentas por cobrar de MotoJAT frente a empresas.
6. **Fondo de Reserva:** fue mencionado únicamente como contexto interno de distribución/liquidación y **no** forma parte de la experiencia funcional del Cierre Global solicitada por Fabiana; por ello no se presenta en la interfaz de usuario ni como requisito operativo del módulo.

---

## 6. Componentes Frontend Refinados

- **Archivos modificados:**
  - `apps/jat-app/components/reports/GlobalClosingPanel.tsx`
  - `apps/jat-app/components/reports/GlobalClosingHistoryModal.tsx`
- **Ajustes implementados:**
  - Eliminación total de referencias visibles al Fondo de Reserva (advertencia amarilla `UNINTEGRATED`, contador de movimientos, línea `Reserva:` en resumen anual, tarjeta en detalle histórico y fila en Acta PDF imprimible).
  - Filtrado explícito de `reserve_fund_status` en la sección de conciliaciones.
  - Humanización bajo el encabezado **Conciliaciones del cierre** con diseño responsive (`grid-cols-1 md:grid-cols-2`) y estados visuales **Verificado** (verde), **Requiere revisión** (amarillo) y **Error de validación** (rojo):

| Identificador interno | Etiqueta visible |
|---|---|
| `split_80_20_ok` | Distribución de ingresos |
| `payment_methods_ok` | Métodos de pago |
| `drivers_non_compensated_ok` | Liquidaciones de motoqueros |
| `receivables_rollforward_ok` | Cuentas por cobrar |

- **Validaciones estáticas ejecutadas tras los cambios:**
  - TypeScript (`npx tsc --noEmit`): **PASS** (`exit 0`).
  - ESLint (`GlobalClosingPanel.tsx`, `GlobalClosingHistoryModal.tsx`): **PASS** (`exit 0`).

---

## 7. Pruebas Realizadas

### 7.1 Laboratorio local PostgreSQL 17.12 (`jat_global_closing_pg17_lab`)
*(Ejecutado en sesiones previas exclusivamente en entorno local aislado; **no** ejecutado en Staging.)*
- Ciclo mensual completo: `prepare`, `validate`, `invalidate`, revalidate, `execute` y `reopen`.
- Cierre anual con 12 meses cerrados.
- Fondo de reserva: `contribution`, `advance` y `recovery`.
- Idempotencia por clave.
- Normalización de métodos de pago (`Efectivo`/`cash`, `QR`/`qr`, `Ticket`/`ticket`).
- Integridad referencial de claves foráneas hacia `public.drivers(id)`.
- Validación de scripts de rollback.

### 7.2 Staging (`sfasatzcowqwrtgsbagh`)
*(Solo despliegue estructural y verificaciones de lectura.)*
- Aplicación atómica de Etapa 1 y Etapa 2.
- Verificación de esquema, columnas, triggers, constraints, índices y RLS (`35/35`).
- Verificación de `13` RPCs públicas, `9` auxiliares y permisos (`authenticated` vs `anon`).
- Verificación de exposición en PostgREST OpenAPI (`/rpc/get_global_closing_history` y las 13 RPCs).
- Verificación bit a bit (`def_sha256`) de las `9` RPC financieras protegidas.
- *Pendiente de confirmación en navegador con sesión real:* verificación visual interactiva del historial y conciliaciones en Staging tras el refinamiento de interfaz.

---

## 8. Pruebas Funcionales Pendientes

**Estado: PENDIENTE — NO AUTORIZADAS TODAVÍA EN STAGING**

Requieren datos controlados, autorización expresa de escritura en Staging y revisión posterior:
1. Ciclo mensual completo en Staging.
2. Invalidación y revalidación.
3. Ejecución y reapertura.
4. Cierre anual con doce meses cerrados.
5. Idempotencia en Staging.
6. Pruebas de concurrencia.
7. Pruebas de permisos por rol.
8. Validación de interfaz con datos reales.
9. Integración con liquidaciones de motoqueros.
10. Pruebas de consistencia entre ledgers bitemporales y snapshots.

---

## 9. Observación sobre Transacciones en Migraciones

Durante la aplicación de Etapa 2 con `psql "$PGCONN" -1 -v ON_ERROR_STOP=1`, PostgreSQL emitió las advertencias:
- `WARNING: there is already a transaction in progress` (al leer el `BEGIN;` interno del archivo SQL).
- `WARNING: there is no transaction in progress` (al leer el `COMMIT;` interno antes de registrar `schema_migrations`).

La migración y su registro en `supabase_migrations.schema_migrations` finalizaron con `PSQL_EXIT=0` sin afectar el resultado en Staging. **Recomendación:** para futuras migraciones, unificar el patrón transaccional (evitar `BEGIN`/`COMMIT` internos cuando el runner o `psql -1` controla la transacción, o incluir el registro dentro de un único bloque explícito).

---

## 10. Relación con las Próximas Etapas

1. **Siguiente módulo: Liquidaciones de motoqueros**
   - Auditar implementación actual (servicios, RPC, tablas y componentes).
   - Revisar el cálculo del 80/20, el descuento de Efectivo y QR ya cobrados por el motoquero, y el tratamiento de Tickets.
   - Determinar cómo se registra el pago de la liquidación y su relación con `driver_obligation_events` y el cierre mensual.
2. **Etapa posterior: Solicitud de carreras desde el portal de clientes**
   - Analizar autenticación de usuarios de empresas, empresas padre y sucursales, solicitantes, formulario de solicitud, tarifas/destinos, creación de carreras, flujo hacia Central/Kanban de despacho y trazabilidad.

---

## 11. Conclusión

La implementación estructural del Cierre Global en JatApp-Staging está completada y verificada. La validación funcional completa sigue pendiente y deberá realizarse con pruebas controladas antes de considerar el módulo apto para Producción. El Fondo de Reserva no forma parte de la interfaz funcional solicitada para el Cierre Global. El siguiente frente de desarrollo es **Liquidaciones de Motoqueros**.
