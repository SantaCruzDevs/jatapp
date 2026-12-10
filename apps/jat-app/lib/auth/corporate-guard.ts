import type { SupabaseClient } from '@supabase/supabase-js';

export type CorporateGuardResult =
  | { ok: true; rootCompanyId: string | null }
  | { ok: false; status: number; error: string };

const CENTRAL_FINANCE_ROLES = new Set(['SUPERADMIN', 'ADMIN', 'SUPERVISOR']);

/**
 * Valida en servidor que el actor tenga permiso para operar funciones financieras
 * corporativas sobre `targetCompanyId` (`D-048`):
 * - `SUPERADMIN`, `ADMIN`, `SUPERVISOR`: autorizados.
 * - `CLIENT_USER`: exige exactamente 1 membresía activa con `corporate_role = 'PRIMARY_ADMIN'`
 *   y que `targetCompanyId` corresponda a su matriz (`root_company_id`) o a una sucursal
 *   activa de esa misma matriz. `REQUESTER` y `LEGACY_SHARED` son rechazados.
 */
export async function assertPrimaryAdminForCompany(
  supabase: SupabaseClient,
  userId: string,
  role: string | null | undefined,
  targetCompanyId: string
): Promise<CorporateGuardResult> {
  if (!role) {
    return { ok: false, status: 403, error: 'Acceso denegado.' };
  }

  if (CENTRAL_FINANCE_ROLES.has(role)) {
    return { ok: true, rootCompanyId: null };
  }

  if (role !== 'CLIENT_USER') {
    return { ok: false, status: 403, error: 'Acceso denegado.' };
  }

  const { data: memberships, error: memErr } = await supabase
    .from('company_users')
    .select('id, company_id, root_company_id, corporate_role, is_active')
    .eq('profile_id', userId)
    .eq('is_active', true);

  if (memErr) {
    return {
      ok: false,
      status: 503,
      error: 'No se pudo verificar la membresía corporativa. Intente nuevamente.',
    };
  }

  if (!memberships || memberships.length !== 1) {
    return {
      ok: false,
      status: 403,
      error: 'Acceso denegado: membresía corporativa inválida o inactiva.',
    };
  }

  const membership = memberships[0];
  if (membership.corporate_role !== 'PRIMARY_ADMIN') {
    return {
      ok: false,
      status: 403,
      error: 'Acceso denegado: esta operación requiere rol de administrador principal.',
    };
  }

  const rootCompanyId = membership.root_company_id || membership.company_id;
  if (!rootCompanyId) {
    return { ok: false, status: 403, error: 'Acceso denegado: empresa matriz no resuelta.' };
  }

  if (targetCompanyId === rootCompanyId) {
    return { ok: true, rootCompanyId };
  }

  // Verificar si targetCompanyId es una sucursal activa perteneciente a rootCompanyId
  const { data: branch, error: branchErr } = await supabase
    .from('companies')
    .select('id, parent_company_id, status')
    .eq('id', targetCompanyId)
    .maybeSingle();

  if (branchErr) {
    return {
      ok: false,
      status: 503,
      error: 'No se pudo verificar la sucursal corporativa. Intente nuevamente.',
    };
  }

  if (!branch || branch.parent_company_id !== rootCompanyId || branch.status !== 'active') {
    return {
      ok: false,
      status: 403,
      error: 'Acceso denegado: no tiene permisos para gestionar esta empresa.',
    };
  }

  return { ok: true, rootCompanyId };
}
