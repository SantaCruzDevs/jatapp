-- ==============================================================================
-- MIGRATION: 20261215000002_f03_b_rpc_authorization_hardening.sql
-- PURPOSE (FASE 03 - BLOQUE B / SEC-F02-02, SEC-F02-03, NULL NOT IN):
--   Endurecer las 4 RPCs de negocio:
--     1. public.assign_ride_driver_atomic(UUID, UUID)
--     2. public.update_ride_status_atomic(UUID, VARCHAR, VARCHAR, TEXT)
--     3. public.request_ride_surcharge_atomic(UUID, NUMERIC, TEXT)
--     4. public.create_driver_settlement_atomic(UUID, TIMESTAMPTZ, NUMERIC, NUMERIC, NUMERIC, TEXT, VARCHAR, TEXT)
--
--   Contrato de seguridad (mínimo privilegio):
--     - Rechazar auth.uid() IS NULL (incluye anon, service_role y contexto desconocido) con 42501.
--     - Exigir public.is_active_account() IS TRUE (valida is_active y iat >= token_valid_after).
--     - Exigir public.get_user_role() válido (sin fallback NULL -> OPERATOR, sin NULL NOT IN).
--     - Prohibido usar current_user = 'postgres' como autorización.
--     - REVOKE ALL FROM PUBLIC, anon, service_role; GRANT EXECUTE TO authenticated.
--     - Preservar 100% de las reglas operativas y financieras 80/20 existentes.
-- ==============================================================================

BEGIN;

-- ==============================================================================
-- 1. public.assign_ride_driver_atomic(UUID, UUID)
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.assign_ride_driver_atomic(
    p_ride_id UUID,
    p_driver_id UUID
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
    v_driver RECORD;
    v_count_ontheway INT := 0;
    v_count_assigned INT := 0;
    v_total_active INT := 0;
    v_event_title TEXT;
    v_event_desc TEXT;
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Permiso denegado: autenticación requerida para asignar carreras.'
            USING ERRCODE = '42501';
    END IF;

    IF public.is_active_account() IS NOT TRUE THEN
        RAISE EXCEPTION 'Permiso denegado: cuenta inactiva o sesión revocada.'
            USING ERRCODE = '42501';
    END IF;

    v_user_role := UPPER(COALESCE(public.get_user_role(), ''));
    IF v_user_role = '' OR v_user_role NOT IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR') THEN
        RAISE EXCEPTION 'Permiso denegado: rol no autorizado para asignar carreras.'
            USING ERRCODE = '42501';
    END IF;

    -- C. BLOQUEO PESIMISTA DE LA CARRERA
    SELECT * INTO v_ride
    FROM public.rides
    WHERE id = p_ride_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'La carrera no existe o fue eliminada.');
    END IF;

    IF v_ride.status != 'pending' THEN
        RETURN jsonb_build_object('success', false, 'error', format('No se puede asignar conductor a una carrera en estado ''%s''. Debe estar PENDING.', UPPER(v_ride.status)));
    END IF;

    -- D. BLOQUEO PESIMISTA DEL MOTOQUERO Y VALIDACIÓN DE ESTADO
    SELECT d.id, d.movil_number, d.status, p.full_name
    INTO v_driver
    FROM public.drivers d
    JOIN public.profiles p ON d.profile_id = p.id
    WHERE d.id = p_driver_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'El conductor seleccionado no existe.');
    END IF;

    IF v_driver.status = 'baja' THEN
        RETURN jsonb_build_object('success', false, 'error', 'El conductor seleccionado está inactivo o dado de baja.');
    ELSIF v_driver.status = 'offline' THEN
        RETURN jsonb_build_object('success', false, 'error', 'El motoquero seleccionado se encuentra fuera de línea (offline).');
    END IF;

    -- E. EVALUACIÓN DE CAPACIDAD OPERATIVA (MÁXIMO 1 ONTHEWAY + MÁXIMO 1 ASSIGNED = MÁXIMO 2 TOTAL)
    SELECT
        COUNT(*) FILTER (WHERE status = 'ontheway'),
        COUNT(*) FILTER (WHERE status = 'assigned')
    INTO v_count_ontheway, v_count_assigned
    FROM public.rides
    WHERE driver_id = p_driver_id;

    v_total_active := v_count_ontheway + v_count_assigned;

    IF v_count_assigned >= 1 THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'El motoquero seleccionado ya tiene una carrera en espera. No puede recibir más carreras.'
        );
    END IF;

    IF v_total_active >= 2 THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Capacidad máxima alcanzada. El motoquero ya cuenta con una carrera en curso y una carrera en espera (máximo 2 carreras simultáneas).'
        );
    END IF;

    -- F. MUTACIÓN ATÓMICA 1: ACTUALIZAR CARRERA A ASSIGNED
    UPDATE public.rides
    SET driver_id = p_driver_id,
        status = 'assigned',
        updated_at = NOW()
    WHERE id = p_ride_id;

    -- G. MUTACIÓN ATÓMICA 2: MARCAR ESTADO DEL MOTOQUERO A BUSY
    UPDATE public.drivers
    SET status = 'busy',
        updated_at = NOW()
    WHERE id = p_driver_id;

    -- H. MUTACIÓN ATÓMICA 3: REGISTRAR EVENTO EN RIDE_TIMELINE
    IF v_count_ontheway > 0 THEN
        v_event_title := 'Motoquero Preasignado';
        v_event_desc := format('Preasignado a Móvil #%s (%s) — Carrera en espera', v_driver.movil_number, v_driver.full_name);
    ELSE
        v_event_title := 'Motoquero Asignado';
        v_event_desc := format('Asignado a Móvil #%s (%s)', v_driver.movil_number, v_driver.full_name);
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
        'ride_id', p_ride_id,
        'driver_id', p_driver_id,
        'movil_number', v_driver.movil_number,
        'is_preassignment', (v_count_ontheway > 0),
        'message', format('Carrera %s asignada exitosamente al Móvil #%s (%s).', v_ride.ride_code, v_driver.movil_number, v_driver.full_name)
    );
