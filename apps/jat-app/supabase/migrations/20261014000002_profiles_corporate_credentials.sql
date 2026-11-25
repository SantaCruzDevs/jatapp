-- ============================================================================
-- MIGRATION: 20261014000002_profiles_corporate_credentials.sql
-- PURPOSE: Añadir campos de control de cambio obligatorio de contraseña en profiles
-- AUTHORIZED: Fase 1 - Preparación de Esquema y Tipos (Acceso Corporativo por NIT)
-- ============================================================================

DO $$
BEGIN
    -- 1. Verificación y adición de columna must_change_password
    IF NOT EXISTS (
        SELECT 1 
        FROM information_schema.columns 
        WHERE table_schema = 'public' 
          AND table_name = 'profiles' 
          AND column_name = 'must_change_password'
    ) THEN
        ALTER TABLE public.profiles 
            ADD COLUMN must_change_password BOOLEAN NOT NULL DEFAULT FALSE;
    ELSE
        -- Validación estricta de tipo en caso de existencia previa
        IF (
            SELECT data_type 
            FROM information_schema.columns 
            WHERE table_schema = 'public' 
              AND table_name = 'profiles' 
              AND column_name = 'must_change_password'
        ) <> 'boolean' THEN
            RAISE EXCEPTION 'La columna must_change_password existe en public.profiles pero su tipo no es BOOLEAN.';
        END IF;
    END IF;

    -- 2. Verificación y adición de columna password_changed_at
    IF NOT EXISTS (
        SELECT 1 
        FROM information_schema.columns 
        WHERE table_schema = 'public' 
          AND table_name = 'profiles' 
          AND column_name = 'password_changed_at'
    ) THEN
        ALTER TABLE public.profiles 
            ADD COLUMN password_changed_at TIMESTAMPTZ DEFAULT NULL;
    ELSE
        -- Validación estricta de tipo en caso de existencia previa
        IF (
            SELECT data_type 
            FROM information_schema.columns 
            WHERE table_schema = 'public' 
              AND table_name = 'profiles' 
              AND column_name = 'password_changed_at'
        ) NOT IN ('timestamp with time zone', 'timestamptz') THEN
            RAISE EXCEPTION 'La columna password_changed_at existe en public.profiles pero su tipo no es TIMESTAMPTZ.';
        END IF;
    END IF;
END $$;

-- 3. Documentación formal de columnas en catálogo del motor
COMMENT ON COLUMN public.profiles.must_change_password IS 
    'Flag de seguridad: indica si el usuario debe actualizar obligatoriamente su contraseña en el próximo inicio de sesión (primer ingreso o reseteo administrativo).';

COMMENT ON COLUMN public.profiles.password_changed_at IS 
    'Marca temporal oficial del último cambio de contraseña completado exitosamente por el usuario.';

-- 4. Índice parcial para optimización de consultas de seguridad
CREATE INDEX IF NOT EXISTS idx_profiles_must_change_password 
    ON public.profiles (must_change_password) 
    WHERE must_change_password = TRUE;

-- ============================================================================
-- AUDITORÍA ARQUITECTÓNICA: UNICIDAD DE NIT EN public.companies (ESTADO: RETENIDO)
-- ============================================================================
-- Se evaluó la incorporación de un índice UNIQUE parcial sobre companies(regexp_replace(nit, '\D', '', 'g')).
-- Decisión: Se retiene formalmente la aplicación del índice UNIQUE en esta migración debido a:
-- 1. Casos de valores no numéricos ('SIN NIT', 'EN TRAMITE') o cadenas vacías que normalizan a '' y colisionarían.
-- 2. Clientes corporativos multisede/sucursales que comparten el mismo NIT fiscal según la normativa comercial boliviana.
-- 3. Imposibilidad de verificar si existen duplicados activos en la base remota sin conectarse a producción.
-- Requiere ratificación comercial previa de MotoJAT para no impedir registros válidos de sucursales.
-- ============================================================================
