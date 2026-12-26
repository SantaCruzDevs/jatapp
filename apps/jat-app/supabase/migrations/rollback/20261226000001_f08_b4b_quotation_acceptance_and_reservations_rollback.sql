-- ==============================================================================
-- Rollback: 20261226000001_f08_b4b_quotation_acceptance_and_reservations_rollback.sql
-- ==============================================================================

BEGIN;

DROP FUNCTION IF EXISTS public.get_corporate_active_rides_sync();
DROP FUNCTION IF EXISTS public.get_corporate_favorite_drivers_availability(UUID);
DROP FUNCTION IF EXISTS public.release_driver_quote_reservation_atomic(UUID, TEXT);
DROP FUNCTION IF EXISTS public.respond_corporate_ride_quote_atomic(UUID, UUID, VARCHAR, TEXT);
DROP FUNCTION IF EXISTS public.quote_ride_fare_atomic(UUID, NUMERIC, INT, VARCHAR, JSONB);

DROP TRIGGER IF EXISTS trg_protect_ride_quote_integrity ON public.rides;
DROP FUNCTION IF EXISTS public.protect_ride_quote_integrity();

DROP INDEX IF EXISTS public.idx_rides_corp_active_sync;

ALTER TABLE public.rides
    DROP CONSTRAINT IF EXISTS fk_rides_active_quote_same_ride;

ALTER TABLE public.rides
    DROP COLUMN IF EXISTS active_quote_id;

ALTER TABLE public.rides
    DROP CONSTRAINT IF EXISTS rides_fare_status_check;

ALTER TABLE public.rides
    ADD CONSTRAINT rides_fare_status_check
    CHECK (fare_status IN ('confirmed', 'pending_confirmation'));

DROP TABLE IF EXISTS public.driver_quote_reservations;
DROP TABLE IF EXISTS public.ride_quotes;

-- Restaurar privilegios anteriores de public.rides (20261029000001)
REVOKE ALL ON TABLE public.rides FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.rides TO authenticated;
GRANT ALL ON TABLE public.rides TO service_role;

COMMIT;
