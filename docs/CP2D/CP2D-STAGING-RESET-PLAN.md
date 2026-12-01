# JATapp — CP2D: Plan Técnico de Reset Integral de Staging

**Proyecto:** JATapp — CP2D (CP2D.1E COMPLETED — PASS / CP2D.1F IN PROGRESS)  
**Ambiente objetivo confirmado:** Supabase Staging (`sfasatzcowqwrtgsbagh`, via `apps/jat-app/.env.staging`) — **NUNCA** `kttrzfwgccsukwkgogox` (Producción, referenciado en `.env.local` y `supabase/.temp/`)  
**Estado:** Reset CP2D.1E ejecutado y validado (`COMPLETED — PASS`). Listo para aprobar diseño inicial del dataset de testing (`CP2D.1F`).

---

## 0. Evidencia de Preparación CP2D.1E (Verificada el 2026-11-30)

- **Backup completo de Staging:** `F:\Backups Antigravity\JATapp\CP2D.1E\jatapp_staging_full_pre_reset_20261130.dump`
  - **Tamaño:** `670,251` bytes | **Entradas TOC:** `809` (`--schema=public --schema=auth`, PostgreSQL `17.12`)
  - **SHA-256:** `2B0CF84C54A4E24CE95866C5F2CCC71D601F6585EB76A426B1C58E0BC6377EE4`
  - **Verificación aislada:** Restaurado en contenedor efímero `postgres:17-alpine` (`--network none`, destruido al finalizar) con conteos 100% coincidentes (`auth.users=11`, `profiles=11`, `companies=3`, `drivers=16`, `rides=62`, `period_closings=1`, `system_settings=5`).
- **Estado previo vivo de Staging (`sfasatzcowqwrtgsbagh`):**
  - `SUPERADMIN`: `744256ef-fea4-42a2-a2cd-59adb84acae3` (`role=SUPERADMIN`, `must_change_password=false`, `auth.users` presente).
  - Conteos: `auth.users=11`, `profiles=11`, `companies=3`, `company_users=2`, `drivers=16`, `customers=5`, `rides=62`, `corporate_tickets=20`, `driver_settlements=4`, `company_settlements=0`, `company_payments=3`, `period_closings=1`, `ride_financial_events=76`, `company_financial_events=9`, `driver_obligation_events=5`, `global_closing_idempotency_log=5`, `system_backups=0`, `system_settings=5`.
  - `public.profile_login_aliases`: `EXISTS = false` en Staging.
- **Resolución de puntos pendientes (Paso 3):**
  - `global_closing_idempotency_log` (`5` filas): Sin FKs entrantes ni salientes (`20261122000001`). **Decisión: RESET** en Bloque 1.
  - `system_backups` (`0` filas): **Decisión: RESET** (no-op con `0` filas; limpiar antes de `profiles` si existieran registros de prueba).
  - Ledgers bitemporales (`ride_financial_events`, `company_financial_events`, `driver_obligation_events`): Verificado en `information_schema.triggers` de Staging que **no tienen triggers append-only propios**; los triggers `trg_capture_*` residen en las tablas origen (`rides`, `company_payments`, `company_payment_allocations`, `company_adjustments`, `driver_settlements`) y registran eventos `'DELETE'` al borrar dichas tablas. **Decisión: RESET de ledgers DESPUÉS de Finanzas y Operación**, evitando deshabilitar triggers.

---

## 1. Objetivo, Alcance y Exclusiones

### Objetivo
Dejar la base de datos de **Staging** limpia de datos transaccionales, operativos, financieros y cuentas de prueba antiguas, conservando intactos el esquema, migraciones, RLS, funciones, triggers, índices, configuración estructural y el Superadmin original (`744256ef-fea4-42a2-a2cd-59adb84acae3`), para luego reconstruir un dataset limpio y consistente.

### Alcance (In-Scope)
- Datos operativos (`rides`, `ride_timeline`, `ride_reassignments`, `corporate_tickets`, `ticket_deliveries`).
- Datos financieros, liquidaciones, créditos, pagos, ajustes y contratos de prueba.
- Cierres contables, snapshots, fondos de reserva y ledgers bitemporales.
- Empresas, destinos, favoritos, solicitantes (`customers`), tokens y memberships de prueba.
- Usuarios de prueba (`ADMIN`, `CLIENT_USER`, `DRIVER`, `OPERATOR`, `SUPERVISOR`) en `public.profiles` y `auth.users`.

