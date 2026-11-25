-- ==============================================================================
-- ROLLBACK: 20261124000002_global_closing_fase_c1_rollback.sql
-- Revierte los cambios de Fase C.1 de forma segura.
-- Se detiene si existen snapshots con valores no nulos/distintos de cero en
-- las nuevas columnas para evitar pérdida de datos.
-- ==============================================================================

BEGIN;

DO $$
DECLARE
    v_cnt INTEGER := 0;
BEGIN
    SELECT COUNT(*) INTO v_cnt
    FROM public.period_closing_snapshots
    WHERE renditions_received_amount <> 0.00
       OR void_reversals_amount <> 0.00;
    IF v_cnt > 0 THEN
        RAISE EXCEPTION 'ROLLBACK BLOQUEADO: existen % snapshots con renditions_received_amount o void_reversals_amount != 0.00.', v_cnt;
    END IF;

    SELECT COUNT(*) INTO v_cnt
    FROM public.period_closing_driver_balances
    WHERE period_renditions_received <> 0.00
       OR period_void_adjustments <> 0.00;
    IF v_cnt > 0 THEN
        RAISE EXCEPTION 'ROLLBACK BLOQUEADO: existen % registros de balance por motoquero con period_renditions_received o period_void_adjustments != 0.00.', v_cnt;
    END IF;
END $$;

-- Nota: Las definiciones previas de _compute_monthly_closing_cut,
-- execute_monthly_closing_atomic, validate_annual_closing_atomic y
-- execute_annual_closing_atomic deben restaurarse desde 20261122000001_global_closing_stage2.sql
-- antes o junto con la eliminación de las columnas en entornos con datos.

ALTER TABLE public.period_closing_driver_balances
    DROP COLUMN IF EXISTS period_void_adjustments,
    DROP COLUMN IF EXISTS period_renditions_received;

ALTER TABLE public.period_closing_snapshots
    DROP COLUMN IF EXISTS void_reversals_amount,
    DROP COLUMN IF EXISTS renditions_received_amount;

COMMIT;
