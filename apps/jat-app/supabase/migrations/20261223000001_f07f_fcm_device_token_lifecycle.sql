-- ==============================================================================
-- MIGRATION: 20261223000001_f07f_fcm_device_token_lifecycle.sql
-- PURPOSE (FASE 07F — FCM DEVICE TOKEN LIFECYCLE HARDENING):
--   1. Separar identidad de instalación (installation_id) y motivo de revocación
--      en public.user_device_tokens sin debilitar el índice UNIQUE(fcm_token).
--   2. Endurecer register_device_token_atomic:
--      - Preserva anti-hijacking (42501) cuando otro DRIVER activo y vigente
--        posee el token y p_takeover IS NOT TRUE.
--      - Permite reclamar tokens huérfanos/obsoletos (propietario inactivo,
--        no-DRIVER, sin conductor operativo o con sesión revocada posterior
--        a last_seen_at).
--      - Soporta rotación automática de token en la misma (profile_id, installation_id).
--      - Soporta cambio explícito de cuenta (p_takeover = TRUE con p_installation_id).
--   3. Extender deactivate_device_token_atomic con p_installation_id opcional
--      y auditoría de revocación (revoked_at, revocation_reason).
-- ==============================================================================

BEGIN;

ALTER TABLE public.user_device_tokens
    ADD COLUMN IF NOT EXISTS installation_id TEXT,
    ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS revocation_reason TEXT;

CREATE INDEX IF NOT EXISTS idx_user_device_tokens_profile_install_active
    ON public.user_device_tokens (profile_id, installation_id)
    WHERE is_active = TRUE AND installation_id IS NOT NULL;

