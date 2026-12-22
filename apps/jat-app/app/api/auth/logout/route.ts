import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { cookies } from 'next/headers';
import { createClient as createServerClient } from '@/lib/supabase/server';
import {
  isHttpsEnvironment,
  isSameOriginRequest,
  withHttpOnlyCookieOptions,
} from '@/lib/supabase/cookie-options';
import { createValidatedAdminClient } from '@/lib/supabase/env-guard';
import {
  decodeJwtIatSeconds,
  decodeJwtSessionId,
  requireActiveApiUser,
} from '@/lib/auth/require-active-user';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function clearWebSessionCookies(request: NextRequest, response: NextResponse) {
  try {
    const supabase = await createServerClient();
    await supabase.auth.signOut({ scope: 'local' });
  } catch {
    // Proceed with cookie cleanup even if GoTrue local signOut fails
  }

  const cookieStore = await cookies();
  const isHttps = isHttpsEnvironment(request.url);
  for (const cookie of cookieStore.getAll()) {
    if (cookie.name.startsWith('sb-')) {
      response.cookies.set(
        cookie.name,
        '',
        withHttpOnlyCookieOptions({ maxAge: 0, path: '/' }, isHttps)
      );
    }
  }
}

/**
 * POST /api/auth/logout
 * Dual Transport (Cookie Web / Bearer móvil D-055):
 * Registra la revocación lógica atómica por session_id + token_valid_after en PostgreSQL
 * y limpia únicamente la sesión local (sin admin.signOut('global')).
 */