### Exclusiones (Out-of-Scope)
- **Production:** Totalmente excluido.
- **DDL / Migraciones / RLS / Funciones / Triggers:** No se modifican ni se recrean tablas.
- **Superadmin (`744256ef-fea4-42a2-a2cd-59adb84acae3`):** Excluido de toda eliminación en `auth.users`, `public.profiles` y `public.user_permissions`.
- **`system_settings`:** Preservado salvo ajuste explícito aprobado.

---

## 2. Matriz Exhaustiva de Clasificación de Tablas (Verificada desde Migraciones)

> **Criterio de verificación:** Todas las dependencias y reglas `ON DELETE` listadas abajo fueron verificadas en `apps/jat-app/supabase/migrations/*.sql`. Cualquier aspecto no verificable directamente en dichas migraciones se marca explícitamente como `NOT VERIFIED`.

| # | Tabla | Categoría | Dependencias Entrantes (Hijas que la referencian) | Dependencias Salientes (Padres que referencia) | Regla `ON DELETE` (salientes clave) | Propuesta | Justificación | Riesgo | Orden Reset |
|---:|---|---|---|---|---|---|---|---|---:|
| 1 | `public.period_closing_audit_log` | Cierres | Ninguna verificada | `period_closings`, `profiles` | `closing_id`: `RESTRICT`; `actor_id`: `SET NULL` | **RESET** | Log de auditoría de cierres de prueba | Bajo | 1 |
| 2 | `public.period_closing_snapshots` | Cierres | Ninguna verificada | `period_closings` | `closing_id`: `RESTRICT` | **RESET** | Snapshots de cierres de prueba | Medio (`RESTRICT`) | 2 |
| 3 | `public.period_closing_driver_balances` | Cierres | Ninguna verificada | `period_closings`, `drivers` | `closing_id`: `RESTRICT`; `driver_id`: `RESTRICT` | **RESET** | Balances históricos de motoqueros de prueba | Medio (`RESTRICT`) | 3 |
| 4 | `public.annual_closing_sources` | Cierres | Ninguna verificada | `period_closings` (annual & monthly) | Ambos: `RESTRICT` | **RESET** | Relación de cierres anuales/mensuales de prueba | Medio (`RESTRICT`) | 4 |
| 5 | `public.reserve_fund_movements` | Cierres | Ninguna verificada | `drivers`, `driver_settlements`, `profiles` | `driver_id`, `settlement_id`, `actor_id`: `RESTRICT` | **RESET** | Movimientos de reserva de prueba; bloquea `drivers`/`settlements`/`profiles` | Alto (`RESTRICT` a `profiles`) | 5 |
| 6 | `public.period_closings` | Cierres | `snapshots`, `driver_balances`, `annual_closing_sources`, `audit_log`, auto-ref `previous_version_id` | `profiles`, auto-ref `period_closings` | `previous_version_id`: `RESTRICT`; actores: `SET NULL` | **RESET** | Cierres contables de prueba (limpiar ordenando versiones hijas -> padre o todo el set tras hijas) | Medio (`RESTRICT` auto-ref) | 6 |
| 7 | `public.global_closing_idempotency_log` | Cierres | `NOT VERIFIED` | `NOT VERIFIED` (ver `20261122000001`) | `NOT VERIFIED` | **REVIEW** | Log de idempotencia de cierres globales; confirmar si hay FKs antes de limpiar | Medio | 7 |
| 8 | `public.ride_financial_events` | Ledgers | Ninguna (sin FKs) | Ninguna FK declarada (UUID lógico `ride_id`, `actor_id`) | N/A (sin FK) | **RESET** | Eventos bitemporales de carreras de prueba | Alto (posible trigger append-only) | 8 |
| 9 | `public.company_financial_events` | Ledgers | Ninguna (sin FKs) | Ninguna FK declarada (UUID lógico `company_id`, `entity_id`, `actor_id`) | N/A (sin FK) | **RESET** | Eventos bitemporales corporativos de prueba | Alto (posible trigger append-only) | 9 |
| 10 | `public.driver_obligation_events` | Ledgers | Ninguna (sin FKs) | Ninguna FK declarada (UUID lógico `settlement_id`, `driver_id`, `actor_id`) | N/A (sin FK) | **RESET** | Eventos bitemporales de obligaciones de prueba | Alto (posible trigger append-only) | 10 |
| 11 | `public.company_payment_allocations` | Finanzas | Ninguna verificada | `company_payments`, `rides` | `payment_id`: `CASCADE`; `ride_id`: `RESTRICT` | **RESET** | Asignaciones de pagos a carreras de prueba | Medio (`RESTRICT` a `rides`) | 11 |
| 12 | `public.company_credit_movements` | Finanzas | Auto-ref `source_credit_movement_id` | `companies`, `company_payments`, `company_settlements`, `profiles`, auto-ref | `company_id`, `source_credit_movement_id`: `RESTRICT`; otros `SET NULL` | **RESET** | Movimientos de crédito de prueba (limpiar auto-ref hijas antes que padres) | Alto (`RESTRICT`) | 12 |
| 13 | `public.company_settlement_items` | Finanzas | Ninguna verificada | `company_settlements`, `rides` | `settlement_id`: `RESTRICT`; `ride_id`: `RESTRICT` | **RESET** | Detalle de liquidaciones corporativas de prueba | Alto (`RESTRICT` doble) | 13 |
| 14 | `public.company_settlements` | Finanzas | `company_settlement_items`, `company_credit_movements`, `company_adjustments` | `companies`, `profiles` | `company_id`: `RESTRICT`; `created_by`: `SET NULL` | **RESET** | Liquidaciones corporativas de prueba | Alto (`RESTRICT`) | 14 |
| 15 | `public.company_adjustments` | Finanzas | Ninguna verificada | `companies`, `rides`, `company_settlements`, `profiles` | `company_id`: `CASCADE`; `ride_id`: `RESTRICT` (`20260914000001`); otros `SET NULL` | **RESET** | Ajustes corporativos de prueba | Medio | 15 |
| 16 | `public.company_payments` | Finanzas | `company_payment_allocations`, `company_credit_movements` | `companies`, `profiles` | `company_id`: `CASCADE`; `registered_by`/`voided_by`: `SET NULL` | **RESET** | Pagos corporativos de prueba | Medio | 16 |
| 17 | `public.driver_settlement_items` | Finanzas | Ninguna verificada | `driver_settlements`, `rides`, `corporate_tickets` | `settlement_id`: `CASCADE`; `ride_id`: `RESTRICT`; `ticket_id`: `SET NULL` | **RESET** | Detalle de liquidaciones de motoqueros de prueba | Medio (`RESTRICT` a `rides`) | 17 |
| 18 | `public.driver_settlements` | Finanzas | `driver_settlement_items`, `corporate_tickets`, `reserve_fund_movements` | `drivers`, `profiles` | `driver_id`: `CASCADE`; actores: `SET NULL` | **RESET** | Liquidaciones de motoqueros de prueba | Medio | 18 |
| 19 | `public.ticket_deliveries` | Operación | Ninguna verificada | `rides`, `corporate_tickets`, `profiles` | `ride_id`: `CASCADE`; `ticket_id`/`created_by`: `SET NULL` | **RESET** | Entregas de tickets de prueba | Bajo | 19 |
| 20 | `public.corporate_tickets` | Operación | `driver_settlement_items`, `ticket_deliveries` | `rides`, `drivers`, `driver_settlements` | `ride_id`/`driver_id`: `CASCADE`; `settlement_id`: `SET NULL` | **RESET** | Tickets corporativos de prueba | Bajo | 20 |
| 21 | `public.ride_reassignments` | Operación | Ninguna verificada | `rides`, `drivers`, `profiles` | `ride_id`: `CASCADE`; `drivers`/`profiles`: `SET NULL` | **RESET** | Historial de reasignaciones de prueba | Bajo | 21 |
| 22 | `public.ride_timeline` | Operación | Ninguna verificada | `rides`, `profiles` | `ride_id`: `CASCADE`; `actor_id`: `SET NULL` | **RESET** | Timeline de carreras de prueba | Bajo | 22 |
| 23 | `public.rides` | Operación | `ride_timeline`, `ride_reassignments`, `corporate_tickets`, `ticket_deliveries`, `driver_settlement_items`, `company_settlement_items`, `company_payment_allocations`, `company_adjustments` | `drivers`, `profiles`, `customers`, `companies` | `SET NULL` / `DEFAULT NULL` | **RESET** | Carreras de prueba (requiere haber vaciado hijas `RESTRICT` antes) | Alto (`RESTRICT` entrantes) | 23 |
| 24 | `public.company_tax_mode_history` | Ledgers/Config | Ninguna verificada | `companies`, `profiles` | `company_id`: `RESTRICT`; `changed_by`: `SET NULL` | **RESET** | Historial de modo tributario de empresas de prueba | Medio (`RESTRICT`) | 24 |
| 25 | `public.company_contracts` | Finanzas | Ninguna verificada | `companies`, `auth.users` | `company_id`: `RESTRICT`; `created_by`: sin `ON DELETE` (default `NO ACTION`) | **RESET** | Contratos de prueba (limpiar antes que `companies` y `auth.users`) | Alto (`RESTRICT` + `NO ACTION`) | 25 |
| 26 | `public.company_destinations` | Otros | Ninguna verificada | `companies` | `company_id`: `CASCADE` | **RESET** | Destinos frecuentes de empresas de prueba | Bajo | 26 |
| 27 | `public.company_favorite_drivers` | Otros | Ninguna verificada | `companies`, `drivers`, `profiles` | `company_id`/`driver_id`: `CASCADE`; `created_by`: `SET NULL` | **RESET** | Motoqueros favoritos de prueba | Bajo | 27 |
| 28 | `public.customer_link_tokens` | Identidades | Ninguna verificada | `customers` | `customer_id`: `CASCADE` | **RESET** | Tokens de vinculación de prueba | Bajo | 28 |
| 29 | `public.customers` | Identidades | `rides`, `customer_link_tokens`, `companies.primary_contact_customer_id` | `companies`, `auth.users` | `company_id`: `SET NULL`; `user_id`: `SET NULL` | **RESET** | Solicitantes/clientes de prueba (`companies.primary_contact_customer_id` es `ON DELETE SET NULL`) | Bajo | 29 |
| 30 | `public.company_users` | Identidades | Ninguna verificada | `companies`, `profiles` | `company_id`: `CASCADE`; `profile_id`: `CASCADE` | **RESET** | Memberships de empresas de prueba (2 actuales) | Bajo | 30 |
| 31 | `public.profile_login_aliases` | Identidades | Ninguna | `profiles`, `companies` | `profile_id`: `CASCADE`; `company_id`: `SET NULL` | **RESET** | Aliases de login (ausente en dump CP2D.1A; verificar existencia) | Bajo | 31 |
| 32 | `public.companies` | Identidades | `company_users`, `customers`, `rides`, `company_payments`, `company_adjustments`, `company_settlements`, `company_credit_movements`, `company_contracts`, `company_tax_mode_history`, `company_destinations`, `company_favorite_drivers`, `profile_login_aliases`, auto-ref `parent_company_id` | `customers` (`primary_contact_customer_id`), auto-ref `parent_company_id` | `parent_company_id`: `RESTRICT`; `primary_contact_customer_id`: `SET NULL` | **RESET** | 3 empresas de prueba; limpiar Branches antes que Roots por `parent_company_id RESTRICT` | Alto (`RESTRICT` auto-ref y financieras) | 32 |
| 33 | `public.drivers` | Identidades | `rides`, `driver_settlements`, `corporate_tickets`, `ride_reassignments`, `company_favorite_drivers`, `period_closing_driver_balances`, `reserve_fund_movements` | `profiles` | `profile_id`: `SET NULL` | **RESET** | 4 motoqueros de prueba | Medio (`RESTRICT` desde cierres/reservas) | 33 |
| 34 | `public.user_permissions` | Identidades | Ninguna verificada | `profiles` (`profile_id`, `granted_by`) | `profile_id`: `CASCADE`; `granted_by`: `SET NULL` | **RESET (SELECTIVO)** | Eliminar permisos de prueba; **preservar** filas donde `profile_id = Superadmin` | Alto (preservar Superadmin) | 34 |
| 35 | `public.system_backups` | Otros | Ninguna verificada | `profiles` (`created_by`) | `created_by`: `SET NULL` | **REVIEW** | Decidir con aprobación humana si se limpian registros de backups de prueba o se conservan | Bajo | 35 |
| 36 | `public.system_settings` | Otros | Ninguna verificada | Ninguna verificada | N/A | **PRESERVE** | Configuración estructural del sistema | Crítico si se vacía | N/A |
| 37 | `public.profiles` | Identidades | Múltiples (`drivers`, `company_users`, `user_permissions`, `profile_login_aliases`, `reserve_fund_movements` `RESTRICT`, y varios `SET NULL`) | `auth.users` (`id`) | `id`: `CASCADE` | **RESET (SELECTIVO)** | Eliminar 10 perfiles de prueba; **preservar** `744256ef-fea4-42a2-a2cd-59adb84acae3` | Crítico | 36 |
| 38 | `auth.users` (+ `auth.*` GoTrue) | Identidades | `public.profiles`, `public.customers`, `public.company_contracts` (`NO ACTION`), tablas internas `auth.sessions`/`identities`/`refresh_tokens` (`NOT VERIFIED`) | Ninguna | Gestionado por GoTrue | **RESET (SELECTIVO)** | Eliminar 10 usuarios de prueba; **preservar** `744256ef-fea4-42a2-a2cd-59adb84acae3` | Crítico | 37 |

