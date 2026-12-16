import { NextResponse, type NextRequest } from 'next/server';
import { createServerClient, type CookieOptions } from '@supabase/ssr';
import { assertSafeSupabaseUrl } from '@/lib/supabase/env-guard';
import { isHttpsEnvironment, withHttpOnlyCookieOptions } from '@/lib/supabase/cookie-options';
import { decodeJwtIatSeconds, isTokenIssuedBeforeCutoff } from '@/lib/auth/require-active-user';

const VALID_ROLES = [
  'SUPERADMIN',
  'ADMIN',
  'SUPERVISOR',
  'OPERATOR',
  'DRIVER',
  'CLIENT_USER',
] as const;

type ValidUserRole = (typeof VALID_ROLES)[number];

function isValidUserRole(role: unknown): role is ValidUserRole {
  return typeof role === 'string' && (VALID_ROLES as readonly string[]).includes(role);
}

interface ProfileRecord {
  role: string | null;
  must_change_password?: boolean | null;
  is_active?: boolean | null;
  token_valid_after?: string | null;
}

function isMissingColumnError(
  err: unknown,
  tableName = 'profiles',
  columnName = 'must_change_password'
): boolean {
  if (!err || typeof err !== 'object') return false;
  const pgErr = err as { code?: string; message?: string; details?: string; hint?: string };

  const code = String(pgErr.code || '').trim().toUpperCase();
  const message = String(pgErr.message || '').toLowerCase();
  const details = String(pgErr.details || '').toLowerCase();
  const hint = String(pgErr.hint || '').toLowerCase();
  const fullText = `${message} ${details} ${hint}`;

  if (code === 'PGRST116' || code === '42501' || code === 'PGRST301') {
    return false;
  }

  const targetCol = columnName.toLowerCase();
  const targetTable = tableName.toLowerCase();

  if (!fullText.includes(targetCol) || !fullText.includes(targetTable)) {
    return false;
  }

  if (code === '42703' || code === 'PGRST200' || code === 'PGRST204') {
    return true;
  }

  const hasColumnDescriptor = fullText.includes('column') || fullText.includes('columna');
  const hasAbsenceDescriptor =
    fullText.includes('does not exist') ||
    fullText.includes('not found') ||
    fullText.includes('no existe') ||
    fullText.includes('schema cache');

  return hasColumnDescriptor && hasAbsenceDescriptor;
}

