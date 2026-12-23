-- ==============================================================================
-- MIGRATION: 20261223000002_f07f_security_remediation.sql
-- PURPOSE (FASE 07F — SECURITY REMEDIATION SR-01, SR-02, SR-03):
--   1. SR-02: Desactivar atómicamente public.user_device_tokens dentro de
--      public.register_global_logout_atomic() solo en logouts nuevos
--      (idempotent = false), manteniendo orden de bloqueo profiles -> tokens
--      y sin afectar reintentos idempotentes ni sesiones posteriores.
--   2. SR-01: Endurecer takeover en register_device_token_atomic(): exigir
--      coincidencia de installation_id cuando la fila previa ya lo posee
--      (evitando takeover desde otra instalación).
--   3. SR-03: Ajustar comparación de token_valid_after < last_seen_at para
--      eliminar ventana sub-segundo en la detección de propietarios obsoletos.
-- ==============================================================================

BEGIN;

-- ------------------------------------------------------------------------------
-- 1. SR-02: register_global_logout_atomic con desactivación atómica de FCM
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.register_global_logout_atomic(
    p_logout_id UUID,
    p_user_id UUID,
    p_min_cutoff TIMESTAMPTZ,
    p_source_session_id UUID DEFAULT NULL,
    p_transport TEXT DEFAULT 'bearer'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_is_active BOOLEAN;
    v_prev_cutoff TIMESTAMPTZ;
    v_effective_cutoff TIMESTAMPTZ;
    v_existing RECORD;
    v_deactivated_tokens INT := 0;
BEGIN
    IF p_logout_id IS NULL OR p_user_id IS NULL OR p_min_cutoff IS NULL THEN
        RAISE EXCEPTION 'Parámetros obligatorios faltantes en register_global_logout_atomic.'
            USING ERRCODE = '22023';
    END IF;

    IF p_transport IS NULL OR p_transport NOT IN ('bearer', 'cookie') THEN
        RAISE EXCEPTION 'Transporte de autenticación inválido.'
            USING ERRCODE = '22023';
    END IF;

    IF p_source_session_id IS NOT NULL THEN
        IF NOT EXISTS (
            SELECT 1
            FROM auth.sessions s
            WHERE s.id = p_source_session_id
              AND s.user_id = p_user_id
        ) THEN
            RAISE EXCEPTION 'Permiso denegado: la sesión de origen no pertenece al usuario.'
                USING ERRCODE = '42501';
        END IF;
    END IF;

    -- Orden de bloqueo consistente: 1) profiles FOR UPDATE -> 2) user_device_tokens
    SELECT p.is_active, p.token_valid_after
    INTO v_is_active, v_prev_cutoff
    FROM public.profiles p
    WHERE p.id = p_user_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Perfil de usuario no encontrado.'
            USING ERRCODE = 'P0002';
    END IF;

    IF v_is_active IS NOT TRUE THEN
        RAISE EXCEPTION 'Permiso denegado: cuenta inactiva o dada de baja.'
            USING ERRCODE = '42501';
    END IF;

    SELECT o.user_id, o.cutoff_at, o.source_session_id, o.transport
    INTO v_existing
    FROM public.auth_logout_operations o
    WHERE o.id = p_logout_id;

    -- Reintento idempotente: NO tocar token_valid_after ni tokens registrados después
    IF FOUND THEN
        IF v_existing.user_id <> p_user_id
           OR v_existing.transport <> p_transport
           OR v_existing.source_session_id IS DISTINCT FROM p_source_session_id THEN
            RAISE EXCEPTION 'Conflicto de idempotencia: logout_id reutilizado con parámetros distintos.'
                USING ERRCODE = '42501';
        END IF;

        RETURN jsonb_build_object(
            'ok', true,
            'idempotent', true,
            'effective_cutoff', v_existing.cutoff_at,
            'previous_cutoff', v_prev_cutoff,
            'deactivated_tokens', 0
        );
    END IF;

    v_effective_cutoff := GREATEST(
        COALESCE(v_prev_cutoff, '-infinity'::timestamptz),
        date_trunc('second', p_min_cutoff)
    );

    UPDATE public.profiles
    SET token_valid_after = v_effective_cutoff
    WHERE id = p_user_id;

    INSERT INTO public.auth_logout_operations (
        id,
        user_id,
        cutoff_at,
        source_session_id,
        transport,
        status
    )
    VALUES (
        p_logout_id,
        p_user_id,
        v_effective_cutoff,
        p_source_session_id,
        p_transport,
        'CONFIRMED'
    );

    UPDATE public.user_device_tokens
    SET is_active = FALSE,
        revoked_at = now(),
        revocation_reason = 'GLOBAL_LOGOUT',
        updated_at = now()
    WHERE profile_id = p_user_id
      AND is_active = TRUE;

    GET DIAGNOSTICS v_deactivated_tokens = ROW_COUNT;

    RETURN jsonb_build_object(
        'ok', true,
        'idempotent', false,
        'effective_cutoff', v_effective_cutoff,
        'previous_cutoff', v_prev_cutoff,
        'deactivated_tokens', v_deactivated_tokens
    );
END;
$$;

ALTER FUNCTION public.register_global_logout_atomic(UUID, UUID, TIMESTAMPTZ, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.register_global_logout_atomic(UUID, UUID, TIMESTAMPTZ, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_global_logout_atomic(UUID, UUID, TIMESTAMPTZ, UUID, TEXT) TO service_role;

-- ------------------------------------------------------------------------------
-- 2. SR-01 & SR-03: register_device_token_atomic con validación de instalación
-- ------------------------------------------------------------------------------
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
    v_existing_installation_id TEXT;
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

    SELECT t.profile_id, t.is_active, t.last_seen_at, t.installation_id
    INTO v_existing_profile_id, v_existing_active, v_existing_last_seen, v_existing_installation_id
    FROM public.user_device_tokens t
    WHERE t.fcm_token = v_token
    FOR UPDATE;

    IF FOUND AND v_existing_profile_id IS DISTINCT FROM v_user_id AND v_existing_active IS TRUE THEN
        -- SR-03: estricto '<' evita ventana sub-segundo tras logout global
        SELECT EXISTS (
            SELECT 1
            FROM public.profiles p
            JOIN public.drivers d ON d.profile_id = p.id
            WHERE p.id = v_existing_profile_id
              AND p.is_active = TRUE
              AND p.role = 'DRIVER'
              AND d.status <> 'baja'
              AND COALESCE(p.token_valid_after, '-infinity'::timestamptz) < v_existing_last_seen
        ) INTO v_owner_is_valid;

        IF v_owner_is_valid IS TRUE THEN
            IF COALESCE(p_takeover, FALSE) IS NOT TRUE THEN
                RAISE EXCEPTION 'Permiso denegado: el token pertenece a otro usuario activo.'
                    USING ERRCODE = '42501';
            END IF;

            -- SR-01: si la asociación activa pertenece a una instalación distinta, rechazar takeover
            IF v_existing_installation_id IS NOT NULL
               AND v_existing_installation_id IS DISTINCT FROM v_installation_id THEN
                RAISE EXCEPTION 'Permiso denegado: la instalación no coincide con el dispositivo propietario activo.'
                    USING ERRCODE = '42501';
            END IF;

            v_explicit_takeover := TRUE;
        ELSE
            v_reclaimed_stale := TRUE;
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

COMMIT;
