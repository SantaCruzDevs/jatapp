-- ==============================================================================
-- ROLLBACK: 20261223000001_f07f_fcm_device_token_lifecycle_rollback.sql
-- PURPOSE: Revertir FASE 07F dejando intacta la infraestructura FASE 03 BLOQUE E
-- ==============================================================================

BEGIN;

DROP FUNCTION IF EXISTS public.register_device_token_atomic(TEXT, TEXT, TEXT, TEXT, BOOLEAN);
DROP FUNCTION IF EXISTS public.deactivate_device_token_atomic(TEXT, TEXT);
DROP INDEX IF EXISTS public.idx_user_device_tokens_profile_install_active;

ALTER TABLE public.user_device_tokens
    DROP COLUMN IF EXISTS revocation_reason,
    DROP COLUMN IF EXISTS revoked_at,
    DROP COLUMN IF EXISTS installation_id;

CREATE OR REPLACE FUNCTION public.register_device_token_atomic(
    p_fcm_token TEXT,
    p_platform TEXT DEFAULT 'android',
    p_device_id TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_user_id UUID;
    v_role TEXT;
    v_existing_profile_id UUID;
    v_existing_active BOOLEAN;
    v_token TEXT;
    v_platform TEXT;
    v_device_id TEXT;
    v_row_id UUID;
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL OR auth.role() = 'service_role' THEN
        RAISE EXCEPTION 'Permiso denegado: autenticación de usuario requerida.' USING ERRCODE = '42501';
    END IF;
    IF public.is_active_account() IS NOT TRUE THEN
        RAISE EXCEPTION 'Permiso denegado: cuenta inactiva o sesión revocada.' USING ERRCODE = '42501';
    END IF;
    SELECT p.role::TEXT INTO v_role FROM public.profiles p WHERE p.id = v_user_id;
    IF v_role IS DISTINCT FROM 'DRIVER' THEN
        RAISE EXCEPTION 'Permiso denegado: solo el rol DRIVER puede registrar dispositivos.' USING ERRCODE = '42501';
    END IF;
    v_token := NULLIF(TRIM(COALESCE(p_fcm_token, '')), '');
    IF v_token IS NULL THEN
        RAISE EXCEPTION 'Token FCM inválido o vacío.' USING ERRCODE = '22023';
    END IF;
    v_platform := LOWER(COALESCE(NULLIF(TRIM(p_platform), ''), 'android'));
    IF v_platform <> 'android' THEN
        RAISE EXCEPTION 'Plataforma no soportada en piloto: solo se admite android.' USING ERRCODE = '22023';
    END IF;
    v_device_id := NULLIF(TRIM(COALESCE(p_device_id, '')), '');
    SELECT t.profile_id, t.is_active INTO v_existing_profile_id, v_existing_active
    FROM public.user_device_tokens t WHERE t.fcm_token = v_token FOR UPDATE;
    IF FOUND AND v_existing_profile_id IS DISTINCT FROM v_user_id AND v_existing_active IS TRUE THEN
        RAISE EXCEPTION 'Permiso denegado: el token pertenece a otro usuario activo.' USING ERRCODE = '42501';
    END IF;
    INSERT INTO public.user_device_tokens (profile_id, fcm_token, platform, device_id, is_active, last_seen_at, created_at, updated_at)
    VALUES (v_user_id, v_token, v_platform, v_device_id, TRUE, now(), now(), now())
    ON CONFLICT (fcm_token) DO UPDATE SET
        profile_id = EXCLUDED.profile_id, platform = EXCLUDED.platform,
        device_id = COALESCE(EXCLUDED.device_id, public.user_device_tokens.device_id),
        is_active = TRUE, last_seen_at = now(), updated_at = now()
    RETURNING id INTO v_row_id;
    RETURN jsonb_build_object('success', true, 'id', v_row_id, 'platform', v_platform);
END;
$$;

ALTER FUNCTION public.register_device_token_atomic(TEXT, TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.register_device_token_atomic(TEXT, TEXT, TEXT) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.register_device_token_atomic(TEXT, TEXT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.deactivate_device_token_atomic(p_fcm_token TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_user_id UUID;
    v_role TEXT;
    v_token TEXT;
    v_updated INT := 0;
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL OR auth.role() = 'service_role' THEN
        RAISE EXCEPTION 'Permiso denegado: autenticación de usuario requerida.' USING ERRCODE = '42501';
    END IF;
    IF public.is_active_account() IS NOT TRUE THEN
        RAISE EXCEPTION 'Permiso denegado: cuenta inactiva o sesión revocada.' USING ERRCODE = '42501';
    END IF;
    SELECT p.role::TEXT INTO v_role FROM public.profiles p WHERE p.id = v_user_id;
    IF v_role IS DISTINCT FROM 'DRIVER' THEN
        RAISE EXCEPTION 'Permiso denegado: solo el rol DRIVER puede revocar dispositivos.' USING ERRCODE = '42501';
    END IF;
    v_token := NULLIF(TRIM(COALESCE(p_fcm_token, '')), '');
    IF v_token IS NULL THEN
        RAISE EXCEPTION 'Token FCM inválido o vacío.' USING ERRCODE = '22023';
    END IF;
    UPDATE public.user_device_tokens SET is_active = FALSE, updated_at = now()
    WHERE fcm_token = v_token AND profile_id = v_user_id;
    GET DIAGNOSTICS v_updated = ROW_COUNT;
    RETURN jsonb_build_object('success', true, 'deactivated', v_updated > 0);
END;
$$;

ALTER FUNCTION public.deactivate_device_token_atomic(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.deactivate_device_token_atomic(TEXT) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.deactivate_device_token_atomic(TEXT) TO authenticated;

COMMIT;
