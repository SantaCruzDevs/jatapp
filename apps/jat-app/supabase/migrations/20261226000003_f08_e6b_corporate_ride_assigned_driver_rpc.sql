-- FASE 08 — ETAPA 6B (F08-E5-02): RPC SECURITY DEFINER mínima para consultar
-- el conductor asignado en el detalle de carrera corporativa, respetando D-039
-- y manteniendo cerradas las tablas public.drivers y public.profiles a CLIENT_USER.

CREATE OR REPLACE FUNCTION public.get_corporate_ride_assigned_driver(
    p_ride_id UUID
)
RETURNS TABLE (
    driver_id UUID,
    movil_number INT,
    full_name TEXT,
    vehicle_type TEXT,
    vehicle_plate TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_user_id UUID;
    v_membership RECORD;
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL OR public.is_active_account() IS DISTINCT FROM TRUE THEN
        RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
    END IF;

    IF UPPER(COALESCE(public.get_user_role(), '')) <> 'CLIENT_USER' THEN
        RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
    END IF;

    SELECT cu.id, cu.corporate_role, cu.root_company_id, cu.customer_id
    INTO v_membership
    FROM public.company_users cu
    WHERE cu.profile_id = v_user_id
      AND cu.is_active = TRUE;

    IF NOT FOUND OR v_membership.corporate_role NOT IN ('PRIMARY_ADMIN', 'REQUESTER') THEN
        RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
    END IF;

    IF p_ride_id IS NULL THEN
        RETURN;
    END IF;

    RETURN QUERY
    SELECT
        d.id AS driver_id,
        d.movil_number,
        COALESCE(NULLIF(BTRIM(p.full_name), ''), 'Motoquero asignado')::TEXT AS full_name,
        d.vehicle_type::TEXT,
        d.vehicle_plate::TEXT
    FROM public.rides r
    INNER JOIN public.drivers d ON d.id = r.driver_id
    LEFT JOIN public.profiles p ON p.id = d.profile_id
    WHERE r.id = p_ride_id
      AND r.root_company_id_snapshot = v_membership.root_company_id
      AND (
          v_membership.corporate_role = 'PRIMARY_ADMIN'
          OR (
              r.customer_id = v_membership.customer_id
              AND (
                  r.company_id = v_membership.root_company_id
                  OR EXISTS (
                      SELECT 1
                      FROM public.company_user_branches cub
                      WHERE cub.company_user_id = v_membership.id
                        AND cub.branch_company_id = r.company_id
                        AND cub.status = 'ACTIVE'
                  )
              )
          )
      );
END;
$$;

ALTER FUNCTION public.get_corporate_ride_assigned_driver(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_corporate_ride_assigned_driver(UUID) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.get_corporate_ride_assigned_driver(UUID) TO authenticated;
