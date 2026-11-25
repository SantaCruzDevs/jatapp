-- ==============================================================================
-- Migración: 20261027000001_company_destinations_favorite_drivers_and_fare_status.sql
-- Proyecto: MotoJAT / JATapp
-- Entorno: Supabase Cloud Staging (kttrzfwgccsukwkgogox)
-- Etapa: Etapa 1 - Modelo de Datos para Tarifario y Motoqueros Favoritos
--
-- Contenido:
-- 1. Tabla public.company_destinations (Tarifario corporativo origen/destino/tarifa)
-- 2. Tabla public.company_favorite_drivers (Mapeo empresa-chofer favorito)
-- 3. Función auxiliar public.is_driver_eligible_for_favorites (SECURITY DEFINER)
-- 4. Modificación a public.companies (columna favorite_drivers_enabled)
-- 5. Modificación a public.rides (columnas fare_status, fare_confirmed_by, fare_confirmed_at)
-- 6. Políticas RLS con aislamiento estricto por empresa (company_users) y roles MotoJAT
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. TABLA: public.company_destinations
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.company_destinations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    label VARCHAR(150) NOT NULL,
    origin_address TEXT, -- Nullable: si es NULL, hereda la dirección fiscal/principal de la empresa
    destination_address TEXT NOT NULL,
    base_fare NUMERIC(10,2) NOT NULL CONSTRAINT company_destinations_base_fare_check CHECK (base_fare > 0),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Índices de consulta y unicidad de etiqueta por empresa
CREATE INDEX IF NOT EXISTS idx_company_destinations_company_active 
    ON public.company_destinations (company_id, is_active);

CREATE UNIQUE INDEX IF NOT EXISTS uq_company_destinations_company_label 
    ON public.company_destinations (company_id, lower(trim(label)));

-- Trigger de updated_at
DROP TRIGGER IF EXISTS trg_company_destinations_updated_at ON public.company_destinations;
CREATE TRIGGER trg_company_destinations_updated_at
    BEFORE UPDATE ON public.company_destinations
    FOR EACH ROW
    EXECUTE FUNCTION public.update_updated_at_column();

-- Comentarios explicativos
COMMENT ON TABLE public.company_destinations IS 'Catálogo de destinos autorizados y tarifas base por convenio para empresas corporativas.';
COMMENT ON COLUMN public.company_destinations.origin_address IS 'Punto de partida del tramo. Si es NULL, se asume la sede principal registrada en companies.address.';
COMMENT ON COLUMN public.company_destinations.label IS 'Etiqueta identificativa única por empresa para la ruta o servicio.';

-- ------------------------------------------------------------------------------
-- 2. TABLA: public.company_favorite_drivers
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.company_favorite_drivers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    driver_id UUID NOT NULL REFERENCES public.drivers(id) ON DELETE CASCADE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    notes TEXT,
    created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_company_favorite_drivers_company_driver UNIQUE (company_id, driver_id)
);

-- Índices de consulta
CREATE INDEX IF NOT EXISTS idx_company_favorite_drivers_company_active 
    ON public.company_favorite_drivers (company_id, is_active);

CREATE INDEX IF NOT EXISTS idx_company_favorite_drivers_driver 
    ON public.company_favorite_drivers (driver_id);

-- Trigger de updated_at
DROP TRIGGER IF EXISTS trg_company_favorite_drivers_updated_at ON public.company_favorite_drivers;
CREATE TRIGGER trg_company_favorite_drivers_updated_at
    BEFORE UPDATE ON public.company_favorite_drivers
    FOR EACH ROW
    EXECUTE FUNCTION public.update_updated_at_column();

-- Comentarios explicativos
COMMENT ON TABLE public.company_favorite_drivers IS 'Asociación de motoqueros preferidos por empresa corporativa.';
COMMENT ON COLUMN public.company_favorite_drivers.is_active IS 'Indica si la empresa puede solicitar a este motoquero como favorito.';

