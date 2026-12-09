-- =============================================================================
-- Rollback for BLOCK 4A-5: Corporate Portal Hardening
-- =============================================================================

BEGIN;

DROP FUNCTION IF EXISTS public.get_company_users_and_invitations_atomic();

COMMIT;
