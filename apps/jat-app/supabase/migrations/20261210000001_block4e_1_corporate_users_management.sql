-- =============================================================================
-- MIGRATION: 20261210000001_block4e_1_corporate_users_management.sql
-- BLOCK 4E-1: Administración de Usuarios Corporativos
--   1. Amplía public.company_invitations con invited_full_name e invited_phone opcionales.
--   2. Amplía get_company_users_and_invitations_atomic() con teléfono, correo (solo lectura)
--      y sucursales activas por miembro (company_user_branches).
--   3. Amplía create_company_invitation_atomic() y accept_company_invitation_atomic()
--      preservando TTL 72h, SHA-256, uso único y sin sobrescribir perfiles existentes.
--   4. Crea update_company_requester_atomic() para edición de REQUESTER, asignación/revocación
--      múltiple de sucursales (con historial inmutable) y activación/desactivación aislada.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Columnas opcionales en public.company_invitations
-- -----------------------------------------------------------------------------
ALTER TABLE public.company_invitations
  ADD COLUMN IF NOT EXISTS invited_full_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS invited_phone TEXT NULL;

-- -----------------------------------------------------------------------------
-- 2. Ampliar get_company_users_and_invitations_atomic()
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_company_users_and_invitations_atomic()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_actor_id UUID;
  v_actor_role TEXT;
  v_membership RECORD;
  v_active_cnt INTEGER;
  v_root_company_id UUID;
  v_members JSONB;
  v_invitations JSONB;
  v_branches JSONB;
