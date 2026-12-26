-- ==============================================================================
-- Migración: 20261226000001_f08_b4b_quotation_acceptance_and_reservations.sql
-- Propósito: FASE 08 — Bloque 4B: Cotización unificada (MANUAL_OPERATOR /
--            AUTOMATIC_MAP), aceptación/rechazo expreso del cliente, reservas
--            temporales de motoqueros favoritos (máx. 10 min), endpoint sync
--            consolidado y protección multicapa de columnas críticas de rides.
-- ==============================================================================

BEGIN;

-- ------------------------------------------------------------------------------
-- 1. Tabla public.ride_quotes
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ride_quotes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ride_id UUID NOT NULL REFERENCES public.rides(id) ON DELETE CASCADE,
    quote_source VARCHAR(30) NOT NULL
        CHECK (quote_source IN ('MANUAL_OPERATOR', 'AUTOMATIC_MAP')),
    proposed_fare NUMERIC(10,2) NOT NULL
        CHECK (proposed_fare > 0 AND proposed_fare <= 99999.99),
    quote_status VARCHAR(30) NOT NULL DEFAULT 'PENDING_RESPONSE'
        CHECK (quote_status IN ('PENDING_RESPONSE', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'SUPERSEDED')),
    created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    expires_at TIMESTAMPTZ NOT NULL,
    responded_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    responded_at TIMESTAMPTZ,
    response_reason TEXT,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    CONSTRAINT uq_ride_quotes_id_ride UNIQUE (id, ride_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_ride_quotes_one_pending_per_ride
    ON public.ride_quotes (ride_id)
    WHERE quote_status = 'PENDING_RESPONSE';

CREATE INDEX IF NOT EXISTS idx_ride_quotes_ride_created
    ON public.ride_quotes (ride_id, created_at DESC);

ALTER TABLE public.ride_quotes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ride_quotes FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.ride_quotes TO authenticated;
GRANT ALL ON TABLE public.ride_quotes TO service_role;

DROP POLICY IF EXISTS ride_quotes_select_policy ON public.ride_quotes;
CREATE POLICY ride_quotes_select_policy ON public.ride_quotes
    FOR SELECT USING (
        public.is_active_account()
        AND (
            public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')
            OR EXISTS (
                SELECT 1
                FROM public.rides r
                JOIN public.company_users cu ON cu.profile_id = auth.uid() AND cu.is_active = TRUE
                WHERE r.id = ride_quotes.ride_id
                  AND cu.root_company_id = r.root_company_id_snapshot
                  AND (
                      cu.corporate_role = 'PRIMARY_ADMIN'
                      OR (cu.corporate_role = 'REQUESTER' AND r.customer_id = cu.customer_id)
                  )
            )
        )
    );

-- ------------------------------------------------------------------------------
-- 2. Tabla public.driver_quote_reservations (máximo 10 minutos, sin renovación)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.driver_quote_reservations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ride_id UUID NOT NULL REFERENCES public.rides(id) ON DELETE CASCADE,
    quote_id UUID REFERENCES public.ride_quotes(id) ON DELETE SET NULL,
    driver_id UUID NOT NULL REFERENCES public.drivers(id) ON DELETE CASCADE,
    company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    status VARCHAR(30) NOT NULL DEFAULT 'ACTIVE'
        CHECK (status IN ('ACTIVE', 'CONSUMED', 'RELEASED', 'EXPIRED', 'UNAVAILABLE_AT_ACCEPT')),
    reserved_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    reserved_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    reservation_expires_at TIMESTAMPTZ NOT NULL,
    released_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    released_at TIMESTAMPTZ,
    release_reason TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_dqr_one_active_per_ride
    ON public.driver_quote_reservations (ride_id)
    WHERE status = 'ACTIVE';

CREATE UNIQUE INDEX IF NOT EXISTS uq_dqr_one_active_per_driver
    ON public.driver_quote_reservations (driver_id)
    WHERE status = 'ACTIVE';

CREATE INDEX IF NOT EXISTS idx_dqr_driver_status
    ON public.driver_quote_reservations (driver_id, status, reservation_expires_at);

ALTER TABLE public.driver_quote_reservations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.driver_quote_reservations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.driver_quote_reservations TO authenticated;
GRANT ALL ON TABLE public.driver_quote_reservations TO service_role;

DROP POLICY IF EXISTS dqr_select_policy ON public.driver_quote_reservations;
CREATE POLICY dqr_select_policy ON public.driver_quote_reservations
    FOR SELECT USING (
        public.is_active_account()
        AND (
            public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')
            OR EXISTS (
                SELECT 1
                FROM public.rides r
                JOIN public.company_users cu ON cu.profile_id = auth.uid() AND cu.is_active = TRUE
                WHERE r.id = driver_quote_reservations.ride_id
                  AND cu.root_company_id = r.root_company_id_snapshot
                  AND (
                      cu.corporate_role = 'PRIMARY_ADMIN'
                      OR (cu.corporate_role = 'REQUESTER' AND r.customer_id = cu.customer_id)
                  )
            )
        )
    );

-- ------------------------------------------------------------------------------
-- 3. Extensión de public.rides y privilegios por columna
-- ------------------------------------------------------------------------------
ALTER TABLE public.rides
    DROP CONSTRAINT IF EXISTS rides_fare_status_check;

ALTER TABLE public.rides
    ADD CONSTRAINT rides_fare_status_check
    CHECK (fare_status IN ('confirmed', 'pending_confirmation', 'quoted', 'rejected', 'expired'));

ALTER TABLE public.rides
    ADD COLUMN IF NOT EXISTS active_quote_id UUID;

ALTER TABLE public.rides
    DROP CONSTRAINT IF EXISTS fk_rides_active_quote_same_ride;

ALTER TABLE public.rides
    ADD CONSTRAINT fk_rides_active_quote_same_ride
    FOREIGN KEY (active_quote_id, id)
    REFERENCES public.ride_quotes (id, ride_id);

CREATE INDEX IF NOT EXISTS idx_rides_corp_active_sync
    ON public.rides (root_company_id_snapshot, customer_id, updated_at DESC)
    WHERE status IN ('pending', 'assigned', 'ontheway')
       OR fare_status IN ('pending_confirmation', 'quoted', 'expired');

-- Revocar UPDATE a nivel de tabla y conceder únicamente columnas no protegidas
REVOKE UPDATE ON TABLE public.rides FROM PUBLIC, anon, authenticated;
GRANT UPDATE (
    observations,
    priority,
    cargo_description,
    pickup_address,
    destination_address
) ON public.rides TO authenticated;

-- ------------------------------------------------------------------------------
-- 4. Trigger BEFORE UPDATE: Protección multicapa e invariantes de cotización
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.protect_ride_quote_integrity()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_quote RECORD;
    v_expected_total NUMERIC(10,2);
BEGIN
    -- Capa 1: Sesiones directas (no SECURITY DEFINER propiedad de postgres)
    IF current_user <> 'postgres' THEN
        IF NEW.initial_fare IS DISTINCT FROM OLD.initial_fare
           OR NEW.total_fare IS DISTINCT FROM OLD.total_fare
           OR NEW.fare_status IS DISTINCT FROM OLD.fare_status
           OR NEW.active_quote_id IS DISTINCT FROM OLD.active_quote_id
           OR NEW.fare_confirmed_by IS DISTINCT FROM OLD.fare_confirmed_by
           OR NEW.fare_confirmed_at IS DISTINCT FROM OLD.fare_confirmed_at
           OR NEW.driver_id IS DISTINCT FROM OLD.driver_id
           OR NEW.status IS DISTINCT FROM OLD.status
           OR NEW.is_settled IS DISTINCT FROM OLD.is_settled
           OR NEW.settlement_id IS DISTINCT FROM OLD.settlement_id THEN
            RAISE EXCEPTION 'Operación denegada: las columnas críticas de public.rides solo pueden modificarse mediante RPC autorizada.'
                USING ERRCODE = '42501';
        END IF;
        RETURN NEW;
    END IF;

    -- Capa 2: Invariante de despacho (aplica incluso a RPCs SECURITY DEFINER)
    IF NEW.status IN ('assigned', 'ontheway', 'completed') AND NEW.fare_status <> 'confirmed' THEN
        RAISE EXCEPTION 'Invariante violada: no se puede asignar ni iniciar una carrera sin fare_status = confirmed (actual: %).', NEW.fare_status
            USING ERRCODE = '23514';
    END IF;

    -- Capa 3: Inmutabilidad tras confirmación
    IF OLD.fare_status = 'confirmed' THEN
        IF NEW.fare_status IS DISTINCT FROM 'confirmed' THEN
            RAISE EXCEPTION 'Invariante violada: una carrera con tarifa confirmada no puede regresar a estado %.', NEW.fare_status
                USING ERRCODE = '23514';
        END IF;
        IF NEW.initial_fare IS DISTINCT FROM OLD.initial_fare THEN
            RAISE EXCEPTION 'Invariante violada: initial_fare es inmutable después de confirmada la tarifa.'
                USING ERRCODE = '23514';
        END IF;
        IF NEW.active_quote_id IS DISTINCT FROM OLD.active_quote_id THEN
            RAISE EXCEPTION 'Invariante violada: active_quote_id es inmutable después de confirmada la tarifa.'
                USING ERRCODE = '23514';
        END IF;
    END IF;

    -- Capa 4: Transición desde cotización hacia confirmed exige cotización ACCEPTED en ride_quotes
    IF OLD.fare_status IN ('pending_confirmation', 'quoted', 'rejected', 'expired')
       AND NEW.fare_status = 'confirmed' THEN
        IF NEW.active_quote_id IS NULL THEN
            RAISE EXCEPTION 'Invariante violada: la confirmación desde cotización requiere active_quote_id.'
                USING ERRCODE = '23514';
        END IF;

        SELECT id, ride_id, quote_status, proposed_fare
        INTO v_quote
        FROM public.ride_quotes
        WHERE id = NEW.active_quote_id
          AND ride_id = NEW.id;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Invariante violada: active_quote_id no pertenece a esta carrera.'
                USING ERRCODE = '23514';
        END IF;

        IF v_quote.quote_status <> 'ACCEPTED' THEN
            RAISE EXCEPTION 'Invariante violada: solo se puede confirmar con cotización en estado ACCEPTED (actual: %).', v_quote.quote_status
                USING ERRCODE = '23514';
        END IF;

        IF NEW.initial_fare IS DISTINCT FROM v_quote.proposed_fare THEN
            RAISE EXCEPTION 'Invariante violada: initial_fare (%) debe coincidir con proposed_fare (%).', NEW.initial_fare, v_quote.proposed_fare
                USING ERRCODE = '23514';
        END IF;

        v_expected_total := v_quote.proposed_fare
            + COALESCE(NEW.wait_time_cost, 0.00)
            + CASE WHEN NEW.surcharge_status = 'approved' THEN COALESCE(NEW.surcharge_amount, 0.00) ELSE 0.00 END;

        IF NEW.total_fare IS DISTINCT FROM v_expected_total THEN
            RAISE EXCEPTION 'Invariante violada: total_fare (%) incoherente con expected (%).', NEW.total_fare, v_expected_total
                USING ERRCODE = '23514';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_ride_quote_integrity ON public.rides;
CREATE TRIGGER trg_protect_ride_quote_integrity
    BEFORE UPDATE ON public.rides
    FOR EACH ROW
    EXECUTE FUNCTION public.protect_ride_quote_integrity();

-- ------------------------------------------------------------------------------
-- 5. Deshabilitar confirmación directa: confirm_ride_fare_atomic
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.confirm_ride_fare_atomic(
    p_ride_id UUID,
    p_new_fare NUMERIC
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    RAISE EXCEPTION 'Permiso denegado: la confirmación directa sin aceptación del cliente está deshabilitada. Utilice quote_ride_fare_atomic.'
        USING ERRCODE = '42501';
END;
$$;

ALTER FUNCTION public.confirm_ride_fare_atomic(UUID, NUMERIC) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.confirm_ride_fare_atomic(UUID, NUMERIC) FROM PUBLIC, anon, service_role, authenticated;

-- ------------------------------------------------------------------------------
-- 6. RPC: quote_ride_fare_atomic (Central emite cotización, máx. 10 min)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.quote_ride_fare_atomic(
    p_ride_id UUID,
    p_proposed_fare NUMERIC,
    p_expires_in_minutes INT DEFAULT 10,
    p_quote_source VARCHAR(30) DEFAULT 'MANUAL_OPERATOR',
    p_metadata JSONB DEFAULT '{}'::jsonb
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
    v_prev_quote RECORD;
    v_ttl_minutes INT;
    v_expires_at TIMESTAMPTZ;
    v_new_quote_id UUID;
    v_new_quote_status VARCHAR(30);
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL OR auth.role() = 'service_role' THEN
        RAISE EXCEPTION 'Permiso denegado: autenticación humana requerida para cotizar carreras.'
            USING ERRCODE = '42501';
    END IF;

    IF public.is_active_account() IS NOT TRUE THEN
        RAISE EXCEPTION 'Permiso denegado: cuenta inactiva o sesión revocada.'
            USING ERRCODE = '42501';
    END IF;

    v_user_role := UPPER(COALESCE(public.get_user_role(), ''));
    IF v_user_role = '' OR v_user_role NOT IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR') THEN
        RAISE EXCEPTION 'Permiso denegado: rol no autorizado para cotizar carreras.'
            USING ERRCODE = '42501';
    END IF;

    IF p_proposed_fare IS NULL OR p_proposed_fare <= 0 OR p_proposed_fare > 99999.99 THEN
        RETURN jsonb_build_object('success', false, 'error', 'El importe cotizado debe ser mayor a 0.00 Bs y menor o igual a 99,999.99 Bs.');
    END IF;

    IF p_quote_source NOT IN ('MANUAL_OPERATOR', 'AUTOMATIC_MAP') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Origen de cotización inválido.');
    END IF;

    v_ttl_minutes := COALESCE(p_expires_in_minutes, 10);
    IF v_ttl_minutes < 1 OR v_ttl_minutes > 10 THEN
        RETURN jsonb_build_object('success', false, 'error', 'La vigencia de la cotización debe estar entre 1 y 10 minutos.');
    END IF;

    -- Lock 1: public.rides
    SELECT * INTO v_ride
    FROM public.rides
    WHERE id = p_ride_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'La carrera no existe o fue eliminada.');
    END IF;

    IF v_ride.status <> 'pending' THEN
        RETURN jsonb_build_object('success', false, 'error', format('No se puede cotizar una carrera en estado %s.', UPPER(v_ride.status)));
    END IF;

    IF v_ride.fare_status NOT IN ('pending_confirmation', 'quoted', 'expired') THEN
        RETURN jsonb_build_object('success', false, 'error', format('La carrera no admite cotización en estado tarifario %s.', v_ride.fare_status));
    END IF;

    -- Lock 2: resolver cotización PENDING_RESPONSE previa ANTES de insertar nueva
    SELECT * INTO v_prev_quote
    FROM public.ride_quotes
    WHERE ride_id = p_ride_id
      AND quote_status = 'PENDING_RESPONSE'
    FOR UPDATE;

    IF FOUND THEN
        v_new_quote_status := CASE
            WHEN v_prev_quote.expires_at <= pg_catalog.clock_timestamp() THEN 'EXPIRED'
            ELSE 'SUPERSEDED'
        END;

        UPDATE public.ride_quotes
        SET quote_status = v_new_quote_status
        WHERE id = v_prev_quote.id;
    END IF;

    v_expires_at := pg_catalog.clock_timestamp() + make_interval(mins => v_ttl_minutes);

    INSERT INTO public.ride_quotes (
        ride_id,
        quote_source,
        proposed_fare,
        quote_status,
        created_by,
        created_at,
        expires_at,
        metadata
    ) VALUES (
        p_ride_id,
        p_quote_source,
        ROUND(p_proposed_fare, 2),
        'PENDING_RESPONSE',
        v_user_id,
        pg_catalog.clock_timestamp(),
        v_expires_at,
        COALESCE(p_metadata, '{}'::jsonb)
    )
    RETURNING id INTO v_new_quote_id;

    -- Vincular quote_id a reserva ACTIVE si existe (SIN extender reservation_expires_at)
    UPDATE public.driver_quote_reservations
    SET quote_id = v_new_quote_id
    WHERE ride_id = p_ride_id
      AND status = 'ACTIVE'
      AND reservation_expires_at > pg_catalog.clock_timestamp();

    UPDATE public.rides
    SET active_quote_id = v_new_quote_id,
        fare_status = 'quoted',
        updated_at = pg_catalog.clock_timestamp()
    WHERE id = p_ride_id;

    INSERT INTO public.ride_timeline (
        ride_id, status_from, status_to, event_title, event_description, actor_id, created_at
    ) VALUES (
        p_ride_id,
        v_ride.status,
        v_ride.status,
        'Cotización Emitida',
        format('Tarifa cotizada en Bs. %s (%s). Pendiente de aceptación del cliente hasta %s.', ROUND(p_proposed_fare, 2)::text, p_quote_source, to_char(v_expires_at, 'HH24:MI:SS')),
        v_user_id,
        pg_catalog.clock_timestamp()
    );

    RETURN jsonb_build_object(
        'success', true,
        'ride_id', p_ride_id,
        'quote_id', v_new_quote_id,
        'proposed_fare', ROUND(p_proposed_fare, 2),
        'fare_status', 'quoted',
        'expires_at', v_expires_at
    );
END;
$$;

ALTER FUNCTION public.quote_ride_fare_atomic(UUID, NUMERIC, INT, VARCHAR, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.quote_ride_fare_atomic(UUID, NUMERIC, INT, VARCHAR, JSONB) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.quote_ride_fare_atomic(UUID, NUMERIC, INT, VARCHAR, JSONB) TO authenticated;

-- ------------------------------------------------------------------------------
-- 7. RPC: respond_corporate_ride_quote_atomic (ACCEPT / REJECT del cliente)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.respond_corporate_ride_quote_atomic(
    p_ride_id UUID,
    p_quote_id UUID,
    p_decision VARCHAR(20),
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
    v_membership RECORD;
    v_root_company_id UUID;
    v_ride RECORD;
    v_quote RECORD;
    v_res RECORD;
    v_driver RECORD;
    v_decision VARCHAR(20);
    v_new_total NUMERIC(10,2);
    v_count_ontheway INT := 0;
    v_count_assigned INT := 0;
    v_assigned_driver_id UUID := NULL;
    v_assigned_movil INT := NULL;
    v_final_ride_status VARCHAR(50);
    v_reservation_outcome TEXT := 'NONE';
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL OR auth.role() = 'service_role' THEN
        RAISE EXCEPTION 'Permiso denegado: autenticación humana requerida.'
            USING ERRCODE = '42501';
    END IF;

    IF public.is_active_account() IS NOT TRUE THEN
        RAISE EXCEPTION 'Permiso denegado: cuenta inactiva o sesión revocada.'
            USING ERRCODE = '42501';
    END IF;

    v_user_role := UPPER(COALESCE(public.get_user_role(), ''));
    IF v_user_role <> 'CLIENT_USER' THEN
        RAISE EXCEPTION 'Permiso denegado: solo el cliente corporativo autorizado puede aceptar o rechazar cotizaciones.'
            USING ERRCODE = '42501';
    END IF;

    v_decision := UPPER(TRIM(COALESCE(p_decision, '')));
    IF v_decision NOT IN ('ACCEPT', 'REJECT') THEN
        RETURN jsonb_build_object('success', false, 'code', 'INVALID_DECISION', 'error', 'Decisión inválida. Debe ser ACCEPT o REJECT.');
    END IF;

    -- Lock 1: public.rides
    SELECT * INTO v_ride
    FROM public.rides
    WHERE id = p_ride_id
    FOR UPDATE;

    IF NOT FOUND OR v_ride.company_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'code', 'NOT_FOUND', 'error', 'Carrera no encontrada.');
    END IF;

    -- Validación D-039
    SELECT COALESCE(c.parent_company_id, c.id)
    INTO v_root_company_id
    FROM public.companies c
    WHERE c.id = v_ride.company_id;

    SELECT cu.id, cu.corporate_role, cu.root_company_id, cu.customer_id
    INTO v_membership
    FROM public.company_users cu
    WHERE cu.profile_id = v_user_id
      AND cu.is_active = TRUE;

    IF NOT FOUND OR v_membership.root_company_id IS DISTINCT FROM v_root_company_id THEN
        RAISE EXCEPTION 'Permiso denegado: empresa no autorizada.'
            USING ERRCODE = '42501';
    END IF;

    IF v_membership.corporate_role NOT IN ('PRIMARY_ADMIN', 'REQUESTER') THEN
        RAISE EXCEPTION 'Permiso denegado: rol corporativo no autorizado.'
            USING ERRCODE = '42501';
    END IF;

    IF v_membership.corporate_role = 'REQUESTER' THEN
        IF v_ride.customer_id IS DISTINCT FROM v_membership.customer_id THEN
            RAISE EXCEPTION 'Permiso denegado: la carrera no pertenece al solicitante.'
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

    IF v_ride.status = 'cancelled' THEN
        RETURN jsonb_build_object('success', false, 'code', 'RIDE_ALREADY_CANCELLED', 'error', 'La carrera ya fue cancelada.');
    END IF;

    IF v_ride.status <> 'pending' OR v_ride.fare_status <> 'quoted' OR v_ride.active_quote_id IS DISTINCT FROM p_quote_id THEN
        RETURN jsonb_build_object('success', false, 'code', 'QUOTE_ALREADY_RESPONDED', 'error', 'La cotización ya fue procesada o no es la cotización activa.');
    END IF;

    -- Lock 2: public.ride_quotes
    SELECT * INTO v_quote
    FROM public.ride_quotes
    WHERE id = p_quote_id
      AND ride_id = p_ride_id
    FOR UPDATE;

    IF NOT FOUND OR v_quote.quote_status <> 'PENDING_RESPONSE' THEN
        RETURN jsonb_build_object('success', false, 'code', 'QUOTE_ALREADY_RESPONDED', 'error', 'La cotización ya no está pendiente de respuesta.');
    END IF;

    -- Lock 3: public.driver_quote_reservations (si existe activa)
    SELECT * INTO v_res
    FROM public.driver_quote_reservations
    WHERE ride_id = p_ride_id
      AND status = 'ACTIVE'
    FOR UPDATE;

    -- Expiración fail-closed de la cotización
    IF v_quote.expires_at <= pg_catalog.clock_timestamp() THEN
        UPDATE public.ride_quotes
        SET quote_status = 'EXPIRED'
        WHERE id = v_quote.id;

        UPDATE public.rides
        SET fare_status = 'expired',
            updated_at = pg_catalog.clock_timestamp()
        WHERE id = p_ride_id;

        IF v_res.id IS NOT NULL THEN
            UPDATE public.driver_quote_reservations
            SET status = 'EXPIRED',
                released_at = pg_catalog.clock_timestamp(),
                release_reason = 'QUOTE_EXPIRED'
            WHERE id = v_res.id;
        END IF;

        INSERT INTO public.ride_timeline (
            ride_id, status_from, status_to, event_title, event_description, actor_id, created_at
        ) VALUES (
            p_ride_id, v_ride.status, v_ride.status, 'Cotización Vencida',
            'La cotización expiró sin respuesta del cliente. Se liberó cualquier reserva asociada.',
            v_user_id, pg_catalog.clock_timestamp()
        );

        RETURN jsonb_build_object('success', false, 'code', 'QUOTE_EXPIRED', 'error', 'La cotización ha expirado.');
    END IF;

    -- Decisión REJECT
    IF v_decision = 'REJECT' THEN
        UPDATE public.ride_quotes
        SET quote_status = 'REJECTED',
            responded_by = v_user_id,
            responded_at = pg_catalog.clock_timestamp(),
            response_reason = NULLIF(TRIM(COALESCE(p_reason, '')), '')
        WHERE id = v_quote.id;

        UPDATE public.rides
        SET fare_status = 'rejected',
            status = 'cancelled',
            updated_at = pg_catalog.clock_timestamp()
        WHERE id = p_ride_id;

        IF v_res.id IS NOT NULL THEN
            UPDATE public.driver_quote_reservations
            SET status = 'RELEASED',
                released_by = v_user_id,
                released_at = pg_catalog.clock_timestamp(),
                release_reason = 'QUOTE_REJECTED_BY_CLIENT'
            WHERE id = v_res.id;
            v_reservation_outcome := 'RELEASED';
        END IF;

        INSERT INTO public.ride_timeline (
            ride_id, status_from, status_to, event_title, event_description, actor_id, created_at
        ) VALUES (
            p_ride_id, 'pending', 'cancelled', 'Cotización Rechazada — Carrera Cancelada',
            COALESCE(NULLIF(TRIM(COALESCE(p_reason, '')), ''), 'Cliente rechazó la tarifa cotizada.'),
            v_user_id, pg_catalog.clock_timestamp()
        );

        RETURN jsonb_build_object(
            'success', true,
            'ride_id', p_ride_id,
            'quote_id', v_quote.id,
            'decision', 'REJECT',
            'fare_status', 'rejected',
            'ride_status', 'cancelled',
            'reservation_outcome', v_reservation_outcome
        );
    END IF;

    -- Decisión ACCEPT
    v_new_total := v_quote.proposed_fare
        + COALESCE(v_ride.wait_time_cost, 0.00)
        + CASE WHEN v_ride.surcharge_status = 'approved' THEN COALESCE(v_ride.surcharge_amount, 0.00) ELSE 0.00 END;

    UPDATE public.ride_quotes
    SET quote_status = 'ACCEPTED',
        responded_by = v_user_id,
        responded_at = pg_catalog.clock_timestamp(),
        response_reason = NULLIF(TRIM(COALESCE(p_reason, '')), '')
    WHERE id = v_quote.id;

    v_final_ride_status := 'pending';

    IF v_res.id IS NOT NULL THEN
        IF v_res.reservation_expires_at <= pg_catalog.clock_timestamp() THEN
            UPDATE public.driver_quote_reservations
            SET status = 'EXPIRED',
                released_at = pg_catalog.clock_timestamp(),
                release_reason = 'RESERVATION_EXPIRED_BEFORE_ACCEPT'
            WHERE id = v_res.id;
            v_reservation_outcome := 'EXPIRED';
        ELSE
            -- Lock 4: public.drivers
            SELECT d.id, d.movil_number, d.status, p.full_name
            INTO v_driver
            FROM public.drivers d
            JOIN public.profiles p ON p.id = d.profile_id
            WHERE d.id = v_res.driver_id
            FOR UPDATE;

            IF FOUND AND v_driver.status NOT IN ('baja', 'offline') THEN
                SELECT
                    COUNT(*) FILTER (WHERE status = 'ontheway'),
                    COUNT(*) FILTER (WHERE status = 'assigned')
                INTO v_count_ontheway, v_count_assigned
                FROM public.rides
                WHERE driver_id = v_res.driver_id;

                IF v_count_assigned = 0 AND (v_count_ontheway + v_count_assigned) < 2 THEN
                    v_assigned_driver_id := v_res.driver_id;
                    v_assigned_movil := v_driver.movil_number;
                    v_final_ride_status := 'assigned';

                    UPDATE public.drivers
                    SET status = 'busy',
                        updated_at = pg_catalog.clock_timestamp()
                    WHERE id = v_res.driver_id;

                    UPDATE public.driver_quote_reservations
                    SET status = 'CONSUMED',
                        released_at = pg_catalog.clock_timestamp(),
                        release_reason = 'CONVERTED_ON_ACCEPT'
                    WHERE id = v_res.id;
                    v_reservation_outcome := 'CONSUMED';
                ELSE
                    UPDATE public.driver_quote_reservations
                    SET status = 'UNAVAILABLE_AT_ACCEPT',
                        released_at = pg_catalog.clock_timestamp(),
                        release_reason = 'DRIVER_CAPACITY_FULL_AT_ACCEPT'
                    WHERE id = v_res.id;
                    v_reservation_outcome := 'UNAVAILABLE_AT_ACCEPT';
                END IF;
            ELSE
                UPDATE public.driver_quote_reservations
                SET status = 'UNAVAILABLE_AT_ACCEPT',
                    released_at = pg_catalog.clock_timestamp(),
                    release_reason = 'DRIVER_OFFLINE_OR_BAJA_AT_ACCEPT'
                WHERE id = v_res.id;
                v_reservation_outcome := 'UNAVAILABLE_AT_ACCEPT';
            END IF;
        END IF;
    END IF;

    UPDATE public.rides
    SET initial_fare = v_quote.proposed_fare,
        total_fare = v_new_total,
        fare_status = 'confirmed',
        fare_confirmed_by = v_user_id,
        fare_confirmed_at = pg_catalog.clock_timestamp(),
        driver_id = COALESCE(v_assigned_driver_id, driver_id),
        status = v_final_ride_status,
        updated_at = pg_catalog.clock_timestamp()
    WHERE id = p_ride_id;

    INSERT INTO public.ride_timeline (
        ride_id, status_from, status_to, event_title, event_description, actor_id, created_at
    ) VALUES (
        p_ride_id,
        'pending',
        v_final_ride_status,
        CASE WHEN v_assigned_driver_id IS NOT NULL THEN 'Cotización Aceptada y Móvil Favorito Asignado' ELSE 'Cotización Aceptada por Cliente' END,
        CASE
            WHEN v_assigned_driver_id IS NOT NULL THEN format('Tarifa Bs. %s aceptada. Móvil favorito #%s asignado automáticamente.', v_quote.proposed_fare::text, v_assigned_movil)
            WHEN v_reservation_outcome IN ('EXPIRED', 'UNAVAILABLE_AT_ACCEPT') THEN format('Tarifa Bs. %s aceptada. Reserva previa %s; carrera queda pendiente de asignación Central.', v_quote.proposed_fare::text, v_reservation_outcome)
            ELSE format('Tarifa Bs. %s aceptada por el cliente. Lista para despacho.', v_quote.proposed_fare::text)
        END,
        v_user_id,
        pg_catalog.clock_timestamp()
    );

    RETURN jsonb_build_object(
        'success', true,
        'ride_id', p_ride_id,
        'quote_id', v_quote.id,
        'decision', 'ACCEPT',
        'fare_status', 'confirmed',
        'ride_status', v_final_ride_status,
        'initial_fare', v_quote.proposed_fare,
        'total_fare', v_new_total,
        'assigned_on_accept', (v_assigned_driver_id IS NOT NULL),
        'driver_id', v_assigned_driver_id,
        'movil_number', v_assigned_movil,
        'reservation_outcome', v_reservation_outcome
    );
END;
$$;

ALTER FUNCTION public.respond_corporate_ride_quote_atomic(UUID, UUID, VARCHAR, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.respond_corporate_ride_quote_atomic(UUID, UUID, VARCHAR, TEXT) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.respond_corporate_ride_quote_atomic(UUID, UUID, VARCHAR, TEXT) TO authenticated;

-- ------------------------------------------------------------------------------
-- 8. RPC: release_driver_quote_reservation_atomic (Liberación excepcional Central)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.release_driver_quote_reservation_atomic(
    p_ride_id UUID,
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
    v_ride RECORD;
    v_res RECORD;
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL OR auth.role() = 'service_role' THEN
        RAISE EXCEPTION 'Permiso denegado: autenticación humana requerida.'
            USING ERRCODE = '42501';
    END IF;

    IF public.is_active_account() IS NOT TRUE THEN
        RAISE EXCEPTION 'Permiso denegado: cuenta inactiva o sesión revocada.'
            USING ERRCODE = '42501';
    END IF;

    v_user_role := UPPER(COALESCE(public.get_user_role(), ''));
    IF v_user_role NOT IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR') THEN
        RAISE EXCEPTION 'Permiso denegado: solo Central puede liberar excepcionalmente una reserva.'
            USING ERRCODE = '42501';
    END IF;

    IF NULLIF(TRIM(COALESCE(p_reason, '')), '') IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'El motivo de liberación excepcional es obligatorio.');
    END IF;

    SELECT * INTO v_ride FROM public.rides WHERE id = p_ride_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Carrera no encontrada.');
    END IF;

    SELECT * INTO v_res
    FROM public.driver_quote_reservations
    WHERE ride_id = p_ride_id AND status = 'ACTIVE'
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'No existe reserva activa para esta carrera.');
    END IF;

    PERFORM 1 FROM public.drivers WHERE id = v_res.driver_id FOR UPDATE;

    UPDATE public.driver_quote_reservations
    SET status = 'RELEASED',
        released_by = v_user_id,
        released_at = pg_catalog.clock_timestamp(),
        release_reason = TRIM(p_reason)
    WHERE id = v_res.id;

    INSERT INTO public.ride_timeline (
        ride_id, status_from, status_to, event_title, event_description, actor_id, created_at
    ) VALUES (
        p_ride_id, v_ride.status, v_ride.status, 'Reserva de Motoquero Liberada por Central',
        format('Reserva liberada excepcionalmente. Motivo: %s', TRIM(p_reason)),
        v_user_id, pg_catalog.clock_timestamp()
    );

    RETURN jsonb_build_object('success', true, 'ride_id', p_ride_id, 'driver_id', v_res.driver_id, 'status', 'RELEASED');
END;
$$;

ALTER FUNCTION public.release_driver_quote_reservation_atomic(UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.release_driver_quote_reservation_atomic(UUID, TEXT) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.release_driver_quote_reservation_atomic(UUID, TEXT) TO authenticated;

-- ------------------------------------------------------------------------------
-- 9. Actualización de assign_corporate_favorite_driver_atomic (reserva 10m + anti-colisión)
-- ------------------------------------------------------------------------------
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
    v_res_expires_at TIMESTAMPTZ;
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

    -- Lock 1: public.rides
    SELECT * INTO v_ride
    FROM public.rides
    WHERE id = p_ride_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'assigned', false, 'error', 'La carrera no existe o fue eliminada.');
    END IF;

    IF v_ride.status <> 'pending' THEN
        RETURN jsonb_build_object('success', false, 'assigned', false, 'error', format('La carrera ya se encuentra en estado ''%s''.', UPPER(v_ride.status)));
    END IF;

    IF v_ride.fare_status IN ('rejected', 'expired') THEN
        RETURN jsonb_build_object('success', false, 'assigned', false, 'error', format('No se puede reservar conductor en estado tarifario %s.', v_ride.fare_status));
    END IF;

    IF v_ride.company_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'assigned', false, 'error', 'Esta carrera no tiene empresa corporativa asociada.');
    END IF;

    IF v_user_role = 'CLIENT_USER' THEN
        SELECT COALESCE(c.parent_company_id, c.id) INTO v_root_company_id
        FROM public.companies c WHERE c.id = v_ride.company_id;

        SELECT cu.id, cu.corporate_role, cu.root_company_id, cu.customer_id
        INTO v_membership
        FROM public.company_users cu
        WHERE cu.profile_id = v_user_id AND cu.is_active = TRUE;

        IF NOT FOUND OR v_membership.root_company_id IS DISTINCT FROM v_root_company_id THEN
            RAISE EXCEPTION 'Permiso denegado: empresa no autorizada.' USING ERRCODE = '42501';
        END IF;
        IF v_membership.corporate_role NOT IN ('PRIMARY_ADMIN', 'REQUESTER') THEN
            RAISE EXCEPTION 'Permiso denegado: rol corporativo no autorizado.' USING ERRCODE = '42501';
        END IF;
        IF v_membership.corporate_role = 'REQUESTER' THEN
            IF v_ride.customer_id IS DISTINCT FROM v_membership.customer_id THEN
                RAISE EXCEPTION 'Permiso denegado: la carrera no pertenece al solicitante.' USING ERRCODE = '42501';
            END IF;
            IF v_ride.company_id IS DISTINCT FROM v_root_company_id THEN
                PERFORM 1 FROM public.company_user_branches cub
                WHERE cub.company_user_id = v_membership.id AND cub.branch_company_id = v_ride.company_id AND cub.status = 'ACTIVE';
                IF NOT FOUND THEN
                    RAISE EXCEPTION 'Permiso denegado: sucursal no asignada.' USING ERRCODE = '42501';
                END IF;
            END IF;
        END IF;
    END IF;

    v_user_company_id := v_ride.company_id;

    SELECT favorite_drivers_enabled INTO v_fav_enabled FROM public.companies WHERE id = v_user_company_id;
    IF NOT COALESCE(v_fav_enabled, FALSE) THEN
        RETURN jsonb_build_object('success', false, 'assigned', false, 'error', 'La empresa no tiene habilitada la selección de motoqueros favoritos.');
    END IF;

    SELECT EXISTS (
        SELECT 1 FROM public.company_favorite_drivers
        WHERE company_id = v_user_company_id AND driver_id = p_preferred_driver_id AND is_active = TRUE
    ) INTO v_is_favorite;

    IF NOT v_is_favorite THEN
        RETURN jsonb_build_object('success', false, 'assigned', false, 'error', 'El motoquero solicitado no figura en la lista de favoritos activos.');
    END IF;

    -- Lock 4 (tras rides): public.drivers
    SELECT d.id, d.movil_number, d.status, p.full_name
    INTO v_driver
    FROM public.drivers d
    JOIN public.profiles p ON d.profile_id = p.id
    WHERE d.id = p_preferred_driver_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'assigned', false, 'error', 'El motoquero seleccionado no existe.');
    END IF;

    -- H-02: Expirar primero reservas ACTIVE vencidas del conductor bajo lock FOR UPDATE
    UPDATE public.driver_quote_reservations
    SET status = 'EXPIRED',
        released_at = pg_catalog.clock_timestamp(),
        release_reason = 'TTL_EXPIRED_ON_REALLOCATION'
    WHERE driver_id = p_preferred_driver_id
      AND status = 'ACTIVE'
      AND reservation_expires_at <= pg_catalog.clock_timestamp();

    IF v_driver.status IN ('baja', 'offline') THEN
        RETURN jsonb_build_object('success', true, 'assigned', false, 'reserved', false, 'reason', 'driver_unavailable', 'driver_status', v_driver.status);
    END IF;

    SELECT
        COUNT(*) FILTER (WHERE status = 'ontheway'),
        COUNT(*) FILTER (WHERE status = 'assigned')
    INTO v_count_ontheway, v_count_assigned
    FROM public.rides
    WHERE driver_id = p_preferred_driver_id;
    v_total_active := v_count_ontheway + v_count_assigned;

    IF v_count_assigned >= 1 OR v_total_active >= 2 THEN
        RETURN jsonb_build_object('success', true, 'assigned', false, 'reserved', false, 'reason', 'capacity_full');
    END IF;

    -- Verificar reserva ACTIVE vigente en otra carrera
    IF EXISTS (
        SELECT 1 FROM public.driver_quote_reservations
        WHERE driver_id = p_preferred_driver_id
          AND status = 'ACTIVE'
          AND reservation_expires_at > pg_catalog.clock_timestamp()
          AND ride_id <> p_ride_id
    ) THEN
        RETURN jsonb_build_object('success', true, 'assigned', false, 'reserved', false, 'reason', 'driver_reserved');
    END IF;

    -- Caso fuera de tarifario (pending_confirmation / quoted): crear reserva temporal de 10 minutos
    IF v_ride.fare_status IN ('pending_confirmation', 'quoted') THEN
        IF EXISTS (SELECT 1 FROM public.driver_quote_reservations WHERE ride_id = p_ride_id AND status = 'ACTIVE') THEN
            RETURN jsonb_build_object('success', false, 'assigned', false, 'reserved', false, 'error', 'La carrera ya posee una reserva activa.');
        END IF;

        v_res_expires_at := pg_catalog.clock_timestamp() + INTERVAL '10 minutes';

        INSERT INTO public.driver_quote_reservations (
            ride_id, quote_id, driver_id, company_id, status, reserved_by, reserved_at, reservation_expires_at
        ) VALUES (
            p_ride_id, v_ride.active_quote_id, p_preferred_driver_id, v_user_company_id, 'ACTIVE', v_user_id, pg_catalog.clock_timestamp(), v_res_expires_at
        );

        INSERT INTO public.ride_timeline (
            ride_id, status_from, status_to, event_title, event_description, actor_id, created_at
        ) VALUES (
            p_ride_id, 'pending', 'pending', 'Motoquero Favorito Reservado (10 min)',
            format('Reserva temporal registrada para Móvil #%s (%s) hasta %s.', v_driver.movil_number, v_driver.full_name, to_char(v_res_expires_at, 'HH24:MI:SS')),
            v_user_id, pg_catalog.clock_timestamp()
        );

        RETURN jsonb_build_object(
            'success', true,
            'assigned', false,
            'reserved', true,
            'fare_pending', true,
            'preferred_driver_id', p_preferred_driver_id,
            'movil_number', v_driver.movil_number,
            'reservation_expires_at', v_res_expires_at
        );
    END IF;

    -- Caso tarifario contractual (fare_status = 'confirmed'): asignación inmediata
    UPDATE public.rides
    SET driver_id = p_preferred_driver_id,
        status = 'assigned',
        updated_at = pg_catalog.clock_timestamp()
    WHERE id = p_ride_id;

    UPDATE public.drivers
    SET status = 'busy',
        updated_at = pg_catalog.clock_timestamp()
    WHERE id = p_preferred_driver_id;

    v_event_title := CASE WHEN v_count_ontheway > 0 THEN 'Motoquero Favorito Preasignado' ELSE 'Motoquero Favorito Asignado' END;
    v_event_desc := format('Asignado a Móvil favorito #%s (%s)', v_driver.movil_number, v_driver.full_name);

    INSERT INTO public.ride_timeline (
        ride_id, status_from, status_to, event_title, event_description, actor_id, created_at
    ) VALUES (
        p_ride_id, 'pending', 'assigned', v_event_title, v_event_desc, v_user_id, pg_catalog.clock_timestamp()
    );

    RETURN jsonb_build_object(
        'success', true,
        'assigned', true,
        'reserved', false,
        'driver_id', p_preferred_driver_id,
        'movil_number', v_driver.movil_number,
        'driver_name', v_driver.full_name
    );
END;
$$;

-- ------------------------------------------------------------------------------
-- 10. Actualización de assign_ride_driver_atomic, reassign_ride_driver_atomic y update_ride_status_atomic
-- ------------------------------------------------------------------------------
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
    v_active_res RECORD;
    v_count_ontheway INT := 0;
    v_count_assigned INT := 0;
    v_total_active INT := 0;
    v_event_title TEXT;
    v_event_desc TEXT;
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Permiso denegado: autenticación requerida para asignar carreras.' USING ERRCODE = '42501';
    END IF;
    IF public.is_active_account() IS NOT TRUE THEN
        RAISE EXCEPTION 'Permiso denegado: cuenta inactiva o sesión revocada.' USING ERRCODE = '42501';
    END IF;
    v_user_role := UPPER(COALESCE(public.get_user_role(), ''));
    IF v_user_role = '' OR v_user_role NOT IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR') THEN
        RAISE EXCEPTION 'Permiso denegado: rol no autorizado para asignar carreras.' USING ERRCODE = '42501';
    END IF;

    -- Lock 1: public.rides
    SELECT * INTO v_ride FROM public.rides WHERE id = p_ride_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'La carrera no existe o fue eliminada.');
    END IF;

    IF v_ride.status <> 'pending' THEN
        RETURN jsonb_build_object('success', false, 'error', format('No se puede asignar conductor a una carrera en estado ''%s''.', UPPER(v_ride.status)));
    END IF;

    IF v_ride.fare_status <> 'confirmed' THEN
        RETURN jsonb_build_object('success', false, 'error', format('Operación bloqueada: la tarifa debe estar confirmada/aceptada por el cliente antes de asignar conductor (estado actual: %s).', v_ride.fare_status));
    END IF;

    -- Lock 4: public.drivers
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

    -- Expirar reservas vencidas del conductor antes de validar
    UPDATE public.driver_quote_reservations
    SET status = 'EXPIRED',
        released_at = pg_catalog.clock_timestamp(),
        release_reason = 'TTL_EXPIRED_ON_DISPATCH_CHECK'
    WHERE driver_id = p_driver_id
      AND status = 'ACTIVE'
      AND reservation_expires_at <= pg_catalog.clock_timestamp();

    -- Bloquear si el motoquero tiene reserva ACTIVE vigente en otra carrera
    SELECT * INTO v_active_res
    FROM public.driver_quote_reservations
    WHERE driver_id = p_driver_id
      AND status = 'ACTIVE'
      AND reservation_expires_at > pg_catalog.clock_timestamp()
      AND ride_id <> p_ride_id
    LIMIT 1;

    IF FOUND THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', format('El motoquero está reservado temporalmente para una cotización pendiente hasta %s.', to_char(v_active_res.reservation_expires_at, 'HH24:MI:SS'))
        );
    END IF;

    SELECT
        COUNT(*) FILTER (WHERE status = 'ontheway'),
        COUNT(*) FILTER (WHERE status = 'assigned')
    INTO v_count_ontheway, v_count_assigned
    FROM public.rides WHERE driver_id = p_driver_id;

    v_total_active := v_count_ontheway + v_count_assigned;
    IF v_count_assigned >= 1 THEN
        RETURN jsonb_build_object('success', false, 'error', 'El motoquero seleccionado ya tiene una carrera en espera.');
    END IF;
    IF v_total_active >= 2 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Capacidad máxima alcanzada (2 carreras simultáneas).');
    END IF;

    UPDATE public.rides
    SET driver_id = p_driver_id, status = 'assigned', updated_at = pg_catalog.clock_timestamp()
    WHERE id = p_ride_id;

    UPDATE public.drivers
    SET status = 'busy', updated_at = pg_catalog.clock_timestamp()
    WHERE id = p_driver_id;

    v_event_title := CASE WHEN v_count_ontheway > 0 THEN 'Motoquero Preasignado' ELSE 'Motoquero Asignado' END;
    v_event_desc := format('Asignado a Móvil #%s (%s)', v_driver.movil_number, v_driver.full_name);

    INSERT INTO public.ride_timeline (ride_id, status_from, status_to, event_title, event_description, actor_id, created_at)
    VALUES (p_ride_id, 'pending', 'assigned', v_event_title, v_event_desc, v_user_id, pg_catalog.clock_timestamp());

    RETURN jsonb_build_object('success', true, 'ride_id', p_ride_id, 'driver_id', p_driver_id, 'movil_number', v_driver.movil_number);
