-- =============================================================================
-- BLOCK 4A-2: Corporate Isolation (D-046..D-053) & Offline V20 (H-61..H-64)
-- =============================================================================

BEGIN;

CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- -----------------------------------------------------------------------------
-- 1. customers.root_company_id + protection trigger (H-29 / H-33)
-- -----------------------------------------------------------------------------
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS root_company_id UUID NULL REFERENCES public.companies(id) ON DELETE RESTRICT;

UPDATE public.customers c
SET root_company_id = COALESCE(comp.parent_company_id, comp.id)
FROM public.companies comp
WHERE c.company_id = comp.id
  AND c.root_company_id IS NULL;

CREATE OR REPLACE FUNCTION public.protect_and_sync_customer_company_fields()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_jwt_role text;
  v_app_role text;
BEGIN
  v_jwt_role := auth.role();
  v_app_role := public.get_user_role();

  -- Privileged paths (SECURITY INVOKER observes caller's CURRENT_USER):
  -- 1) Trusted SECURITY DEFINER RPCs (e.g. accept_company_invitation_atomic owned by postgres)
  -- 2) service_role or direct superuser session
  -- 3) Active internal staff roles (SUPERADMIN, ADMIN, SUPERVISOR, OPERATOR)
  IF CURRENT_USER IN ('postgres', 'supabase_admin', 'service_role')
     OR v_jwt_role = 'service_role'
     OR (v_app_role IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR') AND public.is_active_account() IS TRUE) THEN
    IF NEW.company_id IS NULL THEN
      NEW.root_company_id := NULL;
    ELSE
      SELECT COALESCE(comp.parent_company_id, comp.id)
      INTO NEW.root_company_id
      FROM public.companies comp
      WHERE comp.id = NEW.company_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'COMPANY_NOT_FOUND' USING ERRCODE = '23503';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.user_id IS DISTINCT FROM auth.uid()
       OR NEW.company_id IS NOT NULL
       OR NEW.root_company_id IS NOT NULL THEN
      RAISE EXCEPTION 'UNAUTHORIZED_CUSTOMER_INSERT' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.user_id IS DISTINCT FROM OLD.user_id
       OR NEW.company_id IS DISTINCT FROM OLD.company_id
       OR NEW.root_company_id IS DISTINCT FROM OLD.root_company_id THEN
      RAISE EXCEPTION 'UNAUTHORIZED_CUSTOMER_SECURITY_FIELD_MUTATION' USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_and_sync_customer_company_fields ON public.customers;
CREATE TRIGGER trg_protect_and_sync_customer_company_fields
  BEFORE INSERT OR UPDATE ON public.customers
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_and_sync_customer_company_fields();

-- -----------------------------------------------------------------------------
-- 2. Corporate RLS Isolation (D-047, D-048, D-051, D-053)
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS customers_select_policy ON public.customers;
CREATE POLICY customers_select_policy ON public.customers
  FOR SELECT USING (
    public.is_active_account()
    AND (
      public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')
      OR user_id = auth.uid()
      OR EXISTS (
        SELECT 1
        FROM public.company_users cu
        WHERE cu.profile_id = auth.uid()
          AND cu.is_active = TRUE
          AND cu.corporate_role = 'PRIMARY_ADMIN'
          AND customers.root_company_id = cu.root_company_id
      )
    )
  );

DROP POLICY IF EXISTS rides_select_policy ON public.rides;
CREATE POLICY rides_select_policy ON public.rides
  FOR SELECT USING (
    public.is_active_account()
    AND (
      public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')
      OR (status = 'pending' AND public.get_user_role() = 'DRIVER')
      OR driver_id IN (
        SELECT d.id FROM public.drivers d WHERE d.profile_id = auth.uid()
      )
      OR (
        public.get_user_role() = 'CLIENT_USER'
        AND EXISTS (
          SELECT 1
          FROM public.company_users cu
          WHERE cu.profile_id = auth.uid()
            AND cu.is_active = TRUE
            AND rides.root_company_id_snapshot = cu.root_company_id
            AND (
              cu.corporate_role = 'PRIMARY_ADMIN'
              OR (cu.corporate_role = 'REQUESTER' AND rides.customer_id = cu.customer_id)
            )
        )
      )
    )
  );

-- D-051 & D-053: corporate_tickets column-level privileges (NO settlement_id) + requester view + RLS
REVOKE ALL ON public.corporate_tickets FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, ride_id, driver_id, amount, ticket_code, status, created_at, updated_at)
  ON public.corporate_tickets TO authenticated;

