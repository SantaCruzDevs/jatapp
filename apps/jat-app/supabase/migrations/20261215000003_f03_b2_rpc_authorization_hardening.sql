-- ==============================================================================
-- MIGRATION: 20261215000003_f03_b2_rpc_authorization_hardening.sql
-- PURPOSE (FASE 03 - BLOQUE B2):
--   Endurecer las 3 RPCs SECURITY DEFINER escritoras de public.ride_timeline:
--     1. public.reassign_ride_driver_atomic(UUID, UUID, VARCHAR, TEXT)
--     2. public.confirm_ride_fare_atomic(UUID, NUMERIC)
--     3. public.assign_corporate_favorite_driver_atomic(UUID, UUID)
--
--   Contrato de seguridad (mínimo privilegio):
--     - Exigir auth.uid() IS NOT NULL y rechazar auth.role() = 'service_role' (42501).
--     - Exigir public.is_active_account() IS TRUE (is_active y iat >= token_valid_after).
--     - Eliminar fallback NULL -> 'OPERATOR'; aplicar allowlists explícitas.
--     - Validar permisos (rides.reassign) y aislamiento empresarial/sucursal (CLIENT_USER PRIMARY_ADMIN/REQUESTER).
--     - OWNER TO postgres, search_path = public, pg_temp.
--     - REVOKE ALL FROM PUBLIC, anon, service_role; GRANT EXECUTE TO authenticated.
-- ==============================================================================

BEGIN;

