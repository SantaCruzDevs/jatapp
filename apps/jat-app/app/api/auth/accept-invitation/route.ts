import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import {
  decodeJwtIatSeconds,
  decodeJwtSessionId,
  isTokenIssuedBeforeCutoff,
} from '@/lib/auth/require-active-user';
import { createValidatedAdminClient } from '@/lib/supabase/env-guard';
import { createClient as createServerClient } from '@/lib/supabase/server';
import { INVITATION_COOKIE_NAME } from '@/app/api/auth/invitation-session/route';

function clearInvitationCookie(response: NextResponse) {
  response.cookies.set({
    name: INVITATION_COOKIE_NAME,
    value: '',
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 0,
  });
}

/**
 * POST /api/auth/accept-invitation
 * H-35 + FASE 07B Bloque 0: Consumes the invitation token exclusively from the
 * HttpOnly cookie and executes accept_company_invitation_atomic() transactionally.
 * Allows newly registered CLIENT_USER accounts (is_active = false, deactivated_at IS NULL)
 * while still enforcing FASE 05 session cutoff and blocking administratively deactivated accounts.
 */
export async function POST() {
  const supabase = await createServerClient();
  const {
    data: { user },
    error: authErr,
  } = await supabase.auth.getUser();

  if (authErr || !user) {
    return NextResponse.json(
      { error: 'Usuario no autenticado. Inicie sesión.' },
      { status: 401 }
    );
  }

  const {
    data: { session },
  } = await supabase.auth.getSession();

  const supabaseAdmin = createValidatedAdminClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    'api/auth/accept-invitation'
  );

  const { data: profile, error: profErr } = await supabaseAdmin
    .from('profiles')
    .select('role, is_active, deactivated_at, deactivation_reason, token_valid_after')
    .eq('id', user.id)
    .single();

  if (profErr || !profile) {
    return NextResponse.json(
      { error: 'No se pudo verificar el perfil del usuario.' },
      { status: 403 }
    );
  }

  if (profile.role !== 'CLIENT_USER') {
    return NextResponse.json(
      { error: 'INTERNAL_ROLE_CANNOT_ACCEPT_INVITATION' },
      { status: 403 }
    );
  }

  if (
    profile.is_active === false &&
    (profile.deactivated_at !== null || profile.deactivation_reason !== null)
  ) {
    return NextResponse.json(
      { error: 'Su cuenta ha sido desactivada. Comuníquese con administración.' },
      { status: 403 }
    );
  }

  const accessToken = session?.access_token ?? null;
  const iat = decodeJwtIatSeconds(accessToken);
  const sessionId = decodeJwtSessionId(accessToken);

  if (isTokenIssuedBeforeCutoff(iat, profile.token_valid_after)) {
    return NextResponse.json(
      {
        error: 'Sesión invalidada por cambio de credenciales o cierre global. Inicie sesión nuevamente.',
        code: 'TOKEN_CUTOFF_REVOKED',
      },
      { status: 401 }
    );
  }

  if (profile.token_valid_after && profile.token_valid_after !== '-infinity') {
    if (!sessionId || iat === null) {
      return NextResponse.json(
        {
          error: 'Sesión sin identificador válido o revocada. Inicie sesión nuevamente.',
          code: 'TOKEN_CUTOFF_REVOKED',
        },
        { status: 401 }
      );
    }

    const { data: sessionValid, error: sessionCheckErr } = await supabaseAdmin.rpc(
      'is_session_valid_for_cutoff',
      {
        p_user_id: user.id,
        p_session_id: sessionId,
        p_iat_epoch: Math.floor(iat),
      }
    );

    if (sessionCheckErr) {
      return NextResponse.json(
        { error: 'Servicio de verificación de sesión temporalmente no disponible.' },
        { status: 503 }
      );
    }

    if (sessionValid !== true) {
      return NextResponse.json(
        {
          error: 'Sesión revocada por cierre de sesión o cambio de credenciales. Inicie sesión nuevamente.',
          code: 'TOKEN_CUTOFF_REVOKED',
        },
        { status: 401 }
      );
    }
  }

  const cookieStore = await cookies();
  const rawToken = cookieStore.get(INVITATION_COOKIE_NAME)?.value?.trim() || '';

  if (!rawToken) {
    return NextResponse.json(
      { error: 'No existe un token de invitación activo en la sesión.' },
      { status: 400 }
    );
  }

  const { data, error } = await supabase.rpc('accept_company_invitation_atomic', {
    p_raw_token: rawToken,
  });

  if (error) {
    const msg = error.message || 'No se pudo aceptar la invitación.';
    let status = 400;
    let shouldClearCookie = false;

    if (msg.includes('INVITATION_NOT_FOUND')) {
      status = 404;
      shouldClearCookie = true;
    } else if (msg.includes('INVITATION_EXPIRED')) {
      status = 410;
      shouldClearCookie = true;
    } else if (msg.includes('INVITATION_REVOKED') || msg.includes('INVITATION_ALREADY_ACCEPTED')) {
      status = 409;
      shouldClearCookie = true;
    } else if (msg.includes('INVITATION_EMAIL_MISMATCH') || error.code === '42501') {
      status = 403;
    }

    const errResp = NextResponse.json({ error: msg }, { status });
    if (shouldClearCookie) {
      clearInvitationCookie(errResp);
    }
    return errResp;
  }

  const okResp = NextResponse.json({
    success: true,
    acceptance: data,
  });
  clearInvitationCookie(okResp);
  return okResp;
}
