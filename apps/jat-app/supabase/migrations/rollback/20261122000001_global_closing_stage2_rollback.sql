-- ==============================================================================
-- ROLLBACK PROTEGIDO: 20261122000001_global_closing_stage2_rollback.sql
--
-- TIPO A: Rollback exclusivo para instalación de prueba SIN datos operativos.
--   Si existe al menos un movimiento en reserve_fund_movements, snapshot,
--   balance por motoquero, fuente anual o bitácora de auditoría, este script
--   ABORTA inmediatamente para impedir la pérdida silenciosa del ledger.
--   Tampoco elimina claves de system_settings que pudieran preexistir.
-- ==============================================================================

BEGIN;

DO $$
DECLARE
    v_has_data BOOLEAN := FALSE;
BEGIN
    IF to_regclass('public.reserve_fund_movements') IS NOT NULL AND EXISTS (SELECT 1 FROM public.reserve_fund_movements LIMIT 1) THEN
        v_has_data := TRUE;
    END IF;
    IF to_regclass('public.period_closing_snapshots') IS NOT NULL AND EXISTS (SELECT 1 FROM public.period_closing_snapshots LIMIT 1) THEN
        v_has_data := TRUE;
    END IF;
    IF to_regclass('public.period_closing_driver_balances') IS NOT NULL AND EXISTS (SELECT 1 FROM public.period_closing_driver_balances LIMIT 1) THEN
        v_has_data := TRUE;
    END IF;
    IF to_regclass('public.annual_closing_sources') IS NOT NULL AND EXISTS (SELECT 1 FROM public.annual_closing_sources LIMIT 1) THEN
        v_has_data := TRUE;
    END IF;
    IF to_regclass('public.period_closing_audit_log') IS NOT NULL AND EXISTS (SELECT 1 FROM public.period_closing_audit_log LIMIT 1) THEN
        v_has_data := TRUE;
    END IF;
    IF to_regclass('public.global_closing_idempotency_log') IS NOT NULL AND EXISTS (SELECT 1 FROM public.global_closing_idempotency_log LIMIT 1) THEN
        v_has_data := TRUE;
    END IF;
    IF to_regclass('public.period_closings') IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.period_closings
        WHERE closing_type = 'ANNUAL'
           OR version_number > 1
           OR status IN ('DRAFT', 'VALIDATED', 'REOPENED')
           OR candidate_snapshot IS NOT NULL
        LIMIT 1
    ) THEN
        v_has_data := TRUE;
    END IF;

    IF v_has_data THEN
        RAISE EXCEPTION 'ROLLBACK ABORTADO: Existen datos financieros registrados en los ledgers de Etapa 2. Utilice el procedimiento de recuperación forward-only (Tipo B).'
            USING ERRCODE = '42501';
    END IF;
END $$;

