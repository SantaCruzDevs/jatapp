import { NextResponse, type NextRequest } from 'next/server';
import { requireActiveApiUser } from '@/lib/auth/require-active-user';
import { getUserScopedSupabaseClient } from '@/lib/supabase/user-scoped';
import { assertPasswordChangeNotRequired } from '@/lib/services/auth-server';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface RouteParams {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/company/rides/[id]/quote-response
 * Dual Transport (Cookie + Bearer) endpoint for PRIMARY_ADMIN / REQUESTER (D-039)
 * to explicitly ACCEPT or REJECT a Central/map fare quote via respond_corporate_ride_quote_atomic.
 * Never uses service_role; all transactional integrity and locking stay in PostgreSQL.
 */
export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const { id: rideId } = await params;

    const activeCheck = await requireActiveApiUser('api/company/rides/[id]/quote-response', request);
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
      'api/company/rides/[id]/quote-response'
    );

    const pwdCheck = await assertPasswordChangeNotRequired(activeCheck.ctx.userId, supabaseUser);
    if (pwdCheck.blocked) {
      return NextResponse.json(
        { error: pwdCheck.error || 'Debe cambiar su contraseña antes de operar en la plataforma.' },
        { status: 403 }
      );
    }

    if (!rideId || !UUID_REGEX.test(rideId.trim())) {
      return NextResponse.json({ error: 'Identificador de carrera inválido.' }, { status: 400 });
    }

    const body = await request.json().catch(() => ({}));
    const quoteId = typeof body.quote_id === 'string' ? body.quote_id.trim() : '';
    const decision = typeof body.decision === 'string' ? body.decision.trim().toUpperCase() : '';
    const rawReason = typeof body.reason === 'string' ? body.reason.trim() : '';

    if (!quoteId || !UUID_REGEX.test(quoteId)) {
      return NextResponse.json({ error: 'El identificador de cotización (quote_id) es inválido.' }, { status: 400 });
    }

    if (decision !== 'ACCEPT' && decision !== 'REJECT') {
      return NextResponse.json({ error: 'La decisión debe ser ACCEPT o REJECT.' }, { status: 400 });
    }

    if (rawReason.length > 250) {
      return NextResponse.json({ error: 'El motivo no puede superar los 250 caracteres.' }, { status: 400 });
    }

    const { data, error } = await supabaseUser.rpc('respond_corporate_ride_quote_atomic', {
      p_ride_id: rideId.trim(),
      p_quote_id: quoteId,
      p_decision: decision,
      p_reason: rawReason || null,
    });

    if (error) {
      if (error.code === '42501') {
        return NextResponse.json(
          { error: error.message || 'No tiene permisos para responder esta cotización.' },
          { status: 403 }
        );
      }
      return NextResponse.json(
        { error: error.message || 'No se pudo procesar la respuesta de cotización.' },
        { status: 400 }
      );
    }

    const payload = (data || {}) as {
      success?: boolean;
      code?: string;
      error?: string;
      ride_id?: string;
      quote_id?: string;
      decision?: string;
      fare_status?: string;
      ride_status?: string;
      initial_fare?: number;
      total_fare?: number;
      assigned_on_accept?: boolean;
      driver_id?: string | null;
      movil_number?: number | null;
      reservation_outcome?: string;
    };

    if (!payload.success) {
      const code = payload.code || '';
      const status =
        code === 'NOT_FOUND'
          ? 404
          : code === 'QUOTE_EXPIRED'
            ? 410
            : code === 'QUOTE_ALREADY_RESPONDED' || code === 'RIDE_ALREADY_CANCELLED'
              ? 409
              : 400;

      return NextResponse.json(
        {
          success: false,
          code,
          error: payload.error || 'No se pudo procesar la respuesta a la cotización.',
        },
        { status }
      );
    }

    return NextResponse.json(payload, {
      status: 200,
      headers: {
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (err: unknown) {
    console.error('Error en POST /api/company/rides/[id]/quote-response:', err);
    return NextResponse.json(
      { error: `Error interno del servidor: ${(err as Error).message || 'Desconocido'}` },
      { status: 500 }
    );
  }
}
