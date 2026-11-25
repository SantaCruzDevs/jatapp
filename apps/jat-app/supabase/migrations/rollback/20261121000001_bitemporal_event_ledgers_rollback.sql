-- ==============================================================================
-- ROLLBACK: 20261121000001_bitemporal_event_ledgers_rollback.sql
-- PURPOSE:
--   Revierte de forma segura los triggers, tablas de eventos y columnas de
--   trazabilidad de la Etapa 1 sin eliminar datos operativos existentes.
--   Aborta si existen eventos no-baseline capturados tras la activación.
-- ==============================================================================

BEGIN;

DO $$
DECLARE
    v_has_live_events BOOLEAN := FALSE;
BEGIN
    IF to_regclass('public.ride_financial_events') IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.ride_financial_events WHERE NOT is_baseline LIMIT 1) THEN
        v_has_live_events := TRUE;
    END IF;
    IF to_regclass('public.company_financial_events') IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.company_financial_events WHERE NOT is_baseline LIMIT 1) THEN
        v_has_live_events := TRUE;
    END IF;
    IF to_regclass('public.driver_obligation_events') IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.driver_obligation_events WHERE NOT is_baseline LIMIT 1) THEN
        v_has_live_events := TRUE;
    END IF;
    IF to_regclass('public.company_tax_mode_history') IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.company_tax_mode_history WHERE NOT is_baseline LIMIT 1) THEN
        v_has_live_events := TRUE;
    END IF;

    IF v_has_live_events THEN
        RAISE EXCEPTION 'ROLLBACK ETAPA 1 ABORTADO: Existen eventos bitemporales capturados posteriores al backfill inicial.'
            USING ERRCODE = '42501';
    END IF;
END $$;

DROP TRIGGER IF EXISTS trg_capture_driver_obligation_event ON public.driver_settlements;
DROP TRIGGER IF EXISTS trg_capture_company_adjustment_event ON public.company_adjustments;
DROP TRIGGER IF EXISTS trg_capture_company_allocation_event ON public.company_payment_allocations;
DROP TRIGGER IF EXISTS trg_capture_company_payment_event ON public.company_payments;
DROP TRIGGER IF EXISTS trg_capture_ride_financial_event ON public.rides;
DROP TRIGGER IF EXISTS trg_capture_company_tax_mode ON public.companies;
DROP TRIGGER IF EXISTS trg_rides_set_effective_tax_mode ON public.rides;

DROP TRIGGER IF EXISTS trg_protect_payment_allocations_dates ON public.company_payment_allocations;
DROP TRIGGER IF EXISTS trg_protect_driver_settlements_dates ON public.driver_settlements;
DROP TRIGGER IF EXISTS trg_protect_company_adjustments_dates ON public.company_adjustments;
DROP TRIGGER IF EXISTS trg_protect_company_payments_dates ON public.company_payments;
DROP TRIGGER IF EXISTS trg_protect_rides_dates ON public.rides;

DROP FUNCTION IF EXISTS public.capture_driver_obligation_event();
DROP FUNCTION IF EXISTS public.capture_company_adjustment_event();
DROP FUNCTION IF EXISTS public.capture_company_allocation_event();
DROP FUNCTION IF EXISTS public.capture_company_payment_event();
DROP FUNCTION IF EXISTS public.capture_ride_financial_event();
DROP FUNCTION IF EXISTS public.capture_company_tax_mode_history();
DROP FUNCTION IF EXISTS public.set_ride_effective_tax_mode();

DROP FUNCTION IF EXISTS public.protect_payment_allocations_economic_dates();
DROP FUNCTION IF EXISTS public.protect_driver_settlements_economic_dates();
DROP FUNCTION IF EXISTS public.protect_company_adjustments_economic_dates();
DROP FUNCTION IF EXISTS public.protect_company_payments_economic_dates();
DROP FUNCTION IF EXISTS public.protect_rides_economic_dates();

DROP TABLE IF EXISTS public.driver_obligation_events;
DROP TABLE IF EXISTS public.company_financial_events;
DROP TABLE IF EXISTS public.ride_financial_events;
DROP TABLE IF EXISTS public.company_tax_mode_history;

ALTER TABLE public.company_payments DROP COLUMN IF EXISTS voided_at;
ALTER TABLE public.company_adjustments DROP COLUMN IF EXISTS voided_at;
ALTER TABLE public.driver_settlements DROP COLUMN IF EXISTS voided_at;
ALTER TABLE public.rides DROP CONSTRAINT IF EXISTS chk_rides_effective_tax_mode;
ALTER TABLE public.rides DROP COLUMN IF EXISTS effective_tax_mode;

COMMIT;
