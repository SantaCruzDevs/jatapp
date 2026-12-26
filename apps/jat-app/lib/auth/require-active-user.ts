import { NextResponse } from 'next/server';
import { createClient as createServerClient } from '@/lib/supabase/server';
import { createValidatedAdminClient } from '@/lib/supabase/env-guard';
import { UserRole } from '@/types/database.types';

export interface ActiveProfileDetails {
  id: string;
  full_name: string | null;
  phone: string | null;
  role: UserRole;
  avatar_url: string | null;
  is_active: boolean;
  must_change_password: boolean;
  token_valid_after: string | null;
  created_at: string;
  updated_at: string;
}

export interface ActiveSessionContext {
  userId: string;
  role: UserRole;
  isActive: boolean;
  accessToken: string | null;
  sessionId: string | null;
  transport: 'bearer' | 'cookie';
  profile?: ActiveProfileDetails;
}

const VALID_ROLES: ReadonlySet<string> = new Set([
  'SUPERADMIN',
  'ADMIN',
  'SUPERVISOR',
  'OPERATOR',
  'DRIVER',
  'CLIENT_USER',
]);

export function decodeJwtIatSeconds(accessToken: string | null | undefined): number | null {
  if (!accessToken || typeof accessToken !== 'string') return null;
  const parts = accessToken.split('.');
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { iat?: number };
    return typeof payload.iat === 'number' && Number.isFinite(payload.iat) ? payload.iat : null;
  } catch {
    return null;
  }
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function decodeJwtSessionId(accessToken: string | null | undefined): string | null {
  if (!accessToken || typeof accessToken !== 'string') return null;
  const parts = accessToken.split('.');
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
      session_id?: unknown;
    };
    if (typeof payload.session_id === 'string' && UUID_REGEX.test(payload.session_id.trim())) {
      return payload.session_id.trim();
    }
    return null;
  } catch {
    return null;
  }
}

export function isTokenIssuedBeforeCutoff(
  iatSeconds: number | null,
  tokenValidAfter: string | null | undefined
): boolean {
  if (!tokenValidAfter || tokenValidAfter === '-infinity') return false;
  const cutoffMs = Date.parse(tokenValidAfter);
  if (Number.isNaN(cutoffMs)) return true; // Fail-closed si el cutoff está corrupto
  if (iatSeconds === null || !Number.isFinite(iatSeconds)) return true; // Fail-closed si falta iat
  const cutoffSeconds = Math.floor(cutoffMs / 1000);
  return iatSeconds < cutoffSeconds;
}

/**
 * Valida en rutas /api/* que el usuario esté autenticado (cookie Web o Bearer móvil D-055),
 * su perfil exista, su cuenta esté activa (`is_active !== false`) y su JWT no sea anterior
 * a `token_valid_after`.
 */
export async function requireActiveApiUser(
  context: string,
  req?: Request,
  options?: { includeFullProfile?: boolean }
): Promise<
  | { ok: true; ctx: ActiveSessionContext; supabaseAdmin: ReturnType<typeof createValidatedAdminClient> }
  | { ok: false; response: NextResponse }