DROP FUNCTION IF EXISTS public.register_device_token_atomic(TEXT, TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.register_device_token_atomic(
    p_fcm_token TEXT,
    p_platform TEXT DEFAULT 'android',
    p_device_id TEXT DEFAULT NULL,
    p_installation_id TEXT DEFAULT NULL,
    p_takeover BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_user_id UUID;
    v_role TEXT;
    v_has_driver BOOLEAN := FALSE;
    v_existing_profile_id UUID;
    v_existing_active BOOLEAN;
    v_existing_last_seen TIMESTAMPTZ;
    v_owner_is_valid BOOLEAN := FALSE;
    v_token TEXT;
    v_platform TEXT;
    v_device_id TEXT;
    v_installation_id TEXT;
    v_row_id UUID;
    v_rotated_count INT := 0;
    v_reclaimed_stale BOOLEAN := FALSE;
    v_explicit_takeover BOOLEAN := FALSE;
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL OR auth.role() = 'service_role' THEN
        RAISE EXCEPTION 'Permiso denegado: autenticación de usuario requerida.'
            USING ERRCODE = '42501';
    END IF;

    IF public.is_active_account() IS NOT TRUE THEN
        RAISE EXCEPTION 'Permiso denegado: cuenta inactiva o sesión revocada.'
            USING ERRCODE = '42501';
    END IF;

    SELECT p.role::TEXT INTO v_role
    FROM public.profiles p
    WHERE p.id = v_user_id;

    IF v_role IS DISTINCT FROM 'DRIVER' THEN
        RAISE EXCEPTION 'Permiso denegado: solo el rol DRIVER puede registrar dispositivos.'
            USING ERRCODE = '42501';
    END IF;

    SELECT EXISTS (
        SELECT 1
        FROM public.drivers d
        WHERE d.profile_id = v_user_id
          AND d.status <> 'baja'
    ) INTO v_has_driver;

    IF v_has_driver IS NOT TRUE THEN
        RAISE EXCEPTION 'Permiso denegado: el usuario no posee un perfil de conductor operativo.'
            USING ERRCODE = '42501';
    END IF;

    v_token := NULLIF(TRIM(COALESCE(p_fcm_token, '')), '');
    IF v_token IS NULL THEN
        RAISE EXCEPTION 'Token FCM inválido o vacío.'
            USING ERRCODE = '22023';
    END IF;

    v_platform := LOWER(COALESCE(NULLIF(TRIM(p_platform), ''), 'android'));
    IF v_platform <> 'android' THEN
        RAISE EXCEPTION 'Plataforma no soportada en piloto: solo se admite android.'
            USING ERRCODE = '22023';
    END IF;

    v_device_id := NULLIF(TRIM(COALESCE(p_device_id, '')), '');
    v_installation_id := NULLIF(TRIM(COALESCE(p_installation_id, '')), '');

    IF COALESCE(p_takeover, FALSE) IS TRUE AND v_installation_id IS NULL THEN
        RAISE EXCEPTION 'Se requiere installation_id para cambio explícito de cuenta.'
            USING ERRCODE = '22023';
    END IF;

    SELECT t.profile_id, t.is_active, t.last_seen_at
    INTO v_existing_profile_id, v_existing_active, v_existing_last_seen
    FROM public.user_device_tokens t
    WHERE t.fcm_token = v_token
    FOR UPDATE;

    IF FOUND AND v_existing_profile_id IS DISTINCT FROM v_user_id AND v_existing_active IS TRUE THEN
        SELECT EXISTS (
            SELECT 1
            FROM public.profiles p
            JOIN public.drivers d ON d.profile_id = p.id
            WHERE p.id = v_existing_profile_id
              AND p.is_active = TRUE
              AND p.role = 'DRIVER'
              AND d.status <> 'baja'
              AND COALESCE(p.token_valid_after, '-infinity'::timestamptz) <= v_existing_last_seen
        ) INTO v_owner_is_valid;

        IF v_owner_is_valid IS TRUE AND COALESCE(p_takeover, FALSE) IS NOT TRUE THEN
            RAISE EXCEPTION 'Permiso denegado: el token pertenece a otro usuario activo.'
                USING ERRCODE = '42501';
        END IF;

        IF v_owner_is_valid IS NOT TRUE THEN
            v_reclaimed_stale := TRUE;
        ELSE
            v_explicit_takeover := TRUE;
        END IF;
    END IF;

    IF v_installation_id IS NOT NULL THEN
        UPDATE public.user_device_tokens
        SET is_active = FALSE,
            revoked_at = now(),
            revocation_reason = 'TOKEN_ROTATED',
            updated_at = now()
        WHERE profile_id = v_user_id
          AND installation_id = v_installation_id
          AND fcm_token <> v_token
          AND is_active = TRUE;

        GET DIAGNOSTICS v_rotated_count = ROW_COUNT;
    END IF;

    INSERT INTO public.user_device_tokens (
        profile_id,
        fcm_token,
        platform,
        device_id,
        installation_id,
        is_active,
        revoked_at,
        revocation_reason,
        last_seen_at,
        created_at,
        updated_at
    ) VALUES (
        v_user_id,
        v_token,
        v_platform,
        v_device_id,
        v_installation_id,
        TRUE,
        NULL,
        NULL,
        now(),
        now(),
        now()
    )
    ON CONFLICT (fcm_token) DO UPDATE SET
        profile_id = EXCLUDED.profile_id,
        platform = EXCLUDED.platform,
        device_id = COALESCE(EXCLUDED.device_id, public.user_device_tokens.device_id),
        installation_id = COALESCE(EXCLUDED.installation_id, public.user_device_tokens.installation_id),
        is_active = TRUE,
        revoked_at = NULL,
        revocation_reason = NULL,
        last_seen_at = now(),
        updated_at = now()
    RETURNING id INTO v_row_id;

    RETURN jsonb_build_object(
        'success', true,
        'id', v_row_id,
        'platform', v_platform,
        'installation_id', v_installation_id,
        'rotated_count', v_rotated_count,
        'reclaimed_stale', v_reclaimed_stale,
        'explicit_takeover', v_explicit_takeover
    );
END;
$$;

ALTER FUNCTION public.register_device_token_atomic(TEXT, TEXT, TEXT, TEXT, BOOLEAN) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.register_device_token_atomic(TEXT, TEXT, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.register_device_token_atomic(TEXT, TEXT, TEXT, TEXT, BOOLEAN) TO authenticated;

DROP FUNCTION IF EXISTS public.deactivate_device_token_atomic(TEXT);

CREATE OR REPLACE FUNCTION public.deactivate_device_token_atomic(
    p_fcm_token TEXT,
    p_installation_id TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_user_id UUID;
    v_role TEXT;
    v_token TEXT;
    v_installation_id TEXT;
    v_updated INT := 0;
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL OR auth.role() = 'service_role' THEN
        RAISE EXCEPTION 'Permiso denegado: autenticación de usuario requerida.'
            USING ERRCODE = '42501';
    END IF;

    IF public.is_active_account() IS NOT TRUE THEN
        RAISE EXCEPTION 'Permiso denegado: cuenta inactiva o sesión revocada.'
            USING ERRCODE = '42501';
    END IF;

    SELECT p.role::TEXT INTO v_role
    FROM public.profiles p
    WHERE p.id = v_user_id;

    IF v_role IS DISTINCT FROM 'DRIVER' THEN
        RAISE EXCEPTION 'Permiso denegado: solo el rol DRIVER puede revocar dispositivos.'
            USING ERRCODE = '42501';
    END IF;

    v_token := NULLIF(TRIM(COALESCE(p_fcm_token, '')), '');
    v_installation_id := NULLIF(TRIM(COALESCE(p_installation_id, '')), '');
    IF v_token IS NULL AND v_installation_id IS NULL THEN
        RAISE EXCEPTION 'Token FCM inválido o vacío.'
            USING ERRCODE = '22023';
    END IF;

    UPDATE public.user_device_tokens
    SET is_active = FALSE,
        revoked_at = now(),
        revocation_reason = 'USER_LOGOUT',
        updated_at = now()
    WHERE profile_id = v_user_id
      AND is_active = TRUE
      AND (
          (v_token IS NOT NULL AND fcm_token = v_token)
          OR (v_installation_id IS NOT NULL AND installation_id = v_installation_id)
      );

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    RETURN jsonb_build_object(
        'success', true,
        'deactivated', v_updated > 0,
        'deactivated_count', v_updated
    );
END;
$$;

ALTER FUNCTION public.deactivate_device_token_atomic(TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.deactivate_device_token_atomic(TEXT, TEXT) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.deactivate_device_token_atomic(TEXT, TEXT) TO authenticated;

COMMIT;
