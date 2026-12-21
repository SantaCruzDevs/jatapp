import { type NextRequest } from 'next/server';
import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import {
  decodeJwtIatSeconds,
  isTokenIssuedBeforeCutoff,
  requireActiveApiUser,
} from '@/lib/auth/require-active-user';
import { assertSafeSupabaseUrl } from '@/lib/supabase/env-guard';

const CENTRAL_ROLES = new Set(['SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR']);
const ALLOWED_ROLES = new Set([...CENTRAL_ROLES, 'DRIVER']);

const DRIVER_SAFE_FIELDS = [
  'id',
  'ride_code',
  'driver_id',
  'customer_id',
  'company_id',
  'status',
  'created_at',
  'requester_person',
  'origin_address',
  'destination_address',
  'fare_amount',
  'total_fare',
  'surcharge_amount',
  'surcharge_status',
  'surcharge_reason',
  'payment_method',
  'notes',
  'fare_status',
] as const;

function decodeJwtExpSeconds(accessToken: string | null | undefined): number | null {
  if (!accessToken || typeof accessToken !== 'string') return null;
  const parts = accessToken.split('.');
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { exp?: number };
    return typeof payload.exp === 'number' && Number.isFinite(payload.exp) ? payload.exp : null;
  } catch {
    return null;
  }
}

function sanitizeDriverRideRecord(
  record: Record<string, unknown> | null | undefined
): Record<string, unknown> | null {
  if (!record || typeof record !== 'object') return null;
  const out: Record<string, unknown> = {};
  for (const key of DRIVER_SAFE_FIELDS) {
    if (key in record) {
      out[key] = record[key];
    }
  }
  return out;
}

export const dynamic = 'force-dynamic';

/**
 * GET /api/realtime/rides
 * Server-Sent Events bridge for public.rides Realtime updates so browser JS
 * never needs access_token in document.cookie, localStorage, or memory.
 */