CREATE OR REPLACE VIEW public.corporate_tickets_requester_v
WITH (security_invoker = true) AS
SELECT id, ride_id, driver_id, amount, ticket_code, status, created_at, updated_at
FROM public.corporate_tickets;

REVOKE ALL ON public.corporate_tickets_requester_v FROM PUBLIC, anon;
GRANT SELECT ON public.corporate_tickets_requester_v TO authenticated;

DROP POLICY IF EXISTS corporate_tickets_select_policy ON public.corporate_tickets;
CREATE POLICY corporate_tickets_select_policy ON public.corporate_tickets
  FOR SELECT TO authenticated
  USING (
    public.is_active_account()
    AND (
      public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')
      OR EXISTS (
        SELECT 1
        FROM public.rides r
        JOIN public.company_users cu ON cu.profile_id = auth.uid() AND cu.is_active = TRUE
        WHERE r.id = corporate_tickets.ride_id
          AND r.root_company_id_snapshot = cu.root_company_id
          AND (
            cu.corporate_role = 'PRIMARY_ADMIN'
            OR (cu.corporate_role = 'REQUESTER' AND r.customer_id = cu.customer_id)
          )
      )
    )
  );

-- D-048: company_settlements exclusive to PRIMARY_ADMIN (denied to REQUESTER and LEGACY_SHARED)
DROP POLICY IF EXISTS company_settlements_client_select_policy ON public.company_settlements;
CREATE POLICY company_settlements_client_select_policy ON public.company_settlements
  FOR SELECT TO authenticated
  USING (
    public.is_active_account()
    AND EXISTS (
      SELECT 1
      FROM public.company_users cu
      WHERE cu.profile_id = auth.uid()
        AND cu.is_active = TRUE
        AND cu.corporate_role = 'PRIMARY_ADMIN'
        AND cu.root_company_id = company_settlements.company_id
    )
  );

