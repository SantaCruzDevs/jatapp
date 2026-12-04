# RBAC_QA_FIXTURE_DESIGN.md — Diseño de Fixtures Sintéticos para QA Funcional RBAC (`JATapp`)

**Fecha:** 2026-12-03  
**Rama:** `staging` (`HEAD dc8d21e915e90b7c344f7f41cc21cf98e85d3186`)  
**Estado:** **DISEÑO PENDIENTE DE AUTORIZACIÓN HUMANA** — No se han creado usuarios, ejecutado SQL ni modificado datos en Staging.  
**Entorno único permitido:** Supabase Staging (`sfasatzcowqwrtgsbagh`) | **Production prohibida:** `kttrzfwgccsukwkgogox`.

---

## 1. Modelo Actual Inspeccionado (Auth, Perfiles, Relaciones y Permisos)

1. **Auth ↔ Perfiles:** `auth.users` dispara `handle_new_user()` creando `public.profiles(id, full_name, phone, role, must_change_password, is_active, token_valid_after, deactivated_*, reactivated_*)`.
2. **Motoqueros (`DRIVER`):** requieren fila en `public.drivers` (`profile_id`, `movil_number` único entre activos `status != 'baja'`, `vehicle_type`, `vehicle_plate`, `zone`, `status`).
3. **Empresas / Portal (`CLIENT_USER`):** se vinculan mediante `public.company_users (company_id, profile_id)` a `public.companies`.
4. **Permisos granulares (`SUPERVISOR`):** `public.user_permissions (profile_id, permission_key)` (clave en catálogo ausente → denegada salvo activación por `ADMIN`/`SUPERADMIN`; clave fuera de catálogo → permitida salvo prohibición estructural).
5. **Auditoría (`user_lifecycle_audit_log`):** referencias `target_profile_id` y `actor_profile_id` con **`ON DELETE RESTRICT`** sobre `public.profiles(id)`. Además, `service_role` solo tiene `GRANT SELECT, INSERT` (no `DELETE`) sobre `user_lifecycle_audit_log`.
6. **Triggers de seguridad en `profiles`:** `enforce_profile_update_security()` bloquea asignar `SUPERADMIN` fuera de `service_role`/`postgres`; `protect_profile_security_columns()` exige `service_role` o `postgres` para tocar `is_active`, `token_valid_after`, `must_change_password`, `deactivated_*`, `reactivated_*`.

---

## 2. Cuentas Sintéticas Propuestas (Prefijo/Dominio Aislado `@qa-fixture.motojat.local`)

> Todas las contraseñas se generan aleatoriamente en ejecución y se almacenan únicamente en un manifiesto local temporal fuera de Git (`scratch/qa_fixtures_manifest.json`), nunca en el repositorio ni en logs.

| Alias / Email Sintético | Rol | Datos Auxiliares Requeridos | Uso Principal |
|---|---|---|---|
| `qa.superadmin@qa-fixture.motojat.local` | `SUPERADMIN` | `profiles` (`is_active=true`, `must_change_password=false`) | Pruebas Fase 1 (`SUPERADMIN`) + verificación de inmutabilidad propia. |
| `qa.admin@qa-fixture.motojat.local` | `ADMIN` | `profiles` (`is_active=true`) | Pruebas Fase 1 (`ADMIN`): gestión de subordinados, bloqueo de crear `ADMIN`/`SUPERADMIN` y `*_CFG:*`. |
| `qa.supervisor@qa-fixture.motojat.local` | `SUPERVISOR` | `profiles` (`is_active=true`) + pruebas opcionales en `user_permissions` | Pruebas Fase 2 (`SUPERVISOR`): alcance global operativo, gestión de subordinados, bloqueo de `ADMIN`/`SUPERADMIN`. |
| `qa.operator@qa-fixture.motojat.local` | `OPERATOR` | `profiles` (`is_active=true`) | Pruebas Fase 3 (`OPERATOR`): operaciones, `get_driver_display_names()`, bloqueo en `/admin/users` y perfiles ajenos. |
| `qa.driver@qa-fixture.motojat.local` | `DRIVER` | `profiles` + `public.drivers` (`movil_number=9901`, `vehicle_plate='QA-9901'`, `zone='QA-ZONA'`, `status='available'`) | Pruebas Fase 3 (`DRIVER`): `/driver`, bloqueo en `/admin/*` y `/operations`, aislamiento de liquidaciones/viajes. |
| `qa.client@qa-fixture.motojat.local` | `CLIENT_USER` | `profiles` + `public.companies` (`business_name='QA Fixture Corp Staging'`, `nit='999900001'`, `status='active'`) + `public.company_users` | Pruebas Fase 3 (`CLIENT_USER`): `/company/*`, solicitud en empresa sintética, aislamiento total frente a empresas reales (`Farmacorp`, `Baneco`, `Bellcos`). |
| `qa.subordinate@qa-fixture.motojat.local` | `OPERATOR` *(sacrificable)* | `profiles` (`is_active=true`) | Fixture dedicado para pruebas de mutación (`edit_profile`, `reset_password`, `deactivate`, `reactivate`, `change_role` a `DRIVER`/`CLIENT_USER`). |

