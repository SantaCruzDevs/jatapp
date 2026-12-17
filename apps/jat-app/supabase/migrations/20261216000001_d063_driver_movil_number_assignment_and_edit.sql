-- ==============================================================================
-- MIGRATION: 20261216000001_d063_driver_movil_number_assignment_and_edit.sql
-- PURPOSE (D-063):
--   1. Helper compartido public._next_available_movil_number(UUID) para cálculo
--      determinista del menor entero positivo libre entre activos (status <> 'baja').
--   2. Trigger assign_next_movil_number_trigger() admite:
--      - Modalidad automática (NEW.movil_number IS NULL)
--      - Modalidad manual (NEW.movil_number IS NOT NULL, >= 1, único entre activos)
--      bajo pg_advisory_xact_lock(987654321).
--   3. Sincronización de public.reactivate_driver(UUID) bajo el mismo lock
--      preservando D-061 (RBAC, 4 ramas sin current_user, independencia de cuenta).
--   4. Trigger guard trg_protect_driver_movil_update contra UPDATE directo de
--      movil_number fuera de RPCs autorizadas (cierra bypass OPERATOR).
--   5. RPC public.update_driver_movil_number_atomic(UUID, INT, TEXT) para
--      SUPERADMIN, ADMIN y SUPERVISOR; rechaza OPERATOR/DRIVER/carreras en curso
--      y audita en public.user_lifecycle_audit_log.
-- ==============================================================================

BEGIN;

-- ------------------------------------------------------------------------------
-- 1. Helper privado compartido para calcular el menor móvil disponible
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._next_available_movil_number(
    p_exclude_driver_id UUID DEFAULT NULL
)
RETURNS INT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT COALESCE(
        (
            SELECT MIN(t.candidate)
            FROM (
                SELECT 1 AS candidate
                UNION ALL
                SELECT d.movil_number + 1 AS candidate
                FROM public.drivers d
                WHERE d.status <> 'baja'
                  AND (p_exclude_driver_id IS NULL OR d.id <> p_exclude_driver_id)
            ) t
            WHERE t.candidate > 0
              AND NOT EXISTS (
                  SELECT 1
                  FROM public.drivers d2
                  WHERE d2.status <> 'baja'
                    AND (p_exclude_driver_id IS NULL OR d2.id <> p_exclude_driver_id)
                    AND d2.movil_number = t.candidate
              )
        ),
        1
    );
$$;

ALTER FUNCTION public._next_available_movil_number(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._next_available_movil_number(UUID) FROM PUBLIC, anon, authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 2. Trigger BEFORE INSERT: asignación automática (NULL) o manual (explícita)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.assign_next_movil_number_trigger()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(987654321);

    IF NEW.movil_number IS NULL THEN
        NEW.movil_number := public._next_available_movil_number(NULL);
        RETURN NEW;
    END IF;

    IF NEW.movil_number < 1 THEN
        RAISE EXCEPTION 'El número de móvil debe ser un entero positivo mayor o igual a 1.'
            USING ERRCODE = '22023';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.drivers d
        WHERE d.movil_number = NEW.movil_number
          AND d.status <> 'baja'
    ) THEN
        RAISE EXCEPTION 'El número de móvil #% ya está asignado a otro conductor activo.', NEW.movil_number
            USING ERRCODE = '23505';
    END IF;

    RETURN NEW;
END;
$$;

ALTER FUNCTION public.assign_next_movil_number_trigger() OWNER TO postgres;

-- ------------------------------------------------------------------------------
-- 3. Trigger guard BEFORE UPDATE: bloquea edición directa de movil_number
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.protect_driver_movil_number_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF OLD.movil_number IS DISTINCT FROM NEW.movil_number THEN
        IF COALESCE(current_setting('jat.allow_driver_movil_update', true), '') <> 'on' THEN
            RAISE EXCEPTION 'Permiso denegado: el número de móvil solo puede modificarse mediante la RPC administrativa autorizada.'
                USING ERRCODE = '42501';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

ALTER FUNCTION public.protect_driver_movil_number_update() OWNER TO postgres;

DROP TRIGGER IF EXISTS trg_protect_driver_movil_update ON public.drivers;
CREATE TRIGGER trg_protect_driver_movil_update
    BEFORE UPDATE ON public.drivers
    FOR EACH ROW
    EXECUTE FUNCTION public.protect_driver_movil_number_update();

-- ------------------------------------------------------------------------------
-- 4. Reactivación sincronizada bajo pg_advisory_xact_lock(987654321) (D-061)
-- ------------------------------------------------------------------------------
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

    -- Sincronización transaccional compartida con creación y edición de móviles
    PERFORM pg_advisory_xact_lock(987654321);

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
          AND status <> 'baja'
          AND id <> p_driver_id
    ) INTO v_is_old_taken;

    IF NOT v_is_old_taken AND v_old_movil IS NOT NULL AND v_old_movil > 0 THEN
        v_next_movil := v_old_movil;
    ELSE
        v_next_movil := public._next_available_movil_number(p_driver_id);
    END IF;

    PERFORM set_config('jat.allow_driver_movil_update', 'on', true);
    UPDATE public.drivers
    SET status = 'available',
        movil_number = v_next_movil,
        updated_at = now()
    WHERE id = p_driver_id
    RETURNING * INTO v_driver;
    PERFORM set_config('jat.allow_driver_movil_update', 'off', true);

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

