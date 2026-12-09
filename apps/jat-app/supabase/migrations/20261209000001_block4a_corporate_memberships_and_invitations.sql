-- ==============================================================================
-- MIGRATION: 20261209000001_block4a_corporate_memberships_and_invitations.sql
-- BLOCK 4A-1: Esquema Relacional Corporativo, Historial por Ciclo, Invitaciones y Snapshots
--   - Basado en BLOCK4A_ARCHITECTURE_DESIGN.md v3 (D-018, D-036, D-037, D-039, D-049, D-050)
--   - NO ejecuta backfill ni modifica datos existentes de usuarios o carreras.
--   - Preserva IDs, FKs existentes (fk_companies_primary_contact, rides.customer_id)
--     y protocolo de bloqueo pg_advisory_xact_lock(2026112501).
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Extensión de public.company_users (compatible con filas previas sin backfill)
--    - is_active nace NULL para no convertir automáticamente membresías históricas.
--    - uq_company_users_one_active_per_profile queda diferido hasta ejecutar
--      diagnóstico de profile_id duplicados y reconciliación controlada posterior.
-- ------------------------------------------------------------------------------
ALTER TABLE public.company_users
    ADD COLUMN IF NOT EXISTS root_company_id UUID NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
    ADD COLUMN IF NOT EXISTS corporate_role TEXT NULL,
    ADD COLUMN IF NOT EXISTS customer_id UUID NULL REFERENCES public.customers(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS is_active BOOLEAN NULL,
    ADD COLUMN IF NOT EXISTS deactivated_at TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS deactivated_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS reactivated_at TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS reactivated_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_company_users_corporate_role') THEN
        ALTER TABLE public.company_users
            ADD CONSTRAINT chk_company_users_corporate_role
            CHECK (corporate_role IS NULL OR corporate_role IN ('PRIMARY_ADMIN', 'REQUESTER', 'LEGACY_SHARED'));
    END IF;
END $$;

-- Índice previsto tras reconciliación de is_active (NO creado aún en BLOCK 4A-1):
-- CREATE UNIQUE INDEX uq_company_users_one_active_per_profile
--     ON public.company_users (profile_id) WHERE is_active = TRUE;

CREATE UNIQUE INDEX IF NOT EXISTS uq_company_users_one_primary_admin_per_root
    ON public.company_users (root_company_id)
    WHERE corporate_role = 'PRIMARY_ADMIN' AND is_active = TRUE AND root_company_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_company_users_root_company_id
    ON public.company_users (root_company_id)
    WHERE root_company_id IS NOT NULL;

-- ------------------------------------------------------------------------------
-- 2. Tabla public.company_user_branches (D-050: historial por ciclo + estado único)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.company_user_branches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_user_id UUID NOT NULL REFERENCES public.company_users(id) ON DELETE RESTRICT,
    branch_company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
    status TEXT NOT NULL DEFAULT 'ACTIVE',
    granted_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
    granted_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    revoked_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
    revoked_at TIMESTAMPTZ NULL,
    revocation_reason TEXT NULL,
    CONSTRAINT chk_cub_status CHECK (status IN ('ACTIVE', 'REVOKED')),
    CONSTRAINT chk_cub_cycle_state CHECK (
        (status = 'ACTIVE' AND revoked_at IS NULL AND revoked_by IS NULL)
        OR (status = 'REVOKED' AND revoked_at IS NOT NULL)
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_company_user_branches_active
    ON public.company_user_branches (company_user_id, branch_company_id)
    WHERE status = 'ACTIVE';

CREATE INDEX IF NOT EXISTS idx_company_user_branches_history
    ON public.company_user_branches (company_user_id, branch_company_id, granted_at DESC);

ALTER TABLE public.company_user_branches ENABLE ROW LEVEL SECURITY;

-- Trigger 2a: Integridad matriz-sucursal bajo pg_advisory_xact_lock(2026112501)
CREATE OR REPLACE FUNCTION public.enforce_company_user_branch_hierarchy()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_root_company_id UUID;
    v_cu_active BOOLEAN;
    v_branch_parent_id UUID;
    v_branch_status TEXT;
BEGIN
    PERFORM pg_advisory_xact_lock(2026112501);

    SELECT cu.root_company_id, cu.is_active
    INTO v_root_company_id, v_cu_active
    FROM public.company_users cu
    WHERE cu.id = NEW.company_user_id
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Membresía corporativa inexistente.' USING ERRCODE = '23503';
    END IF;

    IF v_cu_active IS NOT TRUE THEN
        RAISE EXCEPTION 'No se puede asignar sucursal a una membresía inactiva.' USING ERRCODE = '22023';
    END IF;

    IF v_root_company_id IS NULL THEN
        RAISE EXCEPTION 'La membresía corporativa no tiene root_company_id definido.' USING ERRCODE = '22023';
    END IF;

    SELECT c.parent_company_id, c.status
    INTO v_branch_parent_id, v_branch_status
    FROM public.companies c
    WHERE c.id = NEW.branch_company_id
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'La sucursal o empresa destino no existe.' USING ERRCODE = '23503';
    END IF;

    IF v_branch_status IS DISTINCT FROM 'active' THEN
        RAISE EXCEPTION 'No se puede asignar acceso a una sucursal inactiva.' USING ERRCODE = '22023';
    END IF;

    IF NEW.branch_company_id <> v_root_company_id AND v_branch_parent_id IS DISTINCT FROM v_root_company_id THEN
        RAISE EXCEPTION 'La sucursal seleccionada no pertenece a la empresa matriz de la membresía.' USING ERRCODE = '22023';
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_cub_hierarchy ON public.company_user_branches;
CREATE TRIGGER trg_enforce_cub_hierarchy
    BEFORE INSERT ON public.company_user_branches
    FOR EACH ROW
    EXECUTE FUNCTION public.enforce_company_user_branch_hierarchy();

-- Trigger 2b: Inmutabilidad por ciclo (ACTIVE -> REVOKED una sola vez; prohibido DELETE o editar REVOKED)
CREATE OR REPLACE FUNCTION public.enforce_company_user_branch_cycle_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'Prohibido eliminar registros históricos de company_user_branches.' USING ERRCODE = '42501';
    END IF;

    IF OLD.status = 'REVOKED' THEN
        RAISE EXCEPTION 'Una asignación revocada es inmutable y no puede modificarse ni reactivarse; cree una nueva fila.' USING ERRCODE = '22023';
    END IF;

    IF NEW.status <> 'REVOKED' THEN
        RAISE EXCEPTION 'Una asignación ACTIVE solo puede transicionar a REVOKED.' USING ERRCODE = '22023';
    END IF;

    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.company_user_id IS DISTINCT FROM OLD.company_user_id
       OR NEW.branch_company_id IS DISTINCT FROM OLD.branch_company_id
       OR NEW.granted_by IS DISTINCT FROM OLD.granted_by
       OR NEW.granted_at IS DISTINCT FROM OLD.granted_at THEN
        RAISE EXCEPTION 'Prohibido alterar los datos originales de concesión durante una revocación.' USING ERRCODE = '22023';
    END IF;

    IF NEW.revoked_at IS NULL THEN
        NEW.revoked_at := clock_timestamp();
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_cub_cycle_immutability ON public.company_user_branches;
CREATE TRIGGER trg_enforce_cub_cycle_immutability
    BEFORE UPDATE OR DELETE ON public.company_user_branches
    FOR EACH ROW
    EXECUTE FUNCTION public.enforce_company_user_branch_cycle_immutability();

-- Trigger 2c: Revocación automática lógica ante reparenting de sucursal en companies
CREATE OR REPLACE FUNCTION public.revoke_branches_on_company_reparent()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_new_root_id UUID := COALESCE(NEW.parent_company_id, NEW.id);
BEGIN
    IF NEW.parent_company_id IS DISTINCT FROM OLD.parent_company_id THEN
        UPDATE public.company_user_branches cub
        SET status = 'REVOKED',
            revoked_at = clock_timestamp(),
            revoked_by = NULL,
            revocation_reason = 'BRANCH_REPARENTED'
        FROM public.company_users cu
        WHERE cub.company_user_id = cu.id
          AND cub.branch_company_id = NEW.id
          AND cub.status = 'ACTIVE'
          AND cu.root_company_id IS DISTINCT FROM v_new_root_id;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_revoke_branches_on_company_reparent ON public.companies;
CREATE TRIGGER trg_revoke_branches_on_company_reparent
    AFTER UPDATE OF parent_company_id ON public.companies
    FOR EACH ROW
    EXECUTE FUNCTION public.revoke_branches_on_company_reparent();

-- ------------------------------------------------------------------------------
-- 3. Tablas public.company_invitations y public.company_invitation_branches
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.company_invitations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    root_company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
    invited_email TEXT NOT NULL,
    corporate_role TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    status TEXT NOT NULL DEFAULT 'PENDING',
    auth_provisioning_state TEXT NOT NULL DEFAULT 'NOT_STARTED',
    invited_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
    accepted_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
    accepted_at TIMESTAMPTZ NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT chk_inv_role CHECK (corporate_role IN ('PRIMARY_ADMIN', 'REQUESTER')),
    CONSTRAINT chk_inv_email_non_empty CHECK (btrim(invited_email) <> ''),
    CONSTRAINT chk_inv_status CHECK (status IN ('PENDING', 'ACCEPTED', 'REVOKED', 'EXPIRED')),
    CONSTRAINT chk_inv_auth_state CHECK (auth_provisioning_state IN ('NOT_STARTED', 'AUTH_USER_READY', 'FAILED_NEEDS_RECOVERY', 'COMPLETED')),
    CONSTRAINT chk_inv_accepted_meta CHECK (status <> 'ACCEPTED' OR (accepted_by IS NOT NULL AND accepted_at IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_company_invitations_pending
    ON public.company_invitations (root_company_id, lower(btrim(invited_email)))
    WHERE status = 'PENDING';

CREATE INDEX IF NOT EXISTS idx_company_invitations_expires_at
    ON public.company_invitations (expires_at)
    WHERE status = 'PENDING';

ALTER TABLE public.company_invitations ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.company_invitation_branches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    invitation_id UUID NOT NULL REFERENCES public.company_invitations(id) ON DELETE CASCADE,
    branch_company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
    CONSTRAINT uq_company_invitation_branches UNIQUE (invitation_id, branch_company_id)
);

ALTER TABLE public.company_invitation_branches ENABLE ROW LEVEL SECURITY;

-- Trigger 3a: Validación matriz-sucursal al insertar sucursal en invitación (bajo lock 2026112501).
-- NOTA: BLOCK 4A-3 (accept_company_invitation_atomic) deberá repetir esta validación y crear
-- la membresía/asignaciones bajo el mismo protocolo de bloqueo por posibles cambios previos a aceptar.
CREATE OR REPLACE FUNCTION public.enforce_company_invitation_branch_hierarchy()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_root_company_id UUID;
    v_branch_parent_id UUID;
    v_branch_status TEXT;
BEGIN
    PERFORM pg_advisory_xact_lock(2026112501);

    SELECT ci.root_company_id
    INTO v_root_company_id
    FROM public.company_invitations ci
    WHERE ci.id = NEW.invitation_id
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'La invitación especificada no existe.' USING ERRCODE = '23503';
    END IF;

    SELECT c.parent_company_id, c.status
    INTO v_branch_parent_id, v_branch_status
    FROM public.companies c
    WHERE c.id = NEW.branch_company_id
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'La sucursal indicada en la invitación no existe.' USING ERRCODE = '23503';
    END IF;

    IF v_branch_status IS DISTINCT FROM 'active' THEN
        RAISE EXCEPTION 'No se puede invitar acceso a una sucursal inactiva.' USING ERRCODE = '22023';
    END IF;

    IF NEW.branch_company_id <> v_root_company_id AND v_branch_parent_id IS DISTINCT FROM v_root_company_id THEN
        RAISE EXCEPTION 'La sucursal invitada no pertenece a la empresa matriz de la invitación.' USING ERRCODE = '22023';
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_cib_hierarchy ON public.company_invitation_branches;
CREATE TRIGGER trg_enforce_cib_hierarchy
    BEFORE INSERT ON public.company_invitation_branches
    FOR EACH ROW
    EXECUTE FUNCTION public.enforce_company_invitation_branch_hierarchy();

-- ------------------------------------------------------------------------------
-- 4. Extensión compatible de public.customers (sin alterar fk_companies_primary_contact)
-- ------------------------------------------------------------------------------
ALTER TABLE public.customers
    ADD COLUMN IF NOT EXISTS root_company_id UUID NULL REFERENCES public.companies(id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_customers_user_root_company
    ON public.customers (user_id, root_company_id)
    WHERE user_id IS NOT NULL AND root_company_id IS NOT NULL;

-- ------------------------------------------------------------------------------
-- 5. Snapshot histórico inmutable en public.rides (sin ejecutar backfill aquí)
-- ------------------------------------------------------------------------------
ALTER TABLE public.rides
    ADD COLUMN IF NOT EXISTS root_company_id_snapshot UUID NULL REFERENCES public.companies(id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS idx_rides_root_company_id_snapshot
    ON public.rides (root_company_id_snapshot)
    WHERE root_company_id_snapshot IS NOT NULL;

CREATE OR REPLACE FUNCTION public.set_ride_root_company_snapshot()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_parent_id UUID;
BEGIN
    -- Nunca confiar en NEW.root_company_id_snapshot enviado por cliente o RPC
    IF NEW.company_id IS NULL THEN
        NEW.root_company_id_snapshot := NULL;
        RETURN NEW;
    END IF;

    SELECT c.parent_company_id INTO v_parent_id
    FROM public.companies c
    WHERE c.id = NEW.company_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'La empresa asociada a la carrera no existe.' USING ERRCODE = '23503';
    END IF;

    NEW.root_company_id_snapshot := COALESCE(v_parent_id, NEW.company_id);
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_rides_set_root_company_snapshot ON public.rides;
CREATE TRIGGER trg_rides_set_root_company_snapshot
    BEFORE INSERT ON public.rides
    FOR EACH ROW
    EXECUTE FUNCTION public.set_ride_root_company_snapshot();

CREATE OR REPLACE FUNCTION public.protect_ride_root_company_snapshot()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
    -- Inmutabilidad estricta en actualizaciones ordinarias (incluyendo NULL -> valor).
    -- El backfill histórico deberá ejecutarse en una operación administrativa separada,
    -- transaccional y expresamente autorizada (sin bypass por GUC ni RPCs ordinarias).
    IF NEW.root_company_id_snapshot IS DISTINCT FROM OLD.root_company_id_snapshot THEN
        RAISE EXCEPTION 'root_company_id_snapshot es inmutable ante actualizaciones ordinarias.' USING ERRCODE = '22023';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_ride_root_company_snapshot ON public.rides;
CREATE TRIGGER trg_protect_ride_root_company_snapshot
    BEFORE UPDATE ON public.rides
    FOR EACH ROW
    EXECUTE FUNCTION public.protect_ride_root_company_snapshot();