-- ==============================================================================
-- 1. public.reassign_ride_driver_atomic(UUID, UUID, VARCHAR, TEXT)
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.reassign_ride_driver_atomic(
    p_ride_id UUID,
    p_new_driver_id UUID,
    p_reason_category VARCHAR(100),
    p_reason_detail TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_user_id UUID;
    v_user_role VARCHAR(50);
    v_is_authorized BOOLEAN := FALSE;
    v_ride RECORD;
    v_prev_driver RECORD;
    v_new_driver RECORD;
    v_prev_movil INT := NULL;
    v_new_movil INT;
    v_prev_driver_name TEXT := 'Sin Asignar';
    v_new_driver_name TEXT;
    v_reason_cat_clean VARCHAR(100);
    v_detail_trimmed TEXT;
    v_prev_has_other_active BOOLEAN := FALSE;
    v_new_count_ontheway INT := 0;
    v_new_count_assigned INT := 0;
    v_new_total INT := 0;
    v_event_desc TEXT;
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL OR auth.role() = 'service_role' THEN
        RAISE EXCEPTION 'Permiso denegado: autenticación humana requerida para reasignar carreras.'
            USING ERRCODE = '42501';
    END IF;

    IF public.is_active_account() IS NOT TRUE THEN
        RAISE EXCEPTION 'Permiso denegado: cuenta inactiva o sesión revocada.'
            USING ERRCODE = '42501';
    END IF;

    v_user_role := UPPER(COALESCE(public.get_user_role(), ''));
    IF v_user_role = '' OR v_user_role NOT IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR') THEN
        RAISE EXCEPTION 'Permiso denegado: rol no autorizado para reasignar carreras.'
            USING ERRCODE = '42501';
    END IF;

    IF v_user_role IN ('SUPERADMIN', 'ADMIN') THEN
        v_is_authorized := TRUE;
    ELSIF public.has_permission('rides.reassign') IS TRUE THEN
        v_is_authorized := TRUE;
    END IF;

    IF NOT v_is_authorized THEN
        RAISE EXCEPTION 'Permiso denegado: no posee el permiso requerido (rides.reassign) para reasignar carreras.'
            USING ERRCODE = '42501';
    END IF;

    -- C. MOTIVO VALIDATION
    v_reason_cat_clean := upper(trim(COALESCE(p_reason_category, '')));
    IF v_reason_cat_clean = '' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Debes indicar el motivo de la reasignación.');
    END IF;

    v_detail_trimmed := trim(COALESCE(p_reason_detail, ''));
    IF v_reason_cat_clean = 'OTRO' AND v_detail_trimmed = '' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Debes indicar el detalle cuando seleccionas Otro.');
    END IF;

    -- D. PESSIMISTIC RIDE LOCKING (Primer lock en la jerarquía)
    SELECT * INTO v_ride
    FROM public.rides
    WHERE id = p_ride_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'La carrera no existe o fue eliminada.');
    END IF;

    -- E. RIDE STATUS & SETTLEMENT VALIDATION
    IF v_ride.status = 'completed' THEN
        RETURN jsonb_build_object('success', false, 'error', 'La carrera ya fue completada.');
    ELSIF v_ride.status = 'cancelled' THEN
        RETURN jsonb_build_object('success', false, 'error', 'No se puede reasignar una carrera que fue anulada o cancelada.');
    ELSIF v_ride.status NOT IN ('assigned', 'ontheway') THEN
        RETURN jsonb_build_object('success', false, 'error', format('No se puede reasignar una carrera en estado ''%s''. Debe estar asignada o en camino.', UPPER(v_ride.status)));
    END IF;

    IF v_ride.is_settled = TRUE OR v_ride.settlement_id IS NOT NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'No es posible reasignar esta carrera porque ya fue procesada en una liquidación financiera.');
    END IF;

    -- E.2 PRE-BLOQUEO DETERMINISTA PARA PREVENIR DEADLOCKS EN REASIGNACIONES RECÍPROCAS
    IF v_ride.driver_id IS NOT NULL AND v_ride.driver_id != p_new_driver_id THEN
        PERFORM 1
        FROM public.drivers
        WHERE id IN (v_ride.driver_id, p_new_driver_id)
        ORDER BY id
        FOR UPDATE;
    END IF;

    -- F. NEW DRIVER VALIDATION & PESSIMISTIC LOCKING
    SELECT d.id, d.movil_number, d.status, p.full_name
    INTO v_new_driver
    FROM public.drivers d
    JOIN public.profiles p ON d.profile_id = p.id
    WHERE d.id = p_new_driver_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'El conductor seleccionado no existe.');
    END IF;

    IF v_new_driver.id = v_ride.driver_id THEN
        RETURN jsonb_build_object('success', false, 'error', 'El motoquero seleccionado es exactamente el mismo que ya está asignado.');
    END IF;

    IF v_new_driver.status = 'baja' THEN
        RETURN jsonb_build_object('success', false, 'error', 'El conductor seleccionado está inactivo o dado de baja.');
    ELSIF v_new_driver.status = 'offline' THEN
        RETURN jsonb_build_object('success', false, 'error', 'El motoquero seleccionado se encuentra fuera de línea (offline).');
    END IF;

    -- EVALUAR CAPACIDAD DEL MOTOQUERO RECEPTOR SEGÚN EL ESTADO DE LA CARRERA REASIGNADA
    SELECT
        COUNT(*) FILTER (WHERE status = 'ontheway'),
        COUNT(*) FILTER (WHERE status = 'assigned')
    INTO v_new_count_ontheway, v_new_count_assigned
    FROM public.rides
    WHERE driver_id = p_new_driver_id;

    v_new_total := v_new_count_ontheway + v_new_count_assigned;

    IF v_ride.status = 'ontheway' AND v_new_count_ontheway > 0 THEN
        RETURN jsonb_build_object('success', false, 'error', 'El motoquero seleccionado ya tiene una carrera en curso. No se le puede reasignar otra carrera en curso.');
    END IF;

    IF v_ride.status = 'assigned' AND v_new_count_assigned > 0 THEN
        RETURN jsonb_build_object('success', false, 'error', 'El motoquero seleccionado ya tiene una carrera en espera. No se le puede reasignar otra carrera en espera.');
    END IF;

    IF v_new_total >= 2 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Capacidad máxima alcanzada. El motoquero seleccionado ya cuenta con 2 carreras asociadas (1 en curso y 1 en espera).');
    END IF;

    -- G. PREVIOUS DRIVER DETAILS & LOCKING
    IF v_ride.driver_id IS NOT NULL THEN
        SELECT d.id, d.movil_number, d.status, p.full_name
        INTO v_prev_driver
        FROM public.drivers d
        JOIN public.profiles p ON d.profile_id = p.id
        WHERE d.id = v_ride.driver_id
        FOR UPDATE;

        IF FOUND THEN
            v_prev_movil := v_prev_driver.movil_number;
            v_prev_driver_name := v_prev_driver.full_name;

            SELECT EXISTS (
                SELECT 1 FROM public.rides
                WHERE driver_id = v_ride.driver_id
                  AND id != p_ride_id
                  AND status IN ('assigned', 'ontheway')
            ) INTO v_prev_has_other_active;
        END IF;
    END IF;

    v_new_movil := v_new_driver.movil_number;
    v_new_driver_name := v_new_driver.full_name;

    -- H. ATOMIC MUTATION 1: LIBERAR MOTOQUERO ANTERIOR (SI NO TIENE OTRA CARRERA ACTIVA)
    IF v_ride.driver_id IS NOT NULL AND NOT v_prev_has_other_active THEN
        UPDATE public.drivers
        SET status = 'available',
            updated_at = NOW()
        WHERE id = v_ride.driver_id;
    END IF;

    -- I. ATOMIC MUTATION 2: OCUPAR NUEVO MOTOQUERO
    UPDATE public.drivers
    SET status = 'busy',
        updated_at = NOW()
    WHERE id = p_new_driver_id;

    -- J. ATOMIC MUTATION 3: ACTUALIZAR CARRERA (PRESERVA DRIVER_ID)
    UPDATE public.rides
    SET driver_id = p_new_driver_id,
        updated_at = NOW()
    WHERE id = p_ride_id;

    -- K. ATOMIC MUTATION 4: REGISTRAR EN public.ride_reassignments
    INSERT INTO public.ride_reassignments (
        ride_id,
        previous_driver_id,
        previous_movil_number,
        new_driver_id,
        new_movil_number,
        reason_category,
        reason_detail,
        reassigned_by,
        created_at
    ) VALUES (
        p_ride_id,
        v_ride.driver_id,
        v_prev_movil,
        p_new_driver_id,
        v_new_movil,
        v_reason_cat_clean,
        CASE WHEN v_detail_trimmed = '' THEN NULL ELSE v_detail_trimmed END,
        v_user_id,
        NOW()
    );

    -- L. ATOMIC MUTATION 5: REGISTRAR EN public.ride_timeline
    v_event_desc := format('Carrera reasignada de Móvil #%s (%s) a Móvil #%s (%s). Motivo: %s',
        COALESCE(v_prev_movil::text, 'S/M'),
        COALESCE(v_prev_driver_name, 'Sin Asignar'),
        v_new_movil,
        v_new_driver_name,
        v_reason_cat_clean
    );
    IF v_detail_trimmed != '' THEN
        v_event_desc := v_event_desc || format('. Detalle: %s', v_detail_trimmed);
    END IF;

    INSERT INTO public.ride_timeline (
        ride_id,
        status_from,
        status_to,
        event_title,
        event_description,
        actor_id,
        created_at
    ) VALUES (
        p_ride_id,
        v_ride.status,
        v_ride.status,
        'Carrera Reasignada',
        v_event_desc,
        v_user_id,
        NOW()
    );

    RETURN jsonb_build_object(
        'success', true,
        'ride_id', p_ride_id,
        'ride_code', v_ride.ride_code,
        'new_driver_id', p_new_driver_id,
        'new_movil_number', v_new_movil,
        'message', format('Carrera %s reasignada exitosamente al Móvil #%s (%s).', v_ride.ride_code, v_new_movil, v_new_driver_name)
    );
