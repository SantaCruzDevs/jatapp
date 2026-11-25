-- ==============================================================================
-- SCRIPT DE ROLLBACK SIMPLIFICADO Y SEGURO:
-- apps/jat-app/supabase/migrations/rollback/20261115000002_adm_02_system_settings_rls_hardening_rollback.sql
-- PROPÓSITO: Reversión limpia y atómica de la migración 20261115000002 (ADM-02).
--            Retira exclusivamente los objetos creados por esta migración:
--            1. Retira la tabla public.system_backups de forma RESTRICTIVA (sin CASCADE)
--               para abortar si surgieran dependencias ajenas inesperadas.
--            2. Retira las políticas RLS de ADM-02 en public.system_settings y restaura
--               la política administrativa estándar aprobada por el proyecto:
--               (system_settings_admin_policy, proveniente de 20261003000001_deploy_company_financial_rpcs.sql:35-37).
--            3. Elimina el parámetro ALLOW_ADMIN_BACKUP sembrado por ADM-02.
--            4. Elimina la función y trigger exclusivos handle_system_settings_updated_at.
--            5. Preserva intacta la tabla public.system_settings y sus configuraciones operativas
--               (COMPANY_CREDIT_ENABLED, SETTLEMENT_PRE_SETTLEMENTS_ENABLED, etc.).
-- ==============================================================================

BEGIN;

-- 1. Revertir public.system_backups (creada exclusivamente por ADM-02)
DROP POLICY IF EXISTS system_backups_select_policy ON public.system_backups;
DROP POLICY IF EXISTS system_backups_insert_policy ON public.system_backups;
DROP POLICY IF EXISTS system_backups_update_policy ON public.system_backups;
DROP POLICY IF EXISTS system_backups_delete_policy ON public.system_backups;

DROP INDEX IF EXISTS public.idx_system_backups_type;
DROP INDEX IF EXISTS public.idx_system_backups_created;

-- Eliminación restrictiva sin CASCADE: aborta si existen dependencias ajenas inesperadas
DROP TABLE IF EXISTS public.system_backups RESTRICT;

-- 2. Revertir public.system_settings (preservando la tabla preexistente y sus datos operativos)
-- Eliminar políticas de ADM-02
DROP POLICY IF EXISTS system_settings_select_policy ON public.system_settings;
DROP POLICY IF EXISTS system_settings_write_policy ON public.system_settings;

-- Restaurar política administrativa estándar aprobada por el proyecto:
-- Idéntica a 20261003000001_deploy_company_financial_rpcs.sql:35-37 (sin TO authenticated, por defecto PUBLIC)
CREATE POLICY system_settings_admin_policy ON public.system_settings
    FOR ALL USING (public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR'))
    WITH CHECK (public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR'));

-- Eliminar el parámetro sembrado por ADM-02
DELETE FROM public.system_settings WHERE key = 'ALLOW_ADMIN_BACKUP';

-- Eliminar trigger y función exclusivos creados por ADM-02
DROP TRIGGER IF EXISTS trg_system_settings_updated_at ON public.system_settings;
DROP FUNCTION IF EXISTS public.handle_system_settings_updated_at();

-- 3. Notificar recarga de esquema a PostgREST
NOTIFY pgrst, 'reload schema';

COMMIT;
