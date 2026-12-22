import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { createClient as createServerClient } from '@/lib/supabase/server';
import { createValidatedAdminClient } from '@/lib/supabase/env-guard';
import {
  decodeJwtIatSeconds,
  decodeJwtSessionId,
  isTokenIssuedBeforeCutoff,
} from '@/lib/auth/require-active-user';

export interface OnboardingApplicantContext {
  userId: string;
  email: string | null;
  accessToken: string | null;
  sessionId: string | null;
  transport: 'bearer' | 'cookie';
  fullName: string | null;
  phone: string | null;
}

/**
 * Guard aislado para solicitantes de onboarding DRIVER (D-064).
 * Exige:
 * - JWT válido (Bearer o cookie SSR)
 * - Email verificado
 * - Perfil existente con role === 'CLIENT_USER' e is_active === false
 * - Sin desactivación administrativa (deactivated_at IS NULL && deactivation_reason IS NULL)
 * - Cumplimiento de FASE 05 (token_valid_after + session_id)
 * No modifica ni debilita requireActiveApiUser().
 */
export async function requireOnboardingApplicant(
  context: string,
  req?: Request
): Promise<
  | {
      ok: true;
      ctx: OnboardingApplicantContext;
      supabaseAdmin: ReturnType<typeof createValidatedAdminClient>;
    }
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
  let userEmail: string | null = null;
  let emailConfirmedAt: string | null | undefined = null;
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
    userEmail = user.email ?? null;
    emailConfirmedAt = user.email_confirmed_at;
    accessToken = bearerToken;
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
    userEmail = user.email ?? null;
    emailConfirmedAt = user.email_confirmed_at;
    accessToken = session?.access_token ?? null;
  }

  if (!emailConfirmedAt) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Debe confirmar su correo electrónico antes de continuar con el registro.', code: 'EMAIL_NOT_CONFIRMED' },
        { status: 403 }
      ),
    };
  }

  const { data: profile, error: profErr } = await supabaseAdmin
    .from('profiles')
    .select('id, full_name, phone, role, is_active, token_valid_after, deactivated_at, deactivation_reason')
    .eq('id', userId)
    .single();

  if (profErr || !profile) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'No se pudo verificar el perfil del solicitante.' }, { status: 403 }),
    };
  }

  if (profile.deactivated_at !== null || profile.deactivation_reason !== null) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Su cuenta ha sido desactivada administrativamente.', code: 'ACCOUNT_DEACTIVATED' },
        { status: 403 }
      ),
    };
  }

  if (profile.is_active === true) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error:
            profile.role === 'DRIVER'
              ? 'Su cuenta ya está activa como motoquero.'
              : 'Esta cuenta ya se encuentra activa en otro rol y no puede usarse para auto-registro de motoquero.',
          code: 'ACCOUNT_ALREADY_ACTIVE',
          role: profile.role,
        },
        { status: 403 }
      ),
    };
  }

  if (profile.role !== 'CLIENT_USER') {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Rol de perfil no elegible para onboarding de motoquero.', code: 'ROLE_NOT_ELIGIBLE' },
        { status: 403 }
      ),
    };
  }

  const iat = decodeJwtIatSeconds(accessToken);
  const sessionId = decodeJwtSessionId(accessToken);

  if (isTokenIssuedBeforeCutoff(iat, profile.token_valid_after)) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Sesión invalidada por cierre global o cambio de credenciales.', code: 'TOKEN_CUTOFF_REVOKED' },
        { status: 401 }
      ),
    };
  }

  if (profile.token_valid_after && profile.token_valid_after !== '-infinity' && (!sessionId || iat === null)) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Sesión revocada o sin identificador válido.', code: 'TOKEN_CUTOFF_REVOKED' },
        { status: 401 }
      ),
    };
  }

  return {
    ok: true,
    ctx: {
      userId,
      email: userEmail,
      accessToken,
      sessionId,
      transport,
      fullName: profile.full_name ?? null,
      phone: profile.phone ?? null,
    },
    supabaseAdmin,
  };
}

/**
 * Crea un cliente Supabase autenticado con el JWT del usuario (Bearer o Cookie SSR)
 * para invocar RPCs SECURITY DEFINER que dependen de auth.uid().
 */
export async function createUserScopedClient(ctx: {
  transport: 'bearer' | 'cookie';
  accessToken: string | null;
}) {
  if (ctx.transport === 'bearer' && ctx.accessToken) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!url || !anonKey) {
      throw new Error('Faltan variables públicas de Supabase.');
    }
    return createClient(url, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { headers: { Authorization: `Bearer ${ctx.accessToken}` } },
    });
  }
  return createServerClient();
}
