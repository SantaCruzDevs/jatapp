-- =============================================================================
-- FASE 07B — BLOQUE 1 (SUBBLOQUE 1B): RPCs TRANSACCIONALES DE ONBOARDING DRIVER
-- (submit_driver_registration_request, approve_driver_registration_request,
--  reject_driver_registration_request)
-- =============================================================================

BEGIN;

-- 1. Ampliar protect_profile_security_columns() para permitir activación atómica
--    exclusivamente desde approve_driver_registration_request (CLIENT_USER inactivo -> DRIVER activo).
CREATE OR REPLACE FUNCTION public.protect_profile_security_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_jwt_role TEXT;
BEGIN
  IF (
    NEW.must_change_password IS DISTINCT FROM OLD.must_change_password
    OR NEW.password_changed_at IS DISTINCT FROM OLD.password_changed_at
    OR NEW.is_active IS DISTINCT FROM OLD.is_active
    OR NEW.token_valid_after IS DISTINCT FROM OLD.token_valid_after
    OR NEW.deactivated_at IS DISTINCT FROM OLD.deactivated_at
    OR NEW.deactivated_by IS DISTINCT FROM OLD.deactivated_by
    OR NEW.deactivation_reason IS DISTINCT FROM OLD.deactivation_reason
    OR NEW.reactivated_at IS DISTINCT FROM OLD.reactivated_at
    OR NEW.reactivated_by IS DISTINCT FROM OLD.reactivated_by
  ) THEN
    v_jwt_role := COALESCE(auth.jwt() ->> 'role', '');

    IF v_jwt_role = 'service_role' THEN
      RETURN NEW;
    END IF;

    IF v_jwt_role = '' AND session_user IN ('postgres', 'supabase_admin') THEN
      RETURN NEW;
    END IF;

    IF NEW.is_active IS TRUE
       AND OLD.is_active IS FALSE
       AND OLD.deactivated_at IS NULL
       AND OLD.deactivation_reason IS NULL
       AND current_user IN ('postgres', 'supabase_admin')
       AND current_setting('jat.allow_invitation_activation', true) = '1'
       AND NEW.role = 'CLIENT_USER'
       AND NEW.must_change_password IS NOT DISTINCT FROM OLD.must_change_password
       AND NEW.password_changed_at IS NOT DISTINCT FROM OLD.password_changed_at
       AND NEW.token_valid_after IS NOT DISTINCT FROM OLD.token_valid_after
       AND NEW.deactivated_at IS NOT DISTINCT FROM OLD.deactivated_at
       AND NEW.deactivated_by IS NOT DISTINCT FROM OLD.deactivated_by
       AND NEW.deactivation_reason IS NOT DISTINCT FROM OLD.deactivation_reason
       AND NEW.reactivated_at IS NOT DISTINCT FROM OLD.reactivated_at
       AND NEW.reactivated_by IS NOT DISTINCT FROM OLD.reactivated_by
    THEN
      RETURN NEW;
    END IF;

    IF NEW.is_active IS TRUE
       AND OLD.is_active IS FALSE
       AND OLD.deactivated_at IS NULL
       AND OLD.deactivation_reason IS NULL
       AND current_user IN ('postgres', 'supabase_admin')
       AND current_setting('jat.allow_onboarding_approval', true) = '1'
       AND OLD.role = 'CLIENT_USER'
       AND NEW.role = 'DRIVER'
       AND NEW.must_change_password IS NOT DISTINCT FROM OLD.must_change_password
       AND NEW.password_changed_at IS NOT DISTINCT FROM OLD.password_changed_at
       AND NEW.token_valid_after IS NOT DISTINCT FROM OLD.token_valid_after
       AND NEW.deactivated_at IS NOT DISTINCT FROM OLD.deactivated_at
       AND NEW.deactivated_by IS NOT DISTINCT FROM OLD.deactivated_by
       AND NEW.deactivation_reason IS NOT DISTINCT FROM OLD.deactivation_reason
       AND NEW.reactivated_at IS NOT DISTINCT FROM OLD.reactivated_at
       AND NEW.reactivated_by IS NOT DISTINCT FROM OLD.reactivated_by
    THEN
      RETURN NEW;
    END IF;

    RAISE EXCEPTION 'Permiso denegado: Las columnas de seguridad y ciclo de vida en public.profiles son gestionadas exclusivamente por el backend autorizado.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

