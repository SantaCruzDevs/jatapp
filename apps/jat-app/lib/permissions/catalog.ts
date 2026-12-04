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

/**
 * Semántica oficial de permisos granulares para SUPERVISOR (D-040):
 * 1. Las reglas estructurales prevalecen siempre (si structuralAllowed = false -> denegado).
 * 2. Si la funcionalidad NO está registrada como permiso granular restringible para SUPERVISOR,
 *    queda permitida por defecto (no bloquea nuevas funcionalidades).
 * 3. Si SÍ está registrada en el catálogo para SUPERVISOR, queda denegada por defecto y solo
 *    se habilita si ADMIN la activó explícitamente en `grantedKeys`.
 */
export function evaluateSupervisorPermission(params: {
  permissionKey: string;
  grantedKeys: ReadonlySet<string> | readonly string[];
  structuralAllowed: boolean;
  isAccountActive?: boolean;
}): { allowed: boolean; reason: string } {
  const { permissionKey, grantedKeys, structuralAllowed, isAccountActive = true } = params;

  // Precedencia 1: Estado de cuenta
  if (!isAccountActive) {
    return { allowed: false, reason: 'Cuenta desactivada.' };
  }

  // Precedencia 2 & 3: Reglas estructurales y ámbito
  if (!structuralAllowed) {
    return { allowed: false, reason: 'Prohibición estructural del rol prevalece sobre permisos granulares.' };
  }

  // Precedencia 4: Restricción granular explícita si la clave existe para SUPERVISOR
  if (isValidPermissionKey(permissionKey) && isPermissionApplicableToRole('SUPERVISOR', permissionKey)) {
    const hasGrant = Array.isArray(grantedKeys)
      ? grantedKeys.includes(permissionKey)
      : (grantedKeys as ReadonlySet<string>).has(permissionKey);
    return hasGrant
      ? { allowed: true, reason: 'Habilitado explícitamente por ADMIN en user_permissions.' }
      : { allowed: false, reason: `Restringido por catálogo granular (${permissionKey}) hasta activación por ADMIN.` };
  }

  // Clave ausente del catálogo -> sin restricción granular configurada -> permitido por defecto
  return { allowed: true, reason: 'Sin restricción granular configurada en catálogo.' };
}
