-- ==============================================================================
-- SCRIPT DE ROLLBACK TRANSACCIONAL EJECUTABLE:
-- apps/jat-app/supabase/migrations/rollback/20261029000001_harden_rides_rls_security_rollback.sql
-- PROPÓSITO: Reversión total, segura y atómica de la migración 20261029000001.
-- Restaura el estado previo exacto de políticas RLS, triggers, RPCs y privilegios de public.rides.
-- ==============================================================================

BEGIN;

-- 1. ELIMINAR LA RPC ATÓMICA DE SOBRECARGOS Y TRIGGERS/FUNCIONES RESIDUALES
DROP FUNCTION IF EXISTS public.request_ride_surcharge_atomic(UUID, NUMERIC, TEXT);
DROP TRIGGER IF EXISTS trg_driver_surcharge_integrity ON public.rides;
DROP FUNCTION IF EXISTS public.trg_enforce_driver_update_integrity();

-- 2. RESTAURAR LA POLÍTICA SELECT PREVIA
-- Alineada con el estado real empírico capturado en Supabase Cloud Staging (2026-10-29),
-- correspondiente a 20260907000001_rbac_and_customers.sql:514-521.
DROP POLICY IF EXISTS rides_select_policy ON public.rides;
CREATE POLICY rides_select_policy ON public.rides
  FOR SELECT USING (
    public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')
    OR (status = 'pending' AND public.get_user_role() = 'DRIVER')
    OR driver_id IN (SELECT id FROM public.drivers WHERE profile_id = auth.uid())
    OR created_by = auth.uid()
    OR customer_id IN (SELECT id FROM public.customers WHERE user_id = auth.uid())
  );

-- 3. RESTAURAR LA POLÍTICA INSERT PREVIA (de 20260907000001_rbac_and_customers.sql:523-535)
DROP POLICY IF EXISTS rides_insert_policy ON public.rides;
CREATE POLICY rides_insert_policy ON public.rides
  FOR INSERT WITH CHECK (
    public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')
    OR (
      public.get_user_role() = 'CLIENT_USER'
      AND (created_by IS NULL OR created_by = auth.uid())
      AND status = 'pending'
      AND driver_id IS NULL
      AND wait_time_minutes = 0
      AND wait_time_cost = 0.00
    )
  );

-- 4. RESTAURAR LA POLÍTICA UPDATE PREVIA (de 20260907000001_rbac_and_customers.sql:537-547)
DROP POLICY IF EXISTS rides_update_policy ON public.rides;
CREATE POLICY rides_update_policy ON public.rides
  FOR UPDATE USING (
    public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')
    OR driver_id IN (SELECT id FROM public.drivers WHERE profile_id = auth.uid())
    OR (created_by = auth.uid() AND status = 'pending')
  ) WITH CHECK (
    public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')
    OR driver_id IN (SELECT id FROM public.drivers WHERE profile_id = auth.uid())
    OR (created_by = auth.uid() AND status IN ('pending', 'cancelled'))
  );

-- 5. RESTAURAR LA POLÍTICA DELETE PREVIA (de 20260907000001_rbac_and_customers.sql:549-553)
DROP POLICY IF EXISTS rides_delete_policy ON public.rides;
CREATE POLICY rides_delete_policy ON public.rides
  FOR DELETE USING (
    public.get_user_role() IN ('SUPERADMIN', 'ADMIN')
  );

-- 6. RESTAURAR PRIVILEGIOS PREVIOS EN public.rides (ESTADO FORENSE ORIGINAL DE STAGING)
REVOKE ALL ON TABLE public.rides FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE public.rides TO authenticated;
GRANT TRUNCATE, REFERENCES, TRIGGER ON TABLE public.rides TO anon;
GRANT ALL ON TABLE public.rides TO service_role;

COMMIT;
