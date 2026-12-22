# `STAGING_CATALOG_VERIFICATION_PACKAGE_FINAL.md`
## Paquete Final de Verificación de Catálogo en Supabase Staging (`READ-ONLY`)

---

## Resumen de Correcciones Aplicadas (Respecto a `REVISED`)

1. **`V3-03`, `V3-04` y `V4-02`:** Eliminadas todas las llamadas a `has_table_privilege('public', ...)`, `has_column_privilege('public', ...)` y `has_function_privilege('public', ...)`.
2. **Inspección de `PUBLIC` (OID `0`):** Mantenida exclusivamente mediante `aclexplode()` en `V3-01`, `V3-02` y la columna `explicit_acl` de `V4-02` (`COALESCE(r.rolname, 'PUBLIC')`).
3. **Privilegios efectivos:** Evaluados únicamente sobre roles reales (`anon`, `authenticated`, `service_role`), documentando expresamente que sus resultados ya incorporan los privilegios heredados de `PUBLIC`.
4. **`V3-05` (Membresías):** Aclarado que `pg_auth_members` muestra únicamente **membresías directas** y no representa por sí sola la herencia transitiva completa.
5. **`V4-02` (`proconfig` / `search_path`):** Aclarado que la ausencia de `search_path` en `proconfig` no demuestra por sí sola una vulnerabilidad; su evaluación requiere inspeccionar el cuerpo real (`V4-03`, `pg_get_functiondef`) y las referencias a objetos.
6. **Matriz de Cobertura:** Separadas explícitamente las columnas **Resultado Esperado (Hipótesis Local)** y **Resultado Efectivamente Verificado en Staging** (todas en `PENDIENTE DE EJECUCIÓN`).

> **Confirmación expresa:** **NO se ejecutó ninguna consulta SQL, NO se estableció conexión con Supabase Staging ni Producción, NO se modificó código ni documentación del repositorio y NO se sobrescribieron versiones anteriores.**

---

## 1. Paquete SQL Consolidado Final (Exclusivamente `SELECT`)

### Bloque 0 — Migraciones Completas e Inventario de Tablas
```sql
-- [V0-01A] Resumen completo de migraciones (total, primera, última y contraste contra baseline 77)
SELECT COUNT(*) AS total_migrations,
       MIN(version) AS first_version,
       MAX(version) AS last_version,
       (SELECT name FROM supabase_migrations.schema_migrations ORDER BY version DESC LIMIT 1) AS last_migration_name,
       (COUNT(*) = 77 AND MAX(version) = '20261214000004') AS matches_expected_baseline_77
FROM supabase_migrations.schema_migrations;

-- [V0-01B] Detalle de las últimas 10 migraciones aplicadas
SELECT version, name
FROM supabase_migrations.schema_migrations
ORDER BY version DESC
LIMIT 10;

-- [V0-02] Inventario de tablas relevantes en public y storage (incluyendo posibles tablas de onboarding)
SELECT schemaname, tablename, tableowner, rowsecurity
FROM pg_tables
WHERE (schemaname = 'public' AND (
        tablename IN (
          'profiles', 'drivers', 'rides', 'ride_timeline',
          'driver_settlements', 'driver_settlement_items', 'driver_obligation_events',
          'user_lifecycle_audit_log', 'user_permissions', 'auth_login_rate_limits',
          'corporate_tickets', 'companies', 'customers', 'company_contracts'
        )
        OR tablename ILIKE '%onboard%'
        OR tablename ILIKE '%driver_request%'
      ))
   OR (schemaname = 'storage' AND tablename IN ('buckets', 'objects'))
ORDER BY schemaname, tablename;
```

### Bloque 1 — Esquema, Índices y Restricciones (`profiles`, `drivers`, `ride_timeline`)
```sql
-- [V1-01] Estructura de columnas (nullability, tipos y defaults)
SELECT table_name, ordinal_position, column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name IN ('profiles', 'drivers', 'ride_timeline')
ORDER BY table_name, ordinal_position;

-- [V1-02] Constraints (PK, FK, UNIQUE, CHECK)
SELECT c.relname AS table_name,
       con.conname AS constraint_name,
       con.contype::text AS constraint_type,
       pg_get_constraintdef(con.oid, true) AS definition
FROM pg_constraint con
JOIN pg_class c ON c.oid = con.conrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN ('profiles', 'drivers', 'ride_timeline')
ORDER BY c.relname, con.contype, con.conname;

-- [V1-03] Índices (incluyendo índices únicos parciales sobre movil_number / profile_id)
SELECT tablename, indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND tablename IN ('profiles', 'drivers', 'ride_timeline')
ORDER BY tablename, indexname;
```

