-- ==============================================================================
-- SCRIPT DE ROLLBACK SIMPLIFICADO Y SEGURO:
-- apps/jat-app/supabase/migrations/rollback/20261115000001_adm_01_user_permissions_hardening_rollback.sql
-- PROPÓSITO: Reversión total, segura y atómica de la migración 20261115000001 (ADM-01).
--            Elimina los triggers y funciones de validación instalados por ADM-01.
--            Garantizado por el pre-flight check de ADM-01 de que estos objetos fueron
--            creados exclusivamente por esta migración y no eran preexistentes.
--            No afecta filas preexistentes ni datos operativos en public.user_permissions.
-- ==============================================================================

BEGIN;

-- 1. Eliminar triggers instalados por ADM-01 en public.user_permissions
DROP TRIGGER IF EXISTS trg_validate_user_permission_assignment ON public.user_permissions;
DROP TRIGGER IF EXISTS trg_protect_user_permission_revocation ON public.user_permissions;

-- 2. Eliminar funciones instaladas por ADM-01
DROP FUNCTION IF EXISTS public.validate_user_permission_assignment();
DROP FUNCTION IF EXISTS public.protect_user_permission_revocation();

-- 3. Notificar a PostgREST
NOTIFY pgrst, 'reload schema';

COMMIT;