END;
$$;

ALTER FUNCTION public.reassign_ride_driver_atomic(UUID, UUID, VARCHAR, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.reassign_ride_driver_atomic(UUID, UUID, VARCHAR, TEXT) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.reassign_ride_driver_atomic(UUID, UUID, VARCHAR, TEXT) TO authenticated;

-- ==============================================================================
-- 2. public.confirm_ride_fare_atomic(UUID, NUMERIC)
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.confirm_ride_fare_atomic(
    p_ride_id UUID,
    p_new_fare NUMERIC
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_user_id UUID;
    v_user_role VARCHAR(50);
    v_ride RECORD;
    v_new_total NUMERIC(10,2);
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL OR auth.role() = 'service_role' THEN
        RAISE EXCEPTION 'Permiso denegado: autenticación humana requerida para confirmar tarifas.'
            USING ERRCODE = '42501';
    END IF;

    IF public.is_active_account() IS NOT TRUE THEN
        RAISE EXCEPTION 'Permiso denegado: cuenta inactiva o sesión revocada.'
            USING ERRCODE = '42501';
    END IF;

    v_user_role := UPPER(COALESCE(public.get_user_role(), ''));
    IF v_user_role = '' OR v_user_role NOT IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR') THEN
        RAISE EXCEPTION 'Permiso denegado: rol no autorizado para confirmar tarifas de carreras.'
            USING ERRCODE = '42501';
    END IF;

    -- 3. Validación de Importe Válido y Finito
    IF p_new_fare IS NULL OR p_new_fare <= 0 OR p_new_fare > 99999.99 THEN
        RETURN jsonb_build_object('success', false, 'error', 'El importe de tarifa debe ser un valor numérico válido y estrictamente mayor a cero.');
    END IF;

    -- 4. Bloqueo Pesimista de la Carrera
    SELECT * INTO v_ride
    FROM public.rides
    WHERE id = p_ride_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'La carrera no existe o fue eliminada.');
    END IF;

    IF v_ride.status = 'cancelled' THEN
        RETURN jsonb_build_object('success', false, 'error', 'No es posible confirmar la tarifa de una carrera cancelada o anulada.');
    END IF;

    -- 5. Validación de Estado de Tarifa Pendiente
    IF v_ride.fare_status != 'pending_confirmation' THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', format('La tarifa de esta carrera ya fue confirmada previamente (Estado tarifario: %s).', v_ride.fare_status)
        );
    END IF;

    -- 6. Cálculo del Total Preservando Recargos Aprobados y Tiempo de Espera
    v_new_total := p_new_fare
        + COALESCE(v_ride.wait_time_cost, 0.00)
        + CASE WHEN v_ride.surcharge_status = 'approved' THEN COALESCE(v_ride.surcharge_amount, 0.00) ELSE 0.00 END;

    -- 7. Mutación Atómica de la Carrera
    UPDATE public.rides
    SET initial_fare = p_new_fare,
        total_fare = v_new_total,
        fare_status = 'confirmed',
        fare_confirmed_by = v_user_id,
        fare_confirmed_at = NOW(),
        updated_at = NOW()
    WHERE id = p_ride_id;

    -- 8. Registro en el Historial de Auditoría (ride_timeline)
    INSERT INTO public.ride_timeline (
        ride_id,
        status_from,
        status_to,
        event_title,
        event_description,
        actor_id,
        created_at
    ) VALUES (
        p_ride_id,
        v_ride.status,
        v_ride.status,
        'Tarifa Cotizada y Confirmada',
        format('Tarifa base confirmada por Central en Bs. %s (Total con recargos: Bs. %s)', p_new_fare::text, v_new_total::text),
        v_user_id,
        NOW()
    );

    RETURN jsonb_build_object(
        'success', true,
        'ride_id', p_ride_id,
        'ride_code', v_ride.ride_code,
        'initial_fare', p_new_fare,
        'total_fare', v_new_total,
        'fare_status', 'confirmed',
        'message', format('Tarifa de la carrera %s confirmada exitosamente en Bs. %s.', v_ride.ride_code, p_new_fare::text)
    );