### Bloque 2 — RLS y Políticas Separadas: Tablas de Negocio (`public`) vs Storage (`storage`)
```sql
-- [V2-01A] RLS, FORCE RLS y REPLICA IDENTITY en tablas de negocio (public)
SELECT c.relname AS table_name,
       c.relrowsecurity AS rls_enabled,
       c.relforcerowsecurity AS force_rls,
       c.relreplident::text AS replica_identity
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN (
    'profiles', 'drivers', 'rides', 'ride_timeline',
    'driver_settlements', 'driver_settlement_items', 'driver_obligation_events',
    'user_lifecycle_audit_log', 'user_permissions', 'auth_login_rate_limits',
    'corporate_tickets', 'companies', 'customers', 'company_contracts'
  )
ORDER BY c.relname;

-- [V2-02A] Políticas RLS de tablas de negocio (public)
SELECT tablename, policyname, permissive, roles::text AS roles, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN (
    'profiles', 'drivers', 'rides', 'ride_timeline',
    'driver_settlements', 'driver_settlement_items', 'driver_obligation_events',
    'user_lifecycle_audit_log', 'user_permissions', 'auth_login_rate_limits',
    'corporate_tickets', 'companies', 'customers', 'company_contracts'
  )
ORDER BY tablename, cmd, policyname;

-- [V2-01B] Estado RLS en tablas de Supabase Storage (storage.buckets, storage.objects)
SELECT c.relname AS table_name,
       c.relrowsecurity AS rls_enabled,
       c.relforcerowsecurity AS force_rls
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'storage'
  AND c.relname IN ('buckets', 'objects')
ORDER BY c.relname;

-- [V2-02B] Políticas RLS específicas de storage.objects y storage.buckets (separadas por cmd y bucket)
SELECT tablename, policyname, permissive, roles::text AS roles, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'storage'
  AND tablename IN ('buckets', 'objects')
ORDER BY tablename, cmd, policyname;
```

