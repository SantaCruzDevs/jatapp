-- ==============================================================================
-- MIGRATION: 20261120000001_clients_granular_permissions.sql
-- PURPOSE:
--   Permisos granulares por sección del módulo Clientes para OPERATOR y SUPERVISOR.
--   - Switch maestro: clients.edit
--   - Subpermisos:
--       * clients.company.edit (OPERATOR, SUPERVISOR)
--       * clients.applicants.edit (OPERATOR, SUPERVISOR)
--       * clients.contracts.edit (SOLO SUPERVISOR)
--       * clients.tariffs.edit (SOLO SUPERVISOR)
--       * clients.favorite_drivers.edit (OPERATOR, SUPERVISOR)
--   - Endurece trigger ADM-01, RLS de tablas + Storage y RPCs SECURITY DEFINER.
--   - Preserva flujo legítimo de CLIENT_USER en customers sin permitir bypass a personal.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Actualizar trigger de validación ADM-01 en public.user_permissions
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.validate_user_permission_assignment()
RETURNS TRIGGER AS $$
DECLARE
    v_target_role VARCHAR;
    v_is_system_config BOOLEAN;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        v_is_system_config := (NEW.permission_key LIKE '%\_CFG:%' OR OLD.permission_key LIKE '%\_CFG:%');
    ELSE
        v_is_system_config := (NEW.permission_key LIKE '%\_CFG:%');
    END IF;

    IF v_is_system_config THEN
        IF COALESCE(auth.jwt() ->> 'role', '') = 'service_role'
           OR (auth.jwt() IS NULL AND session_user IN ('postgres', 'service_role')) THEN
            RETURN NEW;
        ELSE
            RAISE EXCEPTION 'Permiso denegado: No se permite registrar ni modificar claves de configuración global del sistema como permisos de usuario.'
                USING ERRCODE = '42501';
        END IF;
    END IF;

    SELECT role INTO v_target_role
    FROM public.profiles
    WHERE id = NEW.profile_id;

    IF v_target_role IS NULL THEN
        RAISE EXCEPTION 'Usuario destino inexistente en public.profiles.'
            USING ERRCODE = '23503';
    END IF;

    IF v_target_role = 'SUPERADMIN' THEN
        RAISE EXCEPTION 'Permiso denegado: El usuario Soporte (SUPERADMIN) posee privilegios totales inmutables y no admite asignación de permisos granulares.'
            USING ERRCODE = '42501';
    END IF;

    IF v_target_role IN ('DRIVER', 'CLIENT_USER') THEN
        RAISE EXCEPTION 'Permiso denegado: Los roles % no admiten permisos granulares por arquitectura de aislamiento de datos.', v_target_role
            USING ERRCODE = '42501';
    END IF;

    -- Whitelist oficial del catálogo
    IF NEW.permission_key NOT IN (
        'financial_balances.view',
        'tickets.cancel',
        'rides.reassign',
        'clients.edit',
        'clients.company.edit',
        'clients.applicants.edit',
        'clients.contracts.edit',
        'clients.tariffs.edit',
        'clients.favorite_drivers.edit'
    ) THEN
        RAISE EXCEPTION 'Clave de permiso no válida: %. Solo se admiten claves del catálogo oficial.', NEW.permission_key
            USING ERRCODE = '22023';
    END IF;

    -- Compatibilidad estricta por rol
    IF v_target_role = 'OPERATOR' AND NEW.permission_key IN (
        'financial_balances.view',
        'clients.contracts.edit',
        'clients.tariffs.edit'
    ) THEN
        RAISE EXCEPTION 'Incompatibilidad de rol: El permiso % solo es aplicable a SUPERVISOR.', NEW.permission_key
            USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- ------------------------------------------------------------------------------