-- ------------------------------------------------------------------------------
-- 5. RPC administrativa para edición posterior de drivers.movil_number
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_driver_movil_number_atomic(
    p_driver_id UUID,
    p_new_movil_number INT,
    p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_auth_role TEXT := auth.role();
    v_actor_role TEXT;
    v_driver public.drivers%ROWTYPE;
    v_updated public.drivers%ROWTYPE;
    v_old_movil INT;
    v_reason TEXT;
    v_audit_seq BIGINT;
BEGIN
    IF v_uid IS NULL OR v_auth_role = 'service_role' THEN
        RAISE EXCEPTION 'Permiso denegado: autenticación de usuario requerida.'
            USING ERRCODE = '42501';
    END IF;

    IF public.is_active_account() IS NOT TRUE THEN
        RAISE EXCEPTION 'Permiso denegado: cuenta inactiva o sesión revocada.'
            USING ERRCODE = '42501';
    END IF;

    v_actor_role := public.get_user_role();
    IF v_actor_role IS NULL OR v_actor_role NOT IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR') THEN
        RAISE EXCEPTION 'Permiso denegado: solo SUPERADMIN, ADMIN o SUPERVISOR pueden modificar números de móvil.'
            USING ERRCODE = '42501';
    END IF;

    IF p_driver_id IS NULL THEN
        RAISE EXCEPTION 'ID de conductor requerido.'
            USING ERRCODE = '22023';
    END IF;

    IF p_new_movil_number IS NULL OR p_new_movil_number < 1 THEN
        RAISE EXCEPTION 'El número de móvil debe ser un entero positivo mayor o igual a 1.'
            USING ERRCODE = '22023';
    END IF;

    PERFORM pg_advisory_xact_lock(987654321);

    SELECT * INTO v_driver
    FROM public.drivers
    WHERE id = p_driver_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Motoquero no encontrado.'
            USING ERRCODE = 'P0001';
    END IF;

    IF v_driver.status = 'baja' THEN
        RAISE EXCEPTION 'No se puede modificar el móvil de un conductor en estado baja; reactívelo primero.'
            USING ERRCODE = 'P0001';
    END IF;

    IF v_driver.status = 'busy' OR EXISTS (
        SELECT 1
        FROM public.rides r
        WHERE r.driver_id = p_driver_id
          AND r.status IN ('assigned', 'ontheway')
    ) THEN
        RAISE EXCEPTION 'No se puede cambiar el número de móvil mientras el conductor tenga una carrera en curso.'
            USING ERRCODE = 'P0001';
    END IF;

    v_old_movil := v_driver.movil_number;

    IF v_old_movil = p_new_movil_number THEN
        RETURN jsonb_build_object(
            'changed', false,
            'driver', to_jsonb(v_driver),
            'previous_movil_number', v_old_movil,
            'new_movil_number', p_new_movil_number,
            'audit_seq', NULL
        );
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.drivers d
        WHERE d.movil_number = p_new_movil_number
          AND d.status <> 'baja'
          AND d.id <> p_driver_id
    ) THEN
        RAISE EXCEPTION 'El número de móvil #% ya está asignado a otro conductor activo.', p_new_movil_number
            USING ERRCODE = '23505';
    END IF;

    PERFORM set_config('jat.allow_driver_movil_update', 'on', true);
    UPDATE public.drivers
    SET movil_number = p_new_movil_number,
        updated_at = now()
    WHERE id = p_driver_id
    RETURNING * INTO v_updated;
    PERFORM set_config('jat.allow_driver_movil_update', 'off', true);

    v_reason := COALESCE(NULLIF(TRIM(COALESCE(p_reason, '')), ''), 'Actualización administrativa de número de móvil');

    IF v_updated.profile_id IS NOT NULL THEN
        INSERT INTO public.user_lifecycle_audit_log (
            target_profile_id,
            actor_profile_id,
            action,
            reason,
            previous_values,
            new_values,
            metadata
        ) VALUES (
            v_updated.profile_id,
            v_uid,
            'PROFILE_UPDATED',
            v_reason,
            jsonb_build_object('movil_number', v_old_movil),
            jsonb_build_object('movil_number', p_new_movil_number),
            jsonb_build_object(
                'scope', 'driver_movil_update',
                'driver_id', p_driver_id,
                'previous_movil_number', v_old_movil,
                'new_movil_number', p_new_movil_number
            )
        )
        RETURNING audit_seq INTO v_audit_seq;
    END IF;

    RETURN jsonb_build_object(
        'changed', true,
        'driver', to_jsonb(v_updated),
        'previous_movil_number', v_old_movil,
        'new_movil_number', p_new_movil_number,
        'audit_seq', v_audit_seq
    );
END;
$$;

ALTER FUNCTION public.update_driver_movil_number_atomic(UUID, INT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.update_driver_movil_number_atomic(UUID, INT, TEXT) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.update_driver_movil_number_atomic(UUID, INT, TEXT) TO authenticated;

COMMIT;
