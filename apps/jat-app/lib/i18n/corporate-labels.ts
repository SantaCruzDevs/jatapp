/**
 * Centralized presentation labels for the Corporate Portal UI.
 * Internal database/domain values (roles, statuses, enums) remain untouched.
 */

export const CORPORATE_ROLE_LABELS: Record<string, string> = {
  PRIMARY_ADMIN: 'Administrador principal',
  REQUESTER: 'Solicitante',
  LEGACY_SHARED: 'Cuenta corporativa heredada',
};

export const PLATFORM_ROLE_LABELS: Record<string, string> = {
  CLIENT_USER: 'Usuario corporativo',
  DRIVER: 'Motoquero',
  OPERATOR: 'Operador',
  SUPERVISOR: 'Supervisor',
  ADMIN: 'Administrador',
  SUPERADMIN: 'Soporte técnico',
};

export const INVITATION_STATUS_LABELS: Record<string, string> = {
  PENDING: 'Pendiente',
  ACCEPTED: 'Aceptada',
  REVOKED: 'Revocada',
  EXPIRED: 'Vencida',
};

export const ACCOUNT_STATUS_LABELS = {
  ACTIVE: 'Activo',
  INACTIVE: 'Inactivo',
} as const;

export function getCorporateRoleLabel(role: string | null | undefined): string {
  if (!role) return 'Sin rol asignado';
  return CORPORATE_ROLE_LABELS[role] ?? role;
}

export function getPlatformRoleLabel(role: string | null | undefined): string {
  if (!role) return 'Usuario';
  return PLATFORM_ROLE_LABELS[role] ?? role;
}

export function getInvitationStatusLabel(status: string | null | undefined): string {
  if (!status) return 'Desconocido';
  return INVITATION_STATUS_LABELS[status] ?? status;
}

export function getAccountStatusLabel(isActive: boolean): string {
  return isActive ? ACCOUNT_STATUS_LABELS.ACTIVE : ACCOUNT_STATUS_LABELS.INACTIVE;
}
