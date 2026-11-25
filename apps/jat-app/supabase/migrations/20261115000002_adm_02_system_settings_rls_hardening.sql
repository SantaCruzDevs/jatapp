-- ============================================================================
-- MIGRATION: 20261115000002_adm_02_system_settings_rls_hardening.sql
-- PURPOSE: Hardening de políticas RLS sobre public.system_settings para restringir
--          escritura de ALLOW_ADMIN_BACKUP exclusivamente a SUPERADMIN (Soporte).
--          Exige existencia previa de public.system_settings y valida de forma exacta
--          su política RLS estándar (cmd, roles, permissive, qual, with_check).
--          Siembra el registro de configuración ALLOW_ADMIN_BACKUP = 'false'.
--          Crea y blinda public.system_backups con acceso condicional para ADMIN.
--          Garantiza ejecución atómica transaccional y protección pre-flight contra colisiones.
-- AUTHORIZED: ADM-02 — Implementación simplificada y robusta.
-- ============================================================================

BEGIN;

-- 0. Comprobación Pre-flight: Protección estricta contra colisión y validación estructural
DO $$
DECLARE
    v_admin_pol RECORD;
    v_norm_qual TEXT;
    v_norm_check TEXT;
BEGIN
    -- 1. Exigir que public.system_settings exista previamente como tabla arquitectural
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'system_settings'
    ) THEN
        RAISE EXCEPTION 'Conflicto de migración ADM-02: La tabla public.system_settings no existe en la base de datos. Se aborta la migración porque dicha tabla es un prerrequisito estructural del proyecto.'
            USING ERRCODE = '42P01';
    END IF;

    -- 2. Comprobar que ALLOW_ADMIN_BACKUP no exista previamente en public.system_settings
    IF EXISTS (
        SELECT 1 FROM public.system_settings
        WHERE key = 'ALLOW_ADMIN_BACKUP'
    ) THEN
        RAISE EXCEPTION 'Conflicto de migración ADM-02: El parámetro ALLOW_ADMIN_BACKUP ya existe previamente en public.system_settings. Se aborta la migración para no sobrescribir ni comprometer una configuración preexistente.'
            USING ERRCODE = '42710';
    END IF;

    -- 3. Comprobar que las políticas select y write de ADM-02 no existan previamente
    IF EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'public' AND tablename = 'system_settings' AND policyname = 'system_settings_select_policy'
    ) THEN
        RAISE EXCEPTION 'Conflicto de migración ADM-02: La política public.system_settings.system_settings_select_policy ya existe previamente. Se aborta la migración.'
            USING ERRCODE = '42710';
    END IF;

    IF EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'public' AND tablename = 'system_settings' AND policyname = 'system_settings_write_policy'
    ) THEN
        RAISE EXCEPTION 'Conflicto de migración ADM-02: La política public.system_settings.system_settings_write_policy ya existe previamente. Se aborta la migración.'
            USING ERRCODE = '42710';
    END IF;

    -- 4. Comprobar que system_settings_admin_policy exista y coincida EXACTAMENTE con el estándar aprobado
    SELECT * INTO v_admin_pol
    FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'system_settings' AND policyname = 'system_settings_admin_policy';

    IF v_admin_pol IS NULL THEN
        RAISE EXCEPTION 'Conflicto de migración ADM-02: La política estándar public.system_settings.system_settings_admin_policy no fue encontrada. Se aborta la migración.'
            USING ERRCODE = '42P17';
    END IF;

    -- Validación exacta de cmd, permissive y roles
    IF v_admin_pol.cmd != 'ALL' THEN
        RAISE EXCEPTION 'Conflicto de migración ADM-02: La política system_settings_admin_policy tiene cmd "%" (esperado: ALL). Se aborta la migración.', v_admin_pol.cmd
            USING ERRCODE = '42P17';
    END IF;

    IF v_admin_pol.permissive != 'PERMISSIVE' THEN
        RAISE EXCEPTION 'Conflicto de migración ADM-02: La política system_settings_admin_policy tiene permissive "%" (esperado: PERMISSIVE). Se aborta la migración.', v_admin_pol.permissive
            USING ERRCODE = '42P17';
    END IF;

    IF NOT ('public' = ANY(v_admin_pol.roles) AND array_length(v_admin_pol.roles, 1) = 1) THEN
        RAISE EXCEPTION 'Conflicto de migración ADM-02: La política system_settings_admin_policy tiene roles "%" (esperado: {public}). Se aborta la migración.', v_admin_pol.roles
            USING ERRCODE = '42P17';
    END IF;

    -- Normalización canónica para comparación exacta de qual y with_check
    v_norm_qual := lower(v_admin_pol.qual);
    v_norm_qual := regexp_replace(v_norm_qual, '::character\s+varying', '', 'gi');
    v_norm_qual := regexp_replace(v_norm_qual, '::[a-z0-9_]+(\[\])?', '', 'gi');
    v_norm_qual := regexp_replace(v_norm_qual, '(\s+|\(|\)|public\.)', '', 'gi');

    v_norm_check := lower(v_admin_pol.with_check);
    v_norm_check := regexp_replace(v_norm_check, '::character\s+varying', '', 'gi');
    v_norm_check := regexp_replace(v_norm_check, '::[a-z0-9_]+(\[\])?', '', 'gi');
    v_norm_check := regexp_replace(v_norm_check, '(\s+|\(|\)|public\.)', '', 'gi');

    IF v_norm_qual NOT IN ('get_user_role=anyarray[''superadmin'',''admin'',''supervisor'']', 'get_user_rolein''superadmin'',''admin'',''supervisor''')
       OR v_norm_check NOT IN ('get_user_role=anyarray[''superadmin'',''admin'',''supervisor'']', 'get_user_rolein''superadmin'',''admin'',''supervisor''') THEN
        RAISE EXCEPTION 'Conflicto de migración ADM-02: La política system_settings_admin_policy no coincide con la definición exacta aprobada en 20261003000001 (qual: %, with_check: %). Se aborta la migración para no sobrescribir configuraciones de seguridad personalizadas.',
            v_admin_pol.qual, v_admin_pol.with_check
            USING ERRCODE = '42P17';
    END IF;

    -- 5. Comprobar si public.system_backups ya existe previamente
    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'system_backups'
    ) THEN
        RAISE EXCEPTION 'Conflicto de migración ADM-02: La tabla public.system_backups ya existe previamente en la base de datos. Se aborta la migración para no reutilizar ni eliminar accidentalmente una tabla preexistente.'
            USING ERRCODE = '42P07';
    END IF;

    -- 6. Comprobar si los índices de backups ya están ocupados por otros objetos
    IF EXISTS (
        SELECT 1 FROM pg_indexes
        WHERE schemaname = 'public' AND indexname = 'idx_system_backups_type'
    ) THEN
        RAISE EXCEPTION 'Conflicto de migración ADM-02: El índice public.idx_system_backups_type ya existe previamente. Se aborta la migración para evitar colisiones.'
            USING ERRCODE = '42P07';
    END IF;

    IF EXISTS (
        SELECT 1 FROM pg_indexes
        WHERE schemaname = 'public' AND indexname = 'idx_system_backups_created'
    ) THEN
        RAISE EXCEPTION 'Conflicto de migración ADM-02: El índice public.idx_system_backups_created ya existe previamente. Se aborta la migración para evitar colisiones.'
            USING ERRCODE = '42P07';
    END IF;

    -- 7. Comprobar si la función exclusiva de updated_at ya existe previamente
    IF EXISTS (
        SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = 'handle_system_settings_updated_at'
    ) THEN
        RAISE EXCEPTION 'Conflicto de migración ADM-02: La función public.handle_system_settings_updated_at ya existe previamente. Se aborta la migración.'
            USING ERRCODE = '42710';
    END IF;

    -- 8. Comprobar si el trigger ya existe previamente en public.system_settings
    IF EXISTS (
        SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = 'system_settings' AND t.tgname = 'trg_system_settings_updated_at'
    ) THEN
        RAISE EXCEPTION 'Conflicto de migración ADM-02: El trigger trg_system_settings_updated_at ya existe previamente en public.system_settings. Se aborta la migración.'
            USING ERRCODE = '42710';
    END IF;
