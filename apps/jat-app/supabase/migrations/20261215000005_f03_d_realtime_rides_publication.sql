-- ==============================================================================
-- MIGRATION: 20261215000005_f03_d_realtime_rides_publication.sql
-- PURPOSE (FASE 03 - BLOQUE D / RT-F02-01):
--   Versionar de forma idempotente la inclusión exclusiva de public.rides en
--   la publicación supabase_realtime manteniendo REPLICA IDENTITY DEFAULT.
--   No publicar user_permissions, drivers ni ride_timeline.
-- ==============================================================================

BEGIN;

ALTER TABLE public.rides REPLICA IDENTITY DEFAULT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'rides'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.rides;
  END IF;
END $$;

COMMIT;
