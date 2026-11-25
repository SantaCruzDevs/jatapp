-- ============================================================================
-- MIGRATION: 20261124000001_save_admin_system_settings_atomic.sql
-- PURPOSE:
--   Implementa la RPC atómica save_admin_system_settings_atomic(...) para
--   guardar configuraciones internas (*_CFG:* en public.user_permissions y
--   ALLOW_ADMIN_BACKUP en public.system_settings) usando el JWT autenticado
--   de SUPERADMIN (sin DELETE y sin excepciones generales para service_role).
-- ============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.save_admin_system_settings_atomic(
    p_ticket_format TEXT DEFAULT NULL,
    p_company_portal_enabled BOOLEAN DEFAULT NULL,
    p_pre_settlements_enabled BOOLEAN DEFAULT NULL,
    p_allow_admin_backup BOOLEAN DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_user_id UUID;
    v_user_role VARCHAR;
    v_existing_id UUID;
    v_ticket_format TEXT := 'detailed';
    v_company_portal_enabled BOOLEAN := false;
    v_pre_settlements_enabled BOOLEAN := false;
    v_allow_admin_backup BOOLEAN := false;
    v_perm_key TEXT;
    v_sys_val TEXT;
BEGIN
    -- 1. Validar identidad y rol autoritativo SUPERADMIN (Soporte)
    v_user_id := auth.uid();
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Acceso denegado: Se requiere sesión autenticada de SUPERADMIN.'
            USING ERRCODE = '42501';
    END IF;

    v_user_role := public.get_user_role();
    IF v_user_role IS DISTINCT FROM 'SUPERADMIN' THEN
        RAISE EXCEPTION 'Acceso denegado: Solo SUPERADMIN puede modificar configuraciones internas del sistema (Rol actual: %).', COALESCE(v_user_role, 'NONE')
            USING ERRCODE = '42501';
    END IF;

    -- 2. Validar parámetros de entrada
    IF p_ticket_format IS NOT NULL AND p_ticket_format NOT IN ('detailed', 'simple') THEN
        RAISE EXCEPTION 'Formato de ticket no válido: %. Debe ser detailed o simple.', p_ticket_format
            USING ERRCODE = '22023';
    END IF;

    -- 3. Actualizar o insertar TICKET_CFG:* sin DELETE (preserva ADM-01 y trg_protect_user_permission_revocation)
    IF p_ticket_format IS NOT NULL THEN
        SELECT id INTO v_existing_id
        FROM public.user_permissions
        WHERE permission_key LIKE 'TICKET_CFG:%'
        ORDER BY created_at DESC
        LIMIT 1
        FOR UPDATE;

        IF v_existing_id IS NOT NULL THEN
            UPDATE public.user_permissions
            SET permission_key = 'TICKET_CFG:' || p_ticket_format
            WHERE id = v_existing_id;
        ELSE
            INSERT INTO public.user_permissions (profile_id, permission_key)
            VALUES (v_user_id, 'TICKET_CFG:' || p_ticket_format);
        END IF;
    END IF;

    -- 4. Actualizar o insertar COMPANY_PORTAL_CFG:* sin DELETE
    IF p_company_portal_enabled IS NOT NULL THEN
        v_existing_id := NULL;
        SELECT id INTO v_existing_id
        FROM public.user_permissions
        WHERE permission_key LIKE 'COMPANY_PORTAL_CFG:%'
        ORDER BY created_at DESC
        LIMIT 1
        FOR UPDATE;

        IF v_existing_id IS NOT NULL THEN
            UPDATE public.user_permissions
            SET permission_key = 'COMPANY_PORTAL_CFG:' || p_company_portal_enabled::TEXT
            WHERE id = v_existing_id;
        ELSE
            INSERT INTO public.user_permissions (profile_id, permission_key)
            VALUES (v_user_id, 'COMPANY_PORTAL_CFG:' || p_company_portal_enabled::TEXT);
        END IF;
    END IF;

    -- 5. Actualizar o insertar PRE_SETTLEMENT_CFG:* sin DELETE
    IF p_pre_settlements_enabled IS NOT NULL THEN
        v_existing_id := NULL;
        SELECT id INTO v_existing_id
        FROM public.user_permissions
        WHERE permission_key LIKE 'PRE_SETTLEMENT_CFG:%'
        ORDER BY created_at DESC
        LIMIT 1
        FOR UPDATE;

        IF v_existing_id IS NOT NULL THEN
            UPDATE public.user_permissions
            SET permission_key = 'PRE_SETTLEMENT_CFG:' || p_pre_settlements_enabled::TEXT
            WHERE id = v_existing_id;
        ELSE
            INSERT INTO public.user_permissions (profile_id, permission_key)
            VALUES (v_user_id, 'PRE_SETTLEMENT_CFG:' || p_pre_settlements_enabled::TEXT);
        END IF;
    END IF;

    -- 6. Actualizar o insertar ALLOW_ADMIN_BACKUP en public.system_settings
    IF p_allow_admin_backup IS NOT NULL THEN
        INSERT INTO public.system_settings (key, value, description, updated_at)
        VALUES (
            'ALLOW_ADMIN_BACKUP',
            CASE WHEN p_allow_admin_backup THEN 'true' ELSE 'false' END,
            'Permitir Backup y Exportación a Administradores (Default false)',
            now()
        )
        ON CONFLICT (key) DO UPDATE
        SET value = EXCLUDED.value,
            description = EXCLUDED.description,
            updated_at = now();
    END IF;

    -- 7. Leer estado efectivo resultante para retornar confirmación consistente
    SELECT permission_key INTO v_perm_key
    FROM public.user_permissions
    WHERE permission_key LIKE 'TICKET_CFG:%'
    ORDER BY created_at DESC
    LIMIT 1;
    IF v_perm_key IS NOT NULL AND replace(v_perm_key, 'TICKET_CFG:', '') IN ('simple', 'detailed') THEN
        v_ticket_format := replace(v_perm_key, 'TICKET_CFG:', '');
    END IF;

    v_perm_key := NULL;
    SELECT permission_key INTO v_perm_key
    FROM public.user_permissions
    WHERE permission_key LIKE 'COMPANY_PORTAL_CFG:%'
    ORDER BY created_at DESC
    LIMIT 1;
    IF v_perm_key IS NOT NULL THEN
        v_company_portal_enabled := (replace(v_perm_key, 'COMPANY_PORTAL_CFG:', '') = 'true');
    END IF;

    v_perm_key := NULL;
    SELECT permission_key INTO v_perm_key
    FROM public.user_permissions
    WHERE permission_key LIKE 'PRE_SETTLEMENT_CFG:%'
    ORDER BY created_at DESC
    LIMIT 1;
    IF v_perm_key IS NOT NULL THEN
        v_pre_settlements_enabled := (replace(v_perm_key, 'PRE_SETTLEMENT_CFG:', '') = 'true');
    END IF;

    SELECT value INTO v_sys_val
    FROM public.system_settings
    WHERE key = 'ALLOW_ADMIN_BACKUP';
    IF v_sys_val IS NOT NULL THEN
        v_allow_admin_backup := (v_sys_val = 'true');
    END IF;

    RETURN jsonb_build_object(
        'ticketFormat', v_ticket_format,
        'companyPortalEnabled', v_company_portal_enabled,
        'preSettlementsEnabled', v_pre_settlements_enabled,
        'allowAdminBackup', v_allow_admin_backup
    );
END;
$$;

REVOKE ALL ON FUNCTION public.save_admin_system_settings_atomic(TEXT, BOOLEAN, BOOLEAN, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_admin_system_settings_atomic(TEXT, BOOLEAN, BOOLEAN, BOOLEAN) TO authenticated;

COMMIT;
