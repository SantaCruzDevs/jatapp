-- =============================================================================
-- FASE 07B — BLOQUE 0: HARDENING DE IDENTIDAD (handle_new_user + Invitaciones)
-- =============================================================================
-- Objetivo:
--   1. Endurecer public.handle_new_user() para ignorar raw_user_meta_data->>'role'
--      y crear todo nuevo perfil con role = 'CLIENT_USER' e is_active = FALSE.
--   2. Actualizar public.accept_company_invitation_atomic(TEXT) para permitir
--      que una cuenta recién registrada (is_active = FALSE, deactivated_at IS NULL)
--      pueda aceptar una invitación corporativa válida dirigida a su correo
--      (respetando FASE 05 session_id/token_valid_after) y activarse atómicamente
--      solo tras superar todas las validaciones del token e identidad.
-- =============================================================================

BEGIN;

-- 1. Hardening de public.handle_new_user()
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  -- Seguridad: ignorar por completo raw_user_meta_data->>'role' u otros privilegios.
  -- Todo registro público nace como CLIENT_USER inactivo (is_active = FALSE).
  -- Los flujos administrativos (/api/admin/users, /api/admin/companies/*/credentials)
  -- establecen explícitamente role e is_active = TRUE vía service_role.
  INSERT INTO public.profiles (id, full_name, role, is_active)
  VALUES (
    NEW.id,
    COALESCE(
      NULLIF(btrim(NEW.raw_user_meta_data ->> 'full_name'), ''),
      NULLIF(btrim(NEW.raw_user_meta_data ->> 'name'), ''),
      NEW.email,
      'Usuario JAT'
    ),
    'CLIENT_USER',
    FALSE
  )
  ON CONFLICT (id) DO UPDATE SET
    full_name = EXCLUDED.full_name;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.handle_new_user() TO service_role, postgres;

-- 2. Actualizar public.protect_profile_security_columns() para permitir
--    exclusivamente la activación atómica desde accept_company_invitation_atomic
--    (FALSE -> TRUE, sin baja previa, sin tocar otras columnas de seguridad).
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

-- 3. Actualizar public.accept_company_invitation_atomic(TEXT)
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
  v_existing_role TEXT;
  v_is_active BOOLEAN;
  v_deactivated_at TIMESTAMPTZ;
  v_deactivation_reason TEXT;
  v_token_valid_after TIMESTAMPTZ;
  v_cutoff TIMESTAMPTZ;
  v_claims_raw TEXT;
  v_claims JSONB;
  v_iat_raw TEXT;
  v_session_id_raw TEXT;
  v_iat_epoch DOUBLE PRECISION;
  v_iat_ts TIMESTAMPTZ;
  v_session_id UUID;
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
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;

  IF p_raw_token IS NULL OR btrim(p_raw_token) = '' THEN
    RAISE EXCEPTION 'INVALID_INVITATION_TOKEN' USING ERRCODE = '22023';
  END IF;

  -- Bloquear fila de perfil y validar elegibilidad + FASE 05
  SELECT p.role, p.is_active, p.deactivated_at, p.deactivation_reason, p.token_valid_after
  INTO v_existing_role, v_is_active, v_deactivated_at, v_deactivation_reason, v_token_valid_after
  FROM public.profiles p
  WHERE p.id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;

  -- Rechazar roles internos (incluyendo DRIVER) antes de cualquier mutación
  IF v_existing_role IS NOT NULL AND v_existing_role <> 'CLIENT_USER' THEN
    RAISE EXCEPTION 'INTERNAL_ROLE_CANNOT_ACCEPT_INVITATION' USING ERRCODE = '42501';
  END IF;

  -- Rechazar cuentas desactivadas administrativamente (no se reactivan vía invitación)
  IF v_is_active IS NOT TRUE AND (v_deactivated_at IS NOT NULL OR v_deactivation_reason IS NOT NULL) THEN
    RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;

  -- Validar sesión vigente contra FASE 05 (token_valid_after + session_id)
  v_claims_raw := NULLIF(btrim(COALESCE(current_setting('request.jwt.claims', true), '')), '');
  IF v_claims_raw IS NOT NULL THEN
    BEGIN
      v_claims := v_claims_raw::jsonb;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
    END;
    IF jsonb_typeof(v_claims) <> 'object' THEN
      RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
    END IF;
    v_iat_raw := NULLIF(btrim(COALESCE(v_claims ->> 'iat', '')), '');
    v_session_id_raw := NULLIF(btrim(COALESCE(v_claims ->> 'session_id', '')), '');
  ELSE
    v_iat_raw := NULLIF(btrim(COALESCE(current_setting('request.jwt.claim.iat', true), '')), '');
    v_session_id_raw := NULLIF(btrim(COALESCE(current_setting('request.jwt.claim.session_id', true), '')), '');
  END IF;

  IF v_iat_raw IS NULL OR v_iat_raw !~ '^[0-9]+(\.[0-9]+)?$' THEN
    RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;

  IF v_token_valid_after IS NOT NULL AND v_token_valid_after > '-infinity'::timestamptz THEN
    IF v_session_id_raw IS NULL THEN
      RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
    END IF;
    BEGIN
      v_iat_epoch := v_iat_raw::double precision;
      v_iat_ts := to_timestamp(v_iat_epoch);
      v_session_id := v_session_id_raw::uuid;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
    END;
    v_cutoff := date_trunc('second', v_token_valid_after);
    IF v_iat_ts IS NULL OR v_iat_ts < v_cutoff THEN
      RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
    END IF;
    IF NOT EXISTS (
      SELECT 1
      FROM auth.sessions s
      WHERE s.id = v_session_id
        AND s.user_id = v_user_id
        AND s.created_at >= v_cutoff
    ) THEN
      RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
    END IF;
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

  -- Solo tras validar token, email y vigencia, activar perfil como CLIENT_USER
  PERFORM pg_catalog.set_config('jat.allow_invitation_activation', '1', true);
  UPDATE public.profiles
  SET role = 'CLIENT_USER',
      is_active = TRUE,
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
  PERFORM pg_catalog.set_config('jat.allow_invitation_activation', '0', true);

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
