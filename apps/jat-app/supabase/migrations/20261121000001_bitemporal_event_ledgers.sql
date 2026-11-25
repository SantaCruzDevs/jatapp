-- ==============================================================================
-- MIGRATION: 20261121000001_bitemporal_event_ledgers.sql
-- ETAPA 1: Historial Temporal y Eventos Financieros (Cierre Global)
--
-- OBJETIVO:
--   1. Incorporar tablas inmutables append-only de eventos financieros bitemporales
--      (effective_at + recorded_at via clock_timestamp() + event_sequence IDENTITY):
--        - public.company_tax_mode_history
--        - public.ride_financial_events
--        - public.company_financial_events
--        - public.driver_obligation_events
--   2. Incorporar columnas de trazabilidad temporal (sin alterar RPCs protegidas):
--        - public.rides.effective_tax_mode
--        - public.driver_settlements.voided_at
--        - public.company_adjustments.voided_at
--   3. Instalar triggers pasivos de captura histórica y triggers de protección de
--      fechas económicas originales.
--   4. Ejecutar backfill idempotente de línea base observada (sin inventar historia).
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Columnas adicionales en tablas operativas existentes
-- ------------------------------------------------------------------------------
ALTER TABLE public.rides
  ADD COLUMN IF NOT EXISTS effective_tax_mode VARCHAR(20) DEFAULT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_rides_effective_tax_mode') THEN
    ALTER TABLE public.rides
      ADD CONSTRAINT chk_rides_effective_tax_mode
      CHECK (effective_tax_mode IS NULL OR effective_tax_mode IN ('IVA_13', 'EFECTIVA_14_94', 'SIN_FACTURA'));
  END IF;
END $$;

ALTER TABLE public.company_payments
  ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ DEFAULT NULL;

ALTER TABLE public.driver_settlements
  ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ DEFAULT NULL;

ALTER TABLE public.company_adjustments
  ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ DEFAULT NULL;

-- ------------------------------------------------------------------------------
-- 2. Tabla de vigencia tributaria histórica: public.company_tax_mode_history
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.company_tax_mode_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_sequence BIGINT GENERATED ALWAYS AS IDENTITY NOT NULL,
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  tax_mode VARCHAR(20) NOT NULL CHECK (tax_mode IN ('IVA_13', 'EFECTIVA_14_94', 'SIN_FACTURA')),
  valid_from TIMESTAMPTZ NOT NULL,
  valid_to TIMESTAMPTZ NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  changed_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  is_baseline BOOLEAN NOT NULL DEFAULT FALSE,
  reason TEXT NULL,
  CONSTRAINT chk_tax_history_range CHECK (valid_to IS NULL OR valid_from <= valid_to)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_company_tax_mode_active
  ON public.company_tax_mode_history (company_id)
  WHERE (valid_to IS NULL);

CREATE INDEX IF NOT EXISTS idx_company_tax_mode_lookup
  ON public.company_tax_mode_history (company_id, valid_from DESC, event_sequence DESC);

-- ------------------------------------------------------------------------------
-- 3. Tabla de eventos financieros de carreras: public.ride_financial_events
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ride_financial_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_sequence BIGINT GENERATED ALWAYS AS IDENTITY NOT NULL,
  ride_id UUID NOT NULL,
  operation_type VARCHAR(10) NOT NULL CHECK (operation_type IN ('INSERT', 'UPDATE', 'DELETE')),
  old_values JSONB NULL,
  new_values JSONB NULL,
  effective_at TIMESTAMPTZ NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  actor_id UUID NULL,
  is_baseline BOOLEAN NOT NULL DEFAULT FALSE,
  reason TEXT NULL,
  operation_tx_id TEXT NOT NULL DEFAULT txid_current()::text
);

CREATE INDEX IF NOT EXISTS idx_ride_fin_events_reconstruct
  ON public.ride_financial_events (ride_id, recorded_at DESC, event_sequence DESC);

CREATE INDEX IF NOT EXISTS idx_ride_fin_events_bitemporal
  ON public.ride_financial_events (effective_at, recorded_at, event_sequence);

