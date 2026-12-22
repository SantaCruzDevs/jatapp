import { NextRequest, NextResponse } from 'next/server';
import { requireActiveApiUser } from '@/lib/auth/require-active-user';
import { canAccessUserManagement } from '@/lib/rbac/user-management';

interface RouteContext {
  params: Promise<{ id: string }>;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * GET /api/admin/driver-requests/[id]
 * Retorna detalle completo de la solicitud, historial de intentos del mismo solicitante,
 * zonas reales en uso y Signed Read URLs de corta duración (90s) para las 2 fotografías.
 */
export async function GET(req: NextRequest, context: RouteContext) {
  const auth = await requireActiveApiUser('api/admin/driver-requests/[id]', req);
  if (!auth.ok) return auth.response;

  const { ctx, supabaseAdmin } = auth;
  if (!canAccessUserManagement(ctx.role)) {
    return NextResponse.json(
      { error: 'Permiso denegado: Su rol no tiene acceso al detalle de solicitudes.' },
      { status: 403 }
    );
  }

  const { id } = await context.params;
  if (!id || !UUID_REGEX.test(id)) {
    return NextResponse.json({ error: 'Identificador de solicitud inválido.' }, { status: 400 });
  }

  const { data: requestRow, error: reqErr } = await supabaseAdmin
    .from('driver_registration_requests')
    .select(
      'id, user_id, requested_role, attempt_number, previous_request_id, status, full_name, national_id, birth_date, phone, blood_type, driver_photo_path, moto_photo_path, moto_brand, moto_model, moto_displacement_cc, moto_plate, emergency_contact_name, emergency_contact_phone, emergency_contact_relation, submitted_at, reviewed_by, reviewed_at, rejection_reason, assigned_movil_number, created_at, updated_at'
    )
    .eq('id', id)
    .maybeSingle();

  if (reqErr) {
    return NextResponse.json({ error: 'No se pudo consultar la solicitud.' }, { status: 500 });
  }
  if (!requestRow) {
    return NextResponse.json({ error: 'Solicitud de registro no encontrada.' }, { status: 404 });
  }

  const [{ data: history }, { data: zoneRows }, driverSigned, motoSigned] = await Promise.all([
    supabaseAdmin
      .from('driver_registration_requests')
      .select('id, attempt_number, status, submitted_at, reviewed_at, rejection_reason, assigned_movil_number, created_at')
      .eq('user_id', requestRow.user_id)
      .order('attempt_number', { ascending: false }),
    supabaseAdmin.from('drivers').select('zone').not('zone', 'is', null),
    requestRow.driver_photo_path
      ? supabaseAdmin.storage.from('driver-onboarding-docs').createSignedUrl(requestRow.driver_photo_path, 90)
      : Promise.resolve({ data: null, error: null }),
    requestRow.moto_photo_path
      ? supabaseAdmin.storage.from('driver-onboarding-docs').createSignedUrl(requestRow.moto_photo_path, 90)
      : Promise.resolve({ data: null, error: null }),
  ]);

  const availableZones = Array.from(
    new Set(
      (zoneRows || [])
        .map((r) => (typeof r.zone === 'string' ? r.zone.trim() : ''))
        .filter((z) => z.length >= 2)
    )
  ).sort((a, b) => a.localeCompare(b, 'es'));

  return NextResponse.json({
    request: requestRow,
    history: history ?? [],
    availableZones,
    attachments: {
      driverPhotoUrl: driverSigned.data?.signedUrl ?? null,
      motoPhotoUrl: motoSigned.data?.signedUrl ?? null,
      expiresInSeconds: 90,
    },
  });
}
