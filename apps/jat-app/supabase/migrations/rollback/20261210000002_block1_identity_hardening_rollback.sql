-- =============================================================================
-- Rollback for BLOQUE 1: Identity & Authorization Hardening (20261210000002)
-- =============================================================================

BEGIN;

DROP FUNCTION IF EXISTS public.set_driver_availability_atomic(TEXT);

DROP POLICY IF EXISTS drivers_update_policy ON public.drivers;
CREATE POLICY drivers_update_policy ON public.drivers
  FOR UPDATE USING (
    public.is_active_account()
    AND (
      public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')
      OR profile_id = auth.uid()
    )
  ) WITH CHECK (
    public.is_active_account()
    AND (
      public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')
      OR profile_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS rides_select_policy ON public.rides;
CREATE POLICY rides_select_policy ON public.rides
  FOR SELECT USING (
    public.is_active_account()
    AND (
      public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')
      OR (status = 'pending' AND public.get_user_role() = 'DRIVER')
      OR driver_id IN (
        SELECT d.id FROM public.drivers d WHERE d.profile_id = auth.uid()
      )
      OR (
        public.get_user_role() = 'CLIENT_USER'
        AND EXISTS (
          SELECT 1
          FROM public.company_users cu
          WHERE cu.profile_id = auth.uid()
            AND cu.is_active = TRUE
            AND rides.root_company_id_snapshot = cu.root_company_id
            AND (
              cu.corporate_role = 'PRIMARY_ADMIN'
              OR (cu.corporate_role = 'REQUESTER' AND rides.customer_id = cu.customer_id)
            )
        )
      )
    )
  );

-- Restaurar accept_company_invitation_atomic() exactamente a su versión 20261210000001
CREATE OR REPLACE FUNCTION public.accept_company_invitation_atomic(
  p_raw_token TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_user_id UUID;
  v_user_email TEXT;
  v_profile_name TEXT;
  v_profile_phone TEXT;
  v_user_name TEXT;
  v_user_phone TEXT;
  v_token_hash TEXT;
  v_inv RECORD;
  v_branch RECORD;
  v_primary_branch_id UUID;
  v_customer_id UUID;
  v_company_user_id UUID;
  v_email_prefix TEXT;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL OR public.is_active_account() IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;

  IF p_raw_token IS NULL OR btrim(p_raw_token) = '' THEN
    RAISE EXCEPTION 'INVALID_INVITATION_TOKEN' USING ERRCODE = '22023';
  END IF;

  SELECT lower(btrim(u.email)), p.full_name, p.phone
  INTO v_user_email, v_profile_name, v_profile_phone
  FROM auth.users u
  LEFT JOIN public.profiles p ON p.id = u.id
  WHERE u.id = v_user_id;

  IF v_user_email IS NULL OR v_user_email = '' THEN
    RAISE EXCEPTION 'USER_EMAIL_NOT_FOUND' USING ERRCODE = '42501';
  END IF;

  v_token_hash := encode(extensions.digest(convert_to(btrim(p_raw_token), 'UTF8'), 'sha256'), 'hex');

  SELECT *
  INTO v_inv
  FROM public.company_invitations
  WHERE token_hash = v_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVITATION_NOT_FOUND' USING ERRCODE = 'P0404';
  END IF;

  IF v_inv.status = 'REVOKED' THEN
    RAISE EXCEPTION 'INVITATION_REVOKED' USING ERRCODE = '22023';
  END IF;

  IF v_inv.status = 'ACCEPTED' THEN
    RAISE EXCEPTION 'INVITATION_ALREADY_ACCEPTED' USING ERRCODE = '22023';
  END IF;

  IF v_inv.status = 'EXPIRED' OR v_inv.expires_at <= pg_catalog.clock_timestamp() THEN
    IF v_inv.status = 'PENDING' THEN
      UPDATE public.company_invitations
      SET status = 'EXPIRED'
      WHERE id = v_inv.id;
    END IF;
    RAISE EXCEPTION 'INVITATION_EXPIRED' USING ERRCODE = '22023';
  END IF;

  IF lower(btrim(v_inv.invited_email)) <> v_user_email THEN
    RAISE EXCEPTION 'INVITATION_EMAIL_MISMATCH' USING ERRCODE = '42501';
  END IF;

  v_email_prefix := split_part(v_user_email, '@', 1);
  IF NULLIF(btrim(COALESCE(v_profile_name, '')), '') IS NULL
     OR btrim(v_profile_name) = v_email_prefix THEN
    v_user_name := COALESCE(NULLIF(btrim(v_inv.invited_full_name), ''), v_email_prefix);
  ELSE
    v_user_name := v_profile_name;
  END IF;

  IF NULLIF(btrim(COALESCE(v_profile_phone, '')), '') IS NULL
     OR btrim(v_profile_phone) = '00000000' THEN
    v_user_phone := COALESCE(NULLIF(btrim(v_inv.invited_phone), ''), '00000000');
  ELSE
    v_user_phone := v_profile_phone;
  END IF;

  PERFORM pg_advisory_xact_lock(2026112501);

  SELECT cib.branch_company_id
  INTO v_primary_branch_id
  FROM public.company_invitation_branches cib
  WHERE cib.invitation_id = v_inv.id
  ORDER BY cib.id ASC
  LIMIT 1;

  v_primary_branch_id := COALESCE(v_primary_branch_id, v_inv.root_company_id);

  FOR v_branch IN
    SELECT cib.branch_company_id, c.parent_company_id, c.status
    FROM public.company_invitation_branches cib
    JOIN public.companies c ON c.id = cib.branch_company_id
    WHERE cib.invitation_id = v_inv.id
    FOR SHARE OF c
  LOOP
    IF v_branch.status IS DISTINCT FROM 'active' THEN
      RAISE EXCEPTION 'INVITED_BRANCH_INACTIVE' USING ERRCODE = '22023';
    END IF;
    IF v_branch.branch_company_id <> v_inv.root_company_id
       AND v_branch.parent_company_id IS DISTINCT FROM v_inv.root_company_id THEN
      RAISE EXCEPTION 'INVITED_BRANCH_HIERARCHY_INVALID' USING ERRCODE = '22023';
    END IF;
  END LOOP;

  UPDATE public.profiles
  SET role = CASE
        WHEN role NOT IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR', 'CLIENT_USER') THEN 'CLIENT_USER'
        ELSE role
      END,
      full_name = CASE
        WHEN (NULLIF(btrim(COALESCE(full_name, '')), '') IS NULL OR btrim(full_name) = v_email_prefix)
             AND NULLIF(btrim(v_inv.invited_full_name), '') IS NOT NULL
        THEN btrim(v_inv.invited_full_name)
        ELSE full_name
      END,
      phone = CASE
        WHEN (NULLIF(btrim(COALESCE(phone, '')), '') IS NULL OR btrim(phone) = '00000000')
             AND NULLIF(btrim(v_inv.invited_phone), '') IS NOT NULL
        THEN btrim(v_inv.invited_phone)
        ELSE phone
      END
  WHERE id = v_user_id;

  SELECT id INTO v_customer_id
  FROM public.customers
  WHERE user_id = v_user_id
    AND root_company_id = v_inv.root_company_id
  LIMIT 1;

  IF v_customer_id IS NULL THEN
    INSERT INTO public.customers (
      full_name,
      phone,
      email,
      company_id,
      root_company_id,
      user_id,
      is_active
    ) VALUES (
      v_user_name,
      v_user_phone,
      v_user_email,
      v_primary_branch_id,
      v_inv.root_company_id,
      v_user_id,
      TRUE
    )
    RETURNING id INTO v_customer_id;
  END IF;

  SELECT id INTO v_company_user_id
  FROM public.company_users
  WHERE profile_id = v_user_id
  LIMIT 1;

  IF v_company_user_id IS NULL THEN
    INSERT INTO public.company_users (
      company_id,
      profile_id,
      root_company_id,
      corporate_role,
      customer_id,
      is_active
    ) VALUES (
      v_primary_branch_id,
      v_user_id,
      v_inv.root_company_id,
      v_inv.corporate_role,
      v_customer_id,
      TRUE
    )
    RETURNING id INTO v_company_user_id;
  ELSE
    UPDATE public.company_users
    SET company_id = v_primary_branch_id,
        root_company_id = v_inv.root_company_id,
        corporate_role = v_inv.corporate_role,
        customer_id = v_customer_id,
        is_active = TRUE
    WHERE id = v_company_user_id;
  END IF;

  FOR v_branch IN
    SELECT cib.branch_company_id
    FROM public.company_invitation_branches cib
    WHERE cib.invitation_id = v_inv.id
  LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM public.company_user_branches cub
      WHERE cub.company_user_id = v_company_user_id
        AND cub.branch_company_id = v_branch.branch_company_id
        AND cub.status = 'ACTIVE'
    ) THEN
      INSERT INTO public.company_user_branches (
        company_user_id,
        branch_company_id,
        status,
        granted_by
      ) VALUES (
        v_company_user_id,
        v_branch.branch_company_id,
        'ACTIVE',
        v_inv.invited_by
      );
    END IF;
  END LOOP;

  UPDATE public.company_invitations
  SET status = 'ACCEPTED',
      auth_provisioning_state = 'COMPLETED',
      accepted_by = v_user_id,
      accepted_at = pg_catalog.clock_timestamp()
  WHERE id = v_inv.id;

  RETURN jsonb_build_object(
    'success', true,
    'company_user_id', v_company_user_id,
    'customer_id', v_customer_id,
    'root_company_id', v_inv.root_company_id,
    'corporate_role', v_inv.corporate_role
  );
END;
$$;

REVOKE ALL ON FUNCTION public.accept_company_invitation_atomic(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accept_company_invitation_atomic(TEXT) TO authenticated;

COMMIT;
