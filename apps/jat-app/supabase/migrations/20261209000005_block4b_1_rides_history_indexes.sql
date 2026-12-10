-- =============================================================================
-- BLOCK 4B-1: Composite Indexes for Corporate Rides History Date Filtering & Pagination
-- Purpose:
--   Support efficient server-side filtering and keyset/offset pagination on
--   public.rides by root_company_id_snapshot, customer_id, and created_at DESC.
-- =============================================================================

BEGIN;

CREATE INDEX IF NOT EXISTS idx_rides_root_company_created_at
  ON public.rides (root_company_id_snapshot, created_at DESC)
  WHERE root_company_id_snapshot IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_rides_root_company_customer_created_at
  ON public.rides (root_company_id_snapshot, customer_id, created_at DESC)
  WHERE root_company_id_snapshot IS NOT NULL;

COMMIT;
