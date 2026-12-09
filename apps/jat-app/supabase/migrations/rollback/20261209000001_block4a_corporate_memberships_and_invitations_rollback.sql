-- ==============================================================================
-- ROLLBACK: 20261209000001_block4a_corporate_memberships_and_invitations_rollback.sql
--
-- OBJETOS ELIMINADOS:
--   - Triggers: trg_protect_ride_root_company_snapshot, trg_rides_set_root_company_snapshot,
--     trg_enforce_cib_hierarchy, trg_revoke_branches_on_company_reparent,
--     trg_enforce_cub_cycle_immutability, trg_enforce_cub_hierarchy.
--   - Funciones: protect_ride_root_company_snapshot(), set_ride_root_company_snapshot(),
--     enforce_company_invitation_branch_hierarchy(), revoke_branches_on_company_reparent(),
--     enforce_company_user_branch_cycle_immutability(), enforce_company_user_branch_hierarchy().
--   - Tablas: public.company_invitation_branches, public.company_invitations,
--     public.company_user_branches.
--   - Columnas e índices añadidos en: public.rides (root_company_id_snapshot),
--     public.customers (root_company_id), public.company_users (root_company_id,
--     corporate_role, customer_id, is_active, deactivated_at/by, reactivated_at/by).
--
-- RIESGOS DE PÉRDIDA DE DATOS Y CONDICIONES DE REVERSIÓN SEGURA:
--   1. Si BLOCK 4A-2/4A-3 ya fueron desplegados, políticas RLS o RPCs posteriores
--      pueden depender de estas columnas/tablas; revertir BLOCK 4A-2/4A-3 primero.
--   2. Si ya existen invitaciones, asignaciones en company_user_branches o snapshots
--      poblados en rides/customers/company_users, DROP TABLE / DROP COLUMN eliminará
--      permanentemente esos datos. Respaldar o exportar antes de revertir en entornos
--      con tráfico real.
--   3. No elimina tablas base (companies, company_users, profiles, customers, rides).
-- ==============================================================================

-- 1. Triggers y funciones en public.rides
DROP TRIGGER IF EXISTS trg_protect_ride_root_company_snapshot ON public.rides;
DROP TRIGGER IF EXISTS trg_rides_set_root_company_snapshot ON public.rides;
DROP FUNCTION IF EXISTS public.protect_ride_root_company_snapshot();
DROP FUNCTION IF EXISTS public.set_ride_root_company_snapshot();
DROP INDEX IF EXISTS public.idx_rides_root_company_id_snapshot;
ALTER TABLE public.rides DROP COLUMN IF EXISTS root_company_id_snapshot;

-- 2. Extensión en public.customers
DROP INDEX IF EXISTS public.uq_customers_user_root_company;
ALTER TABLE public.customers DROP COLUMN IF EXISTS root_company_id;

-- 3. Tablas de invitaciones
DROP TRIGGER IF EXISTS trg_enforce_cib_hierarchy ON public.company_invitation_branches;
DROP FUNCTION IF EXISTS public.enforce_company_invitation_branch_hierarchy();
DROP TABLE IF EXISTS public.company_invitation_branches;
DROP INDEX IF EXISTS public.idx_company_invitations_expires_at;
DROP INDEX IF EXISTS public.uq_company_invitations_pending;
DROP TABLE IF EXISTS public.company_invitations;

-- 4. Triggers, funciones e índices de public.company_user_branches
DROP TRIGGER IF EXISTS trg_revoke_branches_on_company_reparent ON public.companies;
DROP FUNCTION IF EXISTS public.revoke_branches_on_company_reparent();
DROP TRIGGER IF EXISTS trg_enforce_cub_cycle_immutability ON public.company_user_branches;
DROP TRIGGER IF EXISTS trg_enforce_cub_hierarchy ON public.company_user_branches;
DROP FUNCTION IF EXISTS public.enforce_company_user_branch_cycle_immutability();
DROP FUNCTION IF EXISTS public.enforce_company_user_branch_hierarchy();
DROP INDEX IF EXISTS public.idx_company_user_branches_history;
DROP INDEX IF EXISTS public.uq_company_user_branches_active;
DROP TABLE IF EXISTS public.company_user_branches;

-- 5. Extensión en public.company_users (conservando tabla y filas originales)
DROP INDEX IF EXISTS public.idx_company_users_root_company_id;
DROP INDEX IF EXISTS public.uq_company_users_one_primary_admin_per_root;
ALTER TABLE public.company_users DROP CONSTRAINT IF EXISTS chk_company_users_corporate_role;
ALTER TABLE public.company_users
    DROP COLUMN IF EXISTS reactivated_by,
    DROP COLUMN IF EXISTS reactivated_at,
    DROP COLUMN IF EXISTS deactivated_by,
    DROP COLUMN IF EXISTS deactivated_at,
    DROP COLUMN IF EXISTS is_active,
    DROP COLUMN IF EXISTS customer_id,
    DROP COLUMN IF EXISTS corporate_role,
    DROP COLUMN IF EXISTS root_company_id;
