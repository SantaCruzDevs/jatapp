-- =============================================================================
-- BLOCK 4A-3: Corporate Invitations Lifecycle (D-037, D-046..D-050, H-35)
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. RLS Policies for company_invitations & company_invitation_branches
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS company_invitations_select_policy ON public.company_invitations;
CREATE POLICY company_invitations_select_policy ON public.company_invitations
  FOR SELECT TO authenticated
  USING (
    public.is_active_account()
    AND (
      public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')
      OR (
        public.get_user_role() = 'CLIENT_USER'
        AND EXISTS (
          SELECT 1
          FROM public.company_users cu
          WHERE cu.profile_id = auth.uid()
            AND cu.is_active = TRUE
            AND cu.corporate_role = 'PRIMARY_ADMIN'
            AND cu.root_company_id = company_invitations.root_company_id
        )
      )
    )
  );

DROP POLICY IF EXISTS company_invitation_branches_select_policy ON public.company_invitation_branches;
CREATE POLICY company_invitation_branches_select_policy ON public.company_invitation_branches
  FOR SELECT TO authenticated
  USING (
    public.is_active_account()
    AND EXISTS (
      SELECT 1
      FROM public.company_invitations ci
      WHERE ci.id = company_invitation_branches.invitation_id
        AND (
          public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')
          OR EXISTS (
            SELECT 1
            FROM public.company_users cu
            WHERE cu.profile_id = auth.uid()
              AND cu.is_active = TRUE
              AND cu.corporate_role = 'PRIMARY_ADMIN'
              AND cu.root_company_id = ci.root_company_id
          )
        )
    )
  );

