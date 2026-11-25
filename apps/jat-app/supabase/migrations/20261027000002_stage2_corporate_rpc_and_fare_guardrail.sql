-- ==============================================================================
-- Migración: 20261027000002_stage2_corporate_rpc_and_fare_guardrail.sql
-- Proyecto: MotoJAT / JATapp
-- Entorno: Supabase Cloud Staging (kttrzfwgccsukwkgogox)
-- Etapa: Etapa 2 - RPC Seguras y Control de Inicio de Carrera
--
-- Contenido:
-- 1. RPC public.confirm_ride_fare_atomic (Confirmación de tarifa por Central)
-- 2. RPC public.assign_corporate_favorite_driver_atomic (Asignación segura de chofer favorito)
-- 3. Actualización de RPC public.update_ride_status_atomic con guardrail tarifario
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. RPC public.confirm_ride_fare_atomic
-- Permite a un operador/administrador de Central cotizar y confirmar el importe
-- de una carrera cuya tarifa se encuentra pendiente de confirmación.
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.confirm_ride_fare_atomic(
    p_ride_id UUID,
    p_new_fare NUMERIC
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp, auth
AS $$
DECLARE
    v_user_id UUID;
    v_user_role VARCHAR(50);
    v_ride RECORD;
    v_new_total NUMERIC(10,2);
BEGIN
    -- 1. Autenticación
    v_user_id := auth.uid();
    IF v_user_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'No autenticado. Por favor inicie sesión.');
    END IF;

    -- 2. Verificación de Roles Administrativos y de Operaciones
    SELECT role INTO v_user_role
    FROM public.profiles
    WHERE id = v_user_id;

    IF v_user_role IS NULL OR v_user_role NOT IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR') THEN
        RETURN jsonb_build_object('success', false, 'error', 'No posee los permisos necesarios para confirmar tarifas de carreras.');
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

COMMENT ON FUNCTION public.confirm_ride_fare_atomic(UUID, NUMERIC)
    IS 'Confirma el importe de tarifa para una carrera con fare_status = pending_confirmation por parte de Central.';


-- ------------------------------------------------------------------------------
-- 2. RPC public.assign_corporate_favorite_driver_atomic
-- Asignación atómica de conductor favorito solicitado por un cliente corporativo.
-- Valida multitenancy estricto, convenio de favoritos, elegibilidad y concurrencia pesimista.
-- Si el favorito no está disponible o la tarifa está pendiente, la carrera se mantiene intacta en pending.
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.assign_corporate_favorite_driver_atomic(
    p_ride_id UUID,
    p_preferred_driver_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp, auth
AS $$
DECLARE
    v_user_id UUID;
    v_user_role VARCHAR(50);
    v_user_company_id UUID;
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
    -- 1. Autenticación
    v_user_id := auth.uid();
    IF v_user_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'assigned', false, 'error', 'No autenticado. Por favor inicie sesión.');
    END IF;

    -- 2. Identificación de Rol y Permisos
    SELECT role INTO v_user_role
    FROM public.profiles
    WHERE id = v_user_id;

    IF v_user_role IS NULL THEN
        RETURN jsonb_build_object('success', false, 'assigned', false, 'error', 'Perfil de usuario no encontrado.');
    END IF;

    IF v_user_role = 'DRIVER' THEN
        RETURN jsonb_build_object('success', false, 'assigned', false, 'error', 'Los conductores no están autorizados a asignar carreras.');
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
        SELECT company_id INTO v_user_company_id
        FROM public.company_users
        WHERE profile_id = v_user_id
          AND company_id = v_ride.company_id;

        IF v_user_company_id IS NULL THEN
            RETURN jsonb_build_object('success', false, 'assigned', false, 'error', 'No posee autorización para solicitar asignaciones sobre esta empresa.');
        END IF;
    ELSE
        -- Personal administrativo de MotoJAT opera sobre la empresa dueña de la carrera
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
    -- Si la tarifa está pendiente de cotización, no se asigna al motoquero, pero se conserva la preferencia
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
    -- Si no está disponible, la carrera permanece intacta en pending para despacho asistido por Central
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