END;
$$;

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
    v_active_res RECORD;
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
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL OR auth.role() = 'service_role' THEN
        RAISE EXCEPTION 'Permiso denegado: autenticación humana requerida para reasignar carreras.' USING ERRCODE = '42501';
    END IF;
    IF public.is_active_account() IS NOT TRUE THEN
        RAISE EXCEPTION 'Permiso denegado: cuenta inactiva o sesión revocada.' USING ERRCODE = '42501';
    END IF;
    v_user_role := UPPER(COALESCE(public.get_user_role(), ''));
    IF v_user_role = '' OR v_user_role NOT IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR') THEN
        RAISE EXCEPTION 'Permiso denegado: rol no autorizado para reasignar carreras.' USING ERRCODE = '42501';
    END IF;
    IF v_user_role IN ('SUPERADMIN', 'ADMIN') OR public.has_permission('rides.reassign') IS TRUE THEN
        v_is_authorized := TRUE;
    END IF;
    IF NOT v_is_authorized THEN
        RAISE EXCEPTION 'Permiso denegado: no posee el permiso requerido (rides.reassign).' USING ERRCODE = '42501';
    END IF;

    v_reason_cat_clean := upper(trim(COALESCE(p_reason_category, '')));
    IF v_reason_cat_clean = '' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Debes indicar el motivo de la reasignación.');
    END IF;
    v_detail_trimmed := trim(COALESCE(p_reason_detail, ''));
    IF v_reason_cat_clean = 'OTRO' AND v_detail_trimmed = '' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Debes indicar el detalle cuando seleccionas Otro.');
    END IF;

    SELECT * INTO v_ride FROM public.rides WHERE id = p_ride_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'La carrera no existe o fue eliminada.');
    END IF;
    IF v_ride.fare_status <> 'confirmed' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Operación bloqueada: la tarifa debe estar confirmada antes de reasignar.');
    END IF;
    IF v_ride.status NOT IN ('assigned', 'ontheway') THEN
        RETURN jsonb_build_object('success', false, 'error', format('No se puede reasignar una carrera en estado ''%s''.', UPPER(v_ride.status)));
    END IF;
    IF v_ride.is_settled = TRUE OR v_ride.settlement_id IS NOT NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'No es posible reasignar una carrera liquidada.');
    END IF;

    IF v_ride.driver_id IS NOT NULL AND v_ride.driver_id <> p_new_driver_id THEN
        PERFORM 1 FROM public.drivers WHERE id IN (v_ride.driver_id, p_new_driver_id) ORDER BY id FOR UPDATE;
    END IF;

    SELECT d.id, d.movil_number, d.status, p.full_name INTO v_new_driver
    FROM public.drivers d JOIN public.profiles p ON d.profile_id = p.id
    WHERE d.id = p_new_driver_id FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'El conductor seleccionado no existe.');
    END IF;
    IF v_new_driver.id = v_ride.driver_id THEN
        RETURN jsonb_build_object('success', false, 'error', 'El motoquero seleccionado ya está asignado.');
    END IF;
    IF v_new_driver.status IN ('baja', 'offline') THEN
        RETURN jsonb_build_object('success', false, 'error', 'El motoquero seleccionado no está disponible.');
    END IF;

    -- H-01: Expirar reservas vencidas y bloquear si existe reserva ACTIVE vigente en otra carrera
    UPDATE public.driver_quote_reservations
    SET status = 'EXPIRED',
        released_at = pg_catalog.clock_timestamp(),
        release_reason = 'TTL_EXPIRED_ON_REASSIGN_CHECK'
    WHERE driver_id = p_new_driver_id
      AND status = 'ACTIVE'
      AND reservation_expires_at <= pg_catalog.clock_timestamp();

    SELECT * INTO v_active_res
    FROM public.driver_quote_reservations
    WHERE driver_id = p_new_driver_id
      AND status = 'ACTIVE'
      AND reservation_expires_at > pg_catalog.clock_timestamp()
      AND ride_id <> p_ride_id
    LIMIT 1;

    IF FOUND THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', format('El motoquero receptor está reservado temporalmente para otra cotización hasta %s.', to_char(v_active_res.reservation_expires_at, 'HH24:MI:SS'))
        );
    END IF;

    SELECT COUNT(*) FILTER (WHERE status = 'ontheway'), COUNT(*) FILTER (WHERE status = 'assigned')
    INTO v_new_count_ontheway, v_new_count_assigned
    FROM public.rides WHERE driver_id = p_new_driver_id;
    v_new_total := v_new_count_ontheway + v_new_count_assigned;

    IF (v_ride.status = 'ontheway' AND v_new_count_ontheway > 0)
       OR (v_ride.status = 'assigned' AND v_new_count_assigned > 0)
       OR v_new_total >= 2 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Capacidad del motoquero receptor excedida.');
    END IF;

    IF v_ride.driver_id IS NOT NULL THEN
        SELECT d.id, d.movil_number, d.status, p.full_name INTO v_prev_driver
        FROM public.drivers d JOIN public.profiles p ON d.profile_id = p.id
        WHERE d.id = v_ride.driver_id FOR UPDATE;
        IF FOUND THEN
            v_prev_movil := v_prev_driver.movil_number;
            v_prev_driver_name := v_prev_driver.full_name;
        END IF;
    END IF;

    v_new_movil := v_new_driver.movil_number;
    v_new_driver_name := v_new_driver.full_name;

    UPDATE public.rides SET driver_id = p_new_driver_id, updated_at = pg_catalog.clock_timestamp() WHERE id = p_ride_id;
    UPDATE public.drivers SET status = 'busy', updated_at = pg_catalog.clock_timestamp() WHERE id = p_new_driver_id;

    IF v_ride.driver_id IS NOT NULL THEN
        SELECT EXISTS (
            SELECT 1 FROM public.rides WHERE driver_id = v_ride.driver_id AND status IN ('assigned', 'ontheway') AND id <> p_ride_id
        ) INTO v_prev_has_other_active;
        IF NOT v_prev_has_other_active AND v_prev_driver.status = 'busy' THEN
            UPDATE public.drivers SET status = 'available', updated_at = pg_catalog.clock_timestamp() WHERE id = v_ride.driver_id;
        END IF;
    END IF;

    INSERT INTO public.ride_reassignments (ride_id, previous_driver_id, new_driver_id, reason_category, reason_detail, reassigned_by)
    VALUES (p_ride_id, v_ride.driver_id, p_new_driver_id, v_reason_cat_clean, NULLIF(v_detail_trimmed, ''), v_user_id);

    INSERT INTO public.ride_timeline (ride_id, status_from, status_to, event_title, event_description, actor_id, created_at)
    VALUES (p_ride_id, v_ride.status, v_ride.status, 'Motoquero Reasignado', format('Reasignado a Móvil #%s (%s)', v_new_movil, v_new_driver_name), v_user_id, pg_catalog.clock_timestamp());

    RETURN jsonb_build_object('success', true, 'ride_id', p_ride_id, 'previous_driver_id', v_ride.driver_id, 'new_driver_id', p_new_driver_id);