export async function POST(request: NextRequest) {
  const authHeader = request.headers.get('authorization')?.trim() || '';
  const hasBearer = /^Bearer\s+/i.test(authHeader);

  if (!hasBearer && !isSameOriginRequest(request)) {
    return NextResponse.json(
      { success: false, error: 'Solicitud CSRF rechazada (origen inválido).' },
      { status: 403 }
    );
  }

  const body = await request.json().catch(() => ({}));
  const rawLogoutId = typeof body?.logoutId === 'string' ? body.logoutId.trim() : '';

  if (rawLogoutId && !UUID_REGEX.test(rawLogoutId)) {
    return NextResponse.json(
      { success: false, error: 'logoutId inválido (se requiere UUID).' },
      { status: 400 }
    );
  }

  const authCheck = await requireActiveApiUser('api/auth/logout', request);
  if (!authCheck.ok) {
    if (!hasBearer) {
      // En Web Cookie, permitir siempre limpiar cookies locales aunque la sesión ya estuviera expirada
      const fallbackResp = NextResponse.json({
        success: true,
        globalRevoked: false,
      });
      await clearWebSessionCookies(request, fallbackResp);
      return fallbackResp;
    }

    // Recuperación idempotente segura ante reintento tras pérdida de respuesta o 503 previo:
    // solo si el JWT sigue siendo auténtico en GoTrue (getUser) y el logoutId ya registrado
    // pertenece exactamente a ese userId, source_session_id y transport.
    if (rawLogoutId) {
      const bearerToken = authHeader.replace(/^Bearer\s+/i, '').trim();
      const sessionId = decodeJwtSessionId(bearerToken);
      if (bearerToken && sessionId) {
        const supabaseAdmin = createValidatedAdminClient(
          process.env.NEXT_PUBLIC_SUPABASE_URL,
          process.env.SUPABASE_SERVICE_ROLE_KEY,
          'api/auth/logout:idempotent-retry'
        );
        const {
          data: { user },
          error: userErr,
        } = await supabaseAdmin.auth.getUser(bearerToken);

        if (!userErr && user) {
          const { data: op } = await supabaseAdmin
            .from('auth_logout_operations')
            .select('user_id, source_session_id, transport, cutoff_at')
            .eq('id', rawLogoutId)
            .maybeSingle();

          if (
            op &&
            op.user_id === user.id &&
            op.source_session_id === sessionId &&
            op.transport === 'bearer'
          ) {
            const opMs = Date.parse(op.cutoff_at);
            const opEpoch = Number.isFinite(opMs) ? Math.floor(opMs / 1000) : 0;
            const nowSec = Math.floor(Date.now() / 1000);
            const deltaSec = opEpoch - nowSec;

            if (deltaSec > 2) {
              return NextResponse.json(
                {
                  success: false,
                  globalRevoked: true,
                  logicalRevoked: true,
                  idempotent: true,
                  retryAfterSeconds: deltaSec,
                  cutoffEpoch: opEpoch,
                  error: 'Sesión revocada con ventana de enfriamiento por desfase temporal.',
                },
                { status: 503, headers: { 'Retry-After': String(deltaSec) } }
              );
            }

            if (deltaSec > 0) {
              const waitMs = Math.max(0, opEpoch * 1000 - Date.now() + 50);
              if (waitMs > 0 && waitMs <= 2100) {
                await new Promise((resolve) => setTimeout(resolve, waitMs));
              }
            }

            return NextResponse.json({
              success: true,
              globalRevoked: true,
              idempotent: true,
              cutoffEpoch: opEpoch,
            });
          }
        }
      }
    }

    return authCheck.response;
  }

  const { ctx, supabaseAdmin } = authCheck;

  const logoutId = rawLogoutId || crypto.randomUUID();
  const iat = decodeJwtIatSeconds(ctx.accessToken);
  const nowSec = Math.floor(Date.now() / 1000);
  const minCutoffSec = Math.max(nowSec, iat ?? 0) + 1;
  const minCutoffIso = new Date(minCutoffSec * 1000).toISOString();

  const { data: rpcData, error: rpcErr } = await supabaseAdmin.rpc(
    'register_global_logout_atomic',
    {
      p_logout_id: logoutId,
      p_user_id: ctx.userId,
      p_min_cutoff: minCutoffIso,
      p_source_session_id: ctx.sessionId,
      p_transport: ctx.transport,
    }
  );

  if (rpcErr || !rpcData || typeof rpcData !== 'object') {
    const status = rpcErr?.code === '42501' ? 403 : 503;
    const errResp = NextResponse.json(
      {
        success: false,
        globalRevoked: false,
        error: rpcErr?.message || 'No se pudo registrar la revocación de sesión.',
      },
      { status }
    );
    if (ctx.transport === 'cookie') {
      await clearWebSessionCookies(request, errResp);
    }
    return errResp;
  }

  const effectiveCutoffRaw = (rpcData as { effective_cutoff?: string }).effective_cutoff;
  const effectiveMs = effectiveCutoffRaw ? Date.parse(effectiveCutoffRaw) : NaN;
  const effectiveEpoch = Number.isFinite(effectiveMs)
    ? Math.floor(effectiveMs / 1000)
    : minCutoffSec;

  const afterRpcNowSec = Math.floor(Date.now() / 1000);
  const deltaSec = effectiveEpoch - afterRpcNowSec;

  if (deltaSec > 2) {
    const cooldownResp = NextResponse.json(
      {
        success: false,
        globalRevoked: true,
        logicalRevoked: true,
        retryAfterSeconds: deltaSec,
        cutoffEpoch: effectiveEpoch,
        error: 'Sesión revocada con ventana de enfriamiento por desfase temporal.',
      },
      { status: 503, headers: { 'Retry-After': String(deltaSec) } }
    );
    if (ctx.transport === 'cookie') {
      await clearWebSessionCookies(request, cooldownResp);
    }
    return cooldownResp;
  }

  if (deltaSec > 0) {
    const waitMs = Math.max(0, effectiveEpoch * 1000 - Date.now() + 50);
    if (waitMs > 0 && waitMs <= 2100) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }

  const response = NextResponse.json({
    success: true,
    globalRevoked: true,
    idempotent: Boolean((rpcData as { idempotent?: boolean }).idempotent),
    cutoffEpoch: effectiveEpoch,
  });

  if (ctx.transport === 'cookie') {
    await clearWebSessionCookies(request, response);
  }

  return response;
}