### Bloque 3 — ACL Explícitas (`PUBLIC` OID `0`) y Privilegios Efectivos (`anon`, `authenticated`, `service_role`)
```sql
-- [V3-01] ACL explícitas a nivel de tabla (identifica privilegios concedidos a PUBLIC con grantee OID 0)
SELECT c.relname AS table_name,
       COALESCE(r.rolname, 'PUBLIC') AS grantee,
       a.privilege_type,
       a.is_grantable
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) a
LEFT JOIN pg_roles r ON r.oid = a.grantee
WHERE n.nspname = 'public'
  AND c.relname IN (
    'profiles', 'drivers', 'rides', 'ride_timeline',
    'driver_settlements', 'driver_settlement_items', 'driver_obligation_events',
    'user_lifecycle_audit_log', 'user_permissions'
  )
  AND COALESCE(r.rolname, 'PUBLIC') IN ('PUBLIC', 'anon', 'authenticated', 'service_role')
ORDER BY c.relname, grantee, a.privilege_type;

-- [V3-02] ACL explícitas a nivel de columna (identifica grants columnares directos, incluyendo PUBLIC OID 0)
SELECT c.relname AS table_name,
       att.attname AS column_name,
       COALESCE(r.rolname, 'PUBLIC') AS grantee,
       a.privilege_type
FROM pg_attribute att
JOIN pg_class c ON c.oid = att.attrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
CROSS JOIN LATERAL aclexplode(att.attacl) a
LEFT JOIN pg_roles r ON r.oid = a.grantee
WHERE n.nspname = 'public'
  AND c.relname IN ('profiles', 'drivers', 'ride_timeline')
  AND att.attnum > 0
  AND NOT att.attisdropped
  AND att.attacl IS NOT NULL
ORDER BY c.relname, att.attname, grantee, a.privilege_type;

-- [V3-03] Privilegios efectivos de tabla para roles reales (nota: anon, authenticated y service_role ya incluyen privilegios heredados de PUBLIC)
SELECT c.relname AS table_name,
       r.role_name,
       has_table_privilege(r.role_name, c.oid, 'SELECT')     AS can_select,
       has_table_privilege(r.role_name, c.oid, 'INSERT')     AS can_insert,
       has_table_privilege(r.role_name, c.oid, 'UPDATE')     AS can_update,
       has_table_privilege(r.role_name, c.oid, 'DELETE')     AS can_delete,
       has_table_privilege(r.role_name, c.oid, 'REFERENCES') AS can_references,
       has_table_privilege(r.role_name, c.oid, 'TRIGGER')    AS can_trigger
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
CROSS JOIN (VALUES ('anon'), ('authenticated'), ('service_role')) AS r(role_name)
WHERE n.nspname = 'public'
  AND c.relname IN (
    'profiles', 'drivers', 'rides', 'ride_timeline',
    'driver_settlements', 'driver_settlement_items', 'driver_obligation_events',
    'user_lifecycle_audit_log', 'user_permissions'
  )
ORDER BY c.relname, r.role_name;

-- [V3-04] Privilegios efectivos por columna para roles reales (nota: anon, authenticated y service_role ya incluyen privilegios heredados de PUBLIC y grants de tabla)
SELECT c.relname AS table_name,
       att.attname AS column_name,
       r.role_name,
       has_column_privilege(r.role_name, c.oid, att.attnum, 'SELECT')     AS can_select,
       has_column_privilege(r.role_name, c.oid, att.attnum, 'INSERT')     AS can_insert,
       has_column_privilege(r.role_name, c.oid, att.attnum, 'UPDATE')     AS can_update,
       has_column_privilege(r.role_name, c.oid, att.attnum, 'REFERENCES') AS can_references
FROM pg_attribute att
JOIN pg_class c ON c.oid = att.attrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
CROSS JOIN (VALUES ('anon'), ('authenticated'), ('service_role')) AS r(role_name)
WHERE n.nspname = 'public'
  AND c.relname IN ('profiles', 'drivers', 'ride_timeline')
  AND att.attnum > 0
  AND NOT att.attisdropped
ORDER BY c.relname, att.attnum, r.role_name;

-- [V3-05] Membresías DIRECTAS de roles (nota: muestra únicamente relaciones directas en pg_auth_members; no representa toda la herencia transitiva)
SELECT role_r.rolname AS role_name,
       member_r.rolname AS direct_member_name,
       am.admin_option
FROM pg_auth_members am
JOIN pg_roles role_r ON role_r.oid = am.roleid
JOIN pg_roles member_r ON member_r.oid = am.member
WHERE role_r.rolname IN ('anon', 'authenticated', 'service_role', 'authenticator', 'postgres')
   OR member_r.rolname IN ('anon', 'authenticated', 'service_role', 'authenticator')
ORDER BY role_r.rolname, member_r.rolname;
```

