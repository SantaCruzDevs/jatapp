import { NextRequest, NextResponse } from 'next/server';
import { requireActiveApiUser } from '@/lib/auth/require-active-user';
import { createUserScopedClient } from '@/lib/auth/require-onboarding-applicant';
import { mapOnboardingRpcError } from '@/lib/onboarding/driver-request-validation';
import { canAccessUserManagement } from '@/lib/rbac/user-management';

interface RouteContext {
  params: Promise<{ id: string }>;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST /api/admin/driver-requests/[id]/approve
 * Invoca la RPC atómica public.approve_driver_registration_request(...)
 * usando el JWT del administrador autenticado. Exige zona obligatoria (D2).
 */
export async function POST(req: NextRequest, context: RouteContext) {
  const auth = await requireActiveApiUser('api/admin/driver-requests/[id]/approve', req);
  if (!auth.ok) return auth.response;

  const { ctx } = auth;
  if (!canAccessUserManagement(ctx.role)) {
    return NextResponse.json(
      { error: 'Permiso denegado: Su rol no puede aprobar solicitudes de motoqueros.' },
      { status: 403 }
    );
  }

  const { id } = await context.params;
  if (!id || !UUID_REGEX.test(id)) {
    return NextResponse.json({ error: 'Identificador de solicitud inválido.' }, { status: 400 });
  }

  let body: { zone?: unknown; movil_mode?: unknown; movil_number?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Cuerpo JSON inválido.' }, { status: 400 });
  }

  const zone = typeof body.zone === 'string' ? body.zone.trim() : '';
  if (zone.length < 2 || zone.length > 100) {
    return NextResponse.json(
      { error: 'Debe seleccionar o ingresar una zona operativa válida (2 a 100 caracteres).' },
      { status: 400 }
    );
  }

  const movilMode = typeof body.movil_mode === 'string' ? body.movil_mode.trim().toLowerCase() : 'auto';
  if (movilMode !== 'auto' && movilMode !== 'manual') {
    return NextResponse.json(
      { error: 'El modo de asignación de móvil debe ser auto o manual.' },
      { status: 400 }
    );
  }

  let movilNumber: number | null = null;
  if (movilMode === 'manual') {
    const parsed = Number(body.movil_number);
    if (!Number.isInteger(parsed) || parsed < 1) {
      return NextResponse.json(
        { error: 'El número de móvil manual debe ser un entero positivo mayor o igual a 1.' },
        { status: 400 }
      );
    }
    movilNumber = parsed;
  }

  const userClient = await createUserScopedClient(ctx);
  const { data, error } = await userClient.rpc('approve_driver_registration_request', {
    p_request_id: id,
    p_zone: zone,
    p_movil_mode: movilMode,
    p_movil_number: movilNumber,
  });

  if (error) {
    const mapped = mapOnboardingRpcError(error.message || '');
    return NextResponse.json({ error: mapped.error }, { status: mapped.status });
  }

  return NextResponse.json(data);
}
