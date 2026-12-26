import { NextResponse, type NextRequest } from 'next/server';
import { requireActiveApiUser } from '@/lib/auth/require-active-user';
import { getUserScopedSupabaseClient } from '@/lib/supabase/user-scoped';
import {
  getCorporatePortalContext,
  getCorporateRideDigitalTicket,
} from '@/lib/services/corporate-rides';

interface RouteParams {
  params: Promise<{
    id: string;
  }>;
}

/**
 * GET /api/company/rides/[id]/ticket
 * Dual Transport (Cookie + Bearer) endpoint returning the corporate digital
 * ticket JSON via strict RLS & corporate_tickets_requester_v (D-039, D-053).
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params;

    const activeCheck = await requireActiveApiUser('api/company/rides/[id]/ticket', request);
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
      'api/company/rides/[id]/ticket'
    );

    const context = await getCorporatePortalContext(activeCheck.ctx.userId, supabaseUser);
    if (!context) {
      return NextResponse.json(
        { error: 'Usuario no vinculado a una empresa autorizada.' },
        { status: 403 }
      );
    }

    const result = await getCorporateRideDigitalTicket(
      id,
      context.rootCompanyId,
      context.company,
      supabaseUser
    );

    if (result.notFound) {
      return NextResponse.json(
        { error: 'Comprobante no encontrado o sin permisos de acceso.' },
        { status: 404 }
      );
    }

    if (result.error || !result.ticket) {
      return NextResponse.json(
        { error: result.error || 'No se pudo generar el comprobante digital.' },
        { status: 500 }
      );
    }

    return NextResponse.json(
      {
        success: true,
        ticket: result.ticket,
      },
      {
        status: 200,
        headers: {
          'Cache-Control': 'no-store',
        },
      }
    );
  } catch (err: unknown) {
    console.error('Error en GET /api/company/rides/[id]/ticket:', err);
    return NextResponse.json(
      { error: `Error interno del servidor: ${(err as Error).message || 'Desconocido'}` },
      { status: 500 }
    );
  }
}