*(Nota: se conserva intacta la cuenta existente `probe.auth.staging@motojat.local` usada por la investigación del Custom Access Token Hook).*

---

## 3. Datos Auxiliares Necesarios

1. **Empresa sintética aislada (`public.companies`):** `QA Fixture Corp Staging` (`nit = '999900001'`, `uses_ticket_contract = false`, `status = 'active'`) + enlace `public.company_users` para `qa.client`.
2. **Ficha de motoquero sintética (`public.drivers`):** `movil_number = 9901` (rango reservado `>= 9900` sin colisión con flota real), `vehicle_type = 'Moto'`, `vehicle_plate = 'QA-9901'`, `zone = 'QA-ZONA'`.
3. **Permiso granular temporal (opcional en `public.user_permissions`):** sobre `qa.supervisor` para validar activación/desactivación por `qa.admin` (`RBAC-21`/`22` en vivo).

---

## 4. Cobertura de Pruebas Habilitada por Cuenta

- **`qa.superadmin`:** `RBAC-QA-01` (Dashboard, visibilidad de los 6 roles, módulos `/admin/settings`, `/admin/backups`, creación/gestión y regla anti-auto-degradación).
- **`qa.admin`:** `RBAC-QA-02` (visibilidad limitada a `SUPERVISOR`..`CLIENT_USER`, creación permitida, rechazo `403` al intentar crear `ADMIN`/`SUPERADMIN` o tocar `*_CFG:*`).
- **`qa.supervisor` + `qa.subordinate`:** `RBAC-QA-03` (alcance global sobre `OPERATOR`/`DRIVER`/`CLIENT_USER`, `deactivate`/`reactivate`/`reset_password` con verificación de `audit_seq` y `token_valid_after`, bloqueo `403` sobre `ADMIN`/`SUPERADMIN`).
- **`qa.operator`:** `RBAC-QA-04` (acceso a `/operations`, consumo de `get_driver_display_names()`, denegación en `/admin/users` y RLS `profiles` propio).
- **`qa.driver`:** `RBAC-QA-05` (acceso a `/driver`, denegación en `/admin/*`, `/operations`, y RLS de `drivers`/`driver_settlements` propios).
- **`qa.client`:** validación ampliada de `/company/rides` y `/api/company/rides` contra su empresa sintética, confirmando `0` acceso a empresas reales.

---

## 5. Procedimiento Reproducible de Creación y Limpieza

### A. Aislamiento Exclusivo en Staging (Guardas Obligatorias)
- Todo script de provisión y limpieza exige `.env.staging`, verifica `url === 'https://sfasatzcowqwrtgsbagh.supabase.co'` y `dbUrl.includes('sfasatzcowqwrtgsbagh')`, y aborta inmediatamente si aparece `kttrzfwgccsukwkgogox`.
- Filtra estrictamente cualquier modificación/eliminación por el conjunto explícito de UUIDs registrados en `qa_fixtures_manifest.json` y sufijo de email `@qa-fixture.motojat.local`. **Prohibido** usar filtros amplios o tocar correos fuera de ese dominio.

### B. Provisión Reproducible (Privilegios Requeridos)
1. **Pre-snapshot de conteos reales:** capturar `count(*)` de `auth.users`, `profiles`, `drivers`, `companies`, `company_users`, `user_permissions` y `user_lifecycle_audit_log` (excluyendo `@qa-fixture.motojat.local`) antes de crear nada.
2. **Creación Auth + `profiles` (requiere `service_role`):** `auth.admin.createUser()` con `email_confirm: true` para los 7 usuarios + `upsert` en `public.profiles` con su `role` exacto (`SUPERADMIN` requiere `service_role` por `enforce_profile_update_security()`).
3. **Auxiliares (requiere `service_role`):** insertar `QA Fixture Corp Staging` + `company_users` (`qa.client`), e insertar `drivers` `movil_number = 9901` (`qa.driver`).
4. Guardar todos los UUIDs creados (`user_ids`, `company_id`, `driver_id`) en `qa_fixtures_manifest.json`.

