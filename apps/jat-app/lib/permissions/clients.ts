import { getCurrentUserProfileClient } from '@/lib/services/auth';
import { getUserPermissions } from '@/lib/services/permissions';
import { UserRole } from '@/types/database.types';

export interface ClientSectionPermissions {
  role: UserRole | null;
  isMasterEditEnabled: boolean;
  canEditCompany: boolean;
  canEditApplicants: boolean;
  canEditContracts: boolean;
  canEditTariffs: boolean;
  canEditFavoriteDrivers: boolean;
  canCreateCompanyWithContact: boolean;
  canAccessCredentials: boolean;
}

export const EMPTY_CLIENT_PERMISSIONS: ClientSectionPermissions = {
  role: null,
  isMasterEditEnabled: false,
  canEditCompany: false,
  canEditApplicants: false,
  canEditContracts: false,
  canEditTariffs: false,
  canEditFavoriteDrivers: false,
  canCreateCompanyWithContact: false,
  canAccessCredentials: false,
};

/**
 * Resuelve en memoria la matriz de permisos efectivos de Clientes a partir del rol y claves otorgadas.
 */
export function resolveClientSectionPermissions(
  role: UserRole | string | null | undefined,
  grantedKeys: string[]
): ClientSectionPermissions {
  if (!role) return EMPTY_CLIENT_PERMISSIONS;

  if (role === 'SUPERADMIN' || role === 'ADMIN') {
    return {
      role: role as UserRole,
      isMasterEditEnabled: true,
      canEditCompany: true,
      canEditApplicants: true,
      canEditContracts: true,
      canEditTariffs: true,
      canEditFavoriteDrivers: true,
      canCreateCompanyWithContact: true,
      canAccessCredentials: true,
    };
  }

  if (role !== 'SUPERVISOR' && role !== 'OPERATOR') {
    return {
      ...EMPTY_CLIENT_PERMISSIONS,
      role: role as UserRole,
    };
  }

  const keySet = new Set(grantedKeys);
  const masterOn = keySet.has('clients.edit');
  const isSupervisor = role === 'SUPERVISOR';

  const canEditCompany = masterOn && keySet.has('clients.company.edit');
  const canEditApplicants = masterOn && keySet.has('clients.applicants.edit');
  const canEditContracts = masterOn && isSupervisor && keySet.has('clients.contracts.edit');
  const canEditTariffs = masterOn && isSupervisor && keySet.has('clients.tariffs.edit');
  const canEditFavoriteDrivers = masterOn && keySet.has('clients.favorite_drivers.edit');

  return {
    role: role as UserRole,
    isMasterEditEnabled: masterOn,
    canEditCompany,
    canEditApplicants,
    canEditContracts,
    canEditTariffs,
    canEditFavoriteDrivers,
    canCreateCompanyWithContact: canEditCompany && canEditApplicants,
    canAccessCredentials: isSupervisor,
  };
}

/**
 * Carga el perfil actual y sus permisos granulares en una sola secuencia para el módulo Clientes.
 */
export async function fetchCurrentUserClientPermissions(): Promise<ClientSectionPermissions> {
  const profile = await getCurrentUserProfileClient();
  if (!profile?.id || !profile?.role) {
    return EMPTY_CLIENT_PERMISSIONS;
  }

  if (profile.role === 'SUPERADMIN' || profile.role === 'ADMIN') {
    return resolveClientSectionPermissions(profile.role, []);
  }

  if (profile.role !== 'SUPERVISOR' && profile.role !== 'OPERATOR') {
    return resolveClientSectionPermissions(profile.role, []);
  }

  try {
    const perms = await getUserPermissions(profile.id);
    const keys = perms.map((p) => p.permission_key);
    return resolveClientSectionPermissions(profile.role, keys);
  } catch (err) {
    console.warn('Error loading granular client permissions:', err);
    return resolveClientSectionPermissions(profile.role, []);
  }
}

/**
 * Traduce errores RLS/42501/403 (por ejemplo tras revocación en vivo) a un mensaje claro para el usuario.
 */
export function formatClientPermissionError(err: unknown, fallback: string): string {
  const message = err instanceof Error ? err.message : String(err || '');
  const lower = message.toLowerCase();
  if (
    lower.includes('42501') ||
    lower.includes('row-level security') ||
    lower.includes('permission denied') ||
    lower.includes('acceso denegado') ||
    lower.includes('no tiene permiso')
  ) {
    return 'No tienes permisos vigentes para realizar esta modificación en Clientes. Si tus permisos cambiaron recientemente, recarga la página.';
  }
  return message || fallback;
}
