import { NextResponse, type NextRequest } from 'next/server';
import { createServerClient as createSsrClient, type CookieOptions } from '@supabase/ssr';
import { cookies } from 'next/headers';
import { assertSafeSupabaseUrl } from '@/lib/supabase/env-guard';
import { isHttpsEnvironment, withHttpOnlyCookieOptions } from '@/lib/supabase/cookie-options';
import {
  createIdentityAdminClient,
  normalizeLoginIdentifier,
  resolveLoginAliasServerSide,
} from '@/lib/services/corporate-identity';
import {
  extractClientIp,
  getLoginRateLimiter,
} from '@/lib/security/login-rate-limiter';

const GENERIC_AUTH_ERROR = 'Correo/NIT o contraseña incorrectos. Por favor verifique sus datos.';

export async function POST(request: NextRequest) {
  try {
    const clientIp = extractClientIp(request.headers);

    const body = await request.json().catch(() => ({}));
    const rawIdentifier =
      typeof body.identifier === 'string'
        ? body.identifier
        : typeof body.email === 'string'
          ? body.email
          : '';
    const password = typeof body.password === 'string' ? body.password : '';

    if (!rawIdentifier.trim() || !password) {
      return NextResponse.json(
        { success: false, error: 'Debe ingresar su correo o NIT y su contraseña.' },
        { status: 400 }
      );
    }

    const parsedForRateLimit = normalizeLoginIdentifier(rawIdentifier);
    const rateLimitIdKey =
      parsedForRateLimit.type !== 'INVALID'
        ? `${parsedForRateLimit.type}:${parsedForRateLimit.normalized}`
        : `raw:${rawIdentifier.trim().toLowerCase()}`;

    const rateLimiter = getLoginRateLimiter();
    const rateCheck = await rateLimiter.checkAndConsume(clientIp, rateLimitIdKey);
    if (!rateCheck.allowed) {
      if (rateCheck.unavailable) {
        return NextResponse.json(
          {
            success: false,
            error: 'Servicio de autenticación temporalmente no disponible. Intente en unos momentos.',
          },
          {
            status: 503,
            headers: { 'Retry-After': String(rateCheck.retryAfterSeconds) },
          }
        );
      }

      return NextResponse.json(
        {
          success: false,
          error: 'Demasiados intentos fallidos. Por favor espere unos momentos antes de reintentar.',
        },
        {
          status: 429,
          headers: { 'Retry-After': String(rateCheck.retryAfterSeconds) },
        }
      );
    }

    const supabaseAdmin = createIdentityAdminClient('api/auth/login');
    const resolution = await resolveLoginAliasServerSide(supabaseAdmin, rawIdentifier);

    // M-03 Anti-enumeración: en login público, tanto not_found como conflict (NIT ambiguo)
    // devuelven exactamente 401 con el mismo mensaje genérico (sin revelar existencia ni conteo).
    if (resolution.status !== 'resolved') {
      await rateLimiter.recordFailure?.(clientIp, rateLimitIdKey);
      return NextResponse.json(
        { success: false, error: GENERIC_AUTH_ERROR },
        { status: 401 }
      );
    }

    // Autenticar 100% en servidor estableciendo cookies SSR en la respuesta
    const cookieStore = await cookies();
    const rawUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!rawUrl || !supabaseAnonKey) {
      return NextResponse.json(
        { success: false, error: 'Configuración de autenticación incompleta en el servidor.' },
        { status: 503 }
      );
    }
    const supabaseUrl = assertSafeSupabaseUrl(rawUrl, 'api/auth/login');

    const pendingCookies: { name: string; value: string; options: CookieOptions }[] = [];
    const supabaseServer = createSsrClient(supabaseUrl, supabaseAnonKey, {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet: { name: string; value: string; options: CookieOptions }[]) {
          cookiesToSet.forEach((c) => pendingCookies.push(c));
        },
      },
    });

    const { data: authData, error: signInErr } = await supabaseServer.auth.signInWithPassword({
      email: resolution.authEmail,
      password,
    });

    if (signInErr || !authData.user) {
      await rateLimiter.recordFailure?.(clientIp, rateLimitIdKey);
      return NextResponse.json(
        { success: false, error: GENERIC_AUTH_ERROR },
        { status: 401 }
      );
    }

    // Verificar perfil autoritativo e is_active
    const { data: profile, error: profErr } = await supabaseAdmin
      .from('profiles')
      .select('id, full_name, role, avatar_url, is_active, must_change_password')
      .eq('id', authData.user.id)
      .maybeSingle();

    if (profErr || !profile) {
      await supabaseServer.auth.signOut({ scope: 'local' });
      await rateLimiter.recordFailure?.(clientIp, rateLimitIdKey);
      return NextResponse.json(
        { success: false, error: GENERIC_AUTH_ERROR },
        { status: 401 }
      );
    }

    if (profile.is_active === false) {
      await supabaseServer.auth.signOut({ scope: 'local' });
      await rateLimiter.recordFailure?.(clientIp, rateLimitIdKey);
      // M-03 Anti-enumeración: no revelar estado desactivado en endpoint público de login
      return NextResponse.json(
        { success: false, error: GENERIC_AUTH_ERROR },
        { status: 401 }
      );
    }

    // Limpiar únicamente la cubeta ip_id autenticada (sin borrar historial de otras IPs)
    await rateLimiter.clearFailure?.(clientIp, rateLimitIdKey);

    const validRoles = ['SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR', 'DRIVER', 'CLIENT_USER'];
    if (!profile.role || !validRoles.includes(profile.role)) {
      await supabaseServer.auth.signOut({ scope: 'local' });
      await rateLimiter.recordFailure?.(clientIp, rateLimitIdKey);
      return NextResponse.json(
        { success: false, error: GENERIC_AUTH_ERROR },
        { status: 401 }
      );
    }

    const role = profile.role;

    // Respuesta estrictamente sanitizada: NUNCA incluir authEmail ni alias internos (`D-034`)
    const jsonResponse = NextResponse.json({
      success: true,
      role,
      profile: {
        id: profile.id,
        full_name: profile.full_name,
        role: profile.role,
        avatar_url: profile.avatar_url,
        must_change_password: Boolean(profile.must_change_password),
      },
    });

    const isHttps = isHttpsEnvironment(request.url);
    for (const { name, value, options } of pendingCookies) {
      jsonResponse.cookies.set(name, value, withHttpOnlyCookieOptions(options, isHttps));
    }

    return jsonResponse;
  } catch (err: unknown) {
    console.error('[AuthLoginAPI] Error inesperado:', err);
    return NextResponse.json(
      { success: false, error: 'Error al procesar el inicio de sesión. Intente nuevamente.' },
      { status: 500 }
    );
  }
}