-- -----------------------------------------------------------------------------
-- 2. create_company_invitation_atomic() (D-037: 72h TTL, SHA-256 hash, reissue revokes prior)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_company_invitation_atomic(
  p_invited_email TEXT,
  p_corporate_role TEXT,
  p_branch_ids UUID[] DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_actor_id UUID;
  v_actor_role TEXT;
  v_membership RECORD;
  v_clean_email TEXT;
  v_raw_token TEXT;
  v_token_hash TEXT;
  v_expires_at TIMESTAMPTZ;
  v_invitation_id UUID;
  v_branch_id UUID;
  v_branch_ids UUID[];
BEGIN
  v_actor_id := auth.uid();
  IF v_actor_id IS NULL OR public.is_active_account() IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;

  v_actor_role := public.get_user_role();
  IF v_actor_role <> 'CLIENT_USER' THEN
    RAISE EXCEPTION 'CORPORATE_ADMIN_REQUIRED' USING ERRCODE = '42501';
  END IF;

  SELECT cu.id, cu.root_company_id, cu.corporate_role
  INTO v_membership
  FROM public.company_users cu
  WHERE cu.profile_id = v_actor_id
    AND cu.is_active = TRUE;

  IF NOT FOUND OR v_membership.corporate_role <> 'PRIMARY_ADMIN' THEN
    RAISE EXCEPTION 'PRIMARY_ADMIN_REQUIRED' USING ERRCODE = '42501';
  END IF;

  v_clean_email := lower(btrim(COALESCE(p_invited_email, '')));
  IF v_clean_email = '' OR position('@' IN v_clean_email) < 2 THEN
    RAISE EXCEPTION 'INVALID_INVITED_EMAIL' USING ERRCODE = '22023';
  END IF;

  IF p_corporate_role NOT IN ('PRIMARY_ADMIN', 'REQUESTER') THEN
    RAISE EXCEPTION 'INVALID_CORPORATE_ROLE' USING ERRCODE = '22023';
  END IF;

  -- Expire stale pending invitations for this email/company & revoke active pending (D-037 reissue)
  UPDATE public.company_invitations
  SET status = CASE WHEN expires_at <= pg_catalog.clock_timestamp() THEN 'EXPIRED' ELSE 'REVOKED' END
  WHERE root_company_id = v_membership.root_company_id
    AND lower(btrim(invited_email)) = v_clean_email
    AND status = 'PENDING';

  v_raw_token := encode(extensions.gen_random_bytes(32), 'hex');
  v_token_hash := encode(extensions.digest(convert_to(v_raw_token, 'UTF8'), 'sha256'), 'hex');
  v_expires_at := pg_catalog.clock_timestamp() + interval '72 hours';

  INSERT INTO public.company_invitations (
    root_company_id,
    invited_email,
    corporate_role,
    token_hash,
    expires_at,
    status,
    auth_provisioning_state,
    invited_by
  ) VALUES (
    v_membership.root_company_id,
    v_clean_email,
    p_corporate_role,
    v_token_hash,
    v_expires_at,
    'PENDING',
    'NOT_STARTED',
    v_actor_id
  )
  RETURNING id INTO v_invitation_id;

  -- Only store real branch assignments (<> root_company_id); direct matrix operation requires no branch row
  IF p_branch_ids IS NOT NULL AND array_length(p_branch_ids, 1) > 0 THEN
    v_branch_ids := p_branch_ids;
  ELSE
    v_branch_ids := ARRAY[]::UUID[];
  END IF;

  FOREACH v_branch_id IN ARRAY v_branch_ids LOOP
    IF v_branch_id <> v_membership.root_company_id THEN
      INSERT INTO public.company_invitation_branches (invitation_id, branch_company_id)
      VALUES (v_invitation_id, v_branch_id)
      ON CONFLICT (invitation_id, branch_company_id) DO NOTHING;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'invitation_id', v_invitation_id,
    'root_company_id', v_membership.root_company_id,
    'invited_email', v_clean_email,
    'corporate_role', p_corporate_role,
    'status', 'PENDING',
    'expires_at', v_expires_at,
    'raw_token', v_raw_token
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_company_invitation_atomic(TEXT, TEXT, UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_company_invitation_atomic(TEXT, TEXT, UUID[]) TO authenticated;

-- -----------------------------------------------------------------------------
-- 3. revoke_company_invitation_atomic()
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.revoke_company_invitation_atomic(
  p_invitation_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_actor_id UUID;
  v_membership RECORD;
  v_inv RECORD;
BEGIN
  v_actor_id := auth.uid();
  IF v_actor_id IS NULL OR public.is_active_account() IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;

  SELECT cu.root_company_id, cu.corporate_role
  INTO v_membership
  FROM public.company_users cu
  WHERE cu.profile_id = v_actor_id
    AND cu.is_active = TRUE;

  IF NOT FOUND OR v_membership.corporate_role <> 'PRIMARY_ADMIN' THEN
    RAISE EXCEPTION 'PRIMARY_ADMIN_REQUIRED' USING ERRCODE = '42501';
  END IF;

  SELECT *
  INTO v_inv
  FROM public.company_invitations
  WHERE id = p_invitation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVITATION_NOT_FOUND' USING ERRCODE = 'P0404';
  END IF;

  IF v_inv.root_company_id <> v_membership.root_company_id THEN
    RAISE EXCEPTION 'CROSS_COMPANY_FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  IF v_inv.status <> 'PENDING' THEN
    RAISE EXCEPTION 'INVITATION_NOT_PENDING:%', v_inv.status USING ERRCODE = '22023';
  END IF;

  UPDATE public.company_invitations
  SET status = 'REVOKED'
  WHERE id = p_invitation_id;

  RETURN jsonb_build_object(
    'invitation_id', p_invitation_id,
    'status', 'REVOKED'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_company_invitation_atomic(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revoke_company_invitation_atomic(UUID) TO authenticated;

-- -----------------------------------------------------------------------------
-- 4. accept_company_invitation_atomic() (single-use, anti-replay, concurrency-safe)
-- -----------------------------------------------------------------------------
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
  v_user_name TEXT;
  v_user_phone TEXT;
  v_token_hash TEXT;
  v_inv RECORD;
  v_branch RECORD;
  v_primary_branch_id UUID;
  v_customer_id UUID;
  v_company_user_id UUID;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL OR public.is_active_account() IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;

  IF p_raw_token IS NULL OR btrim(p_raw_token) = '' THEN
    RAISE EXCEPTION 'INVALID_INVITATION_TOKEN' USING ERRCODE = '22023';
  END IF;

  SELECT lower(btrim(u.email)), COALESCE(p.full_name, split_part(u.email, '@', 1)), COALESCE(p.phone, '00000000')
  INTO v_user_email, v_user_name, v_user_phone
  FROM auth.users u
  LEFT JOIN public.profiles p ON p.id = u.id
  WHERE u.id = v_user_id;

  IF v_user_email IS NULL OR v_user_email = '' THEN
    RAISE EXCEPTION 'USER_EMAIL_NOT_FOUND' USING ERRCODE = '42501';
  END IF;

  v_token_hash := encode(extensions.digest(convert_to(btrim(p_raw_token), 'UTF8'), 'sha256'), 'hex');

  -- Lock invitation row exclusively to prevent concurrent acceptance or replay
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

  -- Hierarchy lock protocol (BLOCK 4A-1 / 2026112501)
  PERFORM pg_advisory_xact_lock(2026112501);

  -- Re-validate all invited branches under lock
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

  -- Ensure profile role is CLIENT_USER if not already internal staff
  UPDATE public.profiles
  SET role = 'CLIENT_USER'
  WHERE id = v_user_id
    AND role NOT IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR', 'CLIENT_USER');

  -- Upsert canonical customer record for (user_id, root_company_id)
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

  -- Upsert company_users membership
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

  -- Assign branches in company_user_branches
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

  -- Mark invitation as ACCEPTED (single use)
  UPDATE public.company_invitations
  SET status = 'ACCEPTED',
      auth_provisioning_state = 'COMPLETED',
      accepted_by = v_user_id,
      accepted_at = pg_catalog.clock_timestamp()
  WHERE id = v_inv.id;

  RETURN jsonb_build_object(
    'invitation_id', v_inv.id,
    'root_company_id', v_inv.root_company_id,
    'corporate_role', v_inv.corporate_role,
    'company_user_id', v_company_user_id,
    'customer_id', v_customer_id,
    'status', 'ACCEPTED'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.accept_company_invitation_atomic(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accept_company_invitation_atomic(TEXT) TO authenticated;

COMMIT;
