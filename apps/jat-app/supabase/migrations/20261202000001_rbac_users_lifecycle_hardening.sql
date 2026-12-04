-- ==============================================================================
-- MIGRATION: 20261202000001_rbac_users_lifecycle_hardening.sql
-- PURPOSE:
--   1. Normalización RBAC en public.profiles (ADMIN no crea/promueve ADMIN;
--      SUPERVISOR gestiona todos los OPERATOR, DRIVER, CLIENT_USER; OPERATOR sin
--      acceso global a profiles).
--   2. RPC segura get_driver_display_names() para operaciones/tickets (solo id,
--      movil_number, full_name) sin exponer phone/avatar/estado de DRIVER.
--   3. Ciclo de vida reversible (is_active, token_valid_after, deactivated_*,
--      reactivated_*) + invalidación efectiva de JWTs previos en DB.
--   4. Auditoría transaccional con secuencia monotónica (audit_seq) y bloqueo
--      por fila (FOR UPDATE) en apply_user_lifecycle_mutation() + CREATED.
-- ==============================================================================

BEGIN;

-- 1. Columnas de ciclo de vida reversible e invalidación de tokens en public.profiles
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS token_valid_after TIMESTAMPTZ NOT NULL DEFAULT '-infinity'::timestamptz,
  ADD COLUMN IF NOT EXISTS deactivated_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS deactivated_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS deactivation_reason TEXT NULL,
  ADD COLUMN IF NOT EXISTS reactivated_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS reactivated_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_profiles_is_active
  ON public.profiles (is_active);

-- 2. Tabla de auditoría de ciclo de vida y credenciales (con secuencia monotónica)
CREATE TABLE IF NOT EXISTS public.user_lifecycle_audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  audit_seq BIGINT GENERATED ALWAYS AS IDENTITY NOT NULL,
  target_profile_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  actor_profile_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  action TEXT NOT NULL CHECK (
    action IN ('CREATED', 'PASSWORD_RESET', 'DEACTIVATED', 'REACTIVATED', 'ROLE_CHANGED', 'PROFILE_UPDATED')
  ),
  reason TEXT NULL,
  previous_values JSONB NULL,
  new_values JSONB NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS idx_user_lifecycle_audit_target
  ON public.user_lifecycle_audit_log (target_profile_id, audit_seq DESC);

ALTER TABLE public.user_lifecycle_audit_log ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.user_lifecycle_audit_log FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.user_lifecycle_audit_log TO service_role;

DROP POLICY IF EXISTS user_lifecycle_audit_service_role_all ON public.user_lifecycle_audit_log;
CREATE POLICY user_lifecycle_audit_service_role_all
  ON public.user_lifecycle_audit_log
  FOR ALL
  TO service_role
  USING (TRUE)
  WITH CHECK (TRUE);

-- 3. Validación centralizada de cuenta activa y vigencia de JWT en RLS
CREATE OR REPLACE FUNCTION public.is_active_account()
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_active BOOLEAN;
  v_valid_after TIMESTAMPTZ;
  v_iat_raw TEXT;
  v_iat_epoch DOUBLE PRECISION;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN FALSE;
  END IF;

  SELECT p.is_active, p.token_valid_after
  INTO v_active, v_valid_after
  FROM public.profiles p
  WHERE p.id = auth.uid();

  IF NOT FOUND OR v_active IS NOT TRUE THEN
    RETURN FALSE;
  END IF;

  v_iat_raw := auth.jwt() ->> 'iat';
  IF v_iat_raw IS NOT NULL AND v_iat_raw <> '' AND v_valid_after > '-infinity'::timestamptz THEN
    v_iat_epoch := v_iat_raw::double precision;
    IF to_timestamp(v_iat_epoch) < v_valid_after THEN
      RETURN FALSE;
    END IF;
  END IF;

  RETURN TRUE;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.is_active_account() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_active_account() TO authenticated, service_role, postgres;

-- Actualizar get_user_role() y has_permission() para rechazar cuentas inactivas o JWTs revocados
CREATE OR REPLACE FUNCTION public.get_user_role()
RETURNS VARCHAR AS $$
DECLARE
  u_role VARCHAR;
