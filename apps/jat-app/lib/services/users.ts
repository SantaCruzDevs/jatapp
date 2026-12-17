import { Profile, Driver, UserRole } from '@/types/database.types';

export interface ProfileWithDriver extends Profile {
  email?: string | null;
  driver?: Driver | null;
  company?: {
    id: string;
    business_name: string;
    trade_name?: string | null;
    nit?: string | null;
  } | null;
}

export interface CreateUserData {
  full_name: string;
  email: string;
  phone?: string;
  password: string;
  role: UserRole;
  // Optional Driver fields
  movil_mode?: 'auto' | 'manual';
  movil_number?: number | null;
  vehicle_type?: string;
  vehicle_plate?: string;
  zone?: string;
}

export async function getProfiles(filters?: { role?: string; search?: string }): Promise<ProfileWithDriver[]> {
  const params = new URLSearchParams();
  if (filters?.role && filters.role !== 'ALL') {
    params.set('role', filters.role);
  }
  if (filters?.search && filters.search.trim() !== '') {
    params.set('search', filters.search.trim());
  }
  params.set('perPage', '200');

  const res = await fetch(`/api/admin/users?${params.toString()}`);
  const json = await res.json();

  if (!res.ok) {
    throw new Error(json.error || 'Error al obtener usuarios.');
  }

  return (json.users || []) as ProfileWithDriver[];
}

export function formatProfileError(
  error: any,
  context?: {
    targetRole?: string;
    newRole?: string;
    isSelf?: boolean;
    activeRole?: string;
  }
): string {
  const message = error?.message || (typeof error === 'string' ? error : '');
  const code = error?.code || '';

  // Rule 3: Self role modification
  if (context?.isSelf || message.includes('propio rol') || message.includes('propio Perfil')) {
    return 'No puedes modificar tu propio rol.';
  }

  // Rule 4: Attempting to assign SUPERADMIN/Soporte role
  if (
    context?.newRole === 'SUPERADMIN' ||
    message.includes('promover') ||
    message.includes('asignar el rol') ||
    message.includes('Soporte (SUPERADMIN)')
  ) {
    return 'No se puede asignar el rol de Soporte.';
  }

  // Rule 1: Attempting to modify SUPERADMIN/Soporte user
  if (
    context?.targetRole === 'SUPERADMIN' ||
    message.includes('Soporte') ||
    message.includes('SUPERADMIN') ||
    message.includes('inmutable')
  ) {
    return 'No se puede modificar el usuario de Soporte.';
  }

  // Rule 2: ADMIN attempting to modify another ADMIN
  if (
    (context?.targetRole === 'ADMIN' && context?.activeRole === 'ADMIN') ||
    message.includes('Administrador')
  ) {
    return 'No tienes permisos para modificar a otro Administrador.';
  }

  // Rule 5: Generic permission / RLS / PGRST116 / 42501 error
  if (
    code === 'PGRST116' ||
    code === '42501' ||
    message.includes('Cannot coerce') ||
    message.includes('row-level security') ||
    message.includes('Permiso denegado') ||
    message.includes('privilegios') ||
    message.includes('permission') ||
    message.includes('denied')
  ) {
    if (context?.targetRole === 'SUPERADMIN') {
      return 'No se puede modificar el usuario de Soporte.';
    }
    if (context?.targetRole === 'ADMIN' && context?.activeRole === 'ADMIN') {
      return 'No tienes permisos para modificar a otro Administrador.';
    }
    return 'No tienes permisos para realizar esta acción.';
  }

  // Rule 6: Unexpected / unclassified error
  return 'No se pudo actualizar el usuario. Intenta nuevamente.';
}

export async function updateProfile(
  id: string,
  payload: { full_name?: string; phone?: string | null; avatar_url?: string | null }
) {
  const res = await fetch(`/api/admin/users/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'edit_profile', ...payload }),
  });

  const json = await res.json();
  if (!res.ok) {
    throw new Error(json.error || 'No se pudo actualizar el usuario.');
  }

  return json.user as Profile;
}

export async function updateProfileRole(targetUserId: string, newRole: UserRole) {
  const res = await fetch(`/api/admin/users/${encodeURIComponent(targetUserId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'change_role', role: newRole }),
  });

  const json = await res.json();
  if (!res.ok) {
    throw new Error(json.error || 'No se pudo actualizar el rol del usuario.');
  }

  return json.user as Profile;
}

export async function resetUserPassword(
  targetUserId: string,
  temporaryPassword?: string
): Promise<{ temporary_password: string; message: string }> {
  const res = await fetch(`/api/admin/users/${encodeURIComponent(targetUserId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'reset_password',
      ...(temporaryPassword ? { temporary_password: temporaryPassword } : {}),
    }),
  });

  const json = await res.json();
  if (!res.ok) {
    throw new Error(json.error || 'No se pudo restablecer la contraseña.');
  }

  return {
    temporary_password: json.temporary_password,
    message: json.message,
  };
}

export async function deactivateUser(targetUserId: string, reason?: string): Promise<Profile> {
  const res = await fetch(`/api/admin/users/${encodeURIComponent(targetUserId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'deactivate', reason }),
  });

  const json = await res.json();
  if (!res.ok) {
    throw new Error(json.error || 'No se pudo desactivar la cuenta.');
  }

  return json.user as Profile;
}

export async function reactivateUser(targetUserId: string): Promise<Profile> {
  const res = await fetch(`/api/admin/users/${encodeURIComponent(targetUserId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'reactivate' }),
  });

  const json = await res.json();
  if (!res.ok) {
    throw new Error(json.error || 'No se pudo reactivar la cuenta.');
  }

  return json.user as Profile;
}

export async function createUser(payload: CreateUserData): Promise<Profile> {
  const res = await fetch('/api/admin/users', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  const json = await res.json();

  if (!res.ok) {
    throw new Error(json.error || 'Error al crear usuario.');
  }

  return json.user as Profile;
}

export async function completeDriverProfile(payload: {
  profile_id: string;
  movil_mode?: 'auto' | 'manual';
  movil_number?: number | null;
  vehicle_type: string;
  vehicle_plate: string;
  zone: string;
}): Promise<Driver> {
  const res = await fetch('/api/admin/users', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      action: 'complete_driver_profile',
      ...payload,
    }),
  });

  const json = await res.json();

  if (!res.ok) {
    throw new Error(json.error || 'Error al completar la ficha del motoquero.');
  }

  return json.driver as Driver;
}

export async function updateDriverMovilNumber(
  targetUserId: string,
  newMovilNumber: number,
  reason?: string
): Promise<{
  changed: boolean;
  driver: Driver;
  previous_movil_number: number;
  new_movil_number: number;
  audit_seq?: number | null;
  message: string;
}> {
  const res = await fetch(`/api/admin/users/${encodeURIComponent(targetUserId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'update_movil_number',
      new_movil_number: newMovilNumber,
      ...(reason && reason.trim() ? { reason: reason.trim() } : {}),
    }),
  });

  const json = await res.json();
  if (!res.ok) {
    throw new Error(json.error || 'No se pudo actualizar el número de móvil.');
  }

  return json;
}


