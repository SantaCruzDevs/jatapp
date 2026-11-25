# MANIFIESTO DE RELEASE — MIGRACIONES PENDIENTES PARA PRODUCCIÓN
**Proyecto:** JATapp  
**Módulo:** Seguridad y Administración (ADM-01 / ADM-02)  
**Fecha de Certificación en Staging:** 15 de Noviembre de 2026  
**Estado General:** **LISTO PARA PRODUCCIÓN (EN ESPERA DEL PAQUETE CONSOLIDADO)**

---

## 1. Inventario de Archivos Físicos del Release

Todos los archivos requeridos para el despliegue en Producción están versionados y guardados en el repositorio:

### A. Migraciones (Orden Estricto de Ejecución)
1. **ADM-01:**  
   📁 `apps/jat-app/supabase/migrations/20261115000001_adm_01_user_permissions_hardening.sql`  
   *Objetivo:* Triggers y funciones de protección sobre `public.user_permissions` (evita escalación a `SUPERADMIN` o `DRIVER`, y valida catálogo estricto de roles).
2. **ADM-02:**  
   📁 `apps/jat-app/supabase/migrations/20261115000002_adm_02_system_settings_rls_hardening.sql`  
   *Objetivo:* Creación de `public.system_backups`, índices, 6 políticas RLS, trigger `updated_at` y protección estricta de `ALLOW_ADMIN_BACKUP = false`.

### B. Rollbacks Quirúrgicos (Por si se requiere reversión)
1. **Rollback ADM-02:**  
   📁 `apps/jat-app/supabase/migrations/rollback/20261115000002_adm_02_system_settings_rls_hardening_rollback.sql`  
   *Objetivo:* Restaura la política estándar de `system_settings_admin_policy`, elimina `system_backups` de forma segura, y elimina `ALLOW_ADMIN_BACKUP`.
2. **Rollback ADM-01:**  
   📁 `apps/jat-app/supabase/migrations/rollback/20261115000001_adm_01_user_permissions_hardening_rollback.sql`  
   *Objetivo:* Elimina triggers y funciones de validación de permisos de usuario.

---

## 2. Estado de los Ambientes

| Entorno | Project Ref | Estado ADM-01 | Estado ADM-02 | Fecha de Aplicación | Evidencia / Informe |
| :--- | :--- | :---: | :---: | :---: | :--- |
| **Staging** | `kttrzfwgccsukwkgogox` | **APLICADO** | **APLICADO** | 15-Nov-2026 22:22 UTC | Certificado al 100% |
| **Producción** | *Por confirmar en ventana* | **PENDIENTE** | **PENDIENTE** | *En espera* | — |

---

## 3. Registro en Base de Datos (Mecanismo Automático de Supabase)

Supabase mantiene en cada base de datos la tabla `supabase_migrations.schema_migrations`:
* En **Staging**, ya figuran las filas `20261115000001` y `20261115000002`.
* En **Producción**, cuando toque desplegar, el motor de migraciones detecta automáticamente que estas versiones faltan y las aplica en el orden secuencial de sus marcas de tiempo.

---

## 4. Checklist para el Despliegue en Producción (Cuando toque)

1. **Pre-flight Producción:**
   - Confirmar Project Ref exacto de Producción.
   - Generar snapshot / backup de seguridad del estado previo de Producción.
   - Verificar si en Producción existe o no la clave `ALLOW_ADMIN_BACKUP` en `public.system_settings`.
2. **Ejecución Secuencial:**
   - Aplicar `20261115000001_adm_01_user_permissions_hardening.sql`.
   - Aplicar `20261115000002_adm_02_system_settings_rls_hardening.sql`.
   - (Más cualquier otra migración adicional que agreguemos en esta sesión).
3. **Auditoría Post-Despliegue:**
   - Correr el script de verificación automatizado para confirmar que las RPCs atómicas, las 4 configuraciones `*_CFG:*` del SUPERADMIN y las políticas RLS están activas.

---

## 5. Actualización de Estado Técnico — Cierre de Fases B y C (24 de Noviembre de 2026)

> **Alcance:** Actualización consolidada tras completar las Fases B (Liquidaciones) y C (Cierre Global) en **Staging (`sfasatzcowqwrtgsbagh`)** y repositorio local `apps/jat-app`.

### 5.1. Fase B — Liquidaciones de Motoqueros (COMPLETADA EN STAGING)
- **Reglas comerciales 80/20 confirmadas:** Participación base de motoquero `80%` (`ROUND(total_fare * pct/100, 2)` por carrera) y comisión bruta MotoJAT `20%`, sin descuentos en interfaz.
- **Separación estricta de flujos:** Pagos salientes de MotoJAT (`SETTLEMENT_PAID` -> `motojat_paga` / `paid`) separados de rendiciones entrantes de motoqueros (`RENDITION_RECEIVED` -> `motoquero_rinde` / `rendition_received`) y conciliados en `0.00` (`not_applicable`).
- **Casos sintéticos validados en Staging:**
  - **Ticket Bs 100 (`TK-2611-000016`):** Liquidación pagada por Bs 80.00 (`552f87e5-b43e-4c4e-a8bb-5e17c2407977`), comisión Bs 20.00, cuenta por cobrar a empresa Bs 100.00 — **PASS**.
  - **Efectivo Bs 100 (`SJ-2611-000014`):** Liquidación con rendición recibida por Bs 20.00 (`fae4aa8f-42f3-4554-ae45-c5bfb96c337b`, ref. `STG-FASEB-TEST-REND-01`), saldo pendiente del motoquero Bs 0.00 — **PASS**.
