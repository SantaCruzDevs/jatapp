-- =============================================================================
-- BLOCK 4A-5: Corporate Portal Hardening — Scoped PRIMARY_ADMIN Listing RPC
-- Purpose:
--   Provide a dedicated, zero-parameter SECURITY DEFINER RPC for listing
--   corporate members, invitations, and active hierarchy branches strictly
--   for the authenticated, active PRIMARY_ADMIN of that root_company_id,
--   without relaxing company_users_select_policy or profiles_select_policy
--   and without exposing token_hash or cross-company data.
-- =============================================================================

BEGIN;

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
        'corporate_role', cu.corporate_role,
        'is_active', cu.is_active,
        'created_at', cu.created_at,
        'full_name', p.full_name
      )
      ORDER BY cu.created_at ASC
    ),
    '[]'::jsonb
  )
  INTO v_members
  FROM public.company_users cu
  LEFT JOIN public.profiles p ON p.id = cu.profile_id
  WHERE cu.root_company_id = v_root_company_id;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', inv_row.id,
        'root_company_id', inv_row.root_company_id,
        'invited_email', inv_row.invited_email,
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
        'id', c.id,
        'business_name', c.business_name,
        'trade_name', c.trade_name,
        'parent_company_id', c.parent_company_id
      )
      ORDER BY c.business_name ASC
    ),
    '[]'::jsonb
  )
  INTO v_branches
  FROM public.companies c
  WHERE (c.id = v_root_company_id OR c.parent_company_id = v_root_company_id)
    AND c.status = 'active';

  RETURN jsonb_build_object(
    'root_company_id', v_root_company_id,
    'members', v_members,
    'invitations', v_invitations,
    'branches', v_branches
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_company_users_and_invitations_atomic() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_company_users_and_invitations_atomic() FROM anon;
GRANT EXECUTE ON FUNCTION public.get_company_users_and_invitations_atomic() TO authenticated;

COMMIT;
