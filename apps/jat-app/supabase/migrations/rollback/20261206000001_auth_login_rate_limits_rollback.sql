-- ==============================================================================
-- ROLLBACK: 20261206000001_auth_login_rate_limits_rollback.sql
-- ==============================================================================

DROP FUNCTION IF EXISTS public.clear_login_failure_atomic(TEXT);
DROP FUNCTION IF EXISTS public.record_login_failure_atomic(TEXT, TEXT, INT, INT, INT, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public.check_login_rate_limit_atomic(TEXT, TEXT, TEXT, INT, INT, INT, INT, TIMESTAMPTZ);

DROP POLICY IF EXISTS auth_login_rate_limits_service_role_all ON public.auth_login_rate_limits;
DROP INDEX IF EXISTS public.idx_auth_login_rate_limits_expires_at;
DROP TABLE IF EXISTS public.auth_login_rate_limits;