- **ADM-01 corregido y promovido a Staging:** Migración `20261124000001_save_admin_system_settings_atomic.sql` (SHA-256 `B167ACC24A48A3A426E6F2A737E10440259FFDD39A33C6AEBA6D7FD84645DEBD`) y actualización de `app/api/admin/settings/route.ts` validadas en Staging con `PRE_SETTLEMENT_CFG` restaurado en `false`.
- **Tres correcciones RBAC implementadas y validadas:**
  1. `app/api/admin/settings/route.ts` (autenticación `GET` y ejecución atómica con sesión real).
  2. `app/api/tickets/send-email/route.ts` y `app/api/tickets/send-whatsapp/route.ts` (control de roles y alcance corporativo).
  3. `middleware.ts` y `app/(dashboard)/admin/page.tsx` (guardias de rutas y acceso administrativo).
- **Anulación y borradores:** La anulación (`void_driver_settlement_atomic`) se conserva exclusivamente como mecanismo excepcional de backend/historial (bloqueada una vez pagada o rendida la liquidación). **No se incorporó funcionalidad ni botones de borradores o anulación en el flujo operativo de la interfaz** (`PRE_SETTLEMENT_CFG = false`).

### 5.2. Fase C — Cierre Global (COMPLETADA EN STAGING)
- **C.1 — Motor SQL (`20261124000002_global_closing_fase_c1.sql`):**
  - SHA-256 migración: `D6810A63BA76629C3A087D8A7DDA7AAB314B9C17A0D87EE80B56383FCE517EA1`
  - SHA-256 rollback (`rollback/20261124000002_global_closing_fase_c1_rollback.sql`): `9206456C4DFF4886FFCC5A7FC939970739E09B306CF83BC52EE7E8E33AA387C1`
  - Corregido `_compute_monthly_closing_cut`, `execute_monthly_closing_atomic`, `validate_annual_closing_atomic` y `execute_annual_closing_atomic` para separar `SETTLEMENT_PAID` vs `RENDITION_RECEIVED`, calcular `period_qr_retained` sin doble descuento y conciliar anulaciones excepcionales entre períodos (`SETTLEMENT_VOIDED`) sin reescribir snapshots históricos.
- **C.2 — Servicios, snapshots, conciliación e interfaz:**
  - Actualizados `types/database.types.ts`, `lib/reports/dashboard-kpis.ts`, `lib/services/global-closing.ts`, `components/reports/GlobalClosingPanel.tsx` y `components/reports/GlobalClosingHistoryModal.tsx`.
  - Validados con `npx tsc --noEmit --incremental false` (`TSC_EXIT=0`) y `npx eslint` (`ESLINT_EXIT=0`).
  - **Ocho controles de conciliación verificados** en interfaz (`Distribución de ingresos`, `Métodos de pago`, `Saldos pendientes de motoqueros`, `Cuentas por cobrar`, `Pagos emitidos a motoqueros`, `Rendiciones recibidas`, `Ajustes por anulaciones excepcionales` y `Correspondencia detalle vs. globales`).
- **C.3 — Promoción y pruebas en Staging:**
  - Migración C.1 aplicada transaccionalmente en Staging `sfasatzcowqwrtgsbagh` (`58/58` migraciones).
  - Pruebas mensuales y de agregación anual ejecutadas satisfactoriamente en transacción aislada con `ROLLBACK` (`Gross = Bs 250.00`, `Motoqueros 80% = Bs 200.00`, `Comisión 20% = Bs 50.00`, `Pagos = Bs 80.00`, `Rendiciones = Bs 20.00`, `Pendiente Pagar = Bs 40.00`, `Pendiente Cobrar = Bs 0.00`, `CxC Empresas = Bs 150.00`).
  - **Cierre histórico `CM-2026-10-V1` intacto:** Snapshot `CLOSED` y hash `53a9c229c8e2ea2b5c1fe25e7380ffd04975182eec896ee7757768c5388d6ca2` preservados sin alteraciones.

### 5.3. Estado Actual de Entornos
| Recurso / Entorno | Estado actual |
| :--- | :--- |
| **Supabase Staging (`sfasatzcowqwrtgsbagh`)** | Migración C.1 aplicada; **58/58** migraciones registradas; `PRE_SETTLEMENT_CFG = false`; respaldo previo `staging_pre_fase_c3_20261124.dump` (SHA-256 `E973B664175D52B41BB58DA0F3667A5FA59462D7AC0A07C49CAB7B9840CC6588`). |
| **Supabase Producción (`kttrzfwgccsukwkgogox`)** | **Sin modificaciones.** |
| **Vercel** | **Sin despliegues.** |
| **Archivos `.env*`** | **Sin modificaciones.** |
| **`apps/jat-demo`** | **Intacto.** |

### 5.4. Pendientes Operativos y de Despliegue
- [ ] Validación operativa del Cierre Global con Fabiana.
- [ ] Ejecución del cierre oficial de **noviembre de 2026** al finalizar el período (`America/La_Paz`).
- [ ] Preparación y autorización independiente para la futura promoción consolidada a **Producción (`kttrzfwgccsukwkgogox`)**.
