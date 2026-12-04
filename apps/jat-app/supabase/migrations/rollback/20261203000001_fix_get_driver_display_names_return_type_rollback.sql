-- ==============================================================================
-- ROLLBACK: 20261203000001_fix_get_driver_display_names_return_type_rollback.sql
-- PURPOSE:
--   Restaura la definición previa de public.get_driver_display_names(TEXT)
--   tal como fue definida en 20261202000001_rbac_users_lifecycle_hardening.sql.
-- ==============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.get_driver_display_names(p_search TEXT DEFAULT NULL)
RETURNS TABLE (
  driver_id UUID,
  movil_number INT,
  full_name TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_role VARCHAR;
  v_term TEXT;
BEGIN
  v_role := public.get_user_role();
  IF v_role IS NULL OR v_role NOT IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR') THEN
    RAISE EXCEPTION 'Permiso denegado para consultar nombres de motoqueros.'
      USING ERRCODE = '42501';
  END IF;

  v_term := NULLIF(btrim(COALESCE(p_search, '')), '');

  RETURN QUERY
  SELECT
    d.id AS driver_id,
    d.movil_number,
    p.full_name
  FROM public.drivers d
  JOIN public.profiles p ON p.id = d.profile_id
  WHERE v_term IS NULL OR p.full_name ILIKE ('%' || v_term || '%')
  ORDER BY d.movil_number ASC;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_driver_display_names(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_driver_display_names(TEXT) TO authenticated, service_role, postgres;

COMMIT;
