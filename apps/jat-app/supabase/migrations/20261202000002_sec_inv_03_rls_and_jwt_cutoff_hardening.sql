-- ==============================================================================
-- MIGRACIÓN: 20261202000002_sec_inv_03_rls_and_jwt_cutoff_hardening.sql
-- PROPÓSITO:
--   1. Endurecer public.is_active_account() con semántica estricta FAIL-CLOSED:
--      exige auth.uid(), perfil existente con is_active = TRUE, token_valid_after
--      NOT NULL, claim JWT iat válido (numérico y convertible a timestamptz) y
--      iat >= token_valid_after; cualquier ausencia, JSON malformado o error de
--      conversión retorna FALSE.
--   2. Envolver con public.is_active_account() AND (...) las 11 políticas RLS
--      heredadas que tenían ramas `OR ... auth.uid()` sin verificación de cuenta activa,
--      preservando intactos todos los permisos legítimos de cuentas activas.
--
-- REVERSIBILIDAD:
--   Ver rollback/20261202000002_sec_inv_03_rls_and_jwt_cutoff_hardening_rollback.sql
-- ==============================================================================

BEGIN;

-- 1. Endurecer is_active_account() con validación estricta FAIL-CLOSED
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

-- 2. Endurecer políticas RLS heredadas con ramas auth.uid()
--    Preserva exactamente la lógica de negocio existente para cuentas activas con JWT vigente.

-- 2.1 companies_select_policy
DROP POLICY IF EXISTS companies_select_policy ON public.companies;
CREATE POLICY companies_select_policy ON public.companies
  FOR SELECT USING (
    public.is_active_account()
    AND (
      public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')
      OR id IN (SELECT company_id FROM public.company_users WHERE profile_id = auth.uid())
    )
  );

-- 2.2 company_users_select_policy
DROP POLICY IF EXISTS company_users_select_policy ON public.company_users;
CREATE POLICY company_users_select_policy ON public.company_users
  FOR SELECT USING (
    public.is_active_account()
    AND (
      public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR')
      OR profile_id = auth.uid()
    )
  );

-- 2.3 customers_select_policy
DROP POLICY IF EXISTS customers_select_policy ON public.customers;
CREATE POLICY customers_select_policy ON public.customers
  FOR SELECT USING (
    public.is_active_account()
    AND (
      public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')
      OR user_id = auth.uid()
    )
  );

-- 2.4 driver_settlement_items_select_policy
DROP POLICY IF EXISTS driver_settlement_items_select_policy ON public.driver_settlement_items;
CREATE POLICY driver_settlement_items_select_policy ON public.driver_settlement_items
  FOR SELECT USING (
    public.is_active_account()
    AND (
      public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR')
      OR settlement_id IN (
        SELECT id FROM public.driver_settlements
        WHERE driver_id IN (SELECT id FROM public.drivers WHERE profile_id = auth.uid())
      )
    )
  );

-- 2.5 driver_settlements_select_policy
DROP POLICY IF EXISTS driver_settlements_select_policy ON public.driver_settlements;
CREATE POLICY driver_settlements_select_policy ON public.driver_settlements
  FOR SELECT USING (
    public.is_active_account()
    AND (
      public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR')
      OR driver_id IN (SELECT id FROM public.drivers WHERE profile_id = auth.uid())
    )
  );

-- 2.6 drivers_select_policy
DROP POLICY IF EXISTS drivers_select_policy ON public.drivers;
CREATE POLICY drivers_select_policy ON public.drivers
  FOR SELECT USING (
    public.is_active_account()
    AND (
      public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')
      OR profile_id = auth.uid()
    )
  );

-- 2.7 drivers_update_policy
DROP POLICY IF EXISTS drivers_update_policy ON public.drivers;
CREATE POLICY drivers_update_policy ON public.drivers
  FOR UPDATE USING (
    public.is_active_account()
    AND (
      public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')
      OR profile_id = auth.uid()
    )
  ) WITH CHECK (
    public.is_active_account()
    AND (
      public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')
      OR profile_id = auth.uid()
    )
  );

-- 2.8 rides_select_policy
DROP POLICY IF EXISTS rides_select_policy ON public.rides;
CREATE POLICY rides_select_policy ON public.rides
  FOR SELECT USING (
    public.is_active_account()
    AND (
      public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')
      OR (status = 'pending' AND public.get_user_role() = 'DRIVER')
      OR driver_id IN (
        SELECT d.id FROM public.drivers d WHERE d.profile_id = auth.uid()
      )
      OR (
        public.get_user_role() = 'CLIENT_USER'
        AND company_id IS NOT NULL
        AND company_id IN (
          SELECT cu.company_id
          FROM public.company_users cu
          WHERE cu.profile_id = auth.uid()
        )
      )
      OR (
        public.get_user_role() NOT IN ('CLIENT_USER', 'DRIVER', 'OPERATOR', 'SUPERVISOR', 'ADMIN', 'SUPERADMIN')
        AND (
          created_by = auth.uid()
          OR customer_id IN (
            SELECT c.id FROM public.customers c WHERE c.user_id = auth.uid()
          )
        )
      )
    )
  );

-- 2.9 ride_timeline_select_policy
DROP POLICY IF EXISTS ride_timeline_select_policy ON public.ride_timeline;
CREATE POLICY ride_timeline_select_policy ON public.ride_timeline
  FOR SELECT USING (
    public.is_active_account()
    AND (
      public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'OPERATOR')
      OR actor_id = auth.uid()
      OR ride_id IN (
        SELECT id FROM public.rides
        WHERE created_by = auth.uid()
          OR driver_id IN (SELECT id FROM public.drivers WHERE profile_id = auth.uid())
      )
    )
  );

-- 2.10 ride_timeline_insert_policy
DROP POLICY IF EXISTS ride_timeline_insert_policy ON public.ride_timeline;
CREATE POLICY ride_timeline_insert_policy ON public.ride_timeline
  FOR INSERT WITH CHECK (
    public.is_active_account()
    AND (actor_id IS NULL OR actor_id = auth.uid())
    AND (
      public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'OPERATOR')
      OR ride_id IN (
        SELECT id FROM public.rides
        WHERE created_by = auth.uid()
          OR driver_id IN (SELECT id FROM public.drivers WHERE profile_id = auth.uid())
      )
    )
  );

-- 2.11 user_permissions_select_policy
DROP POLICY IF EXISTS user_permissions_select_policy ON public.user_permissions;
CREATE POLICY user_permissions_select_policy ON public.user_permissions
  FOR SELECT USING (
    public.is_active_account()
    AND (
      public.get_user_role() IN ('SUPERADMIN', 'ADMIN')
      OR profile_id = auth.uid()
    )
  );

COMMIT;
