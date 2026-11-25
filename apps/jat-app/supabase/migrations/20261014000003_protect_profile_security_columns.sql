-- ============================================================================
-- MIGRATION: 20261014000003_protect_profile_security_columns.sql
-- PURPOSE: Blindar las columnas must_change_password y password_changed_at en el motor
--          para evitar que un cliente autenticado las modifique directamente vía PostgREST.
-- AUTHORIZED: Fase 2 - Backend de Credenciales Corporativas (Protección de Estado RLS)
-- ============================================================================

-- 1. Función trigger para proteger columnas críticas de credenciales
CREATE OR REPLACE FUNCTION public.protect_profile_security_columns()
RETURNS TRIGGER AS $$
DECLARE
    v_jwt_role TEXT;
BEGIN
    -- Comprobar si se intentan alterar las columnas de seguridad de contraseña
    IF (NEW.must_change_password IS DISTINCT FROM OLD.must_change_password 
        OR NEW.password_changed_at IS DISTINCT FROM OLD.password_changed_at) THEN
        
        -- Obtener rol del JWT en Supabase PostgREST
        v_jwt_role := COALESCE(auth.jwt() ->> 'role', '');

        -- Caso A: Petición PostgREST proveniente del backend autorizado con Service Role
        IF v_jwt_role = 'service_role' THEN
            RETURN NEW;
        END IF;

        -- Caso B: Mantenimiento administrativo directo en motor SQL (sin JWT de PostgREST)
        IF v_jwt_role = '' AND session_user IN ('postgres', 'supabase_admin') THEN
            RETURN NEW;
        END IF;

        -- Bloqueo estricto para cualquier otro contexto (clientes PostgREST authenticated, anon, etc.)
        RAISE EXCEPTION 'Permiso denegado: Las columnas de seguridad de credenciales en public.profiles son gestionadas exclusivamente por el backend del sistema.'
            USING ERRCODE = '42501';
    END IF;

    -- Actualizaciones ordinarias de perfil sin modificación de credenciales
    RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = public, pg_temp;

-- 2. Asignar permisos de ejecución estrictos
REVOKE EXECUTE ON FUNCTION public.protect_profile_security_columns() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.protect_profile_security_columns() TO authenticated, service_role, postgres;

-- 3. Crear el trigger ANTES de actualización en public.profiles
DROP TRIGGER IF EXISTS trg_protect_profile_security_columns ON public.profiles;

CREATE TRIGGER trg_protect_profile_security_columns
    BEFORE UPDATE ON public.profiles
    FOR EACH ROW
    EXECUTE FUNCTION public.protect_profile_security_columns();

COMMENT ON FUNCTION public.protect_profile_security_columns() IS
    'Garantiza que must_change_password y password_changed_at solo puedan ser alterados mediante el backend con Service Role o mantenimiento DBA directo.';
