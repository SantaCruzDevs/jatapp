-- ============================================================================
-- MIGRATION: 20261115000001_adm_01_user_permissions_hardening.sql
-- PURPOSE: Hardening de integridad relacional en public.user_permissions.
--          Impide la asignación de permisos incompatibles o inyecciones arbitrarias.
--          Protege absolutamente al usuario Soporte (SUPERADMIN) y a las configuraciones
--          del sistema (*_CFG:*).
--          Garantiza ejecución atómica transaccional y protección pre-flight contra colisiones.
-- AUTHORIZED: ADM-01 — Preparación local para revisión previa.
-- ============================================================================

BEGIN;

-- 0. Comprobación Pre-flight: Protección contra objetos preexistentes
DO $$
BEGIN
    -- Comprobar si las funciones ya existen previamente
    IF EXISTS (
        SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = 'validate_user_permission_assignment'
    ) THEN
        RAISE EXCEPTION 'Conflicto de migración ADM-01: La función public.validate_user_permission_assignment ya existe previamente en la base de datos. Se aborta la migración para evitar sobrescrituras accidentales.'
            USING ERRCODE = '42710';
    END IF;

    IF EXISTS (
        SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = 'protect_user_permission_revocation'
    ) THEN
        RAISE EXCEPTION 'Conflicto de migración ADM-01: La función public.protect_user_permission_revocation ya existe previamente en la base de datos. Se aborta la migración para evitar sobrescrituras accidentales.'
            USING ERRCODE = '42710';
    END IF;

    -- Comprobar si los triggers ya existen previamente en public.user_permissions
    IF EXISTS (
        SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = 'user_permissions' AND t.tgname = 'trg_validate_user_permission_assignment'
    ) THEN
        RAISE EXCEPTION 'Conflicto de migración ADM-01: El trigger trg_validate_user_permission_assignment ya existe previamente en public.user_permissions. Se aborta la migración.'
            USING ERRCODE = '42710';
    END IF;

    IF EXISTS (
        SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = 'user_permissions' AND t.tgname = 'trg_protect_user_permission_revocation'
    ) THEN
        RAISE EXCEPTION 'Conflicto de migración ADM-01: El trigger trg_protect_user_permission_revocation ya existe previamente en public.user_permissions. Se aborta la migración.'
            USING ERRCODE = '42710';
    END IF;
END $$;

-- 1. Función de validación de asignación de permisos
CREATE FUNCTION public.validate_user_permission_assignment()
RETURNS TRIGGER AS $$
DECLARE
    v_target_role VARCHAR;
    v_requester_role VARCHAR;
    v_is_system_config BOOLEAN;
BEGIN
    -- Detectar si la operación involucra una clave de configuración interna del sistema (*_CFG:*)
    -- En INSERT se evalúa NEW; en UPDATE se evalúa tanto NEW como OLD para impedir conversión de claves
    IF TG_OP = 'UPDATE' THEN
        v_is_system_config := (NEW.permission_key LIKE '%\_CFG:%' OR OLD.permission_key LIKE '%\_CFG:%');
    ELSE
        v_is_system_config := (NEW.permission_key LIKE '%\_CFG:%');
    END IF;

    -- Las configuraciones de sistema solo pueden ser registradas o modificadas por service_role o sesión administrativa postgres/service_role directa
    IF v_is_system_config THEN
        IF COALESCE(auth.jwt() ->> 'role', '') = 'service_role'
           OR (auth.jwt() IS NULL AND session_user IN ('postgres', 'service_role')) THEN
            RETURN NEW;
        ELSE
            RAISE EXCEPTION 'Permiso denegado: No se permite registrar ni modificar claves de configuración global del sistema como permisos de usuario.'
                USING ERRCODE = '42501';
        END IF;
    END IF;

    -- Obtener rol del usuario destino
    SELECT role INTO v_target_role
    FROM public.profiles
    WHERE id = NEW.profile_id;

    IF v_target_role IS NULL THEN
        RAISE EXCEPTION 'Usuario destino inexistente en public.profiles.'
            USING ERRCODE = '23503';
    END IF;

    -- Regla 1: SUPERADMIN es inmutable y no recibe permisos granulares
    IF v_target_role = 'SUPERADMIN' THEN
        RAISE EXCEPTION 'Permiso denegado: El usuario Soporte (SUPERADMIN) posee privilegios totales inmutables y no admite asignación de permisos granulares.'
            USING ERRCODE = '42501';
    END IF;

    -- Regla 2: DRIVER y CLIENT_USER no admiten permisos granulares
    IF v_target_role IN ('DRIVER', 'CLIENT_USER') THEN
        RAISE EXCEPTION 'Permiso denegado: Los roles % no admiten permisos granulares por arquitectura de aislamiento de datos.', v_target_role
            USING ERRCODE = '42501';
    END IF;

    -- Regla 3: Whitelist de permisos válidos del catálogo
    IF NEW.permission_key NOT IN ('financial_balances.view', 'tickets.cancel', 'rides.reassign') THEN
        RAISE EXCEPTION 'Clave de permiso no válida: %. Solo se admiten claves del catálogo oficial.', NEW.permission_key
            USING ERRCODE = '22023';
    END IF;

    -- Regla 4: Compatibilidad estricta por rol
    IF v_target_role = 'OPERATOR' AND NEW.permission_key = 'financial_balances.view' THEN
        RAISE EXCEPTION 'Incompatibilidad de rol: El permiso financial_balances.view solo es aplicable a SUPERVISOR.'
            USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- 2. Función de protección contra revocación indebida
CREATE FUNCTION public.protect_user_permission_revocation()
RETURNS TRIGGER AS $$
DECLARE
    v_is_system_config BOOLEAN;
BEGIN
    v_is_system_config := (OLD.permission_key LIKE '%\_CFG:%');

    -- Impedir revocación de configuraciones globales desde PostgREST ordinario
    IF v_is_system_config THEN
        IF COALESCE(auth.jwt() ->> 'role', '') = 'service_role'
           OR (auth.jwt() IS NULL AND session_user IN ('postgres', 'service_role')) THEN
            RETURN OLD;
        ELSE
            RAISE EXCEPTION 'Permiso denegado: Las claves de configuración global del sistema están protegidas y no pueden ser revocadas.'
                USING ERRCODE = '42501';
        END IF;
    END IF;

    RETURN OLD;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- 3. Asignar permisos y crear triggers
REVOKE EXECUTE ON FUNCTION public.validate_user_permission_assignment() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.validate_user_permission_assignment() TO authenticated, service_role, postgres;

REVOKE EXECUTE ON FUNCTION public.protect_user_permission_revocation() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.protect_user_permission_revocation() TO authenticated, service_role, postgres;

CREATE TRIGGER trg_validate_user_permission_assignment
    BEFORE INSERT OR UPDATE ON public.user_permissions
    FOR EACH ROW
    EXECUTE FUNCTION public.validate_user_permission_assignment();

CREATE TRIGGER trg_protect_user_permission_revocation
    BEFORE DELETE ON public.user_permissions
    FOR EACH ROW
    EXECUTE FUNCTION public.protect_user_permission_revocation();

COMMENT ON FUNCTION public.validate_user_permission_assignment() IS
    'Garantiza en el motor PostgreSQL que solo se concedan permisos compatibles según el rol del usuario destino.';

COMMIT;
