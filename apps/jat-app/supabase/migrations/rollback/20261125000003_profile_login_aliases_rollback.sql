-- ==============================================================================
-- ROLLBACK: 20261125000003_profile_login_aliases_rollback.sql
-- BLOQUE 3 — CHECKPOINT 1: Revierte exclusivamente los objetos creados por
--   20261125000003_profile_login_aliases.sql sin tocar profiles, auth.users,
--   companies, company_users, rides, tickets, contratos ni ledger.
-- ==============================================================================

DROP POLICY IF EXISTS profile_login_aliases_service_role_all ON public.profile_login_aliases;

DROP TRIGGER IF EXISTS trg_normalize_profile_login_alias ON public.profile_login_aliases;

DROP INDEX IF EXISTS public.idx_profile_login_aliases_company_id;
DROP INDEX IF EXISTS public.idx_profile_login_aliases_profile_id;
DROP INDEX IF EXISTS public.uq_profile_login_aliases_profile_type_norm;
DROP INDEX IF EXISTS public.uq_profile_login_aliases_active_norm;

DROP TABLE IF EXISTS public.profile_login_aliases;

DROP FUNCTION IF EXISTS public.normalize_profile_login_alias();
