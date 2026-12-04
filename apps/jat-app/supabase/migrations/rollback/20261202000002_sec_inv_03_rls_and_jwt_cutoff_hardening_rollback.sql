-- ==============================================================================
-- ROLLBACK: 20261202000002_sec_inv_03_rls_and_jwt_cutoff_hardening_rollback.sql
-- PROPÓSITO: Revertir de forma atómica y no destructiva is_active_account() y las
--   11 políticas RLS a su definición previa (20261202000001 / migraciones previas).
-- ==============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.is_active_account()
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_active BOOLEAN;
  v_valid_after TIMESTAMPTZ;
  v_iat_raw TEXT;
  v_iat_epoch DOUBLE PRECISION;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN FALSE;
  END IF;

  SELECT p.is_active, p.token_valid_after
  INTO v_active, v_valid_after
  FROM public.profiles p
  WHERE p.id = auth.uid();

  IF NOT FOUND OR v_active IS NOT TRUE THEN
    RETURN FALSE;
  END IF;

  v_iat_raw := auth.jwt() ->> 'iat';
  IF v_iat_raw IS NOT NULL AND v_iat_raw <> '' AND v_valid_after > '-infinity'::timestamptz THEN
    v_iat_epoch := v_iat_raw::double precision;
    IF to_timestamp(v_iat_epoch) < v_valid_after THEN
      RETURN FALSE;
    END IF;
  END IF;

  RETURN TRUE;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.is_active_account() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_active_account() TO authenticated, service_role, postgres;

DROP POLICY IF EXISTS companies_select_policy ON public.companies;
CREATE POLICY companies_select_policy ON public.companies
  FOR SELECT USING (
    public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')
    OR id IN (SELECT company_id FROM public.company_users WHERE profile_id = auth.uid())
  );

DROP POLICY IF EXISTS company_users_select_policy ON public.company_users;
CREATE POLICY company_users_select_policy ON public.company_users
  FOR SELECT USING (
    public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR')
    OR profile_id = auth.uid()
  );

DROP POLICY IF EXISTS customers_select_policy ON public.customers;
CREATE POLICY customers_select_policy ON public.customers
  FOR SELECT USING (
    public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')
    OR user_id = auth.uid()
  );

DROP POLICY IF EXISTS driver_settlement_items_select_policy ON public.driver_settlement_items;
CREATE POLICY driver_settlement_items_select_policy ON public.driver_settlement_items
  FOR SELECT USING (
    public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR')
    OR settlement_id IN (
      SELECT id FROM public.driver_settlements
      WHERE driver_id IN (SELECT id FROM public.drivers WHERE profile_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS driver_settlements_select_policy ON public.driver_settlements;
CREATE POLICY driver_settlements_select_policy ON public.driver_settlements
  FOR SELECT USING (
    public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR')
    OR driver_id IN (SELECT id FROM public.drivers WHERE profile_id = auth.uid())
  );

DROP POLICY IF EXISTS drivers_select_policy ON public.drivers;
CREATE POLICY drivers_select_policy ON public.drivers
  FOR SELECT USING (
    public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')
    OR profile_id = auth.uid()
  );

DROP POLICY IF EXISTS drivers_update_policy ON public.drivers;
CREATE POLICY drivers_update_policy ON public.drivers
  FOR UPDATE USING (
    public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')
    OR profile_id = auth.uid()
  ) WITH CHECK (
    public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')
    OR profile_id = auth.uid()
  );

DROP POLICY IF EXISTS rides_select_policy ON public.rides;
CREATE POLICY rides_select_policy ON public.rides
  FOR SELECT USING (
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
  );

DROP POLICY IF EXISTS ride_timeline_select_policy ON public.ride_timeline;
CREATE POLICY ride_timeline_select_policy ON public.ride_timeline
  FOR SELECT USING (
    public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'OPERATOR')
    OR actor_id = auth.uid()
    OR ride_id IN (
      SELECT id FROM public.rides
      WHERE created_by = auth.uid()
        OR driver_id IN (SELECT id FROM public.drivers WHERE profile_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS ride_timeline_insert_policy ON public.ride_timeline;
CREATE POLICY ride_timeline_insert_policy ON public.ride_timeline
  FOR INSERT WITH CHECK (
    (actor_id IS NULL OR actor_id = auth.uid())
    AND (
      public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'OPERATOR')
      OR ride_id IN (
        SELECT id FROM public.rides
        WHERE created_by = auth.uid()
          OR driver_id IN (SELECT id FROM public.drivers WHERE profile_id = auth.uid())
      )
    )
  );

DROP POLICY IF EXISTS user_permissions_select_policy ON public.user_permissions;
CREATE POLICY user_permissions_select_policy ON public.user_permissions
  FOR SELECT USING (
    public.get_user_role() IN ('SUPERADMIN', 'ADMIN')
    OR profile_id = auth.uid()
  );

COMMIT;