-- ------------------------------------------------------------------------------
-- 4. Tabla de eventos financieros corporativos: public.company_financial_events
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.company_financial_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_sequence BIGINT GENERATED ALWAYS AS IDENTITY NOT NULL,
  entity_type VARCHAR(20) NOT NULL CHECK (entity_type IN ('PAYMENT', 'ALLOCATION', 'ADJUSTMENT')),
  entity_id UUID NOT NULL,
  company_id UUID NULL,
  event_type VARCHAR(20) NOT NULL CHECK (event_type IN ('CREATED', 'CONFIRMED', 'UPDATED', 'VOIDED', 'DELETED')),
  old_values JSONB NULL,
  new_values JSONB NULL,
  effective_at TIMESTAMPTZ NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  actor_id UUID NULL,
  is_baseline BOOLEAN NOT NULL DEFAULT FALSE,
  reason TEXT NULL,
  operation_tx_id TEXT NOT NULL DEFAULT txid_current()::text
);

CREATE INDEX IF NOT EXISTS idx_comp_fin_events_reconstruct
  ON public.company_financial_events (entity_type, entity_id, recorded_at DESC, event_sequence DESC);

CREATE INDEX IF NOT EXISTS idx_comp_fin_events_bitemporal
  ON public.company_financial_events (company_id, effective_at, recorded_at, event_sequence);

-- ------------------------------------------------------------------------------
-- 5. Tabla de eventos de obligaciones con motoqueros: public.driver_obligation_events
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.driver_obligation_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_sequence BIGINT GENERATED ALWAYS AS IDENTITY NOT NULL,
  settlement_id UUID NOT NULL,
  driver_id UUID NOT NULL,
  event_type VARCHAR(30) NOT NULL CHECK (
    event_type IN ('SETTLEMENT_CREATED', 'SETTLEMENT_UPDATED', 'SETTLEMENT_PAID', 'SETTLEMENT_VOIDED', 'SETTLEMENT_DELETED')
  ),
  old_values JSONB NULL,
  new_values JSONB NULL,
  effective_at TIMESTAMPTZ NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  actor_id UUID NULL,
  is_baseline BOOLEAN NOT NULL DEFAULT FALSE,
  reason TEXT NULL,
  operation_tx_id TEXT NOT NULL DEFAULT txid_current()::text
);

CREATE INDEX IF NOT EXISTS idx_drv_obl_events_reconstruct
  ON public.driver_obligation_events (settlement_id, recorded_at DESC, event_sequence DESC);

CREATE INDEX IF NOT EXISTS idx_drv_obl_events_bitemporal
  ON public.driver_obligation_events (driver_id, effective_at, recorded_at, event_sequence);

-- ------------------------------------------------------------------------------
-- 6. Funciones Trigger de Protección de Fechas Económicas Originales
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.protect_rides_economic_dates()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Las fechas económicas originales (rides.created_at) son inmutables.'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.protect_company_payments_economic_dates()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.payment_date IS DISTINCT FROM OLD.payment_date THEN
    RAISE EXCEPTION 'Las fechas económicas originales de pagos corporativos son inmutables.'
      USING ERRCODE = '42501';
  END IF;
  IF NEW.payment_status = 'voided' AND OLD.payment_status IS DISTINCT FROM 'voided' AND NEW.voided_at IS NULL THEN
    NEW.voided_at := clock_timestamp();
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.protect_company_adjustments_economic_dates()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Las fechas económicas originales de ajustes corporativos son inmutables.'
      USING ERRCODE = '42501';
  END IF;
  IF NEW.adjustment_status = 'voided' AND OLD.adjustment_status IS DISTINCT FROM 'voided' AND NEW.voided_at IS NULL THEN
    NEW.voided_at := clock_timestamp();
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.protect_driver_settlements_economic_dates()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.period_start IS DISTINCT FROM OLD.period_start
     OR NEW.period_end IS DISTINCT FROM OLD.period_end
     OR (OLD.paid_at IS NOT NULL AND NEW.paid_at IS DISTINCT FROM OLD.paid_at) THEN
    RAISE EXCEPTION 'Las fechas económicas originales de liquidaciones son inmutables.'
      USING ERRCODE = '42501';
  END IF;
  IF NEW.settlement_status = 'voided' AND OLD.settlement_status IS DISTINCT FROM 'voided' AND NEW.voided_at IS NULL THEN
    NEW.voided_at := clock_timestamp();
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.protect_payment_allocations_economic_dates()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Las fechas económicas originales de asignaciones de pago son inmutables.'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_rides_dates ON public.rides;
CREATE TRIGGER trg_protect_rides_dates
  BEFORE UPDATE ON public.rides
  FOR EACH ROW EXECUTE FUNCTION public.protect_rides_economic_dates();