export async function GET(request: NextRequest) {
  const auth = await requireActiveApiUser('api/realtime/rides', request);
  if (!auth.ok) {
    return auth.response;
  }

  if (!ALLOWED_ROLES.has(auth.ctx.role)) {
    return new Response(JSON.stringify({ error: 'Rol no autorizado para Realtime.' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  let resolvedDriverId: string | null = null;
  if (auth.ctx.role === 'DRIVER') {
    const { data: driverRow, error: driverErr } = await auth.supabaseAdmin
      .from('drivers')
      .select('id, status')
      .eq('profile_id', auth.ctx.userId)
      .maybeSingle();

    if (driverErr || !driverRow || driverRow.status === 'baja') {
      return new Response(JSON.stringify({ error: 'Conductor no habilitado para Realtime.' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    resolvedDriverId = driverRow.id;
  }

  const supabaseUrl = assertSafeSupabaseUrl(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    'api/realtime/rides'
  );
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!anonKey || !auth.ctx.accessToken) {
    return new Response(JSON.stringify({ error: 'Sesión no disponible.' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const userAccessToken = auth.ctx.accessToken;
  const userId = auth.ctx.userId;
  const userRole = auth.ctx.role;
  const jwtExpSeconds = decodeJwtExpSeconds(userAccessToken);
  const jwtIatSeconds = decodeJwtIatSeconds(userAccessToken);

  const realtimeClient = createSupabaseClient(supabaseUrl, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  realtimeClient.realtime.setAuth(userAccessToken);

  const encoder = new TextEncoder();
  let closed = false;
  let cleaningUp = false;
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  let rotateTimer: ReturnType<typeof setTimeout> | null = null;
  let channel: ReturnType<typeof realtimeClient.channel> | null = null;
  let abortHandler: (() => void) | null = null;
  let heartbeatCount = 0;

  const cleanup = () => {
    if (cleaningUp) return;
    cleaningUp = true;
    closed = true;

    if (heartbeat) {
      clearInterval(heartbeat);
      heartbeat = null;
    }
    if (rotateTimer) {
      clearTimeout(rotateTimer);
      rotateTimer = null;
    }
    if (abortHandler) {
      request.signal.removeEventListener('abort', abortHandler);
      abortHandler = null;
    }

    const activeChannel = channel;
    channel = null;
    if (activeChannel) {
      try {
        void Promise.resolve(realtimeClient.removeChannel(activeChannel)).catch(() => {
          // Ignore async removeChannel errors on teardown
        });
      } catch {
        // Ignore synchronous removeChannel errors on teardown
      }
    }

    try {
      realtimeClient.realtime.disconnect();
    } catch {
      // Ignore realtime socket disconnect errors on teardown
    }
  };

  const stream = new ReadableStream({
    start(controller) {
      const send = (payload: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        } catch {
          cleanup();
        }
      };

      const channelName =
        userRole === 'DRIVER' && resolvedDriverId
          ? `sse-driver-rides-${resolvedDriverId}`
          : `sse-rides-${userId}`;

      const pgFilter =
        userRole === 'DRIVER' && resolvedDriverId
          ? {
              event: '*' as const,
              schema: 'public',
              table: 'rides',
              filter: `driver_id=eq.${resolvedDriverId}`,
            }
          : { event: '*' as const, schema: 'public', table: 'rides' };

      channel = realtimeClient
        .channel(channelName)
        .on('postgres_changes', pgFilter, (payload) => {
          if (userRole === 'DRIVER' && resolvedDriverId) {
            const newRec = payload.new as Record<string, unknown> | null | undefined;
            if (newRec && 'driver_id' in newRec && newRec.driver_id !== resolvedDriverId) {
              return;
            }
            send({
              type: 'postgres_changes',
              eventType: payload.eventType,
              new: sanitizeDriverRideRecord(newRec),
              old: payload.old && typeof payload.old === 'object' ? { id: (payload.old as Record<string, unknown>).id } : null,
            });
            return;
          }

          send({
            type: 'postgres_changes',
            eventType: payload.eventType,
            new: payload.new,
            old: payload.old,
          });
        })
        .subscribe((status) => {
          if (closed || cleaningUp) return;
          send({ type: 'status', status });
          if (status === 'CLOSED' || status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            cleanup();
            try {
              controller.close();
            } catch {
              // Stream already closed
            }
          }
        });

      // Preventive rotation at 240s (< 300s Vercel Hobby maxDuration, prevents stale local WS)
      rotateTimer = setTimeout(() => {
        if (closed) return;
        send({ type: 'status', status: 'ROTATE' });
        cleanup();
        try {
          controller.close();
        } catch {
          // Stream already closed
        }
      }, 240000);

      heartbeat = setInterval(async () => {
        if (closed) return;

        // Check JWT expiration on every heartbeat (25s)
        if (jwtExpSeconds !== null && Math.floor(Date.now() / 1000) >= jwtExpSeconds) {
          send({ type: 'status', status: 'SESSION_REVOKED' });
          cleanup();
          try {
            controller.close();
          } catch {
            // Stream already closed
          }
          return;
        }

        // Revalidate profile active status & token_valid_after every 4 heartbeats (~100s)
        heartbeatCount += 1;
        if (heartbeatCount % 4 === 0) {
          try {
            const { data: profile } = await auth.supabaseAdmin
              .from('profiles')
              .select('is_active, role, token_valid_after')
              .eq('id', userId)
              .maybeSingle();

            if (
              !profile ||
              profile.is_active === false ||
              profile.role !== userRole ||
              isTokenIssuedBeforeCutoff(jwtIatSeconds, profile.token_valid_after)
            ) {
              send({ type: 'status', status: 'SESSION_REVOKED' });
              cleanup();
              try {
                controller.close();
              } catch {
                // Stream already closed
              }
              return;
            }
          } catch {
            // Transient DB check failure does not drop active stream; next check will retry
          }
        }

        if (!closed) {
          try {
            controller.enqueue(encoder.encode(': keepalive\n\n'));
          } catch {
            cleanup();
          }
        }
      }, 25000);

      abortHandler = () => {
        cleanup();
        try {
          controller.close();
        } catch {
          // Stream already closed
        }
      };
      request.signal.addEventListener('abort', abortHandler, { once: true });
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}
