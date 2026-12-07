-- ==============================================================================
-- MIGRATION: 20261206000001_auth_login_rate_limits.sql
-- BLOCK 3.10 (M-01): Distributed Login Rate Limiting en PostgreSQL (LOGGED)
--   - Tabla normal persistente (LOGGED) public.auth_login_rate_limits
--   - Acceso exclusivo service_role (RLS habilitado, sin acceso PUBLIC/anon/authenticated)
--   - 3 RPCs atómicas:
--       1) check_login_rate_limit_atomic
--       2) record_login_failure_atomic
--       3) clear_login_failure_atomic
-- ==============================================================================

-- 1. Tabla normal persistente (LOGGED)
CREATE TABLE IF NOT EXISTS public.auth_login_rate_limits (
    bucket_key        TEXT PRIMARY KEY,
    scope             TEXT NOT NULL CHECK (scope IN ('ip', 'ip_id', 'id')),
    attempts          INT  NOT NULL DEFAULT 0,
    failures          INT  NOT NULL DEFAULT 0,
    window_started_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    blocked_until     TIMESTAMPTZ NULL,
    expires_at        TIMESTAMPTZ NOT NULL,
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS idx_auth_login_rate_limits_expires_at
    ON public.auth_login_rate_limits (expires_at);

COMMENT ON TABLE public.auth_login_rate_limits IS
    'Contadores distribuidos de rate limiting para POST /api/auth/login (solo hashes SHA-256, sin PII). Gestionado exclusivamente por service_role.';

ALTER TABLE public.auth_login_rate_limits ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.auth_login_rate_limits FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.auth_login_rate_limits TO service_role;

DROP POLICY IF EXISTS auth_login_rate_limits_service_role_all ON public.auth_login_rate_limits;
CREATE POLICY auth_login_rate_limits_service_role_all
    ON public.auth_login_rate_limits
    FOR ALL
    TO service_role
    USING (TRUE)
    WITH CHECK (TRUE);

-- 2. RPC atómica pre-autenticación: verificar bloqueos activos y consumir intento en ip / ip_id
CREATE OR REPLACE FUNCTION public.check_login_rate_limit_atomic(
    p_ip_hash TEXT,
    p_ip_id_hash TEXT,
    p_id_hash TEXT,
    p_window_ms INT DEFAULT 60000,
    p_max_ip INT DEFAULT 30,
    p_max_ip_id INT DEFAULT 10,
    p_failure_window_ms INT DEFAULT 900000,
    p_now TIMESTAMPTZ DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_now TIMESTAMPTZ := COALESCE(p_now, clock_timestamp());
    v_window INTERVAL := make_interval(secs => GREATEST(1, p_window_ms) / 1000.0);
    v_fail_window INTERVAL := make_interval(secs => GREATEST(1, p_failure_window_ms) / 1000.0);
    v_max_blocked_until TIMESTAMPTZ;
    v_blocked_scope TEXT;
    v_ip_attempts INT;
    v_ip_window_start TIMESTAMPTZ;
    v_ip_id_attempts INT;
    v_ip_id_window_start TIMESTAMPTZ;
    v_retry_ip INT := 0;
    v_retry_ip_id INT := 0;
    v_retry_after INT := 0;
BEGIN
    -- Limpieza oportunista acotada y segura ante concurrencia (sin bloquear ni borrar filas renovadas)
    DELETE FROM public.auth_login_rate_limits
    WHERE bucket_key IN (
        SELECT bucket_key
        FROM public.auth_login_rate_limits
        WHERE expires_at < v_now
        ORDER BY expires_at ASC
        LIMIT 100
        FOR UPDATE SKIP LOCKED
    )
      AND expires_at < v_now;

    -- Verificar si existe un bloqueo progresivo vigente en cualquiera de las 3 cubetas
    SELECT blocked_until, scope
    INTO v_max_blocked_until, v_blocked_scope
    FROM public.auth_login_rate_limits
    WHERE bucket_key IN (p_ip_hash, p_ip_id_hash, p_id_hash)
      AND blocked_until IS NOT NULL
      AND blocked_until > v_now
    ORDER BY blocked_until DESC
    LIMIT 1;

    IF v_max_blocked_until IS NOT NULL THEN
        v_retry_after := GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_max_blocked_until - v_now)))::INT);
        RETURN jsonb_build_object(
            'allowed', FALSE,
            'remaining', 0,
            'retry_after_seconds', v_retry_after,
            'blocked_scope', v_blocked_scope
        );
    END IF;

    -- Consumir intento en cubeta IP (atómico por fila)
    INSERT INTO public.auth_login_rate_limits (
        bucket_key, scope, attempts, failures, window_started_at, blocked_until, expires_at, updated_at
    )
    VALUES (
        p_ip_hash, 'ip', 1, 0, v_now, NULL, v_now + v_window, v_now
    )
    ON CONFLICT (bucket_key) DO UPDATE SET
        attempts = CASE
            WHEN public.auth_login_rate_limits.window_started_at + v_window <= v_now THEN 1
            ELSE public.auth_login_rate_limits.attempts + 1
        END,
        window_started_at = CASE
            WHEN public.auth_login_rate_limits.window_started_at + v_window <= v_now THEN v_now
            ELSE public.auth_login_rate_limits.window_started_at
        END,
        expires_at = CASE
            WHEN public.auth_login_rate_limits.window_started_at + v_window <= v_now THEN v_now + v_window
            ELSE GREATEST(public.auth_login_rate_limits.expires_at, v_now + v_window)
        END,
        updated_at = v_now
    RETURNING attempts, window_started_at INTO v_ip_attempts, v_ip_window_start;

    -- Consumir intento en cubeta IP+ID (atómico por fila, preservando contador de fallos vigente)
    INSERT INTO public.auth_login_rate_limits (
        bucket_key, scope, attempts, failures, window_started_at, blocked_until, expires_at, updated_at
    )
    VALUES (
        p_ip_id_hash, 'ip_id', 1, 0, v_now, NULL, v_now + v_fail_window, v_now
    )
    ON CONFLICT (bucket_key) DO UPDATE SET
        attempts = CASE
            WHEN public.auth_login_rate_limits.window_started_at + v_window <= v_now THEN 1
            ELSE public.auth_login_rate_limits.attempts + 1
        END,
        failures = CASE
            WHEN public.auth_login_rate_limits.expires_at <= v_now THEN 0
            ELSE public.auth_login_rate_limits.failures
        END,
        blocked_until = CASE
            WHEN public.auth_login_rate_limits.expires_at <= v_now THEN NULL
            ELSE public.auth_login_rate_limits.blocked_until
        END,
        window_started_at = CASE
            WHEN public.auth_login_rate_limits.window_started_at + v_window <= v_now THEN v_now
            ELSE public.auth_login_rate_limits.window_started_at
        END,
        expires_at = GREATEST(public.auth_login_rate_limits.expires_at, v_now + v_fail_window),
        updated_at = v_now
    RETURNING attempts, window_started_at INTO v_ip_id_attempts, v_ip_id_window_start;

    IF v_ip_attempts > p_max_ip OR v_ip_id_attempts > p_max_ip_id THEN
        IF v_ip_attempts > p_max_ip THEN
            v_retry_ip := GREATEST(1, CEIL(EXTRACT(EPOCH FROM ((v_ip_window_start + v_window) - v_now)))::INT);
        END IF;
        IF v_ip_id_attempts > p_max_ip_id THEN
            v_retry_ip_id := GREATEST(1, CEIL(EXTRACT(EPOCH FROM ((v_ip_id_window_start + v_window) - v_now)))::INT);
        END IF;
        v_retry_after := GREATEST(v_retry_ip, v_retry_ip_id, 1);

        RETURN jsonb_build_object(
            'allowed', FALSE,
            'remaining', 0,
            'retry_after_seconds', v_retry_after,
            'blocked_scope', CASE WHEN v_ip_id_attempts > p_max_ip_id THEN 'ip_id' ELSE 'ip' END
        );
    END IF;

    RETURN jsonb_build_object(
        'allowed', TRUE,
        'remaining', GREATEST(0, LEAST(p_max_ip - v_ip_attempts, p_max_ip_id - v_ip_id_attempts)),
        'retry_after_seconds', 0,
        'blocked_scope', NULL
    );
