import { createClient as createBrowserClient } from '@/lib/supabase/client';
import { Profile } from '@/types/database.types';

export interface LoginResult {
  success: boolean;
  user: any | null;
  role: string | null;
  profile: Profile | null;
  error: string | null;
}

/**
 * Mapea errores de Supabase Auth a mensajes claros y en español.
 */
export function formatAuthError(error: any): string {
  if (!error) return 'Error desconocido al autenticar.';

  const msg = (error.message || String(error)).toLowerCase();

  if (msg.includes('invalid login credentials') || msg.includes('invalid_credentials')) {
    return 'Correo o contraseña incorrectos. Por favor verifique sus datos.';
  }
  if (msg.includes('email not confirmed')) {
    return 'Su correo electrónico aún no ha sido confirmado en la plataforma.';
  }
  if (msg.includes('user not found')) {
    return 'Usuario no encontrado. Verifique el correo o NIT ingresado.';
  }
  if (msg.includes('too many requests') || msg.includes('rate limit')) {
    return 'Demasiados intentos fallidos. Por favor espere unos momentos antes de reintentar.';
  }
  if (msg.includes('network') || msg.includes('fetch') || msg.includes('connection')) {
    return 'Problema de conexión con el servidor de autenticación. Verifique su conexión a internet.';
  }

  return error.message || 'Error al iniciar sesión. Por favor intente nuevamente.';
}

export async function loginWithCredentials(
  identifier: string,
  pass: string
): Promise<LoginResult> {
  const supabase = createBrowserClient();

  // 1. Limpieza preventiva de sesión local previa si existiera,
  // garantizando que no queden residuos de tokens de otra cuenta.
  try {
    const { data: prevSessionData } = await supabase.auth.getSession();
    if (prevSessionData?.session) {
      await supabase.auth.signOut({ scope: 'local' });
    }
  } catch {
    // Limpieza preventiva no bloqueante
  }

  // 2. Soporte de acceso corporativo por NIT:
  // Si el identificador ingresado no contiene '@' y corresponde a un NIT numérico,
  // se normaliza automáticamente al correo sintético canónico '{cleanNit}@corp.motojat.com'.
  let resolvedEmail = (identifier || '').trim();
  if (!resolvedEmail.includes('@')) {
    const cleanNit = resolvedEmail.replace(/\D/g, '');
    if (cleanNit.length >= 5) {
      resolvedEmail = `${cleanNit}@corp.motojat.com`;
    }
  }

  // 3. Autenticación con Supabase Auth
  const { data, error } = await supabase.auth.signInWithPassword({
    email: resolvedEmail,
    password: pass,
  });

  if (error || !data.user) {
    // Retorno controlado sin lanzar excepciones ni contaminar la consola/dev overlay.
    return {
      success: false,
      user: null,
      role: null,
      profile: null,
      error: formatAuthError(error),
    };
  }

  // 4. Consulta de perfil y rol autoritativo
  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', data.user.id)
    .maybeSingle();

  if (profileError) {
    // Si falla la verificación del perfil, limpiar sesión local para evitar sesión zombi
    await supabase.auth.signOut({ scope: 'local' });
    return {
      success: false,
      user: null,
      role: null,
      profile: null,
      error: `Error al verificar los permisos del perfil: ${profileError.message}`,
    };
  }

  if (profile?.is_active === false) {
    await supabase.auth.signOut({ scope: 'local' });
    return {
      success: false,
      user: null,
      role: null,
      profile: null,
      error: 'Su cuenta ha sido desactivada. Comuníquese con administración.',
    };
  }

  const role = profile?.role || data.user.user_metadata?.role || 'CLIENT_USER';

  return {
    success: true,
    user: data.user,
    role,
    profile: (profile as Profile) || null,
    error: null,
  };
}

export async function getCurrentUserProfileClient(): Promise<Profile | null> {
  const supabase = createBrowserClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;

  const { data: profile } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', user.id)
    .maybeSingle();

  return (profile as Profile) || null;
}

export async function logoutUser() {
  const supabase = createBrowserClient();
  await supabase.auth.signOut();
}

/**
 * Sends a password reset email using Supabase Auth with redirect to /auth/callback.
 */
export async function requestPasswordReset(email: string) {
  const supabase = createBrowserClient();
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const redirectTo = `${origin}/auth/callback?next=/reset-password`;

  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    redirectTo,
  });

  if (error) {
    throw new Error(error.message);
  }
}

/**
 * Updates the user password for an active session (e.g., during recovery flow).
 */
export async function updateUserPassword(newPassword: string) {
  const supabase = createBrowserClient();
  const { error } = await supabase.auth.updateUser({
    password: newPassword,
  });

  if (error) {
    throw new Error(error.message);
  }
}

export const ROLE_LABELS: Record<string, string> = {
  SUPERADMIN: 'Soporte',
  ADMIN: 'Administrador',
  SUPERVISOR: 'Supervisor',
  OPERATOR: 'Operador',
  DRIVER: 'Motoquero',
  CLIENT_USER: 'Empresa / Cliente',
};

export function getRoleLabel(role?: string | null): string {
  if (!role) return 'Sistema';
  return ROLE_LABELS[role.toUpperCase()] || role;
}