---

## 3. Evaluación de Estrategia de Reset (Tradeoffs y Recomendación)

| Alternativa | Ventajas | Riesgos / Desventajas | Veredicto |
|---|---|---|---|
| **A. `DELETE` controlado por tabla en transacción única gigante** | Atomicidad total (todo o nada). | Bloqueos prolongados; si un trigger de ledger bitemporal rechaza `DELETE`, aborta todo sin diagnóstico granular; timeouts en Supabase. | No recomendada como bloque único monolítico |
| **B. `TRUNCATE ... CASCADE`** | Rápido. | Peligro extremo de borrar `system_settings` o cascadas no deseadas hacia tablas preservadas; no permite preservar selectivamente el Superadmin en `auth.users`/`profiles`. | **DESCARTADA** |
| **C. Reset por bloques topológicos con checkpoints + backup completo previo** | Permite verificar conteos entre bloques (Cierres -> Ledgers -> Finanzas -> Operación -> Empresas/Drivers -> Identidades excluyendo Superadmin), manejar triggers append-only de ledgers de forma controlada y confirmar preservación del Superadmin en cada paso. | Requiere ventana de mantenimiento / bloqueo de acceso durante la ejecución para evitar escrituras concurrentes. | **RECOMENDADA** |

### Estrategia Recomendada
1. **Backup completo previo obligatorio** de Staging (verificado con SHA-256 y `pg_restore --list`).
2. **Aislamiento temporal de acceso** durante la ventana de reset (revocar/bloquear sesiones activas no-Superadmin y suspender jobs/tráfico de pruebas).
3. **Ejecución por bloques en orden topológico** (Bloque 1 Cierres -> Bloque 2 Ledgers bitemporales -> Bloque 3 Finanzas corporativas/motoqueros -> Bloque 4 Operación -> Bloque 5 Empresas/Clientes/Drivers -> Bloque 6 Identidades `WHERE id <> SuperadminUUID`).
4. **Checkpoints de verificación** después de cada bloque antes de avanzar al siguiente.