DROP TRIGGER IF EXISTS trg_protect_company_payments_dates ON public.company_payments;
CREATE TRIGGER trg_protect_company_payments_dates
  BEFORE UPDATE ON public.company_payments
  FOR EACH ROW EXECUTE FUNCTION public.protect_company_payments_economic_dates();

DROP TRIGGER IF EXISTS trg_protect_company_adjustments_dates ON public.company_adjustments;
CREATE TRIGGER trg_protect_company_adjustments_dates
  BEFORE UPDATE ON public.company_adjustments
  FOR EACH ROW EXECUTE FUNCTION public.protect_company_adjustments_economic_dates();

DROP TRIGGER IF EXISTS trg_protect_driver_settlements_dates ON public.driver_settlements;
CREATE TRIGGER trg_protect_driver_settlements_dates
  BEFORE UPDATE ON public.driver_settlements
  FOR EACH ROW EXECUTE FUNCTION public.protect_driver_settlements_economic_dates();

DROP TRIGGER IF EXISTS trg_protect_payment_allocations_dates ON public.company_payment_allocations;
CREATE TRIGGER trg_protect_payment_allocations_dates
  BEFORE UPDATE ON public.company_payment_allocations
  FOR EACH ROW EXECUTE FUNCTION public.protect_payment_allocations_economic_dates();

-- ------------------------------------------------------------------------------
-- 7. Trigger BEFORE INSERT en rides para congelar effective_tax_mode
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_ride_effective_tax_mode()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_tax_mode VARCHAR(20);
BEGIN
  IF NEW.company_id IS NOT NULL AND NEW.effective_tax_mode IS NULL THEN
    SELECT COALESCE(tax_mode, 'SIN_FACTURA') INTO v_tax_mode
    FROM public.companies
    WHERE id = NEW.company_id;

    NEW.effective_tax_mode := COALESCE(v_tax_mode, 'SIN_FACTURA');
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_rides_set_effective_tax_mode ON public.rides;
CREATE TRIGGER trg_rides_set_effective_tax_mode
  BEFORE INSERT ON public.rides
  FOR EACH ROW EXECUTE FUNCTION public.set_ride_effective_tax_mode();

-- ------------------------------------------------------------------------------
-- 8. Triggers Pasivos de Captura Histórica (Append-Only)
-- ------------------------------------------------------------------------------

-- 8a. Vigencia tributaria de empresas (con bloqueo FOR UPDATE para atomicidad)
CREATE OR REPLACE FUNCTION public.capture_company_tax_mode_history()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_ts TIMESTAMPTZ;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_ts := clock_timestamp();
    INSERT INTO public.company_tax_mode_history (
      company_id, tax_mode, valid_from, valid_to, recorded_at, changed_by, is_baseline, reason
    ) VALUES (
      NEW.id, COALESCE(NEW.tax_mode, 'SIN_FACTURA'), v_ts, NULL, v_ts, auth.uid(), FALSE, 'INITIAL_COMPANY_TAX_MODE'
    );
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.tax_mode IS DISTINCT FROM NEW.tax_mode THEN
    -- Serializa transiciones concurrentes de modalidad tributaria para la misma empresa
    PERFORM 1 FROM public.companies WHERE id = NEW.id FOR UPDATE;
    v_ts := clock_timestamp();

    UPDATE public.company_tax_mode_history
    SET valid_to = GREATEST(v_ts, valid_from)
    WHERE company_id = NEW.id AND valid_to IS NULL;

    INSERT INTO public.company_tax_mode_history (
      company_id, tax_mode, valid_from, valid_to, recorded_at, changed_by, is_baseline, reason
    ) VALUES (
      NEW.id, COALESCE(NEW.tax_mode, 'SIN_FACTURA'), v_ts, NULL, v_ts, auth.uid(), FALSE, 'COMPANY_TAX_MODE_UPDATED'
    );
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_capture_company_tax_mode ON public.companies;
CREATE TRIGGER trg_capture_company_tax_mode
  AFTER INSERT OR UPDATE OF tax_mode ON public.companies
  FOR EACH ROW EXECUTE FUNCTION public.capture_company_tax_mode_history();