BEGIN
  v_actor_id := auth.uid();
  IF v_actor_id IS NULL OR public.is_active_account() IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;

  v_actor_role := public.get_user_role();
  IF v_actor_role <> 'CLIENT_USER' THEN
    RAISE EXCEPTION 'CORPORATE_ADMIN_REQUIRED' USING ERRCODE = '42501';
  END IF;

  SELECT count(*) INTO v_active_cnt
  FROM public.company_users cu
  WHERE cu.profile_id = v_actor_id
    AND cu.is_active = TRUE;

  IF v_active_cnt = 0 THEN
    RAISE EXCEPTION 'PRIMARY_ADMIN_REQUIRED' USING ERRCODE = '42501';
  END IF;

  IF v_active_cnt > 1 THEN
    RAISE EXCEPTION 'MULTIPLE_ACTIVE_MEMBERSHIPS' USING ERRCODE = '42501';
  END IF;

  SELECT cu.id, cu.company_id, cu.root_company_id, cu.corporate_role
  INTO v_membership
  FROM public.company_users cu
  WHERE cu.profile_id = v_actor_id
    AND cu.is_active = TRUE;

  IF NOT FOUND
     OR v_membership.corporate_role IS NULL
     OR v_membership.corporate_role = 'LEGACY_SHARED'
     OR v_membership.corporate_role <> 'PRIMARY_ADMIN' THEN
    RAISE EXCEPTION 'PRIMARY_ADMIN_REQUIRED' USING ERRCODE = '42501';
  END IF;

  v_root_company_id := COALESCE(v_membership.root_company_id, v_membership.company_id);

  IF NOT EXISTS (
    SELECT 1
    FROM public.companies c
    WHERE c.id = v_root_company_id
      AND c.status = 'active'
  ) THEN
    RAISE EXCEPTION 'ROOT_COMPANY_INACTIVE' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', cu.id,
        'profile_id', cu.profile_id,
        'company_id', cu.company_id,
        'root_company_id', cu.root_company_id,
        'customer_id', cu.customer_id,
        'corporate_role', cu.corporate_role,
        'is_active', COALESCE(cu.is_active, FALSE),
        'created_at', cu.created_at,
        'full_name', COALESCE(NULLIF(btrim(c.full_name), ''), p.full_name),
        'phone', COALESCE(NULLIF(btrim(c.phone), ''), p.phone),
        'email', COALESCE(NULLIF(btrim(c.email), ''), au.email),
        'branches', COALESCE(
          (
            SELECT jsonb_agg(
              jsonb_build_object(
                'id', cub.id,
                'branch_company_id', cub.branch_company_id,
                'granted_at', cub.granted_at
              )
              ORDER BY cub.granted_at ASC
            )
            FROM public.company_user_branches cub
            WHERE cub.company_user_id = cu.id
              AND cub.status = 'ACTIVE'
          ),
          '[]'::jsonb
        )
      )
      ORDER BY cu.created_at ASC
    ),
    '[]'::jsonb
  )
  INTO v_members
  FROM public.company_users cu
  LEFT JOIN public.profiles p ON p.id = cu.profile_id
  LEFT JOIN public.customers c ON c.id = cu.customer_id AND c.root_company_id = cu.root_company_id
  LEFT JOIN auth.users au ON au.id = cu.profile_id
  WHERE cu.root_company_id = v_root_company_id;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', inv_row.id,
        'root_company_id', inv_row.root_company_id,
        'invited_email', inv_row.invited_email,
        'invited_full_name', inv_row.invited_full_name,
        'invited_phone', inv_row.invited_phone,
        'corporate_role', inv_row.corporate_role,
        'status', inv_row.status,
        'expires_at', inv_row.expires_at,
        'accepted_at', inv_row.accepted_at,
        'created_at', inv_row.created_at,
        'branches', inv_row.branches
      )
      ORDER BY inv_row.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_invitations
  FROM (
    SELECT
      ci.id,
      ci.root_company_id,
      ci.invited_email,
      ci.invited_full_name,
      ci.invited_phone,
      ci.corporate_role,
      ci.status,
      ci.expires_at,
      ci.accepted_at,
      ci.created_at,
      COALESCE(
        (
          SELECT jsonb_agg(jsonb_build_object('branch_company_id', cib.branch_company_id))
          FROM public.company_invitation_branches cib
          WHERE cib.invitation_id = ci.id
        ),
        '[]'::jsonb
      ) AS branches
    FROM public.company_invitations ci
    WHERE ci.root_company_id = v_root_company_id
    ORDER BY ci.created_at DESC
    LIMIT 50
  ) inv_row;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', b.id,
        'business_name', b.business_name,
        'trade_name', b.trade_name,
        'parent_company_id', b.parent_company_id
      )
      ORDER BY b.parent_company_id NULLS FIRST, b.business_name ASC
    ),
    '[]'::jsonb
  )
  INTO v_branches
  FROM public.companies b
  WHERE b.status = 'active'
    AND (b.id = v_root_company_id OR b.parent_company_id = v_root_company_id);

  RETURN jsonb_build_object(
    'root_company_id', v_root_company_id,
    'members', v_members,
    'invitations', v_invitations,
    'branches', v_branches
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 3. Ampliar create_company_invitation_atomic() (drop 3-arg para evitar sobrecarga)
-- -----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.create_company_invitation_atomic(TEXT, TEXT, UUID[]);

CREATE OR REPLACE FUNCTION public.create_company_invitation_atomic(
  p_invited_email TEXT,
  p_corporate_role TEXT,
  p_branch_ids UUID[] DEFAULT NULL,
  p_invited_full_name TEXT DEFAULT NULL,
  p_invited_phone TEXT DEFAULT NULL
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
  v_clean_name TEXT;
  v_clean_phone TEXT;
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

  v_clean_name := NULLIF(btrim(COALESCE(p_invited_full_name, '')), '');
  v_clean_phone := NULLIF(btrim(COALESCE(p_invited_phone, '')), '');

  -- Expire stale pending invitations & revoke active pending (D-037 reissue)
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
    invited_full_name,
    invited_phone,
    corporate_role,
    token_hash,
    expires_at,
    status,
    auth_provisioning_state,
    invited_by
  ) VALUES (
    v_membership.root_company_id,
    v_clean_email,
    v_clean_name,
    v_clean_phone,
    p_corporate_role,
    v_token_hash,
    v_expires_at,
    'PENDING',
    'NOT_STARTED',
    v_actor_id
  )
  RETURNING id INTO v_invitation_id;

  IF p_corporate_role = 'REQUESTER' THEN
    SELECT COALESCE(array_agg(DISTINCT x), ARRAY[]::UUID[])
    INTO v_branch_ids
    FROM unnest(COALESCE(p_branch_ids, ARRAY[]::UUID[])) AS x
    WHERE x IS NOT NULL;

    IF array_length(v_branch_ids, 1) IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock(2026112501);

      FOREACH v_branch_id IN ARRAY v_branch_ids LOOP
        IF NOT EXISTS (
          SELECT 1
          FROM public.companies c
          WHERE c.id = v_branch_id
            AND c.status = 'active'
            AND (c.id = v_membership.root_company_id OR c.parent_company_id = v_membership.root_company_id)
        ) THEN
          RAISE EXCEPTION 'INVALID_BRANCH_FOR_COMPANY' USING ERRCODE = '22023';
        END IF;

        INSERT INTO public.company_invitation_branches (invitation_id, branch_company_id)
        VALUES (v_invitation_id, v_branch_id)
        ON CONFLICT DO NOTHING;
      END LOOP;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'id', v_invitation_id,
    'root_company_id', v_membership.root_company_id,
    'invited_email', v_clean_email,
    'invited_full_name', v_clean_name,
    'invited_phone', v_clean_phone,
    'corporate_role', p_corporate_role,
    'expires_at', v_expires_at,
    'raw_token', v_raw_token
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_company_invitation_atomic(TEXT, TEXT, UUID[], TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_company_invitation_atomic(TEXT, TEXT, UUID[], TEXT, TEXT) TO authenticated;

-- -----------------------------------------------------------------------------
-- 4. Ampliar accept_company_invitation_atomic() propagando nombre/teléfono opcionales
--    sin sobrescribir información existente del perfil/cliente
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

-- -----------------------------------------------------------------------------
-- 5. Nueva RPC update_company_requester_atomic()
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_company_requester_atomic(
  p_company_user_id UUID,
  p_full_name TEXT,
  p_phone TEXT DEFAULT NULL,
  p_branch_ids UUID[] DEFAULT NULL,
  p_is_active BOOLEAN DEFAULT TRUE,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_actor_id UUID;
  v_actor_role TEXT;
  v_actor_membership RECORD;
  v_active_cnt INTEGER;
  v_root_company_id UUID;
  v_target RECORD;
  v_target_profile RECORD;
  v_clean_name TEXT;
  v_clean_phone TEXT;
  v_clean_reason TEXT;
  v_next_active BOOLEAN;
  v_prev_active BOOLEAN;
  v_branch_ids UUID[];
  v_branch_id UUID;
  v_primary_branch_id UUID;
  v_has_other_company_membership BOOLEAN;
  v_action TEXT;
BEGIN
  v_actor_id := auth.uid();
  IF v_actor_id IS NULL OR public.is_active_account() IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;

  v_actor_role := public.get_user_role();
  IF v_actor_role <> 'CLIENT_USER' THEN
    RAISE EXCEPTION 'CORPORATE_ADMIN_REQUIRED' USING ERRCODE = '42501';
  END IF;

  SELECT count(*) INTO v_active_cnt
  FROM public.company_users cu
  WHERE cu.profile_id = v_actor_id
    AND cu.is_active = TRUE;

  IF v_active_cnt <> 1 THEN
    RAISE EXCEPTION 'PRIMARY_ADMIN_REQUIRED' USING ERRCODE = '42501';
  END IF;

  SELECT cu.id, cu.company_id, cu.root_company_id, cu.corporate_role
  INTO v_actor_membership
  FROM public.company_users cu
  WHERE cu.profile_id = v_actor_id
    AND cu.is_active = TRUE;

  IF NOT FOUND OR v_actor_membership.corporate_role <> 'PRIMARY_ADMIN' THEN
    RAISE EXCEPTION 'PRIMARY_ADMIN_REQUIRED' USING ERRCODE = '42501';
  END IF;

  v_root_company_id := COALESCE(v_actor_membership.root_company_id, v_actor_membership.company_id);

  IF NOT EXISTS (
    SELECT 1
    FROM public.companies c
    WHERE c.id = v_root_company_id
      AND c.status = 'active'
  ) THEN
    RAISE EXCEPTION 'ROOT_COMPANY_INACTIVE' USING ERRCODE = '42501';
  END IF;

  v_clean_name := NULLIF(btrim(COALESCE(p_full_name, '')), '');
  IF v_clean_name IS NULL THEN
    RAISE EXCEPTION 'FULL_NAME_REQUIRED' USING ERRCODE = '22023';
  END IF;
  v_clean_phone := NULLIF(btrim(COALESCE(p_phone, '')), '');
  v_clean_reason := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_next_active := COALESCE(p_is_active, TRUE);

  PERFORM pg_advisory_xact_lock(2026112501);

  SELECT cu.*
  INTO v_target
  FROM public.company_users cu
  WHERE cu.id = p_company_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'COMPANY_USER_NOT_FOUND' USING ERRCODE = 'P0404';
  END IF;

  IF v_target.root_company_id IS DISTINCT FROM v_root_company_id THEN
    RAISE EXCEPTION 'CROSS_COMPANY_ACCESS_DENIED' USING ERRCODE = '42501';
  END IF;

  IF v_target.profile_id = v_actor_id THEN
    RAISE EXCEPTION 'SELF_MODIFICATION_FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  IF v_target.corporate_role IS DISTINCT FROM 'REQUESTER' THEN
    RAISE EXCEPTION 'TARGET_MUST_BE_REQUESTER' USING ERRCODE = '42501';
  END IF;

  SELECT p.id, p.role, p.full_name, p.phone, p.is_active
  INTO v_target_profile
  FROM public.profiles p
  WHERE p.id = v_target.profile_id
  FOR UPDATE;

  SELECT COALESCE(array_agg(DISTINCT x), ARRAY[]::UUID[])
  INTO v_branch_ids
  FROM unnest(COALESCE(p_branch_ids, ARRAY[]::UUID[])) AS x
  WHERE x IS NOT NULL;

  IF array_length(v_branch_ids, 1) IS NOT NULL THEN
    FOREACH v_branch_id IN ARRAY v_branch_ids LOOP
      IF NOT EXISTS (
        SELECT 1
        FROM public.companies c
        WHERE c.id = v_branch_id
          AND c.status = 'active'
          AND (c.id = v_root_company_id OR c.parent_company_id = v_root_company_id)
      ) THEN
        RAISE EXCEPTION 'INVALID_BRANCH_FOR_COMPANY' USING ERRCODE = '22023';
      END IF;
    END LOOP;
    v_primary_branch_id := v_branch_ids[1];
  ELSE
    v_primary_branch_id := v_root_company_id;
  END IF;

  v_prev_active := COALESCE(v_target.is_active, FALSE);

  -- 1. Update membership state & primary unit
  UPDATE public.company_users
  SET company_id = v_primary_branch_id,
      is_active = v_next_active,
      deactivated_at = CASE
        WHEN v_prev_active = TRUE AND v_next_active = FALSE THEN pg_catalog.clock_timestamp()
        ELSE deactivated_at
      END,
      deactivated_by = CASE
        WHEN v_prev_active = TRUE AND v_next_active = FALSE THEN v_actor_id
        ELSE deactivated_by
      END,
      reactivated_at = CASE
        WHEN v_prev_active = FALSE AND v_next_active = TRUE THEN pg_catalog.clock_timestamp()
        ELSE reactivated_at
      END,
      reactivated_by = CASE
        WHEN v_prev_active = FALSE AND v_next_active = TRUE THEN v_actor_id
        ELSE reactivated_by
      END
  WHERE id = v_target.id;

  -- 2. Sync scoped customer record
  IF v_target.customer_id IS NOT NULL THEN
    UPDATE public.customers
    SET full_name = v_clean_name,
        phone = COALESCE(v_clean_phone, phone),
        is_active = v_next_active
    WHERE id = v_target.customer_id
      AND root_company_id = v_root_company_id;
  END IF;

  -- 3. Sync profile personal fields only when profile is CLIENT_USER without other company memberships
  SELECT EXISTS (
    SELECT 1
    FROM public.company_users other_cu
    WHERE other_cu.profile_id = v_target.profile_id
      AND other_cu.root_company_id IS DISTINCT FROM v_root_company_id
  ) INTO v_has_other_company_membership;

  IF v_target_profile.role = 'CLIENT_USER' AND NOT v_has_other_company_membership THEN
    UPDATE public.profiles
    SET full_name = v_clean_name,
        phone = COALESCE(v_clean_phone, phone)
    WHERE id = v_target.profile_id;
  END IF;

  -- 4. Sync company_user_branches preserving immutable cycle history
  IF v_next_active = FALSE THEN
    UPDATE public.company_user_branches
    SET status = 'REVOKED',
        revoked_by = v_actor_id,
        revoked_at = pg_catalog.clock_timestamp(),
        revocation_reason = COALESCE(v_clean_reason, 'MEMBERSHIP_DEACTIVATED')
    WHERE company_user_id = v_target.id
      AND status = 'ACTIVE';
  ELSE
    UPDATE public.company_user_branches
    SET status = 'REVOKED',
        revoked_by = v_actor_id,
        revoked_at = pg_catalog.clock_timestamp(),
        revocation_reason = COALESCE(v_clean_reason, 'BRANCH_ACCESS_UPDATED')
    WHERE company_user_id = v_target.id
      AND status = 'ACTIVE'
      AND (array_length(v_branch_ids, 1) IS NULL OR branch_company_id <> ALL(v_branch_ids));

    IF array_length(v_branch_ids, 1) IS NOT NULL THEN
      FOREACH v_branch_id IN ARRAY v_branch_ids LOOP
        IF NOT EXISTS (
          SELECT 1
          FROM public.company_user_branches cub
          WHERE cub.company_user_id = v_target.id
            AND cub.branch_company_id = v_branch_id
            AND cub.status = 'ACTIVE'
        ) THEN
          INSERT INTO public.company_user_branches (
            company_user_id,
            branch_company_id,
            status,
            granted_by
          ) VALUES (
            v_target.id,
            v_branch_id,
            'ACTIVE',
            v_actor_id
          );
        END IF;
      END LOOP;
    END IF;
  END IF;

  -- 5. Record lifecycle audit log
  v_action := CASE
    WHEN v_prev_active = TRUE AND v_next_active = FALSE THEN 'DEACTIVATED'
    WHEN v_prev_active = FALSE AND v_next_active = TRUE THEN 'REACTIVATED'
    ELSE 'PROFILE_UPDATED'
  END;

  INSERT INTO public.user_lifecycle_audit_log (
    target_profile_id,
    actor_profile_id,
    action,
    reason,
    previous_values,
    new_values,
    metadata
  ) VALUES (
    v_target.profile_id,
    v_actor_id,
    v_action,
    v_clean_reason,
    jsonb_build_object(
      'is_active', v_prev_active,
      'full_name', v_target_profile.full_name,
      'phone', v_target_profile.phone
    ),
    jsonb_build_object(
      'is_active', v_next_active,
      'full_name', v_clean_name,
      'phone', v_clean_phone,
      'branch_ids', v_branch_ids
    ),
    jsonb_build_object(
      'scope', 'CORPORATE_REQUESTER_MANAGEMENT',
      'root_company_id', v_root_company_id,
      'company_user_id', v_target.id
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'company_user_id', v_target.id,
    'is_active', v_next_active,
    'full_name', v_clean_name,
    'phone', v_clean_phone,
    'branch_ids', v_branch_ids
  );
END;
$$;

REVOKE ALL ON FUNCTION public.update_company_requester_atomic(UUID, TEXT, TEXT, UUID[], BOOLEAN, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_company_requester_atomic(UUID, TEXT, TEXT, UUID[], BOOLEAN, TEXT) TO authenticated;

COMMIT;