DROP FUNCTION IF EXISTS public.get_global_closing_history(INTEGER, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.execute_annual_closing_atomic(UUID, TEXT);
DROP FUNCTION IF EXISTS public.validate_annual_closing_atomic(UUID, TEXT);
DROP FUNCTION IF EXISTS public.prepare_annual_closing_atomic(INTEGER, TEXT);
DROP FUNCTION IF EXISTS public.reopen_global_closing_atomic(UUID, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.execute_monthly_closing_atomic(UUID, TEXT);
DROP FUNCTION IF EXISTS public.invalidate_validated_closing_atomic(UUID, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.validate_monthly_closing_atomic(UUID, TEXT);
DROP FUNCTION IF EXISTS public.prepare_monthly_closing_atomic(INTEGER, INTEGER, TEXT);
DROP FUNCTION IF EXISTS public.prepare_monthly_closing_preview(INTEGER, INTEGER);
DROP FUNCTION IF EXISTS public._compute_monthly_closing_cut(INTEGER, INTEGER, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public._build_candidate_canonical_document(UUID, TEXT, INTEGER, INTEGER, INTEGER, TIMESTAMPTZ, TEXT, JSONB, JSONB, TEXT[], JSONB);
DROP FUNCTION IF EXISTS public.register_reserve_fund_recovery_atomic(UUID, NUMERIC, TIMESTAMPTZ, TEXT, TEXT, UUID, TEXT);
DROP FUNCTION IF EXISTS public.register_reserve_fund_advance_atomic(UUID, NUMERIC, TIMESTAMPTZ, TEXT, TEXT, UUID, TEXT);
DROP FUNCTION IF EXISTS public.register_reserve_fund_contribution_atomic(NUMERIC, TIMESTAMPTZ, TEXT, TEXT, UUID, TEXT);
DROP FUNCTION IF EXISTS public._register_reserve_fund_movement_atomic(TEXT, TEXT, NUMERIC, TIMESTAMPTZ, TEXT, TEXT, UUID, UUID, TEXT);
DROP FUNCTION IF EXISTS public.resolve_global_closing_bounds(TEXT, INTEGER, INTEGER);

DROP TRIGGER IF EXISTS trg_protect_period_closings_lifecycle ON public.period_closings;
DROP FUNCTION IF EXISTS public.protect_period_closings_lifecycle();

DROP TRIGGER IF EXISTS trg_immutable_reserve_fund_movements ON public.reserve_fund_movements;
DROP TRIGGER IF EXISTS trg_immutable_period_closing_audit_log ON public.period_closing_audit_log;
DROP TRIGGER IF EXISTS trg_immutable_annual_closing_sources ON public.annual_closing_sources;
DROP TRIGGER IF EXISTS trg_immutable_period_closing_driver_balances ON public.period_closing_driver_balances;
DROP TRIGGER IF EXISTS trg_immutable_period_closing_snapshots ON public.period_closing_snapshots;
DROP FUNCTION IF EXISTS public.prevent_closing_artifact_mutation();

DROP TABLE IF EXISTS public.reserve_fund_movements;
DROP TABLE IF EXISTS public.period_closing_audit_log;
DROP TABLE IF EXISTS public.annual_closing_sources;
DROP TABLE IF EXISTS public.period_closing_driver_balances;
DROP TABLE IF EXISTS public.period_closing_snapshots;
DROP TABLE IF EXISTS public.global_closing_idempotency_log;

DROP POLICY IF EXISTS period_closings_select_policy ON public.period_closings;

DROP FUNCTION IF EXISTS public.has_reserve_fund_permission(TEXT);
DROP FUNCTION IF EXISTS public.has_global_closing_capability(TEXT);

DROP INDEX IF EXISTS uq_period_closings_active_annual;
DROP INDEX IF EXISTS uq_period_closings_active_monthly;
DROP INDEX IF EXISTS uq_period_closings_version;
DROP INDEX IF EXISTS uq_period_closings_code;

ALTER TABLE public.period_closings
    DROP CONSTRAINT IF EXISTS chk_period_closings_reopen_audit,
    DROP CONSTRAINT IF EXISTS chk_period_closings_validated_candidate,
    DROP CONSTRAINT IF EXISTS chk_period_closings_reserve_status,
    DROP CONSTRAINT IF EXISTS chk_period_closings_version_positive,
    DROP CONSTRAINT IF EXISTS chk_period_closings_status,
    DROP CONSTRAINT IF EXISTS chk_period_closings_year_month,
    DROP CONSTRAINT IF EXISTS chk_period_closings_type;

ALTER TABLE public.period_closings
    DROP COLUMN IF EXISTS has_unknown_void_dates,
    DROP COLUMN IF EXISTS reserve_fund_integration_status,
    DROP COLUMN IF EXISTS preview_payload,
    DROP COLUMN IF EXISTS reconciliation_report,
    DROP COLUMN IF EXISTS reconciliation_passed,
    DROP COLUMN IF EXISTS source_month_version_keys,
    DROP COLUMN IF EXISTS candidate_snapshot_sha256,
    DROP COLUMN IF EXISTS candidate_source_keys,
    DROP COLUMN IF EXISTS candidate_driver_balances,
    DROP COLUMN IF EXISTS candidate_snapshot,
    DROP COLUMN IF EXISTS invalidation_reason,
    DROP COLUMN IF EXISTS invalidated_by,
    DROP COLUMN IF EXISTS invalidated_at,
    DROP COLUMN IF EXISTS reopen_reason,
    DROP COLUMN IF EXISTS reopened_by,
    DROP COLUMN IF EXISTS reopened_at,
    DROP COLUMN IF EXISTS executed_by,
    DROP COLUMN IF EXISTS executed_at,
    DROP COLUMN IF EXISTS validated_by,
    DROP COLUMN IF EXISTS validated_at,
    DROP COLUMN IF EXISTS prepared_by,
    DROP COLUMN IF EXISTS prepared_at,
    DROP COLUMN IF EXISTS cutoff_mvcc_snapshot,
    DROP COLUMN IF EXISTS cutoff_recorded_at,
    DROP COLUMN IF EXISTS previous_version_id,
    DROP COLUMN IF EXISTS status,
    DROP COLUMN IF EXISTS closing_code,
    DROP COLUMN IF EXISTS version_number,
    DROP COLUMN IF EXISTS period_key,
    DROP COLUMN IF EXISTS period_month,
    DROP COLUMN IF EXISTS period_year,
    DROP COLUMN IF EXISTS closing_type;

-- Nota: NO se eliminan GLOBAL_CLOSING_OPENING_MONTH ni GLOBAL_CLOSING_RESERVE_INTEGRATED
-- de public.system_settings para no destruir configuraciones preexistentes o editadas.

COMMIT;