-- 8b. Eventos financieros de carreras
CREATE OR REPLACE FUNCTION public.capture_ride_financial_event()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_ts TIMESTAMPTZ := clock_timestamp();
  v_old JSONB;
  v_new JSONB;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_new := jsonb_build_object(
      'status', NEW.status,
      'total_fare', NEW.total_fare,
      'initial_fare', NEW.initial_fare,
      'wait_time_cost', NEW.wait_time_cost,
      'surcharge_amount', NEW.surcharge_amount,
      'surcharge_status', NEW.surcharge_status,
      'fare_status', NEW.fare_status,
      'payment_method', NEW.payment_method,
      'driver_id', NEW.driver_id,
      'company_id', NEW.company_id,
      'effective_tax_mode', NEW.effective_tax_mode
    );
    INSERT INTO public.ride_financial_events (
      ride_id, operation_type, old_values, new_values, effective_at, recorded_at, actor_id, reason
    ) VALUES (
      NEW.id, 'INSERT', NULL, v_new, NEW.created_at, v_ts, auth.uid(), NULL
    );
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.status IS NOT DISTINCT FROM NEW.status
       AND OLD.total_fare IS NOT DISTINCT FROM NEW.total_fare
       AND OLD.initial_fare IS NOT DISTINCT FROM NEW.initial_fare
       AND OLD.wait_time_cost IS NOT DISTINCT FROM NEW.wait_time_cost
       AND OLD.surcharge_amount IS NOT DISTINCT FROM NEW.surcharge_amount
       AND OLD.surcharge_status IS NOT DISTINCT FROM NEW.surcharge_status
       AND OLD.fare_status IS NOT DISTINCT FROM NEW.fare_status
       AND OLD.payment_method IS NOT DISTINCT FROM NEW.payment_method
       AND OLD.driver_id IS NOT DISTINCT FROM NEW.driver_id
       AND OLD.company_id IS NOT DISTINCT FROM NEW.company_id
       AND OLD.effective_tax_mode IS NOT DISTINCT FROM NEW.effective_tax_mode THEN
      RETURN NEW;
    END IF;

    v_old := jsonb_build_object(
      'status', OLD.status,
      'total_fare', OLD.total_fare,
      'initial_fare', OLD.initial_fare,
      'wait_time_cost', OLD.wait_time_cost,
      'surcharge_amount', OLD.surcharge_amount,
      'surcharge_status', OLD.surcharge_status,
      'fare_status', OLD.fare_status,
      'payment_method', OLD.payment_method,
      'driver_id', OLD.driver_id,
      'company_id', OLD.company_id,
      'effective_tax_mode', OLD.effective_tax_mode
    );
    v_new := jsonb_build_object(
      'status', NEW.status,
      'total_fare', NEW.total_fare,
      'initial_fare', NEW.initial_fare,
      'wait_time_cost', NEW.wait_time_cost,
      'surcharge_amount', NEW.surcharge_amount,
      'surcharge_status', NEW.surcharge_status,
      'fare_status', NEW.fare_status,
      'payment_method', NEW.payment_method,
      'driver_id', NEW.driver_id,
      'company_id', NEW.company_id,
      'effective_tax_mode', NEW.effective_tax_mode
    );

    INSERT INTO public.ride_financial_events (
      ride_id, operation_type, old_values, new_values, effective_at, recorded_at, actor_id, reason
    ) VALUES (
      NEW.id,
      'UPDATE',
      v_old,
      v_new,
      v_ts,
      v_ts,
      auth.uid(),
      COALESCE(NEW.cancellation_reason, NEW.surcharge_reason)
    );
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    v_old := jsonb_build_object(
      'status', OLD.status,
      'total_fare', OLD.total_fare,
      'initial_fare', OLD.initial_fare,
      'wait_time_cost', OLD.wait_time_cost,
      'surcharge_amount', OLD.surcharge_amount,
      'surcharge_status', OLD.surcharge_status,
      'fare_status', OLD.fare_status,
      'payment_method', OLD.payment_method,
      'driver_id', OLD.driver_id,
      'company_id', OLD.company_id,
      'effective_tax_mode', OLD.effective_tax_mode
    );
    INSERT INTO public.ride_financial_events (
      ride_id, operation_type, old_values, new_values, effective_at, recorded_at, actor_id, reason
    ) VALUES (
      OLD.id, 'DELETE', v_old, NULL, v_ts, v_ts, auth.uid(), 'RIDE_DELETED'
    );
    RETURN OLD;
  END IF;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_capture_ride_financial_event ON public.rides;
