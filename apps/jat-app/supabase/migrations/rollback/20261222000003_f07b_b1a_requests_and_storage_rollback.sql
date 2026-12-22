-- =============================================================================
-- ROLLBACK — FASE 07B BLOQUE 1 (SUBBLOQUE 1A)
-- =============================================================================

BEGIN;

DROP POLICY IF EXISTS "Service role full access to driver onboarding docs" ON storage.objects;
DELETE FROM storage.buckets WHERE id = 'driver-onboarding-docs';

DROP TRIGGER IF EXISTS trg_drr_protect_immutability ON public.driver_registration_requests;
DROP FUNCTION IF EXISTS public.protect_driver_request_immutability();
DROP TRIGGER IF EXISTS trg_drr_updated_at ON public.driver_registration_requests;

DROP TABLE IF EXISTS public.driver_registration_requests;

ALTER TABLE public.user_lifecycle_audit_log
  DROP CONSTRAINT IF EXISTS user_lifecycle_audit_log_action_check;

ALTER TABLE public.user_lifecycle_audit_log
  ADD CONSTRAINT user_lifecycle_audit_log_action_check
  CHECK (
    action = ANY (
      ARRAY[
        'CREATED'::text,
        'PASSWORD_RESET'::text,
        'DEACTIVATED'::text,
        'REACTIVATED'::text,
        'ROLE_CHANGED'::text,
        'PROFILE_UPDATED'::text
      ]
    )
  );

COMMIT;
