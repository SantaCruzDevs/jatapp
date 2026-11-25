-- ====================================================================
-- MIGRATION: 20261014000001_resolve_effective_company_contract.sql
-- PURPOSE: Canonical deterministic resolution of company contracts & Ticket eligibility (Step 1)
-- AUTHORIZED: Phase 1B - Stage 1 Corporate Contracts Architecture
-- CONSTRAINTS:
--   - ZERO schema changes to public.companies (hierarchy column deferred to Etapa 1B)
--   - Dynamic forward-compatible detection of parent_company_id
--   - Strict two-level hierarchy limit (Matriz -> Sucursal) and cycle detection
--   - Separation of caller authorization from internal recursive matrix evaluation
--   - Comprehensive evaluation of future contract states (active, draft, suspended, cancelled)
--   - Preserves 80/20 driver settlements and all existing financial integrity
--   - Native Bolivia business date timezone ('America/La_Paz') with inclusive boundaries
-- ====================================================================

-- --------------------------------------------------------------------
-- 1. MOTOR DE EVALUACIÓN INTERNO (SIN PERMISOS PÚBLICOS DE EJECUCIÓN)
-- --------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._resolve_effective_company_contract_internal(
    p_company_id UUID,
    p_today DATE,
    p_depth INT DEFAULT 0
)
RETURNS TABLE (
    ticket_allowed BOOLEAN,
    block_reason VARCHAR(100),
    contract_id UUID,
    contract_source VARCHAR(20),       -- 'OWN', 'INHERITED', 'NONE'
    contract_number VARCHAR(100),
    contract_status VARCHAR(30),       -- 'active', 'expired_operative', 'suspended', 'cancelled', 'draft_unapproved', 'bridge_operative', 'future_pending', 'none'
    warning_level VARCHAR(20),         -- 'NONE', 'INFO', 'WARNING', 'CRITICAL'
    warning_code VARCHAR(50),          -- 'NONE', 'RENEWAL_REQUIRED', 'RENEWAL_SCHEDULED', 'FUTURE_SCHEDULED', 'FUTURE_BRIDGE', 'SUSPENDED', 'CANCELLED', 'DRAFT_PENDING', 'NO_CONTRACT', 'COMPANY_INACTIVE', 'MODE_DISABLED', 'INVALID_HIERARCHY'
    warning_message TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_company RECORD;
    v_has_parent_column BOOLEAN := FALSE;
    v_parent_id UUID := NULL;
    v_grandparent_id UUID := NULL;
    v_parent_company RECORD;
    v_own_active RECORD;
    v_own_operative RECORD;
    v_own_future_active RECORD;
    v_own_future_any RECORD;
    v_parent_resolution RECORD;
BEGIN
    -- 1.1. Salvaguarda estricta de recursión: límite máximo de 2 niveles (profundidad 0 = evaluado directo, 1 = matriz)
    IF p_depth > 1 THEN
        RETURN QUERY SELECT 
            FALSE, 'JERARQUIA_INVALIDA_LIMITE_NIVELES'::VARCHAR(100), NULL::UUID, 'NONE'::VARCHAR(20), 
            NULL::VARCHAR(100), 'none'::VARCHAR(30), 'CRITICAL'::VARCHAR(20), 
            'INVALID_HIERARCHY'::VARCHAR(50), 
            'Se superó el límite comercial de dos niveles jerárquicos (matriz -> sucursal).'::TEXT;
        RETURN;
    END IF;

    -- 1.2. Validación de existencia de la empresa
    SELECT c.id, c.status, c.uses_ticket_contract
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

    -- 1.3. Validación de estado corporativo (companies.status)
    IF v_company.status IS NULL OR v_company.status <> 'active' THEN
        RETURN QUERY SELECT 
            FALSE, 'EMPRESA_INACTIVA_O_SUSPENDIDA'::VARCHAR(100), NULL::UUID, 'NONE'::VARCHAR(20), 
            NULL::VARCHAR(100), 'none'::VARCHAR(30), 'CRITICAL'::VARCHAR(20), 
            'COMPANY_INACTIVE'::VARCHAR(50), 'La empresa se encuentra inactiva o suspendida a nivel corporativo.'::TEXT;
        RETURN;
    END IF;

    -- 1.4. Validación de modalidad comercial Ticket (uses_ticket_contract)
    IF NOT COALESCE(v_company.uses_ticket_contract, FALSE) THEN
        RETURN QUERY SELECT 
            FALSE, 'MODALIDAD_TICKET_DESHABILITADA'::VARCHAR(100), NULL::UUID, 'NONE'::VARCHAR(20), 
            NULL::VARCHAR(100), 'none'::VARCHAR(30), 'INFO'::VARCHAR(20), 
            'MODE_DISABLED'::VARCHAR(50), 'La empresa no tiene habilitada la modalidad comercial de cobro por Ticket.'::TEXT;
        RETURN;
    END IF;

    -- 1.5. Detección dinámica de jerarquía y control de ciclos/niveles
    SELECT EXISTS (
        SELECT 1 FROM information_schema.columns 
        WHERE table_schema = 'public' AND table_name = 'companies' AND column_name = 'parent_company_id'
    ) INTO v_has_parent_column;

    IF v_has_parent_column THEN
        EXECUTE 'SELECT parent_company_id FROM public.companies WHERE id = $1'
        INTO v_parent_id USING p_company_id;

        IF v_parent_id IS NOT NULL THEN
            -- Ciclo de longitud 1: autorreferencia directa (A -> A)
            IF v_parent_id = p_company_id THEN
                RETURN QUERY SELECT 
                    FALSE, 'JERARQUIA_INVALIDA_CICLO'::VARCHAR(100), NULL::UUID, 'NONE'::VARCHAR(20), 
                    NULL::VARCHAR(100), 'none'::VARCHAR(30), 'CRITICAL'::VARCHAR(20), 
                    'INVALID_HIERARCHY'::VARCHAR(50), 
                    'La empresa tiene asignada su propia identificación como empresa matriz (ciclo autorreferencial).'::TEXT;
                RETURN;
            END IF;

            -- Si ya estamos en evaluación de segundo nivel (p_depth = 1), una matriz no puede tener parent
            IF p_depth >= 1 THEN
                RETURN QUERY SELECT 
                    FALSE, 'JERARQUIA_INVALIDA_LIMITE_NIVELES'::VARCHAR(100), NULL::UUID, 'NONE'::VARCHAR(20), 
                    NULL::VARCHAR(100), 'none'::VARCHAR(30), 'CRITICAL'::VARCHAR(20), 
                    'INVALID_HIERARCHY'::VARCHAR(50), 
                    'La empresa matriz asignada depende a su vez de otra entidad, superando el límite comercial de dos niveles.'::TEXT;
                RETURN;
            END IF;

            -- Comprobar existencia real de la matriz
            SELECT id, status, uses_ticket_contract 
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

            -- Inspeccionar si la matriz tiene a su vez matriz asignada (ciclo longitud 2 o profundidad >= 3)
            EXECUTE 'SELECT parent_company_id FROM public.companies WHERE id = $1'
            INTO v_grandparent_id USING v_parent_id;

            IF v_grandparent_id IS NOT NULL THEN
                IF v_grandparent_id = p_company_id THEN
                    -- Ciclo de longitud 2: A -> B -> A
                    RETURN QUERY SELECT 
                        FALSE, 'JERARQUIA_INVALIDA_CICLO'::VARCHAR(100), NULL::UUID, 'NONE'::VARCHAR(20), 
                        NULL::VARCHAR(100), 'none'::VARCHAR(30), 'CRITICAL'::VARCHAR(20), 
                        'INVALID_HIERARCHY'::VARCHAR(50), 
                        'Se detectó un ciclo jerárquico cerrado entre la empresa y su matriz asignada (A -> B -> A).'::TEXT;
                    RETURN;
                ELSIF v_grandparent_id = v_parent_id THEN
                    -- Matriz en bucle sobre sí misma: B -> B
                    RETURN QUERY SELECT 
                        FALSE, 'JERARQUIA_INVALIDA_CICLO'::VARCHAR(100), NULL::UUID, 'NONE'::VARCHAR(20), 
                        NULL::VARCHAR(100), 'none'::VARCHAR(30), 'CRITICAL'::VARCHAR(20), 
                        'INVALID_HIERARCHY'::VARCHAR(50), 
                        'La empresa matriz asignada presenta un ciclo jerárquico autorreferencial.'::TEXT;
                    RETURN;
                ELSE
                    -- Cadena de profundidad superior a 2 niveles: A -> B -> C
                    RETURN QUERY SELECT 
                        FALSE, 'JERARQUIA_INVALIDA_LIMITE_NIVELES'::VARCHAR(100), NULL::UUID, 'NONE'::VARCHAR(20), 
                        NULL::VARCHAR(100), 'none'::VARCHAR(30), 'CRITICAL'::VARCHAR(20), 
                        'INVALID_HIERARCHY'::VARCHAR(50), 
                        'La estructura corporativa excede el límite comercial de dos niveles (matriz -> sucursal).'::TEXT;
                    RETURN;
                END IF;
            END IF;
        END IF;
    END IF;

    -- 1.6. Identificar contratos propios futuros (start_date > p_today)
    -- Contrato futuro activo y aprobado
    SELECT cc.id, cc.contract_number, cc.status, cc.start_date, cc.end_date
    INTO v_own_future_active
    FROM public.company_contracts cc
    WHERE cc.company_id = p_company_id
      AND cc.status = 'active'
      AND cc.start_date > p_today
    ORDER BY cc.start_date ASC, cc.created_at ASC, cc.id ASC
    LIMIT 1;

    -- Contrato futuro más próximo en cualquier estado no reemplazado
    SELECT cc.id, cc.contract_number, cc.status, cc.start_date, cc.end_date
    INTO v_own_future_any
    FROM public.company_contracts cc
    WHERE cc.company_id = p_company_id
      AND cc.status <> 'replaced'
      AND cc.start_date > p_today
    ORDER BY cc.start_date ASC, cc.created_at ASC, cc.id ASC
    LIMIT 1;

    -- 1.7. Comprobación 1: Contrato propio activo y vigente hoy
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

    -- 1.8. Comprobación 2: Último contrato propio operativo ya iniciado
    SELECT cc.id, cc.contract_number, cc.status, cc.start_date, cc.end_date
    INTO v_own_operative
    FROM public.company_contracts cc
    WHERE cc.company_id = p_company_id
      AND cc.status <> 'replaced'
      AND (cc.start_date IS NULL OR cc.start_date <= p_today)
    ORDER BY COALESCE(cc.start_date, cc.created_at::DATE) DESC, cc.created_at DESC, cc.id DESC
    LIMIT 1;

    IF v_own_operative.id IS NOT NULL THEN
        -- 1.8.1. Suspensión expresa actual del contrato propio (Bloqueo absoluto sin fallback)
        IF v_own_operative.status = 'suspended' THEN
            RETURN QUERY SELECT 
                FALSE, 'CONTRATO_PROPIO_SUSPENDIDO'::VARCHAR(100), v_own_operative.id, 'OWN'::VARCHAR(20), 
                v_own_operative.contract_number, 'suspended'::VARCHAR(30), 'CRITICAL'::VARCHAR(20), 
                'SUSPENDED'::VARCHAR(50), 'El contrato propio de la empresa se encuentra suspendido por MotoJAT.'::TEXT;
            RETURN;
        END IF;

        -- 1.8.2. Cancelación expresa propia (Bloqueo absoluto; no habilita herencia automática)
        IF v_own_operative.status = 'cancelled' THEN
            RETURN QUERY SELECT 
                FALSE, 'CONTRATO_PROPIO_CANCELADO_SIN_AUTORIZACION'::VARCHAR(100), v_own_operative.id, 'OWN'::VARCHAR(20), 
                v_own_operative.contract_number, 'cancelled'::VARCHAR(30), 'CRITICAL'::VARCHAR(20), 
                'CANCELLED'::VARCHAR(50), 'El contrato propio fue cancelado formalmente. No se permite herencia automática tras rescisión.'::TEXT;
            RETURN;
        END IF;

        -- 1.8.3. Borrador propio iniciado pero no aprobado
        IF v_own_operative.status = 'draft' THEN
            RETURN QUERY SELECT 
                FALSE, 'CONTRATO_EN_BORRADOR_NO_APROBADO'::VARCHAR(100), v_own_operative.id, 'OWN'::VARCHAR(20), 
                v_own_operative.contract_number, 'draft_unapproved'::VARCHAR(30), 'WARNING'::VARCHAR(20), 
                'DRAFT_PENDING'::VARCHAR(50), 'El contrato propio se encuentra en estado borrador y no ha sido formalizado ni activado.'::TEXT;
            RETURN;
        END IF;

        -- 1.8.4. Contrato propio vencido en prórroga operativa continua
        IF v_own_operative.status = 'expired' OR (v_own_operative.end_date IS NOT NULL AND v_own_operative.end_date < p_today) THEN
            -- Caso A: Existe renovación futura activa y aprobada
            IF v_own_future_active.id IS NOT NULL THEN
                RETURN QUERY SELECT 
                    TRUE, NULL::VARCHAR(100), v_own_operative.id, 'OWN'::VARCHAR(20), 
                    v_own_operative.contract_number, 'expired_operative'::VARCHAR(30), 'INFO'::VARCHAR(20), 
                    'RENEWAL_SCHEDULED'::VARCHAR(50), 
                    format('Contrato propio (%s) vencido el %s (prórroga activa). Renovación (%s) ya registrada para iniciar el %s.', 
                           v_own_operative.contract_number, COALESCE(v_own_operative.end_date::TEXT, 's/f'), 
                           v_own_future_active.contract_number, v_own_future_active.start_date)::TEXT;
                RETURN;
            -- Caso B: Existe un borrador de contrato futuro en negociación
            ELSIF v_own_future_any.id IS NOT NULL AND v_own_future_any.status = 'draft' THEN
                RETURN QUERY SELECT 
                    TRUE, NULL::VARCHAR(100), v_own_operative.id, 'OWN'::VARCHAR(20), 
                    v_own_operative.contract_number, 'expired_operative'::VARCHAR(30), 'WARNING'::VARCHAR(20), 
                    'RENEWAL_REQUIRED'::VARCHAR(50), 
                    format('Contrato propio (%s) vencido el %s (prórroga activa). Se detectó borrador de renovación (%s) pendiente de aprobación.', 
                           v_own_operative.contract_number, COALESCE(v_own_operative.end_date::TEXT, 's/f'), 
                           v_own_future_any.contract_number)::TEXT;
                RETURN;
            -- Caso C: El contrato futuro registrado está cancelado o suspendido (no es renovación válida)
            ELSIF v_own_future_any.id IS NOT NULL AND v_own_future_any.status IN ('cancelled', 'suspended') THEN
                RETURN QUERY SELECT 
                    TRUE, NULL::VARCHAR(100), v_own_operative.id, 'OWN'::VARCHAR(20), 
                    v_own_operative.contract_number, 'expired_operative'::VARCHAR(30), 'WARNING'::VARCHAR(20), 
                    'RENEWAL_REQUIRED'::VARCHAR(50), 
                    format('Contrato propio (%s) vencido el %s (prórroga activa). El contrato futuro registrado (%s) está %s; requiere gestión urgente de renovación.', 
                           v_own_operative.contract_number, COALESCE(v_own_operative.end_date::TEXT, 's/f'), 
                           v_own_future_any.contract_number, v_own_future_any.status)::TEXT;
                RETURN;
            -- Caso D: Sin renovación futura registrada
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
            -- Salvaguarda: contrato operativo propio sin fecha de fin vencida
            RETURN QUERY SELECT 
                TRUE, NULL::VARCHAR(100), v_own_operative.id, 'OWN'::VARCHAR(20), 
                v_own_operative.contract_number, v_own_operative.status::VARCHAR(30), 'NONE'::VARCHAR(20), 
                'NONE'::VARCHAR(50), 'Contrato propio operativo vigente.'::TEXT;
            RETURN;
        END IF;
    END IF;

    -- 1.9. Si no existe contrato operativo previo ni contrato futuro activo, evaluar contratos futuros no formalizados
    IF v_own_future_active.id IS NULL AND v_own_future_any.id IS NOT NULL THEN
        -- Contrato futuro propio cancelado: bloquea y no permite herencia
        IF v_own_future_any.status = 'cancelled' THEN
            RETURN QUERY SELECT 
                FALSE, 'CONTRATO_FUTURO_CANCELADO'::VARCHAR(100), v_own_future_any.id, 'OWN'::VARCHAR(20), 
                v_own_future_any.contract_number, 'cancelled'::VARCHAR(30), 'CRITICAL'::VARCHAR(20), 
                'CANCELLED'::VARCHAR(50), 
                'El contrato propio programado fue cancelado formalmente. No se permite herencia automática ni cobertura puente.'::TEXT;
            RETURN;
        -- Contrato futuro propio suspendido: bloquea y no permite cobertura puente
        ELSIF v_own_future_any.status = 'suspended' THEN
            RETURN QUERY SELECT 
                FALSE, 'CONTRATO_FUTURO_SUSPENDIDO'::VARCHAR(100), v_own_future_any.id, 'OWN'::VARCHAR(20), 
                v_own_future_any.contract_number, 'suspended'::VARCHAR(30), 'CRITICAL'::VARCHAR(20), 
                'SUSPENDED'::VARCHAR(50), 
                'El contrato propio programado se encuentra suspendido por MotoJAT. No se permite cobertura puente.'::TEXT;
            RETURN;
        -- Contrato futuro propio en borrador
        ELSIF v_own_future_any.status = 'draft' THEN
            RETURN QUERY SELECT 
                FALSE, 'CONTRATO_FUTURO_BORRADOR'::VARCHAR(100), v_own_future_any.id, 'OWN'::VARCHAR(20), 
                v_own_future_any.contract_number, 'draft_unapproved'::VARCHAR(30), 'WARNING'::VARCHAR(20), 
                'DRAFT_PENDING'::VARCHAR(50), 
                'El contrato propio programado se encuentra en estado borrador y no ha sido aprobado ni activado.'::TEXT;
            RETURN;
        END IF;
    END IF;

    -- 1.10. Comprobación 3: Sucursales (Evaluación interna de matriz con p_depth = 1)
    IF v_parent_id IS NOT NULL THEN
        SELECT * INTO v_parent_resolution 
        FROM public._resolve_effective_company_contract_internal(v_parent_id, p_today, p_depth + 1);

        -- 1.10.1. Cobertura Puente: Sucursal con contrato futuro activo aprobado y sin contrato anterior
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

        -- 1.10.2. Herencia Plena: Sucursal sin ningún contrato propio registrado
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

    -- 1.11. Empresa matriz o independiente con únicamente contrato futuro propio aprobado
    IF v_own_future_active.id IS NOT NULL THEN
        RETURN QUERY SELECT 
            FALSE, 'CONTRATO_FUTURO_PENDIENTE_INICIO'::VARCHAR(100), v_own_future_active.id, 'OWN'::VARCHAR(20), 
            v_own_future_active.contract_number, 'future_pending'::VARCHAR(30), 'INFO'::VARCHAR(20), 
            'FUTURE_SCHEDULED'::VARCHAR(50), 
            format('Contrato propio registrado programado para iniciar vigencia el %s.', v_own_future_active.start_date)::TEXT;
        RETURN;
    END IF;

    -- 1.12. Empresa sin ningún contrato corporativo registrado
    RETURN QUERY SELECT 
        FALSE, 'SIN_CONTRATO_REGISTRADO'::VARCHAR(100), NULL::UUID, 'NONE'::VARCHAR(20), 
        NULL::VARCHAR(100), 'none'::VARCHAR(30), 'CRITICAL'::VARCHAR(20), 
        'NO_CONTRACT'::VARCHAR(50), 'La empresa no cuenta con ningún contrato corporativo registrado.'::TEXT;
END;
$$;

-- Permisos del motor interno: revocados de usuarios y concedidos únicamente a superusuario/servicio
REVOKE EXECUTE ON FUNCTION public._resolve_effective_company_contract_internal(UUID, DATE, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._resolve_effective_company_contract_internal(UUID, DATE, INT) TO postgres, service_role;

COMMENT ON FUNCTION public._resolve_effective_company_contract_internal IS 
  'Internal trusted contract resolution engine with depth bounding, cycle detection, and full status evaluation.';


-- --------------------------------------------------------------------
-- 2. FUNCIÓN PÚBLICA CANÓNICA CON CONTROL DE ACCESO MULTITENANT
-- --------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.resolve_effective_company_contract(
    p_company_id UUID,
    p_as_of_date DATE DEFAULT NULL
)
RETURNS TABLE (
    ticket_allowed BOOLEAN,
    block_reason VARCHAR(100),
    contract_id UUID,
    contract_source VARCHAR(20),       -- 'OWN', 'INHERITED', 'NONE'
    contract_number VARCHAR(100),
    contract_status VARCHAR(30),       -- 'active', 'expired_operative', 'suspended', 'cancelled', 'draft_unapproved', 'bridge_operative', 'future_pending', 'none'
    warning_level VARCHAR(20),         -- 'NONE', 'INFO', 'WARNING', 'CRITICAL'
    warning_code VARCHAR(50),          -- 'NONE', 'RENEWAL_REQUIRED', 'RENEWAL_SCHEDULED', 'FUTURE_SCHEDULED', 'FUTURE_BRIDGE', 'SUSPENDED', 'CANCELLED', 'DRAFT_PENDING', 'NO_CONTRACT', 'COMPANY_INACTIVE', 'MODE_DISABLED', 'INVALID_HIERARCHY'
    warning_message TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_caller_id UUID;
    v_caller_role VARCHAR(50);
    v_today DATE;
BEGIN
    -- 2.1. Seguridad y control de acceso multi-inquilino en punto de entrada
    v_caller_id := auth.uid();

    IF v_caller_id IS NOT NULL THEN
        -- Consulta de rol dentro de profiles
        SELECT role INTO v_caller_role FROM public.profiles WHERE id = v_caller_id;

        -- CLIENT_USER: Aislamiento estricto multi-inquilino
        -- Solo puede consultar empresas a las que pertenece formalmente en company_users
        IF v_caller_role = 'CLIENT_USER' THEN
            IF NOT EXISTS (
                SELECT 1 FROM public.company_users cu 
                WHERE cu.profile_id = v_caller_id AND cu.company_id = p_company_id
            ) THEN
                RAISE EXCEPTION 'Acceso denegado: no está autorizado para consultar la situación contractual de esta empresa.'
                    USING ERRCODE = '42501';
            END IF;
        -- Personal interno de MotoJAT autorizado
        ELSIF v_caller_role NOT IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR') THEN
            RAISE EXCEPTION 'Acceso denegado: rol de usuario no autorizado para consultar contratos corporativos.'
                USING ERRCODE = '42501';
        END IF;
    ELSE
        -- Sin auth.uid(): solo permitido para sesiones internas de base de datos (postgres / service_role)
        IF CURRENT_USER NOT IN ('postgres', 'service_role') THEN
            RAISE EXCEPTION 'Acceso denegado: contexto de ejecución no autenticado.'
                USING ERRCODE = '42501';
        END IF;
    END IF;

    -- 2.2. Determinación de la fecha comercial local de Bolivia
    v_today := COALESCE(p_as_of_date, (NOW() AT TIME ZONE 'America/La_Paz')::DATE);

    -- 2.3. Delegación al motor interno (profundidad inicial 0)
    RETURN QUERY 
    SELECT * FROM public._resolve_effective_company_contract_internal(p_company_id, v_today, 0);
END;
$$;

-- Permisos para la función pública canónica
REVOKE EXECUTE ON FUNCTION public.resolve_effective_company_contract(UUID, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_effective_company_contract(UUID, DATE) TO authenticated, service_role, postgres;

COMMENT ON FUNCTION public.resolve_effective_company_contract IS 
  'Canonical deterministic resolver for corporate contracts, operational continuity, bridge coverage, and Ticket eligibility with multitenant isolation.';