---

## 4. Estrategia de Preservación del Superadmin y Reconstrucción del Dataset

- **Preservación del Superadmin (`744256ef-fea4-42a2-a2cd-59adb84acae3`, `murichi@gmail.com`):**
  - Toda sentencia sobre `user_permissions`, `profiles` y `auth.users` debe incluir exclusión explícita de este UUID.
  - Verificar que `company_contracts.created_by` y `reserve_fund_movements.actor_id` (que no usan `SET NULL` sino `NO ACTION` / `RESTRICT`) queden vacíos antes de tocar `profiles`/`auth.users`.
  - Validar login real del Superadmin al finalizar el reset.
- **Reconstrucción ordenada post-reset (CP2D.1F):**
  1. **Operadores, Supervisores y Admins:** Crear vía flujo oficial de administración/Auth (1 Admin, 1 Operador, 1 Supervisor de prueba) y validar permisos.
  2. **Empresas y Jerarquía:** Crear empresas Root y Branch limpias (ej. 2–3 empresas de prueba con NITs ficticios válidos y `tax_mode` definido) y sus `company_contracts` vigentes.
  3. **Clientes / Solicitantes y `CLIENT_USER`:** Crear `CLIENT_USER` corporativos, `company_users`, `profile_login_aliases` (si aplica) y `customers` con `primary_contact_customer_id` válido.
  4. **Motoqueros (`DRIVER`):** Crear perfiles `DRIVER` y registros `drivers` activos con códigos móviles únicos.
  5. **Smoke dataset operativo (opcional):** Crear carreras/tickets de prueba controlados solo después de validar RLS y login de cada rol.