COMMENT ON FUNCTION public.assign_corporate_favorite_driver_atomic(UUID, UUID)
    IS 'Asignación segura de chofer favorito solicitado por clientes corporativos bajo validación estricta de empresa, convenio y capacidad.';


-- ------------------------------------------------------------------------------
-- 3. ACTUALIZACIÓN CONSERVADORA DE RPC public.update_ride_status_atomic
-- Incorpora guardrail de tarifa estricto antes de permitir avance a 'ontheway' o 'completed'.
-- Conserva íntegramente la máquina de estados, roles, tickets corporativos y timeline.
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_ride_status_atomic(
    p_ride_id UUID,
    p_new_status VARCHAR(50),
    p_payment_method VARCHAR(50) DEFAULT NULL,
    p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp, auth
AS $$
DECLARE
    v_user_id UUID;
    v_user_role VARCHAR(50);
    v_ride RECORD;
    v_driver_id UUID;
    v_effective_payment VARCHAR(50);
    v_final_code TEXT;
    v_is_eligible BOOLEAN := FALSE;
    v_company_uses_ticket BOOLEAN;
    v_customer_uses_ticket BOOLEAN;
    v_customer_is_active BOOLEAN;
    v_has_active_contract BOOLEAN;
    v_has_other_active_rides BOOLEAN := FALSE;
    v_event_title TEXT;
BEGIN
    -- A. AUTENTICACIÓN
    v_user_id := auth.uid();
    IF v_user_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'No autenticado. Por favor inicie sesión.');
    END IF;

    -- B. IDENTIFICACIÓN DE ROLES
    SELECT role INTO v_user_role
    FROM public.profiles
    WHERE id = v_user_id;

    IF v_user_role IS NULL THEN
        v_user_role := 'OPERATOR';
    END IF;

    IF v_user_role = 'CLIENT_USER' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Los usuarios de cliente no están autorizados a modificar el estado de las carreras.');
    END IF;

    -- C. BLOQUEO PESIMISTA DE FILA
    SELECT * INTO v_ride
    FROM public.rides
    WHERE id = p_ride_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'La carrera no existe o fue eliminada.');
    END IF;

    -- D. RESTRICCIONES DE CONDUCTOR
    IF v_user_role = 'DRIVER' THEN
        SELECT id INTO v_driver_id
        FROM public.drivers
        WHERE profile_id = v_user_id;

        IF v_driver_id IS NULL OR v_ride.driver_id IS NULL OR v_ride.driver_id != v_driver_id THEN
            RETURN jsonb_build_object('success', false, 'error', 'No está autorizado a modificar esta carrera.');
        END IF;

        IF v_ride.status = 'assigned' AND p_new_status = 'completed' THEN
            RETURN jsonb_build_object('success', false, 'error', 'El motoquero debe iniciar la carrera (''En Camino'') antes de poder finalizarla.');
        END IF;

        IF p_new_status = 'cancelled' THEN
            RETURN jsonb_build_object('success', false, 'error', 'El motoquero no está autorizado a cancelar o anular carreras.');
        END IF;
    END IF;

    -- E. VALIDACIÓN DE MÁQUINA DE ESTADOS
    IF v_ride.status = 'pending' AND p_new_status NOT IN ('assigned', 'cancelled') THEN
        RETURN jsonb_build_object('success', false, 'error', format('Transición de estado inválida: No es posible cambiar de ''%s'' a ''%s''.', UPPER(v_ride.status), UPPER(p_new_status)));
    ELSIF v_ride.status = 'assigned' AND p_new_status NOT IN ('ontheway', 'completed', 'cancelled') THEN
        RETURN jsonb_build_object('success', false, 'error', format('Transición de estado inválida: No es posible cambiar de ''%s'' a ''%s''.', UPPER(v_ride.status), UPPER(p_new_status)));
    ELSIF v_ride.status = 'ontheway' AND p_new_status NOT IN ('completed', 'cancelled') THEN
        RETURN jsonb_build_object('success', false, 'error', format('Transición de estado inválida: No es posible cambiar de ''%s'' a ''%s''.', UPPER(v_ride.status), UPPER(p_new_status)));
    ELSIF v_ride.status IN ('completed', 'cancelled') THEN
        RETURN jsonb_build_object('success', false, 'error', format('Transición de estado inválida: No es posible cambiar de ''%s'' a ''%s''.', UPPER(v_ride.status), UPPER(p_new_status)));
    END IF;

    -- F. GUARDRAIL DE TARIFA: Bloquear inicio o finalización directa sin tarifa confirmada positiva
    IF p_new_status IN ('ontheway', 'completed') THEN
        IF v_ride.fare_status = 'pending_confirmation' THEN
            RETURN jsonb_build_object(
                'success', false,
                'error', 'Operación bloqueada: La tarifa de la carrera está pendiente de cotización y confirmación por Central.'
            );
        END IF;

        IF COALESCE(v_ride.total_fare, 0.00) <= 0 THEN
            RETURN jsonb_build_object(
                'success', false,
                'error', 'Operación bloqueada: La tarifa total de la carrera debe ser estrictamente mayor a 0.00 Bs.'
            );
        END IF;
    END IF;

    -- G. BLOQUEO DE SOBRECARGO PENDIENTE
    IF p_new_status = 'completed' AND v_ride.surcharge_status = 'pending' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Existe un sobrecargo pendiente de aprobación. El operador debe aprobarlo o rechazarlo antes de finalizar la carrera.');
    END IF;

    -- H. MOTIVO DE CANCELACIÓN OBLIGATORIO
    IF p_new_status = 'cancelled' AND (p_reason IS NULL OR trim(p_reason) = '') THEN
        RETURN jsonb_build_object('success', false, 'error', 'El motivo de cancelación o anulación es obligatorio.');
    END IF;

    -- I. ELEGIBILIDAD TICKET A NIVEL DE COMMIT
    v_effective_payment := COALESCE(p_payment_method, v_ride.payment_method, 'Efectivo');

    IF p_new_status = 'completed' AND v_effective_payment = 'Ticket' THEN
        IF v_ride.company_id IS NOT NULL THEN
            SELECT uses_ticket_contract INTO v_company_uses_ticket
            FROM public.companies
            WHERE id = v_ride.company_id;

            SELECT EXISTS (
                SELECT 1 FROM public.company_contracts
                WHERE company_id = v_ride.company_id
                  AND status = 'active'
                  AND (start_date IS NULL OR start_date <= CURRENT_DATE)
                  AND (end_date IS NULL OR end_date >= CURRENT_DATE)
            ) INTO v_has_active_contract;

            IF COALESCE(v_company_uses_ticket, FALSE) AND v_has_active_contract THEN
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
                'error', 'Este cliente no tiene contrato con MotoJAT. No se puede cobrar esta carrera mediante Ticket. Selecciona Efectivo o QR.'
            );
        END IF;
    END IF;

    -- J. DETERMINAR CÓDIGO FINAL DE COMPROBANTE DE FORMA ATÓMICA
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

    -- K. MUTACIÓN 1: ACTUALIZAR CARRERA
    UPDATE public.rides
    SET status = p_new_status,
        payment_method = v_effective_payment,
        ride_code = v_final_code,
        cancelled_at = CASE WHEN p_new_status = 'cancelled' THEN NOW() ELSE cancelled_at END,
        cancelled_by = CASE WHEN p_new_status = 'cancelled' THEN v_user_id ELSE cancelled_by END,
        cancellation_reason = CASE WHEN p_new_status = 'cancelled' THEN trim(p_reason) ELSE cancellation_reason END,
        updated_at = NOW()
    WHERE id = p_ride_id;

    -- L. MUTACIÓN 2: CREAR / ACTUALIZAR TICKET CORPORATIVO SI CORRESPONDE
    IF p_new_status = 'completed' AND v_effective_payment = 'Ticket' AND v_ride.driver_id IS NOT NULL THEN
        INSERT INTO public.corporate_tickets (
            ride_id,
            driver_id,
            amount,
            ticket_code,
            status,
            created_at,
            updated_at
        ) VALUES (
            p_ride_id,
            v_ride.driver_id,
            COALESCE(v_ride.total_fare, 0.00),
            v_final_code,
            'pending',
            NOW(),
            NOW()
        ) ON CONFLICT (ride_id) DO UPDATE 
        SET ticket_code = EXCLUDED.ticket_code,
            status = 'pending',
            updated_at = NOW();
    END IF;

    -- M. MUTACIÓN 3: LIBERACIÓN CONDICIONAL DEL MOTOQUERO A 'available'
    IF p_new_status IN ('completed', 'cancelled') AND v_ride.driver_id IS NOT NULL THEN
        SELECT EXISTS (
            SELECT 1 FROM public.rides
            WHERE driver_id = v_ride.driver_id
              AND id != p_ride_id
              AND status IN ('assigned', 'ontheway')
        ) INTO v_has_other_active_rides;

        IF NOT v_has_other_active_rides THEN
            UPDATE public.drivers
            SET status = 'available',
                updated_at = NOW()
            WHERE id = v_ride.driver_id;
        END IF;
    END IF;

    -- N. MUTACIÓN 4: INSERTAR TIMELINE
    IF p_new_status = 'completed' THEN
        IF v_user_role = 'DRIVER' THEN
            v_event_title := 'Servicio Completado — Motoquero';
        ELSIF v_ride.status = 'assigned' THEN
            v_event_title := 'Servicio Completado — Central (Contingencia)';
        ELSE
            v_event_title := 'Servicio Completado — Central';
        END IF;
    ELSIF p_new_status = 'cancelled' THEN
        v_event_title := 'Carrera Cancelada / Anulada';
    ELSIF p_new_status = 'ontheway' THEN
        v_event_title := 'En Camino / En Curso';
    ELSIF p_new_status = 'assigned' THEN
        v_event_title := 'Motoquero Asignado';
    ELSE
        v_event_title := 'Estado cambiado a ' || UPPER(p_new_status);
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
        p_new_status,
        v_event_title,
        CASE 
            WHEN p_new_status = 'cancelled' THEN 'Motivo: ' || trim(p_reason)
            WHEN p_new_status = 'completed' THEN format('Finalizada vía %s. Código: %s', v_effective_payment, v_final_code)
            ELSE format('Transición de %s a %s', UPPER(v_ride.status), UPPER(p_new_status))
        END,
        v_user_id,
        NOW()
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

COMMENT ON FUNCTION public.update_ride_status_atomic(UUID, VARCHAR, VARCHAR, TEXT)
    IS 'Actualización atómica del estado de la carrera, control de tickets corporativos, liberación de motoquero y guardrail tarifario.';


-- ------------------------------------------------------------------------------
-- 4. PRIVILEGIOS DE EJECUCIÓN (MENOR PRIVILEGIO Y SEGURIDAD ESTRICTA)
-- ------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.confirm_ride_fare_atomic(UUID, NUMERIC) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_ride_fare_atomic(UUID, NUMERIC) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.assign_corporate_favorite_driver_atomic(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assign_corporate_favorite_driver_atomic(UUID, UUID) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.update_ride_status_atomic(UUID, VARCHAR, VARCHAR, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_ride_status_atomic(UUID, VARCHAR, VARCHAR, TEXT) TO authenticated, service_role;
