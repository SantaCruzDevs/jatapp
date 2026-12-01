# JATapp — CP2D: Runbook Operativo de Reset de Staging (Futuro — Pendiente de Autorización)

> **AVISO DE SEGURIDAD:** Este runbook es un procedimiento documental para una **futura ejecución controlada (CP2D.1E)**. **NO contiene comandos SQL destructivos listos para ejecutar** ni autoriza conexiones o cambios sobre Staging o Production.

---

## 1. Pre-Flight Checklist (Obligatorio Antes de Iniciar)

- [x] **Confirmación de ambiente STAGING:** Project Ref confirmado `sfasatzcowqwrtgsbagh` en `apps/jat-app/.env.staging` (`PG 17.12`). **NUNCA** usar `apps/jat-app/supabase/.temp/project-ref` ni `.env.local` (`kttrzfwgccsukwkgogox` = Producción).
- [x] **Backup completo previo y hash:** `F:\Backups Antigravity\JATapp\CP2D.1E\jatapp_staging_full_pre_reset_20261130.dump` (`670,251` bytes, `809` TOC entries, SHA-256 `2B0CF84C54A4E24CE95866C5F2CCC71D601F6585EB76A426B1C58E0BC6377EE4`, `ISOLATED_RESTORE_VERIFY=PASS`).
- [x] **Verificación de Superadmin previo:** Confirmado `744256ef-fea4-42a2-a2cd-59adb84acae3` (`role = 'SUPERADMIN'`, `must_change_password = false`, `auth.users` presente).
- [x] **Decisiones técnicas resueltas:** `global_closing_idempotency_log` (`RESET`), `system_backups` (`RESET`), `profile_login_aliases` (`EXISTS=false`, usar chequeo condicional), ledgers bitemporales (limpiar **después** de Finanzas y Operación para absorber eventos `'DELETE'` generados por `trg_capture_*`).
- [ ] **Autorización explícita final:** Aprobación del propietario para ejecutar los bloques de limpieza en Staging `sfasatzcowqwrtgsbagh`.

---

## 2. Aislamiento Temporal y Captura de Estado Previo

1. **Bloqueo de accesos y sesiones durante el reset:**
   - Notificar ventana de mantenimiento de Staging.
   - Invalidar sesiones activas de usuarios de prueba y suspender temporalmente integraciones/webhooks o tráfico automatizado sobre Staging (no depender únicamente de `global signout`; bloquear acceso a nivel de sesión/ventana).
2. **Captura de estado previo (Read-Only):**
   - Registrar conteos de filas por tabla (`auth.users`, `public.profiles`, `public.companies`, `public.company_users`, `public.drivers`, `public.rides`, tablas financieras, cierres y ledgers).
   - Registrar conteos de `system_settings` y confirmar el registro exacto del Superadmin.

---

## 3. Orden de Operaciones del Reset (Por Bloques con Checkpoints)

> Cada bloque se ejecuta en transacción controlada con verificación de conteos antes de pasar al siguiente.

1. **Bloque 1 — Cierres y Reservas:**
   - Limpiar en orden: `period_closing_audit_log` -> `period_closing_snapshots` -> `period_closing_driver_balances` -> `annual_closing_sources` -> `reserve_fund_movements` -> `period_closings` (hijas de `previous_version_id` antes que padres) -> `global_closing_idempotency_log`.
   - **Checkpoint 1:** Verificar 0 filas en tablas de cierres.
2. **Bloque 2 — Finanzas Corporativas y de Motoqueros:**
   - Limpiar en orden: `company_payment_allocations` -> `company_credit_movements` (hijas `source_credit_movement_id` antes que padres) -> `company_settlement_items` -> `company_settlements` -> `company_adjustments` -> `company_payments` -> `driver_settlement_items` -> `driver_settlements`.
   - **Checkpoint 2:** Verificar 0 filas en tablas financieras y de liquidaciones.
3. **Bloque 3 — Operación:**
   - Limpiar en orden: `ticket_deliveries` -> `corporate_tickets` -> `ride_reassignments` -> `ride_timeline` -> `rides`.
   - **Checkpoint 3:** Verificar 0 filas en operación.
4. **Bloque 4 — Ledgers Bitemporales (después de Finanzas y Operación):**
   - Limpiar `ride_financial_events`, `company_financial_events`, `driver_obligation_events` una vez que `rides`, `company_payments`, `company_payment_allocations`, `company_adjustments` y `driver_settlements` ya fueron vaciados (absorbiendo cualquier evento `'DELETE'` emitido por `trg_capture_*` sin deshabilitar triggers).
   - **Checkpoint 4:** Verificar 0 filas en los tres ledgers bitemporales.
5. **Bloque 5 — Empresas, Destinos, Clientes y Motoqueros:**
   - Limpiar en orden: `company_tax_mode_history` -> `company_contracts` -> `company_destinations` -> `company_favorite_drivers` -> `customer_link_tokens` -> `customers` -> `company_users` -> `profile_login_aliases` (si existe) -> `companies` (Branches con `parent_company_id IS NOT NULL` antes que Roots) -> `drivers`.
   - **Checkpoint 5:** Verificar 0 filas en empresas, clientes y motoqueros.
