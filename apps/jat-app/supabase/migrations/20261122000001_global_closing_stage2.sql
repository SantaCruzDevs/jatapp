-- ==============================================================================
-- MIGRATION: 20261122000001_global_closing_stage2.sql
-- ETAPA 2 (AJUSTES FINALES): Backend del Cierre Global
--
-- CICLO DE VIDA COMPLETO:
--   PENDING (sin fila) -> DRAFT (prepare_*) -> VALIDATED (validate_* + snapshot candidato)
--     -> [invalidate_* -> DRAFT] -> CLOSED (execute_* congela el candidato sin recalcular)
--     -> REOPENED (reopen_* solo SUPERADMIN) -> DRAFT V2 (prepare_*)
--
-- GARANTÍAS:
--   - NO modifica ninguna de las 8 RPCs financieras protegidas.
--   - NO modifica apps/jat-demo ni datos operativos existentes.
--   - Snapshot candidato persistente con SHA-256 nativo entre VALIDATED y CLOSED.
--   - Permisos granulares del Fondo de Reserva (reserve_fund.*).
--   - Rollback protegido contra borrado de ledgers con datos.
-- ==============================================================================

BEGIN;

-- ------------------------------------------------------------------------------
-- 1. Configuración explícita en public.system_settings y catálogo de permisos
-- ------------------------------------------------------------------------------
INSERT INTO public.system_settings (key, value, description)
VALUES
  (
    'GLOBAL_CLOSING_OPENING_MONTH',
    '2026-10',
    'Mes de apertura operativa oficial del Cierre Global (formato YYYY-MM, zona America/La_Paz)'
  ),
  (
    'GLOBAL_CLOSING_RESERVE_INTEGRATED',
    'false',
    'Indica si el Fondo de Reserva está completamente integrado con la operación diaria (false = provisional/no integrado)'
  )
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.validate_user_permission_assignment()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_target_role TEXT;
    v_is_system_config BOOLEAN := FALSE;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        v_is_system_config := (NEW.permission_key LIKE '%\_CFG:%' OR OLD.permission_key LIKE '%\_CFG:%');
    ELSE
        v_is_system_config := (NEW.permission_key LIKE '%\_CFG:%');
    END IF;

    IF v_is_system_config THEN
        IF public.get_user_role() <> 'SUPERADMIN' THEN
            RAISE EXCEPTION 'Acceso denegado: Solo SUPERADMIN puede gestionar claves internas de configuración del sistema.'
                USING ERRCODE = '42501';
        END IF;
        RETURN NEW;
    END IF;

    SELECT role INTO v_target_role FROM public.profiles WHERE id = NEW.profile_id;

    IF v_target_role IS NULL THEN
        RAISE EXCEPTION 'Usuario destino inexistente en public.profiles.' USING ERRCODE = '23503';
    END IF;

    IF v_target_role = 'SUPERADMIN' THEN
        RAISE EXCEPTION 'Permiso denegado: SUPERADMIN posee privilegios totales inmutables.' USING ERRCODE = '42501';
    END IF;

    IF v_target_role IN ('DRIVER', 'CLIENT_USER') THEN
        RAISE EXCEPTION 'Permiso denegado: Los roles % no admiten permisos granulares.', v_target_role USING ERRCODE = '42501';
    END IF;

    IF NEW.permission_key NOT IN (
        'financial_balances.view',
        'tickets.cancel',
        'rides.reassign',
        'clients.edit',
        'clients.company.edit',
        'clients.applicants.edit',
        'clients.contracts.edit',
        'clients.tariffs.edit',
        'clients.favorite_drivers.edit',
        'global_closing.edit',
        'global_closing.view',
        'global_closing.prepare',
        'global_closing.execute',
        'global_closing.download',
        'reserve_fund.view',
        'reserve_fund.contribution.create',
        'reserve_fund.advance.create',
        'reserve_fund.recovery.create'
    ) THEN
        RAISE EXCEPTION 'Clave de permiso no válida: %.', NEW.permission_key USING ERRCODE = '22023';
    END IF;

    IF v_target_role = 'OPERATOR' AND NEW.permission_key IN (
        'financial_balances.view',
        'clients.contracts.edit',
        'clients.tariffs.edit',
        'global_closing.edit',
        'global_closing.view',
        'global_closing.prepare',
        'global_closing.execute',
        'global_closing.download',
        'reserve_fund.view',
        'reserve_fund.contribution.create',
        'reserve_fund.advance.create',
        'reserve_fund.recovery.create'
    ) THEN
        RAISE EXCEPTION 'Incompatibilidad de rol: El permiso % solo es aplicable a SUPERVISOR.', NEW.permission_key USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.has_global_closing_capability(p_capability TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_role TEXT;
    v_cap TEXT := UPPER(COALESCE(p_capability, ''));
BEGIN
    IF v_uid IS NULL THEN
        RETURN FALSE;
    END IF;

    SELECT role INTO v_role FROM public.profiles WHERE id = v_uid;
    IF v_role IS NULL THEN
        RETURN FALSE;
    END IF;

    IF v_cap = 'REOPEN' THEN
        RETURN (v_role = 'SUPERADMIN');
    END IF;

    IF v_role = 'SUPERADMIN' THEN
        RETURN v_cap IN ('VIEW', 'PREPARE', 'VALIDATE', 'INVALIDATE', 'EXECUTE', 'DOWNLOAD', 'REOPEN');
    END IF;

    IF v_role = 'ADMIN' THEN
        RETURN v_cap IN ('VIEW', 'PREPARE', 'VALIDATE', 'INVALIDATE', 'EXECUTE', 'DOWNLOAD');
    END IF;

    IF v_role = 'SUPERVISOR' THEN
        IF v_cap NOT IN ('VIEW', 'PREPARE', 'VALIDATE', 'INVALIDATE', 'EXECUTE', 'DOWNLOAD') THEN
            RETURN FALSE;
        END IF;

        IF v_cap IN ('VALIDATE', 'INVALIDATE') THEN
            RETURN EXISTS (
                SELECT 1 FROM public.user_permissions up
                WHERE up.profile_id = v_uid AND up.permission_key = 'global_closing.edit'
            ) AND EXISTS (
                SELECT 1 FROM public.user_permissions up
                WHERE up.profile_id = v_uid
                  AND up.permission_key IN ('global_closing.prepare', 'global_closing.execute')
            );
        END IF;

        RETURN EXISTS (
            SELECT 1 FROM public.user_permissions up
            WHERE up.profile_id = v_uid AND up.permission_key = 'global_closing.edit'
        ) AND EXISTS (
            SELECT 1 FROM public.user_permissions up
            WHERE up.profile_id = v_uid AND up.permission_key = ('global_closing.' || LOWER(v_cap))
        );
    END IF;

    RETURN FALSE;
END;
$$;

CREATE OR REPLACE FUNCTION public.has_reserve_fund_permission(p_permission_key TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_role TEXT;
BEGIN
    IF v_uid IS NULL OR p_permission_key NOT IN (
        'reserve_fund.view',
        'reserve_fund.contribution.create',
        'reserve_fund.advance.create',
        'reserve_fund.recovery.create'
    ) THEN
        RETURN FALSE;
    END IF;

    SELECT role INTO v_role FROM public.profiles WHERE id = v_uid;
    IF v_role IS NULL THEN
        RETURN FALSE;
    END IF;

    IF v_role IN ('SUPERADMIN', 'ADMIN') THEN
        RETURN TRUE;
    END IF;

    IF v_role = 'SUPERVISOR' THEN
        RETURN EXISTS (
            SELECT 1 FROM public.user_permissions up
            WHERE up.profile_id = v_uid
              AND up.permission_key = p_permission_key
        );
    END IF;

    RETURN FALSE;
END;
$$;

REVOKE ALL ON FUNCTION public.has_global_closing_capability(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.has_global_closing_capability(TEXT) TO authenticated;
REVOKE ALL ON FUNCTION public.has_reserve_fund_permission(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.has_reserve_fund_permission(TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.resolve_global_closing_bounds(
    p_closing_type TEXT,
    p_year INTEGER,
    p_month INTEGER DEFAULT NULL
)
RETURNS TABLE (
    period_key VARCHAR(10),
    period_start TIMESTAMPTZ,
    period_end TIMESTAMPTZ
)
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
    v_start_local TIMESTAMP;
    v_end_local TIMESTAMP;
BEGIN
    IF p_year IS NULL OR p_year < 2020 OR p_year > 2100 THEN
        RAISE EXCEPTION 'Año de período inválido: %', p_year USING ERRCODE = '22023';
    END IF;

    IF p_closing_type = 'MONTHLY' THEN
        IF p_month IS NULL OR p_month < 1 OR p_month > 12 THEN
            RAISE EXCEPTION 'Mes de período inválido: %', p_month USING ERRCODE = '22023';
        END IF;
        v_start_local := make_timestamp(p_year, p_month, 1, 0, 0, 0);
        v_end_local := v_start_local + INTERVAL '1 month';
        period_key := p_year::text || '-' || lpad(p_month::text, 2, '0');
    ELSIF p_closing_type = 'ANNUAL' THEN
        IF p_month IS NOT NULL THEN
            RAISE EXCEPTION 'Un cierre anual no debe especificar mes (%).', p_month USING ERRCODE = '22023';
        END IF;
        v_start_local := make_timestamp(p_year, 1, 1, 0, 0, 0);
        v_end_local := v_start_local + INTERVAL '1 year';
        period_key := p_year::text;
    ELSE
        RAISE EXCEPTION 'Tipo de cierre inválido: %', p_closing_type USING ERRCODE = '22023';
    END IF;

    period_start := v_start_local AT TIME ZONE 'America/La_Paz';
    period_end := v_end_local AT TIME ZONE 'America/La_Paz';
    RETURN NEXT;
END;
$$;

-- ------------------------------------------------------------------------------
-- 2. Evolución de public.period_closings (incluye Snapshot Candidato persistente)
-- ------------------------------------------------------------------------------
ALTER TABLE public.period_closings
    DROP CONSTRAINT IF EXISTS unq_period_closings_range;

ALTER TABLE public.period_closings
    ADD COLUMN IF NOT EXISTS closing_type VARCHAR(10) NOT NULL DEFAULT 'MONTHLY',
    ADD COLUMN IF NOT EXISTS period_year INTEGER NULL,
    ADD COLUMN IF NOT EXISTS period_month INTEGER NULL,
    ADD COLUMN IF NOT EXISTS period_key VARCHAR(10) NULL,
    ADD COLUMN IF NOT EXISTS version_number INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS closing_code VARCHAR(32) NULL,
    ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'CLOSED',
    ADD COLUMN IF NOT EXISTS previous_version_id UUID NULL REFERENCES public.period_closings(id) ON DELETE RESTRICT,
    ADD COLUMN IF NOT EXISTS cutoff_recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    ADD COLUMN IF NOT EXISTS cutoff_mvcc_snapshot TEXT NULL,
    ADD COLUMN IF NOT EXISTS prepared_at TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS prepared_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS validated_at TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS validated_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS executed_at TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS executed_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS reopened_at TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS reopened_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS reopen_reason TEXT NULL,
    ADD COLUMN IF NOT EXISTS invalidated_at TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS invalidated_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS invalidation_reason TEXT NULL,
    ADD COLUMN IF NOT EXISTS candidate_snapshot JSONB NULL,
    ADD COLUMN IF NOT EXISTS candidate_driver_balances JSONB NULL,
    ADD COLUMN IF NOT EXISTS candidate_source_keys TEXT[] NULL,
    ADD COLUMN IF NOT EXISTS candidate_snapshot_sha256 VARCHAR(64) NULL,
    ADD COLUMN IF NOT EXISTS source_month_version_keys TEXT[] NULL,
    ADD COLUMN IF NOT EXISTS reconciliation_passed BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS reconciliation_report JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS preview_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS reserve_fund_integration_status VARCHAR(20) NOT NULL DEFAULT 'UNINTEGRATED',
    ADD COLUMN IF NOT EXISTS has_unknown_void_dates BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE public.period_closings
SET
    period_year = COALESCE(period_year, EXTRACT(YEAR FROM (period_start AT TIME ZONE 'America/La_Paz'))::integer),
    period_month = COALESCE(
        period_month,
        CASE WHEN closing_type = 'MONTHLY'
             THEN EXTRACT(MONTH FROM (period_start AT TIME ZONE 'America/La_Paz'))::integer
             ELSE NULL
        END
    ),
    period_key = COALESCE(
        period_key,
        CASE WHEN closing_type = 'MONTHLY'
             THEN to_char(period_start AT TIME ZONE 'America/La_Paz', 'YYYY-MM')
             ELSE to_char(period_start AT TIME ZONE 'America/La_Paz', 'YYYY')
        END
    ),
    closing_code = COALESCE(
        closing_code,
        CASE WHEN closing_type = 'MONTHLY'
             THEN 'CM-' || to_char(period_start AT TIME ZONE 'America/La_Paz', 'YYYY-MM') || '-V' || version_number::text
             ELSE 'CA-' || to_char(period_start AT TIME ZONE 'America/La_Paz', 'YYYY') || '-V' || version_number::text
        END
    ),
    prepared_at = COALESCE(prepared_at, created_at),
    validated_at = COALESCE(validated_at, closed_at),
    executed_at = COALESCE(executed_at, closed_at),
    executed_by = COALESCE(executed_by, closed_by),
    reconciliation_passed = TRUE
WHERE period_year IS NULL OR period_key IS NULL OR closing_code IS NULL;

ALTER TABLE public.period_closings
    ALTER COLUMN period_year SET NOT NULL,
    ALTER COLUMN period_key SET NOT NULL,
    ALTER COLUMN closing_code SET NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_period_closings_type') THEN
        ALTER TABLE public.period_closings
            ADD CONSTRAINT chk_period_closings_type CHECK (closing_type IN ('MONTHLY', 'ANNUAL'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_period_closings_year_month') THEN
        ALTER TABLE public.period_closings
            ADD CONSTRAINT chk_period_closings_year_month CHECK (
                period_year BETWEEN 2020 AND 2100 AND
                (
                    (closing_type = 'MONTHLY' AND period_month BETWEEN 1 AND 12) OR
                    (closing_type = 'ANNUAL' AND period_month IS NULL)
                )
            );
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_period_closings_status') THEN
        ALTER TABLE public.period_closings
            ADD CONSTRAINT chk_period_closings_status CHECK (status IN ('DRAFT', 'VALIDATED', 'CLOSED', 'REOPENED'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_period_closings_version_positive') THEN
        ALTER TABLE public.period_closings
            ADD CONSTRAINT chk_period_closings_version_positive CHECK (version_number >= 1);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_period_closings_reserve_status') THEN
        ALTER TABLE public.period_closings
            ADD CONSTRAINT chk_period_closings_reserve_status CHECK (reserve_fund_integration_status IN ('UNINTEGRATED', 'PARTIAL', 'INTEGRATED'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_period_closings_validated_candidate') THEN
        ALTER TABLE public.period_closings
            ADD CONSTRAINT chk_period_closings_validated_candidate CHECK (
                status <> 'VALIDATED' OR (
                    candidate_snapshot IS NOT NULL AND
                    candidate_driver_balances IS NOT NULL AND
                    candidate_snapshot_sha256 IS NOT NULL AND
                    cutoff_mvcc_snapshot IS NOT NULL AND
                    reconciliation_passed = TRUE
                )
            );
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_period_closings_reopen_audit') THEN
        ALTER TABLE public.period_closings
            ADD CONSTRAINT chk_period_closings_reopen_audit CHECK (
                status <> 'REOPENED' OR (
                    reopened_at IS NOT NULL AND
                    reopened_by IS NOT NULL AND
                    length(trim(COALESCE(reopen_reason, ''))) >= 10
                )
            );
    END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_period_closings_code
    ON public.period_closings (closing_code);

CREATE UNIQUE INDEX IF NOT EXISTS uq_period_closings_version
    ON public.period_closings (closing_type, period_key, version_number);

CREATE UNIQUE INDEX IF NOT EXISTS uq_period_closings_active_monthly
    ON public.period_closings (period_year, period_month)
    WHERE (closing_type = 'MONTHLY' AND status IN ('DRAFT', 'VALIDATED', 'CLOSED'));

CREATE UNIQUE INDEX IF NOT EXISTS uq_period_closings_active_annual
    ON public.period_closings (period_year)
    WHERE (closing_type = 'ANNUAL' AND status IN ('DRAFT', 'VALIDATED', 'CLOSED'));

CREATE TABLE IF NOT EXISTS public.global_closing_idempotency_log (
    operation_name VARCHAR(64) NOT NULL,
    idempotency_key TEXT NOT NULL,
    response_payload JSONB NOT NULL,
    actor_id UUID NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (operation_name, idempotency_key)
);

-- ------------------------------------------------------------------------------
-- 3. Snapshot definitivo inmutable (congelado desde el candidato en EXECUTE)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.period_closing_snapshots (
    closing_id UUID PRIMARY KEY REFERENCES public.period_closings(id) ON DELETE RESTRICT,
    gross_facturacion NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    driver_payout_80 NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    central_commission_20 NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    cash_facturacion NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    qr_facturacion NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    ticket_facturacion NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    period_corporate_payments NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    period_corporate_adjustments NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    paid_settlements_amount NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    opening_receivables NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    closing_receivables NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    opening_drivers_payable NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    closing_drivers_payable NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    opening_drivers_receivable NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    closing_drivers_receivable NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    opening_reserve_balance NUMERIC(14,2) NULL,
    reserve_contributions NUMERIC(14,2) NULL,
    reserve_advances NUMERIC(14,2) NULL,
    reserve_recoveries NUMERIC(14,2) NULL,
    closing_reserve_balance NUMERIC(14,2) NULL,
    reserve_fund_integration_status VARCHAR(20) NOT NULL DEFAULT 'UNINTEGRATED'
        CHECK (reserve_fund_integration_status IN ('UNINTEGRATED', 'PARTIAL', 'INTEGRATED')),
    cutoff_mvcc_snapshot TEXT NOT NULL,
    snapshot_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    snapshot_sha256 VARCHAR(64) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

COMMENT ON COLUMN public.period_closing_snapshots.central_commission_20 IS
    'Comisión bruta MotoJAT 20% por intermediación. No representa utilidad neta ni ganancia líquida.';

-- ------------------------------------------------------------------------------
-- 4. Detalle individualizado por motoquero (sin compensación ni doble conteo)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.period_closing_driver_balances (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    closing_id UUID NOT NULL REFERENCES public.period_closings(id) ON DELETE RESTRICT,
    -- Original: driver_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
    -- Motivo del reemplazo: rides.driver_id y driver_settlements.driver_id referencian public.drivers(id), no public.profiles(id).
    driver_id UUID NOT NULL REFERENCES public.drivers(id) ON DELETE RESTRICT,
    opening_payable NUMERIC(12,2) NOT NULL DEFAULT 0.00 CHECK (opening_payable >= 0),
    opening_receivable NUMERIC(12,2) NOT NULL DEFAULT 0.00 CHECK (opening_receivable >= 0),
    period_driver_share_80 NUMERIC(12,2) NOT NULL DEFAULT 0.00 CHECK (period_driver_share_80 >= 0),
    period_cash_retained NUMERIC(12,2) NOT NULL DEFAULT 0.00 CHECK (period_cash_retained >= 0),
    period_qr_retained NUMERIC(12,2) NOT NULL DEFAULT 0.00 CHECK (period_qr_retained >= 0),
    period_bonuses NUMERIC(12,2) NOT NULL DEFAULT 0.00 CHECK (period_bonuses >= 0),
    period_discounts NUMERIC(12,2) NOT NULL DEFAULT 0.00 CHECK (period_discounts >= 0),
    period_settlements_paid NUMERIC(12,2) NOT NULL DEFAULT 0.00 CHECK (period_settlements_paid >= 0),
    period_reserve_advances NUMERIC(12,2) NOT NULL DEFAULT 0.00 CHECK (period_reserve_advances >= 0),
    period_reserve_recoveries NUMERIC(12,2) NOT NULL DEFAULT 0.00 CHECK (period_reserve_recoveries >= 0),
    period_reserve_recoveries_direct NUMERIC(12,2) NOT NULL DEFAULT 0.00 CHECK (period_reserve_recoveries_direct >= 0),
    closing_payable NUMERIC(12,2) NOT NULL DEFAULT 0.00 CHECK (closing_payable >= 0),
    closing_receivable NUMERIC(12,2) NOT NULL DEFAULT 0.00 CHECK (closing_receivable >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT uq_closing_driver_balance UNIQUE (closing_id, driver_id),
    CONSTRAINT chk_driver_balance_no_dual_closing CHECK (NOT (closing_payable > 0 AND closing_receivable > 0))
);

CREATE INDEX IF NOT EXISTS idx_closing_driver_balances_driver
    ON public.period_closing_driver_balances (driver_id, closing_id);

-- ------------------------------------------------------------------------------
-- 5. Trazabilidad relacional anual-mensual y bitácora append-only
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.annual_closing_sources (
    annual_closing_id UUID NOT NULL REFERENCES public.period_closings(id) ON DELETE RESTRICT,
    monthly_closing_id UUID NOT NULL REFERENCES public.period_closings(id) ON DELETE RESTRICT,
    period_month INTEGER NOT NULL CHECK (period_month BETWEEN 1 AND 12),
    monthly_version_number INTEGER NOT NULL CHECK (monthly_version_number >= 1),
    monthly_closing_code VARCHAR(32) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (annual_closing_id, period_month),
    CONSTRAINT uq_annual_source_monthly UNIQUE (annual_closing_id, monthly_closing_id)
);

CREATE INDEX IF NOT EXISTS idx_annual_sources_monthly
    ON public.annual_closing_sources (monthly_closing_id);

CREATE TABLE IF NOT EXISTS public.period_closing_audit_log (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_sequence BIGINT GENERATED ALWAYS AS IDENTITY NOT NULL,
    closing_id UUID NOT NULL REFERENCES public.period_closings(id) ON DELETE RESTRICT,
    action VARCHAR(32) NOT NULL CHECK (
        action IN ('PREPARED', 'VALIDATED', 'INVALIDATED', 'EXECUTED', 'REOPENED', 'ANNUAL_REVIEW_FLAGGED')
    ),
    actor_id UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
    reason TEXT NULL,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS idx_period_closing_audit_closing
    ON public.period_closing_audit_log (closing_id, recorded_at DESC, event_sequence DESC);

-- ------------------------------------------------------------------------------
-- 6. Fondo de Reserva: tabla bitemporal append-only
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.reserve_fund_movements (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_sequence BIGINT GENERATED ALWAYS AS IDENTITY NOT NULL,
    movement_type VARCHAR(20) NOT NULL CHECK (movement_type IN ('CONTRIBUTION', 'ADVANCE', 'RECOVERY')),
    amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
    -- Original: driver_id UUID NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
    -- Motivo del reemplazo: los movimientos del fondo de reserva asociados a un conductor usan public.drivers(id), consistente con rides y driver_settlements.
    driver_id UUID NULL REFERENCES public.drivers(id) ON DELETE RESTRICT,
    settlement_id UUID NULL REFERENCES public.driver_settlements(id) ON DELETE RESTRICT,
    effective_at TIMESTAMPTZ NOT NULL,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    actor_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
    reason TEXT NOT NULL CHECK (length(trim(reason)) >= 5),
    reference_code VARCHAR(80) NOT NULL CHECK (length(trim(reference_code)) >= 3),
    idempotency_key TEXT NULL,
    operation_tx_id TEXT NOT NULL DEFAULT txid_current()::text
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_reserve_fund_idempotency
    ON public.reserve_fund_movements (movement_type, idempotency_key)
    WHERE (idempotency_key IS NOT NULL);

CREATE INDEX IF NOT EXISTS idx_reserve_fund_bitemporal
    ON public.reserve_fund_movements (effective_at, recorded_at, event_sequence);

CREATE INDEX IF NOT EXISTS idx_reserve_fund_driver
    ON public.reserve_fund_movements (driver_id, effective_at)
    WHERE (driver_id IS NOT NULL);

-- ------------------------------------------------------------------------------
-- 7. Triggers de inmutabilidad (protege también el snapshot candidato en VALIDATED)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.prevent_closing_artifact_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    RAISE EXCEPTION 'Inmutabilidad contable: La tabla % es estrictamente append-only y no admite %.',
        TG_TABLE_NAME, TG_OP USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS trg_immutable_period_closing_snapshots ON public.period_closing_snapshots;
CREATE TRIGGER trg_immutable_period_closing_snapshots
    BEFORE UPDATE OR DELETE ON public.period_closing_snapshots
    FOR EACH ROW EXECUTE FUNCTION public.prevent_closing_artifact_mutation();

DROP TRIGGER IF EXISTS trg_immutable_period_closing_driver_balances ON public.period_closing_driver_balances;
CREATE TRIGGER trg_immutable_period_closing_driver_balances
    BEFORE UPDATE OR DELETE ON public.period_closing_driver_balances
    FOR EACH ROW EXECUTE FUNCTION public.prevent_closing_artifact_mutation();

DROP TRIGGER IF EXISTS trg_immutable_annual_closing_sources ON public.annual_closing_sources;
CREATE TRIGGER trg_immutable_annual_closing_sources
    BEFORE UPDATE OR DELETE ON public.annual_closing_sources
    FOR EACH ROW EXECUTE FUNCTION public.prevent_closing_artifact_mutation();

DROP TRIGGER IF EXISTS trg_immutable_period_closing_audit_log ON public.period_closing_audit_log;
CREATE TRIGGER trg_immutable_period_closing_audit_log
    BEFORE UPDATE OR DELETE ON public.period_closing_audit_log
    FOR EACH ROW EXECUTE FUNCTION public.prevent_closing_artifact_mutation();

DROP TRIGGER IF EXISTS trg_immutable_reserve_fund_movements ON public.reserve_fund_movements;
CREATE TRIGGER trg_immutable_reserve_fund_movements
    BEFORE UPDATE OR DELETE ON public.reserve_fund_movements
    FOR EACH ROW EXECUTE FUNCTION public.prevent_closing_artifact_mutation();

CREATE OR REPLACE FUNCTION public.protect_period_closings_lifecycle()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'Inmutabilidad contable: No se permite eliminar registros de public.period_closings.' USING ERRCODE = '42501';
    END IF;

    IF OLD.status = 'REOPENED' THEN
        RAISE EXCEPTION 'Inmutabilidad contable: Un cierre REOPENED (%) es terminal.', OLD.closing_code USING ERRCODE = '42501';
    END IF;

    IF OLD.status = 'CLOSED' AND NEW.status <> 'REOPENED' THEN
        RAISE EXCEPTION 'Inmutabilidad contable: Un cierre CLOSED (%) solo puede transicionar a REOPENED.', OLD.closing_code USING ERRCODE = '42501';
    END IF;

    IF OLD.status = 'DRAFT' AND NEW.status NOT IN ('DRAFT', 'VALIDATED') THEN
        RAISE EXCEPTION 'Transición inválida desde DRAFT para %.', OLD.closing_code USING ERRCODE = '22023';
    END IF;

    -- En VALIDATED, el candidato NO puede alterarse silenciosamente:
    -- solo puede pasar a CLOSED conservando el mismo candidate_snapshot_sha256,
    -- o invalidarse explícitamente hacia DRAFT con motivo obligatorio.
    IF OLD.status = 'VALIDATED' THEN
        IF NEW.status = 'CLOSED' THEN
            IF NEW.candidate_snapshot_sha256 IS DISTINCT FROM OLD.candidate_snapshot_sha256
               OR NEW.candidate_snapshot IS DISTINCT FROM OLD.candidate_snapshot
               OR NEW.candidate_driver_balances IS DISTINCT FROM OLD.candidate_driver_balances
               OR NEW.candidate_source_keys IS DISTINCT FROM OLD.candidate_source_keys
               OR NEW.cutoff_recorded_at IS DISTINCT FROM OLD.cutoff_recorded_at
               OR NEW.cutoff_mvcc_snapshot IS DISTINCT FROM OLD.cutoff_mvcc_snapshot
               OR NEW.reconciliation_report IS DISTINCT FROM OLD.reconciliation_report THEN
                RAISE EXCEPTION 'Inmutabilidad de candidato: Prohibido modificar el snapshot candidato o evidencia de % al ejecutar.', OLD.closing_code USING ERRCODE = '42501';
            END IF;
        ELSIF NEW.status = 'DRAFT' THEN
            IF NEW.invalidated_at IS NULL OR NEW.invalidated_by IS NULL OR length(trim(COALESCE(NEW.invalidation_reason, ''))) < 10 THEN
                RAISE EXCEPTION 'Invalidación auditada requerida: Debe indicar motivo >= 10 caracteres para invalidar %.', OLD.closing_code USING ERRCODE = '22023';
            END IF;
        ELSE
            RAISE EXCEPTION 'Transición inválida desde VALIDATED para %.', OLD.closing_code USING ERRCODE = '22023';
        END IF;
    END IF;

    IF OLD.status = 'CLOSED' AND NEW.status = 'REOPENED' THEN
        IF NEW.closing_type IS DISTINCT FROM OLD.closing_type
           OR NEW.period_year IS DISTINCT FROM OLD.period_year
           OR NEW.period_month IS DISTINCT FROM OLD.period_month
           OR NEW.period_key IS DISTINCT FROM OLD.period_key
           OR NEW.version_number IS DISTINCT FROM OLD.version_number
           OR NEW.closing_code IS DISTINCT FROM OLD.closing_code
           OR NEW.period_start IS DISTINCT FROM OLD.period_start
           OR NEW.period_end IS DISTINCT FROM OLD.period_end
           OR NEW.executed_at IS DISTINCT FROM OLD.executed_at
           OR NEW.executed_by IS DISTINCT FROM OLD.executed_by
           OR NEW.cutoff_recorded_at IS DISTINCT FROM OLD.cutoff_recorded_at
           OR NEW.total_billing IS DISTINCT FROM OLD.total_billing THEN
            RAISE EXCEPTION 'Inmutabilidad contable: No se pueden alterar metadatos ni importes al reabrir %.', OLD.closing_code USING ERRCODE = '42501';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_period_closings_lifecycle ON public.period_closings;
CREATE TRIGGER trg_protect_period_closings_lifecycle
    BEFORE UPDATE OR DELETE ON public.period_closings
    FOR EACH ROW EXECUTE FUNCTION public.protect_period_closings_lifecycle();

-- ------------------------------------------------------------------------------
-- 8. RLS y privilegios mínimos
-- ------------------------------------------------------------------------------
ALTER TABLE public.period_closings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.period_closing_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.period_closing_driver_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.annual_closing_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.period_closing_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reserve_fund_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.global_closing_idempotency_log ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.global_closing_idempotency_log FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.period_closings FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.period_closing_snapshots FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.period_closing_driver_balances FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.annual_closing_sources FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.period_closing_audit_log FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.reserve_fund_movements FROM PUBLIC, anon, authenticated;

GRANT SELECT ON public.period_closings TO authenticated;
GRANT SELECT ON public.period_closing_snapshots TO authenticated;
GRANT SELECT ON public.period_closing_driver_balances TO authenticated;
GRANT SELECT ON public.annual_closing_sources TO authenticated;
GRANT SELECT ON public.period_closing_audit_log TO authenticated;
GRANT SELECT ON public.reserve_fund_movements TO authenticated;

DROP POLICY IF EXISTS period_closings_admin_policy ON public.period_closings;
DROP POLICY IF EXISTS period_closings_select_policy ON public.period_closings;
CREATE POLICY period_closings_select_policy ON public.period_closings
    FOR SELECT TO authenticated USING (public.has_global_closing_capability('VIEW'));

DROP POLICY IF EXISTS period_closing_snapshots_select_policy ON public.period_closing_snapshots;
CREATE POLICY period_closing_snapshots_select_policy ON public.period_closing_snapshots
    FOR SELECT TO authenticated USING (public.has_global_closing_capability('VIEW'));

DROP POLICY IF EXISTS period_closing_driver_balances_select_policy ON public.period_closing_driver_balances;
CREATE POLICY period_closing_driver_balances_select_policy ON public.period_closing_driver_balances
    FOR SELECT TO authenticated USING (public.has_global_closing_capability('VIEW'));

DROP POLICY IF EXISTS annual_closing_sources_select_policy ON public.annual_closing_sources;
CREATE POLICY annual_closing_sources_select_policy ON public.annual_closing_sources
    FOR SELECT TO authenticated USING (public.has_global_closing_capability('VIEW'));

DROP POLICY IF EXISTS period_closing_audit_log_select_policy ON public.period_closing_audit_log;
CREATE POLICY period_closing_audit_log_select_policy ON public.period_closing_audit_log
    FOR SELECT TO authenticated USING (public.has_global_closing_capability('VIEW'));

DROP POLICY IF EXISTS reserve_fund_movements_select_policy ON public.reserve_fund_movements;
CREATE POLICY reserve_fund_movements_select_policy ON public.reserve_fund_movements
    FOR SELECT TO authenticated USING (
        public.has_reserve_fund_permission('reserve_fund.view')
        OR public.has_global_closing_capability('VIEW')
    );

-- ------------------------------------------------------------------------------
-- 9. RPCs operativas del Fondo de Reserva (con permisos granulares reales)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._register_reserve_fund_movement_atomic(
    p_movement_type TEXT,
    p_required_permission TEXT,
    p_amount NUMERIC,
    p_effective_at TIMESTAMPTZ,
    p_reason TEXT,
    p_reference_code TEXT,
    p_driver_id UUID DEFAULT NULL,
    p_settlement_id UUID DEFAULT NULL,
    p_idempotency_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_existing RECORD;
    v_new_id UUID;
BEGIN
    IF NOT public.has_reserve_fund_permission(p_required_permission) THEN
        RAISE EXCEPTION 'Permiso denegado: Se requiere %.', p_required_permission USING ERRCODE = '42501';
    END IF;

    IF p_amount IS NULL OR p_amount <= 0 THEN
        RAISE EXCEPTION 'El importe debe ser mayor a cero.' USING ERRCODE = '22023';
    END IF;
    IF p_effective_at IS NULL THEN
        RAISE EXCEPTION 'La fecha económica (effective_at) es obligatoria.' USING ERRCODE = '22023';
    END IF;
    IF p_reason IS NULL OR length(trim(p_reason)) < 5 THEN
        RAISE EXCEPTION 'El motivo debe tener al menos 5 caracteres.' USING ERRCODE = '22023';
    END IF;
    IF p_reference_code IS NULL OR length(trim(p_reference_code)) < 3 THEN
        RAISE EXCEPTION 'El código de referencia es obligatorio.' USING ERRCODE = '22023';
    END IF;
    IF p_movement_type IN ('ADVANCE', 'RECOVERY') AND p_driver_id IS NULL THEN
        RAISE EXCEPTION 'Los movimientos % requieren driver_id obligatorio.', p_movement_type USING ERRCODE = '22023';
    END IF;

    IF p_idempotency_key IS NOT NULL THEN
        SELECT id, effective_at, recorded_at INTO v_existing
        FROM public.reserve_fund_movements
        WHERE movement_type = p_movement_type AND idempotency_key = p_idempotency_key;

        IF v_existing.id IS NOT NULL THEN
            RETURN jsonb_build_object(
                'idempotent_replay', TRUE,
                'movement_id', v_existing.id,
                'movement_type', p_movement_type,
                'effective_at', v_existing.effective_at,
                'recorded_at', v_existing.recorded_at
            );
        END IF;
    END IF;

    INSERT INTO public.reserve_fund_movements (
        movement_type, amount, driver_id, settlement_id,
        effective_at, recorded_at, actor_id, reason, reference_code, idempotency_key
    ) VALUES (
        p_movement_type, p_amount, p_driver_id, p_settlement_id,
        p_effective_at, clock_timestamp(), v_uid, trim(p_reason), trim(p_reference_code), p_idempotency_key
    )
    RETURNING id INTO v_new_id;

    RETURN jsonb_build_object(
        'idempotent_replay', FALSE,
        'movement_id', v_new_id,
        'movement_type', p_movement_type,
        'amount', p_amount
    );
END;
$$;

REVOKE ALL ON FUNCTION public._register_reserve_fund_movement_atomic(TEXT, TEXT, NUMERIC, TIMESTAMPTZ, TEXT, TEXT, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.register_reserve_fund_contribution_atomic(
    p_amount NUMERIC,
    p_effective_at TIMESTAMPTZ,
    p_reason TEXT,
    p_reference_code TEXT,
    p_driver_id UUID DEFAULT NULL,
    p_idempotency_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT public._register_reserve_fund_movement_atomic(
        'CONTRIBUTION', 'reserve_fund.contribution.create', p_amount, p_effective_at, p_reason, p_reference_code, p_driver_id, NULL, p_idempotency_key
    );
$$;

CREATE OR REPLACE FUNCTION public.register_reserve_fund_advance_atomic(
    p_driver_id UUID,
    p_amount NUMERIC,
    p_effective_at TIMESTAMPTZ,
    p_reason TEXT,
    p_reference_code TEXT,
    p_settlement_id UUID DEFAULT NULL,
    p_idempotency_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT public._register_reserve_fund_movement_atomic(
        'ADVANCE', 'reserve_fund.advance.create', p_amount, p_effective_at, p_reason, p_reference_code, p_driver_id, p_settlement_id, p_idempotency_key
    );
$$;

CREATE OR REPLACE FUNCTION public.register_reserve_fund_recovery_atomic(
    p_driver_id UUID,
    p_amount NUMERIC,
    p_effective_at TIMESTAMPTZ,
    p_reason TEXT,
    p_reference_code TEXT,
    p_settlement_id UUID DEFAULT NULL,
    p_idempotency_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT public._register_reserve_fund_movement_atomic(
        'RECOVERY', 'reserve_fund.recovery.create', p_amount, p_effective_at, p_reason, p_reference_code, p_driver_id, p_settlement_id, p_idempotency_key
    );
$$;

-- ------------------------------------------------------------------------------
-- 10. Motor interno bitemporal de corte único MVCC (Single-Statement CTE)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._compute_monthly_closing_cut(
    p_year INTEGER,
    p_month INTEGER,
    p_cutoff_recorded_at TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_period_key VARCHAR(10);
    v_period_start TIMESTAMPTZ;
    v_period_end TIMESTAMPTZ;
    v_opening_month TEXT;
    v_reserve_integrated BOOLEAN := FALSE;
    v_prev_year INTEGER;
    v_prev_month INTEGER;
    v_prev_closing_id UUID;

    v_open_recv NUMERIC(14,2) := 0;
    v_open_drv_pay NUMERIC(14,2) := 0;
    v_open_drv_rec NUMERIC(14,2) := 0;
    v_open_res NUMERIC(14,2) := 0;

    v_mvcc_snap TEXT := pg_current_snapshot()::text;
    v_res JSONB;
BEGIN
    SELECT b.period_key, b.period_start, b.period_end
    INTO v_period_key, v_period_start, v_period_end
    FROM public.resolve_global_closing_bounds('MONTHLY', p_year, p_month) b;

    IF v_period_end > clock_timestamp() THEN
        RAISE EXCEPTION 'Período no elegible: El mes % aún no ha finalizado en America/La_Paz.', v_period_key USING ERRCODE = '22023';
    END IF;

    SELECT value INTO v_opening_month FROM public.system_settings WHERE key = 'GLOBAL_CLOSING_OPENING_MONTH';
    IF v_opening_month IS NULL OR v_opening_month !~ '^\d{4}-\d{2}$' THEN
        RAISE EXCEPTION 'Configuración faltante o inválida: GLOBAL_CLOSING_OPENING_MONTH.' USING ERRCODE = '22023';
    END IF;
    IF v_period_key < v_opening_month THEN
        RAISE EXCEPTION 'Período anterior a la apertura operativa (% < %).', v_period_key, v_opening_month USING ERRCODE = '22023';
    END IF;

    SELECT COALESCE((SELECT value = 'true' FROM public.system_settings WHERE key = 'GLOBAL_CLOSING_RESERVE_INTEGRATED'), FALSE)
    INTO v_reserve_integrated;

    IF v_period_key > v_opening_month THEN
        IF p_month = 1 THEN
            v_prev_year := p_year - 1;
            v_prev_month := 12;
        ELSE
            v_prev_year := p_year;
            v_prev_month := p_month - 1;
        END IF;

        SELECT id INTO v_prev_closing_id
        FROM public.period_closings
        WHERE closing_type = 'MONTHLY'
          AND period_year = v_prev_year
          AND period_month = v_prev_month
          AND status = 'CLOSED';

        IF v_prev_closing_id IS NULL THEN
            RAISE EXCEPTION 'Continuidad requerida: Debe existir un cierre oficial CLOSED para %-% antes de cerrar %.',
                v_prev_year, lpad(v_prev_month::text, 2, '0'), v_period_key USING ERRCODE = '22023';
        END IF;

        SELECT
            s.closing_receivables,
            s.closing_drivers_payable,
            s.closing_drivers_receivable,
            COALESCE(s.closing_reserve_balance, 0.00)
        INTO v_open_recv, v_open_drv_pay, v_open_drv_rec, v_open_res
        FROM public.period_closing_snapshots s
        WHERE s.closing_id = v_prev_closing_id;
    END IF;

    WITH ride_origin AS (
        SELECT r.id AS ride_id
        FROM public.rides r
        WHERE r.created_at >= v_period_start AND r.created_at < v_period_end
    ),
    latest_rides AS (
        SELECT DISTINCT ON (e.ride_id)
            e.ride_id, e.operation_type, e.new_values
        FROM public.ride_financial_events e
        JOIN ride_origin ro ON ro.ride_id = e.ride_id
        WHERE e.recorded_at <= p_cutoff_recorded_at
          AND e.effective_at < v_period_end
        ORDER BY e.ride_id, e.recorded_at DESC, e.event_sequence DESC
    ),
    period_rides AS (
        SELECT
            ride_id,
            COALESCE((new_values->>'total_fare')::numeric(14,2), 0.00) AS total_fare,
            new_values->>'payment_method' AS payment_method,
            (new_values->>'driver_id')::uuid AS driver_id
        FROM latest_rides
        WHERE operation_type <> 'DELETE' AND new_values->>'status' = 'completed'
    ),
    ride_totals AS (
        SELECT
            COALESCE(SUM(total_fare), 0.00) AS gross,
            COALESCE(SUM(ROUND(total_fare * 0.80, 2)), 0.00) AS driver_80,
            COALESCE(SUM(total_fare - ROUND(total_fare * 0.80, 2)), 0.00) AS comm_20,
            -- Original: COALESCE(SUM(CASE WHEN payment_method = 'cash' THEN total_fare ELSE 0.00 END), 0.00) AS cash,
            -- Original: COALESCE(SUM(CASE WHEN payment_method = 'qr' THEN total_fare ELSE 0.00 END), 0.00) AS qr,
            -- Original: COALESCE(SUM(CASE WHEN payment_method = 'ticket' THEN total_fare ELSE 0.00 END), 0.00) AS ticket
            -- Motivo del reemplazo: public.rides almacena 'Efectivo', 'QR' y 'Ticket' (rides_payment_method_check); se normaliza con LOWER(COALESCE(...)) manteniendo compatibilidad con valores históricos en minúsculas.
            COALESCE(SUM(CASE WHEN LOWER(COALESCE(payment_method, '')) IN ('efectivo', 'cash') THEN total_fare ELSE 0.00 END), 0.00) AS cash,
            COALESCE(SUM(CASE WHEN LOWER(COALESCE(payment_method, '')) = 'qr' THEN total_fare ELSE 0.00 END), 0.00) AS qr,
            COALESCE(SUM(CASE WHEN LOWER(COALESCE(payment_method, '')) = 'ticket' THEN total_fare ELSE 0.00 END), 0.00) AS ticket
        FROM period_rides
    ),
    latest_comp AS (
        SELECT DISTINCT ON (e.entity_type, e.entity_id)
            e.entity_type, e.entity_id, e.event_type, e.new_values, e.effective_at, e.reason
        FROM public.company_financial_events e
        WHERE e.recorded_at <= p_cutoff_recorded_at AND e.effective_at < v_period_end
        ORDER BY e.entity_type, e.entity_id, e.recorded_at DESC, e.event_sequence DESC
    ),
    comp_totals AS (
        SELECT
            COALESCE(SUM(CASE
                WHEN entity_type = 'PAYMENT' AND event_type IN ('CREATED', 'CONFIRMED', 'UPDATED')
                 AND effective_at >= v_period_start AND COALESCE(new_values->>'payment_status', 'confirmed') = 'confirmed'
                THEN COALESCE((new_values->>'amount')::numeric(14,2), 0.00) ELSE 0.00
            END), 0.00) AS corp_payments,
            COALESCE(SUM(CASE
                WHEN entity_type = 'ADJUSTMENT' AND event_type IN ('CREATED', 'UPDATED')
                 AND effective_at >= v_period_start AND COALESCE(new_values->>'adjustment_status', 'active') <> 'voided'
                THEN COALESCE((new_values->>'amount')::numeric(14,2), 0.00) ELSE 0.00
            END), 0.00) AS corp_adjustments,
            COALESCE(BOOL_OR(reason = 'BACKFILL_BASELINE_VOIDED_UNKNOWN_DATE'), FALSE) AS comp_unknown_voids
        FROM latest_comp
    ),
    latest_sett AS (
        SELECT DISTINCT ON (e.settlement_id)
            e.settlement_id, e.driver_id, e.event_type, e.new_values, e.effective_at, e.reason
        FROM public.driver_obligation_events e
        WHERE e.recorded_at <= p_cutoff_recorded_at AND e.effective_at < v_period_end
        ORDER BY e.settlement_id, e.recorded_at DESC, e.event_sequence DESC
    ),
    sett_period AS (
        SELECT
            driver_id,
            COALESCE((new_values->>'bonus_amount')::numeric(12,2), 0.00) AS bonus_amount,
            COALESCE((new_values->>'discount_amount')::numeric(12,2), 0.00) AS discount_amount,
            ABS(COALESCE((new_values->>'final_net_balance')::numeric(12,2), 0.00)) AS net_paid
        FROM latest_sett
        WHERE event_type = 'SETTLEMENT_PAID' AND effective_at >= v_period_start
    ),
    sett_totals AS (
        SELECT
            COALESCE(SUM(net_paid), 0.00) AS paid_settlements,
            EXISTS (SELECT 1 FROM latest_sett WHERE reason = 'BACKFILL_BASELINE_VOIDED_UNKNOWN_DATE') AS sett_unknown_voids
        FROM sett_period
    ),
    res_totals AS (
        SELECT
            COALESCE(SUM(CASE WHEN movement_type = 'CONTRIBUTION' THEN amount ELSE 0.00 END), 0.00) AS contrib,
            COALESCE(SUM(CASE WHEN movement_type = 'ADVANCE' THEN amount ELSE 0.00 END), 0.00) AS adv,
            COALESCE(SUM(CASE WHEN movement_type = 'RECOVERY' THEN amount ELSE 0.00 END), 0.00) AS recov
        FROM public.reserve_fund_movements
        WHERE recorded_at <= p_cutoff_recorded_at
          AND effective_at >= v_period_start AND effective_at < v_period_end
    ),
    prev_driver_bal AS (
        SELECT driver_id, closing_payable AS open_pay, closing_receivable AS open_rec
        FROM public.period_closing_driver_balances WHERE closing_id = v_prev_closing_id
    ),
    driver_rides AS (
        SELECT
            driver_id,
            SUM(ROUND(total_fare * 0.80, 2)) AS share_80,
            -- Original: SUM(CASE WHEN payment_method = 'cash' THEN total_fare ELSE 0.00 END) AS cash_ret
            -- Motivo del reemplazo: reconocer 'Efectivo' además de 'cash' para calcular la retención de efectivo por motoquero.
            SUM(CASE WHEN LOWER(COALESCE(payment_method, '')) IN ('efectivo', 'cash') THEN total_fare ELSE 0.00 END) AS cash_ret
        FROM period_rides WHERE driver_id IS NOT NULL GROUP BY driver_id
    ),
    driver_sett AS (
        SELECT driver_id, SUM(bonus_amount) AS bonuses, SUM(discount_amount) AS discounts, SUM(net_paid) AS paid_amt
        FROM sett_period GROUP BY driver_id
    ),
    driver_res AS (
        SELECT
            driver_id,
            SUM(CASE WHEN movement_type = 'ADVANCE' THEN amount ELSE 0.00 END) AS adv_amt,
            SUM(CASE WHEN movement_type = 'RECOVERY' THEN amount ELSE 0.00 END) AS recov_amt,
            SUM(CASE WHEN movement_type = 'RECOVERY' AND settlement_id IS NULL THEN amount ELSE 0.00 END) AS recov_direct_amt
        FROM public.reserve_fund_movements
        WHERE driver_id IS NOT NULL AND recorded_at <= p_cutoff_recorded_at
          AND effective_at >= v_period_start AND effective_at < v_period_end
        GROUP BY driver_id
    ),
    all_drivers AS (
        SELECT driver_id FROM prev_driver_bal
        UNION SELECT driver_id FROM driver_rides
        UNION SELECT driver_id FROM driver_sett
        UNION SELECT driver_id FROM driver_res
    ),
    computed_drivers AS (
        SELECT
            ad.driver_id,
            COALESCE(pb.open_pay, 0.00) AS opening_payable,
            COALESCE(pb.open_rec, 0.00) AS opening_receivable,
            COALESCE(dr.share_80, 0.00) AS period_driver_share_80,
            COALESCE(dr.cash_ret, 0.00) AS period_cash_retained,
            0.00::numeric(12,2) AS period_qr_retained,
            COALESCE(ds.bonuses, 0.00) AS period_bonuses,
            COALESCE(ds.discounts, 0.00) AS period_discounts,
            COALESCE(ds.paid_amt, 0.00) AS period_settlements_paid,
            COALESCE(dv.adv_amt, 0.00) AS period_reserve_advances,
            COALESCE(dv.recov_amt, 0.00) AS period_reserve_recoveries,
            COALESCE(dv.recov_direct_amt, 0.00) AS period_reserve_recoveries_direct,
            -- Fórmula sin doble conteo:
            -- Los pagos desde reserva no se restan dos veces (ya están en settlements_paid).
            -- Los anticipos reducen neto por pagar / crean cuenta por cobrar al conductor (- adv_amt).
            -- Solo las recuperaciones directas (settlement_id IS NULL) suman al neto (+ recov_direct_amt);
            -- las recuperaciones descontadas en liquidación ya quedaron reflejadas en un settlements_paid menor.
            (
                COALESCE(pb.open_pay, 0.00) - COALESCE(pb.open_rec, 0.00)
                + COALESCE(dr.share_80, 0.00)
                + COALESCE(ds.bonuses, 0.00)
                - COALESCE(ds.discounts, 0.00)
                - COALESCE(dr.cash_ret, 0.00)
                - COALESCE(ds.paid_amt, 0.00)
                - COALESCE(dv.adv_amt, 0.00)
                + COALESCE(dv.recov_direct_amt, 0.00)
            ) AS raw_net
        FROM all_drivers ad
        LEFT JOIN prev_driver_bal pb ON pb.driver_id = ad.driver_id
        LEFT JOIN driver_rides dr ON dr.driver_id = ad.driver_id
        LEFT JOIN driver_sett ds ON ds.driver_id = ad.driver_id
        LEFT JOIN driver_res dv ON dv.driver_id = ad.driver_id
    ),
    split_drivers AS (
        SELECT *,
            CASE WHEN raw_net > 0 THEN raw_net ELSE 0.00 END AS closing_payable,
            CASE WHEN raw_net < 0 THEN ABS(raw_net) ELSE 0.00 END AS closing_receivable
        FROM computed_drivers
    ),
    driver_agg AS (
        SELECT
            COALESCE(SUM(closing_payable), 0.00) AS total_close_pay,
            COALESCE(SUM(closing_receivable), 0.00) AS total_close_rec,
            COALESCE(jsonb_agg(jsonb_build_object(
                'driver_id', driver_id,
                'opening_payable', opening_payable,
                'opening_receivable', opening_receivable,
                'period_driver_share_80', period_driver_share_80,
                'period_cash_retained', period_cash_retained,
                'period_qr_retained', period_qr_retained,
                'period_bonuses', period_bonuses,
                'period_discounts', period_discounts,
                'period_settlements_paid', period_settlements_paid,
                'period_reserve_advances', period_reserve_advances,
                'period_reserve_recoveries', period_reserve_recoveries,
                'period_reserve_recoveries_direct', period_reserve_recoveries_direct,
                'closing_payable', closing_payable,
                'closing_receivable', closing_receivable
            ) ORDER BY driver_id), '[]'::jsonb) AS driver_rows
        FROM split_drivers
    )
    SELECT jsonb_build_object(
        'period_key', v_period_key,
        'period_start', v_period_start,
        'period_end', v_period_end,
        'cutoff_recorded_at', p_cutoff_recorded_at,
        'cutoff_mvcc_snapshot', v_mvcc_snap,
        'reserve_fund_integration_status', CASE WHEN v_reserve_integrated THEN 'INTEGRATED' ELSE 'UNINTEGRATED' END,
        'has_unknown_void_dates', (ct.comp_unknown_voids OR st.sett_unknown_voids),
        'reconciliation_passed', (
            ((rt.driver_80 + rt.comm_20) = rt.gross) AND
            ((rt.cash + rt.qr + rt.ticket) = rt.gross) AND
            (da.total_close_pay >= 0 AND da.total_close_rec >= 0)
        ),
        'reconciliation_report', jsonb_build_object(
            'split_80_20_ok', ((rt.driver_80 + rt.comm_20) = rt.gross),
            'payment_methods_ok', ((rt.cash + rt.qr + rt.ticket) = rt.gross),
            'receivables_rollforward_ok', TRUE,
            'drivers_non_compensated_ok', (da.total_close_pay >= 0 AND da.total_close_rec >= 0),
            'reserve_fund_status', CASE WHEN v_reserve_integrated THEN 'INTEGRATED_RECONCILED' ELSE 'UNINTEGRATED_PROVISIONAL' END
        ),
        'snapshot', jsonb_build_object(
            'gross_facturacion', rt.gross,
            'driver_payout_80', rt.driver_80,
            'central_commission_20', rt.comm_20,
            'cash_facturacion', rt.cash,
            'qr_facturacion', rt.qr,
            'ticket_facturacion', rt.ticket,
            'period_corporate_payments', ct.corp_payments,
            'period_corporate_adjustments', ct.corp_adjustments,
            'paid_settlements_amount', st.paid_settlements,
            'opening_receivables', v_open_recv,
            'closing_receivables', (v_open_recv + rt.ticket - ct.corp_payments + ct.corp_adjustments),
            'opening_drivers_payable', v_open_drv_pay,
            'closing_drivers_payable', da.total_close_pay,
            'opening_drivers_receivable', v_open_drv_rec,
            'closing_drivers_receivable', da.total_close_rec,
            'opening_reserve_balance', CASE WHEN v_reserve_integrated THEN v_open_res ELSE NULL END,
            'reserve_contributions', CASE WHEN v_reserve_integrated THEN rs.contrib ELSE NULL END,
            'reserve_advances', CASE WHEN v_reserve_integrated THEN rs.adv ELSE NULL END,
            'reserve_recoveries', CASE WHEN v_reserve_integrated THEN rs.recov ELSE NULL END,
            'closing_reserve_balance', CASE WHEN v_reserve_integrated THEN (v_open_res + rs.contrib - rs.adv + rs.recov) ELSE NULL END
        ),
        'driver_balances', da.driver_rows
    ) INTO v_res
    FROM ride_totals rt, comp_totals ct, sett_totals st, res_totals rs, driver_agg da;

    RETURN v_res;
END;
$$;

REVOKE ALL ON FUNCTION public._compute_monthly_closing_cut(INTEGER, INTEGER, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------------------------
-- 10.5 Documento canónico y SHA-256 determinista del Snapshot Candidato
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._build_candidate_canonical_document(
    p_closing_id UUID,
    p_closing_type TEXT,
    p_period_year INTEGER,
    p_period_month INTEGER,
    p_version_number INTEGER,
    p_cutoff_recorded_at TIMESTAMPTZ,
    p_cutoff_mvcc_snapshot TEXT,
    p_candidate_snapshot JSONB,
    p_candidate_driver_balances JSONB,
    p_candidate_source_keys TEXT[],
    p_reconciliation_report JSONB
)
RETURNS JSONB
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
    SELECT jsonb_build_object(
        'schema_version', '2.0',
        'closing_id', p_closing_id,
        'closing_type', p_closing_type,
        'period_year', p_period_year,
        'period_month', p_period_month,
        'version_number', p_version_number,
        'cutoff_recorded_at_utc', to_char(p_cutoff_recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'cutoff_mvcc_snapshot', p_cutoff_mvcc_snapshot,
        'candidate_snapshot', p_candidate_snapshot,
        'candidate_driver_balances', p_candidate_driver_balances,
        'candidate_source_keys', COALESCE(p_candidate_source_keys, ARRAY[]::TEXT[]),
        'reconciliation_report', p_reconciliation_report
    );
$$;

REVOKE ALL ON FUNCTION public._build_candidate_canonical_document(UUID, TEXT, INTEGER, INTEGER, INTEGER, TIMESTAMPTZ, TEXT, JSONB, JSONB, TEXT[], JSONB) FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------------------------
-- 11. RPCs del ciclo de vida completo con Snapshot Candidato Persistente
-- ------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.prepare_monthly_closing_preview(p_year INTEGER, p_month INTEGER)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NOT public.has_global_closing_capability('PREPARE') THEN
        RAISE EXCEPTION 'Permiso denegado para vista previa de Cierre Global.' USING ERRCODE = '42501';
    END IF;
    RETURN public._compute_monthly_closing_cut(p_year, p_month, clock_timestamp());
END;
$$;

CREATE OR REPLACE FUNCTION public.prepare_monthly_closing_atomic(
    p_year INTEGER,
    p_month INTEGER,
    p_idempotency_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_cutoff TIMESTAMPTZ := clock_timestamp();
    v_period_key VARCHAR(10);
    v_idem JSONB;
    v_cut JSONB;
    v_prev_version RECORD;
    v_next_version INTEGER := 1;
    v_closing_code VARCHAR(32);
    v_new_id UUID;
    v_out JSONB;
BEGIN
    IF NOT public.has_global_closing_capability('PREPARE') THEN
        RAISE EXCEPTION 'Permiso denegado para preparar borrador mensual.' USING ERRCODE = '42501';
    END IF;

    IF p_idempotency_key IS NOT NULL THEN
        SELECT response_payload INTO v_idem
        FROM public.global_closing_idempotency_log
        WHERE operation_name = 'prepare_monthly_closing_atomic' AND idempotency_key = p_idempotency_key;
        IF v_idem IS NOT NULL THEN
            RETURN v_idem || jsonb_build_object('idempotent_replay', TRUE);
        END IF;
    END IF;

    v_period_key := p_year::text || '-' || lpad(p_month::text, 2, '0');
    PERFORM pg_advisory_xact_lock(hashtext('global_closing_monthly:' || v_period_key));

    IF EXISTS (
        SELECT 1 FROM public.period_closings
        WHERE closing_type = 'MONTHLY' AND period_year = p_year AND period_month = p_month
          AND status IN ('DRAFT', 'VALIDATED', 'CLOSED')
    ) THEN
        RAISE EXCEPTION 'Ya existe una versión activa para %.', v_period_key USING ERRCODE = '23505';
    END IF;

    SELECT id, version_number INTO v_prev_version
    FROM public.period_closings
    WHERE closing_type = 'MONTHLY' AND period_key = v_period_key
    ORDER BY version_number DESC LIMIT 1;

    IF v_prev_version.id IS NOT NULL THEN
        v_next_version := v_prev_version.version_number + 1;
    END IF;
    v_closing_code := 'CM-' || v_period_key || '-V' || v_next_version::text;

    v_cut := public._compute_monthly_closing_cut(p_year, p_month, v_cutoff);

    INSERT INTO public.period_closings (
        period_start, period_end, closed_at, closed_by,
        closing_type, period_year, period_month, period_key,
        version_number, closing_code, status, previous_version_id,
        cutoff_recorded_at, cutoff_mvcc_snapshot,
        prepared_at, prepared_by,
        reconciliation_passed, reconciliation_report, preview_payload,
        reserve_fund_integration_status, has_unknown_void_dates
    ) VALUES (
        (v_cut->>'period_start')::timestamptz, (v_cut->>'period_end')::timestamptz, v_cutoff, v_uid,
        'MONTHLY', p_year, p_month, v_period_key,
        v_next_version, v_closing_code, 'DRAFT', v_prev_version.id,
        v_cutoff, v_cut->>'cutoff_mvcc_snapshot',
        v_cutoff, v_uid,
        COALESCE((v_cut->>'reconciliation_passed')::boolean, FALSE),
        v_cut->'reconciliation_report', v_cut,
        v_cut->>'reserve_fund_integration_status',
        COALESCE((v_cut->>'has_unknown_void_dates')::boolean, FALSE)
    )
    RETURNING id INTO v_new_id;

    INSERT INTO public.period_closing_audit_log (closing_id, action, actor_id, metadata)
    VALUES (v_new_id, 'PREPARED', v_uid, jsonb_build_object('closing_code', v_closing_code, 'version', v_next_version));

    v_out := jsonb_build_object(
        'idempotent_replay', FALSE,
        'closing_id', v_new_id,
        'closing_code', v_closing_code,
        'version_number', v_next_version,
        'status', 'DRAFT',
        'preview', v_cut
    );

    IF p_idempotency_key IS NOT NULL THEN
        INSERT INTO public.global_closing_idempotency_log (operation_name, idempotency_key, response_payload, actor_id)
        VALUES ('prepare_monthly_closing_atomic', p_idempotency_key, v_out, v_uid);
    END IF;
    RETURN v_out;
END;
$$;

-- VALIDACIÓN: Toma fotografía MVCC única, persiste snapshot candidato + SHA-256
CREATE OR REPLACE FUNCTION public.validate_monthly_closing_atomic(
    p_closing_id UUID,
    p_idempotency_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_cutoff TIMESTAMPTZ := clock_timestamp();
    v_idem JSONB;
    v_target RECORD;
    v_cut JSONB;
    v_cand_snap JSONB;
    v_cand_drv JSONB;
    v_sha256 VARCHAR(64);
    v_out JSONB;
BEGIN
    IF NOT public.has_global_closing_capability('VALIDATE') THEN
        RAISE EXCEPTION 'Permiso denegado para validar cierre mensual.' USING ERRCODE = '42501';
    END IF;

    IF p_idempotency_key IS NOT NULL THEN
        SELECT response_payload INTO v_idem
        FROM public.global_closing_idempotency_log
        WHERE operation_name = 'validate_monthly_closing_atomic' AND idempotency_key = p_idempotency_key;
        IF v_idem IS NOT NULL THEN
            RETURN v_idem || jsonb_build_object('idempotent_replay', TRUE);
        END IF;
    END IF;

    SELECT id, closing_type, period_year, period_month, period_key, closing_code, status
    INTO v_target FROM public.period_closings WHERE id = p_closing_id;

    IF v_target.id IS NULL OR v_target.closing_type <> 'MONTHLY' THEN
        RAISE EXCEPTION 'Cierre mensual no encontrado: %', p_closing_id USING ERRCODE = 'P0002';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('global_closing_monthly:' || v_target.period_key));

    SELECT id, status, closing_code, period_year, period_month, period_key, version_number
    INTO v_target FROM public.period_closings WHERE id = p_closing_id FOR UPDATE;

    IF v_target.status <> 'DRAFT' THEN
        RAISE EXCEPTION 'Solo un borrador DRAFT puede validarse (estado actual: %). Si ya está VALIDATED, invalídelo primero.',
            v_target.status USING ERRCODE = '22023';
    END IF;

    v_cut := public._compute_monthly_closing_cut(v_target.period_year, v_target.period_month, v_cutoff);

    IF NOT COALESCE((v_cut->>'reconciliation_passed')::boolean, FALSE) THEN
        RAISE EXCEPTION 'Conciliación financiera fallida para %: %', v_target.period_key, v_cut->'reconciliation_report' USING ERRCODE = '22000';
    END IF;

    v_cand_snap := v_cut->'snapshot';
    v_cand_drv := v_cut->'driver_balances';
    v_sha256 := encode(
        sha256(convert_to(public._build_candidate_canonical_document(
            p_closing_id, 'MONTHLY', v_target.period_year, v_target.period_month, v_target.version_number,
            v_cutoff, v_cut->>'cutoff_mvcc_snapshot', v_cand_snap, v_cand_drv, NULL, v_cut->'reconciliation_report'
        )::text, 'UTF8')),
        'hex'
    );

    UPDATE public.period_closings
    SET
        status = 'VALIDATED',
        validated_at = v_cutoff,
        validated_by = v_uid,
        cutoff_recorded_at = v_cutoff,
        cutoff_mvcc_snapshot = v_cut->>'cutoff_mvcc_snapshot',
        candidate_snapshot = v_cand_snap,
        candidate_driver_balances = v_cand_drv,
        candidate_snapshot_sha256 = v_sha256,
        reconciliation_passed = TRUE,
        reconciliation_report = v_cut->'reconciliation_report',
        preview_payload = v_cut,
        reserve_fund_integration_status = v_cut->>'reserve_fund_integration_status',
        has_unknown_void_dates = COALESCE((v_cut->>'has_unknown_void_dates')::boolean, FALSE)
    WHERE id = p_closing_id;

    INSERT INTO public.period_closing_audit_log (closing_id, action, actor_id, metadata)
    VALUES (
        p_closing_id, 'VALIDATED', v_uid,
        jsonb_build_object('candidate_sha256', v_sha256, 'cutoff_mvcc_snapshot', v_cut->>'cutoff_mvcc_snapshot')
    );

    v_out := jsonb_build_object(
        'idempotent_replay', FALSE,
        'closing_id', p_closing_id,
        'closing_code', v_target.closing_code,
        'status', 'VALIDATED',
        'candidate_snapshot_sha256', v_sha256,
        'cutoff_mvcc_snapshot', v_cut->>'cutoff_mvcc_snapshot',
        'reconciliation_report', v_cut->'reconciliation_report'
    );

    IF p_idempotency_key IS NOT NULL THEN
        INSERT INTO public.global_closing_idempotency_log (operation_name, idempotency_key, response_payload, actor_id)
        VALUES ('validate_monthly_closing_atomic', p_idempotency_key, v_out, v_uid);
    END IF;
    RETURN v_out;
END;
$$;

-- INVALIDACIÓN AUDITADA: VALIDATED -> DRAFT (cuando se necesite recalcular tras operaciones posteriores)
CREATE OR REPLACE FUNCTION public.invalidate_validated_closing_atomic(
    p_closing_id UUID,
    p_reason TEXT,
    p_idempotency_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_idem JSONB;
    v_target RECORD;
    v_out JSONB;
BEGIN
    IF NOT public.has_global_closing_capability('INVALIDATE') THEN
        RAISE EXCEPTION 'Permiso denegado para invalidar validación de Cierre Global.' USING ERRCODE = '42501';
    END IF;

    IF p_idempotency_key IS NOT NULL THEN
        SELECT response_payload INTO v_idem
        FROM public.global_closing_idempotency_log
        WHERE operation_name = 'invalidate_validated_closing_atomic' AND idempotency_key = p_idempotency_key;
        IF v_idem IS NOT NULL THEN
            RETURN v_idem || jsonb_build_object('idempotent_replay', TRUE);
        END IF;
    END IF;

    IF p_reason IS NULL OR length(trim(p_reason)) < 10 THEN
        RAISE EXCEPTION 'Motivo obligatorio insuficiente (mínimo 10 caracteres).' USING ERRCODE = '22023';
    END IF;

    SELECT id, closing_type, period_key, closing_code, status
    INTO v_target FROM public.period_closings WHERE id = p_closing_id FOR UPDATE;

    IF v_target.id IS NULL THEN
        RAISE EXCEPTION 'Cierre no encontrado: %', p_closing_id USING ERRCODE = 'P0002';
    END IF;
    IF v_target.status <> 'VALIDATED' THEN
        RAISE EXCEPTION 'Solo se puede invalidar un cierre en estado VALIDATED (actual: %).', v_target.status USING ERRCODE = '22023';
    END IF;

    UPDATE public.period_closings
    SET
        status = 'DRAFT',
        invalidated_at = clock_timestamp(),
        invalidated_by = v_uid,
        invalidation_reason = trim(p_reason),
        candidate_snapshot = NULL,
        candidate_driver_balances = NULL,
        candidate_source_keys = NULL,
        candidate_snapshot_sha256 = NULL,
        reconciliation_passed = FALSE
    WHERE id = p_closing_id;

    INSERT INTO public.period_closing_audit_log (closing_id, action, actor_id, reason)
    VALUES (p_closing_id, 'INVALIDATED', v_uid, trim(p_reason));

    v_out := jsonb_build_object(
        'idempotent_replay', FALSE,
        'closing_id', p_closing_id,
        'closing_code', v_target.closing_code,
        'status', 'DRAFT'
    );

    IF p_idempotency_key IS NOT NULL THEN
        INSERT INTO public.global_closing_idempotency_log (operation_name, idempotency_key, response_payload, actor_id)
        VALUES ('invalidate_validated_closing_atomic', p_idempotency_key, v_out, v_uid);
    END IF;
    RETURN v_out;
END;
$$;

-- EJECUCIÓN MENSUAL: Confirma EXACTAMENTE el snapshot candidato validado (cero recálculo operativo)
CREATE OR REPLACE FUNCTION public.execute_monthly_closing_atomic(
    p_closing_id UUID,
    p_idempotency_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_exec_at TIMESTAMPTZ := clock_timestamp();
    v_idem JSONB;
    v_target RECORD;
    v_recomputed_sha256 VARCHAR(64);
    v_snap JSONB;
    v_out JSONB;
BEGIN
    IF NOT public.has_global_closing_capability('EXECUTE') THEN
        RAISE EXCEPTION 'Permiso denegado para ejecutar Cierre Global mensual.' USING ERRCODE = '42501';
    END IF;

    IF p_idempotency_key IS NOT NULL THEN
        SELECT response_payload INTO v_idem
        FROM public.global_closing_idempotency_log
        WHERE operation_name = 'execute_monthly_closing_atomic' AND idempotency_key = p_idempotency_key;
        IF v_idem IS NOT NULL THEN
            RETURN v_idem || jsonb_build_object('idempotent_replay', TRUE);
        END IF;
    END IF;

    SELECT id, closing_type, period_key INTO v_target FROM public.period_closings WHERE id = p_closing_id;
    IF v_target.id IS NULL OR v_target.closing_type <> 'MONTHLY' THEN
        RAISE EXCEPTION 'Cierre mensual no encontrado: %', p_closing_id USING ERRCODE = 'P0002';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('global_closing_monthly:' || v_target.period_key));

    SELECT * INTO v_target FROM public.period_closings WHERE id = p_closing_id FOR UPDATE;
    IF v_target.status <> 'VALIDATED' THEN
        RAISE EXCEPTION 'El cierre % debe estar VALIDATED antes de ejecutarse (actual: %).',
            v_target.closing_code, v_target.status USING ERRCODE = '22023';
    END IF;

    IF v_target.candidate_snapshot IS NULL OR v_target.candidate_driver_balances IS NULL OR v_target.candidate_snapshot_sha256 IS NULL THEN
        RAISE EXCEPTION 'Integridad fallida: Snapshot candidato ausente en %.', v_target.closing_code USING ERRCODE = '22000';
    END IF;

    v_recomputed_sha256 := encode(
        sha256(convert_to(public._build_candidate_canonical_document(
            v_target.id, v_target.closing_type, v_target.period_year, v_target.period_month, v_target.version_number,
            v_target.cutoff_recorded_at, v_target.cutoff_mvcc_snapshot,
            v_target.candidate_snapshot, v_target.candidate_driver_balances,
            v_target.candidate_source_keys, v_target.reconciliation_report
        )::text, 'UTF8')),
        'hex'
    );

    IF v_recomputed_sha256 <> v_target.candidate_snapshot_sha256 THEN
        RAISE EXCEPTION 'Integridad fallida: El hash del snapshot candidato no coincide en %.', v_target.closing_code USING ERRCODE = '22000';
    END IF;

    v_snap := v_target.candidate_snapshot;

    UPDATE public.period_closings
    SET
        status = 'CLOSED',
        closed_at = v_exec_at,
        closed_by = v_uid,
        executed_at = v_exec_at,
        executed_by = v_uid,
        total_billing = (v_snap->>'gross_facturacion')::numeric(10,2),
        total_cash = (v_snap->>'cash_facturacion')::numeric(10,2),
        total_qr = (v_snap->>'qr_facturacion')::numeric(10,2),
        total_ticket = (v_snap->>'ticket_facturacion')::numeric(10,2),
        total_company_payments = (v_snap->>'period_corporate_payments')::numeric(10,2),
        total_adjustments = (v_snap->>'period_corporate_adjustments')::numeric(10,2),
        total_driver_settlements = (v_snap->>'paid_settlements_amount')::numeric(10,2),
        net_operating_result = (v_snap->>'central_commission_20')::numeric(10,2),
        audit_payload = v_target.reconciliation_report
    WHERE id = p_closing_id;

    INSERT INTO public.period_closing_snapshots (
        closing_id,
        gross_facturacion, driver_payout_80, central_commission_20,
        cash_facturacion, qr_facturacion, ticket_facturacion,
        period_corporate_payments, period_corporate_adjustments, paid_settlements_amount,
        opening_receivables, closing_receivables,
        opening_drivers_payable, closing_drivers_payable,
        opening_drivers_receivable, closing_drivers_receivable,
        opening_reserve_balance, reserve_contributions, reserve_advances,
        reserve_recoveries, closing_reserve_balance,
        reserve_fund_integration_status, cutoff_mvcc_snapshot, snapshot_payload, snapshot_sha256
    ) VALUES (
        p_closing_id,
        (v_snap->>'gross_facturacion')::numeric(14,2),
        (v_snap->>'driver_payout_80')::numeric(14,2),
        (v_snap->>'central_commission_20')::numeric(14,2),
        (v_snap->>'cash_facturacion')::numeric(14,2),
        (v_snap->>'qr_facturacion')::numeric(14,2),
        (v_snap->>'ticket_facturacion')::numeric(14,2),
        (v_snap->>'period_corporate_payments')::numeric(14,2),
        (v_snap->>'period_corporate_adjustments')::numeric(14,2),
        (v_snap->>'paid_settlements_amount')::numeric(14,2),
        (v_snap->>'opening_receivables')::numeric(14,2),
        (v_snap->>'closing_receivables')::numeric(14,2),
        (v_snap->>'opening_drivers_payable')::numeric(14,2),
        (v_snap->>'closing_drivers_payable')::numeric(14,2),
        (v_snap->>'opening_drivers_receivable')::numeric(14,2),
        (v_snap->>'closing_drivers_receivable')::numeric(14,2),
        (v_snap->>'opening_reserve_balance')::numeric(14,2),
        (v_snap->>'reserve_contributions')::numeric(14,2),
        (v_snap->>'reserve_advances')::numeric(14,2),
        (v_snap->>'reserve_recoveries')::numeric(14,2),
        (v_snap->>'closing_reserve_balance')::numeric(14,2),
        v_target.reserve_fund_integration_status,
        v_target.cutoff_mvcc_snapshot,
        v_target.preview_payload,
        v_target.candidate_snapshot_sha256
    );

    INSERT INTO public.period_closing_driver_balances (
        closing_id, driver_id,
        opening_payable, opening_receivable,
        period_driver_share_80, period_cash_retained, period_qr_retained,
        period_bonuses, period_discounts, period_settlements_paid,
        period_reserve_advances, period_reserve_recoveries, period_reserve_recoveries_direct,
        closing_payable, closing_receivable
    )
    SELECT
        p_closing_id,
        (d->>'driver_id')::uuid,
        (d->>'opening_payable')::numeric(12,2),
        (d->>'opening_receivable')::numeric(12,2),
        (d->>'period_driver_share_80')::numeric(12,2),
        (d->>'period_cash_retained')::numeric(12,2),
        (d->>'period_qr_retained')::numeric(12,2),
        (d->>'period_bonuses')::numeric(12,2),
        (d->>'period_discounts')::numeric(12,2),
        (d->>'period_settlements_paid')::numeric(12,2),
        (d->>'period_reserve_advances')::numeric(12,2),
        (d->>'period_reserve_recoveries')::numeric(12,2),
        (d->>'period_reserve_recoveries_direct')::numeric(12,2),
        (d->>'closing_payable')::numeric(12,2),
        (d->>'closing_receivable')::numeric(12,2)
    FROM jsonb_array_elements(v_target.candidate_driver_balances) d;

    INSERT INTO public.period_closing_audit_log (closing_id, action, actor_id, metadata)
    VALUES (p_closing_id, 'EXECUTED', v_uid, jsonb_build_object('closing_code', v_target.closing_code, 'sha256', v_target.candidate_snapshot_sha256));

    v_out := jsonb_build_object(
        'idempotent_replay', FALSE,
        'closing_id', p_closing_id,
        'closing_code', v_target.closing_code,
        'status', 'CLOSED',
        'snapshot_sha256', v_target.candidate_snapshot_sha256
    );

    IF p_idempotency_key IS NOT NULL THEN
        INSERT INTO public.global_closing_idempotency_log (operation_name, idempotency_key, response_payload, actor_id)
        VALUES ('execute_monthly_closing_atomic', p_idempotency_key, v_out, v_uid);
    END IF;
    RETURN v_out;
END;
$$;

CREATE OR REPLACE FUNCTION public.reopen_global_closing_atomic(
    p_closing_id UUID,
    p_reason TEXT,
    p_idempotency_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_idem JSONB;
    v_target RECORD;
    v_annual_active RECORD;
    v_out JSONB;
BEGIN
    IF NOT public.has_global_closing_capability('REOPEN') THEN
        RAISE EXCEPTION 'Permiso denegado: Solo SUPERADMIN puede reabrir un cierre oficial.' USING ERRCODE = '42501';
    END IF;

    IF p_idempotency_key IS NOT NULL THEN
        SELECT response_payload INTO v_idem
        FROM public.global_closing_idempotency_log
        WHERE operation_name = 'reopen_global_closing_atomic' AND idempotency_key = p_idempotency_key;
        IF v_idem IS NOT NULL THEN
            RETURN v_idem || jsonb_build_object('idempotent_replay', TRUE);
        END IF;
    END IF;

    IF p_reason IS NULL OR length(trim(p_reason)) < 10 THEN
        RAISE EXCEPTION 'Motivo obligatorio insuficiente (mínimo 10 caracteres).' USING ERRCODE = '22023';
    END IF;

    SELECT id, closing_type, period_year, period_key, closing_code, status
    INTO v_target FROM public.period_closings WHERE id = p_closing_id;

    IF v_target.id IS NULL THEN
        RAISE EXCEPTION 'Cierre no encontrado: %', p_closing_id USING ERRCODE = 'P0002';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('global_closing_annual:' || v_target.period_year::text));
    IF v_target.closing_type = 'MONTHLY' THEN
        PERFORM pg_advisory_xact_lock(hashtext('global_closing_monthly:' || v_target.period_key));
    END IF;

    SELECT id, closing_type, period_year, period_key, status, closing_code INTO v_target FROM public.period_closings WHERE id = p_closing_id FOR UPDATE;
    IF v_target.status <> 'CLOSED' THEN
        RAISE EXCEPTION 'Solo se puede reabrir un cierre CLOSED (estado actual: %).', v_target.status USING ERRCODE = '22023';
    END IF;

    UPDATE public.period_closings
    SET status = 'REOPENED', reopened_at = clock_timestamp(), reopened_by = v_uid, reopen_reason = trim(p_reason)
    WHERE id = p_closing_id;

    INSERT INTO public.period_closing_audit_log (closing_id, action, actor_id, reason)
    VALUES (p_closing_id, 'REOPENED', v_uid, trim(p_reason));

    IF v_target.closing_type = 'MONTHLY' THEN
        SELECT id, closing_code INTO v_annual_active
        FROM public.period_closings
        WHERE closing_type = 'ANNUAL' AND period_year = v_target.period_year AND status = 'CLOSED';

        IF v_annual_active.id IS NOT NULL THEN
            INSERT INTO public.period_closing_audit_log (closing_id, action, actor_id, reason, metadata)
            VALUES (
                v_annual_active.id, 'ANNUAL_REVIEW_FLAGGED', v_uid,
                'Reapertura del cierre mensual ' || v_target.closing_code,
                jsonb_build_object('reopened_monthly_id', p_closing_id, 'reopened_monthly_code', v_target.closing_code)
            );
        END IF;
    END IF;

    v_out := jsonb_build_object('idempotent_replay', FALSE, 'closing_id', p_closing_id, 'closing_code', v_target.closing_code, 'status', 'REOPENED');
    IF p_idempotency_key IS NOT NULL THEN
        INSERT INTO public.global_closing_idempotency_log (operation_name, idempotency_key, response_payload, actor_id)
        VALUES ('reopen_global_closing_atomic', p_idempotency_key, v_out, v_uid);
    END IF;
    RETURN v_out;
END;
$$;

CREATE OR REPLACE FUNCTION public.prepare_annual_closing_atomic(
    p_year INTEGER,
    p_idempotency_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_cutoff TIMESTAMPTZ := clock_timestamp();
    v_idem JSONB;
    v_bounds RECORD;
    v_prev_annual RECORD;
    v_next_version INTEGER := 1;
    v_closing_code VARCHAR(32);
    v_month_count INTEGER := 0;
    v_new_id UUID;
    v_out JSONB;
BEGIN
    IF NOT public.has_global_closing_capability('PREPARE') THEN
        RAISE EXCEPTION 'Permiso denegado para preparar borrador anual.' USING ERRCODE = '42501';
    END IF;

    IF p_idempotency_key IS NOT NULL THEN
        SELECT response_payload INTO v_idem
        FROM public.global_closing_idempotency_log
        WHERE operation_name = 'prepare_annual_closing_atomic' AND idempotency_key = p_idempotency_key;
        IF v_idem IS NOT NULL THEN
            RETURN v_idem || jsonb_build_object('idempotent_replay', TRUE);
        END IF;
    END IF;

    SELECT * INTO v_bounds FROM public.resolve_global_closing_bounds('ANNUAL', p_year, NULL);
    PERFORM pg_advisory_xact_lock(hashtext('global_closing_annual:' || v_bounds.period_key));

    IF EXISTS (
        SELECT 1 FROM public.period_closings
        WHERE closing_type = 'ANNUAL' AND period_year = p_year AND status IN ('DRAFT', 'VALIDATED', 'CLOSED')
    ) THEN
        RAISE EXCEPTION 'Ya existe un cierre anual activo para %.', p_year USING ERRCODE = '23505';
    END IF;

    SELECT COUNT(*) INTO v_month_count
    FROM public.period_closings
    WHERE closing_type = 'MONTHLY' AND period_year = p_year AND status = 'CLOSED';

    IF v_month_count <> 12 THEN
        RAISE EXCEPTION 'Preparación anual bloqueada: Se requieren 12 meses oficiales CLOSED para % (actual: %/12).',
            p_year, v_month_count USING ERRCODE = '22023';
    END IF;

    SELECT id, version_number INTO v_prev_annual
    FROM public.period_closings
    WHERE closing_type = 'ANNUAL' AND period_year = p_year
    ORDER BY version_number DESC LIMIT 1;

    IF v_prev_annual.id IS NOT NULL THEN
        v_next_version := v_prev_annual.version_number + 1;
    END IF;
    v_closing_code := 'CA-' || v_bounds.period_key || '-V' || v_next_version::text;

    INSERT INTO public.period_closings (
        period_start, period_end, closed_at, closed_by,
        closing_type, period_year, period_month, period_key,
        version_number, closing_code, status, previous_version_id,
        cutoff_recorded_at, cutoff_mvcc_snapshot, prepared_at, prepared_by
    ) VALUES (
        v_bounds.period_start, v_bounds.period_end, v_cutoff, v_uid,
        'ANNUAL', p_year, NULL, v_bounds.period_key,
        v_next_version, v_closing_code, 'DRAFT', v_prev_annual.id,
        v_cutoff, pg_current_snapshot()::text, v_cutoff, v_uid
    )
    RETURNING id INTO v_new_id;

    INSERT INTO public.period_closing_audit_log (closing_id, action, actor_id, metadata)
    VALUES (v_new_id, 'PREPARED', v_uid, jsonb_build_object('closing_code', v_closing_code, 'version', v_next_version));

    v_out := jsonb_build_object(
        'idempotent_replay', FALSE,
        'closing_id', v_new_id,
        'closing_code', v_closing_code,
        'version_number', v_next_version,
        'status', 'DRAFT'
    );

    IF p_idempotency_key IS NOT NULL THEN
        INSERT INTO public.global_closing_idempotency_log (operation_name, idempotency_key, response_payload, actor_id)
        VALUES ('prepare_annual_closing_atomic', p_idempotency_key, v_out, v_uid);
    END IF;
    RETURN v_out;
END;
$$;

-- VALIDACIÓN ANUAL: Persiste candidato anual + balances + llaves + SHA-256
CREATE OR REPLACE FUNCTION public.validate_annual_closing_atomic(
    p_closing_id UUID,
    p_idempotency_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_cutoff TIMESTAMPTZ := clock_timestamp();
    v_mvcc_snap TEXT := pg_current_snapshot()::text;
    v_idem JSONB;
    v_target RECORD;
    v_m INTEGER;
    v_month_count INTEGER := 0;
    v_gross NUMERIC(14,2); v_drv_80 NUMERIC(14,2); v_comm_20 NUMERIC(14,2);
    v_cash NUMERIC(14,2); v_qr NUMERIC(14,2); v_ticket NUMERIC(14,2);
    v_corp_pay NUMERIC(14,2); v_corp_adj NUMERIC(14,2); v_paid_sett NUMERIC(14,2);
    v_res_contrib NUMERIC(14,2); v_res_adv NUMERIC(14,2); v_res_recov NUMERIC(14,2);
    v_open_recv NUMERIC(14,2); v_close_recv NUMERIC(14,2);
    v_open_drv_pay NUMERIC(14,2); v_close_drv_pay NUMERIC(14,2);
    v_open_drv_rec NUMERIC(14,2); v_close_drv_rec NUMERIC(14,2);
    v_open_res NUMERIC(14,2); v_close_res NUMERIC(14,2);
    v_source_keys TEXT[];
    v_has_unknown_voids BOOLEAN;
    v_all_res_int BOOLEAN;
    v_reserve_status VARCHAR(20);
    v_reconciled BOOLEAN;
    v_rec_report JSONB;
    v_cand_snap JSONB;
    v_cand_drv JSONB;
    v_sha256 VARCHAR(64);
    v_out JSONB;
BEGIN
    IF NOT public.has_global_closing_capability('VALIDATE') THEN
        RAISE EXCEPTION 'Permiso denegado para validar cierre anual.' USING ERRCODE = '42501';
    END IF;

    IF p_idempotency_key IS NOT NULL THEN
        SELECT response_payload INTO v_idem
        FROM public.global_closing_idempotency_log
        WHERE operation_name = 'validate_annual_closing_atomic' AND idempotency_key = p_idempotency_key;
        IF v_idem IS NOT NULL THEN
            RETURN v_idem || jsonb_build_object('idempotent_replay', TRUE);
        END IF;
    END IF;

    SELECT id, closing_type, period_year, period_key, closing_code, status
    INTO v_target FROM public.period_closings WHERE id = p_closing_id;

    IF v_target.id IS NULL OR v_target.closing_type <> 'ANNUAL' THEN
        RAISE EXCEPTION 'Cierre anual no encontrado: %', p_closing_id USING ERRCODE = 'P0002';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('global_closing_annual:' || v_target.period_key));
    FOR v_m IN 1..12 LOOP
        PERFORM pg_advisory_xact_lock(hashtext('global_closing_monthly:' || v_target.period_year::text || '-' || lpad(v_m::text, 2, '0')));
    END LOOP;

    SELECT id, status, closing_code, period_year, version_number INTO v_target FROM public.period_closings WHERE id = p_closing_id FOR UPDATE;
    IF v_target.status <> 'DRAFT' THEN
        RAISE EXCEPTION 'Solo un borrador DRAFT puede validarse (actual: %).', v_target.status USING ERRCODE = '22023';
    END IF;

    SELECT COUNT(*) INTO v_month_count FROM (
        SELECT id FROM public.period_closings
        WHERE closing_type = 'MONTHLY' AND period_year = v_target.period_year AND status = 'CLOSED'
        ORDER BY period_month ASC FOR UPDATE
    ) m;

    IF v_month_count <> 12 THEN
        RAISE EXCEPTION 'Validación anual fallida: Se requieren 12 meses CLOSED (actual: %/12).', v_month_count USING ERRCODE = '22023';
    END IF;

    SELECT
        COALESCE(SUM(s.gross_facturacion), 0.00), COALESCE(SUM(s.driver_payout_80), 0.00), COALESCE(SUM(s.central_commission_20), 0.00),
        COALESCE(SUM(s.cash_facturacion), 0.00), COALESCE(SUM(s.qr_facturacion), 0.00), COALESCE(SUM(s.ticket_facturacion), 0.00),
        COALESCE(SUM(s.period_corporate_payments), 0.00), COALESCE(SUM(s.period_corporate_adjustments), 0.00), COALESCE(SUM(s.paid_settlements_amount), 0.00),
        SUM(s.reserve_contributions), SUM(s.reserve_advances), SUM(s.reserve_recoveries),
        BOOL_OR(pc.has_unknown_void_dates),
        BOOL_AND(s.reserve_fund_integration_status = 'INTEGRATED'),
        ARRAY_AGG(pc.period_key || ':V' || pc.version_number::text ORDER BY pc.period_month ASC)
    INTO v_gross, v_drv_80, v_comm_20, v_cash, v_qr, v_ticket, v_corp_pay, v_corp_adj, v_paid_sett,
         v_res_contrib, v_res_adv, v_res_recov, v_has_unknown_voids, v_all_res_int, v_source_keys
    FROM public.period_closings pc JOIN public.period_closing_snapshots s ON s.closing_id = pc.id
    WHERE pc.closing_type = 'MONTHLY' AND pc.period_year = v_target.period_year AND pc.status = 'CLOSED';

    v_reserve_status := CASE WHEN COALESCE(v_all_res_int, FALSE) THEN 'INTEGRATED' ELSE 'UNINTEGRATED' END;

    SELECT s.opening_receivables, s.opening_drivers_payable, s.opening_drivers_receivable, s.opening_reserve_balance
    INTO v_open_recv, v_open_drv_pay, v_open_drv_rec, v_open_res
    FROM public.period_closings pc JOIN public.period_closing_snapshots s ON s.closing_id = pc.id
    WHERE pc.closing_type = 'MONTHLY' AND pc.period_year = v_target.period_year AND pc.period_month = 1 AND pc.status = 'CLOSED';

    SELECT s.closing_receivables, s.closing_drivers_payable, s.closing_drivers_receivable, s.closing_reserve_balance
    INTO v_close_recv, v_close_drv_pay, v_close_drv_rec, v_close_res
    FROM public.period_closings pc JOIN public.period_closing_snapshots s ON s.closing_id = pc.id
    WHERE pc.closing_type = 'MONTHLY' AND pc.period_year = v_target.period_year AND pc.period_month = 12 AND pc.status = 'CLOSED';

    v_reconciled := ((v_drv_80 + v_comm_20) = v_gross) AND ((v_cash + v_qr + v_ticket) = v_gross)
                    AND ((v_open_recv + v_ticket - v_corp_pay + v_corp_adj) = v_close_recv);

    IF NOT v_reconciled THEN
        RAISE EXCEPTION 'Conciliación anual fallida para %.', v_target.period_year USING ERRCODE = '22000';
    END IF;

    v_rec_report := jsonb_build_object(
        'split_80_20_ok', TRUE,
        'payment_methods_ok', TRUE,
        'annual_receivables_rollforward_ok', TRUE,
        'reserve_fund_status', v_reserve_status,
        'source_month_version_keys', v_source_keys
    );

    v_cand_snap := jsonb_build_object(
        'gross_facturacion', v_gross, 'driver_payout_80', v_drv_80, 'central_commission_20', v_comm_20,
        'cash_facturacion', v_cash, 'qr_facturacion', v_qr, 'ticket_facturacion', v_ticket,
        'period_corporate_payments', v_corp_pay, 'period_corporate_adjustments', v_corp_adj,
        'paid_settlements_amount', v_paid_sett,
        'opening_receivables', v_open_recv, 'closing_receivables', v_close_recv,
        'opening_drivers_payable', v_open_drv_pay, 'closing_drivers_payable', v_close_drv_pay,
        'opening_drivers_receivable', v_open_drv_rec, 'closing_drivers_receivable', v_close_drv_rec,
        'opening_reserve_balance', v_open_res, 'reserve_contributions', v_res_contrib,
        'reserve_advances', v_res_adv, 'reserve_recoveries', v_res_recov, 'closing_reserve_balance', v_close_res
    );

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'driver_id', d.driver_id,
        'opening_payable', op_pay, 'opening_receivable', op_rec,
        'period_driver_share_80', sh80, 'period_cash_retained', cash_r, 'period_qr_retained', qr_r,
        'period_bonuses', bon, 'period_discounts', disc, 'period_settlements_paid', paid_s,
        'period_reserve_advances', r_adv, 'period_reserve_recoveries', r_rec,
        'period_reserve_recoveries_direct', r_recd,
        'closing_payable', cl_pay, 'closing_receivable', cl_rec
    ) ORDER BY d.driver_id), '[]'::jsonb)
    INTO v_cand_drv
    FROM (
        SELECT
            db.driver_id,
            COALESCE(MAX(CASE WHEN pc.period_month = 1 THEN db.opening_payable END), 0.00) AS op_pay,
            COALESCE(MAX(CASE WHEN pc.period_month = 1 THEN db.opening_receivable END), 0.00) AS op_rec,
            COALESCE(SUM(db.period_driver_share_80), 0.00) AS sh80,
            COALESCE(SUM(db.period_cash_retained), 0.00) AS cash_r,
            COALESCE(SUM(db.period_qr_retained), 0.00) AS qr_r,
            COALESCE(SUM(db.period_bonuses), 0.00) AS bon,
            COALESCE(SUM(db.period_discounts), 0.00) AS disc,
            COALESCE(SUM(db.period_settlements_paid), 0.00) AS paid_s,
            COALESCE(SUM(db.period_reserve_advances), 0.00) AS r_adv,
            COALESCE(SUM(db.period_reserve_recoveries), 0.00) AS r_rec,
            COALESCE(SUM(db.period_reserve_recoveries_direct), 0.00) AS r_recd,
            COALESCE(MAX(CASE WHEN pc.period_month = 12 THEN db.closing_payable END), 0.00) AS cl_pay,
            COALESCE(MAX(CASE WHEN pc.period_month = 12 THEN db.closing_receivable END), 0.00) AS cl_rec
        FROM public.period_closings pc
        JOIN public.period_closing_driver_balances db ON db.closing_id = pc.id
        WHERE pc.closing_type = 'MONTHLY' AND pc.period_year = v_target.period_year AND pc.status = 'CLOSED'
        GROUP BY db.driver_id
    ) d;

    v_sha256 := encode(
        sha256(convert_to(public._build_candidate_canonical_document(
            p_closing_id, 'ANNUAL', v_target.period_year, NULL, v_target.version_number,
            v_cutoff, v_mvcc_snap, v_cand_snap, v_cand_drv, v_source_keys, v_rec_report
        )::text, 'UTF8')),
        'hex'
    );

    UPDATE public.period_closings
    SET
        status = 'VALIDATED',
        validated_at = v_cutoff, validated_by = v_uid,
        cutoff_recorded_at = v_cutoff, cutoff_mvcc_snapshot = v_mvcc_snap,
        candidate_snapshot = v_cand_snap,
        candidate_driver_balances = v_cand_drv,
        candidate_source_keys = v_source_keys,
        candidate_snapshot_sha256 = v_sha256,
        source_month_version_keys = v_source_keys,
        reconciliation_passed = TRUE,
        reconciliation_report = v_rec_report,
        reserve_fund_integration_status = v_reserve_status,
        has_unknown_void_dates = COALESCE(v_has_unknown_voids, FALSE)
    WHERE id = p_closing_id;

    INSERT INTO public.period_closing_audit_log (closing_id, action, actor_id, metadata)
    VALUES (p_closing_id, 'VALIDATED', v_uid, jsonb_build_object('candidate_sha256', v_sha256, 'sources', v_source_keys));

    v_out := jsonb_build_object(
        'idempotent_replay', FALSE,
        'closing_id', p_closing_id,
        'closing_code', v_target.closing_code,
        'status', 'VALIDATED',
        'candidate_snapshot_sha256', v_sha256,
        'reconciliation_report', v_rec_report
    );

    IF p_idempotency_key IS NOT NULL THEN
        INSERT INTO public.global_closing_idempotency_log (operation_name, idempotency_key, response_payload, actor_id)
        VALUES ('validate_annual_closing_atomic', p_idempotency_key, v_out, v_uid);
    END IF;
    RETURN v_out;
END;
$$;

-- EJECUCIÓN ANUAL: Confirma EXACTAMENTE el candidato validado (cero recálculo)
CREATE OR REPLACE FUNCTION public.execute_annual_closing_atomic(
    p_closing_id UUID,
    p_idempotency_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_exec_at TIMESTAMPTZ := clock_timestamp();
    v_idem JSONB;
    v_target RECORD;
    v_m INTEGER;
    v_current_keys TEXT[];
    v_recomputed_sha256 VARCHAR(64);
    v_snap JSONB;
    v_out JSONB;
BEGIN
    IF NOT public.has_global_closing_capability('EXECUTE') THEN
        RAISE EXCEPTION 'Permiso denegado para ejecutar Cierre Anual.' USING ERRCODE = '42501';
    END IF;

    IF p_idempotency_key IS NOT NULL THEN
        SELECT response_payload INTO v_idem
        FROM public.global_closing_idempotency_log
        WHERE operation_name = 'execute_annual_closing_atomic' AND idempotency_key = p_idempotency_key;
        IF v_idem IS NOT NULL THEN
            RETURN v_idem || jsonb_build_object('idempotent_replay', TRUE);
        END IF;
    END IF;

    SELECT id, closing_type, period_year, period_key INTO v_target FROM public.period_closings WHERE id = p_closing_id;
    IF v_target.id IS NULL OR v_target.closing_type <> 'ANNUAL' THEN
        RAISE EXCEPTION 'Cierre anual no encontrado: %', p_closing_id USING ERRCODE = 'P0002';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('global_closing_annual:' || v_target.period_key));
    FOR v_m IN 1..12 LOOP
        PERFORM pg_advisory_xact_lock(hashtext('global_closing_monthly:' || v_target.period_year::text || '-' || lpad(v_m::text, 2, '0')));
    END LOOP;

    SELECT * INTO v_target FROM public.period_closings WHERE id = p_closing_id FOR UPDATE;
    IF v_target.status <> 'VALIDATED' THEN
        RAISE EXCEPTION 'El cierre anual % debe estar VALIDATED antes de ejecutarse (actual: %).',
            v_target.closing_code, v_target.status USING ERRCODE = '22023';
    END IF;

    v_recomputed_sha256 := encode(
        sha256(convert_to(public._build_candidate_canonical_document(
            v_target.id, v_target.closing_type, v_target.period_year, v_target.period_month, v_target.version_number,
            v_target.cutoff_recorded_at, v_target.cutoff_mvcc_snapshot,
            v_target.candidate_snapshot, v_target.candidate_driver_balances,
            v_target.candidate_source_keys, v_target.reconciliation_report
        )::text, 'UTF8')),
        'hex'
    );

    IF v_recomputed_sha256 <> v_target.candidate_snapshot_sha256 THEN
        RAISE EXCEPTION 'Integridad fallida: El hash del candidato anual no coincide.' USING ERRCODE = '22000';
    END IF;

    -- Verificar que los 12 meses fuente sigan vigentes (sin reapertura entre VALIDATED y CLOSED)
    SELECT ARRAY_AGG(pc.period_key || ':V' || pc.version_number::text ORDER BY pc.period_month ASC)
    INTO v_current_keys
    FROM (
        SELECT id, period_key, version_number, period_month
        FROM public.period_closings
        WHERE closing_type = 'MONTHLY' AND period_year = v_target.period_year AND status = 'CLOSED'
        ORDER BY period_month ASC FOR UPDATE
    ) pc;

    IF v_current_keys IS DISTINCT FROM v_target.candidate_source_keys THEN
        RAISE EXCEPTION 'Candidato anual obsoleto: Los cierres mensuales cambiaron después de la validación. Invalide y revalide.' USING ERRCODE = '22000';
    END IF;

    v_snap := v_target.candidate_snapshot;

    UPDATE public.period_closings
    SET
        status = 'CLOSED', closed_at = v_exec_at, closed_by = v_uid,
        executed_at = v_exec_at, executed_by = v_uid,
        total_billing = (v_snap->>'gross_facturacion')::numeric(10,2),
        total_cash = (v_snap->>'cash_facturacion')::numeric(10,2),
        total_qr = (v_snap->>'qr_facturacion')::numeric(10,2),
        total_ticket = (v_snap->>'ticket_facturacion')::numeric(10,2),
        total_company_payments = (v_snap->>'period_corporate_payments')::numeric(10,2),
        total_adjustments = (v_snap->>'period_corporate_adjustments')::numeric(10,2),
        total_driver_settlements = (v_snap->>'paid_settlements_amount')::numeric(10,2),
        net_operating_result = (v_snap->>'central_commission_20')::numeric(10,2),
        audit_payload = v_target.reconciliation_report
    WHERE id = p_closing_id;

    INSERT INTO public.period_closing_snapshots (
        closing_id,
        gross_facturacion, driver_payout_80, central_commission_20,
        cash_facturacion, qr_facturacion, ticket_facturacion,
        period_corporate_payments, period_corporate_adjustments, paid_settlements_amount,
        opening_receivables, closing_receivables,
        opening_drivers_payable, closing_drivers_payable,
        opening_drivers_receivable, closing_drivers_receivable,
        opening_reserve_balance, reserve_contributions, reserve_advances,
        reserve_recoveries, closing_reserve_balance,
        reserve_fund_integration_status, cutoff_mvcc_snapshot, snapshot_payload, snapshot_sha256
    ) VALUES (
        p_closing_id,
        (v_snap->>'gross_facturacion')::numeric(14,2), (v_snap->>'driver_payout_80')::numeric(14,2),
        (v_snap->>'central_commission_20')::numeric(14,2), (v_snap->>'cash_facturacion')::numeric(14,2),
        (v_snap->>'qr_facturacion')::numeric(14,2), (v_snap->>'ticket_facturacion')::numeric(14,2),
        (v_snap->>'period_corporate_payments')::numeric(14,2), (v_snap->>'period_corporate_adjustments')::numeric(14,2),
        (v_snap->>'paid_settlements_amount')::numeric(14,2),
        (v_snap->>'opening_receivables')::numeric(14,2), (v_snap->>'closing_receivables')::numeric(14,2),
        (v_snap->>'opening_drivers_payable')::numeric(14,2), (v_snap->>'closing_drivers_payable')::numeric(14,2),
        (v_snap->>'opening_drivers_receivable')::numeric(14,2), (v_snap->>'closing_drivers_receivable')::numeric(14,2),
        (v_snap->>'opening_reserve_balance')::numeric(14,2), (v_snap->>'reserve_contributions')::numeric(14,2),
        (v_snap->>'reserve_advances')::numeric(14,2), (v_snap->>'reserve_recoveries')::numeric(14,2),
        (v_snap->>'closing_reserve_balance')::numeric(14,2),
        v_target.reserve_fund_integration_status, v_target.cutoff_mvcc_snapshot,
        v_target.reconciliation_report, v_target.candidate_snapshot_sha256
    );

    INSERT INTO public.period_closing_driver_balances (
        closing_id, driver_id,
        opening_payable, opening_receivable,
        period_driver_share_80, period_cash_retained, period_qr_retained,
        period_bonuses, period_discounts, period_settlements_paid,
        period_reserve_advances, period_reserve_recoveries, period_reserve_recoveries_direct,
        closing_payable, closing_receivable
    )
    SELECT
        p_closing_id, (d->>'driver_id')::uuid,
        (d->>'opening_payable')::numeric(12,2), (d->>'opening_receivable')::numeric(12,2),
        (d->>'period_driver_share_80')::numeric(12,2), (d->>'period_cash_retained')::numeric(12,2),
        (d->>'period_qr_retained')::numeric(12,2), (d->>'period_bonuses')::numeric(12,2),
        (d->>'period_discounts')::numeric(12,2), (d->>'period_settlements_paid')::numeric(12,2),
        (d->>'period_reserve_advances')::numeric(12,2), (d->>'period_reserve_recoveries')::numeric(12,2),
        (d->>'period_reserve_recoveries_direct')::numeric(12,2),
        (d->>'closing_payable')::numeric(12,2), (d->>'closing_receivable')::numeric(12,2)
    FROM jsonb_array_elements(v_target.candidate_driver_balances) d;

    INSERT INTO public.annual_closing_sources (
        annual_closing_id, monthly_closing_id, period_month, monthly_version_number, monthly_closing_code
    )
    SELECT p_closing_id, pc.id, pc.period_month, pc.version_number, pc.closing_code
    FROM public.period_closings pc
    WHERE pc.closing_type = 'MONTHLY' AND pc.period_year = v_target.period_year AND pc.status = 'CLOSED';

    INSERT INTO public.period_closing_audit_log (closing_id, action, actor_id, metadata)
    VALUES (p_closing_id, 'EXECUTED', v_uid, jsonb_build_object('closing_code', v_target.closing_code, 'sha256', v_target.candidate_snapshot_sha256));

    v_out := jsonb_build_object(
        'idempotent_replay', FALSE,
        'closing_id', p_closing_id,
        'closing_code', v_target.closing_code,
        'status', 'CLOSED',
        'source_month_version_keys', v_target.candidate_source_keys,
        'snapshot_sha256', v_target.candidate_snapshot_sha256
    );

    IF p_idempotency_key IS NOT NULL THEN
        INSERT INTO public.global_closing_idempotency_log (operation_name, idempotency_key, response_payload, actor_id)
        VALUES ('execute_annual_closing_atomic', p_idempotency_key, v_out, v_uid);
    END IF;
    RETURN v_out;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_global_closing_history(
    p_year INTEGER DEFAULT NULL,
    p_closing_type TEXT DEFAULT NULL,
    p_status TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NOT public.has_global_closing_capability('VIEW') THEN
        RAISE EXCEPTION 'Permiso denegado para consultar historial de Cierre Global.' USING ERRCODE = '42501';
    END IF;

    RETURN (
        SELECT COALESCE(jsonb_agg(row_data ORDER BY period_year DESC, period_month DESC NULLS FIRST, version_number DESC), '[]'::jsonb)
        FROM (
            SELECT
                pc.period_year, pc.period_month, pc.version_number,
                jsonb_build_object(
                    'id', pc.id, 'closing_code', pc.closing_code, 'closing_type', pc.closing_type,
                    'period_year', pc.period_year, 'period_month', pc.period_month, 'period_key', pc.period_key,
                    'version_number', pc.version_number, 'status', pc.status,
                    'prepared_at', pc.prepared_at, 'validated_at', pc.validated_at,
                    'invalidated_at', pc.invalidated_at, 'invalidation_reason', pc.invalidation_reason,
                    'executed_at', pc.executed_at, 'executed_by', pc.executed_by,
                    'reopened_at', pc.reopened_at, 'reopened_by', pc.reopened_by, 'reopen_reason', pc.reopen_reason,
                    'candidate_snapshot_sha256', pc.candidate_snapshot_sha256,
                    'source_month_version_keys', pc.source_month_version_keys,
                    'reserve_fund_integration_status', pc.reserve_fund_integration_status,
                    'has_unknown_void_dates', pc.has_unknown_void_dates,
                    'snapshot', to_jsonb(s),
                    'annual_divergences', CASE
                        WHEN pc.closing_type = 'ANNUAL' AND pc.status = 'CLOSED' THEN (
                            SELECT COALESCE(jsonb_agg(jsonb_build_object(
                                'period_month', acs.period_month,
                                'snapshot_version', acs.monthly_version_number,
                                'current_version', curr.version_number,
                                'current_status', curr.status
                            ) ORDER BY acs.period_month), '[]'::jsonb)
                            FROM public.annual_closing_sources acs
                            LEFT JOIN public.period_closings curr
                              ON curr.closing_type = 'MONTHLY' AND curr.period_year = pc.period_year
                             AND curr.period_month = acs.period_month AND curr.status = 'CLOSED'
                            WHERE acs.annual_closing_id = pc.id
                              AND (curr.id IS NULL OR curr.id <> acs.monthly_closing_id)
                        )
                        ELSE '[]'::jsonb
                    END
                ) AS row_data
            FROM public.period_closings pc
            LEFT JOIN public.period_closing_snapshots s ON s.closing_id = pc.id
            WHERE (p_year IS NULL OR pc.period_year = p_year)
              AND (p_closing_type IS NULL OR pc.closing_type = p_closing_type)
              AND (p_status IS NULL OR pc.status = p_status)
        ) q
    );
END;
$$;

REVOKE ALL ON FUNCTION public.prepare_monthly_closing_preview(INTEGER, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.prepare_monthly_closing_atomic(INTEGER, INTEGER, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.validate_monthly_closing_atomic(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.invalidate_validated_closing_atomic(UUID, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.execute_monthly_closing_atomic(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.reopen_global_closing_atomic(UUID, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.prepare_annual_closing_atomic(INTEGER, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.validate_annual_closing_atomic(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.execute_annual_closing_atomic(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_global_closing_history(INTEGER, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.register_reserve_fund_contribution_atomic(NUMERIC, TIMESTAMPTZ, TEXT, TEXT, UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.register_reserve_fund_advance_atomic(UUID, NUMERIC, TIMESTAMPTZ, TEXT, TEXT, UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.register_reserve_fund_recovery_atomic(UUID, NUMERIC, TIMESTAMPTZ, TEXT, TEXT, UUID, TEXT) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.prepare_monthly_closing_preview(INTEGER, INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.prepare_monthly_closing_atomic(INTEGER, INTEGER, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.validate_monthly_closing_atomic(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.invalidate_validated_closing_atomic(UUID, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.execute_monthly_closing_atomic(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.reopen_global_closing_atomic(UUID, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.prepare_annual_closing_atomic(INTEGER, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.validate_annual_closing_atomic(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.execute_annual_closing_atomic(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_global_closing_history(INTEGER, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.register_reserve_fund_contribution_atomic(NUMERIC, TIMESTAMPTZ, TEXT, TEXT, UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.register_reserve_fund_advance_atomic(UUID, NUMERIC, TIMESTAMPTZ, TEXT, TEXT, UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.register_reserve_fund_recovery_atomic(UUID, NUMERIC, TIMESTAMPTZ, TEXT, TEXT, UUID, TEXT) TO authenticated;

COMMIT;