-- -----------------------------------------------------------------------------
-- 3. create_corporate_ride_atomic() (D-047, D-050, H-24)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_corporate_ride_atomic(
  p_company_id UUID,
  p_pickup_address TEXT,
  p_destination_address TEXT,
  p_observations TEXT DEFAULT NULL,
  p_cargo_description TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_user_id UUID;
  v_membership RECORD;
  v_root_company_id UUID;
  v_company_name TEXT;
  v_ride_id UUID := gen_random_uuid();
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL OR public.is_active_account() IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(c.parent_company_id, c.id), c.business_name
  INTO v_root_company_id, v_company_name
  FROM public.companies c
  WHERE c.id = p_company_id AND c.status = 'active';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'COMPANY_NOT_FOUND_OR_INACTIVE' USING ERRCODE = 'P0404';
  END IF;

  SELECT cu.id, cu.corporate_role, cu.root_company_id, cu.customer_id
  INTO v_membership
  FROM public.company_users cu
  WHERE cu.profile_id = v_user_id AND cu.is_active = TRUE;

  IF NOT FOUND OR v_membership.root_company_id <> v_root_company_id THEN
    RAISE EXCEPTION 'CORPORATE_MEMBERSHIP_UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;

  IF v_membership.corporate_role = 'LEGACY_SHARED' THEN
    RAISE EXCEPTION 'LEGACY_SHARED_PORTAL_ACCESS_DENIED' USING ERRCODE = '42501';
  END IF;

  -- Direct matrix operation (p_company_id = v_root_company_id) does NOT require
  -- a row in company_user_branches. Branch requests (p_company_id <> v_root_company_id)
  -- require an ACTIVE assignment in company_user_branches for REQUESTER.
  IF v_membership.corporate_role = 'REQUESTER' AND p_company_id <> v_root_company_id THEN
    PERFORM 1 FROM public.company_user_branches cub
    WHERE cub.company_user_id = v_membership.id
      AND cub.branch_company_id = p_company_id
      AND cub.status = 'ACTIVE';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'BRANCH_ACCESS_DENIED' USING ERRCODE = '42501';
    END IF;
  END IF;

  INSERT INTO public.rides (
    id, ride_code, company_id, root_company_id_snapshot, customer_id,
    requester_company, requester_person, pickup_address, destination_address,
    observations, cargo_description, status, created_by
  ) VALUES (
    v_ride_id,
    'CORP-' || substr(v_ride_id::text, 1, 8),
    p_company_id,
    v_root_company_id,
    v_membership.customer_id,
    COALESCE(v_company_name, 'Corporativo'),
    'Corporate',
    p_pickup_address,
    p_destination_address,
    p_observations,
    p_cargo_description,
    'pending',
    v_user_id
  );

  RETURN v_ride_id;
END;
$$;

REVOKE ALL ON FUNCTION public.create_corporate_ride_atomic(UUID, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_corporate_ride_atomic(UUID, TEXT, TEXT, TEXT, TEXT) TO authenticated;

-- -----------------------------------------------------------------------------
-- 4. Offline V20 Tables, Hardened Trigger & sync_offline_ride_atomic()
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ride_offline_origins (
  offline_id UUID PRIMARY KEY REFERENCES public.rides(id) ON DELETE RESTRICT,
  actor_id UUID NOT NULL REFERENCES public.profiles(id),
  server_revision BIGINT NOT NULL DEFAULT 1 CHECK (server_revision >= 1),
  central_modified_after_sync BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

CREATE TABLE IF NOT EXISTS public.ride_offline_device_sequences (
  offline_id UUID NOT NULL REFERENCES public.ride_offline_origins(offline_id) ON DELETE RESTRICT,
  device_id TEXT NOT NULL,
  last_local_seq BIGINT NOT NULL CHECK (last_local_seq >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (offline_id, device_id)
);

CREATE TABLE IF NOT EXISTS public.ride_offline_idempotency_keys (
  idempotency_key TEXT PRIMARY KEY,
  actor_id UUID NOT NULL REFERENCES public.profiles(id),
  offline_id UUID NOT NULL,
  operation_id UUID NOT NULL,
  payload_hash TEXT NOT NULL,
  resulting_revision BIGINT NOT NULL,
  response_payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT uq_roik_operation_id UNIQUE (operation_id)
);

ALTER TABLE public.ride_offline_origins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ride_offline_device_sequences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ride_offline_idempotency_keys ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.ride_offline_origins FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.ride_offline_device_sequences FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.ride_offline_idempotency_keys FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.trg_bump_offline_origin_revision()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  UPDATE public.ride_offline_origins
  SET server_revision = server_revision + 1,
      central_modified_after_sync = TRUE,
      updated_at = pg_catalog.clock_timestamp()
  WHERE offline_id = NEW.id;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.trg_bump_offline_origin_revision() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_au_rides_bump_offline_revision ON public.rides;
CREATE TRIGGER trg_au_rides_bump_offline_revision
  AFTER UPDATE ON public.rides
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_bump_offline_origin_revision();

DROP FUNCTION IF EXISTS public.sync_offline_ride_atomic(
  UUID, VARCHAR, UUID, UUID, TEXT, TEXT, TEXT, TEXT, NUMERIC, INT, NUMERIC, NUMERIC,
  VARCHAR, VARCHAR, UUID, VARCHAR, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, VARCHAR
);

CREATE OR REPLACE FUNCTION public.sync_offline_ride_atomic(
  p_offline_id UUID,
  p_ride_code VARCHAR(50),
  p_customer_id UUID DEFAULT NULL,
  p_company_id UUID DEFAULT NULL,
  p_requester_person TEXT DEFAULT 'Solicitante',
  p_requester_company TEXT DEFAULT 'Particular',
  p_pickup_address TEXT DEFAULT 'Origen',
  p_destination_address TEXT DEFAULT 'Destino',
  p_initial_fare NUMERIC DEFAULT 20.00,
  p_wait_time_minutes INT DEFAULT 0,
  p_wait_time_cost NUMERIC DEFAULT 0.00,
  p_total_fare NUMERIC DEFAULT 20.00,
  p_status VARCHAR(30) DEFAULT 'pending',
  p_priority VARCHAR(20) DEFAULT 'high',
  p_driver_id UUID DEFAULT NULL,
  p_payment_method VARCHAR(50) DEFAULT 'Efectivo',
  p_observations TEXT DEFAULT NULL,
  p_cargo_description TEXT DEFAULT NULL,
  p_created_at TIMESTAMPTZ DEFAULT now(),
  p_updated_at TIMESTAMPTZ DEFAULT now(),
  p_idempotency_key TEXT DEFAULT NULL,
  p_operation_id UUID DEFAULT NULL,
  p_device_id TEXT DEFAULT NULL,
  p_local_seq BIGINT DEFAULT NULL,
  p_expected_revision BIGINT DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_user_id UUID;
  v_role TEXT;
  v_existing RECORD;
  v_payload_hash TEXT;
  v_resulting_revision BIGINT;
  v_response_payload JSONB;
  v_ride_code VARCHAR(50);
  v_origin RECORD;
  v_seq_row RECORD;
  v_is_db1_legacy_transition BOOLEAN := FALSE;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED_OFFLINE_SYNC' USING ERRCODE = '42501';
  END IF;

  IF p_idempotency_key IS NULL OR p_operation_id IS NULL OR p_device_id IS NULL OR p_local_seq IS NULL THEN
    RAISE EXCEPTION 'INVALID_OFFLINE_SYNC_PARAMETERS' USING ERRCODE = '22023';
  END IF;

  IF p_initial_fare IS DISTINCT FROM round(p_initial_fare, 2)
     OR p_wait_time_cost IS DISTINCT FROM round(p_wait_time_cost, 2)
     OR p_total_fare IS DISTINCT FROM round(p_total_fare, 2)
     OR p_initial_fare < 0 OR p_wait_time_cost < 0 OR p_total_fare < 0 THEN
    RAISE EXCEPTION 'INVALID_DECIMAL_PRECISION_OR_NEGATIVE_FARE' USING ERRCODE = 'P0422';
  END IF;

  v_payload_hash := encode(extensions.digest(
    jsonb_build_object(
      'offline_id', p_offline_id,
      'company_id', p_company_id,
      'customer_id', p_customer_id,
      'initial_fare', to_char(p_initial_fare, 'FM99999990.00'),
      'wait_time_cost', to_char(p_wait_time_cost, 'FM99999990.00'),
      'total_fare', to_char(p_total_fare, 'FM99999990.00'),
      'status', p_status,
      'driver_id', p_driver_id,
      'payment_method', p_payment_method
    )::text,
    'sha256'
  ), 'hex');

  SELECT actor_id, offline_id, operation_id, payload_hash, response_payload
  INTO v_existing
  FROM public.ride_offline_idempotency_keys
  WHERE idempotency_key = p_idempotency_key;

  IF FOUND THEN
    IF v_existing.actor_id <> v_user_id THEN
      RAISE EXCEPTION 'UNAUTHORIZED_OFFLINE_SYNC' USING ERRCODE = '42501';
    END IF;
    IF v_existing.offline_id <> p_offline_id OR v_existing.operation_id IS DISTINCT FROM p_operation_id THEN
      RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE = '23505';
    END IF;
    IF v_existing.payload_hash <> v_payload_hash THEN
      RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_MISMATCH' USING ERRCODE = 'P0422';
    END IF;
    RETURN v_existing.response_payload;
  END IF;

  v_role := public.get_user_role();
  IF v_role NOT IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR') OR public.is_active_account() IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'UNAUTHORIZED_OFFLINE_SYNC' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(pg_catalog.hashtextextended('offline_ride:' || p_offline_id::text, 0));

  SELECT actor_id, offline_id, operation_id, payload_hash, response_payload
  INTO v_existing
  FROM public.ride_offline_idempotency_keys
  WHERE idempotency_key = p_idempotency_key;

  IF FOUND THEN
    IF v_existing.actor_id <> v_user_id THEN
      RAISE EXCEPTION 'UNAUTHORIZED_OFFLINE_SYNC' USING ERRCODE = '42501';
    END IF;
    IF v_existing.offline_id <> p_offline_id OR v_existing.operation_id IS DISTINCT FROM p_operation_id THEN
      RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE = '23505';
    END IF;
    IF v_existing.payload_hash <> v_payload_hash THEN
      RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_MISMATCH' USING ERRCODE = 'P0422';
    END IF;
    RETURN v_existing.response_payload;
  END IF;

  PERFORM 1 FROM public.rides WHERE id = p_offline_id FOR UPDATE;
  IF NOT FOUND THEN
    v_ride_code := COALESCE(NULLIF(p_ride_code, ''), 'OFF-' || substr(p_offline_id::text, 1, 8));
    INSERT INTO public.rides (
      id, ride_code, customer_id, company_id, requester_person, requester_company,
      pickup_address, destination_address, initial_fare, wait_time_minutes, wait_time_cost,
      total_fare, status, priority, driver_id, payment_method, observations, cargo_description,
      created_at, updated_at
    ) VALUES (
      p_offline_id, v_ride_code, p_customer_id, p_company_id, p_requester_person, p_requester_company,
      p_pickup_address, p_destination_address, p_initial_fare::numeric(10,2), p_wait_time_minutes,
      p_wait_time_cost::numeric(10,2), p_total_fare::numeric(10,2), p_status, p_priority,
      p_driver_id, p_payment_method, p_observations, p_cargo_description,
      pg_catalog.clock_timestamp(), pg_catalog.clock_timestamp()
    );
    INSERT INTO public.ride_offline_origins (offline_id, actor_id, server_revision, central_modified_after_sync)
    VALUES (p_offline_id, v_user_id, 1, FALSE)
    RETURNING server_revision INTO v_resulting_revision;
  ELSE
    SELECT * INTO v_origin FROM public.ride_offline_origins WHERE offline_id = p_offline_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'NON_OFFLINE_RIDE_MUTATION_FORBIDDEN' USING ERRCODE = '42501';
    END IF;

    SELECT * INTO v_seq_row
    FROM public.ride_offline_device_sequences
    WHERE offline_id = p_offline_id AND device_id = p_device_id
    FOR UPDATE;

    v_is_db1_legacy_transition := (
      p_expected_revision = 0
      AND v_origin.server_revision = 1
      AND v_origin.central_modified_after_sync = FALSE
      AND v_seq_row IS NULL
    );

    IF NOT v_is_db1_legacy_transition AND p_expected_revision IS DISTINCT FROM v_origin.server_revision THEN
      RAISE EXCEPTION 'VERSION_CONFLICT' USING ERRCODE = '40001';
    END IF;

    IF v_seq_row IS NOT NULL THEN
      IF p_local_seq < v_seq_row.last_local_seq THEN
        RAISE EXCEPTION 'OUT_OF_ORDER_LOCAL_SEQ' USING ERRCODE = '22023';
      ELSIF p_local_seq = v_seq_row.last_local_seq THEN
        RAISE EXCEPTION 'DUPLICATE_LOCAL_SEQ' USING ERRCODE = '23505';
      END IF;
    END IF;

    UPDATE public.rides
    SET status = p_status,
        payment_method = p_payment_method,
        driver_id = COALESCE(p_driver_id, driver_id),
        initial_fare = p_initial_fare::numeric(10,2),
        wait_time_cost = p_wait_time_cost::numeric(10,2),
        total_fare = p_total_fare::numeric(10,2),
        updated_at = pg_catalog.clock_timestamp()
    WHERE id = p_offline_id;

    UPDATE public.ride_offline_origins
    SET central_modified_after_sync = FALSE,
        updated_at = pg_catalog.clock_timestamp()
    WHERE offline_id = p_offline_id
    RETURNING server_revision INTO v_resulting_revision;
  END IF;

  INSERT INTO public.ride_offline_device_sequences (offline_id, device_id, last_local_seq)
  VALUES (p_offline_id, p_device_id, p_local_seq)
  ON CONFLICT (offline_id, device_id) DO UPDATE
    SET last_local_seq = EXCLUDED.last_local_seq,
        updated_at = pg_catalog.clock_timestamp();

  v_response_payload := jsonb_build_object(
    'offline_id', p_offline_id,
    'operation_id', p_operation_id,
    'resulting_revision', v_resulting_revision,
    'status', p_status
  );

  INSERT INTO public.ride_offline_idempotency_keys (
    idempotency_key, actor_id, offline_id, operation_id, payload_hash, resulting_revision, response_payload
  ) VALUES (
    p_idempotency_key, v_user_id, p_offline_id, p_operation_id, v_payload_hash, v_resulting_revision, v_response_payload
  );

  RETURN v_response_payload;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_offline_ride_atomic(
  UUID, VARCHAR, UUID, UUID, TEXT, TEXT, TEXT, TEXT, NUMERIC, INT, NUMERIC, NUMERIC,
  VARCHAR, VARCHAR, UUID, VARCHAR, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, UUID, TEXT, BIGINT, BIGINT
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_offline_ride_atomic(
  UUID, VARCHAR, UUID, UUID, TEXT, TEXT, TEXT, TEXT, NUMERIC, INT, NUMERIC, NUMERIC,
  VARCHAR, VARCHAR, UUID, VARCHAR, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, UUID, TEXT, BIGINT, BIGINT
) TO authenticated;

COMMIT;
