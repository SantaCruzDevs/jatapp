-- ==============================================================================
-- ROLLBACK: 20261222000001_f05_a_global_logout_session_cutoff_rollback.sql
-- PROPÓSITO (FASE 05 - BLOQUE A):
--   Revertir tabla auth_logout_operations, las RPCs de logout lógico y restaurar
--   public.is_active_account() a la versión previa (20261202000002), preservando
--   los valores de profiles.token_valid_after ya registrados.
-- ==============================================================================

BEGIN;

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
  v_claims_raw TEXT;
  v_claims JSONB;
  v_iat_raw TEXT;
  v_iat_epoch DOUBLE PRECISION;
  v_iat_ts TIMESTAMPTZ;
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
  ELSE
    v_iat_raw := NULLIF(btrim(COALESCE(current_setting('request.jwt.claim.iat', true), '')), '');
  END IF;

  IF v_iat_raw IS NULL OR v_iat_raw !~ '^[0-9]+(\.[0-9]+)?$' THEN
    RETURN FALSE;
  END IF;

  BEGIN
    v_iat_epoch := v_iat_raw::double precision;
    v_iat_ts := to_timestamp(v_iat_epoch);
  EXCEPTION WHEN OTHERS THEN
    RETURN FALSE;
  END;

  IF v_iat_ts IS NULL OR v_iat_ts < date_trunc('second', v_token_valid_after) THEN
    RETURN FALSE;
  END IF;

  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.is_active_account() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_active_account() TO authenticated, service_role, postgres;

DROP FUNCTION IF EXISTS public.is_session_valid_for_cutoff(UUID, UUID, BIGINT);
DROP FUNCTION IF EXISTS public.register_global_logout_atomic(UUID, UUID, TIMESTAMPTZ, UUID, TEXT);
DROP TABLE IF EXISTS public.auth_logout_operations;

COMMIT;
