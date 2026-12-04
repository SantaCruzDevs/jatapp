import { UserRole } from '@/types/database.types';

export type UserManagementAction =
  | 'list'
  | 'create'
  | 'edit_profile'
  | 'change_role'
  | 'reset_password'
  | 'deactivate'
  | 'reactivate';

export const ALL_USER_ROLES: readonly UserRole[] = [
  'SUPERADMIN',
  'ADMIN',
  'SUPERVISOR',
  'OPERATOR',
  'DRIVER',
  'CLIENT_USER',
] as const;

export const OPERATIONAL_SUBORDINATE_ROLES: readonly UserRole[] = [
  'OPERATOR',
  'DRIVER',
  'CLIENT_USER',
] as const;

export const ADMIN_MANAGED_ROLES: readonly UserRole[] = [
  'SUPERVISOR',
  'OPERATOR',
  'DRIVER',
  'CLIENT_USER',
] as const;

/**
 * Dimensión A: Acceso al módulo /admin/users.
 */
export function canAccessUserManagement(actorRole: string | null | undefined): boolean {
  return actorRole === 'SUPERADMIN' || actorRole === 'ADMIN' || actorRole === 'SUPERVISOR';
}

/**
 * Dimensión B: Roles visibles para listar/consultar dentro del ámbito autorizado del actor.
 * Nunca confiar en filtros enviados por el frontend; el servidor aplica este mismo alcance.
 */
export function getVisibleRolesForActor(actorRole: string | null | undefined): UserRole[] {
  switch (actorRole) {
    case 'SUPERADMIN':
      return [...ALL_USER_ROLES];
    case 'ADMIN':
      return [...ADMIN_MANAGED_ROLES];
    case 'SUPERVISOR':
      return [...OPERATIONAL_SUBORDINATE_ROLES];
    default:
      return [];
  }
}

/**
 * Roles que el actor puede crear o asignar al cambiar de rol.
 * - SUPERADMIN: ADMIN, SUPERVISOR, OPERATOR, DRIVER, CLIENT_USER (nunca SUPERADMIN).
 * - ADMIN: SUPERVISOR, OPERATOR, DRIVER, CLIENT_USER (nunca ADMIN ni SUPERADMIN).
 * - SUPERVISOR: OPERATOR, DRIVER, CLIENT_USER (nunca ADMIN, SUPERADMIN ni SUPERVISOR).
 */
export function getCreatableRolesForActor(actorRole: string | null | undefined): UserRole[] {
  switch (actorRole) {
    case 'SUPERADMIN':
      return ['ADMIN', 'SUPERVISOR', 'OPERATOR', 'DRIVER', 'CLIENT_USER'];
    case 'ADMIN':
      return [...ADMIN_MANAGED_ROLES];
    case 'SUPERVISOR':
      return [...OPERATIONAL_SUBORDINATE_ROLES];
    default:
      return [];
  }
}

/**
 * Dimensión C: Autorización de una acción específica sobre un usuario objetivo.
 * Nota organizacional pendiente: actualmente ADMIN y SUPERVISOR operan sobre el ámbito
 * de roles subordinados definido; cuando exista asignación explícita por sucursal/supervisor,
 * se incorporará ese predicado de ámbito adicional sin ampliar roles.
 */
export function canManageTargetUser(params: {
  actorRole: string | null | undefined;
  actorId: string | null | undefined;
  targetRole: string | null | undefined;
  targetId: string | null | undefined;
  action: UserManagementAction;
}): { allowed: boolean; reason?: string } {
  const { actorRole, actorId, targetRole, targetId, action } = params;

  if (!canAccessUserManagement(actorRole)) {
    return { allowed: false, reason: 'Su rol no posee acceso a la gestión de usuarios.' };
  }

  if (!targetRole || !targetId) {
    return { allowed: false, reason: 'Usuario objetivo inválido.' };
  }

  const isSelf = Boolean(actorId && targetId === actorId);

  // Nadie puede modificar, desactivar ni cambiar el rol de SUPERADMIN (salvo edición propia de datos personales)
  if (targetRole === 'SUPERADMIN') {
    if (action === 'edit_profile' && isSelf) {
      return { allowed: true };
    }
    return { allowed: false, reason: 'La cuenta Soporte (SUPERADMIN) es inmutable.' };
  }

  // Reglas de auto-gestión
  if (isSelf) {
    if (action === 'edit_profile') {
      return { allowed: true };
    }
    if (action === 'change_role') {
      return { allowed: false, reason: 'No puedes modificar tu propio rol.' };
    }
    if (action === 'deactivate' || action === 'reactivate') {
      return { allowed: false, reason: 'No puedes desactivar o reactivar tu propia cuenta.' };
    }
    if (action === 'reset_password') {
      return { allowed: false, reason: 'Para cambiar tu propia contraseña utiliza tu perfil o recuperación de clave.' };
    }
  }

  // Alcance por rol del actor
  const visibleRoles = getVisibleRolesForActor(actorRole);
  if (!visibleRoles.includes(targetRole as UserRole)) {
    return {
      allowed: false,
      reason: `Permiso denegado: El rol ${actorRole} no puede gestionar cuentas con rol ${targetRole}.`,
    };
  }

  return { allowed: true };
}

export function canAssignTargetRole(
  actorRole: string | null | undefined,
  newRole: string | null | undefined
): { allowed: boolean; reason?: string } {
  if (!newRole) {
    return { allowed: false, reason: 'Rol destino requerido.' };
  }
  if (newRole === 'SUPERADMIN') {
    return { allowed: false, reason: 'No está permitido crear ni promover cuentas al rol SUPERADMIN.' };
  }
  const creatable = getCreatableRolesForActor(actorRole);
  if (!creatable.includes(newRole as UserRole)) {
    return {
      allowed: false,
      reason: `Permiso denegado: El rol ${actorRole} no está autorizado para asignar el rol ${newRole}.`,
    };
  }
  return { allowed: true };
}
