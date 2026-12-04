import { requireActiveApiUser } from '@/lib/auth/require-active-user';

export interface BackupAccessResult {
  authorized: boolean;
  role: string;
  userId: string;
  userEmail?: string;
  error?: string;
  statusCode?: number;
}

/**
 * Valida de forma centralizada y autoritativa si el usuario actual tiene acceso
 * al módulo de Backups Técnicos y Exportaciones de Gestión.
 *
 * Reglas de Autorización:
 * - Cuenta activa y JWT posterior a token_valid_after (via requireActiveApiUser).
 * - SUPERADMIN (Soporte): Acceso permanente e incondicional.
 * - ADMIN (Administrador): Acceso sujeto exclusivamente a que ALLOW_ADMIN_BACKUP sea 'true' en system_settings.
 * - Resto de roles (SUPERVISOR, OPERATOR, DRIVER, CLIENT_USER): Bloqueo estricto e incondicional (403).
 */
export async function assertBackupAccess(): Promise<BackupAccessResult> {
  try {
    const activeCheck = await requireActiveApiUser('lib/services/backup-access');
    if (!activeCheck.ok) {
      const payload = await activeCheck.response.clone().json().catch(() => ({} as { error?: string }));
      const status = activeCheck.response.status;
      return {
        authorized: false,
        role: status === 401 ? 'ANONYMOUS' : 'INACTIVE',
        userId: '',
        error: payload.error || 'Acceso denegado.',
        statusCode: status,
      };
    }

    const { userId, role } = activeCheck.ctx;
    const userRole = String(role || 'CLIENT_USER').toUpperCase();
    const supabaseAdmin = activeCheck.supabaseAdmin;

    // 1. SUPERADMIN siempre tiene acceso
    if (userRole === 'SUPERADMIN') {
      return {
        authorized: true,
        role: 'SUPERADMIN',
        userId,
      };
    }

    // 2. ADMIN solo si ALLOW_ADMIN_BACKUP está activado en system_settings
    if (userRole === 'ADMIN') {
      const { data: settingData } = await supabaseAdmin
        .from('system_settings')
        .select('value')
        .eq('key', 'ALLOW_ADMIN_BACKUP')
        .maybeSingle();

      if (settingData && settingData.value === 'true') {
        return {
          authorized: true,
          role: 'ADMIN',
          userId,
        };
      }

      return {
        authorized: false,
        role: 'ADMIN',
        userId,
        error: 'Acceso denegado: El acceso a Backups y Exportaciones para Administradores se encuentra deshabilitado por Soporte.',
        statusCode: 403,
      };
    }

    // 3. Todos los demás roles son bloqueados
    return {
      authorized: false,
      role: userRole,
      userId,
      error: 'Acceso denegado: Su rol no posee privilegios para consultar o generar backups y exportaciones.',
      statusCode: 403,
    };
  } catch (err: unknown) {
    const errorMsg = (err as Error).message || 'Error de validación de seguridad.';
    return {
      authorized: false,
      role: 'ERROR',
      userId: '',
      error: errorMsg,
      statusCode: 500,
    };
  }
}
