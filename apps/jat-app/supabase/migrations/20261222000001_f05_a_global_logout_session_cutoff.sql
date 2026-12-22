-- ==============================================================================
-- MIGRACIÓN: 20261222000001_f05_a_global_logout_session_cutoff.sql
-- PROPÓSITO (FASE 05 - BLOQUE A - OPCIÓN B):
--   Revocación lógica autoritativa en PostgreSQL mediante session_id + cutoff:
--   1. Tabla durable public.auth_logout_operations (idempotencia y auditoría).
--   2. RPC public.register_global_logout_atomic() con bloqueo FOR UPDATE,
--      monotonicidad GREATEST sobre profiles.token_valid_after y validación
--      de pertenencia de source_session_id.
--   3. RPC public.is_session_valid_for_cutoff() para validación centralizada BFF.
--   4. Actualización de public.is_active_account() para exigir sesión vigente
--      en auth.sessions con created_at >= date_trunc('second', token_valid_after).
--
-- REVERSIBILIDAD:
--   Ver rollback/20261222000001_f05_a_global_logout_session_cutoff_rollback.sql
-- ==============================================================================

BEGIN;

-- 1. Tabla durable de operaciones de logout global
CREATE TABLE IF NOT EXISTS public.auth_logout_operations (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  cutoff_at TIMESTAMPTZ NOT NULL,
  source_session_id UUID NULL,
  transport TEXT NOT NULL CHECK (transport IN ('bearer', 'cookie')),
  status TEXT NOT NULL DEFAULT 'CONFIRMED' CHECK (status IN ('CONFIRMED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_auth_logout_ops_user_created
  ON public.auth_logout_operations(user_id, created_at DESC);

ALTER TABLE public.auth_logout_operations ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.auth_logout_operations FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.auth_logout_operations TO service_role;

-- 2. RPC transaccional atómica de logout global lógico
CREATE OR REPLACE FUNCTION public.register_global_logout_atomic(
  p_logout_id UUID,
  p_user_id UUID,
  p_min_cutoff TIMESTAMPTZ,
  p_source_session_id UUID DEFAULT NULL,
  p_transport TEXT DEFAULT 'bearer'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_is_active BOOLEAN;
  v_prev_cutoff TIMESTAMPTZ;
  v_effective_cutoff TIMESTAMPTZ;
  v_existing RECORD;
BEGIN
  IF p_logout_id IS NULL OR p_user_id IS NULL OR p_min_cutoff IS NULL THEN
    RAISE EXCEPTION 'Parámetros inválidos para logout global.'
      USING ERRCODE = '22023';
  END IF;

  IF p_transport IS NULL OR p_transport NOT IN ('bearer', 'cookie') THEN
    RAISE EXCEPTION 'Transporte de autenticación inválido.'
      USING ERRCODE = '22023';
  END IF;

  IF p_source_session_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
      FROM auth.sessions s
      WHERE s.id = p_source_session_id
        AND s.user_id = p_user_id
    ) THEN
      RAISE EXCEPTION 'Permiso denegado: la sesión de origen no pertenece al usuario.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  SELECT p.is_active, p.token_valid_after
  INTO v_is_active, v_prev_cutoff
  FROM public.profiles p
  WHERE p.id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Perfil de usuario no encontrado.'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_is_active IS NOT TRUE THEN
    RAISE EXCEPTION 'Permiso denegado: cuenta inactiva o dada de baja.'
      USING ERRCODE = '42501';
  END IF;

  SELECT o.user_id, o.cutoff_at, o.source_session_id, o.transport
  INTO v_existing
  FROM public.auth_logout_operations o
  WHERE o.id = p_logout_id;

  IF FOUND THEN
    IF v_existing.user_id <> p_user_id
       OR v_existing.transport <> p_transport
       OR v_existing.source_session_id IS DISTINCT FROM p_source_session_id THEN
      RAISE EXCEPTION 'Conflicto de idempotencia: logout_id reutilizado con parámetros distintos.'
        USING ERRCODE = '42501';
    END IF;

    RETURN jsonb_build_object(
      'ok', true,
      'idempotent', true,
      'effective_cutoff', v_existing.cutoff_at,
      'previous_cutoff', v_prev_cutoff
    );
  END IF;

  v_effective_cutoff := GREATEST(
    COALESCE(v_prev_cutoff, '-infinity'::timestamptz),
    date_trunc('second', p_min_cutoff)
  );

  UPDATE public.profiles
  SET token_valid_after = v_effective_cutoff
  WHERE id = p_user_id;

  INSERT INTO public.auth_logout_operations (
    id,
    user_id,
    cutoff_at,
    source_session_id,
    transport,
    status
  )
  VALUES (
    p_logout_id,
    p_user_id,
    v_effective_cutoff,
    p_source_session_id,
    p_transport,
    'CONFIRMED'
  );

  RETURN jsonb_build_object(
    'ok', true,
    'idempotent', false,
    'effective_cutoff', v_effective_cutoff,
    'previous_cutoff', v_prev_cutoff
  );
END;
$$;

REVOKE ALL ON FUNCTION public.register_global_logout_atomic(UUID, UUID, TIMESTAMPTZ, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_global_logout_atomic(UUID, UUID, TIMESTAMPTZ, UUID, TEXT) TO service_role;

-- 3. RPC de validación centralizada de sesión para BFF (requireActiveApiUser)
CREATE OR REPLACE FUNCTION public.is_session_valid_for_cutoff(
  p_user_id UUID,
  p_session_id UUID,
  p_iat_epoch BIGINT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_is_active BOOLEAN;
  v_token_valid_after TIMESTAMPTZ;
  v_cutoff TIMESTAMPTZ;
BEGIN
  IF p_user_id IS NULL OR p_session_id IS NULL OR p_iat_epoch IS NULL OR p_iat_epoch <= 0 THEN
    RETURN FALSE;
  END IF;

  SELECT p.is_active, p.token_valid_after
  INTO v_is_active, v_token_valid_after
  FROM public.profiles p
  WHERE p.id = p_user_id;

  IF NOT FOUND OR v_is_active IS NOT TRUE OR v_token_valid_after IS NULL THEN
    RETURN FALSE;
  END IF;

  v_cutoff := date_trunc('second', v_token_valid_after);

  IF to_timestamp(p_iat_epoch) < v_cutoff THEN
    RETURN FALSE;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM auth.sessions s
    WHERE s.id = p_session_id
      AND s.user_id = p_user_id
      AND s.created_at >= v_cutoff
  );
END;
$$;

REVOKE ALL ON FUNCTION public.is_session_valid_for_cutoff(UUID, UUID, BIGINT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_session_valid_for_cutoff(UUID, UUID, BIGINT) TO service_role;

-- 4. Actualizar public.is_active_account() para validar session_id y created_at
CREATE OR REPLACE FUNCTION public.is_active_account()
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid UUID;
  v_is_active BOOLEAN;
  v_token_valid_after TIMESTAMPTZ;
  v_cutoff TIMESTAMPTZ;
  v_claims_raw TEXT;
  v_claims JSONB;
  v_iat_raw TEXT;
  v_iat_epoch DOUBLE PRECISION;
  v_iat_ts TIMESTAMPTZ;
  v_session_id_raw TEXT;
  v_session_id UUID;
BEGIN
  BEGIN
    v_uid := auth.uid();
  EXCEPTION WHEN OTHERS THEN
    RETURN FALSE;
  END;

  IF v_uid IS NULL THEN
    RETURN FALSE;
  END IF;

  SELECT p.is_active, p.token_valid_after
  INTO v_is_active, v_token_valid_after
  FROM public.profiles p
  WHERE p.id = v_uid;

  IF NOT FOUND OR v_is_active IS NOT TRUE OR v_token_valid_after IS NULL THEN
    RETURN FALSE;
  END IF;

  v_claims_raw := NULLIF(btrim(COALESCE(current_setting('request.jwt.claims', true), '')), '');
  IF v_claims_raw IS NOT NULL THEN
    BEGIN
      v_claims := v_claims_raw::jsonb;
    EXCEPTION WHEN OTHERS THEN
      RETURN FALSE;
    END;

    IF jsonb_typeof(v_claims) <> 'object' THEN
      RETURN FALSE;
    END IF;

    v_iat_raw := NULLIF(btrim(COALESCE(v_claims ->> 'iat', '')), '');
    v_session_id_raw := NULLIF(btrim(COALESCE(v_claims ->> 'session_id', '')), '');
  ELSE
    v_iat_raw := NULLIF(btrim(COALESCE(current_setting('request.jwt.claim.iat', true), '')), '');
    v_session_id_raw := NULLIF(btrim(COALESCE(current_setting('request.jwt.claim.session_id', true), '')), '');
  END IF;

  IF v_iat_raw IS NULL OR v_iat_raw !~ '^[0-9]+(\.[0-9]+)?$' THEN
    RETURN FALSE;
  END IF;

  IF v_session_id_raw IS NULL THEN
    RETURN FALSE;
  END IF;

  BEGIN
    v_iat_epoch := v_iat_raw::double precision;
    v_iat_ts := to_timestamp(v_iat_epoch);
    v_session_id := v_session_id_raw::uuid;
  EXCEPTION WHEN OTHERS THEN
    RETURN FALSE;
  END;

  v_cutoff := date_trunc('second', v_token_valid_after);

  IF v_iat_ts IS NULL OR v_iat_ts < v_cutoff THEN
    RETURN FALSE;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM auth.sessions s
    WHERE s.id = v_session_id
      AND s.user_id = v_uid
      AND s.created_at >= v_cutoff
  );
END;
$$;

REVOKE ALL ON FUNCTION public.is_active_account() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_active_account() TO authenticated, service_role, postgres;

COMMIT;
