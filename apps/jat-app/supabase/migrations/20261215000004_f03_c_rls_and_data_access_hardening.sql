-- ==============================================================================
-- MIGRATION: 20261215000004_f03_c_rls_and_data_access_hardening.sql
-- PURPOSE (FASE 03 - BLOQUE C / SEC-F02-04, SEC-F02-05, OBS-C-01):
--   1. public.ride_timeline:
--      - Revocar privilegios de PUBLIC y anon; conservar solo SELECT, INSERT en authenticated.
--      - Revocar UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER en authenticated.
--      - Eliminar políticas residuales UPDATE y DELETE.
--      - Restringir INSERT a Central activa (SUPERADMIN, ADMIN, SUPERVISOR, OPERATOR) con actor_id = auth.uid().
--      - Aislamiento SELECT vía rides (aprovecha rides_select_policy sin recursividad) + SUPERVISOR.
--   2. public.driver_settlement_items:
--      - Eliminar las 3 políticas residuales de escritura.
--      - Reafirmar mínimo privilegio (solo SELECT para authenticated; REVOKE PUBLIC, anon, write).
-- ==============================================================================

BEGIN;

-- ==============================================================================
-- 1. public.ride_timeline
-- ==============================================================================
REVOKE ALL ON TABLE public.ride_timeline FROM PUBLIC, anon;
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE public.ride_timeline FROM authenticated;
GRANT SELECT, INSERT ON TABLE public.ride_timeline TO authenticated;

DROP POLICY IF EXISTS ride_timeline_update_policy ON public.ride_timeline;
DROP POLICY IF EXISTS ride_timeline_delete_policy ON public.ride_timeline;
DROP POLICY IF EXISTS ride_timeline_insert_policy ON public.ride_timeline;
DROP POLICY IF EXISTS ride_timeline_select_policy ON public.ride_timeline;

CREATE POLICY ride_timeline_insert_policy
  ON public.ride_timeline
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_active_account()
    AND public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')
    AND actor_id = auth.uid()
  );

CREATE POLICY ride_timeline_select_policy
  ON public.ride_timeline
  FOR SELECT
  TO authenticated
  USING (
    public.is_active_account()
    AND (
      public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')
      OR EXISTS (
        SELECT 1
        FROM public.rides r
        WHERE r.id = ride_timeline.ride_id
      )
    )
  );

-- ==============================================================================
-- 2. public.driver_settlement_items
-- ==============================================================================
REVOKE ALL ON TABLE public.driver_settlement_items FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE public.driver_settlement_items FROM authenticated;
GRANT SELECT ON TABLE public.driver_settlement_items TO authenticated;

DROP POLICY IF EXISTS driver_settlement_items_insert_policy ON public.driver_settlement_items;
DROP POLICY IF EXISTS driver_settlement_items_update_policy ON public.driver_settlement_items;
DROP POLICY IF EXISTS driver_settlement_items_delete_policy ON public.driver_settlement_items;
DROP POLICY IF EXISTS driver_settlement_items_select_policy ON public.driver_settlement_items;

CREATE POLICY driver_settlement_items_select_policy
  ON public.driver_settlement_items
  FOR SELECT
  TO authenticated
  USING (
    public.is_active_account()
    AND (
      public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR')
      OR settlement_id IN (
        SELECT ds.id
        FROM public.driver_settlements ds
        WHERE ds.driver_id IN (
          SELECT d.id
          FROM public.drivers d
          WHERE d.profile_id = auth.uid()
        )
      )
    )
  );

COMMIT;
