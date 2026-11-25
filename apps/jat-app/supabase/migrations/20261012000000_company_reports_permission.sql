-- ===================================================
-- MIGRATION: 20261012000000_company_reports_permission.sql
-- PURPOSE: Add granular per-company report permission flag to public.companies
-- AUTHORIZED: Phase 1 - Corporate Portal Access & Foundation
-- DEFAULT VALUE: reports_enabled = false
-- ===================================================

-- 1. ADD COLUMN reports_enabled TO public.companies
ALTER TABLE public.companies
  ADD COLUMN IF NOT EXISTS reports_enabled BOOLEAN NOT NULL DEFAULT false;

COMMENT ON COLUMN public.companies.reports_enabled IS
'Indica si la empresa cliente está autorizada a consultar el módulo de reportes analíticos de consumo en el portal corporativo. Por defecto deshabilitado (false).';

-- 2. NOTIFY POSTGREST SCHEMA CACHE RELOAD
NOTIFY pgrst, 'reload schema';