export async function middleware(request: NextRequest) {
  let response = NextResponse.next({
    request: {
      headers: request.headers,
    },
  });

  // Original: const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://placeholder-project.supabase.co'; (sin validación de entorno en middleware)
const rawUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

if (!rawUrl || !supabaseAnonKey) {
  return new NextResponse(
    'JATapp configuration error: Supabase environment variables are missing.',
    { status: 503 }
  );
}

const supabaseUrl = assertSafeSupabaseUrl(rawUrl, 'middleware');

  const isHttps = isHttpsEnvironment(request.url);
  const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet: { name: string; value: string; options: CookieOptions }[]) {
        cookiesToSet.forEach(({ name, value }) => {
          request.cookies.set(name, value);
        });
        response = NextResponse.next({
          request,
        });
        cookiesToSet.forEach(({ name, value, options }) => {
          response.cookies.set(name, value, withHttpOnlyCookieOptions(options, isHttps));
        });
      },
    },
  });

  const { data: { user } } = await supabase.auth.getUser();

  const pathname = request.nextUrl.pathname;
  const searchParams = request.nextUrl.searchParams;
  const code = searchParams.get('code');
  const type = searchParams.get('type');

  // Auto-forward any request containing PKCE code or recovery type to /auth/callback
  if ((code || type === 'recovery') && !pathname.startsWith('/auth/callback')) {
    const callbackUrl = new URL('/auth/callback', request.url);
    callbackUrl.search = searchParams.toString();
    if (!searchParams.has('next')) {
      callbackUrl.searchParams.set('next', '/reset-password');
    }
    return NextResponse.redirect(callbackUrl);
  }

  // Static assets, public verification route /t/*, auth callback, reset password, and API skip
  if (
    pathname.startsWith('/_next') ||
    pathname.startsWith('/api') ||
    pathname.startsWith('/t/') ||
    pathname.startsWith('/auth/callback') ||
    pathname === '/reset-password' ||
    pathname.includes('.') ||
    pathname === '/favicon.ico'
  ) {
    return response;
  }

  // 1. Unauthenticated users trying to access protected routes
  if (!user && pathname !== '/login') {
    const loginUrl = new URL('/login', request.url);
    return NextResponse.redirect(loginUrl);
  }

  // Determinar rol autoritativo y flags de seguridad desde public.profiles
  let role: ValidUserRole | null = null;
  let mustChangePassword = false;
  if (user) {
    let profileData: ProfileRecord | null = null;

    const { data: profile, error: profileErr } = await supabase
      .from('profiles')
      .select('role, must_change_password, is_active, token_valid_after')
      .eq('id', user.id)
      .single();

    if (profileErr) {
      if (
        isMissingColumnError(profileErr, 'profiles', 'must_change_password') ||
        isMissingColumnError(profileErr, 'profiles', 'is_active') ||
        isMissingColumnError(profileErr, 'profiles', 'token_valid_after')
      ) {
        // Fallback temporal si alguna columna de seguridad aún no existe en un entorno remoto.
        const { data: fallbackProfile, error: fallbackErr } = await supabase
          .from('profiles')
          .select('role')
          .eq('id', user.id)
          .single();

        if (fallbackErr || !fallbackProfile) {
          if (pathname === '/login') return response;
          const redirectUrl = new URL('/login', request.url);
          redirectUrl.searchParams.set('error', 'profile_unavailable');
          return NextResponse.redirect(redirectUrl);
        }
        profileData = {
          role: fallbackProfile.role,
          must_change_password: false,
          is_active: true,
          token_valid_after: null,
        };
      } else {
        // Fail-closed ante cualquier otro error (RLS, red, perfil inexistente PGRST116, etc.)
        if (pathname === '/login') return response;
        const redirectUrl = new URL('/login', request.url);
        redirectUrl.searchParams.set('error', 'profile_unavailable');
        return NextResponse.redirect(redirectUrl);
      }
    } else {
      profileData = profile;
    }

    if (!profileData) {
      if (pathname === '/login') {
        return response;
      }
      const redirectUrl = new URL('/login', request.url);
      redirectUrl.searchParams.set('error', 'profile_unavailable');
      return NextResponse.redirect(redirectUrl);
    }

    const {
      data: { session },
    } = await supabase.auth.getSession();
    const tokenInvalidated = isTokenIssuedBeforeCutoff(
      decodeJwtIatSeconds(session?.access_token),
      profileData.token_valid_after
    );

    if (profileData.is_active === false || tokenInvalidated) {
      await supabase.auth.signOut({ scope: 'local' });
      if (pathname === '/login') return response;
      const redirectUrl = new URL('/login', request.url);
      redirectUrl.searchParams.set(
        'error',
        profileData.is_active === false ? 'account_disabled' : 'session_expired'
      );
      return NextResponse.redirect(redirectUrl);
    }

    // Validación estricta sin casting: NUNCA asignar rol por defecto ante roles nulos o inválidos
    if (!isValidUserRole(profileData.role)) {
      if (pathname === '/login') return response;
      const redirectUrl = new URL('/login', request.url);
      redirectUrl.searchParams.set('error', 'unauthorized_role');
      return NextResponse.redirect(redirectUrl);
    }

    role = profileData.role;
    mustChangePassword = Boolean(profileData.must_change_password);
  }

  const getHomeRoute = (r: ValidUserRole): string => {
    if (['SUPERADMIN', 'ADMIN'].includes(r)) return '/admin';
    if (['SUPERVISOR', 'OPERATOR'].includes(r)) return '/operations';
    if (r === 'DRIVER') return '/driver';
    if (r === 'CLIENT_USER') return '/company/account';
    return '/login';
  };

  // 2. Interceptación obligatoria para sesiones con cambio de contraseña pendiente
  if (user && mustChangePassword) {
    if (pathname === '/force-password-change') {
      return response;
    }
    return NextResponse.redirect(new URL('/force-password-change', request.url));
  }

  // 3. Usuarios autenticados sin cambio obligatorio que intenten acceder a /force-password-change
  if (user && !mustChangePassword && pathname === '/force-password-change') {
    const homeRoute = role ? getHomeRoute(role) : '/login';
    return NextResponse.redirect(new URL(homeRoute, request.url));
  }

  // 4. Authenticated users trying to access login page
  if (user && pathname === '/login') {
    const homeRoute = role ? getHomeRoute(role) : '/login';
    if (homeRoute.startsWith('/login')) {
      return response;
    }
    return NextResponse.redirect(new URL(homeRoute, request.url));
  }

  // 3. Protection for Corporate Portal Routes (/company/*)
  if (pathname.startsWith('/company')) {
    if (!role || role !== 'CLIENT_USER') {
      const target = role ? getHomeRoute(role) : '/login';
      return NextResponse.redirect(new URL(target, request.url));
    }
  }

  // 4. RBAC Protection on Admin/Operational Routes
  if (user && (pathname.startsWith('/admin') || pathname.startsWith('/operations') || pathname.startsWith('/clients') || pathname.startsWith('/tickets') || pathname.startsWith('/drivers') || pathname.startsWith('/driver') || pathname.startsWith('/reports'))) {
    if (!role) {
      return NextResponse.redirect(new URL('/login?error=unauthorized_role', request.url));
    }
    if (pathname.startsWith('/reports') && !['SUPERADMIN', 'ADMIN', 'SUPERVISOR'].includes(role)) {
      const target = getHomeRoute(role);
      return NextResponse.redirect(new URL(target, request.url));
    }

    // ADM-02 & Security: /admin/settings is STRICTLY reserved for SUPERADMIN (Soporte)
    if (pathname.startsWith('/admin/settings') && role !== 'SUPERADMIN') {
      const target = getHomeRoute(role);
      return NextResponse.redirect(new URL(target, request.url));
    }

    // ADM-02 & Security: /admin/backups is strictly for SUPERADMIN or ADMIN (if ALLOW_ADMIN_BACKUP = true)
    if (pathname.startsWith('/admin/backups')) {
      if (role === 'SUPERADMIN') {
        // Allowed
      } else if (role === 'ADMIN') {
        const { data: setting } = await supabase
          .from('system_settings')
          .select('value')
          .eq('key', 'ALLOW_ADMIN_BACKUP')
          .maybeSingle();

        if (setting?.value !== 'true') {
          return NextResponse.redirect(new URL('/admin', request.url));
        }
      } else {
        const target = getHomeRoute(role);
        return NextResponse.redirect(new URL(target, request.url));
      }
    }

    if (pathname.startsWith('/admin/permissions') && !['SUPERADMIN', 'ADMIN'].includes(role)) {
      const target = getHomeRoute(role);
      return NextResponse.redirect(new URL(target, request.url));
    }

    if ((pathname.startsWith('/admin/users') || pathname.startsWith('/admin/companies')) && !['SUPERADMIN', 'ADMIN', 'SUPERVISOR'].includes(role)) {
      const target = getHomeRoute(role);
      return NextResponse.redirect(new URL(target, request.url));
    }

    if (pathname.startsWith('/admin') && !['SUPERADMIN', 'ADMIN', 'SUPERVISOR'].includes(role)) {
      const target = getHomeRoute(role);
      return NextResponse.redirect(new URL(target, request.url));
    }

    if ((pathname.startsWith('/operations') || pathname.startsWith('/clients')) && !['SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR'].includes(role)) {
      const target = getHomeRoute(role);
      return NextResponse.redirect(new URL(target, request.url));
    }

    if (pathname.startsWith('/drivers') && !['SUPERADMIN', 'ADMIN', 'SUPERVISOR'].includes(role)) {
      const target = getHomeRoute(role);
      return NextResponse.redirect(new URL(target, request.url));
    }

    if (pathname.startsWith('/tickets') && !['SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR', 'DRIVER'].includes(role)) {
      const target = getHomeRoute(role);
      return NextResponse.redirect(new URL(target, request.url));
    }

    if (pathname.startsWith('/driver') && !['SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'DRIVER'].includes(role)) {
      const target = getHomeRoute(role);
      return NextResponse.redirect(new URL(target, request.url));
    }
  }

  return response;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)'],
};
