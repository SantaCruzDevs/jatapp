import { UserRole } from '@/types/database.types';

export type GranularPermissionKey =
  | 'financial_balances.view'
  | 'tickets.cancel'
  | 'rides.reassign'
  | 'clients.edit'
  | 'clients.company.edit'
  | 'clients.applicants.edit'
  | 'clients.contracts.edit'
  | 'clients.tariffs.edit'
  | 'clients.favorite_drivers.edit';

export interface PermissionDefinition {
  key: GranularPermissionKey;
  label: string;
  description: string;
  domain: 'Supervisión' | 'Operaciones' | 'Clientes' | 'Administración interna';
  allowedRoles: UserRole[];
}

export const GRANULAR_PERMISSIONS_CATALOG: Record<GranularPermissionKey, PermissionDefinition> = {
  'financial_balances.view': {
    key: 'financial_balances.view',
    label: 'Vista de Balances Financieros',
    description: 'Permite consultar extractos de liquidaciones de motoqueros y balances corporativos en RLS.',
    domain: 'Supervisión',
    allowedRoles: ['SUPERVISOR'],
  },
  'tickets.cancel': {
    key: 'tickets.cancel',
    label: 'Anulación de Comprobantes de Servicio',
    description: 'Autoriza la ejecución de la RPC atómica cancel_digital_ticket_atomic para anular comprobantes no liquidados.',
    domain: 'Operaciones',
    allowedRoles: ['SUPERVISOR', 'OPERATOR'],
  },
  'rides.reassign': {
    key: 'rides.reassign',
    label: 'Reasignación de Carreras / Motoqueros',
    description: 'Autoriza la ejecución de la RPC atómica reassign_ride_driver_atomic en el Centro de Operaciones.',
    domain: 'Operaciones',
    allowedRoles: ['SUPERVISOR', 'OPERATOR'],
  },
  'clients.edit': {
    key: 'clients.edit',
    label: 'Clientes: Edición habilitada (Interruptor maestro)',
    description: 'Habilita la capacidad de edición en el módulo Clientes. Sin este permiso activo, ningún subpermiso de Clientes permite escribir.',
    domain: 'Clientes',
    allowedRoles: ['SUPERVISOR', 'OPERATOR'],
  },
  'clients.company.edit': {
    key: 'clients.company.edit',
    label: 'Clientes: Editar Empresa',
    description: 'Autoriza crear y editar datos generales, tributarios y estado de empresas (requiere Edición habilitada).',
    domain: 'Clientes',
    allowedRoles: ['SUPERVISOR', 'OPERATOR'],
  },
  'clients.applicants.edit': {
    key: 'clients.applicants.edit',
    label: 'Clientes: Gestionar Solicitantes',
    description: 'Autoriza registrar, modificar y designar contacto principal de solicitantes y particulares (requiere Edición habilitada).',
    domain: 'Clientes',
    allowedRoles: ['SUPERVISOR', 'OPERATOR'],
  },
  'clients.contracts.edit': {
    key: 'clients.contracts.edit',
    label: 'Clientes: Gestionar Contratos',
    description: 'Autoriza crear, actualizar y subir PDFs de contratos corporativos (solo SUPERVISOR; requiere Edición habilitada).',
    domain: 'Clientes',
    allowedRoles: ['SUPERVISOR'],
  },
  'clients.tariffs.edit': {
    key: 'clients.tariffs.edit',
    label: 'Clientes: Gestionar Tarifarios',
    description: 'Autoriza crear, editar y activar/desactivar tarifas y destinos corporativos (solo SUPERVISOR; requiere Edición habilitada).',
    domain: 'Clientes',
    allowedRoles: ['SUPERVISOR'],
  },
  'clients.favorite_drivers.edit': {
    key: 'clients.favorite_drivers.edit',
    label: 'Clientes: Gestionar Motoqueros Favoritos',
    description: 'Autoriza habilitar favoritos y agregar/activar/desactivar motoqueros favoritos (requiere Edición habilitada).',
    domain: 'Clientes',
    allowedRoles: ['SUPERVISOR', 'OPERATOR'],
  },
};

export const SYSTEM_CONFIG_PREFIXES = [
  'DISPATCH_CFG:',
  'TICKET_CFG:',
  'PRE_SETTLEMENT_CFG:',
  'COMPANY_PORTAL_CFG:',
] as const;

/**
 * Determina si una clave corresponde a un parámetro de configuración del sistema en lugar de un permiso de usuario.
 */
export function isSystemConfigKey(key: string): boolean {
  if (!key || typeof key !== 'string') return false;
  return SYSTEM_CONFIG_PREFIXES.some((prefix) => key.startsWith(prefix)) || key.includes('_CFG:');
}

/**
 * Valida si una clave es un permiso granular válido del catálogo.
 */
export function isValidPermissionKey(key: string): key is GranularPermissionKey {
  return key in GRANULAR_PERMISSIONS_CATALOG;
}

/**
 * Devuelve la lista de permisos asignables compatibles para un rol específico.
 */
export function getApplicablePermissionsForRole(role: UserRole | string | null | undefined): PermissionDefinition[] {
  if (!role) return [];
  const typedRole = role as UserRole;
  return Object.values(GRANULAR_PERMISSIONS_CATALOG).filter((perm) =>
    perm.allowedRoles.includes(typedRole)
  );
}

/**
 * Valida si un permiso específico puede ser legalmente otorgado a un rol.
 */
export function isPermissionApplicableToRole(
  role: UserRole | string | null | undefined,
  permissionKey: string
): boolean {
  if (!role || !isValidPermissionKey(permissionKey)) return false;
  const def = GRANULAR_PERMISSIONS_CATALOG[permissionKey];
  return def.allowedRoles.includes(role as UserRole);
}
