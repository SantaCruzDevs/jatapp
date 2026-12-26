import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { requireActiveApiUser } from '@/lib/auth/require-active-user';
import { getUserScopedSupabaseClient } from '@/lib/supabase/user-scoped';
import { assertPasswordChangeNotRequired } from '@/lib/services/auth-server';

/**
 * GET /api/company/rides/active-sync
 * Consolidated, read-only Dual Transport endpoint for Android corporate polling (12s).
 * Skips getCorporatePortalContext and static tables; executes a single RLS-scoped RPC
 * (get_corporate_active_rides_sync) returning only non-terminal rides.
 */
export async function GET(request: NextRequest) {
  try {
    const activeCheck = await requireActiveApiUser('api/company/rides/active-sync', request);
    if (!activeCheck.ok) {
      return activeCheck.response;
    }

    if (activeCheck.ctx.role !== 'CLIENT_USER') {
      return NextResponse.json(
        { error: 'Acceso restringido a cuentas corporativas autorizadas.' },
        { status: 403 }
      );
    }

    const supabaseUser = await getUserScopedSupabaseClient(
      activeCheck.ctx.accessToken,
      activeCheck.ctx.transport,
      'api/company/rides/active-sync'
    );

    const pwdCheck = await assertPasswordChangeNotRequired(activeCheck.ctx.userId, supabaseUser);
    if (pwdCheck.blocked) {
      return NextResponse.json(
        { error: pwdCheck.error || 'Debe cambiar su contraseña antes de operar en la plataforma.' },
        { status: 403 }
      );
    }

    const { data, error } = await supabaseUser.rpc('get_corporate_active_rides_sync');

    if (error) {
      if (error.code === '42501') {
        return NextResponse.json(
          { error: 'Acceso corporativo no autorizado.' },
          { status: 403 }
        );
      }
      return NextResponse.json(
        { error: error.message || 'No se pudo sincronizar las carreras activas.' },
        { status: 500 }
      );
    }

    const rides = Array.isArray(data) ? data : [];
    const hash = crypto
      .createHash('sha256')
      .update(`${activeCheck.ctx.userId}:${JSON.stringify(rides)}`)
      .digest('base64url')
      .slice(0, 24);
    const etag = `W/"${hash}"`;

    const ifNoneMatch = request.headers.get('if-none-match');
    if (ifNoneMatch && ifNoneMatch === etag) {
      return new NextResponse(null, {
        status: 304,
        headers: {
          ETag: etag,
          'Cache-Control': 'private, no-store',
          Vary: 'Authorization, Cookie',
        },
      });
    }

    return NextResponse.json(
      {
        success: true,
        server_time: new Date().toISOString(),
        rides,
      },
      {
        status: 200,
        headers: {
          ETag: etag,
          'Cache-Control': 'private, no-store',
          Vary: 'Authorization, Cookie',
        },
      }
    );
  } catch (err: unknown) {
    console.error('Error en GET /api/company/rides/active-sync:', err);
    return NextResponse.json(
      { error: `Error interno del servidor: ${(err as Error).message || 'Desconocido'}` },
      { status: 500 }
    );
  }
}