### C. Limpieza Reproducible y Privilegios Especiales
Dado que `user_lifecycle_audit_log` tiene `ON DELETE RESTRICT` y `service_role` no posee `DELETE` sobre esa tabla, existen dos modos autorizados:
- **Modo 1 — Limpieza completa (requiere rol `postgres` vía `psql` en Staging, estrictamente por UUIDs del manifiesto):**
  1. `DELETE FROM public.user_lifecycle_audit_log WHERE target_profile_id = ANY(:fixture_user_ids) OR actor_profile_id = ANY(:fixture_user_ids);`
  2. `DELETE FROM public.user_permissions WHERE profile_id = ANY(:fixture_user_ids);`
  3. `DELETE FROM public.company_users WHERE profile_id = ANY(:fixture_user_ids) OR company_id = :fixture_company_id;`
  4. `DELETE FROM public.drivers WHERE id = :fixture_driver_id AND profile_id = ANY(:fixture_user_ids);`
  5. `DELETE FROM public.companies WHERE id = :fixture_company_id AND nit = '999900001';`
  6. `auth.admin.deleteUser(uid)` para cada UUID del manifiesto (hace cascada sobre `profiles`).
- **Modo 2 — Desactivación segura sin borrar auditoría (solo `service_role`):** `ban_duration: '876000h'` + `is_active = false` + `token_valid_after = now()` sobre los 7 fixtures (mantiene la trazabilidad en `user_lifecycle_audit_log`).

---

## 6. Verificación de Limpieza Sin Impacto en Datos Preexistentes

1. Comparar el snapshot post-limpieza contra el pre-snapshot:
   - `count(*)` de `auth.users`, `profiles`, `drivers`, `companies`, `company_users`, `user_permissions` y `user_lifecycle_audit_log` (excluyendo `@qa-fixture.motojat.local`) debe ser **idéntico** al pre-snapshot.
   - `0` usuarios con dominio `@qa-fixture.motojat.local` en `auth.users`.
   - `0` empresas con `nit = '999900001'` o motoqueros con `movil_number = 9901`.
   - Confirmar que `probe.auth.staging@motojat.local` y los objetos `_tmp_*` de investigación permanecen intactos.

---

## 7. `BRAIN_CHECKPOINT` (7 Preguntas)

1. **¿Qué queríamos probar?** Cómo habilitar QA funcional completo de los 6 roles RBAC en Staging sin tocar ni arriesgar cuentas reales ni violar restricciones `ON DELETE RESTRICT`.
2. **¿Qué creíamos inicialmente?** Que bastaba con crear 6 usuarios en `auth.users` y luego borrarlos con `auth.admin.deleteUser()`.
3. **¿Qué hicimos?** Inspeccionamos el esquema real (`profiles`, `drivers`, `companies`, `company_users`, `user_permissions`, `user_lifecycle_audit_log` y triggers) y diseñamos 7 cuentas sintéticas aisladas (`@qa-fixture.motojat.local`) con sus datos auxiliares y protocolo de limpieza.
4. **¿Qué evidencia obtuvimos?** `DRIVER` exige `public.drivers` (`movil_number` único activo), `CLIENT_USER` requiere empresa + `company_users` para probar el portal, `SUPERADMIN` exige `service_role`, y `user_lifecycle_audit_log` bloquea `deleteUser()` por `ON DELETE RESTRICT` sin permiso `DELETE` para `service_role`.
5. **¿Qué descubrimos?** La limpieza completa exige orden estricto de FKs y privilegio `postgres` para purgar únicamente los registros de auditoría de los UUIDs del manifiesto (o desactivación reversible vía `service_role`), además de pre/post-snapshots para demostrar cero impacto en datos reales.
6. **¿Qué decisiones quedaron establecidas y cuáles siguen pendientes?** Diseño documentado y aislado exclusivamente a Staging; queda **PENDIENTE** la autorización humana para materializar las 7 cuentas fixture en Staging y ejecutar las pruebas RBAC desbloqueadas.
7. **¿Qué queda por hacer?** Esperar autorización humana para ejecutar la provisión en Staging (`sfasatzcowqwrtgsbagh`), correr `RBAC-QA-01..05` + `qa.client` en vivo, y ejecutar/verificar la limpieza.