-- ------------------------------------------------------------------------------
-- 3. FUNCIÓN AUXILIAR: is_driver_eligible_for_favorites (SECURITY DEFINER)
-- Valida que el conductor no esté en estado de baja, permitiendo la evaluación RLS
-- sin exponer la totalidad de la tabla public.drivers a usuarios CLIENT_USER.
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_driver_eligible_for_favorites(p_driver_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.drivers d
        WHERE d.id = p_driver_id
          AND d.status <> 'baja'
    );
$$;

COMMENT ON FUNCTION public.is_driver_eligible_for_favorites(UUID) 
    IS 'Determina si un conductor está habilitado (no dado de baja) para ser visualizado en listas de favoritos.';

-- ------------------------------------------------------------------------------
-- 4. MODIFICACIÓN: public.companies (Switch de favoritos)
-- ------------------------------------------------------------------------------
ALTER TABLE public.companies
    ADD COLUMN IF NOT EXISTS favorite_drivers_enabled BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN public.companies.favorite_drivers_enabled 
    IS 'Habilita la opción de selección de motoquero favorito en la solicitud corporativa de carreras.';

-- ------------------------------------------------------------------------------
-- 5. MODIFICACIÓN: public.rides (Control de tarifa pendiente y cotización)
-- ------------------------------------------------------------------------------
ALTER TABLE public.rides
    ADD COLUMN IF NOT EXISTS fare_status VARCHAR(30) NOT NULL DEFAULT 'confirmed'
        CONSTRAINT rides_fare_status_check CHECK (fare_status IN ('confirmed', 'pending_confirmation')),
    ADD COLUMN IF NOT EXISTS fare_confirmed_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS fare_confirmed_at TIMESTAMPTZ;

-- Índice para acelerar la localización de carreras con tarifa pendiente en Central de Operaciones
CREATE INDEX IF NOT EXISTS idx_rides_fare_status 
    ON public.rides (fare_status) 
    WHERE fare_status = 'pending_confirmation';

COMMENT ON COLUMN public.rides.fare_status 
    IS 'Estado de validación tarifaria: confirmed (tarifa pactada/conocida) o pending_confirmation (pendiente de cotización por Central).';
COMMENT ON COLUMN public.rides.fare_confirmed_by 
    IS 'Usuario interno (Central/Admin) que cotizó o confirmó el importe de la carrera.';
COMMENT ON COLUMN public.rides.fare_confirmed_at 
    IS 'Momento en que el operador confirmó el importe final.';

-- ------------------------------------------------------------------------------
-- 6. PERMISOS Y PRIVILEGIOS DE ACCESO
-- ------------------------------------------------------------------------------
REVOKE ALL ON public.company_destinations FROM anon;
REVOKE ALL ON public.company_favorite_drivers FROM anon;

GRANT ALL ON public.company_destinations TO service_role;
GRANT ALL ON public.company_favorite_drivers TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.company_destinations TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.company_favorite_drivers TO authenticated;

