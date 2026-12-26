-- ==============================================================================
-- Rollback: 20261226000002_f08_b4b_fix_create_corporate_ride_rpc_rollback.sql
-- Propósito: Restaurar 1:1 la firma de 5 argumentos de create_corporate_ride_atomic
--            (20261209000002) sin eliminar tablas ni datos de Bloque 4B.
-- ==============================================================================

BEGIN;

DROP FUNCTION IF EXISTS public.create_corporate_ride_atomic(UUID, TEXT, TEXT, TEXT, TEXT, UUID, VARCHAR, TEXT);

CREATE OR REPLACE FUNCTION public.create_corporate_ride_atomic(
  p_company_id UUID,
  p_pickup_address TEXT,
  p_destination_address TEXT,
  p_observations TEXT DEFAULT NULL,
  p_cargo_description TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_user_id UUID;
  v_membership RECORD;
  v_root_company_id UUID;
  v_company_name TEXT;
  v_ride_id UUID := gen_random_uuid();
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL OR public.is_active_account() IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(c.parent_company_id, c.id), c.business_name
  INTO v_root_company_id, v_company_name
  FROM public.companies c
  WHERE c.id = p_company_id AND c.status = 'active';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'COMPANY_NOT_FOUND_OR_INACTIVE' USING ERRCODE = 'P0404';
  END IF;

  SELECT cu.id, cu.corporate_role, cu.root_company_id, cu.customer_id
  INTO v_membership
  FROM public.company_users cu
  WHERE cu.profile_id = v_user_id AND cu.is_active = TRUE;

  IF NOT FOUND OR v_membership.root_company_id <> v_root_company_id THEN
    RAISE EXCEPTION 'CORPORATE_MEMBERSHIP_UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;

  IF v_membership.corporate_role = 'LEGACY_SHARED' THEN
    RAISE EXCEPTION 'LEGACY_SHARED_PORTAL_ACCESS_DENIED' USING ERRCODE = '42501';
  END IF;

  IF v_membership.corporate_role = 'REQUESTER' AND p_company_id <> v_root_company_id THEN
    PERFORM 1 FROM public.company_user_branches cub
    WHERE cub.company_user_id = v_membership.id
      AND cub.branch_company_id = p_company_id
      AND cub.status = 'ACTIVE';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'BRANCH_ACCESS_DENIED' USING ERRCODE = '42501';
    END IF;
  END IF;

  INSERT INTO public.rides (
    id, ride_code, company_id, root_company_id_snapshot, customer_id,
    requester_company, requester_person, pickup_address, destination_address,
    observations, cargo_description, status, created_by
  ) VALUES (
    v_ride_id,
    'CORP-' || substr(v_ride_id::text, 1, 8),
    p_company_id,
    v_root_company_id,
    v_membership.customer_id,
    COALESCE(v_company_name, 'Corporativo'),
    'Corporate',
    p_pickup_address,
    p_destination_address,
    p_observations,
    p_cargo_description,
    'pending',
    v_user_id
  );

  RETURN v_ride_id;
END;
$$;

ALTER FUNCTION public.create_corporate_ride_atomic(UUID, TEXT, TEXT, TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.create_corporate_ride_atomic(UUID, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_corporate_ride_atomic(UUID, TEXT, TEXT, TEXT, TEXT) TO authenticated;

COMMIT;
