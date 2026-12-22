-- =============================================================================
-- FASE 07B — BLOQUE 1 (SUBBLOQUE 1A): TABLA driver_registration_requests,
-- AUDITORÍA ONBOARDING Y STORAGE PRIVADO driver-onboarding-docs
-- =============================================================================

BEGIN;

-- 1. Ampliar user_lifecycle_audit_log_action_check (D1)
ALTER TABLE public.user_lifecycle_audit_log
  DROP CONSTRAINT IF EXISTS user_lifecycle_audit_log_action_check;

ALTER TABLE public.user_lifecycle_audit_log
  ADD CONSTRAINT user_lifecycle_audit_log_action_check
  CHECK (
    action = ANY (
      ARRAY[
        'CREATED'::text,
        'PASSWORD_RESET'::text,
        'DEACTIVATED'::text,
        'REACTIVATED'::text,
        'ROLE_CHANGED'::text,
        'PROFILE_UPDATED'::text,
        'ONBOARDING_APPROVED'::text,
        'ONBOARDING_REJECTED'::text
      ]
    )
  );

-- 2. Crear tabla public.driver_registration_requests (D-064, D-065, D-066)
CREATE TABLE IF NOT EXISTS public.driver_registration_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  requested_role TEXT NOT NULL DEFAULT 'DRIVER' CHECK (requested_role = 'DRIVER'),
  attempt_number INTEGER NOT NULL DEFAULT 1 CHECK (attempt_number >= 1),
  previous_request_id UUID NULL REFERENCES public.driver_registration_requests(id),
  status TEXT NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'PENDING', 'IN_REVIEW', 'APPROVED', 'REJECTED', 'CANCELLED')),

  -- Datos personales obligatorios al enviar (D-065)
  full_name TEXT,
  national_id TEXT,
  birth_date DATE,
  phone TEXT,
  blood_type TEXT CHECK (blood_type IS NULL OR blood_type IN ('O+', 'O-', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-')),

  -- Fotografías privadas en bucket driver-onboarding-docs
  driver_photo_path TEXT,
  moto_photo_path TEXT,

  -- Datos de motocicleta obligatorios al enviar (D-065)
  moto_brand TEXT,
  moto_model TEXT,
  moto_displacement_cc INTEGER CHECK (moto_displacement_cc IS NULL OR (moto_displacement_cc BETWEEN 50 AND 2500)),
  moto_plate TEXT,

  -- Contacto de emergencia obligatorio al enviar (D-065)
  emergency_contact_name TEXT,
  emergency_contact_phone TEXT,
  emergency_contact_relation TEXT,

  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,

  submitted_at TIMESTAMPTZ,
  reviewed_by UUID REFERENCES public.profiles(id),
  reviewed_at TIMESTAMPTZ,
  rejection_reason TEXT,
  assigned_movil_number INTEGER,

  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT drr_previous_not_self CHECK (previous_request_id IS NULL OR previous_request_id <> id),
  CONSTRAINT drr_rejected_requires_reason CHECK (
    status <> 'REJECTED' OR NULLIF(btrim(COALESCE(rejection_reason, '')), '') IS NOT NULL
  ),
  CONSTRAINT drr_approved_requires_resolution CHECK (
    status <> 'APPROVED'
    OR (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL AND assigned_movil_number IS NOT NULL)
  )
);

-- Índices parciales y operativos
CREATE UNIQUE INDEX IF NOT EXISTS idx_drr_single_open_per_user
  ON public.driver_registration_requests (user_id)
  WHERE status IN ('DRAFT', 'PENDING', 'IN_REVIEW');

CREATE UNIQUE INDEX IF NOT EXISTS idx_drr_user_attempt
  ON public.driver_registration_requests (user_id, attempt_number);

CREATE UNIQUE INDEX IF NOT EXISTS idx_drr_active_national_id
  ON public.driver_registration_requests ((upper(btrim(national_id))))
  WHERE national_id IS NOT NULL AND status IN ('PENDING', 'IN_REVIEW', 'APPROVED');

CREATE UNIQUE INDEX IF NOT EXISTS idx_drr_active_moto_plate
  ON public.driver_registration_requests ((upper(btrim(moto_plate))))
  WHERE moto_plate IS NOT NULL AND status IN ('PENDING', 'IN_REVIEW', 'APPROVED');

CREATE INDEX IF NOT EXISTS idx_drr_queue_status_submitted
  ON public.driver_registration_requests (status, submitted_at ASC);

-- 3. Trigger updated_at y protección de inmutabilidad posterior al envío
DROP TRIGGER IF EXISTS trg_drr_updated_at ON public.driver_registration_requests;
CREATE TRIGGER trg_drr_updated_at
  BEFORE UPDATE ON public.driver_registration_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

CREATE OR REPLACE FUNCTION public.protect_driver_request_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  -- Impedir reasignar dueño o intento
  IF NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.attempt_number IS DISTINCT FROM OLD.attempt_number
     OR NEW.previous_request_id IS DISTINCT FROM OLD.previous_request_id THEN
    RAISE EXCEPTION 'IMMUTABLE_REQUEST_IDENTITY' USING ERRCODE = '42501';
  END IF;

  -- Estados terminales no pueden volver a mutar
  IF OLD.status IN ('APPROVED', 'REJECTED', 'CANCELLED') THEN
    RAISE EXCEPTION 'TERMINAL_REQUEST_IMMUTABLE' USING ERRCODE = '22023';
  END IF;

  -- Una vez enviada (PENDING / IN_REVIEW), los datos del expediente y fotos son inmutables
  IF OLD.status IN ('PENDING', 'IN_REVIEW') THEN
    IF NEW.full_name IS DISTINCT FROM OLD.full_name
       OR NEW.national_id IS DISTINCT FROM OLD.national_id
       OR NEW.birth_date IS DISTINCT FROM OLD.birth_date
       OR NEW.phone IS DISTINCT FROM OLD.phone
       OR NEW.blood_type IS DISTINCT FROM OLD.blood_type
       OR NEW.driver_photo_path IS DISTINCT FROM OLD.driver_photo_path
       OR NEW.moto_photo_path IS DISTINCT FROM OLD.moto_photo_path
       OR NEW.moto_brand IS DISTINCT FROM OLD.moto_brand
       OR NEW.moto_model IS DISTINCT FROM OLD.moto_model
       OR NEW.moto_displacement_cc IS DISTINCT FROM OLD.moto_displacement_cc
       OR NEW.moto_plate IS DISTINCT FROM OLD.moto_plate
       OR NEW.emergency_contact_name IS DISTINCT FROM OLD.emergency_contact_name
       OR NEW.emergency_contact_phone IS DISTINCT FROM OLD.emergency_contact_phone
       OR NEW.emergency_contact_relation IS DISTINCT FROM OLD.emergency_contact_relation THEN
      RAISE EXCEPTION 'SUBMITTED_REQUEST_PAYLOAD_IMMUTABLE' USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_drr_protect_immutability ON public.driver_registration_requests;
CREATE TRIGGER trg_drr_protect_immutability
  BEFORE UPDATE ON public.driver_registration_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_driver_request_immutability();

-- 4. RLS estricto en driver_registration_requests (solo service_role / BFF)
ALTER TABLE public.driver_registration_requests ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.driver_registration_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.driver_registration_requests TO service_role;

DROP POLICY IF EXISTS drr_service_role_all ON public.driver_registration_requests;
CREATE POLICY drr_service_role_all
  ON public.driver_registration_requests
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- 5. Bucket privado driver-onboarding-docs y Storage RLS
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'driver-onboarding-docs',
  'driver-onboarding-docs',
  FALSE,
  5242880,
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE SET
  public = FALSE,
  file_size_limit = 5242880,
  allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp'];

DROP POLICY IF EXISTS "Service role full access to driver onboarding docs" ON storage.objects;
CREATE POLICY "Service role full access to driver onboarding docs"
  ON storage.objects
  FOR ALL
  TO service_role
  USING (bucket_id = 'driver-onboarding-docs')
  WITH CHECK (bucket_id = 'driver-onboarding-docs');

COMMIT;