END $$;

-- 1. Trigger exclusivo para auto-actualización de updated_at en public.system_settings (tabla preexistente verificada)
CREATE FUNCTION public.handle_system_settings_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_system_settings_updated_at
    BEFORE UPDATE ON public.system_settings
    FOR EACH ROW
    EXECUTE FUNCTION public.handle_system_settings_updated_at();

-- 2. Sembrar el parámetro de control global ALLOW_ADMIN_BACKUP (Default: false)
-- Inserción directa garantizada por pre-flight (no existía previamente)
INSERT INTO public.system_settings (key, value, description)
VALUES ('ALLOW_ADMIN_BACKUP', 'false', 'Permitir Backup y Exportación a Administradores (Default false)');

-- 3. Blindaje de Row Level Security (RLS) en public.system_settings
ALTER TABLE public.system_settings ENABLE ROW LEVEL SECURITY;

-- Retirar política estándar preexistente verificada
DROP POLICY IF EXISTS system_settings_admin_policy ON public.system_settings;

-- Política de Lectura: Roles internos autorizados pueden consultar parámetros operativos
CREATE POLICY system_settings_select_policy ON public.system_settings
    FOR SELECT TO authenticated
    USING (
        public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')
    );

-- Política de Escritura: SUPERADMIN puede modificar todo; ADMIN y SUPERVISOR solo configuraciones no sensibles
CREATE POLICY system_settings_write_policy ON public.system_settings
    FOR ALL TO authenticated
    USING (
        public.get_user_role() = 'SUPERADMIN'
        OR (
            public.get_user_role() IN ('ADMIN', 'SUPERVISOR')
            AND key != 'ALLOW_ADMIN_BACKUP'
        )
    )
    WITH CHECK (
        public.get_user_role() = 'SUPERADMIN'
        OR (
            public.get_user_role() IN ('ADMIN', 'SUPERVISOR')
            AND key != 'ALLOW_ADMIN_BACKUP'
        )
    );