GRANT EXECUTE ON FUNCTION public.is_driver_eligible_for_favorites(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_driver_eligible_for_favorites(UUID) TO service_role;

-- ------------------------------------------------------------------------------
-- 7. POLÍTICAS DE SEGURIDAD A NIVEL DE FILA (RLS)
-- ------------------------------------------------------------------------------

-- Habilitar RLS en ambas tablas
ALTER TABLE public.company_destinations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_favorite_drivers ENABLE ROW LEVEL SECURITY;

-- 7.1. Políticas para public.company_destinations
DROP POLICY IF EXISTS "company_destinations_select_policy" ON public.company_destinations;
CREATE POLICY "company_destinations_select_policy"
ON public.company_destinations
FOR SELECT
TO authenticated
USING (
    -- Personal operativo y administrativo interno
    ((get_user_role())::text = ANY (ARRAY['SUPERADMIN'::varchar, 'ADMIN'::varchar, 'SUPERVISOR'::varchar, 'OPERATOR'::varchar]::text[]))
    OR
    -- Usuarios corporativos: solo destinos activos de sus empresas asignadas
    (
        ((get_user_role())::text = 'CLIENT_USER'::text)
        AND is_active = TRUE
        AND company_id IN (
            SELECT cu.company_id
            FROM public.company_users cu
            WHERE cu.profile_id = auth.uid()
        )
    )
);

DROP POLICY IF EXISTS "company_destinations_insert_policy" ON public.company_destinations;
CREATE POLICY "company_destinations_insert_policy"
ON public.company_destinations
FOR INSERT
TO authenticated
WITH CHECK (
    ((get_user_role())::text = ANY (ARRAY['SUPERADMIN'::varchar, 'ADMIN'::varchar, 'SUPERVISOR'::varchar]::text[]))
);

DROP POLICY IF EXISTS "company_destinations_update_policy" ON public.company_destinations;
CREATE POLICY "company_destinations_update_policy"
ON public.company_destinations
FOR UPDATE
TO authenticated
USING (
    ((get_user_role())::text = ANY (ARRAY['SUPERADMIN'::varchar, 'ADMIN'::varchar, 'SUPERVISOR'::varchar]::text[]))
)
WITH CHECK (
    ((get_user_role())::text = ANY (ARRAY['SUPERADMIN'::varchar, 'ADMIN'::varchar, 'SUPERVISOR'::varchar]::text[]))
);

DROP POLICY IF EXISTS "company_destinations_delete_policy" ON public.company_destinations;
CREATE POLICY "company_destinations_delete_policy"
ON public.company_destinations
FOR DELETE
TO authenticated
USING (
    ((get_user_role())::text = ANY (ARRAY['SUPERADMIN'::varchar, 'ADMIN'::varchar]::text[]))
);


-- 7.2. Políticas para public.company_favorite_drivers
DROP POLICY IF EXISTS "company_favorite_drivers_select_policy" ON public.company_favorite_drivers;
CREATE POLICY "company_favorite_drivers_select_policy"
ON public.company_favorite_drivers
FOR SELECT
TO authenticated
USING (
    -- Personal operativo y administrativo interno
    ((get_user_role())::text = ANY (ARRAY['SUPERADMIN'::varchar, 'ADMIN'::varchar, 'SUPERVISOR'::varchar, 'OPERATOR'::varchar]::text[]))
    OR
    -- Usuarios corporativos: solo favoritos activos de sus empresas y conductores elegibles
    (
        ((get_user_role())::text = 'CLIENT_USER'::text)
        AND is_active = TRUE
        AND company_id IN (
            SELECT cu.company_id
            FROM public.company_users cu
            WHERE cu.profile_id = auth.uid()
        )
        AND public.is_driver_eligible_for_favorites(driver_id)
    )
);

DROP POLICY IF EXISTS "company_favorite_drivers_insert_policy" ON public.company_favorite_drivers;
CREATE POLICY "company_favorite_drivers_insert_policy"
ON public.company_favorite_drivers
FOR INSERT
TO authenticated
WITH CHECK (
    ((get_user_role())::text = ANY (ARRAY['SUPERADMIN'::varchar, 'ADMIN'::varchar, 'SUPERVISOR'::varchar]::text[]))
);

DROP POLICY IF EXISTS "company_favorite_drivers_update_policy" ON public.company_favorite_drivers;
CREATE POLICY "company_favorite_drivers_update_policy"
ON public.company_favorite_drivers
FOR UPDATE
TO authenticated
USING (
    ((get_user_role())::text = ANY (ARRAY['SUPERADMIN'::varchar, 'ADMIN'::varchar, 'SUPERVISOR'::varchar]::text[]))
)
WITH CHECK (
    ((get_user_role())::text = ANY (ARRAY['SUPERADMIN'::varchar, 'ADMIN'::varchar, 'SUPERVISOR'::varchar]::text[]))
);

DROP POLICY IF EXISTS "company_favorite_drivers_delete_policy" ON public.company_favorite_drivers;
CREATE POLICY "company_favorite_drivers_delete_policy"
ON public.company_favorite_drivers
FOR DELETE
TO authenticated
USING (
    ((get_user_role())::text = ANY (ARRAY['SUPERADMIN'::varchar, 'ADMIN'::varchar]::text[]))
);
