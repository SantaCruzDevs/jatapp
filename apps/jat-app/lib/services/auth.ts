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
  // Autenticación 100% server-side (`D-034`, `D-055` HttpOnly):
  // El navegador nunca lee/almacena tokens ni normaliza NIT a correos sintéticos.
  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identifier: (identifier || '').trim(),
        password: pass,
      }),
    });

    const data = await res.json().catch(() => ({}));

    if (!res.ok || !data?.success) {
      return {
        success: false,
        user: null,
        role: null,
        profile: null,
        error: data?.error || 'Correo/NIT o contraseña incorrectos. Por favor verifique sus datos.',
      };
    }

    return {
      success: true,
      user: data.profile ? { id: data.profile.id } : null,
      role: data.role || data.profile?.role || null,
      profile: (data.profile as Profile) || null,
      error: null,
    };
  } catch {
    return {
      success: false,
      user: null,
      role: null,
      profile: null,
      error: 'Problema de conexión con el servidor de autenticación. Verifique su conexión a internet.',
    };
  }
}

export interface CurrentAuthSessionClient {
  user: {
    id: string;
    email: string | null;
  };
  profile: Profile;
}

export async function getCurrentAuthSessionClient(): Promise<CurrentAuthSessionClient | null> {
  try {
    const res = await fetch('/api/auth/me', {
      method: 'GET',
      credentials: 'include',
      cache: 'no-store',
    });

    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (!data?.authenticated || !data?.user?.id || !data?.profile) {
      return null;
    }

    return {
      user: {
        id: data.user.id as string,
        email: (data.user.email as string | null) ?? null,
      },
      profile: data.profile as Profile,
    };
  } catch {
    return null;
  }
}

export async function getCurrentUserProfileClient(): Promise<Profile | null> {
  const session = await getCurrentAuthSessionClient();
  return session?.profile ?? null;
}

export async function getCurrentUserIdClient(): Promise<string | null> {
  const session = await getCurrentAuthSessionClient();
  return session?.user.id ?? null;
}

export async function logoutUser() {
  await fetch('/api/auth/logout', { method: 'POST' });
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

