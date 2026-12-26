-- ==============================================================================
-- Migración: 20261226000002_f08_b4b_fix_create_corporate_ride_rpc.sql
-- Propósito: Corregir create_corporate_ride_atomic para persistir de forma
--            autoritativa en PostgreSQL: fare_status, initial_fare, total_fare,
--            payment_method, fare_confirmed_by, fare_confirmed_at y
--            requester_person desde resolve_effective_corporate_fare.
-- ==============================================================================

BEGIN;

-- Eliminar firma previa de 5 argumentos sin CASCADE para evitar sobrecargas ambiguas
DROP FUNCTION IF EXISTS public.create_corporate_ride_atomic(UUID, TEXT, TEXT, TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.create_corporate_ride_atomic(
  p_company_id UUID,
  p_pickup_address TEXT,
  p_destination_address TEXT,
  p_observations TEXT DEFAULT NULL,
  p_cargo_description TEXT DEFAULT NULL,
  p_destination_id UUID DEFAULT NULL,
  p_payment_method VARCHAR(50) DEFAULT 'Efectivo',
  p_requester_person TEXT DEFAULT NULL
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
  v_requester_name TEXT;
  v_payment_method VARCHAR(50);
  v_today DATE;
  v_contract_res RECORD;
  v_fare_res RECORD;
  v_fare_status VARCHAR(30);
  v_initial_fare NUMERIC(10,2);
  v_total_fare NUMERIC(10,2);
  v_fare_confirmed_by UUID;
  v_fare_confirmed_at TIMESTAMPTZ;
  v_final_pickup TEXT;
  v_final_dest TEXT;
  v_ride_id UUID := gen_random_uuid();
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL OR auth.role() = 'service_role' THEN
    RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;

  IF public.is_active_account() IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;

  IF UPPER(COALESCE(public.get_user_role(), '')) <> 'CLIENT_USER' THEN
    RAISE EXCEPTION 'FORBIDDEN_ROLE' USING ERRCODE = '42501';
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

  IF v_membership.corporate_role NOT IN ('PRIMARY_ADMIN', 'REQUESTER') THEN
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

  -- Validar método de pago y elegibilidad contractual de Ticket
  v_payment_method := TRIM(COALESCE(p_payment_method, 'Efectivo'));
  IF v_payment_method NOT IN ('Efectivo', 'QR', 'Ticket') THEN
    RAISE EXCEPTION 'INVALID_PAYMENT_METHOD' USING ERRCODE = '22023';
  END IF;

  IF v_payment_method = 'Ticket' THEN
    v_today := (pg_catalog.clock_timestamp() AT TIME ZONE 'America/La_Paz')::DATE;
    SELECT ticket_allowed, block_reason
    INTO v_contract_res
    FROM public._resolve_effective_company_contract_internal(p_company_id, v_today, 0);

    IF COALESCE(v_contract_res.ticket_allowed, FALSE) IS NOT TRUE THEN
      RAISE EXCEPTION 'TICKET_NOT_ALLOWED: %', COALESCE(v_contract_res.block_reason, 'Contrato no habilitado para Ticket')
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Resolver tarifa contractual autoritativamente en PostgreSQL
  SELECT *
  INTO v_fare_res
  FROM public.resolve_effective_corporate_fare(
    p_company_id,
    p_pickup_address,
    p_destination_address,
    p_destination_id
  );

  IF COALESCE(v_fare_res.matched, FALSE) IS TRUE AND COALESCE(v_fare_res.base_fare, 0) > 0 THEN
    v_fare_status := 'confirmed';
    v_initial_fare := ROUND(v_fare_res.base_fare, 2);
    v_total_fare := ROUND(v_fare_res.base_fare, 2);
    v_fare_confirmed_by := v_user_id;
    v_fare_confirmed_at := pg_catalog.clock_timestamp();
    v_final_pickup := COALESCE(NULLIF(TRIM(v_fare_res.canonical_origin_address), ''), p_pickup_address);
    v_final_dest := COALESCE(NULLIF(TRIM(v_fare_res.canonical_destination_address), ''), p_destination_address);
  ELSE
    v_fare_status := 'pending_confirmation';
    v_initial_fare := 0.00;
    v_total_fare := 0.00;
    v_fare_confirmed_by := NULL;
    v_fare_confirmed_at := NULL;
    v_final_pickup := p_pickup_address;
    v_final_dest := p_destination_address;
  END IF;

  SELECT COALESCE(NULLIF(TRIM(p_requester_person), ''), NULLIF(TRIM(p.full_name), ''), 'Corporate')
  INTO v_requester_name
  FROM public.profiles p
  WHERE p.id = v_user_id;

  INSERT INTO public.rides (
    id,
    ride_code,
    company_id,
    root_company_id_snapshot,
    customer_id,
    requester_company,
    requester_person,
    pickup_address,
    destination_address,
    initial_fare,
    total_fare,
    fare_status,
    fare_confirmed_by,
    fare_confirmed_at,
    payment_method,
    observations,
    cargo_description,
    status,
    created_by
  ) VALUES (
    v_ride_id,
    'CORP-' || substr(v_ride_id::text, 1, 8),
    p_company_id,
    v_root_company_id,
    v_membership.customer_id,
    COALESCE(v_company_name, 'Corporativo'),
    COALESCE(v_requester_name, 'Corporate'),
    v_final_pickup,
    v_final_dest,
    v_initial_fare,
    v_total_fare,
    v_fare_status,
    v_fare_confirmed_by,
    v_fare_confirmed_at,
    v_payment_method,
    p_observations,
    p_cargo_description,
    'pending',
    v_user_id
  );

  RETURN v_ride_id;
END;
$$;

ALTER FUNCTION public.create_corporate_ride_atomic(UUID, TEXT, TEXT, TEXT, TEXT, UUID, VARCHAR, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.create_corporate_ride_atomic(UUID, TEXT, TEXT, TEXT, TEXT, UUID, VARCHAR, TEXT) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.create_corporate_ride_atomic(UUID, TEXT, TEXT, TEXT, TEXT, UUID, VARCHAR, TEXT) TO authenticated;

COMMIT;
