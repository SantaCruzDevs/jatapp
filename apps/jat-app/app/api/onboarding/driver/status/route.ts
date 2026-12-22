import { NextResponse } from 'next/server';
import { requireOnboardingApplicant } from '@/lib/auth/require-onboarding-applicant';

/**
 * GET /api/onboarding/driver/status
 * Retorna el estado actual del expediente de onboarding del solicitante autenticado.
 */
export async function GET(req: Request) {
  const guard = await requireOnboardingApplicant('api/onboarding/driver/status', req);
  if (!guard.ok) return guard.response;

  const { ctx, supabaseAdmin } = guard;

  const { data: requests, error } = await supabaseAdmin
    .from('driver_registration_requests')
    .select(
      'id, attempt_number, previous_request_id, status, full_name, national_id, birth_date, phone, blood_type, driver_photo_path, moto_photo_path, moto_brand, moto_model, moto_displacement_cc, moto_plate, emergency_contact_name, emergency_contact_phone, emergency_contact_relation, submitted_at, reviewed_at, rejection_reason, assigned_movil_number, created_at, updated_at'
    )
    .eq('user_id', ctx.userId)
    .order('attempt_number', { ascending: false })
    .limit(5);

  if (error) {
    return NextResponse.json(
      { error: 'No se pudo consultar el estado de su solicitud.' },
      { status: 500 }
    );
  }

  const latest = requests?.[0] ?? null;

  return NextResponse.json({
    eligible: true,
    userId: ctx.userId,
    email: ctx.email,
    hasRequest: Boolean(latest),
    currentRequest: latest
      ? {
          ...latest,
          has_driver_photo: Boolean(latest.driver_photo_path),
          has_moto_photo: Boolean(latest.moto_photo_path),
        }
      : null,
    canEditDraft: !latest || latest.status === 'DRAFT' || latest.status === 'REJECTED',
    canSubmit: Boolean(latest && latest.status === 'DRAFT'),
    attemptCount: requests?.length ?? 0,
  });
}
