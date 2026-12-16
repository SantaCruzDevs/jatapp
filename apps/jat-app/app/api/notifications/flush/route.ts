import { NextResponse, type NextRequest } from 'next/server';
import { requireActiveApiUser } from '@/lib/auth/require-active-user';
import { isSameOriginRequest } from '@/lib/supabase/cookie-options';
import { dispatchNotificationOutboxBatch } from '@/lib/services/fcm-dispatcher';

const CENTRAL_ROLES = new Set(['SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR']);
const FLUSH_COOLDOWN_MS = 2000;
let lastFlushAtMs = 0;

export async function POST(req: NextRequest) {
  if (!isSameOriginRequest(req)) {
    return NextResponse.json(
      { error: 'Solicitud bloqueada por protección CSRF (origen inválido).' },
      { status: 403 }
    );
  }

  const auth = await requireActiveApiUser('api/notifications/flush', req);
  if (!auth.ok) return auth.response;

  if (!CENTRAL_ROLES.has(auth.ctx.role)) {
    return NextResponse.json(
      { error: 'Permiso denegado: solo personal de Central puede ejecutar flush de notificaciones.' },
      { status: 403 }
    );
  }

  const now = Date.now();
  if (now - lastFlushAtMs < FLUSH_COOLDOWN_MS) {
    return NextResponse.json(
      { success: true, skipped: true, reason: 'COOLDOWN' },
      { status: 200 }
    );
  }
  lastFlushAtMs = now;

  let batchSize = 25;
  try {
    const raw = await req.json();
    if (raw && typeof raw === 'object' && 'batch_size' in raw) {
      const requested = Number((raw as { batch_size?: unknown }).batch_size);
      if (Number.isFinite(requested) && requested > 0) {
        batchSize = Math.min(Math.floor(requested), 25);
      }
    }
  } catch {
    // Cuerpo vacío permitido en flush best-effort
  }

  const result = await dispatchNotificationOutboxBatch(auth.supabaseAdmin, { batchSize });
  if (!result.configured) {
    return NextResponse.json(
      { success: false, skipped: true, reason: 'FIREBASE_NOT_CONFIGURED', error: result.error },
      { status: 200 }
    );
  }

  if (!result.ok) {
    return NextResponse.json({ success: false, error: result.error }, { status: 500 });
  }

  return NextResponse.json({ success: true, ...result }, { status: 200 });
}
