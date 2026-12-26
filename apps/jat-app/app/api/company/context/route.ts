import { NextResponse, type NextRequest } from 'next/server';
import { requireActiveApiUser } from '@/lib/auth/require-active-user';
import { getUserScopedSupabaseClient } from '@/lib/supabase/user-scoped';
import { assertPasswordChangeNotRequired } from '@/lib/services/auth-server';
import { getCorporatePortalContext } from '@/lib/services/corporate-rides';

/**
 * GET /api/company/context
 * Dual Transport (Cookie + Bearer) endpoint returning the authenticated corporate
 * user's authorized company metadata, corporate role, contract ticket eligibility,
 * contractual destinations, and favorite drivers (strictly via user-scoped RLS).
 */
export async function GET(request: NextRequest) {
  try {
    const activeCheck = await requireActiveApiUser('api/company/context', request);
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
      'api/company/context'
    );

    const pwdCheck = await assertPasswordChangeNotRequired(activeCheck.ctx.userId, supabaseUser);
    if (pwdCheck.blocked) {
      return NextResponse.json(
        { error: pwdCheck.error || 'Debe cambiar su contraseña antes de operar en la plataforma.' },
        { status: 403 }
      );
    }

    const context = await getCorporatePortalContext(activeCheck.ctx.userId, supabaseUser);
    if (!context) {
      return NextResponse.json(
        { error: 'Usuario no vinculado a una empresa autorizada.' },
        { status: 403 }
      );
    }

    if (context.company.status !== 'active') {
      return NextResponse.json(
        {
          error:
            'La cuenta corporativa se encuentra inactiva o suspendida. Comuníquese con la administración de MotoJAT.',
        },
        { status: 403 }
      );
    }

    return NextResponse.json(
      {
        success: true,
        company: {
          id: context.company.id,
          business_name: context.company.business_name,
          trade_name: context.company.trade_name,
          nit: context.company.nit,
          status: context.company.status,
          favorite_drivers_enabled: Boolean(context.company.favorite_drivers_enabled),
        },
        corporateRole: context.corporateRole,
        rootCompanyId: context.rootCompanyId,
        ticketAllowed: context.ticketAllowed,
        contractWarning: context.contractResolution?.warning_message ?? null,
        destinations: context.destinations,
        favoriteDrivers: context.favoriteDrivers,
        favoriteDriversEnabled: context.favoriteDriversEnabled,
        userProfile: {
          id: context.userProfile.id,
          full_name: context.userProfile.full_name,
          phone: context.userProfile.phone,
          role: context.userProfile.role,
        },
      },
      {
        status: 200,
        headers: {
          'Cache-Control': 'no-store',
        },
      }
    );
  } catch (err: unknown) {
    console.error('Error en GET /api/company/context:', err);
    return NextResponse.json(
      { error: `Error interno del servidor: ${(err as Error).message || 'Desconocido'}` },
      { status: 500 }
    );
  }
}
