import { NextResponse, type NextRequest } from 'next/server';
import { cookies } from 'next/headers';
import { createClient as createServerClient } from '@/lib/supabase/server';
import {
  isHttpsEnvironment,
  isSameOriginRequest,
  withHttpOnlyCookieOptions,
} from '@/lib/supabase/cookie-options';

/**
 * POST /api/auth/logout
 * Closes Supabase Auth session server-side and clears all HttpOnly sb-* cookies.
 */
export async function POST(request: NextRequest) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json(
      { success: false, error: 'Solicitud CSRF rechazada (origen inválido).' },
      { status: 403 }
    );
  }

  try {
    const supabase = await createServerClient();
    await supabase.auth.signOut({ scope: 'global' });
  } catch {
    // Proceed with cookie cleanup even if GoTrue logout fails
  }

  const cookieStore = await cookies();
  const isHttps = isHttpsEnvironment(request.url);
  const response = NextResponse.json({ success: true });

  for (const cookie of cookieStore.getAll()) {
    if (cookie.name.startsWith('sb-')) {
      response.cookies.set(
        cookie.name,
        '',
        withHttpOnlyCookieOptions({ maxAge: 0, path: '/' }, isHttps)
      );
    }
  }

  return response;
}
