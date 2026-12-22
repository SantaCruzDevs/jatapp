-- ==============================================================================
-- MIGRATION: 20261215000007_f03_f_driver_support_rpcs.sql
-- PURPOSE (FASE 03 - BLOQUE F):
--   1. public.check_ride_ticket_eligible(p_ride_id UUID) RETURNS BOOLEAN
--      Reutiliza _resolve_effective_company_contract_internal y customers.uses_ticket_contract
--      sin exponer tablas corporativas/clientes por RLS al rol DRIVER.
--   2. public.get_driver_cash_summary(p_period TEXT, p_only_pending BOOLEAN) RETURNS JSONB
--      Deriva driver_id exclusivamente de auth.uid() y replica el redondeo por carrera
--      SUM(ROUND(total_fare * 0.80, 2)) de create_driver_settlement_atomic.
-- ==============================================================================

BEGIN;

-- ==============================================================================
-- 1. public.check_ride_ticket_eligible(UUID)
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.check_ride_ticket_eligible(
    p_ride_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_user_id UUID;
    v_user_role VARCHAR(50);
    v_driver_id UUID;
    v_ride RECORD;
    v_today DATE;
    v_ticket_allowed BOOLEAN := FALSE;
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

    v_user_role := UPPER(COALESCE(public.get_user_role(), ''));
    IF v_user_role NOT IN ('DRIVER', 'OPERATOR', 'SUPERVISOR', 'ADMIN', 'SUPERADMIN') THEN
        RAISE EXCEPTION 'Permiso denegado: rol no autorizado para verificar elegibilidad de ticket.'
            USING ERRCODE = '42501';
    END IF;

    IF p_ride_id IS NULL THEN
        RETURN FALSE;
    END IF;

    SELECT r.id, r.driver_id, r.company_id, r.customer_id
    INTO v_ride
    FROM public.rides r
    WHERE r.id = p_ride_id;

    IF v_ride.id IS NULL THEN
        RETURN FALSE;
    END IF;

    IF v_user_role = 'DRIVER' THEN
        SELECT d.id INTO v_driver_id
        FROM public.drivers d
        WHERE d.profile_id = v_user_id;

        IF v_driver_id IS NULL OR v_ride.driver_id IS DISTINCT FROM v_driver_id THEN
            RAISE EXCEPTION 'Permiso denegado: la carrera no pertenece al conductor autenticado.'
                USING ERRCODE = '42501';
        END IF;
    END IF;

    IF v_ride.company_id IS NOT NULL THEN
        v_today := (NOW() AT TIME ZONE 'America/La_Paz')::DATE;
        SELECT COALESCE(t.ticket_allowed, FALSE)
        INTO v_ticket_allowed
        FROM public._resolve_effective_company_contract_internal(v_ride.company_id, v_today, 0) t
        LIMIT 1;

        RETURN COALESCE(v_ticket_allowed, FALSE);
    END IF;

    IF v_ride.customer_id IS NOT NULL THEN
        SELECT EXISTS (
            SELECT 1
            FROM public.customers c
            WHERE c.id = v_ride.customer_id
              AND c.uses_ticket_contract IS TRUE
              AND COALESCE(c.is_active, TRUE) IS TRUE
        ) INTO v_ticket_allowed;

        RETURN COALESCE(v_ticket_allowed, FALSE);
    END IF;

    RETURN FALSE;
END;
$$;

ALTER FUNCTION public.check_ride_ticket_eligible(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.check_ride_ticket_eligible(UUID) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.check_ride_ticket_eligible(UUID) TO authenticated;

-- ==============================================================================
-- 2. public.get_driver_cash_summary(TEXT, BOOLEAN)
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.get_driver_cash_summary(
    p_period TEXT DEFAULT 'today',
    p_only_pending BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_user_id UUID;
    v_user_role VARCHAR(50);
    v_driver_id UUID;
    v_period TEXT;
    v_only_pending BOOLEAN;
    v_local_now TIMESTAMP;
    v_start_at TIMESTAMPTZ := NULL;
    v_end_at TIMESTAMPTZ := NULL;
    v_total_rides INT := 0;
    v_gross_amount NUMERIC(12, 2) := 0.00;
    v_driver_share_80 NUMERIC(12, 2) := 0.00;
    v_central_share_20 NUMERIC(12, 2) := 0.00;
    v_cash_amount NUMERIC(12, 2) := 0.00;
    v_qr_amount NUMERIC(12, 2) := 0.00;
    v_ticket_amount NUMERIC(12, 2) := 0.00;
    v_ticket_pending_amount NUMERIC(12, 2) := 0.00;
    v_ticket_settled_amount NUMERIC(12, 2) := 0.00;
    v_net_balance NUMERIC(12, 2) := 0.00;
    v_result_type TEXT := 'conciliado';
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

    v_user_role := UPPER(COALESCE(public.get_user_role(), ''));
    IF v_user_role IS DISTINCT FROM 'DRIVER' THEN
        RAISE EXCEPTION 'Permiso denegado: solo un conductor autenticado puede consultar su resumen.'
            USING ERRCODE = '42501';
    END IF;

    SELECT d.id INTO v_driver_id
    FROM public.drivers d
    WHERE d.profile_id = v_user_id
      AND d.status <> 'baja';

    IF v_driver_id IS NULL THEN
        RAISE EXCEPTION 'Permiso denegado: perfil de conductor operativo no encontrado.'
            USING ERRCODE = '42501';
    END IF;

    v_period := LOWER(COALESCE(NULLIF(TRIM(p_period), ''), 'today'));
    v_only_pending := COALESCE(p_only_pending, FALSE);
    v_local_now := NOW() AT TIME ZONE 'America/La_Paz';

    IF v_period = 'today' THEN
        v_start_at := (date_trunc('day', v_local_now)) AT TIME ZONE 'America/La_Paz';
        v_end_at := (date_trunc('day', v_local_now) + INTERVAL '1 day') AT TIME ZONE 'America/La_Paz';
    ELSIF v_period = 'week' THEN
        -- Semana operativa JAT (getJatOperationalWeek):
        -- Lunes 00:00:00 a Sábado 23:59:59.999 en America/La_Paz (domingo excluido).
        -- Si hoy es domingo (ISODOW = 7), evalúa la semana operativa anterior [lun anterior, dom 00:00).
        IF EXTRACT(ISODOW FROM v_local_now) = 7 THEN
            v_start_at := (date_trunc('day', v_local_now) - INTERVAL '6 days') AT TIME ZONE 'America/La_Paz';
            v_end_at := (date_trunc('day', v_local_now)) AT TIME ZONE 'America/La_Paz';
        ELSE
            v_start_at := (date_trunc('week', v_local_now)) AT TIME ZONE 'America/La_Paz';
            v_end_at := (date_trunc('week', v_local_now) + INTERVAL '6 days') AT TIME ZONE 'America/La_Paz';
        END IF;
    ELSIF v_period = 'month' THEN
        v_start_at := (date_trunc('month', v_local_now)) AT TIME ZONE 'America/La_Paz';
        v_end_at := (date_trunc('month', v_local_now) + INTERVAL '1 month') AT TIME ZONE 'America/La_Paz';
    ELSIF v_period = 'all' THEN
        v_start_at := NULL;
        v_end_at := NULL;
    ELSE
        RAISE EXCEPTION 'Parámetro p_period inválido: %. Valores permitidos: today, week, month, all.', v_period;
    END IF;

    SELECT
        COUNT(*)::INT,
        COALESCE(SUM(COALESCE(r.total_fare, 0.00)), 0.00),
        COALESCE(SUM(ROUND(COALESCE(r.total_fare, 0.00) * 0.80, 2)), 0.00),
        COALESCE(SUM(COALESCE(r.total_fare, 0.00) - ROUND(COALESCE(r.total_fare, 0.00) * 0.80, 2)), 0.00),
        COALESCE(SUM(COALESCE(r.total_fare, 0.00)) FILTER (WHERE LOWER(COALESCE(r.payment_method, '')) IN ('efectivo', 'cash')), 0.00),
        COALESCE(SUM(COALESCE(r.total_fare, 0.00)) FILTER (WHERE LOWER(COALESCE(r.payment_method, '')) = 'qr'), 0.00),
        COALESCE(SUM(COALESCE(r.total_fare, 0.00)) FILTER (WHERE LOWER(COALESCE(r.payment_method, '')) = 'ticket'), 0.00),
        COALESCE(SUM(COALESCE(r.total_fare, 0.00)) FILTER (WHERE LOWER(COALESCE(r.payment_method, '')) = 'ticket' AND COALESCE(r.is_settled, FALSE) = FALSE), 0.00),
        COALESCE(SUM(COALESCE(r.total_fare, 0.00)) FILTER (WHERE LOWER(COALESCE(r.payment_method, '')) = 'ticket' AND COALESCE(r.is_settled, FALSE) = TRUE), 0.00)
    INTO
        v_total_rides,
        v_gross_amount,
        v_driver_share_80,
        v_central_share_20,
        v_cash_amount,
        v_qr_amount,
        v_ticket_amount,
        v_ticket_pending_amount,
        v_ticket_settled_amount
    FROM public.rides r
    WHERE r.driver_id = v_driver_id
      AND r.status = 'completed'
      AND (NOT v_only_pending OR COALESCE(r.is_settled, FALSE) = FALSE)
      AND (v_start_at IS NULL OR r.created_at >= v_start_at)
      AND (v_end_at IS NULL OR r.created_at < v_end_at);

    v_net_balance := ROUND(v_driver_share_80 - v_cash_amount - v_qr_amount, 2);

    IF v_net_balance > 0.009 THEN
        v_result_type := 'motojat_paga';
    ELSIF v_net_balance < -0.009 THEN
        v_result_type := 'motoquero_rinde';
    ELSE
        v_result_type := 'conciliado';
    END IF;

    RETURN jsonb_build_object(
        'period', v_period,
        'only_pending', v_only_pending,
        'total_rides', v_total_rides,
        'gross_amount', v_gross_amount,
        'driver_share_80', v_driver_share_80,
        'central_share_20', v_central_share_20,
        'cash_amount', v_cash_amount,
        'qr_amount', v_qr_amount,
        'ticket_amount', v_ticket_amount,
        'ticket_pending_amount', v_ticket_pending_amount,
        'ticket_settled_amount', v_ticket_settled_amount,
        'net_balance', v_net_balance,
        'result_type', v_result_type,
        'result_amount', ABS(v_net_balance)
    );
END;
$$;

ALTER FUNCTION public.get_driver_cash_summary(TEXT, BOOLEAN) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_driver_cash_summary(TEXT, BOOLEAN) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.get_driver_cash_summary(TEXT, BOOLEAN) TO authenticated;

COMMIT;
