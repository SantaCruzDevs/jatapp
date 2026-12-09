-- =============================================================================
-- ROLLBACK (Non-destructive) for BLOCK 4A-3: Corporate Invitations Lifecycle
-- =============================================================================

BEGIN;

DROP FUNCTION IF EXISTS public.accept_company_invitation_atomic(TEXT);
DROP FUNCTION IF EXISTS public.revoke_company_invitation_atomic(UUID);
DROP FUNCTION IF EXISTS public.create_company_invitation_atomic(TEXT, TEXT, UUID[]);

DROP POLICY IF EXISTS company_invitation_branches_select_policy ON public.company_invitation_branches;
DROP POLICY IF EXISTS company_invitations_select_policy ON public.company_invitations;

COMMIT;