### Bloque 4 — Triggers y Funciones `SECURITY DEFINER`
```sql
-- [V4-01] Triggers activos en profiles, drivers, rides y ride_timeline
SELECT c.relname AS table_name,
       t.tgname AS trigger_name,
       t.tgenabled::text AS enabled_mode,
       p.proname AS trigger_function,
       p.prosecdef AS fn_security_definer,
       pg_get_triggerdef(t.oid, true) AS trigger_def
FROM pg_trigger t
JOIN pg_class c ON c.oid = t.tgrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_proc p ON p.oid = t.tgfoid
WHERE n.nspname = 'public'
  AND c.relname IN ('profiles', 'drivers', 'rides', 'ride_timeline')
  AND NOT t.tgisinternal
ORDER BY c.relname, t.tgname;

-- [V4-02] Funciones críticas: firma exacta, owner, SECURITY DEFINER, proconfig, ACL explícita (incluyendo PUBLIC OID 0) y EXECUTE efectivo
-- Nota 1: anon, authenticated y service_role en has_function_privilege ya incluyen privilegios heredados de PUBLIC.
-- Nota 2: proconfig sin search_path explícito NO demuestra por sí solo una vulnerabilidad; requiere inspeccionar el cuerpo en V4-03.
SELECT p.proname,
       pg_get_function_identity_arguments(p.oid) AS signature_args,
       pg_get_userbyid(p.proowner) AS owner,
       p.prosecdef AS security_definer,
       p.proconfig AS config_vars,
       COALESCE(
         (SELECT string_agg(
                   COALESCE(r.rolname, 'PUBLIC') || ':' || a.privilege_type,
                   ', ' ORDER BY COALESCE(r.rolname, 'PUBLIC'), a.privilege_type)
          FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
          LEFT JOIN pg_roles r ON r.oid = a.grantee),
         'NO_ACL_ENTRIES_RETURNED'
       ) AS catalog_acl_effective_defaults,
       has_function_privilege('anon',          p.oid, 'EXECUTE') AS exec_anon,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') AS exec_authenticated,
       has_function_privilege('service_role',  p.oid, 'EXECUTE') AS exec_service_role
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN (
    'is_active_account', 'get_user_role', 'has_permission',
    'protect_profile_security_columns', 'enforce_profile_update_security',
    'apply_user_lifecycle_mutation', 'assign_next_movil_number_trigger', 'reactivate_driver',
    'set_driver_availability_atomic', 'assign_ride_driver_atomic',
    'update_ride_status_atomic', 'request_ride_surcharge_atomic',
    'sync_offline_ride_atomic', 'create_driver_settlement_atomic',
    'resolve_effective_company_contract', '_resolve_effective_company_contract_internal',
    'check_login_rate_limit_atomic', 'record_login_failure_atomic', 'clear_login_failure_atomic',
    'get_driver_cash_summary'
  )
ORDER BY p.proname, signature_args;

-- [V4-03] Definición SQL activa (cuerpo completo para evaluar referencias a objetos cuando falte search_path y reglas de negocio)
SELECT p.proname,
       pg_get_function_identity_arguments(p.oid) AS signature_args,
       pg_get_functiondef(p.oid) AS function_def
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN (
    'is_active_account',
    'protect_profile_security_columns',
    'enforce_profile_update_security',
    'apply_user_lifecycle_mutation',
    'assign_next_movil_number_trigger',
    'reactivate_driver',
    'set_driver_availability_atomic',
    'assign_ride_driver_atomic',
    'update_ride_status_atomic',
    'request_ride_surcharge_atomic',
    'create_driver_settlement_atomic',
    'get_driver_cash_summary'
  )
ORDER BY p.proname, signature_args;

-- [V4-04] Presencia / ausencia de funciones esperadas
SELECT req.proname,
       COUNT(p.oid) AS overload_count,
       CASE WHEN COUNT(p.oid) > 0 THEN 'PRESENT' ELSE 'MISSING_IN_CATALOG' END AS catalog_status
FROM (
  VALUES
    ('is_active_account'),
    ('protect_profile_security_columns'),
    ('enforce_profile_update_security'),
    ('apply_user_lifecycle_mutation'),
    ('assign_next_movil_number_trigger'),
    ('reactivate_driver'),
    ('set_driver_availability_atomic'),
    ('assign_ride_driver_atomic'),
    ('update_ride_status_atomic'),
    ('request_ride_surcharge_atomic'),
    ('create_driver_settlement_atomic'),
    ('get_driver_cash_summary')
) AS req(proname)
LEFT JOIN pg_proc p ON p.proname = req.proname
  AND p.pronamespace = 'public'::regnamespace
GROUP BY req.proname
ORDER BY req.proname;
```

### Bloque 5 — Configuración de Storage Buckets, RBAC y Realtime
```sql
-- [V5-01] Configuración completa de storage.buckets
SELECT id, name, public, file_size_limit, allowed_mime_types, avif_autodetection, created_at, updated_at
FROM storage.buckets
ORDER BY name;

-- [V5-02] Claves RBAC granulares registradas en public.user_permissions
SELECT permission_key, COUNT(*) AS total_grants
FROM public.user_permissions
GROUP BY permission_key
ORDER BY permission_key;

-- [V5-03] Publicación Supabase Realtime
SELECT pubname, schemaname, tablename
FROM pg_publication_tables
WHERE pubname = 'supabase_realtime'
ORDER BY schemaname, tablename;
```

---

## 2. Matriz de Cobertura (Esperado vs Efectivamente Verificado)

