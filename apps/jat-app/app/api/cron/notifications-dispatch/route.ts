import { NextResponse, type NextRequest } from 'next/server';
import { createValidatedAdminClient } from '@/lib/supabase/env-guard';
import { dispatchNotificationOutboxBatch, isValidCronSecret } from '@/lib/services/fcm-dispatcher';

async function handleDispatch(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  const cronSecret = process.env.CRON_SECRET;

  if (!isValidCronSecret(authHeader, cronSecret)) {
    return NextResponse.json(
      { success: false, error: 'No autorizado: Cabecera CRON_SECRET inválida o ausente.' },
      { status: 401 }
    );
  }

  let supabaseAdmin;
  try {
    supabaseAdmin = createValidatedAdminClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.SUPABASE_SERVICE_ROLE_KEY,
      'api/cron/notifications-dispatch'
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Configuración de servidor inválida.';
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }

  const result = await dispatchNotificationOutboxBatch(supabaseAdmin, { batchSize: 25 });
  if (!result.configured) {
    return NextResponse.json(
      { success: false, skipped: true, reason: 'FIREBASE_NOT_CONFIGURED', error: result.error },
      { status: 503 }
    );
  }

  if (!result.ok) {
    return NextResponse.json({ success: false, error: result.error }, { status: 500 });
  }

  return NextResponse.json({ success: true, ...result }, { status: 200 });
}

export async function POST(req: NextRequest) {
  return handleDispatch(req);
}

export async function GET(req: NextRequest) {
  return handleDispatch(req);
}
