import { createClient as createServerClient } from '@/lib/supabase/server';
import { createClient as createAdminClient } from '@supabase/supabase-js';
import { assertSafeSupabaseUrl } from '@/lib/supabase/env-guard';

export interface BackupAccessResult {
  authorized: boolean;
  role: string;
  userId: string;
  userEmail?: string;
  error?: string;
}

/**
 * Valida de forma centralizada y autoritativa si el usuario actual tiene acceso
 * al módulo de Backups Técnicos y Exportaciones de Gestión.
 *
 * Reglas de Autorización:
 * - SUPERADMIN (Soporte): Acceso permanente e incondicional.
 * - ADMIN (Administrador): Acceso sujeto exclusivamente a que ALLOW_ADMIN_BACKUP sea 'true' en system_settings.
 * - Resto de roles (SUPERVISOR, OPERATOR, DRIVER, CLIENT_USER): Bloqueo estricto e incondicional (403).
 */
export async function assertBackupAccess(): Promise<BackupAccessResult> {
  try {
    const supabaseServer = await createServerClient();
    const { data: authData, error: authErr } = await supabaseServer.auth.getUser();

    if (authErr || !authData.user) {
      return {
        authorized: false,
        role: 'ANONYMOUS',
        userId: '',
        error: 'Acceso denegado: Usuario no autenticado. Por favor inicie sesión.',
      };
    }

    const userId = authData.user.id;
    const userEmail = authData.user.email || undefined;

    // Consultar rol autoritativo en profiles
    const { data: profile, error: profileErr } = await supabaseServer
      .from('profiles')
      .select('role')
      .eq('id', userId)
      .single();

    if (profileErr || !profile) {
      return {
        authorized: false,
        role: 'UNKNOWN',
        userId,
        userEmail,
        error: 'Acceso denegado: No se pudo verificar el perfil del usuario.',
      };
    }

    const userRole = (profile.role || 'CLIENT_USER').toUpperCase();

    // 1. SUPERADMIN siempre tiene acceso
    if (userRole === 'SUPERADMIN') {
      return {
        authorized: true,
        role: 'SUPERADMIN',
        userId,
        userEmail,
      };
    }

    // 2. ADMIN solo si ALLOW_ADMIN_BACKUP está activado en system_settings
    if (userRole === 'ADMIN') {
      // Original: const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL; (sin validación de entorno, permitía conexión administrativa accidental a Producción)
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ? assertSafeSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL, 'lib/services/backup-access') : undefined;
      const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

      if (!supabaseUrl || !serviceRoleKey) {
        return {
          authorized: false,
          role: 'ADMIN',
          userId,
          userEmail,
          error: 'Error del servidor: Credenciales no configuradas.',
        };
      }

      const supabaseAdmin = createAdminClient(supabaseUrl, serviceRoleKey, {
        auth: { autoRefreshToken: false, persistSession: false },
      });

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
          userEmail,
        };
      }

      return {
        authorized: false,
        role: 'ADMIN',
        userId,
        userEmail,
        error: 'Acceso denegado: El acceso a Backups y Exportaciones para Administradores se encuentra deshabilitado por Soporte.',
      };
    }

    // 3. Todos los demás roles son bloqueados
    return {
      authorized: false,
      role: userRole,
      userId,
      userEmail,
      error: 'Acceso denegado: Su rol no posee privilegios para consultar o generar backups y exportaciones.',
    };
  } catch (err: unknown) {
    const errorMsg = (err as Error).message || 'Error de validación de seguridad.';
    return {
      authorized: false,
      role: 'ERROR',
      userId: '',
      error: errorMsg,
    };
  }
}