END;
$$;

ALTER FUNCTION public.assign_ride_driver_atomic(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.assign_ride_driver_atomic(UUID, UUID) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.assign_ride_driver_atomic(UUID, UUID) TO authenticated;

-- ==============================================================================
-- 2. public.update_ride_status_atomic(UUID, VARCHAR, VARCHAR, TEXT)
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.update_ride_status_atomic(
    p_ride_id UUID,
    p_new_status VARCHAR(50),
    p_payment_method VARCHAR(50) DEFAULT NULL,
    p_reason TEXT DEFAULT NULL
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
    v_driver_id UUID;
    v_effective_payment VARCHAR(50);
    v_final_code TEXT;
    v_is_eligible BOOLEAN := FALSE;
    v_contract_res RECORD;
    v_customer_uses_ticket BOOLEAN;
    v_customer_is_active BOOLEAN;
    v_has_other_active_rides BOOLEAN := FALSE;
    v_event_title TEXT;
    v_today DATE;
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Permiso denegado: autenticación requerida para actualizar estado de carrera.'
            USING ERRCODE = '42501';
    END IF;

    IF public.is_active_account() IS NOT TRUE THEN
        RAISE EXCEPTION 'Permiso denegado: cuenta inactiva o sesión revocada.'
            USING ERRCODE = '42501';
    END IF;

    v_user_role := UPPER(COALESCE(public.get_user_role(), ''));
    IF v_user_role = '' OR v_user_role NOT IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR', 'DRIVER') THEN
        RAISE EXCEPTION 'Permiso denegado: rol no autorizado para modificar estado de carrera.'
            USING ERRCODE = '42501';
    END IF;

    SELECT * INTO v_ride
    FROM public.rides
    WHERE id = p_ride_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'La carrera no existe o fue eliminada.');
    END IF;

    IF v_user_role = 'DRIVER' THEN
        SELECT id INTO v_driver_id
        FROM public.drivers
        WHERE profile_id = v_user_id;

        IF v_driver_id IS NULL OR v_ride.driver_id IS NULL OR v_ride.driver_id != v_driver_id THEN
            RAISE EXCEPTION 'Permiso denegado: no está autorizado a modificar esta carrera.'
                USING ERRCODE = '42501';
        END IF;

        IF v_ride.status = 'assigned' AND p_new_status = 'completed' THEN
            RETURN jsonb_build_object('success', false, 'error', 'El motoquero debe iniciar la carrera (''En Camino'') antes de poder finalizarla.');
        END IF;

        IF p_new_status = 'cancelled' THEN
            RAISE EXCEPTION 'Permiso denegado: el motoquero no está autorizado a cancelar o anular carreras.'
                USING ERRCODE = '42501';
        END IF;
    END IF;

    IF p_new_status = 'ontheway' THEN
        IF v_ride.driver_id IS NULL THEN
            RETURN jsonb_build_object('success', false, 'error', 'No se puede iniciar una carrera que no tiene conductor asignado.');
        END IF;

        PERFORM 1 FROM public.drivers WHERE id = v_ride.driver_id FOR UPDATE;

        IF EXISTS (
            SELECT 1 FROM public.rides
            WHERE driver_id = v_ride.driver_id AND status = 'ontheway' AND id != p_ride_id
        ) THEN
            RETURN jsonb_build_object(
                'success', false,
                'error', 'Capacidad operativa excedida: El motoquero ya tiene una carrera en curso (En Camino). Debe finalizarla antes de iniciar una nueva.'
            );
        END IF;
    END IF;

    IF v_ride.status = 'pending' AND p_new_status NOT IN ('assigned', 'cancelled') THEN
        RETURN jsonb_build_object('success', false, 'error', format('Transición de estado inválida: No es posible cambiar de ''%s'' a ''%s''.', UPPER(v_ride.status), UPPER(p_new_status)));
    ELSIF v_ride.status = 'assigned' AND p_new_status NOT IN ('ontheway', 'completed', 'cancelled') THEN
        RETURN jsonb_build_object('success', false, 'error', format('Transición de estado inválida: No es posible cambiar de ''%s'' a ''%s''.', UPPER(v_ride.status), UPPER(p_new_status)));
    ELSIF v_ride.status = 'ontheway' AND p_new_status NOT IN ('completed', 'cancelled') THEN
        RETURN jsonb_build_object('success', false, 'error', format('Transición de estado inválida: No es posible cambiar de ''%s'' a ''%s''.', UPPER(v_ride.status), UPPER(p_new_status)));
    ELSIF v_ride.status IN ('completed', 'cancelled') THEN
        RETURN jsonb_build_object('success', false, 'error', format('Transición de estado inválida: No es posible cambiar de ''%s'' a ''%s''.', UPPER(v_ride.status), UPPER(p_new_status)));
    END IF;

    IF p_new_status IN ('ontheway', 'completed') THEN
        IF v_ride.fare_status = 'pending_confirmation' THEN
            RETURN jsonb_build_object('success', false, 'error', 'Operación bloqueada: La tarifa de la carrera está pendiente de cotización y confirmación por Central.');
        END IF;
        IF COALESCE(v_ride.total_fare, 0.00) <= 0 THEN
            RETURN jsonb_build_object('success', false, 'error', 'Operación bloqueada: La tarifa total de la carrera debe ser estrictamente mayor a 0.00 Bs.');
        END IF;
    END IF;

    IF p_new_status = 'completed' AND v_ride.surcharge_status = 'pending' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Existe un sobrecargo pendiente de aprobación. El operador debe aprobarlo o rechazarlo antes de finalizar la carrera.');
    END IF;

    IF p_new_status = 'cancelled' AND (p_reason IS NULL OR trim(p_reason) = '') THEN
        RETURN jsonb_build_object('success', false, 'error', 'El motivo de cancelación o anulación es obligatorio.');
    END IF;

    -- I. ELEGIBILIDAD TICKET CANÓNICA (con herencia Matriz -> Sucursal y prórroga operativa)
    v_effective_payment := COALESCE(p_payment_method, v_ride.payment_method, 'Efectivo');
    v_today := (NOW() AT TIME ZONE 'America/La_Paz')::DATE;

    IF p_new_status = 'completed' AND v_effective_payment = 'Ticket' THEN
        IF v_ride.company_id IS NOT NULL THEN
            SELECT ticket_allowed, block_reason, warning_message
            INTO v_contract_res
            FROM public._resolve_effective_company_contract_internal(v_ride.company_id, v_today, 0);

            IF COALESCE(v_contract_res.ticket_allowed, FALSE) THEN
                v_is_eligible := TRUE;
            END IF;
        ELSIF v_ride.customer_id IS NOT NULL THEN
            SELECT COALESCE(uses_ticket_contract, FALSE), COALESCE(is_active, TRUE)
            INTO v_customer_uses_ticket, v_customer_is_active
            FROM public.customers
            WHERE id = v_ride.customer_id;

            IF v_customer_uses_ticket AND v_customer_is_active THEN
                v_is_eligible := TRUE;
            END IF;
        END IF;

        IF NOT v_is_eligible THEN
            RETURN jsonb_build_object(
                'success', false,
                'error', COALESCE(
                    NULLIF(TRIM(v_contract_res.warning_message), ''),
                    'Este cliente no tiene contrato vigente con MotoJAT. No se puede cobrar esta carrera mediante Ticket. Selecciona Efectivo o QR.'
                )
            );
        END IF;
    END IF;

    v_final_code := v_ride.ride_code;
    IF p_new_status = 'completed' THEN
        IF v_effective_payment = 'Ticket' THEN
            IF v_final_code LIKE 'JAT-%' OR v_final_code LIKE 'TC-%' OR v_final_code LIKE 'SJ-%' OR v_final_code LIKE 'OFF-%' THEN
                v_final_code := REPLACE(REPLACE(REPLACE(v_final_code, 'JAT-', 'TK-'), 'TC-', 'TK-'), 'SJ-', 'TK-');
            END IF;
        ELSE
            IF v_final_code LIKE 'JAT-%' OR v_final_code LIKE 'TC-%' OR v_final_code LIKE 'OFF-%' THEN
                v_final_code := REPLACE(REPLACE(v_final_code, 'JAT-', 'SJ-'), 'TC-', 'SJ-');
            END IF;
        END IF;
    END IF;

    UPDATE public.rides
    SET status = p_new_status,
        payment_method = v_effective_payment,
        ride_code = v_final_code,
        cancelled_at = CASE WHEN p_new_status = 'cancelled' THEN NOW() ELSE cancelled_at END,
        cancelled_by = CASE WHEN p_new_status = 'cancelled' THEN v_user_id ELSE cancelled_by END,
        cancellation_reason = CASE WHEN p_new_status = 'cancelled' THEN trim(p_reason) ELSE cancellation_reason END,
        updated_at = NOW()
    WHERE id = p_ride_id;

    IF p_new_status = 'completed' AND v_effective_payment = 'Ticket' AND v_ride.driver_id IS NOT NULL THEN
        INSERT INTO public.corporate_tickets (
            ride_id, driver_id, amount, ticket_code, status, created_at, updated_at
        ) VALUES (
            p_ride_id, v_ride.driver_id, COALESCE(v_ride.total_fare, 0.00), v_final_code, 'pending', NOW(), NOW()
        ) ON CONFLICT (ride_id) DO UPDATE
        SET ticket_code = EXCLUDED.ticket_code,
            status = 'pending',
            updated_at = NOW();
    END IF;

    IF p_new_status IN ('completed', 'cancelled') AND v_ride.driver_id IS NOT NULL THEN
        SELECT EXISTS (
            SELECT 1 FROM public.rides
            WHERE driver_id = v_ride.driver_id AND id != p_ride_id AND status IN ('assigned', 'ontheway')
        ) INTO v_has_other_active_rides;

        IF NOT v_has_other_active_rides THEN
            UPDATE public.drivers
            SET status = 'available', updated_at = NOW()
            WHERE id = v_ride.driver_id;
        END IF;
    END IF;

    IF p_new_status = 'completed' THEN
        IF v_user_role = 'DRIVER' THEN v_event_title := 'Servicio Completado — Motoquero';
        ELSIF v_ride.status = 'assigned' THEN v_event_title := 'Servicio Completado — Central (Contingencia)';
        ELSE v_event_title := 'Servicio Completado — Central';
        END IF;
    ELSIF p_new_status = 'cancelled' THEN v_event_title := 'Carrera Cancelada / Anulada';
    ELSIF p_new_status = 'ontheway' THEN v_event_title := 'En Camino / En Curso';
    ELSIF p_new_status = 'assigned' THEN v_event_title := 'Motoquero Asignado';
    ELSE v_event_title := 'Estado cambiado a ' || UPPER(p_new_status);
    END IF;

    INSERT INTO public.ride_timeline (
        ride_id, status_from, status_to, event_title, event_description, actor_id, created_at
    ) VALUES (
        p_ride_id, v_ride.status, p_new_status, v_event_title,
        CASE
            WHEN p_new_status = 'cancelled' THEN 'Motivo: ' || trim(p_reason)
            WHEN p_new_status = 'completed' THEN format('Finalizada vía %s. Código: %s', v_effective_payment, v_final_code)
            ELSE format('Transición de %s a %s', UPPER(v_ride.status), UPPER(p_new_status))
        END,
        v_user_id, NOW()
    );

    RETURN jsonb_build_object(
        'success', true,
        'ride_id', p_ride_id,
        'ride_code', v_final_code,
        'status', p_new_status,
        'payment_method', v_effective_payment,
        'message', format('Estado de carrera %s actualizado exitosamente a %s.', v_final_code, UPPER(p_new_status))
    );
END;
$$;

ALTER FUNCTION public.update_ride_status_atomic(UUID, VARCHAR, VARCHAR, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.update_ride_status_atomic(UUID, VARCHAR, VARCHAR, TEXT) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.update_ride_status_atomic(UUID, VARCHAR, VARCHAR, TEXT) TO authenticated;

-- ==============================================================================
-- 3. public.request_ride_surcharge_atomic(UUID, NUMERIC, TEXT)
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.request_ride_surcharge_atomic(
    p_ride_id UUID,
    p_amount NUMERIC,
    p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_user_id UUID;
    v_user_role VARCHAR(50);
    v_driver_id UUID;
    v_ride RECORD;
    v_clean_reason TEXT;
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Permiso denegado: autenticación requerida para solicitar sobrecargos.'
            USING ERRCODE = '42501';
    END IF;

    IF public.is_active_account() IS NOT TRUE THEN
        RAISE EXCEPTION 'Permiso denegado: cuenta inactiva o sesión revocada.'
            USING ERRCODE = '42501';
    END IF;

    v_user_role := UPPER(COALESCE(public.get_user_role(), ''));
    IF v_user_role IS DISTINCT FROM 'DRIVER' THEN
        RAISE EXCEPTION 'Permiso denegado: solo los conductores pueden solicitar sobrecargos.'
            USING ERRCODE = '42501';
    END IF;

    -- 3. Resolución de identidad del conductor asignado
    SELECT id INTO v_driver_id
    FROM public.drivers
    WHERE profile_id = v_user_id;

    IF v_driver_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Perfil de conductor no encontrado para el usuario actual.');
    END IF;

    -- 4. Validación estricta de parámetros de entrada
    IF p_amount IS NULL OR p_amount <= 0.00 THEN
        RETURN jsonb_build_object('success', false, 'error', 'El monto del sobrecargo debe ser un valor positivo mayor a 0.');
    END IF;

    IF p_amount > 5000.00 THEN
        RETURN jsonb_build_object('success', false, 'error', 'El monto del sobrecargo excede el límite máximo permitido por operación (Bs. 5,000.00).');
    END IF;

    v_clean_reason := TRIM(COALESCE(p_reason, ''));
    IF v_clean_reason = '' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Debe especificar un motivo válido para el sobrecargo solicitado.');
    END IF;

    -- 5. Bloqueo pesimista de fila y lectura del expediente de la carrera
    SELECT * INTO v_ride
    FROM public.rides
    WHERE id = p_ride_id
    FOR UPDATE;

    IF v_ride.id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'La carrera no existe.');
    END IF;

    -- 6. Verificación de asignación del móvil a la carrera
    IF v_ride.driver_id IS DISTINCT FROM v_driver_id THEN
        RAISE EXCEPTION 'Permiso denegado: el conductor no está asignado a esta carrera.'
            USING ERRCODE = '42501';
    END IF;

    -- 7. Verificación del ciclo de vida de la carrera (solo en ejecución activa)
    IF v_ride.status NOT IN ('assigned', 'ontheway') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Solo se pueden solicitar sobrecargos en carreras activas (asignadas o en camino).');
    END IF;

    -- 8. Control estricto de transición de estado de sobrecargo (sin solicitudes concurrentes ni auto-aprobación)
    IF v_ride.surcharge_status = 'pending' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Ya existe una solicitud de sobrecargo pendiente de resolución por Central.');
    ELSIF v_ride.surcharge_status = 'approved' THEN
        RETURN jsonb_build_object('success', false, 'error', 'El sobrecargo de esta carrera ya fue aprobado por Central y no puede ser modificado.');
    ELSIF v_ride.surcharge_status = 'rejected' THEN
        RETURN jsonb_build_object('success', false, 'error', 'La solicitud de sobrecargo anterior fue rechazada por Central. No se puede solicitar otro recargo por esta vía.');
    ELSIF v_ride.surcharge_status IS NOT NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Estado previo de sobrecargo no válido para una nueva solicitud.');
    END IF;

    -- 9. Mutación atómica en public.rides
    UPDATE public.rides
    SET
        surcharge_amount = p_amount,
        surcharge_reason = v_clean_reason,
        surcharge_status = 'pending',
        updated_at = NOW()
    WHERE id = p_ride_id;

    -- 10. Inserción atómica del evento de auditoría en ride_timeline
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
        'Sobrecargo Solicitado',
        FORMAT('Solicitado sobrecargo de Bs. %s — Motivo: %s', TO_CHAR(p_amount, 'FM999999990.00'), v_clean_reason),
        v_user_id,
        NOW()
    );

    RETURN jsonb_build_object(
        'success', true,
        'message', 'Sobrecargo solicitado exitosamente.',
        'ride_id', p_ride_id,
        'surcharge_amount', p_amount,
        'surcharge_status', 'pending'
    );
END;
$$;

ALTER FUNCTION public.request_ride_surcharge_atomic(UUID, NUMERIC, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.request_ride_surcharge_atomic(UUID, NUMERIC, TEXT) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.request_ride_surcharge_atomic(UUID, NUMERIC, TEXT) TO authenticated;

-- ==============================================================================
-- 4. public.create_driver_settlement_atomic(...)
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.create_driver_settlement_atomic(
    p_driver_id UUID,
    p_cutoff_at TIMESTAMPTZ,
    p_driver_commission_pct NUMERIC DEFAULT 80.00,
    p_bonus_amount NUMERIC DEFAULT 0.00,
    p_discount_amount NUMERIC DEFAULT 0.00,
    p_discount_reason TEXT DEFAULT NULL,
    p_status VARCHAR DEFAULT 'closed',
    p_idempotency_key TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_user_id UUID;
    v_user_role VARCHAR;
    v_settlement_id UUID;
    v_existing_id UUID;
    v_existing_fp TEXT;
    v_fingerprint TEXT;
    v_idem_key TEXT;
    v_mode TEXT;
    v_total_rides INT;
    v_gross_amount NUMERIC(10,2);
    v_cash_collected NUMERIC(10,2);
    v_qr_collected NUMERIC(10,2);
    v_ticket_collected NUMERIC(10,2);
    v_driver_base_share NUMERIC(10,2);
    v_central_commission_amount NUMERIC(10,2);
    v_central_commission_pct NUMERIC(5,2);
    v_gross_net_balance NUMERIC(10,2);
    v_final_net_balance NUMERIC(10,2);
    v_result_type VARCHAR(30);
    v_initial_payment_status VARCHAR(30);
    v_min_created_at TIMESTAMPTZ;
    v_max_created_at TIMESTAMPTZ;
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Permiso denegado: autenticación requerida para crear liquidaciones financieras.'
            USING ERRCODE = '42501';
    END IF;

    IF public.is_active_account() IS NOT TRUE THEN
        RAISE EXCEPTION 'Permiso denegado: cuenta inactiva o sesión revocada.'
            USING ERRCODE = '42501';
    END IF;

    -- Cierre explícito del bug NULL NOT IN (...): rechazar NULL/vacío y roles fuera de RBAC
    v_user_role := UPPER(COALESCE(public.get_user_role(), ''));
    IF v_user_role = '' OR v_user_role NOT IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR') THEN
        RAISE EXCEPTION 'Permiso denegado: no tiene permisos para crear liquidaciones financieras (Rol actual: %).', NULLIF(v_user_role, '')
            USING ERRCODE = '42501';
    END IF;

    IF p_driver_commission_pct < 0 OR p_driver_commission_pct > 100 THEN
        RAISE EXCEPTION 'El porcentaje del motoquero debe estar entre 0 y 100.';
    END IF;
    IF p_bonus_amount < 0 THEN
        RAISE EXCEPTION 'El bono no puede ser negativo.';
    END IF;
    IF p_discount_amount < 0 THEN
        RAISE EXCEPTION 'El descuento no puede ser negativo.';
    END IF;
    IF p_discount_amount > 0 AND (p_discount_reason IS NULL OR length(trim(p_discount_reason)) = 0) THEN
        RAISE EXCEPTION 'El motivo del descuento es obligatorio cuando se aplica un descuento.';
    END IF;
    IF p_status NOT IN ('draft', 'closed') THEN
        RAISE EXCEPTION 'El estado inicial debe ser draft o closed.';
    END IF;

    v_idem_key := NULLIF(trim(p_idempotency_key), '');
    v_mode := CASE WHEN p_status = 'draft' THEN 'create_draft' ELSE 'create_closed' END;
    v_fingerprint := encode(
        sha256(convert_to(concat_ws('|',
            v_mode,
            p_driver_id::text,
            p_cutoff_at::text,
            ROUND(p_driver_commission_pct, 2)::text,
            ROUND(p_bonus_amount, 2)::text,
            ROUND(p_discount_amount, 2)::text,
            COALESCE(trim(p_discount_reason), '')
        ), 'UTF8')),
        'hex'
    );

    -- Orden estricto de idempotencia (dominio compartido de creación)
    IF v_idem_key IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock(hashtext('driver_settlement_create_idem:' || v_idem_key));
        SELECT id, request_fingerprint
        INTO v_existing_id, v_existing_fp
        FROM public.driver_settlements
        WHERE idempotency_key = v_idem_key;

        IF v_existing_id IS NOT NULL THEN
            IF v_existing_fp IS DISTINCT FROM v_fingerprint THEN
                RAISE EXCEPTION 'La clave de idempotencia ya fue utilizada con parámetros o modo diferentes.';
            END IF;
            RETURN v_existing_id;
        END IF;
    END IF;

    PERFORM id
    FROM public.rides
    WHERE driver_id = p_driver_id
      AND status = 'completed'
      AND is_settled = FALSE
      AND created_at <= p_cutoff_at
    FOR UPDATE;

    SELECT
        COUNT(*),
        COALESCE(SUM(total_fare), 0.00),
        COALESCE(SUM(ROUND(total_fare * (p_driver_commission_pct / 100.00), 2)), 0.00),
        COALESCE(SUM(total_fare) FILTER (WHERE payment_method = 'Efectivo'), 0.00),
        COALESCE(SUM(total_fare) FILTER (WHERE payment_method = 'QR'), 0.00),
        COALESCE(SUM(total_fare) FILTER (WHERE payment_method = 'Ticket'), 0.00),
        MIN(created_at),
        MAX(created_at)
    INTO
        v_total_rides,
        v_gross_amount,
        v_driver_base_share,
        v_cash_collected,
        v_qr_collected,
        v_ticket_collected,
        v_min_created_at,
        v_max_created_at
    FROM public.rides
    WHERE driver_id = p_driver_id
      AND status = 'completed'
      AND is_settled = FALSE
      AND created_at <= p_cutoff_at;

    IF v_total_rides = 0 THEN
        RAISE EXCEPTION 'No se encontraron carreras completadas pendientes de liquidar para este conductor hasta el momento de corte.';
    END IF;

    v_central_commission_pct := 100.00 - p_driver_commission_pct;
    v_central_commission_amount := v_gross_amount - v_driver_base_share;
    v_gross_net_balance := v_driver_base_share - v_cash_collected - v_qr_collected;

    IF v_gross_net_balance < -0.009 AND p_bonus_amount > 0 THEN
        RAISE EXCEPTION 'No se pueden otorgar bonos cuando el saldo base es negativo (modo rendición).';
    END IF;

    v_final_net_balance := v_gross_net_balance + p_bonus_amount - p_discount_amount;

    IF v_final_net_balance > 0.009 THEN
        v_result_type := 'motojat_paga';
        v_initial_payment_status := 'pending_payment';
    ELSIF v_final_net_balance < -0.009 THEN
        v_result_type := 'motoquero_rinde';
        v_initial_payment_status := 'pending_rendition';
    ELSE
        v_result_type := 'conciliado';
        v_initial_payment_status := 'not_applicable';
    END IF;

    INSERT INTO public.driver_settlements (
        driver_id, cutoff_at, period_start, period_end, total_rides, gross_amount,
        central_commission_pct, central_commission_amount, driver_payout_amount,
        driver_commission_pct, driver_base_share, cash_collected, qr_collected,
        ticket_collected, bonus_amount, discount_amount, discount_reason,
        final_net_balance, result_type, settlement_status, payment_status,
        created_by, settled_by, idempotency_key, request_fingerprint
    ) VALUES (
        p_driver_id, p_cutoff_at, v_min_created_at, v_max_created_at, v_total_rides, v_gross_amount,
        v_central_commission_pct, v_central_commission_amount, v_driver_base_share,
        p_driver_commission_pct, v_driver_base_share, v_cash_collected, v_qr_collected,
        v_ticket_collected, p_bonus_amount, p_discount_amount, p_discount_reason,
        v_final_net_balance, v_result_type, p_status, v_initial_payment_status,
        v_user_id, v_user_id, v_idem_key, v_fingerprint
    ) RETURNING id INTO v_settlement_id;

    IF p_status = 'closed' THEN
        INSERT INTO public.driver_settlement_items (
            settlement_id, ride_id, fare_amount_snapshot, driver_pct_snapshot,
            driver_share_snapshot, payment_method_snapshot, ticket_id, ride_created_at, is_voided
        )
        SELECT
            v_settlement_id, r.id, r.total_fare, p_driver_commission_pct,
            ROUND(r.total_fare * (p_driver_commission_pct / 100.00), 2),
            r.payment_method, t.id, r.created_at, FALSE
        FROM public.rides r
        LEFT JOIN public.corporate_tickets t ON t.ride_id = r.id
        WHERE r.driver_id = p_driver_id
          AND r.status = 'completed'
          AND r.is_settled = FALSE
          AND r.created_at <= p_cutoff_at;

        UPDATE public.rides
        SET is_settled = TRUE, settlement_id = v_settlement_id
        WHERE driver_id = p_driver_id
          AND status = 'completed'
          AND is_settled = FALSE
          AND created_at <= p_cutoff_at;

        UPDATE public.corporate_tickets
        SET status = 'settled', settlement_id = v_settlement_id, updated_at = now()
        WHERE ride_id IN (
            SELECT ride_id FROM public.driver_settlement_items WHERE settlement_id = v_settlement_id
        );
    END IF;

    RETURN v_settlement_id;
END;
$$;

ALTER FUNCTION public.create_driver_settlement_atomic(UUID, TIMESTAMPTZ, NUMERIC, NUMERIC, NUMERIC, TEXT, VARCHAR, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.create_driver_settlement_atomic(UUID, TIMESTAMPTZ, NUMERIC, NUMERIC, NUMERIC, TEXT, VARCHAR, TEXT) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.create_driver_settlement_atomic(UUID, TIMESTAMPTZ, NUMERIC, NUMERIC, NUMERIC, TEXT, VARCHAR, TEXT) TO authenticated;

COMMIT;
