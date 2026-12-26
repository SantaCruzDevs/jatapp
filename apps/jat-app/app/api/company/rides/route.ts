import { NextResponse, type NextRequest } from 'next/server';
import { requireActiveApiUser } from '@/lib/auth/require-active-user';
import { getUserScopedSupabaseClient } from '@/lib/supabase/user-scoped';
import { assertPasswordChangeNotRequired } from '@/lib/services/auth-server';
import {
  createCorporateRide,
  getCorporatePortalContext,
  getCompanyRides,
  CreateCorporateRideParams,
} from '@/lib/services/corporate-rides';
import { resolveLaPazDateRange } from '@/lib/dates/la-paz-range';

/**
 * POST /api/company/rides
 * Secure endpoint for corporate users to request an express ride.
 * Enforces server-side authentication, password change barrier,
 * mandatory field validations, contractual pricing recovery,
 * and favorite driver assignment through existing atomic RPCs.
 */
export async function POST(request: NextRequest) {
  try {
    // 1. Authenticate requester & verify active account / non-revoked JWT (Dual Transport)
    const activeCheck = await requireActiveApiUser('api/company/rides', request);
    if (!activeCheck.ok) return activeCheck.response;

    const supabaseUser = await getUserScopedSupabaseClient(
      activeCheck.ctx.accessToken,
      activeCheck.ctx.transport,
      'api/company/rides:POST'
    );

    // 2. Enforce mandatory password change guardrail
    const pwdCheck = await assertPasswordChangeNotRequired(activeCheck.ctx.userId, supabaseUser);
    if (pwdCheck.blocked) {
      return NextResponse.json(
        { error: pwdCheck.error || 'Debe cambiar su contraseña antes de operar en la plataforma.' },
        { status: 403 }
      );
    }

    // 3. Parse and strictly validate request payload
    const body = await request.json().catch(() => ({}));

    const pickupAddress = typeof body.pickup_address === 'string' ? body.pickup_address.trim() : '';
    const destinationAddress = typeof body.destination_address === 'string' ? body.destination_address.trim() : '';
    const cargoDescription = typeof body.cargo_description === 'string' ? body.cargo_description.trim() : '';
    const rawDeliveryNotes = typeof body.delivery_notes === 'string' ? body.delivery_notes.trim() : '';
    let recipientName = typeof body.recipient_name === 'string' ? body.recipient_name.trim() : '';
    let observations = typeof body.observations === 'string' ? body.observations.trim() : '';
    const paymentMethod = body.payment_method;

    // Gracefully support unified delivery notes field if recipient or observations is omitted
    if (rawDeliveryNotes && (!recipientName || !observations)) {
      const dotMatch = rawDeliveryNotes.match(/^([^.]+)\.\s*([\s\S]+)$/);
      const newlineMatch = rawDeliveryNotes.match(/^([^\n]+)\n\s*([\s\S]+)$/);
      const dashMatch = rawDeliveryNotes.match(/^([^-;]+)[-;]\s*([\s\S]+)$/);

      if (dotMatch && dotMatch[1].trim() && dotMatch[2].trim()) {
        recipientName = recipientName || dotMatch[1].trim();
        observations = observations || dotMatch[2].trim();
      } else if (newlineMatch && newlineMatch[1].trim() && newlineMatch[2].trim()) {
        recipientName = recipientName || newlineMatch[1].trim();
        observations = observations || newlineMatch[2].trim();
      } else if (dashMatch && dashMatch[1].trim() && dashMatch[2].trim()) {
        recipientName = recipientName || dashMatch[1].trim();
        observations = observations || dashMatch[2].trim();
      } else {
        recipientName = recipientName || rawDeliveryNotes;
        observations = observations || rawDeliveryNotes;
      }
    }

    if (!pickupAddress) {
      return NextResponse.json(
        { error: 'La dirección de recojo (origen) es obligatoria y no puede estar vacía.' },
        { status: 400 }
      );
    }

    if (!destinationAddress) {
      return NextResponse.json(
        { error: 'La dirección de entrega (destino) es obligatoria y no puede estar vacía.' },
        { status: 400 }
      );
    }

    if (!cargoDescription) {
      return NextResponse.json(
        { error: 'La descripción del contenido del envío es obligatoria.' },
        { status: 400 }
      );
    }

    if (!recipientName) {
      return NextResponse.json(
        { error: 'El nombre y contacto del destinatario son obligatorios.' },
        { status: 400 }
      );
    }

    if (!observations) {
      return NextResponse.json(
        { error: 'Las instrucciones u observaciones de entrega son obligatorias.' },
        { status: 400 }
      );
    }

    if (!paymentMethod || !['Efectivo', 'QR', 'Ticket'].includes(paymentMethod)) {
      return NextResponse.json(
        { error: 'La forma de pago seleccionada es inválida. Debe ser Efectivo, QR o Ticket.' },
        { status: 400 }
      );
    }

    // 4. Delegate to authoritative backend creation service
    const serviceParams: CreateCorporateRideParams = {
      company_id: typeof body.company_id === 'string' && body.company_id.trim() ? body.company_id.trim() : null,
      pickup_address: pickupAddress,
      destination_address: destinationAddress,
      cargo_type: typeof body.cargo_type === 'string' ? body.cargo_type.trim() : null,
      cargo_description: cargoDescription,
      recipient_name: recipientName,
      observations: observations,
      destination_id: typeof body.destination_id === 'string' && body.destination_id.trim() ? body.destination_id.trim() : null,
      preferred_driver_id: typeof body.preferred_driver_id === 'string' && body.preferred_driver_id.trim() ? body.preferred_driver_id.trim() : null,
      customer_id: typeof body.customer_id === 'string' && body.customer_id.trim() ? body.customer_id.trim() : null,
      requester_person: typeof body.requester_person === 'string' ? body.requester_person.trim() : undefined,
      payment_method: paymentMethod,
    };

    const result = await createCorporateRide(activeCheck.ctx.userId, serviceParams, supabaseUser);

    if (result.error || !result.ride) {
      return NextResponse.json(
        { error: result.error || 'No se pudo registrar la solicitud de carrera.' },
        { status: 400 }
      );
    }

    const { ride, fare_status, is_contractual, matched_destination_label, favorite_assignment } = result;

    let successMessage: string;
    if (fare_status === 'confirmed') {
      if (favorite_assignment?.assigned) {
        successMessage = `Carrera ${ride.ride_code} registrada exitosamente y asignada a su Móvil favorito #${favorite_assignment.movil_number} (${favorite_assignment.driver_name || 'Conductor'}). Tarifa pactada: Bs. ${Number(ride.total_fare).toFixed(2)}.`;
      } else if (favorite_assignment && !favorite_assignment.assigned) {
        successMessage = `Carrera ${ride.ride_code} registrada con tarifa pactada Bs. ${Number(ride.total_fare).toFixed(2)}. El chofer favorito seleccionado no se encontraba disponible; la Central asignará un móvil a la brevedad.`;
      } else {
        successMessage = `Carrera ${ride.ride_code} registrada exitosamente con tarifa contractual pactada Bs. ${Number(ride.total_fare).toFixed(2)}. Pendiente de despacho por Central.`;
      }
    } else {
      if (favorite_assignment?.reserved) {
        successMessage = `Carrera ${ride.ride_code} registrada con ruta fuera de convenio. Reserva temporal (10 min) para Móvil #${favorite_assignment.movil_number} registrada. La Central cotizará la tarifa para su aceptación.`;
      } else if (favorite_assignment && !favorite_assignment.reserved) {
        successMessage = `Carrera ${ride.ride_code} registrada con ruta fuera de convenio. El motoquero favorito seleccionado no pudo reservarse en este momento; la Central asignará un móvil tras su aceptación de tarifa.`;
      } else {
        successMessage = `Carrera ${ride.ride_code} registrada exitosamente con tarifa pendiente de cotización por Central. Un operador cotizará la tarifa para su aceptación.`;
      }
    }

    return NextResponse.json({
      success: true,
      message: successMessage,
      ride,
      fare_status,
      is_contractual,
      matched_destination_label,
      favorite_assignment,
    });
  } catch (err: unknown) {
    console.error('Error en POST /api/company/rides:', err);
    return NextResponse.json(
      { error: `Error interno del servidor: ${(err as Error).message || 'Desconocido'}` },
      { status: 500 }
    );
  }
}