6. **Bloque 6 — Identidades de Prueba (Preservando Superadmin):**
   - Limpiar `user_permissions` excluyendo `profile_id = '744256ef-fea4-42a2-a2cd-59adb84acae3'`.
   - Evaluar `system_backups` según aprobación humana.
   - Limpiar `public.profiles` excluyendo `id = '744256ef-fea4-42a2-a2cd-59adb84acae3'`.
   - Limpiar `auth.users` (y sesiones/tokens residuales de usuarios eliminados) excluyendo `id = '744256ef-fea4-42a2-a2cd-59adb84acae3'`.
   - **Checkpoint 6:** Confirmar `COUNT(*) = 1` en `auth.users` y `public.profiles`, y que ese registro único es `744256ef-fea4-42a2-a2cd-59adb84acae3` (`SUPERADMIN`).

---

## 4. Validaciones Post-Reset (Antes de Reconstruir Dataset)

- **Validación del Superadmin:**
  - `auth.users` y `public.profiles` contienen al Superadmin con UUID `744256ef-fea4-42a2-a2cd-59adb84acae3`, `role = 'SUPERADMIN'`, `must_change_password = false`.
  - **Prueba de login:** Autenticación exitosa de `murichi@gmail.com` en Staging.
- **Validación estructural:**
  - `system_settings` preservado íntegramente.
  - Migraciones, funciones, triggers y políticas RLS intactos.
  - Cero huérfanos en `profiles`, `company_users`, `drivers`.

---

## 5. Reconstitución del Dataset y Pruebas Funcionales (CP2D.1F)

1. **Reconstitución controlada:**
   - Crear usuarios internos (`ADMIN`, `OPERATOR`, `SUPERVISOR`).
   - Crear empresas Root/Branch de prueba, contratos y `CLIENT_USER` + `customers`.
   - Crear motoqueros (`DRIVER`).
2. **Batería de pruebas obligatoria:**
   - **Pruebas de login:** Por cada rol (`SUPERADMIN`, `ADMIN`, `OPERATOR`, `SUPERVISOR`, `CLIENT_USER`, `DRIVER`).
   - **Pruebas RLS:** Verificar aislamiento multi-empresa (`CLIENT_USER` solo ve su empresa/sucursales permitidas) y restricciones por rol.
   - **Pruebas de permisos:** Verificar `user_permissions` y capacidades administrativas.
   - **Pruebas de integridad referencial:** Verificar `0` huérfanos entre `auth.users`, `profiles`, `companies`, `company_users`, `customers`, `drivers`.
   - **Validación de balances:** Verificar balances iniciales en `0.00` en liquidaciones, créditos, pagos y fondos de reserva.

---

## 6. Rollback / Recovery

- Si cualquier checkpoint falla antes de confirmar el cierre:
  1. **Abortar** el bloque en curso (`ROLLBACK` de la transacción activa).
  2. **No continuar** con bloques posteriores ni reconstrucción.
  3. **Restaurar** Staging desde el backup completo verificado previo al inicio de CP2D.1E (usando procedimiento de recuperación aprobado sobre el snapshot previo).
  4. **Validar** integridad del estado restaurado y documentar causa raíz antes de reintentar.

---

## 7. Checklist de Cierre y Registro de Autorización

### Checklist de Cierre
- [ ] Backup previo archivado con SHA-256 registrado.
- [ ] Todos los checkpoints (1 a 6) en `PASS`.
- [ ] Superadmin `744256ef-fea4-42a2-a2cd-59adb84acae3` autenticado con éxito.
- [ ] Dataset reconstruido y pruebas de login, RLS, permisos, integridad y balances en `PASS`.
- [ ] Ventana de mantenimiento cerrada.

### Registro de Ejecución y Cierre CP2D.1E
| Campo | Valor |
|---|---|
| Checkpoint | `CP2D.1E — Reset de Staging` |
| Estado Final | **`COMPLETED — PASS`** |
| Fecha / Hora | `2026-11-30 23:48 – 23:55 (-04:00)` (validación GoTrue `2026-12-01 00:18 -04:00`) |
| Ambiente confirmado | `Supabase STAGING (sfasatzcowqwrtgsbagh) — Production (kttrzfwgccsukwkgogox) intacto` |
| Backup utilizado | `F:\Backups Antigravity\JATapp\CP2D.1E\jatapp_staging_full_pre_reset_20261130.dump` |
| SHA-256 Backup | `2B0CF84C54A4E24CE95866C5F2CCC71D601F6585EB76A426B1C58E0BC6377EE4` (`ISOLATED_RESTORE_VERIFY=PASS`) |
| Resultado Bloques 1–6 | `PASS` (todos los checkpoints en `0` filas; `auth.users=1`, `profiles=1`, `user_permissions=4`, `system_settings=5`) |
| Desviaciones manejadas | Triggers de inmutabilidad en Bloque 1 y `user_permissions` en Bloque 6 deshabilitados/rehabilitados dentro de su misma transacción (`disabled_triggers=0` al cierre). Tablas/columnas ausentes en Staging 58/58 (`ticket_deliveries`, `profile_login_aliases`, `companies.parent_company_id`) manejadas condicionalmente. |
| Validación Superadmin | `744256ef-fea4-42a2-a2cd-59adb84acae3` (`murichi@gmail.com`) preservado; login GoTrue verificado (`status=200`, `session_issued=true`, sin cambiar contraseña). |
| Integridad / Esquema | `rls_policies=88`, `triggers=53`, `disabled_triggers=0`, `migrations=58`, `orphan_profiles=0`. |
