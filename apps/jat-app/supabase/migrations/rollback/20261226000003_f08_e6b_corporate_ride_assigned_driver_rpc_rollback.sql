-- Rollback de FASE 08 — ETAPA 6B (F08-E5-02): elimina exclusivamente
-- la RPC get_corporate_ride_assigned_driver(UUID).

REVOKE ALL ON FUNCTION public.get_corporate_ride_assigned_driver(UUID) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.get_corporate_ride_assigned_driver(UUID);