---

## 5. Dataset Inicial de Testing Funcional (Post-Reset CP2D.1F)

Una vez validado el reset limpio de Staging y el login del Superadmin (`744256ef-fea4-42a2-a2cd-59adb84acae3`), se reconstruirá inmediatamente el siguiente dataset mínimo realista para iniciar pruebas funcionales end-to-end:

1. **Usuarios internos:**
   - `SUPERADMIN`: conservar `744256ef-fea4-42a2-a2cd-59adb84acae3` (`murichi@gmail.com`).
   - `ADMIN` (1), `SUPERVISOR` (1), `OPERATOR` (1–2) con permisos verificados.
2. **Motoqueros (`DRIVER`):**
   - 3–4 motoqueros de prueba con móviles asignados; validar asignación automática de móvil, disponibilidad (`available`/`busy`/`offline`), creación, edición y baja (`baja`).
3. **Empresas y jerarquía:**
   - 1 Corporación Root + 1 Sucursal Branch (`parent_company_id`) + 1 Empresa independiente; contratos vigentes y modos tributarios (`IVA_13`, `SIN_FACTURA`) y tarifas configuradas.
4. **Clientes / Solicitantes (`CLIENT_USER` y `customers`):**
   - Usuarios corporativos vinculados a empresa/sucursal (`company_users`, `customers`, `primary_contact_customer_id`); validar login, recuperación de contraseña y permisos.