END;
$$;

-- ------------------------------------------------------------------------------
-- 11. RPCs de consulta segura: get_corporate_favorite_drivers_availability y get_corporate_active_rides_sync
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_corporate_favorite_drivers_availability(
    p_company_id UUID DEFAULT NULL
)
RETURNS TABLE (
    driver_id UUID,
    movil_number INT,
    full_name TEXT,
    vehicle_type VARCHAR,
    vehicle_plate VARCHAR,
    is_eligible_now BOOLEAN
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_user_id UUID;
    v_membership RECORD;
    v_target_company_id UUID;
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL OR public.is_active_account() IS DISTINCT FROM TRUE THEN
        RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
    END IF;

    IF UPPER(COALESCE(public.get_user_role(), '')) <> 'CLIENT_USER' THEN
        RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
    END IF;

    SELECT cu.company_id, cu.corporate_role, cu.root_company_id
    INTO v_membership
    FROM public.company_users cu
    WHERE cu.profile_id = v_user_id AND cu.is_active = TRUE;

    IF NOT FOUND OR v_membership.corporate_role NOT IN ('PRIMARY_ADMIN', 'REQUESTER') THEN
        RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
    END IF;

    v_target_company_id := COALESCE(p_company_id, v_membership.company_id);

    RETURN QUERY
    SELECT
        d.id AS driver_id,
        d.movil_number,
        p.full_name::TEXT,
        d.vehicle_type,
        d.vehicle_plate,
        (
            d.status NOT IN ('baja', 'offline')
            AND (
                SELECT COUNT(*) FROM public.rides r
                WHERE r.driver_id = d.id AND r.status = 'assigned'
            ) = 0
            AND (
                SELECT COUNT(*) FROM public.rides r
                WHERE r.driver_id = d.id AND r.status IN ('assigned', 'ontheway')
            ) < 2
            AND NOT EXISTS (
                SELECT 1 FROM public.driver_quote_reservations dqr
                WHERE dqr.driver_id = d.id
                  AND dqr.status = 'ACTIVE'
                  AND dqr.reservation_expires_at > pg_catalog.clock_timestamp()
            )
        ) AS is_eligible_now
    FROM public.company_favorite_drivers cfd
    JOIN public.drivers d ON d.id = cfd.driver_id
    JOIN public.profiles p ON p.id = d.profile_id
    WHERE cfd.company_id = v_target_company_id
      AND cfd.is_active = TRUE
      AND d.status <> 'baja';
END;
$$;

ALTER FUNCTION public.get_corporate_favorite_drivers_availability(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_corporate_favorite_drivers_availability(UUID) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.get_corporate_favorite_drivers_availability(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_corporate_active_rides_sync()
RETURNS TABLE (
    id UUID,
    ride_code VARCHAR,
    status VARCHAR,
    fare_status VARCHAR,
    effective_fare_status TEXT,
    initial_fare NUMERIC,
    total_fare NUMERIC,
    active_quote_id UUID,
    proposed_fare NUMERIC,
    quote_expires_at TIMESTAMPTZ,
    reservation_status VARCHAR,
    reservation_expires_at TIMESTAMPTZ,
    driver_movil_number INT,
    updated_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_user_id UUID;
    v_membership RECORD;
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL OR public.is_active_account() IS DISTINCT FROM TRUE THEN
        RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
    END IF;

    IF UPPER(COALESCE(public.get_user_role(), '')) <> 'CLIENT_USER' THEN
        RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
    END IF;

    SELECT cu.id, cu.corporate_role, cu.root_company_id, cu.customer_id
    INTO v_membership
    FROM public.company_users cu
    WHERE cu.profile_id = v_user_id AND cu.is_active = TRUE;

    IF NOT FOUND OR v_membership.corporate_role NOT IN ('PRIMARY_ADMIN', 'REQUESTER') THEN
        RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
    END IF;

    RETURN QUERY
    SELECT
        r.id,
        r.ride_code,
        r.status,
        r.fare_status,
        CASE
            WHEN r.fare_status = 'quoted'
             AND rq.quote_status = 'PENDING_RESPONSE'
             AND rq.expires_at <= pg_catalog.clock_timestamp()
            THEN 'expired'
            ELSE r.fare_status::TEXT
        END AS effective_fare_status,
        r.initial_fare,
        r.total_fare,
        r.active_quote_id,
        rq.proposed_fare,
        rq.expires_at AS quote_expires_at,
        dqr.status AS reservation_status,
        dqr.reservation_expires_at,
        d.movil_number AS driver_movil_number,
        r.updated_at
    FROM public.rides r
    LEFT JOIN public.ride_quotes rq ON rq.id = r.active_quote_id
    LEFT JOIN public.driver_quote_reservations dqr ON dqr.ride_id = r.id AND dqr.status = 'ACTIVE'
    LEFT JOIN public.drivers d ON d.id = r.driver_id
    WHERE r.root_company_id_snapshot = v_membership.root_company_id
      AND (
          v_membership.corporate_role = 'PRIMARY_ADMIN'
          OR (
              r.customer_id = v_membership.customer_id
              AND (
                  r.company_id = v_membership.root_company_id
                  OR EXISTS (
                      SELECT 1 FROM public.company_user_branches cub
                      WHERE cub.company_user_id = v_membership.id
                        AND cub.branch_company_id = r.company_id
                        AND cub.status = 'ACTIVE'
                  )
              )
          )
      )
      AND (
          r.status IN ('pending', 'assigned', 'ontheway')
          OR r.fare_status IN ('pending_confirmation', 'quoted', 'expired')
      )
    ORDER BY r.updated_at DESC;
END;
$$;

ALTER FUNCTION public.get_corporate_active_rides_sync() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_corporate_active_rides_sync() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.get_corporate_active_rides_sync() TO authenticated;

COMMIT;