CREATE TRIGGER trg_capture_ride_financial_event
  AFTER INSERT OR UPDATE OR DELETE ON public.rides
  FOR EACH ROW EXECUTE FUNCTION public.capture_ride_financial_event();

-- 8c. Eventos financieros corporativos (payments, allocations, adjustments)
CREATE OR REPLACE FUNCTION public.capture_company_payment_event()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_ts TIMESTAMPTZ := clock_timestamp();
  v_ev VARCHAR(20);
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.company_financial_events (
      entity_type, entity_id, company_id, event_type, old_values, new_values, effective_at, recorded_at, actor_id
    ) VALUES (
      'PAYMENT', NEW.id, NEW.company_id, 'CREATED', NULL, to_jsonb(NEW), NEW.payment_date, v_ts, auth.uid()
    );
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    v_ev := CASE WHEN NEW.payment_status = 'voided' AND OLD.payment_status IS DISTINCT FROM 'voided' THEN 'VOIDED' ELSE 'UPDATED' END;
    INSERT INTO public.company_financial_events (
      entity_type, entity_id, company_id, event_type, old_values, new_values, effective_at, recorded_at, actor_id
    ) VALUES (
      'PAYMENT', NEW.id, NEW.company_id, v_ev, to_jsonb(OLD), to_jsonb(NEW),
      CASE WHEN v_ev = 'VOIDED' THEN COALESCE(NEW.voided_at, v_ts) ELSE v_ts END,
      v_ts, auth.uid()
    );
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    INSERT INTO public.company_financial_events (
      entity_type, entity_id, company_id, event_type, old_values, new_values, effective_at, recorded_at, actor_id
    ) VALUES (
      'PAYMENT', OLD.id, OLD.company_id, 'DELETED', to_jsonb(OLD), NULL, v_ts, v_ts, auth.uid()
    );
    RETURN OLD;
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.capture_company_allocation_event()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_ts TIMESTAMPTZ := clock_timestamp();
  v_comp_id UUID;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT company_id INTO v_comp_id FROM public.company_payments WHERE id = NEW.payment_id;
    INSERT INTO public.company_financial_events (
      entity_type, entity_id, company_id, event_type, old_values, new_values, effective_at, recorded_at, actor_id
    ) VALUES (
      'ALLOCATION', NEW.id, v_comp_id, 'CREATED', NULL, to_jsonb(NEW), NEW.created_at, v_ts, auth.uid()
    );
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    SELECT company_id INTO v_comp_id FROM public.company_payments WHERE id = NEW.payment_id;
    INSERT INTO public.company_financial_events (
      entity_type, entity_id, company_id, event_type, old_values, new_values, effective_at, recorded_at, actor_id
    ) VALUES (
      'ALLOCATION', NEW.id, v_comp_id, 'UPDATED', to_jsonb(OLD), to_jsonb(NEW), v_ts, v_ts, auth.uid()
    );
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    SELECT company_id INTO v_comp_id FROM public.company_payments WHERE id = OLD.payment_id;
    INSERT INTO public.company_financial_events (
      entity_type, entity_id, company_id, event_type, old_values, new_values, effective_at, recorded_at, actor_id
    ) VALUES (
      'ALLOCATION', OLD.id, v_comp_id, 'DELETED', to_jsonb(OLD), NULL, v_ts, v_ts, auth.uid()
    );
    RETURN OLD;
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.capture_company_adjustment_event()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_ts TIMESTAMPTZ := clock_timestamp();
  v_ev VARCHAR(20);
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.company_financial_events (
      entity_type, entity_id, company_id, event_type, old_values, new_values, effective_at, recorded_at, actor_id
    ) VALUES (
      'ADJUSTMENT', NEW.id, NEW.company_id, 'CREATED', NULL, to_jsonb(NEW), NEW.created_at, v_ts, auth.uid()
    );
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    v_ev := CASE WHEN NEW.adjustment_status = 'voided' AND OLD.adjustment_status IS DISTINCT FROM 'voided' THEN 'VOIDED' ELSE 'UPDATED' END;
    INSERT INTO public.company_financial_events (
      entity_type, entity_id, company_id, event_type, old_values, new_values, effective_at, recorded_at, actor_id
    ) VALUES (
      'ADJUSTMENT', NEW.id, NEW.company_id, v_ev, to_jsonb(OLD), to_jsonb(NEW), v_ts, v_ts, auth.uid()
    );
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    INSERT INTO public.company_financial_events (
      entity_type, entity_id, company_id, event_type, old_values, new_values, effective_at, recorded_at, actor_id
    ) VALUES (
      'ADJUSTMENT', OLD.id, OLD.company_id, 'DELETED', to_jsonb(OLD), NULL, v_ts, v_ts, auth.uid()
    );
    RETURN OLD;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_capture_company_payment_event ON public.company_payments;
