-- ==============================================================================
-- ROLLBACK: 20261216000001_d063_driver_movil_number_assignment_and_edit_rollback.sql
-- ==============================================================================

BEGIN;

DROP TRIGGER IF EXISTS trg_protect_driver_movil_update ON public.drivers;
DROP FUNCTION IF EXISTS public.protect_driver_movil_number_update();
DROP FUNCTION IF EXISTS public.update_driver_movil_number_atomic(UUID, INT, TEXT);

CREATE OR REPLACE FUNCTION public.assign_next_movil_number_trigger()
RETURNS TRIGGER AS $$
DECLARE
    v_next INT;
BEGIN
    PERFORM pg_advisory_xact_lock(987654321);

    SELECT MIN(t.candidate) INTO v_next
    FROM (
        SELECT 1 AS candidate
        UNION ALL
        SELECT movil_number + 1 AS candidate
        FROM public.drivers
        WHERE status != 'baja'
    ) t
    WHERE t.candidate NOT IN (
        SELECT movil_number
        FROM public.drivers
        WHERE status != 'baja'
    ) AND t.candidate > 0;

    NEW.movil_number := COALESCE(v_next, 1);

    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

CREATE OR REPLACE FUNCTION public.reactivate_driver(p_driver_id UUID)
RETURNS public.drivers
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_auth_role TEXT := auth.role();
    v_actor_role TEXT;
    v_driver public.drivers%ROWTYPE;
    v_old_movil INT;
    v_is_old_taken BOOLEAN;
    v_next_movil INT;
BEGIN
    IF v_uid IS NOT NULL THEN
        IF public.is_active_account() IS NOT TRUE THEN
            RAISE EXCEPTION 'Permiso denegado: cuenta inactiva o sesión revocada.'
                USING ERRCODE = '42501';
        END IF;

        v_actor_role := public.get_user_role();
        IF v_actor_role IS NULL OR v_actor_role NOT IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR') THEN
            RAISE EXCEPTION 'Permiso denegado: solo SUPERADMIN, ADMIN o SUPERVISOR pueden reactivar conductores.'
                USING ERRCODE = '42501';
        END IF;
    ELSIF v_auth_role = 'service_role' THEN
        NULL;
    ELSE
        RAISE EXCEPTION 'Permiso denegado: autenticación requerida.'
            USING ERRCODE = '42501';
    END IF;

    IF p_driver_id IS NULL THEN
        RAISE EXCEPTION 'ID de conductor requerido.'
            USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO v_driver
    FROM public.drivers
    WHERE id = p_driver_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Motoquero no encontrado'
            USING ERRCODE = 'P0001';
    END IF;

    IF v_driver.status != 'baja' THEN
        RAISE EXCEPTION 'El motoquero no se encuentra en estado BAJA'
            USING ERRCODE = 'P0001';
    END IF;

    v_old_movil := v_driver.movil_number;

    SELECT EXISTS (
        SELECT 1
        FROM public.drivers
        WHERE movil_number = v_old_movil
          AND status != 'baja'
          AND id != p_driver_id
    ) INTO v_is_old_taken;

    IF NOT v_is_old_taken AND v_old_movil IS NOT NULL AND v_old_movil > 0 THEN
        v_next_movil := v_old_movil;
    ELSE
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

    UPDATE public.drivers
    SET status = 'available',
        movil_number = v_next_movil,
        updated_at = now()
    WHERE id = p_driver_id
    RETURNING * INTO v_driver;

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

DROP FUNCTION IF EXISTS public._next_available_movil_number(UUID);

COMMIT;
