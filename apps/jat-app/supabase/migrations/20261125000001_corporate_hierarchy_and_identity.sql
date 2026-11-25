-- ==============================================================================
-- MIGRATION: 20261125000001_corporate_hierarchy_and_identity.sql
-- BLOQUE 1: Jerarquía e identidad empresarial (Matrices, Sucursales, NIT,
--           Tipificación jurídica y Snapshots de titularidad en contratos)
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Función inmutable de normalización de NIT
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.normalize_company_nit(p_nit TEXT)
RETURNS TEXT
LANGUAGE SQL
IMMUTABLE
STRICT
AS $$
  SELECT NULLIF(regexp_replace(upper(trim(p_nit)), '[^A-Z0-9]', '', 'g'), '');
$$;

COMMENT ON FUNCTION public.normalize_company_nit(TEXT) IS
  'Normaliza un NIT corporativo (trim, uppercase, solo alfanuméricos) para unicidad sin falsos negativos por guiones o espacios.';

-- ------------------------------------------------------------------------------
-- 2. Auditoría previa de solo lectura: abortar si existen NIT duplicados normalizados
-- ------------------------------------------------------------------------------
DO $$
DECLARE
  v_dup_count INT;
  v_dup_sample TEXT;
BEGIN
  SELECT COUNT(*), STRING_AGG(norm_nit || ' (' || cnt::TEXT || ')', ', ')
  INTO v_dup_count, v_dup_sample
  FROM (
    SELECT public.normalize_company_nit(nit) AS norm_nit, COUNT(*) AS cnt
    FROM public.companies
    WHERE public.normalize_company_nit(nit) IS NOT NULL
    GROUP BY public.normalize_company_nit(nit)
    HAVING COUNT(*) > 1
  ) t;

  IF v_dup_count > 0 THEN
    RAISE EXCEPTION 'Abortado: se detectaron % grupos de NIT duplicados normalizados (%). Corrija manualmente antes de aplicar el índice único.', v_dup_count, v_dup_sample;
  END IF;
END;
$$;

