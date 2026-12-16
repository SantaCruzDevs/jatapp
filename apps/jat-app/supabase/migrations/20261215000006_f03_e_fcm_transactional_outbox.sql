-- ==============================================================================
-- MIGRATION: 20261215000006_f03_e_fcm_transactional_outbox.sql
-- PURPOSE (FASE 03 - BLOQUE E / FCM TRANSACTIONAL OUTBOX):
--   Implementar infraestructura de notificaciones push FCM con patrón
--   Transactional Outbox:
--     1. Secuencia public.notification_outbox_event_seq
--     2. Tabla public.user_device_tokens (SELECT propio, mutaciones vía RPC)
--     3. Tabla public.notification_outbox (lease 120s + lock_token, sin acceso cliente)
--     4. RPCs register_device_token_atomic y deactivate_device_token_atomic (piloto Android)
--     5. RPCs claim_notification_outbox_batch y mark_notification_outbox_result (solo service_role)
--     6. Trigger trg_enqueue_ride_fcm_outbox sobre public.rides
-- ==============================================================================

BEGIN;

-- ------------------------------------------------------------------------------
-- 1. Secuencia dedicada para unicidad intra-transacción en event_key
-- ------------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS public.notification_outbox_event_seq;
ALTER SEQUENCE public.notification_outbox_event_seq OWNER TO postgres;

REVOKE ALL ON SEQUENCE public.notification_outbox_event_seq FROM PUBLIC, anon, authenticated;
GRANT USAGE, SELECT ON SEQUENCE public.notification_outbox_event_seq TO service_role;

-- ------------------------------------------------------------------------------
-- 2. Tabla public.user_device_tokens
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.user_device_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    profile_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    fcm_token TEXT NOT NULL UNIQUE,
    platform TEXT NOT NULL DEFAULT 'android' CHECK (platform IN ('android', 'ios')),
    device_id TEXT,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.user_device_tokens OWNER TO postgres;

CREATE INDEX IF NOT EXISTS idx_user_device_tokens_profile_active
    ON public.user_device_tokens (profile_id, is_active)
    WHERE is_active = TRUE;

ALTER TABLE public.user_device_tokens ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.user_device_tokens FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.user_device_tokens TO authenticated;
GRANT ALL ON TABLE public.user_device_tokens TO service_role;

DROP POLICY IF EXISTS user_device_tokens_select_own ON public.user_device_tokens;
CREATE POLICY user_device_tokens_select_own
    ON public.user_device_tokens
    FOR SELECT
    TO authenticated
    USING (
        profile_id = auth.uid()
        AND public.is_active_account() IS TRUE
    );

