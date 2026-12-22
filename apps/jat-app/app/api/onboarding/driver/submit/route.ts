import { NextResponse } from 'next/server';
import {
  createUserScopedClient,
  requireOnboardingApplicant,
} from '@/lib/auth/require-onboarding-applicant';
import { mapOnboardingRpcError } from '@/lib/onboarding/driver-request-validation';

/**
 * POST /api/onboarding/driver/submit
 * Invoca public.submit_driver_registration_request(p_request_id) como el
 * solicitante autenticado (auth.uid()). La RPC es la autoridad transaccional final.
 */
export async function POST(req: Request) {
  const guard = await requireOnboardingApplicant('api/onboarding/driver/submit', req);
  if (!guard.ok) return guard.response;

  const { ctx, supabaseAdmin } = guard;

  let body: { requestId?: unknown } = {};
  try {
    body = (await req.json()) as { requestId?: unknown };
  } catch {
    body = {};
  }

  let requestId = typeof body.requestId === 'string' ? body.requestId.trim() : '';

  if (!requestId) {
    const { data: openDraft, error: draftErr } = await supabaseAdmin
      .from('driver_registration_requests')
      .select('id, status')
      .eq('user_id', ctx.userId)
      .in('status', ['DRAFT', 'PENDING', 'IN_REVIEW'])
      .order('attempt_number', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (draftErr) {
      return NextResponse.json({ error: 'No se pudo localizar el borrador.' }, { status: 500 });
    }
    if (!openDraft) {
      return NextResponse.json({ error: 'No existe una solicitud abierta para enviar.' }, { status: 404 });
    }
    if (openDraft.status !== 'DRAFT') {
      return NextResponse.json({ error: 'La solicitud ya fue enviada previamente.' }, { status: 409 });
    }
    requestId = openDraft.id;
  }

  const userClient = await createUserScopedClient(ctx);
  const { data, error } = await userClient.rpc('submit_driver_registration_request', {
    p_request_id: requestId,
  });

  if (error) {
    const mapped = mapOnboardingRpcError(error.message || '');
    return NextResponse.json({ error: mapped.error }, { status: mapped.status });
  }

  return NextResponse.json(data);
}
