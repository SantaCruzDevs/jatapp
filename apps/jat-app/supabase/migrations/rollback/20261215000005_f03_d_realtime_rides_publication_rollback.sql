-- ==============================================================================
-- ROLLBACK: 20261215000005_f03_d_realtime_rides_publication_rollback.sql
-- PURPOSE:
--   Retirar de forma idempotente public.rides de supabase_realtime para
--   restaurar el estado previo a FASE 03 - BLOQUE D.
-- ==============================================================================

BEGIN;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'rides'
  ) THEN
    ALTER PUBLICATION supabase_realtime DROP TABLE public.rides;
  END IF;
END $$;

COMMIT;