-- 2. RPC: submit_driver_registration_request(p_request_id UUID)
CREATE OR REPLACE FUNCTION public.submit_driver_registration_request(
  p_request_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, storage, pg_temp
AS $$
DECLARE
  v_uid UUID;
  v_req RECORD;
  v_profile RECORD;
  v_claims_raw TEXT;
  v_claims JSONB;
  v_iat_raw TEXT;
  v_session_id_raw TEXT;
  v_iat_ts TIMESTAMPTZ;
  v_session_id UUID;
  v_cutoff TIMESTAMPTZ;
  v_expected_prefix TEXT;
  v_driver_obj RECORD;
  v_moto_obj RECORD;
  v_phone_digits TEXT;
  v_emerg_digits TEXT;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL OR p_request_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;

  -- Validar perfil solicitante (D-064) y compatibilidad FASE 05
  SELECT p.id, p.role, p.is_active, p.deactivated_at, p.deactivation_reason, p.token_valid_after
  INTO v_profile
  FROM public.profiles p
  WHERE p.id = v_uid
  FOR UPDATE;

  IF NOT FOUND
     OR v_profile.role <> 'CLIENT_USER'
     OR v_profile.is_active IS TRUE
     OR v_profile.deactivated_at IS NOT NULL
     OR v_profile.deactivation_reason IS NOT NULL THEN
    RAISE EXCEPTION 'ONBOARDING_APPLICANT_NOT_ELIGIBLE' USING ERRCODE = '42501';
  END IF;

  IF v_profile.token_valid_after IS NOT NULL AND v_profile.token_valid_after > '-infinity'::timestamptz THEN
    v_claims_raw := NULLIF(btrim(COALESCE(current_setting('request.jwt.claims', true), '')), '');
    IF v_claims_raw IS NULL THEN
      RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
    END IF;
    v_claims := v_claims_raw::jsonb;
    v_iat_raw := NULLIF(btrim(COALESCE(v_claims ->> 'iat', '')), '');
    v_session_id_raw := NULLIF(btrim(COALESCE(v_claims ->> 'session_id', '')), '');
    IF v_iat_raw IS NULL OR v_session_id_raw IS NULL THEN
      RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
    END IF;
    v_iat_ts := to_timestamp(v_iat_raw::double precision);
    v_session_id := v_session_id_raw::uuid;
    v_cutoff := date_trunc('second', v_profile.token_valid_after);
    IF v_iat_ts < v_cutoff OR NOT EXISTS (
      SELECT 1 FROM auth.sessions s WHERE s.id = v_session_id AND s.user_id = v_uid AND s.created_at >= v_cutoff
    ) THEN
      RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Bloquear solicitud del usuario
  SELECT *
  INTO v_req
  FROM public.driver_registration_requests r
  WHERE r.id = p_request_id
  FOR UPDATE;

  IF NOT FOUND OR v_req.user_id <> v_uid THEN
    RAISE EXCEPTION 'REQUEST_NOT_FOUND' USING ERRCODE = 'P0404';
  END IF;

  IF v_req.status <> 'DRAFT' THEN
    RAISE EXCEPTION 'REQUEST_NOT_IN_DRAFT' USING ERRCODE = '22023';
  END IF;

  -- Validar campos obligatorios D-065
  IF NULLIF(btrim(COALESCE(v_req.full_name, '')), '') IS NULL
     OR char_length(btrim(v_req.full_name)) < 3
     OR char_length(btrim(v_req.full_name)) > 120 THEN
    RAISE EXCEPTION 'INVALID_FULL_NAME' USING ERRCODE = '22023';
  END IF;

  IF NULLIF(btrim(COALESCE(v_req.national_id, '')), '') IS NULL
     OR char_length(btrim(v_req.national_id)) < 5
     OR char_length(btrim(v_req.national_id)) > 20 THEN
    RAISE EXCEPTION 'INVALID_NATIONAL_ID' USING ERRCODE = '22023';
  END IF;

  IF v_req.birth_date IS NULL OR v_req.birth_date > (CURRENT_DATE - INTERVAL '18 years')::date THEN
    RAISE EXCEPTION 'INVALID_BIRTH_DATE_MIN_18' USING ERRCODE = '22023';
  END IF;

  v_phone_digits := regexp_replace(COALESCE(v_req.phone, ''), '[^0-9]', '', 'g');
  IF char_length(v_phone_digits) < 8 OR char_length(v_phone_digits) > 15 THEN
    RAISE EXCEPTION 'INVALID_PHONE' USING ERRCODE = '22023';
  END IF;

  IF v_req.blood_type IS NULL OR v_req.blood_type NOT IN ('O+', 'O-', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-') THEN
    RAISE EXCEPTION 'INVALID_BLOOD_TYPE' USING ERRCODE = '22023';
  END IF;

  IF NULLIF(btrim(COALESCE(v_req.moto_brand, '')), '') IS NULL
     OR NULLIF(btrim(COALESCE(v_req.moto_model, '')), '') IS NULL
     OR v_req.moto_displacement_cc IS NULL
     OR v_req.moto_displacement_cc < 50
     OR v_req.moto_displacement_cc > 2500 THEN
    RAISE EXCEPTION 'INVALID_MOTO_DETAILS' USING ERRCODE = '22023';
  END IF;

  IF NULLIF(btrim(COALESCE(v_req.moto_plate, '')), '') IS NULL
     OR char_length(btrim(v_req.moto_plate)) < 4
     OR char_length(btrim(v_req.moto_plate)) > 15 THEN
    RAISE EXCEPTION 'INVALID_MOTO_PLATE' USING ERRCODE = '22023';
  END IF;

  IF NULLIF(btrim(COALESCE(v_req.emergency_contact_name, '')), '') IS NULL
     OR char_length(btrim(v_req.emergency_contact_name)) < 3 THEN
    RAISE EXCEPTION 'INVALID_EMERGENCY_CONTACT_NAME' USING ERRCODE = '22023';
  END IF;

  v_emerg_digits := regexp_replace(COALESCE(v_req.emergency_contact_phone, ''), '[^0-9]', '', 'g');
  IF char_length(v_emerg_digits) < 8 OR char_length(v_emerg_digits) > 15 OR v_emerg_digits = v_phone_digits THEN
    RAISE EXCEPTION 'INVALID_EMERGENCY_CONTACT_PHONE' USING ERRCODE = '22023';
  END IF;

  IF NULLIF(btrim(COALESCE(v_req.emergency_contact_relation, '')), '') IS NULL THEN
    RAISE EXCEPTION 'INVALID_EMERGENCY_CONTACT_RELATION' USING ERRCODE = '22023';
  END IF;

  -- Validar placa contra conductores activos existentes
  IF EXISTS (
    SELECT 1
    FROM public.drivers d
    WHERE upper(btrim(d.vehicle_plate)) = upper(btrim(v_req.moto_plate))
      AND d.status <> 'baja'
  ) THEN
    RAISE EXCEPTION 'MOTO_PLATE_ALREADY_REGISTERED' USING ERRCODE = '23505';
  END IF;

  -- Validar rutas y existencia real de ambas fotografías en Storage privado
  v_expected_prefix := v_uid::text || '/' || p_request_id::text || '/';

  IF COALESCE(v_req.driver_photo_path, '') NOT LIKE (v_expected_prefix || 'driver_photo.%')
     OR COALESCE(v_req.moto_photo_path, '') NOT LIKE (v_expected_prefix || 'moto_photo.%') THEN
    RAISE EXCEPTION 'INVALID_PHOTO_PATHS' USING ERRCODE = '22023';
  END IF;

  SELECT o.id, (o.metadata ->> 'mimetype') AS mime, COALESCE((o.metadata ->> 'size')::bigint, 0) AS sz
  INTO v_driver_obj
  FROM storage.objects o
  WHERE o.bucket_id = 'driver-onboarding-docs'
    AND o.name = v_req.driver_photo_path
  LIMIT 1;

  IF NOT FOUND
     OR v_driver_obj.mime NOT IN ('image/jpeg', 'image/png', 'image/webp')
     OR v_driver_obj.sz < 1
     OR v_driver_obj.sz > 5242880 THEN
    RAISE EXCEPTION 'DRIVER_PHOTO_MISSING_OR_INVALID' USING ERRCODE = '22023';
  END IF;

  SELECT o.id, (o.metadata ->> 'mimetype') AS mime, COALESCE((o.metadata ->> 'size')::bigint, 0) AS sz
  INTO v_moto_obj
  FROM storage.objects o
  WHERE o.bucket_id = 'driver-onboarding-docs'
    AND o.name = v_req.moto_photo_path
  LIMIT 1;

  IF NOT FOUND
     OR v_moto_obj.mime NOT IN ('image/jpeg', 'image/png', 'image/webp')
     OR v_moto_obj.sz < 1
     OR v_moto_obj.sz > 5242880 THEN
    RAISE EXCEPTION 'MOTO_PHOTO_MISSING_OR_INVALID' USING ERRCODE = '22023';
  END IF;

  UPDATE public.driver_registration_requests
  SET status = 'PENDING',
      submitted_at = pg_catalog.clock_timestamp()
  WHERE id = p_request_id;

  RETURN jsonb_build_object(
    'success', true,
    'request_id', p_request_id,
    'status', 'PENDING'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.submit_driver_registration_request(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_driver_registration_request(UUID) TO authenticated, service_role;

-- 3. RPC: approve_driver_registration_request (D-070, D-063, D-068, D1, D2)
CREATE OR REPLACE FUNCTION public.approve_driver_registration_request(
  p_request_id UUID,
  p_zone TEXT,
  p_movil_mode TEXT DEFAULT 'auto',
  p_movil_number INTEGER DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, storage, pg_temp
AS $$
DECLARE
  v_actor_id UUID;
  v_actor_role TEXT;
  v_zone TEXT;
  v_mode TEXT;
  v_req RECORD;
  v_applicant RECORD;
  v_driver_id UUID;
  v_assigned_movil INTEGER;
  v_audit_seq BIGINT;
BEGIN
  v_actor_id := auth.uid();
  IF v_actor_id IS NULL OR public.is_active_account() IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;

  SELECT p.role INTO v_actor_role
  FROM public.profiles p
  WHERE p.id = v_actor_id;

  IF v_actor_role NOT IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR') THEN
    RAISE EXCEPTION 'FORBIDDEN_APPROVAL_ROLE' USING ERRCODE = '42501';
  END IF;

  -- D2: Zona obligatoria y validada, sin default inventado
  v_zone := NULLIF(btrim(COALESCE(p_zone, '')), '');
  IF v_zone IS NULL OR char_length(v_zone) < 2 OR char_length(v_zone) > 100 THEN
    RAISE EXCEPTION 'INVALID_DRIVER_ZONE' USING ERRCODE = '22023';
  END IF;

  v_mode := lower(btrim(COALESCE(p_movil_mode, 'auto')));
  IF v_mode NOT IN ('auto', 'manual') THEN
    RAISE EXCEPTION 'INVALID_MOVIL_MODE' USING ERRCODE = '22023';
  END IF;

  IF v_mode = 'manual' AND (p_movil_number IS NULL OR p_movil_number < 1) THEN
    RAISE EXCEPTION 'INVALID_MANUAL_MOVIL_NUMBER' USING ERRCODE = '22023';
  END IF;

  -- Bloqueo exclusivo de la solicitud
  SELECT *
  INTO v_req
  FROM public.driver_registration_requests r
  WHERE r.id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'REQUEST_NOT_FOUND' USING ERRCODE = 'P0404';
  END IF;

  IF v_req.status NOT IN ('PENDING', 'IN_REVIEW') THEN
    RAISE EXCEPTION 'REQUEST_NOT_APPROVABLE' USING ERRCODE = '22023';
  END IF;

  -- Verificar integridad de datos obligatorios y fotos en Storage
  IF NULLIF(btrim(COALESCE(v_req.full_name, '')), '') IS NULL
     OR NULLIF(btrim(COALESCE(v_req.national_id, '')), '') IS NULL
     OR v_req.birth_date IS NULL
     OR NULLIF(btrim(COALESCE(v_req.phone, '')), '') IS NULL
     OR v_req.blood_type IS NULL
     OR NULLIF(btrim(COALESCE(v_req.moto_brand, '')), '') IS NULL
     OR NULLIF(btrim(COALESCE(v_req.moto_model, '')), '') IS NULL
     OR v_req.moto_displacement_cc IS NULL
     OR NULLIF(btrim(COALESCE(v_req.moto_plate, '')), '') IS NULL
     OR NULLIF(btrim(COALESCE(v_req.emergency_contact_name, '')), '') IS NULL
     OR NULLIF(btrim(COALESCE(v_req.emergency_contact_phone, '')), '') IS NULL
     OR NULLIF(btrim(COALESCE(v_req.emergency_contact_relation, '')), '') IS NULL
     OR NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'driver-onboarding-docs' AND o.name = v_req.driver_photo_path)
     OR NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'driver-onboarding-docs' AND o.name = v_req.moto_photo_path) THEN
    RAISE EXCEPTION 'REQUEST_INCOMPLETE' USING ERRCODE = '22023';
  END IF;

  -- Bloquear perfil del solicitante y validar elegibilidad
  SELECT p.id, p.role, p.is_active, p.deactivated_at, p.deactivation_reason
  INTO v_applicant
  FROM public.profiles p
  WHERE p.id = v_req.user_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_applicant.role <> 'CLIENT_USER'
     OR v_applicant.is_active IS TRUE
     OR v_applicant.deactivated_at IS NOT NULL
     OR v_applicant.deactivation_reason IS NOT NULL THEN
    RAISE EXCEPTION 'APPLICANT_PROFILE_NOT_ELIGIBLE' USING ERRCODE = '42501';
  END IF;

  IF EXISTS (SELECT 1 FROM public.drivers d WHERE d.profile_id = v_req.user_id) THEN
    RAISE EXCEPTION 'DRIVER_PROFILE_ALREADY_EXISTS' USING ERRCODE = '23505';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.drivers d
    WHERE upper(btrim(d.vehicle_plate)) = upper(btrim(v_req.moto_plate))
      AND d.status <> 'baja'
  ) THEN
    RAISE EXCEPTION 'MOTO_PLATE_ALREADY_REGISTERED' USING ERRCODE = '23505';
  END IF;

  IF v_mode = 'manual' AND EXISTS (
    SELECT 1 FROM public.drivers d
    WHERE d.movil_number = p_movil_number
      AND d.status <> 'baja'
  ) THEN
    RAISE EXCEPTION 'MOVIL_NUMBER_ALREADY_IN_USE' USING ERRCODE = '23505';
  END IF;

  -- Activar perfil como DRIVER
  PERFORM pg_catalog.set_config('jat.allow_onboarding_approval', '1', true);
  UPDATE public.profiles
  SET role = 'DRIVER',
      is_active = TRUE,
      full_name = btrim(v_req.full_name),
      phone = btrim(v_req.phone)
  WHERE id = v_req.user_id;
  PERFORM pg_catalog.set_config('jat.allow_onboarding_approval', '0', true);

  -- Crear driver con status = 'offline' (D-068) y móvil D-063 (trg_drivers_assign_movil)
  INSERT INTO public.drivers (
    profile_id,
    movil_number,
    vehicle_type,
    vehicle_plate,
    zone,
    rating,
    status
  ) VALUES (
    v_req.user_id,
    CASE WHEN v_mode = 'manual' THEN p_movil_number ELSE NULL END,
    'Moto',
    upper(btrim(v_req.moto_plate)),
    v_zone,
    5.00,
    'offline'
  )
  RETURNING id, movil_number INTO v_driver_id, v_assigned_movil;

  -- Actualizar solicitud a APPROVED
  UPDATE public.driver_registration_requests
  SET status = 'APPROVED',
      reviewed_by = v_actor_id,
      reviewed_at = pg_catalog.clock_timestamp(),
      assigned_movil_number = v_assigned_movil
  WHERE id = p_request_id;

  -- Auditoría ONBOARDING_APPROVED (D1, audit_seq IDENTITY)
  INSERT INTO public.user_lifecycle_audit_log (
    target_profile_id,
    actor_profile_id,
    action,
    reason,
    previous_values,
    new_values,
    metadata
  ) VALUES (
    v_req.user_id,
    v_actor_id,
    'ONBOARDING_APPROVED',
    'Solicitud de registro DRIVER aprobada',
    jsonb_build_object('role', 'CLIENT_USER', 'is_active', false, 'request_status', v_req.status),
    jsonb_build_object('role', 'DRIVER', 'is_active', true, 'driver_id', v_driver_id, 'movil_number', v_assigned_movil, 'driver_status', 'offline', 'zone', v_zone),
    jsonb_build_object('request_id', p_request_id, 'attempt_number', v_req.attempt_number)
  )
  RETURNING audit_seq INTO v_audit_seq;

  RETURN jsonb_build_object(
    'success', true,
    'request_id', p_request_id,
    'user_id', v_req.user_id,
    'driver_id', v_driver_id,
    'movil_number', v_assigned_movil,
    'zone', v_zone,
    'driver_status', 'offline',
    'audit_seq', v_audit_seq
  );
END;
$$;

REVOKE ALL ON FUNCTION public.approve_driver_registration_request(UUID, TEXT, TEXT, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_driver_registration_request(UUID, TEXT, TEXT, INTEGER) TO authenticated, service_role;

-- 4. RPC: reject_driver_registration_request (D-066, D1)
CREATE OR REPLACE FUNCTION public.reject_driver_registration_request(
  p_request_id UUID,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_actor_id UUID;
  v_actor_role TEXT;
  v_reason TEXT;
  v_req RECORD;
  v_audit_seq BIGINT;
BEGIN
  v_actor_id := auth.uid();
  IF v_actor_id IS NULL OR public.is_active_account() IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;

  SELECT p.role INTO v_actor_role
  FROM public.profiles p
  WHERE p.id = v_actor_id;

  IF v_actor_role NOT IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR') THEN
    RAISE EXCEPTION 'FORBIDDEN_REJECTION_ROLE' USING ERRCODE = '42501';
  END IF;

  v_reason := NULLIF(btrim(COALESCE(p_reason, '')), '');
  IF v_reason IS NULL OR char_length(v_reason) < 10 OR char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'INVALID_REJECTION_REASON' USING ERRCODE = '22023';
  END IF;

  SELECT *
  INTO v_req
  FROM public.driver_registration_requests r
  WHERE r.id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'REQUEST_NOT_FOUND' USING ERRCODE = 'P0404';
  END IF;

  IF v_req.status NOT IN ('PENDING', 'IN_REVIEW') THEN
    RAISE EXCEPTION 'REQUEST_NOT_REJECTABLE' USING ERRCODE = '22023';
  END IF;

  UPDATE public.driver_registration_requests
  SET status = 'REJECTED',
      rejection_reason = v_reason,
      reviewed_by = v_actor_id,
      reviewed_at = pg_catalog.clock_timestamp()
  WHERE id = p_request_id;

  INSERT INTO public.user_lifecycle_audit_log (
    target_profile_id,
    actor_profile_id,
    action,
    reason,
    previous_values,
    new_values,
    metadata
  ) VALUES (
    v_req.user_id,
    v_actor_id,
    'ONBOARDING_REJECTED',
    v_reason,
    jsonb_build_object('request_status', v_req.status),
    jsonb_build_object('request_status', 'REJECTED'),
    jsonb_build_object('request_id', p_request_id, 'attempt_number', v_req.attempt_number)
  )
  RETURNING audit_seq INTO v_audit_seq;

  RETURN jsonb_build_object(
    'success', true,
    'request_id', p_request_id,
    'status', 'REJECTED',
    'audit_seq', v_audit_seq
  );
END;
$$;

REVOKE ALL ON FUNCTION public.reject_driver_registration_request(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reject_driver_registration_request(UUID, TEXT) TO authenticated, service_role;

COMMIT;