BEGIN
  IF NOT public.is_active_account() THEN
    RETURN NULL;
  END IF;

  SELECT role INTO u_role FROM public.profiles WHERE id = auth.uid();
  RETURN u_role;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = public, pg_temp;

REVOKE EXECUTE ON FUNCTION public.get_user_role() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_user_role() TO authenticated, service_role, postgres;

CREATE OR REPLACE FUNCTION public.has_permission(p_permission VARCHAR)
RETURNS BOOLEAN AS $$
DECLARE
  v_role VARCHAR;
BEGIN
  v_role := public.get_user_role();
  IF v_role IS NULL THEN
    RETURN FALSE;
  END IF;

  IF v_role IN ('SUPERADMIN', 'ADMIN') THEN
    RETURN TRUE;
  END IF;

  RETURN EXISTS (
    SELECT 1 FROM public.user_permissions
    WHERE profile_id = auth.uid() AND permission_key = p_permission
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = public, pg_temp;

REVOKE EXECUTE ON FUNCTION public.has_permission(VARCHAR) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_permission(VARCHAR) TO authenticated, service_role, postgres;

-- 4. RPC mínima y segura para nombres de motoqueros en Operaciones/Tickets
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

-- 5. Blindar columnas de ciclo de vida + credenciales contra updates directos desde navegador
CREATE OR REPLACE FUNCTION public.protect_profile_security_columns()
RETURNS TRIGGER AS $$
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

    RAISE EXCEPTION 'Permiso denegado: Las columnas de seguridad y ciclo de vida en public.profiles son gestionadas exclusivamente por el backend autorizado.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = public, pg_temp;

-- 6. Endurecer enforce_profile_update_security
CREATE OR REPLACE FUNCTION public.enforce_profile_update_security()
RETURNS TRIGGER AS $$
DECLARE
  v_requester_role VARCHAR;
BEGIN
  v_requester_role := public.get_user_role();

  IF OLD.role = 'SUPERADMIN' AND NEW.role != 'SUPERADMIN' THEN
    RAISE EXCEPTION 'Permiso denegado: El rol del usuario Soporte (SUPERADMIN) es inmutable.';
  END IF;

  IF OLD.role = 'SUPERADMIN' AND NEW.is_active IS FALSE THEN
    RAISE EXCEPTION 'Permiso denegado: La cuenta Soporte (SUPERADMIN) no puede ser desactivada.';
  END IF;

  IF NEW.role = 'SUPERADMIN' AND OLD.role != 'SUPERADMIN' THEN
    IF current_user NOT IN ('service_role', 'postgres') THEN
      RAISE EXCEPTION 'Permiso denegado: No está permitido promover usuarios al rol Soporte (SUPERADMIN).';
    END IF;
  END IF;

  IF OLD.role IS DISTINCT FROM NEW.role THEN
    IF OLD.id = auth.uid() AND current_user NOT IN ('service_role', 'postgres') THEN
      RAISE EXCEPTION 'Permiso denegado: Un usuario no puede cambiar administrativamente su propio rol.';
    END IF;

    IF (OLD.role = 'ADMIN' OR NEW.role = 'ADMIN') AND v_requester_role != 'SUPERADMIN' AND current_user NOT IN ('service_role', 'postgres') THEN
      RAISE EXCEPTION 'Permiso denegado: Solo Soporte (SUPERADMIN) puede crear, promover o modificar el rol de un Administrador.';
    END IF;

    IF v_requester_role = 'SUPERVISOR' AND NEW.role NOT IN ('OPERATOR', 'DRIVER', 'CLIENT_USER') AND current_user NOT IN ('service_role', 'postgres') THEN
      RAISE EXCEPTION 'Permiso denegado: Un Supervisor solo puede asignar roles operativos (Operador, Motoquero, Cliente).';
    END IF;

    IF v_requester_role NOT IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR') AND current_user NOT IN ('service_role', 'postgres') THEN
      RAISE EXCEPTION 'Permiso denegado: No posee privilegios para modificar roles de usuario.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- 7. RPC transaccional con bloqueo por fila (FOR UPDATE) para serializar cambios concurrentes sobre un mismo perfil + auditoría atómica
CREATE OR REPLACE FUNCTION public.apply_user_lifecycle_mutation(
  p_actor_id UUID,
  p_target_id UUID,
  p_action TEXT,
  p_set_full_name BOOLEAN DEFAULT FALSE,
  p_full_name TEXT DEFAULT NULL,
  p_set_phone BOOLEAN DEFAULT FALSE,
  p_phone TEXT DEFAULT NULL,
  p_set_avatar_url BOOLEAN DEFAULT FALSE,
  p_avatar_url TEXT DEFAULT NULL,
  p_new_role TEXT DEFAULT NULL,
  p_reason TEXT DEFAULT NULL,
  p_metadata JSONB DEFAULT '{}'::jsonb
)
RETURNS TABLE (
  profile_row JSONB,
  audit_seq BIGINT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_target public.profiles%ROWTYPE;
  v_updated public.profiles%ROWTYPE;
  v_prev JSONB;
  v_new JSONB;
  v_seq BIGINT;
  v_now TIMESTAMPTZ := clock_timestamp();
BEGIN
  IF COALESCE(auth.jwt() ->> 'role', '') <> 'service_role'
     AND current_user NOT IN ('service_role', 'postgres') THEN
    RAISE EXCEPTION 'Permiso denegado: Solo backend service_role puede ejecutar apply_user_lifecycle_mutation.'
      USING ERRCODE = '42501';
  END IF;

  -- Bloqueo exclusivo de la fila objetivo (serializa cambios concurrentes sin bloquear otras cuentas)
  SELECT * INTO v_target
  FROM public.profiles
  WHERE id = p_target_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Usuario destino no encontrado en public.profiles.'
      USING ERRCODE = 'P0002';
  END IF;

  IF p_action = 'PROFILE_UPDATED' THEN
    v_prev := jsonb_build_object(
      'full_name', v_target.full_name,
      'phone', v_target.phone,
      'avatar_url', v_target.avatar_url
    );

    UPDATE public.profiles
    SET
      full_name = CASE WHEN p_set_full_name AND p_full_name IS NOT NULL THEN p_full_name ELSE full_name END,
      phone = CASE WHEN p_set_phone THEN p_phone ELSE phone END,
      avatar_url = CASE WHEN p_set_avatar_url THEN p_avatar_url ELSE avatar_url END,
      updated_at = v_now
    WHERE id = p_target_id
    RETURNING * INTO v_updated;

    v_new := jsonb_build_object(
      'full_name', v_updated.full_name,
      'phone', v_updated.phone,
      'avatar_url', v_updated.avatar_url
    );

  ELSIF p_action = 'ROLE_CHANGED' THEN
    v_prev := jsonb_build_object('role', v_target.role);

    UPDATE public.profiles
    SET role = p_new_role, updated_at = v_now
    WHERE id = p_target_id
    RETURNING * INTO v_updated;

    v_new := jsonb_build_object('role', v_updated.role);

  ELSIF p_action = 'PASSWORD_RESET' THEN
    v_prev := jsonb_build_object('must_change_password', v_target.must_change_password);

    UPDATE public.profiles
    SET
      must_change_password = TRUE,
      token_valid_after = v_now,
      updated_at = v_now
    WHERE id = p_target_id
    RETURNING * INTO v_updated;

    v_new := jsonb_build_object('must_change_password', TRUE, 'tokens_invalidated', TRUE);

  ELSIF p_action = 'DEACTIVATED' THEN
    v_prev := jsonb_build_object('is_active', v_target.is_active);

    UPDATE public.profiles
    SET
      is_active = FALSE,
      token_valid_after = v_now,
      deactivated_at = v_now,
      deactivated_by = p_actor_id,
      deactivation_reason = p_reason,
      updated_at = v_now
    WHERE id = p_target_id
    RETURNING * INTO v_updated;

    v_new := jsonb_build_object('is_active', FALSE, 'tokens_invalidated', TRUE);

  ELSIF p_action = 'REACTIVATED' THEN
    v_prev := jsonb_build_object('is_active', v_target.is_active);

    UPDATE public.profiles
    SET
      is_active = TRUE,
      reactivated_at = v_now,
      reactivated_by = p_actor_id,
      updated_at = v_now
    WHERE id = p_target_id
    RETURNING * INTO v_updated;

    v_new := jsonb_build_object('is_active', TRUE);

  ELSE
    RAISE EXCEPTION 'Acción no soportada: %', p_action USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.user_lifecycle_audit_log (
    target_profile_id, actor_profile_id, action, reason, previous_values, new_values, metadata
  ) VALUES (
    p_target_id, p_actor_id, p_action, p_reason, v_prev, v_new, COALESCE(p_metadata, '{}'::jsonb)
  )
  RETURNING user_lifecycle_audit_log.audit_seq INTO v_seq;

  RETURN QUERY SELECT to_jsonb(v_updated), v_seq;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.apply_user_lifecycle_mutation(UUID, UUID, TEXT, BOOLEAN, TEXT, BOOLEAN, TEXT, BOOLEAN, TEXT, TEXT, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_user_lifecycle_mutation(UUID, UUID, TEXT, BOOLEAN, TEXT, BOOLEAN, TEXT, BOOLEAN, TEXT, TEXT, TEXT, JSONB) TO service_role, postgres;

-- 8. Endurecer políticas RLS de public.profiles (OPERATOR restringido estrictamente a su propio perfil)
DROP POLICY IF EXISTS profiles_select_policy ON public.profiles;
CREATE POLICY profiles_select_policy ON public.profiles
  FOR SELECT USING (
    public.is_active_account()
    AND (
      id = auth.uid()
      OR public.get_user_role() = 'SUPERADMIN'
      OR (public.get_user_role() = 'ADMIN' AND role IN ('SUPERVISOR', 'OPERATOR', 'DRIVER', 'CLIENT_USER'))
      OR (public.get_user_role() = 'SUPERVISOR' AND role IN ('OPERATOR', 'DRIVER', 'CLIENT_USER'))
    )
  );

DROP POLICY IF EXISTS profiles_insert_policy ON public.profiles;
CREATE POLICY profiles_insert_policy ON public.profiles
  FOR INSERT WITH CHECK (
    public.get_user_role() = 'SUPERADMIN'
    OR (public.get_user_role() = 'ADMIN' AND role IN ('SUPERVISOR', 'OPERATOR', 'DRIVER', 'CLIENT_USER'))
    OR (public.get_user_role() = 'SUPERVISOR' AND role IN ('OPERATOR', 'DRIVER', 'CLIENT_USER'))
  );

DROP POLICY IF EXISTS profiles_update_policy ON public.profiles;
CREATE POLICY profiles_update_policy ON public.profiles
  FOR UPDATE USING (
    public.is_active_account()
    AND (
      id = auth.uid()
      OR public.get_user_role() = 'SUPERADMIN'
      OR (public.get_user_role() = 'ADMIN' AND role IN ('SUPERVISOR', 'OPERATOR', 'DRIVER', 'CLIENT_USER'))
      OR (public.get_user_role() = 'SUPERVISOR' AND role IN ('OPERATOR', 'DRIVER', 'CLIENT_USER'))
    )
  ) WITH CHECK (
    public.is_active_account()
    AND (
      (id = auth.uid() AND role = public.get_user_role())
      OR public.get_user_role() = 'SUPERADMIN'
      OR (public.get_user_role() = 'ADMIN' AND role IN ('SUPERVISOR', 'OPERATOR', 'DRIVER', 'CLIENT_USER'))
      OR (public.get_user_role() = 'SUPERVISOR' AND role IN ('OPERATOR', 'DRIVER', 'CLIENT_USER'))
    )
  );

DROP POLICY IF EXISTS profiles_delete_policy ON public.profiles;
CREATE POLICY profiles_delete_policy ON public.profiles
  FOR DELETE USING (FALSE);

COMMIT;