END;
$$;

ALTER FUNCTION public.confirm_ride_fare_atomic(UUID, NUMERIC) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.confirm_ride_fare_atomic(UUID, NUMERIC) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.confirm_ride_fare_atomic(UUID, NUMERIC) TO authenticated;

-- ==============================================================================
-- 3. public.assign_corporate_favorite_driver_atomic(UUID, UUID)
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.assign_corporate_favorite_driver_atomic(
    p_ride_id UUID,
    p_preferred_driver_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_user_id UUID;
    v_user_role VARCHAR(50);
    v_user_company_id UUID;
    v_root_company_id UUID;
    v_membership RECORD;
    v_ride RECORD;
    v_driver RECORD;
    v_fav_enabled BOOLEAN := FALSE;
    v_is_favorite BOOLEAN := FALSE;
    v_count_ontheway INT := 0;
    v_count_assigned INT := 0;
    v_total_active INT := 0;
    v_event_title TEXT;
    v_event_desc TEXT;
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL OR auth.role() = 'service_role' THEN
        RAISE EXCEPTION 'Permiso denegado: autenticación humana requerida para asignar conductor favorito.'
            USING ERRCODE = '42501';
    END IF;

    IF public.is_active_account() IS NOT TRUE THEN
        RAISE EXCEPTION 'Permiso denegado: cuenta inactiva o sesión revocada.'
            USING ERRCODE = '42501';
    END IF;

    v_user_role := UPPER(COALESCE(public.get_user_role(), ''));
    IF v_user_role = '' OR v_user_role NOT IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR', 'CLIENT_USER') THEN
        RAISE EXCEPTION 'Permiso denegado: rol no autorizado para asignar conductor favorito.'
            USING ERRCODE = '42501';
    END IF;

    -- 3. Bloqueo Pesimista de la Carrera
    SELECT * INTO v_ride
    FROM public.rides
    WHERE id = p_ride_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'assigned', false, 'error', 'La carrera no existe o fue eliminada.');
    END IF;

    IF v_ride.status != 'pending' THEN
        RETURN jsonb_build_object(
            'success', false,
            'assigned', false,
            'error', format('La carrera ya se encuentra en estado ''%s''. Solo pueden asignarse carreras PENDING.', UPPER(v_ride.status))
        );
    END IF;

    IF v_ride.company_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'assigned', false, 'error', 'Esta carrera no tiene empresa corporativa asociada.');
    END IF;

    -- 4. Validación de Multitenancy y Vinculación Corporativa
    IF v_user_role = 'CLIENT_USER' THEN
        SELECT COALESCE(c.parent_company_id, c.id)
        INTO v_root_company_id
        FROM public.companies c
        WHERE c.id = v_ride.company_id;

        IF v_root_company_id IS NULL THEN
            RAISE EXCEPTION 'Permiso denegado: empresa corporativa inválida.'
                USING ERRCODE = '42501';
        END IF;

        SELECT cu.id, cu.corporate_role, cu.root_company_id, cu.customer_id
        INTO v_membership
        FROM public.company_users cu
        WHERE cu.profile_id = v_user_id
          AND cu.is_active = TRUE;

        IF NOT FOUND OR v_membership.root_company_id IS DISTINCT FROM v_root_company_id THEN
            RAISE EXCEPTION 'Permiso denegado: no posee autorización para solicitar asignaciones sobre esta empresa.'
                USING ERRCODE = '42501';
        END IF;

        IF v_membership.corporate_role IS NULL OR v_membership.corporate_role NOT IN ('PRIMARY_ADMIN', 'REQUESTER') THEN
            RAISE EXCEPTION 'Permiso denegado: rol corporativo no autorizado.'
                USING ERRCODE = '42501';
        END IF;

        IF v_membership.corporate_role = 'REQUESTER' THEN
            IF v_ride.customer_id IS DISTINCT FROM v_membership.customer_id THEN
                RAISE EXCEPTION 'Permiso denegado: la carrera no pertenece al solicitante autorizado.'
                    USING ERRCODE = '42501';
            END IF;

            IF v_ride.company_id IS DISTINCT FROM v_root_company_id THEN
                PERFORM 1
                FROM public.company_user_branches cub
                WHERE cub.company_user_id = v_membership.id
                  AND cub.branch_company_id = v_ride.company_id
                  AND cub.status = 'ACTIVE';

                IF NOT FOUND THEN
                    RAISE EXCEPTION 'Permiso denegado: sucursal no asignada al solicitante.'
                        USING ERRCODE = '42501';
                END IF;
            END IF;
        END IF;

        v_user_company_id := v_ride.company_id;
    ELSE
        -- Personal administrativo de MotoJAT (SUPERADMIN, ADMIN, SUPERVISOR, OPERATOR)
        v_user_company_id := v_ride.company_id;
    END IF;

    -- 5. Validación de Política de Empresa (Switch favorite_drivers_enabled)
    SELECT favorite_drivers_enabled INTO v_fav_enabled
    FROM public.companies
    WHERE id = v_user_company_id;

    IF NOT COALESCE(v_fav_enabled, FALSE) THEN
        RETURN jsonb_build_object(
            'success', false,
            'assigned', false,
            'error', 'La empresa no tiene habilitada la selección de motoqueros favoritos.'
        );
    END IF;

    -- 6. Validación de Lista de Favoritos Activos de la Empresa
    SELECT EXISTS (
        SELECT 1
        FROM public.company_favorite_drivers
        WHERE company_id = v_user_company_id
          AND driver_id = p_preferred_driver_id
          AND is_active = TRUE
    ) INTO v_is_favorite;

    IF NOT v_is_favorite THEN
        RETURN jsonb_build_object(
            'success', false,
            'assigned', false,
            'error', 'El motoquero solicitado no figura en la lista de favoritos activos de su empresa.'
        );
    END IF;

    -- 7. Bloqueo Pesimista del Conductor y Validación de Existencia
    SELECT d.id, d.movil_number, d.status, p.full_name
    INTO v_driver
    FROM public.drivers d
    JOIN public.profiles p ON d.profile_id = p.id
    WHERE d.id = p_preferred_driver_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'assigned', false, 'error', 'El motoquero seleccionado no existe.');
    END IF;

    -- 8. Caso Especial: Tarifa Pendiente de Confirmación
    IF v_ride.fare_status = 'pending_confirmation' THEN
        INSERT INTO public.ride_timeline (
            ride_id,
            status_from,
            status_to,
            event_title,
            event_description,
            actor_id,
            created_at
        ) VALUES (
            p_ride_id,
            'pending',
            'pending',
            'Preferencia de Motoquero Registrada',
            format('Cliente solicitó a Móvil #%s (%s). Asignación diferida a la confirmación de cotización por Central.', v_driver.movil_number, v_driver.full_name),
            v_user_id,
            NOW()
        );

        RETURN jsonb_build_object(
            'success', true,
            'assigned', false,
            'fare_pending', true,
            'preferred_driver_id', p_preferred_driver_id,
            'movil_number', v_driver.movil_number,
            'message', 'Preferencia de motoquero registrada. La asignación se completará tras la confirmación de tarifa por Central.'
        );
    END IF;

    -- 9. Evaluación de Disponibilidad del Conductor (Baja u Offline)
    IF v_driver.status IN ('baja', 'offline') THEN
        INSERT INTO public.ride_timeline (
            ride_id,
            status_from,
            status_to,
            event_title,
            event_description,
            actor_id,
            created_at
        ) VALUES (
            p_ride_id,
            'pending',
            'pending',
            'Preferencia no asignada (Conductor no disponible)',
            format('Móvil favorito #%s (%s) no disponible (estado: %s). Carrera queda en espera de despacho por Central.', v_driver.movil_number, v_driver.full_name, UPPER(v_driver.status)),
            v_user_id,
            NOW()
        );

        RETURN jsonb_build_object(
            'success', true,
            'assigned', false,
            'reason', 'driver_unavailable',
            'driver_status', v_driver.status,
            'message', format('El motoquero favorito Móvil #%s no se encuentra disponible (%s). La carrera quedó registrada en Central para despacho asistido.', v_driver.movil_number, v_driver.status)
        );
    END IF;

    -- 10. Evaluación de Capacidad Operativa Pesimista (Máx. 1 assigned, máx. 2 total activo)
    SELECT
        COUNT(*) FILTER (WHERE status = 'ontheway'),
        COUNT(*) FILTER (WHERE status = 'assigned')
    INTO v_count_ontheway, v_count_assigned
    FROM public.rides
    WHERE driver_id = p_preferred_driver_id;

    v_total_active := v_count_ontheway + v_count_assigned;

    IF v_count_assigned >= 1 OR v_total_active >= 2 THEN
        INSERT INTO public.ride_timeline (
            ride_id,
            status_from,
            status_to,
            event_title,
            event_description,
            actor_id,
            created_at
        ) VALUES (
            p_ride_id,
            'pending',
            'pending',
            'Preferencia no asignada (Capacidad completa)',
            format('Móvil favorito #%s (%s) con capacidad completa (%s carreras activas). Carrera queda para asignación Central.', v_driver.movil_number, v_driver.full_name, v_total_active),
            v_user_id,
            NOW()
        );

        RETURN jsonb_build_object(
            'success', true,
            'assigned', false,
            'reason', 'capacity_full',
            'message', format('El motoquero favorito Móvil #%s tiene su capacidad completa en este momento. La carrera quedó en cola de Central para despacho.', v_driver.movil_number)
        );
    END IF;

    -- 11. Mutación Atómica 1: Asignar Carrera al Conductor
    UPDATE public.rides
    SET driver_id = p_preferred_driver_id,
        status = 'assigned',
        updated_at = NOW()
    WHERE id = p_ride_id;

    -- 12. Mutación Atómica 2: Marcar Estado del Motoquero a Busy
    UPDATE public.drivers
    SET status = 'busy',
        updated_at = NOW()
    WHERE id = p_preferred_driver_id;

    -- 13. Mutación Atómica 3: Registrar Evento en ride_timeline
    IF v_count_ontheway > 0 THEN
        v_event_title := 'Motoquero Favorito Preasignado';
        v_event_desc := format('Preasignado a Móvil favorito #%s (%s) — Carrera en espera', v_driver.movil_number, v_driver.full_name);
    ELSE
        v_event_title := 'Motoquero Favorito Asignado';
        v_event_desc := format('Asignado a Móvil favorito #%s (%s)', v_driver.movil_number, v_driver.full_name);
    END IF;

    INSERT INTO public.ride_timeline (
        ride_id,
        status_from,
        status_to,
        event_title,
        event_description,
        actor_id,
        created_at
    ) VALUES (
        p_ride_id,
        'pending',
        'assigned',
        v_event_title,
        v_event_desc,
        v_user_id,
        NOW()
    );

    RETURN jsonb_build_object(
        'success', true,
        'assigned', true,
        'driver_id', p_preferred_driver_id,
        'movil_number', v_driver.movil_number,
        'driver_name', v_driver.full_name,
        'message', format('Motoquero favorito Móvil #%s asignado exitosamente.', v_driver.movil_number)
    );
END;
$$;

ALTER FUNCTION public.assign_corporate_favorite_driver_atomic(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.assign_corporate_favorite_driver_atomic(UUID, UUID) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.assign_corporate_favorite_driver_atomic(UUID, UUID) TO authenticated;

COMMIT;
