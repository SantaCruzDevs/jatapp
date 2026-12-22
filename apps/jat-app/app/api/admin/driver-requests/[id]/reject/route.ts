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
 * POST /api/admin/driver-requests/[id]/reject
 * Invoca la RPC public.reject_driver_registration_request(...)
 * exigiendo motivo obligatorio de 10 a 500 caracteres.
 */
export async function POST(req: NextRequest, context: RouteContext) {
  const auth = await requireActiveApiUser('api/admin/driver-requests/[id]/reject', req);
  if (!auth.ok) return auth.response;

  const { ctx } = auth;
  if (!canAccessUserManagement(ctx.role)) {
    return NextResponse.json(
      { error: 'Permiso denegado: Su rol no puede rechazar solicitudes de motoqueros.' },
      { status: 403 }
    );
  }

  const { id } = await context.params;
  if (!id || !UUID_REGEX.test(id)) {
    return NextResponse.json({ error: 'Identificador de solicitud inválido.' }, { status: 400 });
  }

  let body: { reason?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Cuerpo JSON inválido.' }, { status: 400 });
  }

  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (reason.length < 10 || reason.length > 500) {
    return NextResponse.json(
      { error: 'El motivo del rechazo es obligatorio y debe tener entre 10 y 500 caracteres.' },
      { status: 400 }
    );
  }

  const userClient = await createUserScopedClient(ctx);
  const { data, error } = await userClient.rpc('reject_driver_registration_request', {
    p_request_id: id,
    p_reason: reason,
  });

  if (error) {
    const mapped = mapOnboardingRpcError(error.message || '');
    return NextResponse.json({ error: mapped.error }, { status: mapped.status });
  }

  return NextResponse.json(data);
}
