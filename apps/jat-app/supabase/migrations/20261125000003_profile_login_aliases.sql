-- ==============================================================================
-- MIGRATION: 20261125000003_profile_login_aliases.sql
-- BLOQUE 3 — CHECKPOINT 1: Tabla canónica de alias de acceso (profile_login_aliases)
--   - Solo estructura de base de datos, constraints, índices, trigger de
--     normalización, RLS y permisos estrictamente restrictivos.
--   - NO realiza backfill ni modifica auth.users, profiles o company_users.
-- ==============================================================================

-- 1. Tabla public.profile_login_aliases
CREATE TABLE IF NOT EXISTS public.profile_login_aliases (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    profile_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    company_id UUID NULL REFERENCES public.companies(id) ON DELETE SET NULL,
    alias_type TEXT NOT NULL,
    alias_value TEXT NOT NULL,
    alias_normalized TEXT NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    is_legacy BOOLEAN NOT NULL DEFAULT FALSE,
    verified_at TIMESTAMPTZ NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_profile_login_aliases_type
        CHECK (alias_type IN ('NIT', 'EMAIL', 'LEGACY_SYNTHETIC')),
    CONSTRAINT chk_profile_login_aliases_value_non_empty
        CHECK (btrim(alias_value) <> ''),
    CONSTRAINT chk_profile_login_aliases_norm_non_empty
        CHECK (btrim(alias_normalized) <> '')
);

COMMENT ON TABLE public.profile_login_aliases IS
    'Mapeo canónico de alias de acceso (NIT, EMAIL, LEGACY_SYNTHETIC) hacia profiles.id. Gestionado exclusivamente por backend privilegiado (service_role).';

-- 2. Función trigger de normalización e integridad antes de INSERT/UPDATE
CREATE OR REPLACE FUNCTION public.normalize_profile_login_alias()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_norm TEXT;
    v_digits TEXT;
BEGIN
    IF NEW.alias_value IS NULL OR btrim(NEW.alias_value) = '' THEN
        RAISE EXCEPTION 'alias_value no puede ser vacío.'
            USING ERRCODE = '22023';
    END IF;

    IF NEW.alias_type = 'NIT' THEN
        v_norm := public.normalize_company_nit(NEW.alias_value);
        v_digits := regexp_replace(COALESCE(v_norm, ''), '\D', '', 'g');
        IF v_norm IS NULL OR length(v_digits) < 5 THEN
            RAISE EXCEPTION 'Alias NIT inválido: requiere al menos 5 dígitos numéricos tras normalización.'
                USING ERRCODE = '22023';
        END IF;
        NEW.alias_normalized := v_norm;
    ELSIF NEW.alias_type IN ('EMAIL', 'LEGACY_SYNTHETIC') THEN
        v_norm := NULLIF(lower(btrim(NEW.alias_value)), '');
        IF v_norm IS NULL OR position('@' IN v_norm) <= 1 OR v_norm LIKE '% %' THEN
            RAISE EXCEPTION 'Alias % inválido: formato de correo no válido.', NEW.alias_type
                USING ERRCODE = '22023';
        END IF;
        NEW.alias_normalized := v_norm;
    ELSE
        RAISE EXCEPTION 'Tipo de alias no soportado: %', NEW.alias_type
            USING ERRCODE = '22023';
    END IF;

    IF TG_OP = 'UPDATE' THEN
        NEW.updated_at := NOW();
    END IF;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.normalize_profile_login_alias() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.normalize_profile_login_alias() TO service_role, postgres;

DROP TRIGGER IF EXISTS trg_normalize_profile_login_alias ON public.profile_login_aliases;
CREATE TRIGGER trg_normalize_profile_login_alias
    BEFORE INSERT OR UPDATE ON public.profile_login_aliases
    FOR EACH ROW
    EXECUTE FUNCTION public.normalize_profile_login_alias();

-- 3. Índices únicos y de consulta
-- Impide colisiones entre aliases activos del mismo tipo y valor normalizado
CREATE UNIQUE INDEX IF NOT EXISTS uq_profile_login_aliases_active_norm
    ON public.profile_login_aliases (alias_type, alias_normalized)
    WHERE is_active = TRUE;

-- Evita duplicados idénticos para el mismo perfil
CREATE UNIQUE INDEX IF NOT EXISTS uq_profile_login_aliases_profile_type_norm
    ON public.profile_login_aliases (profile_id, alias_type, alias_normalized);

CREATE INDEX IF NOT EXISTS idx_profile_login_aliases_profile_id
    ON public.profile_login_aliases (profile_id);

CREATE INDEX IF NOT EXISTS idx_profile_login_aliases_company_id
    ON public.profile_login_aliases (company_id)
    WHERE company_id IS NOT NULL;

-- 4. Seguridad: RLS + revocación explícita de permisos SQL (defensa en profundidad)
ALTER TABLE public.profile_login_aliases ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.profile_login_aliases FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.profile_login_aliases TO service_role;

DROP POLICY IF EXISTS profile_login_aliases_service_role_all ON public.profile_login_aliases;
CREATE POLICY profile_login_aliases_service_role_all
    ON public.profile_login_aliases
    FOR ALL
    TO service_role
    USING (TRUE)
    WITH CHECK (TRUE);
