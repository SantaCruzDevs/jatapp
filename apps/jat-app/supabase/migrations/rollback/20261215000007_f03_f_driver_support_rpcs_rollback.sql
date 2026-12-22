-- ==============================================================================
-- ROLLBACK: 20261215000007_f03_f_driver_support_rpcs_rollback.sql
-- PURPOSE (FASE 03 - BLOQUE F):
--   Eliminar exclusivamente las dos RPC nuevas (check_ride_ticket_eligible y
--   get_driver_cash_summary) sin afectar datos, políticas ni funciones existentes.
-- ==============================================================================

BEGIN;

DROP FUNCTION IF EXISTS public.get_driver_cash_summary(TEXT, BOOLEAN);
DROP FUNCTION IF EXISTS public.check_ride_ticket_eligible(UUID);

COMMIT;