-- ------------------------------------------------------------------------------
-- 3. Tabla public.notification_outbox
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.notification_outbox (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_key TEXT NOT NULL UNIQUE,
    target_profile_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    event_type TEXT NOT NULL CHECK (
        event_type IN ('RIDE_ASSIGNED', 'RIDE_REASSIGNED_AWAY', 'RIDE_CANCELLED', 'SURCHARGE_RESOLVED')
    ),
    payload JSONB NOT NULL,
    delivery_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (
        delivery_status IN ('PENDING', 'PROCESSING', 'SENT', 'FAILED', 'DEAD_LETTER')
    ),
    attempt_count INT NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    max_attempts INT NOT NULL DEFAULT 5 CHECK (max_attempts > 0),
    next_retry_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    locked_at TIMESTAMPTZ,
    lock_token UUID,
    last_error TEXT,
    sent_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.notification_outbox OWNER TO postgres;

CREATE INDEX IF NOT EXISTS idx_notification_outbox_pending
    ON public.notification_outbox (delivery_status, next_retry_at, created_at)
    WHERE delivery_status IN ('PENDING', 'FAILED');

CREATE INDEX IF NOT EXISTS idx_notification_outbox_processing_lease
    ON public.notification_outbox (locked_at)
    WHERE delivery_status = 'PROCESSING';

CREATE INDEX IF NOT EXISTS idx_notification_outbox_target_created
    ON public.notification_outbox (target_profile_id, created_at DESC);

ALTER TABLE public.notification_outbox ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.notification_outbox FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.notification_outbox TO service_role;

-- ------------------------------------------------------------------------------
-- 4. RPC: public.register_device_token_atomic (piloto Android-only)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.register_device_token_atomic(
    p_fcm_token TEXT,
    p_platform TEXT DEFAULT 'android',
    p_device_id TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_user_id UUID;
    v_role TEXT;
    v_existing_profile_id UUID;
    v_existing_active BOOLEAN;
    v_token TEXT;
    v_platform TEXT;
    v_device_id TEXT;
    v_row_id UUID;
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

    SELECT p.role::TEXT INTO v_role
    FROM public.profiles p
    WHERE p.id = v_user_id;

    IF v_role IS DISTINCT FROM 'DRIVER' THEN
        RAISE EXCEPTION 'Permiso denegado: solo el rol DRIVER puede registrar dispositivos.'
            USING ERRCODE = '42501';
    END IF;

    v_token := NULLIF(TRIM(COALESCE(p_fcm_token, '')), '');
    IF v_token IS NULL THEN
        RAISE EXCEPTION 'Token FCM inválido o vacío.'
            USING ERRCODE = '22023';
    END IF;

    v_platform := LOWER(COALESCE(NULLIF(TRIM(p_platform), ''), 'android'));
    IF v_platform <> 'android' THEN
        RAISE EXCEPTION 'Plataforma no soportada en piloto: solo se admite android.'
            USING ERRCODE = '22023';
    END IF;

    v_device_id := NULLIF(TRIM(COALESCE(p_device_id, '')), '');

    SELECT t.profile_id, t.is_active
    INTO v_existing_profile_id, v_existing_active
    FROM public.user_device_tokens t
    WHERE t.fcm_token = v_token
    FOR UPDATE;

    IF FOUND AND v_existing_profile_id IS DISTINCT FROM v_user_id AND v_existing_active IS TRUE THEN
        RAISE EXCEPTION 'Permiso denegado: el token pertenece a otro usuario activo.'
            USING ERRCODE = '42501';
    END IF;

    INSERT INTO public.user_device_tokens (
        profile_id,
        fcm_token,
        platform,
        device_id,
        is_active,
        last_seen_at,
        created_at,
        updated_at
    ) VALUES (
        v_user_id,
        v_token,
        v_platform,
        v_device_id,
        TRUE,
        now(),
        now(),
        now()
    )
    ON CONFLICT (fcm_token) DO UPDATE SET
        profile_id = EXCLUDED.profile_id,
        platform = EXCLUDED.platform,
        device_id = COALESCE(EXCLUDED.device_id, public.user_device_tokens.device_id),
        is_active = TRUE,
        last_seen_at = now(),
        updated_at = now()
    RETURNING id INTO v_row_id;

    RETURN jsonb_build_object(
        'success', true,
        'id', v_row_id,
        'platform', v_platform
    );
END;
$$;

ALTER FUNCTION public.register_device_token_atomic(TEXT, TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.register_device_token_atomic(TEXT, TEXT, TEXT) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.register_device_token_atomic(TEXT, TEXT, TEXT) TO authenticated;

-- ------------------------------------------------------------------------------
-- 5. RPC: public.deactivate_device_token_atomic
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.deactivate_device_token_atomic(
    p_fcm_token TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_user_id UUID;
    v_role TEXT;
    v_token TEXT;
    v_updated INT := 0;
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

    SELECT p.role::TEXT INTO v_role
    FROM public.profiles p
    WHERE p.id = v_user_id;

    IF v_role IS DISTINCT FROM 'DRIVER' THEN
        RAISE EXCEPTION 'Permiso denegado: solo el rol DRIVER puede revocar dispositivos.'
            USING ERRCODE = '42501';
    END IF;

    v_token := NULLIF(TRIM(COALESCE(p_fcm_token, '')), '');
    IF v_token IS NULL THEN
        RAISE EXCEPTION 'Token FCM inválido o vacío.'
            USING ERRCODE = '22023';
    END IF;

    UPDATE public.user_device_tokens
    SET is_active = FALSE,
        updated_at = now()
    WHERE fcm_token = v_token
      AND profile_id = v_user_id;

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    RETURN jsonb_build_object(
        'success', true,
        'deactivated', v_updated > 0
    );
END;
$$;

ALTER FUNCTION public.deactivate_device_token_atomic(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.deactivate_device_token_atomic(TEXT) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.deactivate_device_token_atomic(TEXT) TO authenticated;

-- ------------------------------------------------------------------------------
-- 6. RPC: public.claim_notification_outbox_batch (solo service_role)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.claim_notification_outbox_batch(
    p_batch_size INT DEFAULT 25,
    p_lock_token UUID DEFAULT gen_random_uuid()
)
RETURNS TABLE (
    id UUID,
    event_key TEXT,
    target_profile_id UUID,
    event_type TEXT,
    payload JSONB,
    attempt_count INT,
    max_attempts INT,
    lock_token UUID,
    created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_limit INT;
    v_lock_token UUID;
BEGIN
    IF auth.uid() IS NOT NULL OR auth.role() IS DISTINCT FROM 'service_role' THEN
        RAISE EXCEPTION 'Permiso denegado: solo service_role puede reclamar lotes del outbox.'
            USING ERRCODE = '42501';
    END IF;

    v_limit := LEAST(GREATEST(COALESCE(p_batch_size, 25), 1), 100);
    v_lock_token := COALESCE(p_lock_token, gen_random_uuid());

    -- Sweep de eventos PROCESSING abandonados que ya alcanzaron max_attempts
    UPDATE public.notification_outbox o
    SET delivery_status = 'DEAD_LETTER',
        locked_at = NULL,
        lock_token = NULL,
        last_error = COALESCE(o.last_error, 'Lease expired after reaching max_attempts')
    WHERE o.delivery_status = 'PROCESSING'
      AND o.locked_at < (now() - INTERVAL '120 seconds')
      AND o.attempt_count >= o.max_attempts;

    RETURN QUERY
    WITH candidates AS (
        SELECT o.id
        FROM public.notification_outbox o
        WHERE (
            (o.delivery_status IN ('PENDING', 'FAILED') AND o.next_retry_at <= now())
            OR (o.delivery_status = 'PROCESSING' AND o.locked_at < (now() - INTERVAL '120 seconds'))
        )
          AND o.attempt_count < o.max_attempts
        ORDER BY o.created_at ASC
        LIMIT v_limit
        FOR UPDATE SKIP LOCKED
    ),
    claimed AS (
        UPDATE public.notification_outbox o
        SET delivery_status = 'PROCESSING',
            locked_at = now(),
            lock_token = v_lock_token
        FROM candidates c
        WHERE o.id = c.id
        RETURNING
            o.id,
            o.event_key,
            o.target_profile_id,
            o.event_type,
            o.payload,
            o.attempt_count,
            o.max_attempts,
            o.lock_token,
            o.created_at
    )
    SELECT * FROM claimed;
END;
$$;

ALTER FUNCTION public.claim_notification_outbox_batch(INT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.claim_notification_outbox_batch(INT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_notification_outbox_batch(INT, UUID) TO service_role;

-- ------------------------------------------------------------------------------
-- 7. RPC: public.mark_notification_outbox_result (solo service_role)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mark_notification_outbox_result(
    p_id UUID,
    p_lock_token UUID,
    p_success BOOLEAN,
    p_error TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_row RECORD;
    v_next_attempt INT;
    v_next_status TEXT;
BEGIN
    IF auth.uid() IS NOT NULL OR auth.role() IS DISTINCT FROM 'service_role' THEN
        RAISE EXCEPTION 'Permiso denegado: solo service_role puede actualizar resultados del outbox.'
            USING ERRCODE = '42501';
    END IF;

    IF p_id IS NULL OR p_lock_token IS NULL THEN
        RETURN jsonb_build_object('updated', false, 'reason', 'INVALID_ARGUMENTS');
    END IF;

    SELECT id, attempt_count, max_attempts
    INTO v_row
    FROM public.notification_outbox
    WHERE id = p_id
      AND delivery_status = 'PROCESSING'
      AND lock_token = p_lock_token
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('updated', false, 'reason', 'STALE_OR_MISSING_LOCK');
    END IF;

    IF p_success IS TRUE THEN
        UPDATE public.notification_outbox
        SET delivery_status = 'SENT',
            sent_at = now(),
            locked_at = NULL,
            lock_token = NULL,
            last_error = NULL
        WHERE id = p_id;

        RETURN jsonb_build_object('updated', true, 'delivery_status', 'SENT');
    END IF;

    v_next_attempt := v_row.attempt_count + 1;
    IF v_next_attempt >= v_row.max_attempts THEN
        v_next_status := 'DEAD_LETTER';
        UPDATE public.notification_outbox
        SET delivery_status = v_next_status,
            attempt_count = v_next_attempt,
            locked_at = NULL,
            lock_token = NULL,
            last_error = LEFT(COALESCE(p_error, 'Unknown delivery error'), 1000)
        WHERE id = p_id;
    ELSE
        v_next_status := 'FAILED';
        UPDATE public.notification_outbox
        SET delivery_status = v_next_status,
            attempt_count = v_next_attempt,
            next_retry_at = now() + (INTERVAL '30 seconds' * POWER(2, v_row.attempt_count)),
            locked_at = NULL,
            lock_token = NULL,
            last_error = LEFT(COALESCE(p_error, 'Unknown delivery error'), 1000)
        WHERE id = p_id;
    END IF;

    RETURN jsonb_build_object(
        'updated', true,
        'delivery_status', v_next_status,
        'attempt_count', v_next_attempt
    );
END;
$$;

ALTER FUNCTION public.mark_notification_outbox_result(UUID, UUID, BOOLEAN, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.mark_notification_outbox_result(UUID, UUID, BOOLEAN, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_notification_outbox_result(UUID, UUID, BOOLEAN, TEXT) TO service_role;

-- ------------------------------------------------------------------------------
-- 8. Trigger: trg_enqueue_ride_fcm_outbox sobre public.rides
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_enqueue_ride_fcm_outbox()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_old_profile_id UUID;
    v_new_profile_id UUID;
    v_cancel_driver_id UUID;
    v_cancel_profile_id UUID;
    v_txid TEXT;
    v_seq BIGINT;
BEGIN
    v_txid := txid_current()::TEXT;

    -- 1. RIDE_REASSIGNED_AWAY: conductor anterior desplazado en assigned/ontheway
    IF TG_OP = 'UPDATE'
       AND OLD.driver_id IS NOT NULL
       AND OLD.driver_id IS DISTINCT FROM NEW.driver_id
       AND OLD.status IN ('assigned', 'ontheway') THEN
        SELECT d.profile_id INTO v_old_profile_id
        FROM public.drivers d
        WHERE d.id = OLD.driver_id;

        IF v_old_profile_id IS NOT NULL THEN
            v_seq := nextval('public.notification_outbox_event_seq');
            INSERT INTO public.notification_outbox (
                event_key,
                target_profile_id,
                event_type,
                payload
            ) VALUES (
                format('ride_reassigned_away:%s:%s:%s:%s', NEW.id, OLD.driver_id, v_txid, v_seq),
                v_old_profile_id,
                'RIDE_REASSIGNED_AWAY',
                jsonb_build_object(
                    'event_type', 'RIDE_REASSIGNED_AWAY',
                    'ride_id', NEW.id::TEXT,
                    'status', NEW.status,
                    'previous_driver_id', OLD.driver_id::TEXT
                )
            );
        END IF;
    END IF;

    -- 2. RIDE_ASSIGNED: nuevo conductor asignado en assigned/ontheway
    IF NEW.driver_id IS NOT NULL
       AND (TG_OP = 'INSERT' OR OLD.driver_id IS DISTINCT FROM NEW.driver_id)
       AND NEW.status IN ('assigned', 'ontheway') THEN
        SELECT d.profile_id INTO v_new_profile_id
        FROM public.drivers d
        WHERE d.id = NEW.driver_id;

        IF v_new_profile_id IS NOT NULL THEN
            v_seq := nextval('public.notification_outbox_event_seq');
            INSERT INTO public.notification_outbox (
                event_key,
                target_profile_id,
                event_type,
                payload
            ) VALUES (
                format('ride_assigned:%s:%s:%s:%s', NEW.id, NEW.driver_id, v_txid, v_seq),
                v_new_profile_id,
                'RIDE_ASSIGNED',
                jsonb_build_object(
                    'event_type', 'RIDE_ASSIGNED',
                    'ride_id', NEW.id::TEXT,
                    'status', NEW.status,
                    'driver_id', NEW.driver_id::TEXT
                )
            );
        END IF;
    END IF;

    -- 3. RIDE_CANCELLED: carrera cancelada con conductor asignado (NEW o OLD)
    IF TG_OP = 'UPDATE'
       AND OLD.status IS DISTINCT FROM NEW.status
       AND NEW.status = 'cancelled' THEN
        v_cancel_driver_id := COALESCE(NEW.driver_id, OLD.driver_id);
        IF v_cancel_driver_id IS NOT NULL THEN
            SELECT d.profile_id INTO v_cancel_profile_id
            FROM public.drivers d
            WHERE d.id = v_cancel_driver_id;

            IF v_cancel_profile_id IS NOT NULL THEN
                v_seq := nextval('public.notification_outbox_event_seq');
                INSERT INTO public.notification_outbox (
                    event_key,
                    target_profile_id,
                    event_type,
                    payload
                ) VALUES (
                    format('ride_cancelled:%s:%s:%s:%s', NEW.id, v_cancel_driver_id, v_txid, v_seq),
                    v_cancel_profile_id,
                    'RIDE_CANCELLED',
                    jsonb_build_object(
                        'event_type', 'RIDE_CANCELLED',
                        'ride_id', NEW.id::TEXT,
                        'status', NEW.status,
                        'driver_id', v_cancel_driver_id::TEXT
                    )
                );
            END IF;
        END IF;
    END IF;

    -- 4. SURCHARGE_RESOLVED: aprobación o rechazo de sobrecargo pendiente
    IF TG_OP = 'UPDATE'
       AND OLD.surcharge_status = 'pending'
       AND NEW.surcharge_status IN ('approved', 'rejected')
       AND NEW.driver_id IS NOT NULL
       AND NEW.status IN ('assigned', 'ontheway') THEN
        SELECT d.profile_id INTO v_new_profile_id
        FROM public.drivers d
        WHERE d.id = NEW.driver_id;

        IF v_new_profile_id IS NOT NULL THEN
            v_seq := nextval('public.notification_outbox_event_seq');
            INSERT INTO public.notification_outbox (
                event_key,
                target_profile_id,
                event_type,
                payload
            ) VALUES (
                format('surcharge_resolved:%s:%s:%s:%s', NEW.id, NEW.surcharge_status, v_txid, v_seq),
                v_new_profile_id,
                'SURCHARGE_RESOLVED',
                jsonb_build_object(
                    'event_type', 'SURCHARGE_RESOLVED',
                    'ride_id', NEW.id::TEXT,
                    'status', NEW.status,
                    'surcharge_status', NEW.surcharge_status
                )
            );
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_enqueue_ride_fcm_outbox() OWNER TO postgres;

DROP TRIGGER IF EXISTS trg_enqueue_ride_fcm_outbox ON public.rides;
CREATE TRIGGER trg_enqueue_ride_fcm_outbox
    AFTER INSERT OR UPDATE ON public.rides
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_enqueue_ride_fcm_outbox();

COMMIT;
