import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';

export const INVITATION_COOKIE_NAME = 'jat_invitation_token';
const TOKEN_REGEX = /^[A-Za-z0-9._-]{16,256}$/;

/**
 * POST /api/auth/invitation-session
 * H-35: Receives the invitation token extracted from the URL fragment (#token=...)
 * and stores it in an HttpOnly cookie so it is never kept in URL query strings,
 * Referer headers, or browser history.
 */
export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const rawToken = typeof body.token === 'string' ? body.token.trim() : '';

  if (!rawToken || !TOKEN_REGEX.test(rawToken)) {
    return NextResponse.json(
      { error: 'Token de invitación inválido o con formato incorrecto.' },
      { status: 400 }
    );
  }

  const response = NextResponse.json({
    success: true,
    hasToken: true,
  });

  response.cookies.set({
    name: INVITATION_COOKIE_NAME,
    value: rawToken,
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 60 * 15, // 15 minutes
  });

  return response;
}

/**
 * GET /api/auth/invitation-session
 * Checks whether a valid HttpOnly invitation cookie is active without returning the raw token.
 */
export async function GET() {
  const cookieStore = await cookies();
  const token = cookieStore.get(INVITATION_COOKIE_NAME)?.value;
  return NextResponse.json({
    hasToken: Boolean(token && TOKEN_REGEX.test(token)),
  });
}

/**
 * DELETE /api/auth/invitation-session
 * Clears the HttpOnly invitation cookie.
 */
export async function DELETE() {
  const response = NextResponse.json({ success: true });
  response.cookies.set({
    name: INVITATION_COOKIE_NAME,
    value: '',
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 0,
  });
  return response;
}