-- 2. Políticas RLS de public.companies (INSERT / UPDATE)
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS companies_insert_policy ON public.companies;
CREATE POLICY companies_insert_policy ON public.companies
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.get_user_role() IN ('SUPERADMIN', 'ADMIN')
    OR (
      public.get_user_role() IN ('SUPERVISOR', 'OPERATOR')
      AND public.has_permission('clients.edit')
      AND public.has_permission('clients.company.edit')
    )
  );

DROP POLICY IF EXISTS companies_update_policy ON public.companies;
CREATE POLICY companies_update_policy ON public.companies
  FOR UPDATE
  TO authenticated
  USING (
    public.get_user_role() IN ('SUPERADMIN', 'ADMIN')
    OR (
      public.get_user_role() IN ('SUPERVISOR', 'OPERATOR')
      AND public.has_permission('clients.edit')
      AND public.has_permission('clients.company.edit')
    )
  )
  WITH CHECK (
    public.get_user_role() IN ('SUPERADMIN', 'ADMIN')
    OR (
      public.get_user_role() IN ('SUPERVISOR', 'OPERATOR')
      AND public.has_permission('clients.edit')
      AND public.has_permission('clients.company.edit')
    )
  );

-- ------------------------------------------------------------------------------
-- 3. Políticas RLS de public.customers (INSERT / UPDATE)
--    Preserva auto-registro y edición propia solo para CLIENT_USER (sin bypass de staff)
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS customers_insert_policy ON public.customers;
CREATE POLICY customers_insert_policy ON public.customers
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.get_user_role() IN ('SUPERADMIN', 'ADMIN')
    OR (
      public.get_user_role() IN ('SUPERVISOR', 'OPERATOR')
      AND public.has_permission('clients.edit')
      AND public.has_permission('clients.applicants.edit')
    )
    OR (
      public.get_user_role() = 'CLIENT_USER'
      AND user_id = auth.uid()
      AND company_id IS NULL
    )
  );

DROP POLICY IF EXISTS customers_update_policy ON public.customers;
CREATE POLICY customers_update_policy ON public.customers
  FOR UPDATE
  TO authenticated
  USING (
    public.get_user_role() IN ('SUPERADMIN', 'ADMIN')
    OR (
      public.get_user_role() IN ('SUPERVISOR', 'OPERATOR')
      AND public.has_permission('clients.edit')
      AND public.has_permission('clients.applicants.edit')
    )
    OR (
      public.get_user_role() = 'CLIENT_USER'
      AND user_id = auth.uid()
    )
  )
  WITH CHECK (
    public.get_user_role() IN ('SUPERADMIN', 'ADMIN')
    OR (
      public.get_user_role() IN ('SUPERVISOR', 'OPERATOR')
      AND public.has_permission('clients.edit')
      AND public.has_permission('clients.applicants.edit')
    )
    OR (
      public.get_user_role() = 'CLIENT_USER'
      AND user_id = auth.uid()
    )
  );

-- ------------------------------------------------------------------------------
-- 4. Políticas RLS de public.company_contracts + Storage (INSERT / UPDATE / DELETE)
--    OPERATOR explícitamente excluido
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS company_contracts_insert_policy ON public.company_contracts;
CREATE POLICY company_contracts_insert_policy ON public.company_contracts
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.get_user_role() IN ('SUPERADMIN', 'ADMIN')
    OR (
      public.get_user_role() = 'SUPERVISOR'
      AND public.has_permission('clients.edit')
      AND public.has_permission('clients.contracts.edit')
    )
  );

DROP POLICY IF EXISTS company_contracts_update_policy ON public.company_contracts;
CREATE POLICY company_contracts_update_policy ON public.company_contracts
  FOR UPDATE
  TO authenticated
  USING (
    public.get_user_role() IN ('SUPERADMIN', 'ADMIN')
    OR (
      public.get_user_role() = 'SUPERVISOR'
      AND public.has_permission('clients.edit')
      AND public.has_permission('clients.contracts.edit')
    )
  )
  WITH CHECK (
    public.get_user_role() IN ('SUPERADMIN', 'ADMIN')
    OR (
      public.get_user_role() = 'SUPERVISOR'
      AND public.has_permission('clients.edit')
      AND public.has_permission('clients.contracts.edit')
    )
  );

