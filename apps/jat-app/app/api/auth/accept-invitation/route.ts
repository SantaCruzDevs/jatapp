import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { requireActiveApiUser } from '@/lib/auth/require-active-user';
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
 * H-35: Consumes the invitation token exclusively from the HttpOnly cookie and
 * executes accept_company_invitation_atomic() transactionally for the authenticated user.
 */
export async function POST() {
  const activeCheck = await requireActiveApiUser('api/auth/accept-invitation');
  if (!activeCheck.ok) return activeCheck.response;

  const cookieStore = await cookies();
  const rawToken = cookieStore.get(INVITATION_COOKIE_NAME)?.value?.trim() || '';

  if (!rawToken) {
    return NextResponse.json(
      { error: 'No existe un token de invitación activo en la sesión.' },
      { status: 400 }
    );
  }

  const supabase = await createServerClient();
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
