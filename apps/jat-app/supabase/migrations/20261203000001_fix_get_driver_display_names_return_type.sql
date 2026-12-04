-- ==============================================================================
-- MIGRATION: 20261203000001_fix_get_driver_display_names_return_type.sql
-- PURPOSE:
--   Corrige DEF-QA-02: public.profiles.full_name es VARCHAR(255), mientras que
--   public.get_driver_display_names() declara `full_name TEXT` en RETURNS TABLE.
--   Sin cast explícito `::text`, PostgreSQL falla en tiempo de ejecución con
--   SQLSTATE 42804 ("structure of query does not match function result type").
--
-- REVERSIBILIDAD:
--   Ver rollback/20261203000001_fix_get_driver_display_names_return_type_rollback.sql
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
    p.full_name::text
  FROM public.drivers d
  JOIN public.profiles p ON p.id = d.profile_id
  WHERE v_term IS NULL OR p.full_name ILIKE ('%' || v_term || '%')
  ORDER BY d.movil_number ASC;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_driver_display_names(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_driver_display_names(TEXT) TO authenticated, service_role, postgres;

COMMIT;
