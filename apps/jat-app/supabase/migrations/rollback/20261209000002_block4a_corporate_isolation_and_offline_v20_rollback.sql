-- =============================================================================
-- ROLLBACK (Non-destructive): BLOCK 4A-2 Corporate Isolation & Offline V20
-- Preserves existing customer/ride/offline data; reverts triggers, RPCs, views, and policies.
-- =============================================================================

BEGIN;

DROP TRIGGER IF EXISTS trg_au_rides_bump_offline_revision ON public.rides;
DROP FUNCTION IF EXISTS public.trg_bump_offline_origin_revision();

DROP FUNCTION IF EXISTS public.sync_offline_ride_atomic(
  UUID, VARCHAR, UUID, UUID, TEXT, TEXT, TEXT, TEXT, NUMERIC, INT, NUMERIC, NUMERIC,
  VARCHAR, VARCHAR, UUID, VARCHAR, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, UUID, TEXT, BIGINT, BIGINT
);

DROP FUNCTION IF EXISTS public.create_corporate_ride_atomic(UUID, TEXT, TEXT, TEXT, TEXT);

DROP VIEW IF EXISTS public.corporate_tickets_requester_v;

DROP TRIGGER IF EXISTS trg_protect_and_sync_customer_company_fields ON public.customers;
DROP FUNCTION IF EXISTS public.protect_and_sync_customer_company_fields();

-- Restore prior policies from 20261202000002 / 20261003000001 / 20260913000000
DROP POLICY IF EXISTS customers_select_policy ON public.customers;
CREATE POLICY customers_select_policy ON public.customers
  FOR SELECT USING (
    public.is_active_account()
    AND (
      public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')
      OR user_id = auth.uid()
    )
  );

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

GRANT SELECT ON public.corporate_tickets TO authenticated;
DROP POLICY IF EXISTS corporate_tickets_select_policy ON public.corporate_tickets;
CREATE POLICY corporate_tickets_select_policy ON public.corporate_tickets
  FOR SELECT USING (
    public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'OPERATOR')
    OR driver_id IN (SELECT id FROM public.drivers WHERE profile_id = auth.uid())
  );

DROP POLICY IF EXISTS company_settlements_client_select_policy ON public.company_settlements;
CREATE POLICY company_settlements_client_select_policy ON public.company_settlements
  FOR SELECT USING (
    company_id IN (
      SELECT cu.company_id FROM public.company_users cu WHERE cu.profile_id = auth.uid()
    )
  );

COMMIT;