> {
  const supabaseAdmin = createValidatedAdminClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    context
  );

  const authHeader = req?.headers.get('authorization')?.trim() || '';
  const hasBearer = /^Bearer\s+/i.test(authHeader);

  let userId: string | null = null;
  let accessToken: string | null = null;
  let transport: 'bearer' | 'cookie' = 'cookie';

  if (hasBearer) {
    transport = 'bearer';
    const bearerToken = authHeader.replace(/^Bearer\s+/i, '').trim();
    if (!bearerToken) {
      return {
        ok: false,
        response: NextResponse.json({ error: 'Token Bearer inválido o vacío.' }, { status: 401 }),
      };
    }

    const {
      data: { user },
      error: bearerErr,
    } = await supabaseAdmin.auth.getUser(bearerToken);

    if (bearerErr || !user) {
      return {
        ok: false,
        response: NextResponse.json({ error: 'Token de acceso inválido o expirado.' }, { status: 401 }),
      };
    }

    userId = user.id;
    accessToken = bearerToken;

    // Dual Transport safety: if a Web session cookie is also present simultaneously
    // with a different identity, reject the request to prevent mixed-context ambiguity.
    const cookieHeader = req?.headers.get('cookie') || '';
    if (/(?:^|;\s*)sb-[^=]+=/.test(cookieHeader)) {
      try {
        const supabaseServer = await createServerClient();
        const {
          data: { user: cookieUser },
        } = await supabaseServer.auth.getUser();
        if (cookieUser?.id && cookieUser.id !== user.id) {
          return {
            ok: false,
            response: NextResponse.json(
              {
                error: 'Conflicto de autenticación: el token Bearer y la cookie pertenecen a identidades diferentes.',
                code: 'DUAL_TRANSPORT_IDENTITY_MISMATCH',
              },
              { status: 401 }
            ),
          };
        }
      } catch {
        // Ignore when called outside Next.js request cookie store (e.g., unit tests).
      }
    }
  } else {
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

    userId = user.id;
    accessToken = session?.access_token ?? null;
  }

  const profileSelect = options?.includeFullProfile
    ? 'id, full_name, phone, role, avatar_url, is_active, must_change_password, token_valid_after, created_at, updated_at'
    : 'role, is_active, token_valid_after';

  const { data: profile, error: profErr } = await supabaseAdmin
    .from('profiles')
    .select(profileSelect)
    .eq('id', userId)
    .single();

  if (profErr) {
    if (profErr.code === 'PGRST116') {
      return {
        ok: false,
        response: NextResponse.json({ error: 'No se pudo verificar el perfil del usuario.' }, { status: 403 }),
      };
    }
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Servicio de autenticación temporalmente no disponible. Intente nuevamente.' },
        { status: 503 }
      ),
    };
  }

  const typedProfile = profile as unknown as Partial<ActiveProfileDetails> & {
    role: string | null;
    is_active: boolean | null;
    token_valid_after: string | null;
  };

  if (!typedProfile || !typedProfile.role || !VALID_ROLES.has(typedProfile.role)) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Perfil o rol de usuario inválido.' }, { status: 403 }),
    };
  }

  if (typedProfile.is_active === false) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Su cuenta ha sido desactivada. Comuníquese con administración.' },
        { status: 403 }
      ),
    };
  }

  const iat = decodeJwtIatSeconds(accessToken);
  const sessionId = decodeJwtSessionId(accessToken);

  if (isTokenIssuedBeforeCutoff(iat, typedProfile.token_valid_after)) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: 'Sesión invalidada por cambio de credenciales o cierre global. Inicie sesión nuevamente.',
          code: 'TOKEN_CUTOFF_REVOKED',
        },
        { status: 401 }
      ),
    };
  }

  if (typedProfile.token_valid_after && typedProfile.token_valid_after !== '-infinity') {
    if (!sessionId || iat === null) {
      return {
        ok: false,
        response: NextResponse.json(
          {
            error: 'Sesión sin identificador válido o revocada. Inicie sesión nuevamente.',
            code: 'TOKEN_CUTOFF_REVOKED',
          },
          { status: 401 }
        ),
      };
    }

    const { data: sessionValid, error: sessionCheckErr } = await supabaseAdmin.rpc(
      'is_session_valid_for_cutoff',
      {
        p_user_id: userId,
        p_session_id: sessionId,
        p_iat_epoch: Math.floor(iat),
      }
    );

    if (sessionCheckErr) {
      return {
        ok: false,
        response: NextResponse.json(
          { error: 'Servicio de verificación de sesión temporalmente no disponible.' },
          { status: 503 }
        ),
      };
    }

    if (sessionValid !== true) {
      return {
        ok: false,
        response: NextResponse.json(
          {
            error: 'Sesión revocada por cierre de sesión o cambio de credenciales. Inicie sesión nuevamente.',
            code: 'TOKEN_CUTOFF_REVOKED',
          },
          { status: 401 }
        ),
      };
    }
  }

  return {
    ok: true,
    ctx: {
      userId,
      role: typedProfile.role as UserRole,
      isActive: true,
      accessToken,
      sessionId,
      transport,
      ...(options?.includeFullProfile ? { profile: typedProfile as ActiveProfileDetails } : {}),
    },
    supabaseAdmin,
  };
}