-- ------------------------------------------------------------------------------
-- 3. Columnas de jerarquía e identidad empresarial en public.companies
--    - Empresas existentes conservan legal_entity_type = 'UNVERIFIED'
--    - NIT permanece opcional (NULL permitido)
--    - Sin branch_code en Bloque 1
-- ------------------------------------------------------------------------------
ALTER TABLE public.companies
  ADD COLUMN IF NOT EXISTS parent_company_id UUID NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS legal_entity_type TEXT NOT NULL DEFAULT 'UNVERIFIED',
  ADD COLUMN IF NOT EXISTS responsible_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS legal_representative_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS tax_verification_status TEXT NOT NULL DEFAULT 'UNVERIFIED';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_companies_no_self_parent' AND conrelid = 'public.companies'::regclass
  ) THEN
    ALTER TABLE public.companies
      ADD CONSTRAINT chk_companies_no_self_parent
      CHECK (parent_company_id IS NULL OR parent_company_id <> id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_companies_legal_entity_type' AND conrelid = 'public.companies'::regclass
  ) THEN
    ALTER TABLE public.companies
      ADD CONSTRAINT chk_companies_legal_entity_type
      CHECK (legal_entity_type IN ('UNVERIFIED', 'JURIDICA', 'NATURAL'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_companies_tax_verification_status' AND conrelid = 'public.companies'::regclass
  ) THEN
    ALTER TABLE public.companies
      ADD CONSTRAINT chk_companies_tax_verification_status
      CHECK (tax_verification_status IN ('UNVERIFIED', 'PENDING', 'VERIFIED'));
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_companies_parent_company_id
  ON public.companies (parent_company_id)
  WHERE parent_company_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_companies_normalized_nit
  ON public.companies (public.normalize_company_nit(nit))
  WHERE public.normalize_company_nit(nit) IS NOT NULL;

COMMENT ON COLUMN public.companies.parent_company_id IS 'Empresa matriz si este registro es sucursal (máximo 2 niveles). NULL indica empresa matriz/independiente.';
COMMENT ON COLUMN public.companies.legal_entity_type IS 'Tipificación jurídica: UNVERIFIED (default), JURIDICA o NATURAL.';
COMMENT ON COLUMN public.companies.responsible_name IS 'Persona responsable comercial/operativa (útil en emprendimientos sin NIT o persona natural).';
COMMENT ON COLUMN public.companies.legal_representative_name IS 'Representante legal registrado para persona jurídica.';
COMMENT ON COLUMN public.companies.tax_verification_status IS 'Estado de verificación tributaria: UNVERIFIED, PENDING o VERIFIED.';

-- ------------------------------------------------------------------------------
-- 4. Triggers de integridad jerárquica (máximo 2 niveles, sin ciclos, con bloqueo)
--    4a. Trigger BEFORE STATEMENT: adquiere pg_advisory_xact_lock(2026112501)
--        antes de escanear o bloquear cualquier tupla en INSERT o UPDATE OF parent_company_id
--        (incluyendo multi-row, EvalPlanQual y parent_company_id = NULL).
--    4b. Trigger BEFORE EACH ROW: valida reglas y bloquea en ORDER BY id FOR UPDATE.
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.lock_company_hierarchy_statement()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(2026112501);
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.lock_company_hierarchy_statement() FROM PUBLIC, anon;

DROP TRIGGER IF EXISTS trg_companies_hierarchy_lock_stmt ON public.companies;
CREATE TRIGGER trg_companies_hierarchy_lock_stmt
  BEFORE INSERT OR UPDATE OF parent_company_id ON public.companies
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.lock_company_hierarchy_statement();

CREATE OR REPLACE FUNCTION public.enforce_company_hierarchy_integrity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_parent_parent_id UUID;
  v_has_children BOOLEAN;
BEGIN
  IF NEW.parent_company_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.parent_company_id = NEW.id THEN
    RAISE EXCEPTION 'Una empresa no puede ser su propia matriz.'
      USING ERRCODE = '22023';
  END IF;

  -- Serialización transaccional exclusiva para mutaciones de jerarquía:
  -- evita deadlocks por locks implícitos previos en UPDATE directo / EvalPlanQual
  -- sin bloquear operaciones normales sobre companies (teléfono, dirección, rides, etc.)
  PERFORM pg_advisory_xact_lock(2026112501);

  -- Bloqueo global único y determinístico por UUID
  IF TG_OP = 'UPDATE' THEN
    PERFORM id FROM public.companies
    WHERE id = NEW.id
       OR (NEW.parent_company_id IS NOT NULL AND id = NEW.parent_company_id)
       OR parent_company_id = NEW.id
    ORDER BY id
    FOR UPDATE;
  ELSE
    PERFORM id FROM public.companies
    WHERE id = NEW.parent_company_id
    FOR UPDATE;
  END IF;

  SELECT parent_company_id INTO v_parent_parent_id
  FROM public.companies
  WHERE id = NEW.parent_company_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'La empresa matriz especificada no existe.'
      USING ERRCODE = '23503';
  END IF;

  IF v_parent_parent_id IS NOT NULL THEN
    RAISE EXCEPTION 'La jerarquía corporativa permite máximo 2 niveles (Matriz -> Sucursal). Una sucursal no puede tener sub-sucursales.'
      USING ERRCODE = '22023';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    SELECT EXISTS (
      SELECT 1 FROM public.companies WHERE parent_company_id = NEW.id
    ) INTO v_has_children;

    IF v_has_children THEN
      RAISE EXCEPTION 'Esta empresa ya tiene sucursales asociadas y no puede convertirse en sucursal mediante parent_company_id.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_company_hierarchy_integrity ON public.companies;
CREATE TRIGGER trg_enforce_company_hierarchy_integrity
  BEFORE INSERT OR UPDATE OF parent_company_id ON public.companies
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_company_hierarchy_integrity();

-- ------------------------------------------------------------------------------
-- 5. Snapshots de titularidad e identificación en public.company_contracts
--    - Contratos históricos permanecen intactos (columnas NULL)
--    - Contratos nuevos se completan automáticamente vía trigger BEFORE INSERT
--      si el llamador omite los snapshots, manteniendo compatibilidad total
-- ------------------------------------------------------------------------------
ALTER TABLE public.company_contracts
  ADD COLUMN IF NOT EXISTS contract_holder_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS contract_holder_type TEXT NULL,
  ADD COLUMN IF NOT EXISTS signer_full_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS signer_document TEXT NULL,
  ADD COLUMN IF NOT EXISTS visible_name_snapshot TEXT NULL,
  ADD COLUMN IF NOT EXISTS nit_snapshot TEXT NULL,
  ADD COLUMN IF NOT EXISTS nit_source_snapshot TEXT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_company_contracts_holder_type' AND conrelid = 'public.company_contracts'::regclass
  ) THEN
    ALTER TABLE public.company_contracts
      ADD CONSTRAINT chk_company_contracts_holder_type
      CHECK (contract_holder_type IS NULL OR contract_holder_type IN ('MATRIX', 'BRANCH', 'INDEPENDENT'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_company_contracts_nit_source' AND conrelid = 'public.company_contracts'::regclass
  ) THEN
    ALTER TABLE public.company_contracts
      ADD CONSTRAINT chk_company_contracts_nit_source
      CHECK (nit_source_snapshot IS NULL OR nit_source_snapshot IN ('OWN', 'INHERITED', 'NONE'));
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.populate_company_contract_snapshots()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_company RECORD;
  v_parent_nit TEXT;
  v_has_branches BOOLEAN;
  v_own_nit TEXT;
  v_explicit_nit TEXT;
  v_explicit_holder TEXT;
  v_computed_nit_source TEXT;
BEGIN
  SELECT
    business_name,
    trade_name,
    nit,
    parent_company_id,
    responsible_name,
    legal_representative_name
  INTO v_company
  FROM public.companies
  WHERE id = NEW.company_id;

  IF FOUND THEN
    SELECT EXISTS (
      SELECT 1 FROM public.companies c WHERE c.parent_company_id = NEW.company_id
    ) INTO v_has_branches;

    IF v_company.parent_company_id IS NOT NULL THEN
      SELECT NULLIF(TRIM(nit), '') INTO v_parent_nit
      FROM public.companies
      WHERE id = v_company.parent_company_id;
    ELSE
      v_parent_nit := NULL;
    END IF;

    NEW.contract_holder_name := COALESCE(
      NULLIF(TRIM(NEW.contract_holder_name), ''),
      v_company.business_name
    );

    -- Coherencia estricta de contract_holder_type (jerarquía vs titularidad contractual):
    v_explicit_holder := NULLIF(TRIM(NEW.contract_holder_type), '');
    IF v_explicit_holder IS NOT NULL THEN
      IF v_company.parent_company_id IS NOT NULL AND v_explicit_holder <> 'BRANCH' THEN
        RAISE EXCEPTION 'Contradicción estructural: una sucursal (parent_company_id IS NOT NULL) no puede clasificarse como %.', v_explicit_holder
          USING ERRCODE = '22023';
      END IF;
      IF v_company.parent_company_id IS NULL AND v_explicit_holder = 'BRANCH' THEN
        RAISE EXCEPTION 'Contradicción estructural: una empresa sin matriz no puede clasificarse como BRANCH.'
          USING ERRCODE = '22023';
      END IF;
      IF v_has_branches AND v_explicit_holder <> 'MATRIX' THEN
        RAISE EXCEPTION 'Contradicción estructural: una empresa con sucursales activas no puede clasificarse como %.', v_explicit_holder
          USING ERRCODE = '22023';
      END IF;
      NEW.contract_holder_type := v_explicit_holder;
    ELSIF v_company.parent_company_id IS NOT NULL THEN
      NEW.contract_holder_type := 'BRANCH';
    ELSIF v_has_branches THEN
      NEW.contract_holder_type := 'MATRIX';
    ELSE
      -- Empresa sin matriz ni sucursales sin clasificación explícita: no se inventa MATRIX
      NEW.contract_holder_type := NULL;
    END IF;

    NEW.visible_name_snapshot := COALESCE(
      NULLIF(TRIM(NEW.visible_name_snapshot), ''),
      NULLIF(TRIM(v_company.trade_name), ''),
      v_company.business_name
    );

    -- Integridad estricta de nit_snapshot y nit_source_snapshot:
    -- El origen SIEMPRE se deriva de public.companies; nunca se confía en un origen declarado libremente.
    v_own_nit := NULLIF(TRIM(v_company.nit), '');
    v_explicit_nit := NULLIF(TRIM(NEW.nit_snapshot), '');

    IF v_explicit_nit IS NOT NULL THEN
      IF v_own_nit IS NOT NULL AND public.normalize_company_nit(v_explicit_nit) = public.normalize_company_nit(v_own_nit) THEN
        v_computed_nit_source := 'OWN';
      ELSIF v_parent_nit IS NOT NULL AND public.normalize_company_nit(v_explicit_nit) = public.normalize_company_nit(v_parent_nit) THEN
        v_computed_nit_source := 'INHERITED';
      ELSE
        RAISE EXCEPTION 'El nit_snapshot proporcionado no coincide con el NIT propio de la empresa ni con el NIT heredable de su matriz.'
          USING ERRCODE = '22023';
      END IF;
      NEW.nit_snapshot := v_explicit_nit;
    ELSIF v_own_nit IS NOT NULL THEN
      NEW.nit_snapshot := v_own_nit;
      v_computed_nit_source := 'OWN';
    ELSIF v_parent_nit IS NOT NULL THEN
      NEW.nit_snapshot := v_parent_nit;
      v_computed_nit_source := 'INHERITED';
    ELSE
      NEW.nit_snapshot := NULL;
      v_computed_nit_source := 'NONE';
    END IF;

    IF NULLIF(TRIM(NEW.nit_source_snapshot), '') IS NOT NULL
       AND TRIM(NEW.nit_source_snapshot) <> v_computed_nit_source THEN
      RAISE EXCEPTION 'Contradicción de integridad: nit_source_snapshot declarado (%) no coincide con el origen real (%).', TRIM(NEW.nit_source_snapshot), v_computed_nit_source
        USING ERRCODE = '22023';
    END IF;
    NEW.nit_source_snapshot := v_computed_nit_source;

    NEW.signer_full_name := COALESCE(
      NULLIF(TRIM(NEW.signer_full_name), ''),
      NULLIF(TRIM(v_company.legal_representative_name), ''),
      NULLIF(TRIM(v_company.responsible_name), '')
    );
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_populate_company_contract_snapshots ON public.company_contracts;
CREATE TRIGGER trg_populate_company_contract_snapshots
  BEFORE INSERT ON public.company_contracts
  FOR EACH ROW
  EXECUTE FUNCTION public.populate_company_contract_snapshots();

-- ------------------------------------------------------------------------------
-- 6. RPC: set_company_parent_atomic
--    Control de autorización staff + bloqueo determinístico por UUID
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_company_parent_atomic(
  p_company_id UUID,
  p_parent_company_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id UUID;
  v_user_role VARCHAR(50);
  v_target RECORD;
  v_parent RECORD;
  v_has_children BOOLEAN;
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
       OR NOT public.has_permission('clients.company.edit') THEN
      RAISE EXCEPTION 'Acceso denegado: No tiene autorización para modificar la jerarquía empresarial.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF p_company_id IS NULL THEN
    RAISE EXCEPTION 'El identificador de empresa es obligatorio.';
  END IF;

  IF p_parent_company_id IS NOT NULL AND p_parent_company_id = p_company_id THEN
    RAISE EXCEPTION 'Una empresa no puede ser su propia matriz.'
      USING ERRCODE = '22023';
  END IF;

  -- Serialización transaccional global de jerarquía previa a cualquier FOR UPDATE
  PERFORM pg_advisory_xact_lock(2026112501);

  -- Bloqueo global único y determinístico en orden de UUID
  -- (incluye objetivo, matriz destino e hijos directos en una sola consulta)
  PERFORM id FROM public.companies
  WHERE id = p_company_id
     OR (p_parent_company_id IS NOT NULL AND id = p_parent_company_id)
     OR parent_company_id = p_company_id
  ORDER BY id
  FOR UPDATE;

  SELECT id, parent_company_id INTO v_target
  FROM public.companies
  WHERE id = p_company_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'La empresa indicada no existe.'
      USING ERRCODE = 'P0002';
  END IF;

  IF p_parent_company_id IS NOT NULL THEN
    SELECT id, parent_company_id INTO v_parent
    FROM public.companies
    WHERE id = p_parent_company_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'La empresa matriz especificada no existe.'
        USING ERRCODE = '23503';
    END IF;

    IF v_parent.parent_company_id IS NOT NULL THEN
      RAISE EXCEPTION 'La empresa matriz seleccionada es a su vez una sucursal (máximo 2 niveles).'
        USING ERRCODE = '22023';
    END IF;

    SELECT EXISTS (
      SELECT 1 FROM public.companies WHERE parent_company_id = p_company_id
    ) INTO v_has_children;

    IF v_has_children THEN
      RAISE EXCEPTION 'No se puede asignar matriz a una empresa que ya tiene sucursales.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  UPDATE public.companies
  SET parent_company_id = p_parent_company_id,
      updated_at = NOW()
  WHERE id = p_company_id;

  RETURN jsonb_build_object(
    'company_id', p_company_id,
    'parent_company_id', p_parent_company_id,
    'hierarchy_role', CASE WHEN p_parent_company_id IS NULL THEN 'MATRIX' ELSE 'BRANCH' END
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.set_company_parent_atomic(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_company_parent_atomic(UUID, UUID) TO authenticated, service_role, postgres;

-- ------------------------------------------------------------------------------
-- 7. Actualización compatible hacia atrás de create_company_with_first_contact_atomic
-- ------------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.create_company_with_first_contact_atomic(
  TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN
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
  p_is_active BOOLEAN DEFAULT TRUE,
  p_parent_company_id UUID DEFAULT NULL,
  p_legal_entity_type TEXT DEFAULT 'UNVERIFIED',
  p_responsible_name TEXT DEFAULT NULL,
  p_legal_representative_name TEXT DEFAULT NULL,
  p_tax_verification_status TEXT DEFAULT 'UNVERIFIED'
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
  v_legal_entity_type TEXT;
  v_tax_verification_status TEXT;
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

  v_legal_entity_type := COALESCE(NULLIF(TRIM(p_legal_entity_type), ''), 'UNVERIFIED');
  IF v_legal_entity_type NOT IN ('UNVERIFIED', 'JURIDICA', 'NATURAL') THEN
    RAISE EXCEPTION 'Tipo de entidad jurídica inválido: %', v_legal_entity_type;
  END IF;

  v_tax_verification_status := COALESCE(NULLIF(TRIM(p_tax_verification_status), ''), 'UNVERIFIED');
  IF v_tax_verification_status NOT IN ('UNVERIFIED', 'PENDING', 'VERIFIED') THEN
    RAISE EXCEPTION 'Estado de verificación tributaria inválido: %', v_tax_verification_status;
  END IF;

  INSERT INTO public.companies (
    business_name,
    trade_name,
    nit,
    phone,
    email,
    address,
    status,
    parent_company_id,
    legal_entity_type,
    responsible_name,
    legal_representative_name,
    tax_verification_status
  )
  VALUES (
    TRIM(p_business_name),
    NULLIF(TRIM(p_trade_name), ''),
    NULLIF(TRIM(p_nit), ''),
    NULLIF(TRIM(p_company_phone), ''),
    NULLIF(TRIM(p_company_email), ''),
    NULLIF(TRIM(p_company_address), ''),
    'active',
    p_parent_company_id,
    v_legal_entity_type,
    NULLIF(TRIM(p_responsible_name), ''),
    NULLIF(TRIM(p_legal_representative_name), ''),
    v_tax_verification_status
  )
  RETURNING id INTO v_company_id;

  INSERT INTO public.customers (
    full_name,
    phone,
    email,
    company_id,
    area,
    position,
    ci,
    address,
    is_active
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
    'is_primary_contact', COALESCE(p_is_primary_contact, TRUE),
    'parent_company_id', p_parent_company_id
  );

  RETURN v_result;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.create_company_with_first_contact_atomic(
  TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, UUID, TEXT, TEXT, TEXT, TEXT
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_company_with_first_contact_atomic(
  TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, UUID, TEXT, TEXT, TEXT, TEXT
) TO authenticated, service_role, postgres;
