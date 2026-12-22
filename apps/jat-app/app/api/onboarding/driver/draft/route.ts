import { NextResponse } from 'next/server';
import { requireOnboardingApplicant } from '@/lib/auth/require-onboarding-applicant';
import { DriverDraftInput, sanitizeDraftPayload } from '@/lib/onboarding/driver-request-validation';

/**
 * PUT /api/onboarding/driver/draft
 * Crea o actualiza el borrador (DRAFT) de onboarding del solicitante autenticado.
 * Si el último intento fue REJECTED, crea un nuevo intento (attempt_number + 1)
 * preservando el historial anterior (D-066).
 */
export async function PUT(req: Request) {
  const guard = await requireOnboardingApplicant('api/onboarding/driver/draft', req);
  if (!guard.ok) return guard.response;

  const { ctx, supabaseAdmin } = guard;

  let body: DriverDraftInput;
  try {
    body = (await req.json()) as DriverDraftInput;
  } catch {
    return NextResponse.json({ error: 'Cuerpo JSON inválido.' }, { status: 400 });
  }

  const sanitized = sanitizeDraftPayload(body);
  if (!sanitized.ok) {
    return NextResponse.json({ error: sanitized.error }, { status: 400 });
  }

  const { data: latest, error: fetchErr } = await supabaseAdmin
    .from('driver_registration_requests')
    .select('id, status, attempt_number')
    .eq('user_id', ctx.userId)
    .order('attempt_number', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (fetchErr) {
    return NextResponse.json({ error: 'No se pudo consultar su solicitud actual.' }, { status: 500 });
  }

  if (latest && (latest.status === 'PENDING' || latest.status === 'IN_REVIEW' || latest.status === 'APPROVED')) {
    return NextResponse.json(
      { error: 'Su solicitud ya fue enviada o aprobada y no puede modificarse.' },
      { status: 409 }
    );
  }

  if (latest && latest.status === 'DRAFT') {
    const { data: updated, error: updErr } = await supabaseAdmin
      .from('driver_registration_requests')
      .update(sanitized.data)
      .eq('id', latest.id)
      .eq('user_id', ctx.userId)
      .eq('status', 'DRAFT')
      .select(
        'id, attempt_number, previous_request_id, status, full_name, national_id, birth_date, phone, blood_type, driver_photo_path, moto_photo_path, moto_brand, moto_model, moto_displacement_cc, moto_plate, emergency_contact_name, emergency_contact_phone, emergency_contact_relation, updated_at'
      )
      .single();

    if (updErr) {
      return NextResponse.json({ error: 'No se pudo actualizar el borrador.' }, { status: 500 });
    }

    return NextResponse.json({ success: true, request: updated });
  }

  const nextAttempt = latest ? latest.attempt_number + 1 : 1;
  const previousRequestId = latest && latest.status === 'REJECTED' ? latest.id : null;

  const { data: inserted, error: insErr } = await supabaseAdmin
    .from('driver_registration_requests')
    .insert({
      user_id: ctx.userId,
      attempt_number: nextAttempt,
      previous_request_id: previousRequestId,
      status: 'DRAFT',
      ...sanitized.data,
    })
    .select(
      'id, attempt_number, previous_request_id, status, full_name, national_id, birth_date, phone, blood_type, driver_photo_path, moto_photo_path, moto_brand, moto_model, moto_displacement_cc, moto_plate, emergency_contact_name, emergency_contact_phone, emergency_contact_relation, updated_at'
    )
    .single();

  if (insErr) {
    if (insErr.code === '23505') {
      return NextResponse.json({ error: 'Ya existe un borrador o solicitud abierta.' }, { status: 409 });
    }
    return NextResponse.json({ error: 'No se pudo crear el borrador.' }, { status: 500 });
  }

  return NextResponse.json({ success: true, request: inserted }, { status: 201 });
}