DROP POLICY IF EXISTS "Internal roles can upload contract PDFs" ON storage.objects;
CREATE POLICY "Internal roles can upload contract PDFs" ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'company-contracts'
    AND (
      public.get_user_role() IN ('SUPERADMIN', 'ADMIN')
      OR (
        public.get_user_role() = 'SUPERVISOR'
        AND public.has_permission('clients.edit')
        AND public.has_permission('clients.contracts.edit')
      )
    )
  );

DROP POLICY IF EXISTS "Internal roles can update contract PDFs" ON storage.objects;
CREATE POLICY "Internal roles can update contract PDFs" ON storage.objects
  FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'company-contracts'
    AND (
      public.get_user_role() IN ('SUPERADMIN', 'ADMIN')
      OR (
        public.get_user_role() = 'SUPERVISOR'
        AND public.has_permission('clients.edit')
        AND public.has_permission('clients.contracts.edit')
      )
    )
  )
  WITH CHECK (
    bucket_id = 'company-contracts'
    AND (
      public.get_user_role() IN ('SUPERADMIN', 'ADMIN')
      OR (
        public.get_user_role() = 'SUPERVISOR'
        AND public.has_permission('clients.edit')
        AND public.has_permission('clients.contracts.edit')
      )
    )
  );

DROP POLICY IF EXISTS "Internal roles can delete contract PDFs" ON storage.objects;
CREATE POLICY "Internal roles can delete contract PDFs" ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'company-contracts'
    AND (
      public.get_user_role() IN ('SUPERADMIN', 'ADMIN')
      OR (
        public.get_user_role() = 'SUPERVISOR'
        AND public.has_permission('clients.edit')
        AND public.has_permission('clients.contracts.edit')
      )
    )
  );

-- ------------------------------------------------------------------------------
-- 5. Políticas RLS de public.company_destinations (INSERT / UPDATE)
--    OPERATOR explícitamente excluido
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS "company_destinations_insert_policy" ON public.company_destinations;
CREATE POLICY "company_destinations_insert_policy"
  ON public.company_destinations
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.get_user_role() IN ('SUPERADMIN', 'ADMIN')
    OR (
      public.get_user_role() = 'SUPERVISOR'
      AND public.has_permission('clients.edit')
      AND public.has_permission('clients.tariffs.edit')
    )
  );

DROP POLICY IF EXISTS "company_destinations_update_policy" ON public.company_destinations;
CREATE POLICY "company_destinations_update_policy"
  ON public.company_destinations
  FOR UPDATE
  TO authenticated
  USING (
    public.get_user_role() IN ('SUPERADMIN', 'ADMIN')
    OR (
      public.get_user_role() = 'SUPERVISOR'
      AND public.has_permission('clients.edit')
      AND public.has_permission('clients.tariffs.edit')
    )
  )
  WITH CHECK (
    public.get_user_role() IN ('SUPERADMIN', 'ADMIN')
    OR (
      public.get_user_role() = 'SUPERVISOR'
      AND public.has_permission('clients.edit')
      AND public.has_permission('clients.tariffs.edit')
    )
  );

-- ------------------------------------------------------------------------------
-- 6. Políticas RLS de public.company_favorite_drivers (INSERT / UPDATE)
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS "company_favorite_drivers_insert_policy" ON public.company_favorite_drivers;
CREATE POLICY "company_favorite_drivers_insert_policy"
  ON public.company_favorite_drivers
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.get_user_role() IN ('SUPERADMIN', 'ADMIN')
    OR (
      public.get_user_role() IN ('SUPERVISOR', 'OPERATOR')
      AND public.has_permission('clients.edit')
      AND public.has_permission('clients.favorite_drivers.edit')
    )
  );

