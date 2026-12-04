-- ==============================================================================
-- NON-DESTRUCTIVE ROLLBACK for 20261202000001_rbac_users_lifecycle_hardening.sql
-- Restaura exactamente las políticas y funciones de 20260907000001, 20261002000000
-- y 20261014000003 SIN ejecutar DROP TABLE ni DROP COLUMN destructivos sobre
-- user_lifecycle_audit_log o columnas de ciclo de vida en public.profiles.
-- ==============================================================================

BEGIN;

-- 1. Restaurar get_user_role() y has_permission() (20260907000001)
CREATE OR REPLACE FUNCTION public.get_user_role()
RETURNS VARCHAR AS $$
DECLARE
    u_role VARCHAR;
BEGIN
    SELECT role INTO u_role FROM public.profiles WHERE id = auth.uid();
    RETURN COALESCE(u_role, 'CLIENT_USER');
END;
$$ LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = public, pg_temp;

REVOKE EXECUTE ON FUNCTION public.get_user_role() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_user_role() TO authenticated, service_role, postgres;

CREATE OR REPLACE FUNCTION public.has_permission(p_permission VARCHAR)
RETURNS BOOLEAN AS $$
BEGIN
    IF public.get_user_role() IN ('SUPERADMIN', 'ADMIN') THEN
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

-- 2. Restaurar protect_profile_security_columns() (20261014000003)
CREATE OR REPLACE FUNCTION public.protect_profile_security_columns()
RETURNS TRIGGER AS $$
DECLARE
    v_jwt_role TEXT;
BEGIN
    IF (NEW.must_change_password IS DISTINCT FROM OLD.must_change_password
        OR NEW.password_changed_at IS DISTINCT FROM OLD.password_changed_at) THEN
        v_jwt_role := COALESCE(auth.jwt() ->> 'role', '');
        IF v_jwt_role = 'service_role' THEN
            RETURN NEW;
        END IF;
        IF v_jwt_role = '' AND session_user IN ('postgres', 'supabase_admin') THEN
            RETURN NEW;
        END IF;
        RAISE EXCEPTION 'Permiso denegado: Las columnas de seguridad de credenciales en public.profiles son gestionadas exclusivamente por el backend del sistema.'
            USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = public, pg_temp;

-- 3. Restaurar enforce_profile_update_security() (20261002000000)
CREATE OR REPLACE FUNCTION public.enforce_profile_update_security()
RETURNS TRIGGER AS $$
DECLARE
  v_requester_role VARCHAR;
BEGIN
  v_requester_role := public.get_user_role();

  IF OLD.role = 'SUPERADMIN' AND NEW.role != 'SUPERADMIN' THEN
    RAISE EXCEPTION 'Permiso denegado: El rol del usuario Soporte (SUPERADMIN) es inmutable.';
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

    IF OLD.role = 'ADMIN' AND v_requester_role != 'SUPERADMIN' AND current_user NOT IN ('service_role', 'postgres') THEN
      RAISE EXCEPTION 'Permiso denegado: Solo el usuario Soporte (SUPERADMIN) puede cambiar el rol de un Administrador.';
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

-- 4. Restaurar políticas RLS originales de public.profiles (20260907000001 + 20261002000000)
DROP POLICY IF EXISTS profiles_select_policy ON public.profiles;
CREATE POLICY profiles_select_policy ON public.profiles
  FOR SELECT USING (
    id = auth.uid() OR public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')
  );

DROP POLICY IF EXISTS profiles_insert_policy ON public.profiles;
CREATE POLICY profiles_insert_policy ON public.profiles
  FOR INSERT WITH CHECK (
    public.get_user_role() = 'SUPERADMIN'
    OR (public.get_user_role() = 'ADMIN' AND role NOT IN ('SUPERADMIN'))
    OR (public.get_user_role() = 'SUPERVISOR' AND role IN ('OPERATOR', 'DRIVER', 'CLIENT_USER'))
  );

DROP POLICY IF EXISTS profiles_update_policy ON public.profiles;
CREATE POLICY profiles_update_policy ON public.profiles
  FOR UPDATE USING (
    id = auth.uid()
    OR public.get_user_role() = 'SUPERADMIN'
    OR (public.get_user_role() = 'ADMIN' AND role NOT IN ('SUPERADMIN', 'ADMIN'))
    OR (public.get_user_role() = 'SUPERVISOR' AND role IN ('OPERATOR', 'DRIVER', 'CLIENT_USER'))
  ) WITH CHECK (
    (id = auth.uid() AND role = public.get_user_role())
    OR public.get_user_role() = 'SUPERADMIN'
    OR (public.get_user_role() = 'ADMIN' AND role NOT IN ('SUPERADMIN', 'ADMIN'))
    OR (public.get_user_role() = 'SUPERVISOR' AND role IN ('OPERATOR', 'DRIVER', 'CLIENT_USER'))
  );

DROP POLICY IF EXISTS profiles_delete_policy ON public.profiles;
CREATE POLICY profiles_delete_policy ON public.profiles
  FOR DELETE USING (
    public.get_user_role() = 'SUPERADMIN'
    AND role != 'SUPERADMIN'
  );

-- 5. Remover funciones auxiliares nuevas (sin destruir tablas/columnas con datos históricos)
DROP FUNCTION IF EXISTS public.apply_user_lifecycle_mutation(UUID, UUID, TEXT, BOOLEAN, TEXT, BOOLEAN, TEXT, BOOLEAN, TEXT, TEXT, TEXT, JSONB);
DROP FUNCTION IF EXISTS public.get_driver_display_names(TEXT);
DROP FUNCTION IF EXISTS public.is_active_account();

COMMIT;