CREATE TRIGGER trg_capture_company_payment_event
  AFTER INSERT OR UPDATE OR DELETE ON public.company_payments
  FOR EACH ROW EXECUTE FUNCTION public.capture_company_payment_event();

DROP TRIGGER IF EXISTS trg_capture_company_allocation_event ON public.company_payment_allocations;
CREATE TRIGGER trg_capture_company_allocation_event
  AFTER INSERT OR UPDATE OR DELETE ON public.company_payment_allocations
  FOR EACH ROW EXECUTE FUNCTION public.capture_company_allocation_event();

DROP TRIGGER IF EXISTS trg_capture_company_adjustment_event ON public.company_adjustments;
CREATE TRIGGER trg_capture_company_adjustment_event
  AFTER INSERT OR UPDATE OR DELETE ON public.company_adjustments
  FOR EACH ROW EXECUTE FUNCTION public.capture_company_adjustment_event();

-- 8d. Eventos de obligaciones de liquidación con motoqueros
CREATE OR REPLACE FUNCTION public.capture_driver_obligation_event()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_ts TIMESTAMPTZ := clock_timestamp();
  v_ev VARCHAR(30);
  v_eff TIMESTAMPTZ;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_ev := CASE WHEN NEW.payment_status = 'paid' THEN 'SETTLEMENT_PAID' ELSE 'SETTLEMENT_CREATED' END;
    v_eff := COALESCE(NEW.paid_at, NEW.created_at);
    INSERT INTO public.driver_obligation_events (
      settlement_id, driver_id, event_type, old_values, new_values, effective_at, recorded_at, actor_id
    ) VALUES (
      NEW.id, NEW.driver_id, v_ev, NULL, to_jsonb(NEW), v_eff, v_ts, auth.uid()
    );
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.settlement_status IS NOT DISTINCT FROM NEW.settlement_status
       AND OLD.payment_status IS NOT DISTINCT FROM NEW.payment_status
       AND OLD.final_net_balance IS NOT DISTINCT FROM NEW.final_net_balance
       AND OLD.bonus_amount IS NOT DISTINCT FROM NEW.bonus_amount
       AND OLD.discount_amount IS NOT DISTINCT FROM NEW.discount_amount THEN
      RETURN NEW;
    END IF;

    IF NEW.settlement_status = 'voided' AND OLD.settlement_status IS DISTINCT FROM 'voided' THEN
      v_ev := 'SETTLEMENT_VOIDED';
      v_eff := COALESCE(NEW.voided_at, v_ts);
    ELSIF NEW.payment_status = 'paid' AND OLD.payment_status IS DISTINCT FROM 'paid' THEN
      v_ev := 'SETTLEMENT_PAID';
      v_eff := COALESCE(NEW.paid_at, v_ts);
    ELSE
      v_ev := 'SETTLEMENT_UPDATED';
      v_eff := v_ts;
    END IF;

    INSERT INTO public.driver_obligation_events (
      settlement_id, driver_id, event_type, old_values, new_values, effective_at, recorded_at, actor_id
    ) VALUES (
      NEW.id, NEW.driver_id, v_ev, to_jsonb(OLD), to_jsonb(NEW), v_eff, v_ts, auth.uid()
    );
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    INSERT INTO public.driver_obligation_events (
      settlement_id, driver_id, event_type, old_values, new_values, effective_at, recorded_at, actor_id
    ) VALUES (
      OLD.id, OLD.driver_id, 'SETTLEMENT_DELETED', to_jsonb(OLD), NULL, v_ts, v_ts, auth.uid()
    );
    RETURN OLD;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_capture_driver_obligation_event ON public.driver_settlements;