-- Privilegios efectivos en public.system_settings
REVOKE ALL ON public.system_settings FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.system_settings TO authenticated, service_role, postgres;

-- 4. Creación y blindaje de public.system_backups (verificada como nueva por pre-flight)
CREATE TABLE public.system_backups (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    backup_code VARCHAR(50) UNIQUE NOT NULL,
    backup_type VARCHAR(30) NOT NULL CHECK (backup_type IN ('technical_dump', 'administrative_export', 'pre_restore_snapshot', 'export_gestion')),
    storage_path TEXT NULL,
    file_size_bytes BIGINT NOT NULL DEFAULT 0,
    sha256_checksum VARCHAR(64) NULL,
    manifest_json JSONB NULL,
    is_permanent BOOLEAN NOT NULL DEFAULT FALSE,
    status VARCHAR(20) NOT NULL DEFAULT 'completed' CHECK (status IN ('pending', 'running', 'completed', 'failed')),
    created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL
);

CREATE INDEX idx_system_backups_type ON public.system_backups(backup_type);
CREATE INDEX idx_system_backups_created ON public.system_backups(created_at);

-- RLS en public.system_backups
ALTER TABLE public.system_backups ENABLE ROW LEVEL SECURITY;

-- Políticas de control de acceso en public.system_backups
CREATE POLICY system_backups_select_policy ON public.system_backups
    FOR SELECT TO authenticated
    USING (
        public.get_user_role() = 'SUPERADMIN'
        OR (
            public.get_user_role() = 'ADMIN'
            AND EXISTS (
                SELECT 1 FROM public.system_settings
                WHERE key = 'ALLOW_ADMIN_BACKUP' AND value = 'true'
            )
        )
    );

CREATE POLICY system_backups_insert_policy ON public.system_backups
    FOR INSERT TO authenticated
    WITH CHECK (
        public.get_user_role() = 'SUPERADMIN'
        OR (
            public.get_user_role() = 'ADMIN'
            AND EXISTS (
                SELECT 1 FROM public.system_settings
                WHERE key = 'ALLOW_ADMIN_BACKUP' AND value = 'true'
            )
        )
    );

CREATE POLICY system_backups_update_policy ON public.system_backups
    FOR UPDATE TO authenticated
    USING (public.get_user_role() = 'SUPERADMIN')
    WITH CHECK (public.get_user_role() = 'SUPERADMIN');

CREATE POLICY system_backups_delete_policy ON public.system_backups
    FOR DELETE TO authenticated
    USING (public.get_user_role() = 'SUPERADMIN');

-- Privilegios efectivos en public.system_backups
REVOKE ALL ON public.system_backups FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.system_backups TO authenticated, service_role, postgres;

-- Notificar recarga del esquema
NOTIFY pgrst, 'reload schema';

COMMIT;