/**
 * GET /api/company/rides
 * Returns paginated, server-filtered rides belonging to the authenticated company/requester.
 */
export async function GET(request: NextRequest) {
  try {
    const activeCheck = await requireActiveApiUser('api/company/rides', request);
    if (!activeCheck.ok) {
      return activeCheck.response;
    }

    const supabaseUser = await getUserScopedSupabaseClient(
      activeCheck.ctx.accessToken,
      activeCheck.ctx.transport,
      'api/company/rides:GET'
    );

    const context = await getCorporatePortalContext(activeCheck.ctx.userId, supabaseUser);
    if (!context) {
      return NextResponse.json(
        { error: 'Usuario no vinculado a una empresa autorizada.' },
        { status: 403 }
      );
    }

    const sp = request.nextUrl.searchParams;
    const statusParam = sp.get('status') || 'all';
    if (!['all', 'active', 'completed', 'cancelled'].includes(statusParam)) {
      return NextResponse.json(
        { error: 'Filtro de estado inválido.' },
        { status: 400 }
      );
    }

    const pageRaw = sp.get('page');
    const pageSizeRaw = sp.get('pageSize');
    const page = pageRaw ? Number(pageRaw) : 1;
    const pageSize = pageSizeRaw ? Number(pageSizeRaw) : 20;

    if (!Number.isInteger(page) || page < 1) {
      return NextResponse.json({ error: 'Número de página inválido.' }, { status: 400 });
    }
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 50) {
      return NextResponse.json({ error: 'Tamaño de página inválido (1-50).' }, { status: 400 });
    }

    let dateRange: { startIso: string; endExclusiveIso: string } | null = null;
    try {
      dateRange = resolveLaPazDateRange({
        period: sp.get('period'),
        date: sp.get('date'),
        month: sp.get('month'),
        year: sp.get('year'),
        semester: sp.get('semester'),
        from: sp.get('from'),
        to: sp.get('to'),
      });
    } catch (dateErr: unknown) {
      return NextResponse.json(
        { error: (dateErr as Error).message || 'Parámetros de fecha inválidos.' },
        { status: 400 }
      );
    }

    const result = await getCompanyRides(
      context.rootCompanyId,
      {
        page,
        pageSize,
        status: statusParam as 'all' | 'active' | 'completed' | 'cancelled',
        search: sp.get('q') || '',
        dateRange,
      },
      supabaseUser
    );

    if (result.error) {
      return NextResponse.json(
        { error: result.error },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      company: {
        id: context.company.id,
        business_name: context.company.business_name,
        trade_name: context.company.trade_name,
      },
      corporate_role: context.corporateRole,
      rides: result.data || [],
      pagination: {
        page: result.page,
        pageSize: result.pageSize,
        totalCount: result.totalCount,
        unfilteredTotalCount: result.unfilteredTotalCount,
        totalPages: result.totalPages,
      },
    });
  } catch (err: unknown) {
    console.error('Error en GET /api/company/rides:', err);
    return NextResponse.json(
      { error: `Error interno del servidor: ${(err as Error).message || 'Desconocido'}` },
      { status: 500 }
    );
  }
}