END;
$$;

REVOKE ALL ON FUNCTION public.check_login_rate_limit_atomic(TEXT, TEXT, TEXT, INT, INT, INT, INT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_login_rate_limit_atomic(TEXT, TEXT, TEXT, INT, INT, INT, INT, TIMESTAMPTZ) TO service_role;

-- 3. RPC atómica para registrar fallo de autenticación con backoff progresivo acotado (nunca permanente)
CREATE OR REPLACE FUNCTION public.record_login_failure_atomic(
    p_ip_id_hash TEXT,
    p_id_hash TEXT,
    p_failure_window_ms INT DEFAULT 900000,
    p_ip_id_threshold INT DEFAULT 8,
    p_id_threshold INT DEFAULT 20,
    p_now TIMESTAMPTZ DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_now TIMESTAMPTZ := COALESCE(p_now, clock_timestamp());
    v_fail_window INTERVAL := make_interval(secs => GREATEST(1, p_failure_window_ms) / 1000.0);
    v_ip_id_failures INT;
    v_ip_id_blocked TIMESTAMPTZ;
    v_id_failures INT;
    v_id_blocked TIMESTAMPTZ;
BEGIN
    -- Cubeta IP + Identificador: 8-11 -> 60s, 12-15 -> 300s, >=16 -> 900s (máximo)
    INSERT INTO public.auth_login_rate_limits (
        bucket_key, scope, attempts, failures, window_started_at, blocked_until, expires_at, updated_at
    )
    VALUES (
        p_ip_id_hash, 'ip_id', 0, 1, v_now, NULL, v_now + v_fail_window, v_now
    )
    ON CONFLICT (bucket_key) DO UPDATE SET
        failures = CASE
            WHEN public.auth_login_rate_limits.expires_at <= v_now THEN 1
            ELSE public.auth_login_rate_limits.failures + 1
        END,
        blocked_until = CASE
            WHEN (CASE WHEN public.auth_login_rate_limits.expires_at <= v_now THEN 1 ELSE public.auth_login_rate_limits.failures + 1 END) >= 16
                THEN v_now + interval '900 seconds'
            WHEN (CASE WHEN public.auth_login_rate_limits.expires_at <= v_now THEN 1 ELSE public.auth_login_rate_limits.failures + 1 END) >= 12
                THEN v_now + interval '300 seconds'
            WHEN (CASE WHEN public.auth_login_rate_limits.expires_at <= v_now THEN 1 ELSE public.auth_login_rate_limits.failures + 1 END) >= p_ip_id_threshold
                THEN v_now + interval '60 seconds'
            ELSE NULL
        END,
        expires_at = GREATEST(v_now + v_fail_window, CASE
            WHEN (CASE WHEN public.auth_login_rate_limits.expires_at <= v_now THEN 1 ELSE public.auth_login_rate_limits.failures + 1 END) >= 16
                THEN v_now + interval '900 seconds'
            ELSE v_now + v_fail_window
        END),
        updated_at = v_now
    RETURNING failures, blocked_until INTO v_ip_id_failures, v_ip_id_blocked;

    -- Cubeta Identificador global (protección anti-rotación de IP con umbral alto y tope <= 300s, nunca permanente)
    INSERT INTO public.auth_login_rate_limits (
        bucket_key, scope, attempts, failures, window_started_at, blocked_until, expires_at, updated_at
    )
    VALUES (
        p_id_hash, 'id', 0, 1, v_now, NULL, v_now + v_fail_window, v_now
    )
    ON CONFLICT (bucket_key) DO UPDATE SET
        failures = CASE
            WHEN public.auth_login_rate_limits.expires_at <= v_now THEN 1
            ELSE public.auth_login_rate_limits.failures + 1
        END,
        blocked_until = CASE
            WHEN (CASE WHEN public.auth_login_rate_limits.expires_at <= v_now THEN 1 ELSE public.auth_login_rate_limits.failures + 1 END) >= (p_id_threshold + 10)
                THEN v_now + interval '300 seconds'
            WHEN (CASE WHEN public.auth_login_rate_limits.expires_at <= v_now THEN 1 ELSE public.auth_login_rate_limits.failures + 1 END) >= p_id_threshold
                THEN v_now + interval '60 seconds'
            ELSE NULL
        END,
        expires_at = v_now + v_fail_window,
        updated_at = v_now
    RETURNING failures, blocked_until INTO v_id_failures, v_id_blocked;

    RETURN jsonb_build_object(
        'ip_id_failures', v_ip_id_failures,
        'ip_id_blocked_until', v_ip_id_blocked,
        'id_failures', v_id_failures,
        'id_blocked_until', v_id_blocked
    );
END;
$$;

REVOKE ALL ON FUNCTION public.record_login_failure_atomic(TEXT, TEXT, INT, INT, INT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_login_failure_atomic(TEXT, TEXT, INT, INT, INT, TIMESTAMPTZ) TO service_role;

-- 4. RPC atómica para limpiar únicamente la cubeta ip_id autenticada tras login exitoso (sin borrar historial de otras IPs)
CREATE OR REPLACE FUNCTION public.clear_login_failure_atomic(
    p_ip_id_hash TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
    UPDATE public.auth_login_rate_limits
    SET failures = 0,
        blocked_until = NULL,
        updated_at = clock_timestamp()
    WHERE bucket_key = p_ip_id_hash
      AND scope = 'ip_id';
END;
$$;

REVOKE ALL ON FUNCTION public.clear_login_failure_atomic(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.clear_login_failure_atomic(TEXT) TO service_role;