| ID | Objetivo | Catálogo Consultado | Resultado Esperado *(Hipótesis Local)* | Resultado Efectivamente Verificado en Staging | Hallazgo Local Relacionado | Riesgo que Detecta | Limitaciones | Clasificación |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `V0-01A/B` | Conteo total, rango y últimas migraciones | `supabase_migrations.schema_migrations` | `77` migraciones hasta `20261214000004` | **PENDIENTE DE EJECUCIÓN** | Baseline `20261214000004` | Drift entre repo y Staging | No garantiza integridad de migraciones editadas post-reparación | **VERIFICABLE MEDIANTE SQL** |
| `V0-02` | Inventario de tablas | `pg_tables` | `user_lifecycle_audit_log`, `auth_login_rate_limits` presentes; `0` tablas onboarding | **PENDIENTE DE EJECUCIÓN** | Onboarding §8 | Tablas faltantes o fuera de git | Solo existencia nominal | **VERIFICABLE MEDIANTE SQL** |
| `V1-01..03` | Esquema, constraints e índices (`drivers.profile_id`, `movil_number`) | `information_schema.columns`, `pg_constraint`, `pg_indexes` | Sin `profiles.email`; `drivers.profile_id` nullable sin `UNIQUE`; `idx_drivers_active_movil_unique` | **PENDIENTE DE EJECUCIÓN** | `H-B01`, Onboarding §1 y §5 | Duplicidad de `profile_id` o falta de unicidad parcial en `movil_number` | No audita datos históricos existentes | **VERIFICABLE MEDIANTE SQL** |
| `V2-01A/02A` | RLS, `REPLICA IDENTITY` y políticas de negocio (`public`) | `pg_class`, `pg_policies` | `rls_enabled = true`; `ride_timeline_insert_policy` permisiva; `drivers_insert_policy` sin `SUPERVISOR` | **PENDIENTE DE EJECUCIÓN** | `H-C02`, `H-E01`, Onboarding §4 | Exposición de datos o aislamiento incompleto | Expresiones RLS requieren lectura humana | **VERIFICABLE MEDIANTE SQL** |
| `V2-01B/02B` & `V5-01` | Separación Storage: RLS `storage.objects` y `storage.buckets` | `pg_class`, `pg_policies` (`storage`), `storage.buckets` | `avatars` (`public=true`), `company-contracts`/`system-backups` (`public=false`) | **PENDIENTE DE EJECUCIÓN** | Onboarding §6 | Reutilización indebida de bucket público | Un bucket privado sin políticas deniega por defecto a `anon`/`authenticated`; CDN público requiere prueba HTTP | **VERIFICABLE PARCIALMENTE** |
| `V3-01..05` | ACL explícitas (`PUBLIC` OID `0`), privilegios efectivos y membresías directas | `pg_class.relacl`, `pg_attribute.attacl`, `has_*_privilege()`, `pg_auth_members` | `ride_timeline` `INSERT` abierto a `authenticated`; sin grants columnares en `profiles` | **PENDIENTE DE EJECUCIÓN** | `H-B03`, `H-C02` | Permisos vía `PUBLIC` o ausencia de `REVOKE` | `V3-05` solo muestra membresías directas (no transitividad completa); `V3-04` incluye herencia de tabla | **VERIFICABLE MEDIANTE SQL** |
| `V4-01` | Triggers activos | `pg_trigger`, `pg_proc` | 3 triggers en `profiles` (`O`), `trg_drivers_assign_movil` (`O`), 0 en `ride_timeline` | **PENDIENTE DE EJECUCIÓN** | `H-B02`, Onboarding §5 | Triggers deshabilitados (`D`), duplicados o sobrescritura de `movil_number` | No prueba ejecución en runtime | **VERIFICABLE MEDIANTE SQL** |
| `V4-02..04` | RPCs `SECURITY DEFINER`, `proconfig`, ACL del catálogo, `EXECUTE` y presencia | `pg_proc`, `acldefault`, `has_function_privilege(..., p.oid, ...)` | `0` filas `get_driver_cash_summary` (`MISSING_IN_CATALOG`); `is_active_account()` ausente en 3 RPCs | **PENDIENTE DE EJECUCIÓN** | `H-D01`, `H-F01`, Onboarding §5 | Grants efectivos no previstos, sobrecargas inseguras | `proconfig` sin `search_path` no prueba vulnerabilidad sin revisar `V4-03` | **VERIFICABLE MEDIANTE SQL** |
| `V5-02/03` | Claves `user_permissions` y `supabase_realtime` | `user_permissions`, `pg_publication_tables` | Claves vigentes; `rides` en `supabase_realtime` | **PENDIENTE DE EJECUCIÓN** | Onboarding §4, Core §11 | Falta de publicación Realtime | Entrega real depende de `REPLICA IDENTITY`, RLS y JWT | **VERIFICABLE PARCIALMENTE** |
| — | Contratos Next.js (`D-055`, BFF, FCM env, magic bytes) | N/A | N/A | **NO VERIFICABLE MEDIANTE SQL** | `H-A01..04`, Onboarding §6 | Ausencia de `Bearer`, JSON tokens, validación binaria o FCM | Fuera del catálogo PostgreSQL | **NO VERIFICABLE MEDIANTE SQL** |