CREATE TRIGGER trg_capture_driver_obligation_event
  AFTER INSERT OR UPDATE OR DELETE ON public.driver_settlements
  FOR EACH ROW EXECUTE FUNCTION public.capture_driver_obligation_event();

-- ------------------------------------------------------------------------------
-- 9. Seguridad RLS e Inmutabilidad de Tablas de Eventos
-- ------------------------------------------------------------------------------
ALTER TABLE public.company_tax_mode_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ride_financial_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_financial_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.driver_obligation_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.company_tax_mode_history FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.ride_financial_events FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.company_financial_events FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.driver_obligation_events FROM PUBLIC, anon, authenticated;

GRANT SELECT ON public.company_tax_mode_history TO authenticated, service_role, postgres;
GRANT SELECT ON public.ride_financial_events TO authenticated, service_role, postgres;
GRANT SELECT ON public.company_financial_events TO authenticated, service_role, postgres;
GRANT SELECT ON public.driver_obligation_events TO authenticated, service_role, postgres;

DROP POLICY IF EXISTS company_tax_mode_history_select ON public.company_tax_mode_history;
CREATE POLICY company_tax_mode_history_select ON public.company_tax_mode_history
  FOR SELECT TO authenticated
  USING (public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR'));

DROP POLICY IF EXISTS ride_financial_events_select ON public.ride_financial_events;
CREATE POLICY ride_financial_events_select ON public.ride_financial_events
  FOR SELECT TO authenticated
  USING (public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR'));

DROP POLICY IF EXISTS company_financial_events_select ON public.company_financial_events;
CREATE POLICY company_financial_events_select ON public.company_financial_events
  FOR SELECT TO authenticated
  USING (public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR'));

DROP POLICY IF EXISTS driver_obligation_events_select ON public.driver_obligation_events;
CREATE POLICY driver_obligation_events_select ON public.driver_obligation_events
  FOR SELECT TO authenticated
  USING (public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR'));

-- Defensa en profundidad: revocar EXECUTE directo de funciones trigger a clientes
REVOKE ALL ON FUNCTION public.protect_rides_economic_dates() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.protect_company_payments_economic_dates() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.protect_company_adjustments_economic_dates() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.protect_driver_settlements_economic_dates() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.protect_payment_allocations_economic_dates() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_ride_effective_tax_mode() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.capture_company_tax_mode_history() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.capture_ride_financial_event() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.capture_company_payment_event() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.capture_company_allocation_event() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.capture_company_adjustment_event() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.capture_driver_obligation_event() FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------------------------
-- 10. Backfill Idempotente de Línea Base Observada (sin inventar historia)
-- ------------------------------------------------------------------------------
INSERT INTO public.company_tax_mode_history (
  company_id, tax_mode, valid_from, valid_to, recorded_at, is_baseline, reason
)
SELECT
  c.id,
  COALESCE(c.tax_mode, 'SIN_FACTURA'),
  clock_timestamp(),
  NULL,
  clock_timestamp(),
  TRUE,
  'BACKFILL_BASELINE_CURRENT_TAX_MODE'
FROM public.companies c
WHERE NOT EXISTS (
  SELECT 1 FROM public.company_tax_mode_history h WHERE h.company_id = c.id
);

INSERT INTO public.ride_financial_events (
  ride_id, operation_type, old_values, new_values, effective_at, recorded_at, is_baseline, reason
)
SELECT
  r.id,
  'INSERT',
  NULL,
  jsonb_build_object(
    'status', r.status,
    'total_fare', r.total_fare,
    'initial_fare', r.initial_fare,
    'wait_time_cost', r.wait_time_cost,
    'surcharge_amount', r.surcharge_amount,
    'surcharge_status', r.surcharge_status,
    'fare_status', r.fare_status,
    'payment_method', r.payment_method,
    'driver_id', r.driver_id,
    'company_id', r.company_id,
    'effective_tax_mode', r.effective_tax_mode
  ),
  r.created_at,
  clock_timestamp(),
  TRUE,
  'BACKFILL_BASELINE_CURRENT_STATE'
FROM public.rides r
WHERE NOT EXISTS (
  SELECT 1 FROM public.ride_financial_events e WHERE e.ride_id = r.id
);

INSERT INTO public.company_financial_events (
  entity_type, entity_id, company_id, event_type, old_values, new_values, effective_at, recorded_at, is_baseline, reason
)
SELECT
  'PAYMENT',
  p.id,
  p.company_id,
  CASE WHEN p.payment_status = 'voided' THEN 'VOIDED' ELSE 'CREATED' END,
  NULL,
  to_jsonb(p),
  CASE
    WHEN p.payment_status = 'voided' THEN COALESCE(p.voided_at, clock_timestamp())
    ELSE p.payment_date
  END,
  clock_timestamp(),
  TRUE,
  CASE
    WHEN p.payment_status = 'voided' AND p.voided_at IS NULL THEN 'BACKFILL_BASELINE_VOIDED_UNKNOWN_DATE'
    ELSE 'BACKFILL_BASELINE_CURRENT_STATE'
  END
FROM public.company_payments p
WHERE NOT EXISTS (
  SELECT 1 FROM public.company_financial_events e
  WHERE e.entity_type = 'PAYMENT' AND e.entity_id = p.id
);

INSERT INTO public.company_financial_events (
  entity_type, entity_id, company_id, event_type, old_values, new_values, effective_at, recorded_at, is_baseline, reason
)
SELECT
  'ALLOCATION',
  a.id,
  p.company_id,
  'CREATED',
  NULL,
  to_jsonb(a),
  a.created_at,
  clock_timestamp(),
  TRUE,
  'BACKFILL_BASELINE_CURRENT_STATE'
FROM public.company_payment_allocations a
JOIN public.company_payments p ON p.id = a.payment_id
WHERE NOT EXISTS (
  SELECT 1 FROM public.company_financial_events e
  WHERE e.entity_type = 'ALLOCATION' AND e.entity_id = a.id
);

INSERT INTO public.company_financial_events (
  entity_type, entity_id, company_id, event_type, old_values, new_values, effective_at, recorded_at, is_baseline, reason
)
SELECT
  'ADJUSTMENT',
  adj.id,
  adj.company_id,
  CASE WHEN adj.adjustment_status = 'voided' THEN 'VOIDED' ELSE 'CREATED' END,
  NULL,
  to_jsonb(adj),
  CASE
    WHEN adj.adjustment_status = 'voided' THEN COALESCE(adj.voided_at, clock_timestamp())
    ELSE adj.created_at
  END,
  clock_timestamp(),
  TRUE,
  CASE
    WHEN adj.adjustment_status = 'voided' AND adj.voided_at IS NULL THEN 'BACKFILL_BASELINE_VOIDED_UNKNOWN_DATE'
    ELSE 'BACKFILL_BASELINE_CURRENT_STATE'
  END
FROM public.company_adjustments adj
WHERE NOT EXISTS (
  SELECT 1 FROM public.company_financial_events e
  WHERE e.entity_type = 'ADJUSTMENT' AND e.entity_id = adj.id
);

INSERT INTO public.driver_obligation_events (
  settlement_id, driver_id, event_type, old_values, new_values, effective_at, recorded_at, is_baseline, reason
)
SELECT
  ds.id,
  ds.driver_id,
  CASE
    WHEN ds.settlement_status = 'voided' THEN 'SETTLEMENT_VOIDED'
    WHEN ds.payment_status = 'paid' THEN 'SETTLEMENT_PAID'
    ELSE 'SETTLEMENT_CREATED'
  END,
  NULL,
  to_jsonb(ds),
  CASE
    WHEN ds.settlement_status = 'voided' THEN COALESCE(ds.voided_at, clock_timestamp())
    ELSE COALESCE(ds.paid_at, ds.created_at)
  END,
  clock_timestamp(),
  TRUE,
  CASE
    WHEN ds.settlement_status = 'voided' AND ds.voided_at IS NULL THEN 'BACKFILL_BASELINE_VOIDED_UNKNOWN_DATE'
    ELSE 'BACKFILL_BASELINE_CURRENT_STATE'
  END
FROM public.driver_settlements ds
WHERE NOT EXISTS (
  SELECT 1 FROM public.driver_obligation_events e WHERE e.settlement_id = ds.id
);
