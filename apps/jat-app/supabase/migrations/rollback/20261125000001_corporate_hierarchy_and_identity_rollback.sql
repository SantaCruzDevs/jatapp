-- ==============================================================================
-- ROLLBACK: 20261125000001_corporate_hierarchy_and_identity_rollback.sql
-- Revierte Bloque 1 (jerarquía, identidad empresarial y snapshots de contratos)
-- ==============================================================================

-- 1. Restaurar firma previa de create_company_with_first_contact_atomic (15 params)
DROP FUNCTION IF EXISTS public.create_company_with_first_contact_atomic(
  TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, UUID, TEXT, TEXT, TEXT, TEXT
);

CREATE OR REPLACE FUNCTION public.create_company_with_first_contact_atomic(
  p_business_name TEXT,
  p_trade_name TEXT DEFAULT NULL,
  p_nit TEXT DEFAULT NULL,
  p_company_phone TEXT DEFAULT NULL,
  p_company_email TEXT DEFAULT NULL,
  p_company_address TEXT DEFAULT NULL,
  p_contact_full_name TEXT DEFAULT NULL,
  p_contact_phone TEXT DEFAULT NULL,
  p_contact_ci TEXT DEFAULT NULL,
  p_contact_email TEXT DEFAULT NULL,
  p_contact_area TEXT DEFAULT NULL,
  p_contact_position TEXT DEFAULT NULL,
  p_contact_address TEXT DEFAULT NULL,
  p_is_primary_contact BOOLEAN DEFAULT TRUE,
  p_is_active BOOLEAN DEFAULT TRUE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id UUID;
  v_user_role VARCHAR(50);
  v_company_id UUID;
  v_customer_id UUID;
  v_result JSONB;
BEGIN
  v_user_id := auth.uid();
  v_user_role := public.get_user_role();

  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Acceso denegado: Usuario no autenticado.'
      USING ERRCODE = '42501';
  END IF;

  IF v_user_role NOT IN ('SUPERADMIN', 'ADMIN') THEN
    IF v_user_role NOT IN ('SUPERVISOR', 'OPERATOR')
       OR NOT public.has_permission('clients.edit')
       OR NOT public.has_permission('clients.company.edit')
       OR NOT public.has_permission('clients.applicants.edit') THEN
      RAISE EXCEPTION 'Acceso denegado: Se requieren los permisos de edición de Clientes, Empresa y Solicitantes para registrar una nueva empresa con contacto.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF p_business_name IS NULL OR TRIM(p_business_name) = '' THEN
    RAISE EXCEPTION 'La Razón Social de la empresa es obligatoria.';
  END IF;

  IF p_contact_full_name IS NULL OR TRIM(p_contact_full_name) = '' THEN
    RAISE EXCEPTION 'El nombre del primer contacto es obligatorio.';
  END IF;

  IF p_contact_phone IS NULL OR TRIM(p_contact_phone) = '' THEN
    RAISE EXCEPTION 'El teléfono del primer contacto es obligatorio.';
  END IF;

  INSERT INTO public.companies (
    business_name, trade_name, nit, phone, email, address, status
  )
  VALUES (
    TRIM(p_business_name),
    NULLIF(TRIM(p_trade_name), ''),
    NULLIF(TRIM(p_nit), ''),
    NULLIF(TRIM(p_company_phone), ''),
    NULLIF(TRIM(p_company_email), ''),
    NULLIF(TRIM(p_company_address), ''),
    'active'
  )
  RETURNING id INTO v_company_id;

  INSERT INTO public.customers (
    full_name, phone, email, company_id, area, position, ci, address, is_active
  )
  VALUES (
    TRIM(p_contact_full_name),
    TRIM(p_contact_phone),
    NULLIF(TRIM(p_contact_email), ''),
    v_company_id,
    NULLIF(TRIM(p_contact_area), ''),
    NULLIF(TRIM(p_contact_position), ''),
    NULLIF(TRIM(p_contact_ci), ''),
    NULLIF(TRIM(p_contact_address), ''),
    COALESCE(p_is_active, TRUE)
  )
  RETURNING id INTO v_customer_id;

  IF COALESCE(p_is_primary_contact, TRUE) THEN
    UPDATE public.companies
    SET primary_contact_customer_id = v_customer_id,
        updated_at = NOW()
    WHERE id = v_company_id;
  END IF;

  v_result := jsonb_build_object(
    'company_id', v_company_id,
    'customer_id', v_customer_id,
    'is_primary_contact', COALESCE(p_is_primary_contact, TRUE)
  );

  RETURN v_result;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.create_company_with_first_contact_atomic FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_company_with_first_contact_atomic TO authenticated, service_role, postgres;

-- 2. Eliminar RPC set_company_parent_atomic
DROP FUNCTION IF EXISTS public.set_company_parent_atomic(UUID, UUID);

-- 3. Eliminar trigger y columnas de snapshots en company_contracts
DROP TRIGGER IF EXISTS trg_populate_company_contract_snapshots ON public.company_contracts;
DROP FUNCTION IF EXISTS public.populate_company_contract_snapshots();

ALTER TABLE public.company_contracts
  DROP CONSTRAINT IF EXISTS chk_company_contracts_holder_type,
  DROP CONSTRAINT IF EXISTS chk_company_contracts_nit_source;

ALTER TABLE public.company_contracts
  DROP COLUMN IF EXISTS contract_holder_name,
  DROP COLUMN IF EXISTS contract_holder_type,
  DROP COLUMN IF EXISTS signer_full_name,
  DROP COLUMN IF EXISTS signer_document,
  DROP COLUMN IF EXISTS visible_name_snapshot,
  DROP COLUMN IF EXISTS nit_snapshot,
  DROP COLUMN IF EXISTS nit_source_snapshot;

-- 4. Eliminar triggers, índices, constraints y columnas en companies
DROP TRIGGER IF EXISTS trg_enforce_company_hierarchy_integrity ON public.companies;
DROP FUNCTION IF EXISTS public.enforce_company_hierarchy_integrity();
DROP TRIGGER IF EXISTS trg_companies_hierarchy_lock_stmt ON public.companies;
DROP FUNCTION IF EXISTS public.lock_company_hierarchy_statement();

DROP INDEX IF EXISTS public.uq_companies_normalized_nit;
DROP INDEX IF EXISTS public.idx_companies_parent_company_id;

ALTER TABLE public.companies
  DROP CONSTRAINT IF EXISTS chk_companies_no_self_parent,
  DROP CONSTRAINT IF EXISTS chk_companies_legal_entity_type,
  DROP CONSTRAINT IF EXISTS chk_companies_tax_verification_status;

ALTER TABLE public.companies
  DROP COLUMN IF EXISTS parent_company_id,
  DROP COLUMN IF EXISTS legal_entity_type,
  DROP COLUMN IF EXISTS responsible_name,
  DROP COLUMN IF EXISTS legal_representative_name,
  DROP COLUMN IF EXISTS tax_verification_status;

DROP FUNCTION IF EXISTS public.normalize_company_nit(TEXT);
