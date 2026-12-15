-- ==============================================================================
-- MIGRATION: 20261215000001_f03_a_reactivate_driver_hardening.sql
-- PURPOSE (FASE 03 - BLOQUE A / SEC-F02-01):
--   1. Endurecer public.reactivate_driver(UUID) para eliminar ejecución anónima
--      o no autorizada (REVOKE PUBLIC, anon; GRANT authenticated, service_role).
--   2. Implementar autorización explícita en 4 ramas sin usar current_user='postgres':
--      - Usuario autenticado (auth.uid() NOT NULL): exigir is_active_account()
--        y get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR').
--      - Backend service_role (auth.uid() IS NULL AND auth.role() = 'service_role').
--      - anon y cualquier contexto no reconocido: rechazo fail-closed (42501).
--   3. Preservar independencia total entre reactivación operativa (drivers.status)
--      y reactivación de cuenta (profiles.is_active, token_valid_after, must_change_password).
-- ==============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.reactivate_driver(p_driver_id UUID)
RETURNS public.drivers
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_jwt_role TEXT := COALESCE(
        NULLIF(auth.role(), ''),
        NULLIF(current_setting('request.jwt.claim.role', true), '')
    );
    v_caller_role TEXT;
    v_driver public.drivers%ROWTYPE;
    v_old_movil INT;
    v_is_old_taken BOOLEAN;
    v_next_movil INT;
BEGIN
    -- Autorización explícita en 4 ramas (prohibido usar current_user = 'postgres')
    IF v_uid IS NOT NULL THEN
        IF public.is_active_account() IS NOT TRUE THEN
            RAISE EXCEPTION 'Permiso denegado: cuenta inactiva o sesión revocada.'
                USING ERRCODE = '42501';
        END IF;

        v_caller_role := UPPER(COALESCE(public.get_user_role(), ''));
        IF v_caller_role NOT IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR') THEN
            RAISE EXCEPTION 'Permiso denegado: rol no autorizado para reactivar motoquero.'
                USING ERRCODE = '42501';
        END IF;
    ELSIF v_uid IS NULL AND v_jwt_role = 'service_role' THEN
        -- Contexto interno autorizado explícitamente desde backend (service_role)
        NULL;
    ELSE
        -- Incluye anon y cualquier contexto no reconocido (fail-closed)
        RAISE EXCEPTION 'Permiso denegado: autenticación requerida para reactivar motoquero.'
            USING ERRCODE = '42501';
    END IF;

    -- Advisory lock para serializar asignación de móvil y reactivación concurrente
    PERFORM pg_advisory_xact_lock(987654321);

    SELECT * INTO v_driver
    FROM public.drivers
    WHERE id = p_driver_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Motoquero no encontrado.';
    END IF;

    IF v_driver.status != 'baja' THEN
        RAISE EXCEPTION 'El motoquero no se encuentra en estado BAJA.';
    END IF;

    v_old_movil := v_driver.movil_number;

    -- Verificar si el móvil anterior está ocupado por algún conductor activo (status != 'baja')
    SELECT EXISTS (
        SELECT 1
        FROM public.drivers
        WHERE movil_number = v_old_movil
          AND status != 'baja'
          AND id != p_driver_id
    ) INTO v_is_old_taken;

    IF NOT v_is_old_taken AND v_old_movil IS NOT NULL AND v_old_movil > 0 THEN
        -- Caso A: Móvil anterior libre -> recuperar móvil anterior
        v_next_movil := v_old_movil;
    ELSE
        -- Caso B: Móvil ocupado -> asignar menor entero positivo disponible
        SELECT MIN(t.candidate) INTO v_next_movil
        FROM (
            SELECT 1 AS candidate
            UNION ALL
            SELECT movil_number + 1 AS candidate
            FROM public.drivers
            WHERE status != 'baja' AND id != p_driver_id
        ) t
        WHERE t.candidate NOT IN (
            SELECT movil_number
            FROM public.drivers
            WHERE status != 'baja' AND id != p_driver_id
        ) AND t.candidate > 0;

        IF v_next_movil IS NULL THEN
            v_next_movil := 1;
        END IF;
    END IF;

    -- Solo mutar public.drivers; nunca modificar public.profiles (is_active, token_valid_after, etc.)
    UPDATE public.drivers
    SET status = 'available',
        movil_number = v_next_movil,
        updated_at = now()
    WHERE id = p_driver_id
    RETURNING * INTO v_driver;

    -- Traza de reactivación operativa cuando existe profile_id y actor autenticado
    IF v_driver.profile_id IS NOT NULL AND v_uid IS NOT NULL THEN
        INSERT INTO public.user_lifecycle_audit_log (
            target_profile_id,
            actor_profile_id,
            action,
            reason,
            previous_values,
            new_values,
            metadata
        ) VALUES (
            v_driver.profile_id,
            v_uid,
            'PROFILE_UPDATED',
            'Reactivación operativa de conductor (drivers.status)',
            jsonb_build_object('driver_status', 'baja', 'movil_number', v_old_movil),
            jsonb_build_object('driver_status', 'available', 'movil_number', v_next_movil),
            jsonb_build_object(
                'scope', 'driver_operational_reactivation',
                'driver_id', v_driver.id,
                'profile_account_untouched', true
            )
        );
    END IF;

    RETURN v_driver;
END;
$$;

ALTER FUNCTION public.reactivate_driver(UUID) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.reactivate_driver(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reactivate_driver(UUID) TO authenticated, service_role;

COMMIT;
