-- =============================================================================
-- Rollback for BLOCK 4E-1: Corporate Users Management
-- =============================================================================

BEGIN;

DROP FUNCTION IF EXISTS public.update_company_requester_atomic(UUID, TEXT, TEXT, UUID[], BOOLEAN, TEXT);
DROP FUNCTION IF EXISTS public.create_company_invitation_atomic(TEXT, TEXT, UUID[], TEXT, TEXT);

ALTER TABLE public.company_invitations
  DROP COLUMN IF EXISTS invited_phone,
  DROP COLUMN IF EXISTS invited_full_name;

COMMIT;