DROP POLICY IF EXISTS "company_favorite_drivers_update_policy" ON public.company_favorite_drivers;
CREATE POLICY "company_favorite_drivers_update_policy"
  ON public.company_favorite_drivers
  FOR UPDATE
  TO authenticated
  USING (
    public.get_user_role() IN ('SUPERADMIN', 'ADMIN')
    OR (
      public.get_user_role() IN ('SUPERVISOR', 'OPERATOR')
      AND public.has_permission('clients.edit')
      AND public.has_permission('clients.favorite_drivers.edit')
    )
  )
  WITH CHECK (
    public.get_user_role() IN ('SUPERADMIN', 'ADMIN')
    OR (
      public.get_user_role() IN ('SUPERVISOR', 'OPERATOR')
      AND public.has_permission('clients.edit')
      AND public.has_permission('clients.favorite_drivers.edit')
    )
  );

-- ------------------------------------------------------------------------------
-- 7. RPC atómica: create_company_with_first_contact_atomic
--    Exige clients.edit + clients.company.edit + clients.applicants.edit
-- ------------------------------------------------------------------------------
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
    business_name,
    trade_name,
    nit,
    phone,
    email,
    address,
    status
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
    'is_primary_contact', COALESCE(p_is_primary_contact, TRUE)
  );

  RETURN v_result;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.create_company_with_first_contact_atomic FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_company_with_first_contact_atomic TO authenticated, service_role, postgres;

-- ------------------------------------------------------------------------------
-- 8. RPC dedicada: set_company_favorite_drivers_enabled
--    Actualiza exclusivamente favorite_drivers_enabled y updated_at en companies
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_company_favorite_drivers_enabled(
  p_company_id UUID,
  p_enabled BOOLEAN
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id UUID;
  v_user_role VARCHAR(50);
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
       OR NOT public.has_permission('clients.favorite_drivers.edit') THEN
      RAISE EXCEPTION 'Acceso denegado: No tiene permiso para configurar Motoqueros Favoritos.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  UPDATE public.companies
  SET favorite_drivers_enabled = COALESCE(p_enabled, FALSE),
      updated_at = NOW()
  WHERE id = p_company_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Empresa no encontrada.'
      USING ERRCODE = 'P0002';
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.set_company_favorite_drivers_enabled(UUID, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_company_favorite_drivers_enabled(UUID, BOOLEAN) TO authenticated, service_role, postgres;

-- ------------------------------------------------------------------------------
-- 9. RPC dedicada: set_company_primary_contact
--    Actualiza exclusivamente primary_contact_customer_id y updated_at en companies
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_company_primary_contact(
  p_company_id UUID,
  p_customer_id UUID DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id UUID;
  v_user_role VARCHAR(50);
  v_cust_company_id UUID;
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
       OR (
         NOT public.has_permission('clients.company.edit')
         AND NOT public.has_permission('clients.applicants.edit')
       ) THEN
      RAISE EXCEPTION 'Acceso denegado: No tiene permiso para asignar el contacto principal.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF p_customer_id IS NOT NULL THEN
    SELECT company_id INTO v_cust_company_id
    FROM public.customers
    WHERE id = p_customer_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'El cliente especificado como contacto principal no existe.'
        USING ERRCODE = 'P0002';
    END IF;

    IF v_cust_company_id IS DISTINCT FROM p_company_id THEN
      RAISE EXCEPTION 'Aislamiento multitenant: El contacto principal debe ser un solicitante de la misma empresa.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  UPDATE public.companies
  SET primary_contact_customer_id = p_customer_id,
      updated_at = NOW()
  WHERE id = p_company_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Empresa no encontrada.'
      USING ERRCODE = 'P0002';
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.set_company_primary_contact(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_company_primary_contact(UUID, UUID) TO authenticated, service_role, postgres;

NOTIFY pgrst, 'reload schema';
