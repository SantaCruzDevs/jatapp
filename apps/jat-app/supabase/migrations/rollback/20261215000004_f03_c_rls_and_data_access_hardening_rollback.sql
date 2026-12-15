-- ==============================================================================
-- ROLLBACK: 20261215000004_f03_c_rls_and_data_access_hardening_rollback.sql
-- PURPOSE:
--   Restaurar exactamente las políticas RLS y privilegios de tabla anteriores
--   a FASE 03 - BLOQUE C en public.ride_timeline y public.driver_settlement_items.
-- ==============================================================================

BEGIN;

-- ==============================================================================
-- 1. public.ride_timeline (estado previo a BLOQUE C)
-- ==============================================================================
REVOKE ALL ON TABLE public.ride_timeline FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ride_timeline TO authenticated;

DROP POLICY IF EXISTS ride_timeline_insert_policy ON public.ride_timeline;
DROP POLICY IF EXISTS ride_timeline_select_policy ON public.ride_timeline;
DROP POLICY IF EXISTS ride_timeline_update_policy ON public.ride_timeline;
DROP POLICY IF EXISTS ride_timeline_delete_policy ON public.ride_timeline;

CREATE POLICY ride_timeline_select_policy
  ON public.ride_timeline
  FOR SELECT
  TO PUBLIC
  USING (
    public.is_active_account()
    AND (
      (public.get_user_role())::text = ANY ((ARRAY['SUPERADMIN'::character varying, 'ADMIN'::character varying, 'OPERATOR'::character varying])::text[])
      OR actor_id = auth.uid()
      OR ride_id IN (
        SELECT rides.id
        FROM public.rides
        WHERE rides.created_by = auth.uid()
           OR rides.driver_id IN (
             SELECT drivers.id
             FROM public.drivers
             WHERE drivers.profile_id = auth.uid()
           )
      )
    )
  );

CREATE POLICY ride_timeline_insert_policy
  ON public.ride_timeline
  FOR INSERT
  TO PUBLIC
  WITH CHECK (
    public.is_active_account()
    AND (actor_id IS NULL OR actor_id = auth.uid())
    AND (
      (public.get_user_role())::text = ANY ((ARRAY['SUPERADMIN'::character varying, 'ADMIN'::character varying, 'OPERATOR'::character varying])::text[])
      OR ride_id IN (
        SELECT rides.id
        FROM public.rides
        WHERE rides.created_by = auth.uid()
           OR rides.driver_id IN (
             SELECT drivers.id
             FROM public.drivers
             WHERE drivers.profile_id = auth.uid()
           )
      )
    )
  );

CREATE POLICY ride_timeline_update_policy
  ON public.ride_timeline
  FOR UPDATE
  TO PUBLIC
  USING ((public.get_user_role())::text = ANY (ARRAY[('SUPERADMIN'::character varying)::text, ('ADMIN'::character varying)::text]))
  WITH CHECK ((public.get_user_role())::text = ANY (ARRAY[('SUPERADMIN'::character varying)::text, ('ADMIN'::character varying)::text]));

CREATE POLICY ride_timeline_delete_policy
  ON public.ride_timeline
  FOR DELETE
  TO PUBLIC
  USING ((public.get_user_role())::text = ANY (ARRAY[('SUPERADMIN'::character varying)::text, ('ADMIN'::character varying)::text]));

-- ==============================================================================
-- 2. public.driver_settlement_items (estado previo a BLOQUE C)
-- ==============================================================================
REVOKE ALL ON TABLE public.driver_settlement_items FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE public.driver_settlement_items FROM authenticated;
GRANT SELECT ON TABLE public.driver_settlement_items TO authenticated;

DROP POLICY IF EXISTS driver_settlement_items_select_policy ON public.driver_settlement_items;
DROP POLICY IF EXISTS driver_settlement_items_insert_policy ON public.driver_settlement_items;
DROP POLICY IF EXISTS driver_settlement_items_update_policy ON public.driver_settlement_items;
DROP POLICY IF EXISTS driver_settlement_items_delete_policy ON public.driver_settlement_items;

CREATE POLICY driver_settlement_items_select_policy
  ON public.driver_settlement_items
  FOR SELECT
  TO PUBLIC
  USING (
    public.is_active_account()
    AND (
      (public.get_user_role())::text = ANY ((ARRAY['SUPERADMIN'::character varying, 'ADMIN'::character varying, 'SUPERVISOR'::character varying])::text[])
      OR settlement_id IN (
        SELECT driver_settlements.id
        FROM public.driver_settlements
        WHERE driver_settlements.driver_id IN (
          SELECT drivers.id
          FROM public.drivers
          WHERE drivers.profile_id = auth.uid()
        )
      )
    )
  );

CREATE POLICY driver_settlement_items_insert_policy
  ON public.driver_settlement_items
  FOR INSERT
  TO PUBLIC
  WITH CHECK ((public.get_user_role())::text = ANY (ARRAY[('SUPERADMIN'::character varying)::text, ('ADMIN'::character varying)::text, ('SUPERVISOR'::character varying)::text]));

CREATE POLICY driver_settlement_items_update_policy
  ON public.driver_settlement_items
  FOR UPDATE
  TO PUBLIC
  USING ((public.get_user_role())::text = ANY (ARRAY[('SUPERADMIN'::character varying)::text, ('ADMIN'::character varying)::text, ('SUPERVISOR'::character varying)::text]));

CREATE POLICY driver_settlement_items_delete_policy
  ON public.driver_settlement_items
  FOR DELETE
  TO PUBLIC
  USING ((public.get_user_role())::text = ANY (ARRAY[('SUPERADMIN'::character varying)::text, ('ADMIN'::character varying)::text]));

COMMIT;
