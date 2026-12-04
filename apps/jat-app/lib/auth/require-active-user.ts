import { NextResponse } from 'next/server';
import { createClient as createServerClient } from '@/lib/supabase/server';
import { createValidatedAdminClient } from '@/lib/supabase/env-guard';
import { UserRole } from '@/types/database.types';

export interface ActiveSessionContext {
  userId: string;
  role: UserRole;
  isActive: boolean;
}

export function decodeJwtIatSeconds(accessToken: string | null | undefined): number | null {
  if (!accessToken || typeof accessToken !== 'string') return null;
  const parts = accessToken.split('.');
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { iat?: number };
    return typeof payload.iat === 'number' ? payload.iat : null;
  } catch {
    return null;
  }
}

export function isTokenIssuedBeforeCutoff(
  iatSeconds: number | null,
  tokenValidAfter: string | null | undefined
): boolean {
  if (!iatSeconds || !tokenValidAfter || tokenValidAfter === '-infinity') return false;
  const cutoffMs = Date.parse(tokenValidAfter);
  if (Number.isNaN(cutoffMs)) return false;
  const cutoffSeconds = Math.floor(cutoffMs / 1000);
  return iatSeconds < cutoffSeconds;
}

/**
 * Valida en rutas /api/* que el usuario esté autenticado, su perfil exista,
 * su cuenta esté activa (`is_active !== false`) y su JWT no sea anterior a `token_valid_after`.
 */
export async function requireActiveApiUser(context: string): Promise<
  | { ok: true; ctx: ActiveSessionContext; supabaseAdmin: ReturnType<typeof createValidatedAdminClient> }
  | { ok: false; response: NextResponse }
> {
  const supabaseServer = await createServerClient();
  const {
    data: { user },
    error: authErr,
  } = await supabaseServer.auth.getUser();

  if (authErr || !user) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Usuario no autenticado. Inicie sesión.' }, { status: 401 }),
    };
  }

  const {
    data: { session },
  } = await supabaseServer.auth.getSession();

  const supabaseAdmin = createValidatedAdminClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    context
  );

  // Intentar leer columnas completas; fallback si migración 20261202 aún no fue aplicada en remoto
  let profile: { role: string; is_active?: boolean | null; token_valid_after?: string | null } | null = null;
  const { data: fullProf, error: fullErr } = await supabaseAdmin
    .from('profiles')
    .select('role, is_active, token_valid_after')
    .eq('id', user.id)
    .single();

  if (fullErr) {
    const { data: minProf, error: minErr } = await supabaseAdmin
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .single();
    if (minErr || !minProf) {
      return {
        ok: false,
        response: NextResponse.json({ error: 'No se pudo verificar el perfil del usuario.' }, { status: 403 }),
      };
    }
    profile = { role: minProf.role, is_active: true, token_valid_after: null };
  } else {
    profile = fullProf;
  }

  if (profile.is_active === false) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Su cuenta ha sido desactivada. Comuníquese con administración.' },
        { status: 403 }
      ),
    };
  }

  const iat = decodeJwtIatSeconds(session?.access_token);
  if (isTokenIssuedBeforeCutoff(iat, profile.token_valid_after)) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Sesión invalidada por cambio de credenciales o estado. Inicie sesión nuevamente.' },
        { status: 401 }
      ),
    };
  }

  return {
    ok: true,
    ctx: {
      userId: user.id,
      role: profile.role as UserRole,
      isActive: true,
    },
    supabaseAdmin,
  };
}
