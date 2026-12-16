import { type NextRequest } from 'next/server';
import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import { requireActiveApiUser } from '@/lib/auth/require-active-user';
import { assertSafeSupabaseUrl } from '@/lib/supabase/env-guard';

const CENTRAL_ROLES = new Set(['SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR']);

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

  if (!CENTRAL_ROLES.has(auth.ctx.role)) {
    return new Response(JSON.stringify({ error: 'Rol no autorizado para Realtime.' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    });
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

  const realtimeClient = createSupabaseClient(supabaseUrl, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  realtimeClient.realtime.setAuth(auth.ctx.accessToken);

  const encoder = new TextEncoder();
  let closed = false;
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  let channel: ReturnType<typeof realtimeClient.channel> | null = null;

  const stream = new ReadableStream({
    start(controller) {
      const send = (payload: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        } catch {
          closed = true;
        }
      };

      channel = realtimeClient
        .channel(`sse-rides-${auth.ctx.userId}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'rides' },
          (payload) => {
            send({
              type: 'postgres_changes',
              eventType: payload.eventType,
              new: payload.new,
              old: payload.old,
            });
          }
        )
        .subscribe((status) => {
          send({ type: 'status', status });
        });

      heartbeat = setInterval(() => {
        if (!closed) {
          try {
            controller.enqueue(encoder.encode(': keepalive\n\n'));
          } catch {
            closed = true;
          }
        }
      }, 25000);

      request.signal.addEventListener('abort', () => {
        closed = true;
        if (heartbeat) clearInterval(heartbeat);
        if (channel) realtimeClient.removeChannel(channel);
        try {
          controller.close();
        } catch {
          // Stream already closed
        }
      });
    },
    cancel() {
      closed = true;
      if (heartbeat) clearInterval(heartbeat);
      if (channel) realtimeClient.removeChannel(channel);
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
