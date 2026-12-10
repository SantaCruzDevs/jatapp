-- =============================================================================
-- Rollback for BLOCK 4B-1: Composite Indexes for Corporate Rides History
-- =============================================================================

BEGIN;

DROP INDEX IF EXISTS public.idx_rides_root_company_customer_created_at;
DROP INDEX IF EXISTS public.idx_rides_root_company_created_at;

COMMIT;
