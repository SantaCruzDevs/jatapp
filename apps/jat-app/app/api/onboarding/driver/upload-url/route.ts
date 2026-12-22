import { NextResponse } from 'next/server';
import { requireOnboardingApplicant } from '@/lib/auth/require-onboarding-applicant';
import {
  ALLOWED_ONBOARDING_MIMES,
  MAX_ONBOARDING_FILE_BYTES,
} from '@/lib/onboarding/driver-request-validation';

const MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/**
 * POST /api/onboarding/driver/upload-url
 * Genera una Signed Upload URL de corta duración en el bucket privado
 * `driver-onboarding-docs` para `driver_photo` o `moto_photo` sobre un borrador DRAFT.
 */
export async function POST(req: Request) {
  const guard = await requireOnboardingApplicant('api/onboarding/driver/upload-url', req);
  if (!guard.ok) return guard.response;

  const { ctx, supabaseAdmin } = guard;

  let body: { kind?: unknown; contentType?: unknown; sizeBytes?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Cuerpo JSON inválido.' }, { status: 400 });
  }

  const kind = typeof body.kind === 'string' ? body.kind.trim() : '';
  if (kind !== 'driver_photo' && kind !== 'moto_photo') {
    return NextResponse.json(
      { error: 'Tipo de documento inválido. Use driver_photo o moto_photo.' },
      { status: 400 }
    );
  }

  const contentType = typeof body.contentType === 'string' ? body.contentType.trim().toLowerCase() : '';
  if (!ALLOWED_ONBOARDING_MIMES.includes(contentType as (typeof ALLOWED_ONBOARDING_MIMES)[number])) {
    return NextResponse.json(
      { error: 'Formato de imagen no permitido. Use JPEG, PNG o WEBP.' },
      { status: 400 }
    );
  }

  const sizeBytes = Number(body.sizeBytes);
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0 || sizeBytes > MAX_ONBOARDING_FILE_BYTES) {
    return NextResponse.json(
      { error: 'El tamaño de la imagen debe ser mayor a 0 y máximo de 5 MB.' },
      { status: 400 }
    );
  }

  const { data: draft, error: draftErr } = await supabaseAdmin
    .from('driver_registration_requests')
    .select('id, status')
    .eq('user_id', ctx.userId)
    .in('status', ['DRAFT', 'PENDING', 'IN_REVIEW'])
    .order('attempt_number', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (draftErr) {
    return NextResponse.json({ error: 'No se pudo verificar el borrador.' }, { status: 500 });
  }

  if (!draft) {
    return NextResponse.json(
      { error: 'Debe iniciar un borrador antes de cargar fotografías.' },
      { status: 404 }
    );
  }

  if (draft.status !== 'DRAFT') {
    return NextResponse.json(
      { error: 'No se pueden reemplazar fotografías después de enviar la solicitud.' },
      { status: 409 }
    );
  }

  const ext = MIME_TO_EXT[contentType];
  const objectPath = `${ctx.userId}/${draft.id}/${kind}.${ext}`;

  const { data: signed, error: signErr } = await supabaseAdmin.storage
    .from('driver-onboarding-docs')
    .createSignedUploadUrl(objectPath, { upsert: true });

  if (signErr || !signed) {
    return NextResponse.json(
      { error: 'No se pudo generar la URL de carga.' },
      { status: 500 }
    );
  }

  const pathField = kind === 'driver_photo' ? 'driver_photo_path' : 'moto_photo_path';
  const { error: updErr } = await supabaseAdmin
    .from('driver_registration_requests')
    .update({ [pathField]: objectPath })
    .eq('id', draft.id)
    .eq('user_id', ctx.userId)
    .eq('status', 'DRAFT');

  if (updErr) {
    return NextResponse.json(
      { error: 'No se pudo asociar la ruta de la fotografía al borrador.' },
      { status: 500 }
    );
  }

  return NextResponse.json({
    requestId: draft.id,
    kind,
    path: objectPath,
    signedUrl: signed.signedUrl,
    token: signed.token,
  });
}
