-- =============================================================================
-- ROLLBACK — FASE 07B BLOQUE 1 (SUBBLOQUE 1B)
-- =============================================================================

BEGIN;

DROP FUNCTION IF EXISTS public.reject_driver_registration_request(UUID, TEXT);
DROP FUNCTION IF EXISTS public.approve_driver_registration_request(UUID, TEXT, TEXT, INTEGER);
DROP FUNCTION IF EXISTS public.submit_driver_registration_request(UUID);

-- Restaurar protect_profile_security_columns() a la versión de 20261222000002
CREATE OR REPLACE FUNCTION public.protect_profile_security_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_jwt_role TEXT;
BEGIN
  IF (
    NEW.must_change_password IS DISTINCT FROM OLD.must_change_password
    OR NEW.password_changed_at IS DISTINCT FROM OLD.password_changed_at
    OR NEW.is_active IS DISTINCT FROM OLD.is_active
    OR NEW.token_valid_after IS DISTINCT FROM OLD.token_valid_after
    OR NEW.deactivated_at IS DISTINCT FROM OLD.deactivated_at
    OR NEW.deactivated_by IS DISTINCT FROM OLD.deactivated_by
    OR NEW.deactivation_reason IS DISTINCT FROM OLD.deactivation_reason
    OR NEW.reactivated_at IS DISTINCT FROM OLD.reactivated_at
    OR NEW.reactivated_by IS DISTINCT FROM OLD.reactivated_by
  ) THEN
    v_jwt_role := COALESCE(auth.jwt() ->> 'role', '');

    IF v_jwt_role = 'service_role' THEN
      RETURN NEW;
    END IF;

    IF v_jwt_role = '' AND session_user IN ('postgres', 'supabase_admin') THEN
      RETURN NEW;
    END IF;

    IF NEW.is_active IS TRUE
       AND OLD.is_active IS FALSE
       AND OLD.deactivated_at IS NULL
       AND OLD.deactivation_reason IS NULL
       AND current_user IN ('postgres', 'supabase_admin')
       AND current_setting('jat.allow_invitation_activation', true) = '1'
       AND NEW.role = 'CLIENT_USER'
       AND NEW.must_change_password IS NOT DISTINCT FROM OLD.must_change_password
       AND NEW.password_changed_at IS NOT DISTINCT FROM OLD.password_changed_at
       AND NEW.token_valid_after IS NOT DISTINCT FROM OLD.token_valid_after
       AND NEW.deactivated_at IS NOT DISTINCT FROM OLD.deactivated_at
       AND NEW.deactivated_by IS NOT DISTINCT FROM OLD.deactivated_by
       AND NEW.deactivation_reason IS NOT DISTINCT FROM OLD.deactivation_reason
       AND NEW.reactivated_at IS NOT DISTINCT FROM OLD.reactivated_at
       AND NEW.reactivated_by IS NOT DISTINCT FROM OLD.reactivated_by
    THEN
      RETURN NEW;
    END IF;

    RAISE EXCEPTION 'Permiso denegado: Las columnas de seguridad y ciclo de vida en public.profiles son gestionadas exclusivamente por el backend autorizado.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

COMMIT;
