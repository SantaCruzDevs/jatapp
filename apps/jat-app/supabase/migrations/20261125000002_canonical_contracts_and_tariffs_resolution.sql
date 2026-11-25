-- ==============================================================================
-- MIGRATION: 20261125000002_canonical_contracts_and_tariffs_resolution.sql
-- BLOQUE 2: Contratos, tarifas e herencia (Matriz -> Sucursal)
--   1. Corrige _resolve_effective_company_contract_internal para permitir herencia
--      válida aunque la sucursal no tenga uses_ticket_contract = true propio,
--      manteniendo bloqueos propios (suspended/cancelled/draft/company inactive).
--   2. Integra el resolver canónico en update_ride_status_atomic.
--   3. Crea resolver canónico de tarifario corporativo (OWN > INHERITED > NONE).
--   4. Preserva registros e historiales existentes sin mutaciones retroactivas.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Motor canónico de contratos: corrección de herencia en sucursales
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._resolve_effective_company_contract_internal(
    p_company_id UUID,
    p_today DATE,
    p_depth INT DEFAULT 0
)
RETURNS TABLE (
    ticket_allowed BOOLEAN,
    block_reason VARCHAR(100),
    contract_id UUID,
    contract_source VARCHAR(20),
    contract_number VARCHAR(100),
    contract_status VARCHAR(30),
    warning_level VARCHAR(20),
    warning_code VARCHAR(50),
    warning_message TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_company RECORD;
    v_parent_id UUID := NULL;
    v_grandparent_id UUID := NULL;
    v_parent_company RECORD;
    v_parent_uses_ticket BOOLEAN := FALSE;
    v_own_active RECORD;
    v_own_operative RECORD;
    v_own_future_active RECORD;
    v_own_future_any RECORD;
    v_parent_resolution RECORD;
BEGIN
    IF p_depth > 1 THEN
        RETURN QUERY SELECT
            FALSE, 'JERARQUIA_INVALIDA_LIMITE_NIVELES'::VARCHAR(100), NULL::UUID, 'NONE'::VARCHAR(20),
            NULL::VARCHAR(100), 'none'::VARCHAR(30), 'CRITICAL'::VARCHAR(20),
            'INVALID_HIERARCHY'::VARCHAR(50),
            'Se superó el límite comercial de dos niveles jerárquicos (matriz -> sucursal).'::TEXT;
        RETURN;
    END IF;

    SELECT c.id, c.status, c.uses_ticket_contract, c.parent_company_id
    INTO v_company
    FROM public.companies c
    WHERE c.id = p_company_id;

    IF NOT FOUND THEN
        RETURN QUERY SELECT
            FALSE, 'EMPRESA_NO_ENCONTRADA'::VARCHAR(100), NULL::UUID, 'NONE'::VARCHAR(20),
            NULL::VARCHAR(100), 'none'::VARCHAR(30), 'CRITICAL'::VARCHAR(20),
            'NO_COMPANY'::VARCHAR(50), 'La empresa especificada no existe en la base de datos.'::TEXT;
        RETURN;
    END IF;

    IF v_company.status IS NULL OR v_company.status <> 'active' THEN
        RETURN QUERY SELECT
            FALSE, 'EMPRESA_INACTIVA_O_SUSPENDIDA'::VARCHAR(100), NULL::UUID, 'NONE'::VARCHAR(20),
            NULL::VARCHAR(100), 'none'::VARCHAR(30), 'CRITICAL'::VARCHAR(20),
            'COMPANY_INACTIVE'::VARCHAR(50), 'La empresa se encuentra inactiva o suspendida a nivel corporativo.'::TEXT;
        RETURN;
    END IF;

    v_parent_id := v_company.parent_company_id;

    -- Solo bloquear de entrada por uses_ticket_contract = false cuando NO es sucursal;
    -- las sucursales pueden heredar modalidad y contrato de su matriz.
    IF v_parent_id IS NULL AND NOT COALESCE(v_company.uses_ticket_contract, FALSE) THEN
        RETURN QUERY SELECT
            FALSE, 'MODALIDAD_TICKET_DESHABILITADA'::VARCHAR(100), NULL::UUID, 'NONE'::VARCHAR(20),
            NULL::VARCHAR(100), 'none'::VARCHAR(30), 'INFO'::VARCHAR(20),
            'MODE_DISABLED'::VARCHAR(50), 'La empresa no tiene habilitada la modalidad comercial de cobro por Ticket.'::TEXT;
        RETURN;
    END IF;

    IF v_parent_id IS NOT NULL THEN
        IF v_parent_id = p_company_id THEN
            RETURN QUERY SELECT
                FALSE, 'JERARQUIA_INVALIDA_CICLO'::VARCHAR(100), NULL::UUID, 'NONE'::VARCHAR(20),
                NULL::VARCHAR(100), 'none'::VARCHAR(30), 'CRITICAL'::VARCHAR(20),
                'INVALID_HIERARCHY'::VARCHAR(50),
                'La empresa tiene asignada su propia identificación como empresa matriz (ciclo autorreferencial).'::TEXT;
            RETURN;
        END IF;

        IF p_depth >= 1 THEN
            RETURN QUERY SELECT
                FALSE, 'JERARQUIA_INVALIDA_LIMITE_NIVELES'::VARCHAR(100), NULL::UUID, 'NONE'::VARCHAR(20),
                NULL::VARCHAR(100), 'none'::VARCHAR(30), 'CRITICAL'::VARCHAR(20),
                'INVALID_HIERARCHY'::VARCHAR(50),
                'La empresa matriz asignada depende a su vez de otra entidad, superando el límite comercial de dos niveles.'::TEXT;
            RETURN;
        END IF;

        SELECT id, status, uses_ticket_contract, parent_company_id
        INTO v_parent_company
        FROM public.companies WHERE id = v_parent_id;

        IF NOT FOUND THEN
            RETURN QUERY SELECT
                FALSE, 'JERARQUIA_INVALIDA_MATRIZ_INEXISTENTE'::VARCHAR(100), NULL::UUID, 'NONE'::VARCHAR(20),
                NULL::VARCHAR(100), 'none'::VARCHAR(30), 'CRITICAL'::VARCHAR(20),
                'INVALID_HIERARCHY'::VARCHAR(50),
                'La empresa matriz asignada no existe en la base de datos.'::TEXT;
            RETURN;
        END IF;

        v_parent_uses_ticket := COALESCE(v_parent_company.uses_ticket_contract, FALSE);
        v_grandparent_id := v_parent_company.parent_company_id;
        IF v_grandparent_id IS NOT NULL THEN
            RETURN QUERY SELECT
                FALSE,
                CASE WHEN v_grandparent_id IN (p_company_id, v_parent_id)
                     THEN 'JERARQUIA_INVALIDA_CICLO'::VARCHAR(100)
                     ELSE 'JERARQUIA_INVALIDA_LIMITE_NIVELES'::VARCHAR(100)
                END,
                NULL::UUID, 'NONE'::VARCHAR(20), NULL::VARCHAR(100), 'none'::VARCHAR(30),
                'CRITICAL'::VARCHAR(20), 'INVALID_HIERARCHY'::VARCHAR(50),
                'La estructura corporativa excede el límite comercial de dos niveles o presenta un ciclo.'::TEXT;
            RETURN;
        END IF;
    END IF;

    -- Identificar contratos propios futuros
    SELECT cc.id, cc.contract_number, cc.status, cc.start_date, cc.end_date
    INTO v_own_future_active
    FROM public.company_contracts cc
    WHERE cc.company_id = p_company_id
      AND cc.status = 'active'
      AND cc.start_date > p_today
    ORDER BY cc.start_date ASC, cc.created_at ASC, cc.id ASC
    LIMIT 1;

    SELECT cc.id, cc.contract_number, cc.status, cc.start_date, cc.end_date
    INTO v_own_future_any
    FROM public.company_contracts cc
    WHERE cc.company_id = p_company_id
      AND cc.status <> 'replaced'
      AND cc.start_date > p_today
    ORDER BY cc.start_date ASC, cc.created_at ASC, cc.id ASC
    LIMIT 1;

    -- Comprobación 1: Contrato propio activo y vigente hoy
    SELECT cc.id, cc.contract_number, cc.status, cc.start_date, cc.end_date
    INTO v_own_active
    FROM public.company_contracts cc
    WHERE cc.company_id = p_company_id
      AND cc.status = 'active'
      AND (cc.start_date IS NULL OR cc.start_date <= p_today)
      AND (cc.end_date IS NULL OR cc.end_date >= p_today)
    ORDER BY COALESCE(cc.start_date, cc.created_at::DATE) DESC, cc.created_at DESC, cc.id DESC
    LIMIT 1;

    IF v_own_active.id IS NOT NULL THEN
        IF NOT COALESCE(v_company.uses_ticket_contract, FALSE)
           AND NOT v_parent_uses_ticket THEN
            RETURN QUERY SELECT
                FALSE, 'MODALIDAD_TICKET_DESHABILITADA'::VARCHAR(100), v_own_active.id, 'OWN'::VARCHAR(20),
                v_own_active.contract_number, 'active'::VARCHAR(30), 'INFO'::VARCHAR(20),
                'MODE_DISABLED'::VARCHAR(50), 'La empresa no tiene habilitada la modalidad comercial de cobro por Ticket.'::TEXT;
            RETURN;
        END IF;

        IF v_own_future_active.id IS NOT NULL THEN
            RETURN QUERY SELECT
                TRUE, NULL::VARCHAR(100), v_own_active.id, 'OWN'::VARCHAR(20),
                v_own_active.contract_number, 'active'::VARCHAR(30), 'INFO'::VARCHAR(20),
                'RENEWAL_SCHEDULED'::VARCHAR(50),
                format('Contrato propio vigente. Próxima renovación (%s) programada para iniciar el %s.',
                       v_own_future_active.contract_number, v_own_future_active.start_date)::TEXT;
            RETURN;
        ELSE
            RETURN QUERY SELECT
                TRUE, NULL::VARCHAR(100), v_own_active.id, 'OWN'::VARCHAR(20),
                v_own_active.contract_number, 'active'::VARCHAR(30), 'NONE'::VARCHAR(20),
                'NONE'::VARCHAR(50), 'Contrato propio vigente.'::TEXT;
            RETURN;
        END IF;
    END IF;

    -- Comprobación 2: Último contrato propio operativo ya iniciado
    SELECT cc.id, cc.contract_number, cc.status, cc.start_date, cc.end_date
    INTO v_own_operative
    FROM public.company_contracts cc
    WHERE cc.company_id = p_company_id
      AND cc.status <> 'replaced'
      AND (cc.start_date IS NULL OR cc.start_date <= p_today)
    ORDER BY COALESCE(cc.start_date, cc.created_at::DATE) DESC, cc.created_at DESC, cc.id DESC
    LIMIT 1;

    IF v_own_operative.id IS NOT NULL THEN
        IF v_own_operative.status = 'suspended' THEN
            RETURN QUERY SELECT
                FALSE, 'CONTRATO_PROPIO_SUSPENDIDO'::VARCHAR(100), v_own_operative.id, 'OWN'::VARCHAR(20),
                v_own_operative.contract_number, 'suspended'::VARCHAR(30), 'CRITICAL'::VARCHAR(20),
                'SUSPENDED'::VARCHAR(50), 'El contrato propio de la empresa se encuentra suspendido por MotoJAT.'::TEXT;
            RETURN;
        END IF;

        IF v_own_operative.status = 'cancelled' THEN
            RETURN QUERY SELECT
                FALSE, 'CONTRATO_PROPIO_CANCELADO_SIN_AUTORIZACION'::VARCHAR(100), v_own_operative.id, 'OWN'::VARCHAR(20),
                v_own_operative.contract_number, 'cancelled'::VARCHAR(30), 'CRITICAL'::VARCHAR(20),
                'CANCELLED'::VARCHAR(50), 'El contrato propio fue cancelado formalmente. No se permite herencia automática tras rescisión.'::TEXT;
            RETURN;
        END IF;

        IF v_own_operative.status = 'draft' THEN
            RETURN QUERY SELECT
                FALSE, 'CONTRATO_EN_BORRADOR_NO_APROBADO'::VARCHAR(100), v_own_operative.id, 'OWN'::VARCHAR(20),
                v_own_operative.contract_number, 'draft_unapproved'::VARCHAR(30), 'WARNING'::VARCHAR(20),
                'DRAFT_PENDING'::VARCHAR(50), 'El contrato propio se encuentra en estado borrador y no ha sido formalizado ni activado.'::TEXT;
            RETURN;
        END IF;

        IF NOT COALESCE(v_company.uses_ticket_contract, FALSE)
           AND NOT v_parent_uses_ticket THEN
            RETURN QUERY SELECT
                FALSE, 'MODALIDAD_TICKET_DESHABILITADA'::VARCHAR(100), v_own_operative.id, 'OWN'::VARCHAR(20),
                v_own_operative.contract_number, v_own_operative.status::VARCHAR(30), 'INFO'::VARCHAR(20),
                'MODE_DISABLED'::VARCHAR(50), 'La empresa no tiene habilitada la modalidad comercial de cobro por Ticket.'::TEXT;
            RETURN;
        END IF;

        IF v_own_operative.status = 'expired' OR (v_own_operative.end_date IS NOT NULL AND v_own_operative.end_date < p_today) THEN
            IF v_own_future_active.id IS NOT NULL THEN
                RETURN QUERY SELECT
                    TRUE, NULL::VARCHAR(100), v_own_operative.id, 'OWN'::VARCHAR(20),
                    v_own_operative.contract_number, 'expired_operative'::VARCHAR(30), 'INFO'::VARCHAR(20),
                    'RENEWAL_SCHEDULED'::VARCHAR(50),
                    format('Contrato propio (%s) vencido el %s (prórroga activa). Renovación (%s) ya registrada para iniciar el %s.',
                           v_own_operative.contract_number, COALESCE(v_own_operative.end_date::TEXT, 's/f'),
                           v_own_future_active.contract_number, v_own_future_active.start_date)::TEXT;
                RETURN;
            ELSIF v_own_future_any.id IS NOT NULL AND v_own_future_any.status = 'draft' THEN
                RETURN QUERY SELECT
                    TRUE, NULL::VARCHAR(100), v_own_operative.id, 'OWN'::VARCHAR(20),
                    v_own_operative.contract_number, 'expired_operative'::VARCHAR(30), 'WARNING'::VARCHAR(20),
                    'RENEWAL_REQUIRED'::VARCHAR(50),
                    format('Contrato propio (%s) vencido el %s (prórroga activa). Se detectó borrador de renovación (%s) pendiente de aprobación.',
                           v_own_operative.contract_number, COALESCE(v_own_operative.end_date::TEXT, 's/f'),
                           v_own_future_any.contract_number)::TEXT;
                RETURN;
            ELSE
                RETURN QUERY SELECT
                    TRUE, NULL::VARCHAR(100), v_own_operative.id, 'OWN'::VARCHAR(20),
                    v_own_operative.contract_number, 'expired_operative'::VARCHAR(30), 'WARNING'::VARCHAR(20),
                    'RENEWAL_REQUIRED'::VARCHAR(50),
                    format('Contrato propio vencido el %s. Prórroga operativa activa; requiere gestión de renovación.',
                           COALESCE(v_own_operative.end_date::TEXT, 's/f'))::TEXT;
                RETURN;
            END IF;
        ELSE
            RETURN QUERY SELECT
                TRUE, NULL::VARCHAR(100), v_own_operative.id, 'OWN'::VARCHAR(20),
                v_own_operative.contract_number, v_own_operative.status::VARCHAR(30), 'NONE'::VARCHAR(20),
                'NONE'::VARCHAR(50), 'Contrato propio operativo vigente.'::TEXT;
            RETURN;
        END IF;
    END IF;

    -- Contratos futuros propios no formalizados bloquean sin herencia
    IF v_own_future_active.id IS NULL AND v_own_future_any.id IS NOT NULL THEN
        IF v_own_future_any.status = 'cancelled' THEN
            RETURN QUERY SELECT
                FALSE, 'CONTRATO_FUTURO_CANCELADO'::VARCHAR(100), v_own_future_any.id, 'OWN'::VARCHAR(20),
                v_own_future_any.contract_number, 'cancelled'::VARCHAR(30), 'CRITICAL'::VARCHAR(20),
                'CANCELLED'::VARCHAR(50),
                'El contrato propio programado fue cancelado formalmente. No se permite herencia automática ni cobertura puente.'::TEXT;
            RETURN;
        ELSIF v_own_future_any.status = 'suspended' THEN
            RETURN QUERY SELECT
                FALSE, 'CONTRATO_FUTURO_SUSPENDIDO'::VARCHAR(100), v_own_future_any.id, 'OWN'::VARCHAR(20),
                v_own_future_any.contract_number, 'suspended'::VARCHAR(30), 'CRITICAL'::VARCHAR(20),
                'SUSPENDED'::VARCHAR(50),
                'El contrato propio programado se encuentra suspendido por MotoJAT. No se permite cobertura puente.'::TEXT;
            RETURN;
        ELSIF v_own_future_any.status = 'draft' THEN
            RETURN QUERY SELECT
                FALSE, 'CONTRATO_FUTURO_BORRADOR'::VARCHAR(100), v_own_future_any.id, 'OWN'::VARCHAR(20),
                v_own_future_any.contract_number, 'draft_unapproved'::VARCHAR(30), 'WARNING'::VARCHAR(20),
                'DRAFT_PENDING'::VARCHAR(50),
                'El contrato propio programado se encuentra en estado borrador y no ha sido aprobado ni activado.'::TEXT;
            RETURN;
        END IF;
    END IF;

    -- Comprobación 3: Herencia de matriz para sucursales
    IF v_parent_id IS NOT NULL THEN
        SELECT * INTO v_parent_resolution
        FROM public._resolve_effective_company_contract_internal(v_parent_id, p_today, p_depth + 1);

        IF v_own_future_active.id IS NOT NULL THEN
            IF v_parent_resolution.ticket_allowed THEN
                RETURN QUERY SELECT
                    TRUE, NULL::VARCHAR(100), v_parent_resolution.contract_id, 'INHERITED'::VARCHAR(20),
                    v_parent_resolution.contract_number, 'bridge_operative'::VARCHAR(30), 'INFO'::VARCHAR(20),
                    'FUTURE_BRIDGE'::VARCHAR(50),
                    format('Operando bajo cobertura puente de matriz (%s) hasta la entrada en vigor del contrato propio (%s).',
                           v_parent_resolution.contract_number, v_own_future_active.start_date)::TEXT;
                RETURN;
            ELSE
                RETURN QUERY SELECT
                    FALSE, 'MATRIZ_SIN_COBERTURA_PUENTE'::VARCHAR(100), v_own_future_active.id, 'OWN'::VARCHAR(20),
                    v_own_future_active.contract_number, 'future_pending'::VARCHAR(30), 'WARNING'::VARCHAR(20),
                    'FUTURE_SCHEDULED'::VARCHAR(50),
                    format('Contrato propio programado para fecha futura y la matriz no cuenta con cobertura activa (%s).',
                           COALESCE(v_parent_resolution.block_reason, 'MATRIZ_INACTIVA'))::TEXT;
                RETURN;
            END IF;
        END IF;

        IF v_own_future_any.id IS NULL THEN
            IF v_parent_resolution.ticket_allowed THEN
                RETURN QUERY SELECT
                    TRUE, NULL::VARCHAR(100), v_parent_resolution.contract_id, 'INHERITED'::VARCHAR(20),
                    v_parent_resolution.contract_number, v_parent_resolution.contract_status,
                    v_parent_resolution.warning_level, v_parent_resolution.warning_code,
                    format('Operando bajo convenio heredado de matriz (%s). %s',
                           v_parent_resolution.contract_number, v_parent_resolution.warning_message)::TEXT;
                RETURN;
            ELSE
                RETURN QUERY SELECT
                    FALSE, ('HERENCIA_RECHAZADA: ' || COALESCE(v_parent_resolution.block_reason, 'MATRIZ_SIN_COBERTURA'))::VARCHAR(100),
                    v_parent_resolution.contract_id, 'INHERITED'::VARCHAR(20),
                    v_parent_resolution.contract_number, v_parent_resolution.contract_status, 'CRITICAL'::VARCHAR(20),
                    v_parent_resolution.warning_code,
                    format('Convenio de matriz no disponible para herencia contractual (%s).',
                           COALESCE(v_parent_resolution.warning_message, 'Sin cobertura operativa'))::TEXT;
                RETURN;
            END IF;
        END IF;
    END IF;

    IF v_own_future_active.id IS NOT NULL THEN
        RETURN QUERY SELECT
            FALSE, 'CONTRATO_FUTURO_PENDIENTE_INICIO'::VARCHAR(100), v_own_future_active.id, 'OWN'::VARCHAR(20),
            v_own_future_active.contract_number, 'future_pending'::VARCHAR(30), 'INFO'::VARCHAR(20),
            'FUTURE_SCHEDULED'::VARCHAR(50),
            format('Contrato propio registrado programado para iniciar vigencia el %s.', v_own_future_active.start_date)::TEXT;
        RETURN;
    END IF;

    RETURN QUERY SELECT
        FALSE, 'SIN_CONTRATO_REGISTRADO'::VARCHAR(100), NULL::UUID, 'NONE'::VARCHAR(20),
        NULL::VARCHAR(100), 'none'::VARCHAR(30), 'CRITICAL'::VARCHAR(20),
        'NO_CONTRACT'::VARCHAR(50), 'La empresa no cuenta con ningún contrato corporativo registrado.'::TEXT;
END;
$$;

REVOKE EXECUTE ON FUNCTION public._resolve_effective_company_contract_internal(UUID, DATE, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._resolve_effective_company_contract_internal(UUID, DATE, INT) TO postgres, service_role;

-- ------------------------------------------------------------------------------
-- 2. Integración del resolver canónico en update_ride_status_atomic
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
    v_contract_res RECORD;
    v_customer_uses_ticket BOOLEAN;
    v_customer_is_active BOOLEAN;
    v_has_other_active_rides BOOLEAN := FALSE;
    v_event_title TEXT;
    v_today DATE;
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'No autenticado. Por favor inicie sesión.');
    END IF;

    SELECT role INTO v_user_role
    FROM public.profiles
    WHERE id = v_user_id;

    IF v_user_role IS NULL THEN
        v_user_role := 'OPERATOR';
    END IF;

    IF v_user_role = 'CLIENT_USER' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Los usuarios de cliente no están autorizados a modificar el estado de las carreras.');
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
            RETURN jsonb_build_object('success', false, 'error', 'No está autorizado a modificar esta carrera.');
        END IF;

        IF v_ride.status = 'assigned' AND p_new_status = 'completed' THEN
            RETURN jsonb_build_object('success', false, 'error', 'El motoquero debe iniciar la carrera (''En Camino'') antes de poder finalizarla.');
        END IF;

        IF p_new_status = 'cancelled' THEN
            RETURN jsonb_build_object('success', false, 'error', 'El motoquero no está autorizado a cancelar o anular carreras.');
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

REVOKE ALL ON FUNCTION public.update_ride_status_atomic(UUID, VARCHAR, VARCHAR, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_ride_status_atomic(UUID, VARCHAR, VARCHAR, TEXT) TO authenticated, service_role, postgres;

-- ------------------------------------------------------------------------------
-- 3. Resolver canónico del tarifario corporativo (OWN > INHERITED > NONE)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._resolve_effective_company_destinations_internal(
    p_company_id UUID
)
RETURNS TABLE (
    id UUID,
    company_id UUID,
    label VARCHAR(200),
    origin_address TEXT,
    destination_address TEXT,
    base_fare NUMERIC(10, 2),
    is_active BOOLEAN,
    created_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ,
    tariff_source VARCHAR(20)
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_company RECORD;
BEGIN
    SELECT c.id, c.status, c.parent_company_id
    INTO v_company
    FROM public.companies c
    WHERE c.id = p_company_id;

    IF NOT FOUND OR v_company.status <> 'active' THEN
        RETURN;
    END IF;

    RETURN QUERY
    WITH own_dests AS (
        SELECT
            d.id, d.company_id, d.label, d.origin_address, d.destination_address,
            d.base_fare, d.is_active, d.created_at, d.updated_at,
            'OWN'::VARCHAR(20) AS tariff_source
        FROM public.company_destinations d
        WHERE d.company_id = p_company_id
          AND d.is_active = TRUE
    ),
    parent_dests AS (
        SELECT
            d.id, d.company_id, d.label, d.origin_address, d.destination_address,
            d.base_fare, d.is_active, d.created_at, d.updated_at,
            'INHERITED'::VARCHAR(20) AS tariff_source
        FROM public.company_destinations d
        WHERE v_company.parent_company_id IS NOT NULL
          AND d.company_id = v_company.parent_company_id
          AND d.is_active = TRUE
          AND NOT EXISTS (
              SELECT 1 FROM own_dests o
              WHERE lower(trim(o.label)) = lower(trim(d.label))
                 OR (
                     lower(trim(o.destination_address)) = lower(trim(d.destination_address))
                     AND lower(trim(COALESCE(o.origin_address, ''))) = lower(trim(COALESCE(d.origin_address, '')))
                 )
          )
    )
    SELECT * FROM (
        SELECT * FROM own_dests
        UNION ALL
        SELECT * FROM parent_dests
    ) combined
    ORDER BY CASE WHEN combined.tariff_source = 'OWN' THEN 0 ELSE 1 END, combined.label ASC;
END;
$$;

REVOKE EXECUTE ON FUNCTION public._resolve_effective_company_destinations_internal(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._resolve_effective_company_destinations_internal(UUID) TO postgres, service_role;

CREATE OR REPLACE FUNCTION public.resolve_effective_company_destinations(
    p_company_id UUID
)
RETURNS TABLE (
    id UUID,
    company_id UUID,
    label VARCHAR(200),
    origin_address TEXT,
    destination_address TEXT,
    base_fare NUMERIC(10, 2),
    is_active BOOLEAN,
    created_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ,
    tariff_source VARCHAR(20)
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_caller_id UUID;
    v_caller_role VARCHAR(50);
BEGIN
    v_caller_id := auth.uid();
    IF v_caller_id IS NOT NULL THEN
        SELECT p.role INTO v_caller_role FROM public.profiles p WHERE p.id = v_caller_id;

        IF v_caller_role = 'CLIENT_USER' THEN
            IF NOT EXISTS (
                SELECT 1 FROM public.company_users cu
                WHERE cu.profile_id = v_caller_id AND cu.company_id = p_company_id
            ) THEN
                RAISE EXCEPTION 'Acceso denegado: no está autorizado para consultar el tarifario de esta empresa.'
                    USING ERRCODE = '42501';
            END IF;
        ELSIF v_caller_role NOT IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR') THEN
            RAISE EXCEPTION 'Acceso denegado: rol no autorizado para consultar tarifarios corporativos.'
                USING ERRCODE = '42501';
        END IF;
    ELSE
        IF CURRENT_USER NOT IN ('postgres', 'service_role') THEN
            RAISE EXCEPTION 'Acceso denegado: contexto de ejecución no autenticado.'
                USING ERRCODE = '42501';
        END IF;
    END IF;

    RETURN QUERY
    SELECT * FROM public._resolve_effective_company_destinations_internal(p_company_id);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.resolve_effective_company_destinations(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_effective_company_destinations(UUID) TO authenticated, service_role, postgres;

DROP FUNCTION IF EXISTS public.resolve_effective_corporate_fare(UUID, TEXT, TEXT, UUID);
CREATE OR REPLACE FUNCTION public.resolve_effective_corporate_fare(
    p_company_id UUID,
    p_pickup_address TEXT,
    p_destination_address TEXT,
    p_destination_id UUID DEFAULT NULL
)
RETURNS TABLE (
    matched BOOLEAN,
    tariff_source VARCHAR(20),
    destination_id UUID,
    destination_label VARCHAR(200),
    base_fare NUMERIC(10, 2),
    fare_status VARCHAR(30),
    canonical_origin_address TEXT,
    canonical_destination_address TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_caller_id UUID;
    v_caller_role VARCHAR(50);
    v_company_address TEXT;
    v_clean_pickup TEXT := lower(trim(COALESCE(p_pickup_address, '')));
    v_clean_dest TEXT := lower(trim(COALESCE(p_destination_address, '')));
    v_match RECORD;
BEGIN
    v_caller_id := auth.uid();
    IF v_caller_id IS NOT NULL THEN
        SELECT p.role INTO v_caller_role FROM public.profiles p WHERE p.id = v_caller_id;
        IF v_caller_role = 'CLIENT_USER' THEN
            IF NOT EXISTS (
                SELECT 1 FROM public.company_users cu
                WHERE cu.profile_id = v_caller_id AND cu.company_id = p_company_id
            ) THEN
                RAISE EXCEPTION 'Acceso denegado: no está autorizado para cotizar rutas de esta empresa.'
                    USING ERRCODE = '42501';
            END IF;
        ELSIF v_caller_role NOT IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR') THEN
            RAISE EXCEPTION 'Acceso denegado: rol no autorizado.'
                USING ERRCODE = '42501';
        END IF;
    ELSE
        IF CURRENT_USER NOT IN ('postgres', 'service_role') THEN
            RAISE EXCEPTION 'Acceso denegado: contexto no autenticado.'
                USING ERRCODE = '42501';
        END IF;
    END IF;

    SELECT lower(trim(COALESCE(address, ''))) INTO v_company_address
    FROM public.companies WHERE id = p_company_id;

    -- 1. Si se envía p_destination_id, validar pertenencia estricta al árbol autorizado
    --    y coherencia obligatoria con la dirección enviada (sin permitir combinaciones manipuladas)
    IF p_destination_id IS NOT NULL THEN
        SELECT d.id, d.label, d.base_fare, d.tariff_source, d.origin_address, d.destination_address
        INTO v_match
        FROM public._resolve_effective_company_destinations_internal(p_company_id) d
        WHERE d.id = p_destination_id
          AND d.base_fare > 0
        ORDER BY CASE WHEN d.tariff_source = 'OWN' THEN 0 ELSE 1 END
        LIMIT 1;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'La ruta contractual seleccionada no existe, está inactiva o no pertenece a la empresa autorizada.'
                USING ERRCODE = '22023';
        END IF;

        IF lower(trim(v_match.destination_address)) <> v_clean_dest THEN
            RAISE EXCEPTION 'Inconsistencia contractual: la dirección de entrega no coincide con la ruta seleccionada.'
                USING ERRCODE = '22023';
        END IF;

        IF NULLIF(trim(COALESCE(v_match.origin_address, '')), '') IS NOT NULL
           AND lower(trim(v_match.origin_address)) <> v_clean_pickup THEN
            RAISE EXCEPTION 'Inconsistencia contractual: la dirección de recojo no coincide con la ruta seleccionada.'
                USING ERRCODE = '22023';
        END IF;

        RETURN QUERY SELECT
            TRUE,
            v_match.tariff_source,
            v_match.id,
            v_match.label,
            v_match.base_fare,
            'confirmed'::VARCHAR(30),
            NULLIF(trim(COALESCE(v_match.origin_address, '')), ''),
            trim(v_match.destination_address);
        RETURN;
    END IF;

    -- 2. Coincidencia normalizada de direcciones (OWN primero, fallback INHERITED)
    SELECT d.id, d.label, d.base_fare, d.tariff_source, d.origin_address, d.destination_address
    INTO v_match
    FROM public._resolve_effective_company_destinations_internal(p_company_id) d
    WHERE d.base_fare > 0
      AND lower(trim(d.destination_address)) = v_clean_dest
      AND (
          (NULLIF(trim(COALESCE(d.origin_address, '')), '') IS NOT NULL AND lower(trim(d.origin_address)) = v_clean_pickup)
          OR (NULLIF(trim(COALESCE(d.origin_address, '')), '') IS NULL AND (v_clean_pickup = v_company_address OR v_clean_pickup = lower(trim(d.destination_address))))
      )
    ORDER BY CASE WHEN d.tariff_source = 'OWN' THEN 0 ELSE 1 END, d.created_at DESC
    LIMIT 1;

    IF FOUND THEN
        RETURN QUERY SELECT
            TRUE,
            v_match.tariff_source,
            v_match.id,
            v_match.label,
            v_match.base_fare,
            'confirmed'::VARCHAR(30),
            NULLIF(trim(COALESCE(v_match.origin_address, '')), ''),
            trim(v_match.destination_address);
        RETURN;
    END IF;

    -- 3. Sin tarifa aplicable
    RETURN QUERY SELECT FALSE, 'NONE'::VARCHAR(20), NULL::UUID, NULL::VARCHAR(200), 0.00::NUMERIC(10, 2), 'pending_confirmation'::VARCHAR(30), NULL::TEXT, NULL::TEXT;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.resolve_effective_corporate_fare(UUID, TEXT, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_effective_corporate_fare(UUID, TEXT, TEXT, UUID) TO authenticated, service_role, postgres;