5. **Operaciones (ciclo completo):**
   - Creación de carrera, despacho, tablero Kanban, asignación de motoquero, transiciones de estado, historial/timeline, cancelación y finalización.
6. **Finanzas:**
   - Tickets corporativos (`corporate_tickets`), cobros, pagos (`company_payments`), asignaciones, liquidaciones de motoqueros (`driver_settlements` 80/20), balances, ajustes y reportes económicos.
7. **Portal corporativo:**
   - Login de `CLIENT_USER`, solicitud de carrera, historial propio, permisos granulares, restricciones de acceso y aislamiento multiempresa/sucursales.

---

## 6. Condiciones para Autorizar Ejecución de CP2D.1E

1. **Backup completo de Staging:** **COMPLETADO Y VERIFICADO** (`F:\Backups Antigravity\JATapp\CP2D.1E\jatapp_staging_full_pre_reset_20261130.dump`, SHA-256 `2B0CF84C54A4E24CE95866C5F2CCC71D601F6585EB76A426B1C58E0BC6377EE4`, `ISOLATED_RESTORE_VERIFY=PASS`).
2. **Decisiones sobre tablas `REVIEW` y triggers de ledgers:** **RESUELTAS** (Sección 0).
3. **Confirmación de ventana de mantenimiento** y **autorización explícita final** para ejecutar los deletes ordenados en Staging `sfasatzcowqwrtgsbagh`.
