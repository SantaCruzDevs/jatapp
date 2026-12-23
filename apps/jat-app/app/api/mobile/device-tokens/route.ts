import { NextResponse, type NextRequest } from 'next/server';
import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { requireActiveApiUser } from '@/lib/auth/require-active-user';
import { createClient as createServerClient } from '@/lib/supabase/server';
import { assertSafeSupabaseUrl } from '@/lib/supabase/env-guard';

const registerTokenSchema = z.object({
  fcm_token: z.string().trim().min(10, 'Token FCM inválido.'),
  platform: z.string().trim().optional().default('android'),
  device_id: z.string().trim().max(255).optional().nullable(),
  installation_id: z.string().trim().min(8).max(128).optional().nullable(),
  takeover: z.boolean().optional().default(false),
});

const deactivateTokenSchema = z
  .object({
    fcm_token: z.string().trim().min(10, 'Token FCM inválido.').optional().nullable(),
    installation_id: z.string().trim().min(8).max(128).optional().nullable(),
  })
  .refine(
    (v) => Boolean(v.fcm_token || v.installation_id),
    { message: 'Se requiere fcm_token o installation_id.' }
  );

async function getUserScopedSupabaseClient(accessToken: string | null, transport: 'bearer' | 'cookie') {
  if (transport === 'bearer' && accessToken) {
    const supabaseUrl = assertSafeSupabaseUrl(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      'api/mobile/device-tokens:bearer'
    );
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!anonKey) {
      throw new Error('Missing NEXT_PUBLIC_SUPABASE_ANON_KEY');
    }

    return createSupabaseClient(supabaseUrl, anonKey, {
      global: {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      },
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    });
  }

  return createServerClient();
}

export async function POST(req: NextRequest) {
  const auth = await requireActiveApiUser('api/mobile/device-tokens:POST', req);
  if (!auth.ok) return auth.response;

  if (auth.ctx.role !== 'DRIVER') {
    return NextResponse.json(
      { error: 'Permiso denegado: solo el rol DRIVER puede registrar dispositivos.' },
      { status: 403 }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Cuerpo JSON inválido.' }, { status: 400 });
  }

  const parsed = registerTokenSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Datos inválidos.' },
      { status: 400 }
    );
  }

  const normalizedPlatform = parsed.data.platform.toLowerCase();
  if (normalizedPlatform !== 'android') {
    return NextResponse.json(
      { error: 'Plataforma no soportada en piloto: solo se admite android.' },
      { status: 400 }
    );
  }

  const supabaseUser = await getUserScopedSupabaseClient(auth.ctx.accessToken, auth.ctx.transport);
  const { data, error } = await supabaseUser.rpc('register_device_token_atomic', {
    p_fcm_token: parsed.data.fcm_token,
    p_platform: 'android',
    p_device_id: parsed.data.device_id ?? null,
    p_installation_id: parsed.data.installation_id ?? null,
    p_takeover: parsed.data.takeover,
  });

  if (error) {
    const status = error.code === '42501' ? 403 : 400;
    const msgLower = error.message.toLowerCase();
    const errorCode =
      status === 403 && msgLower.includes('instalación no coincide')
        ? 'INSTALLATION_MISMATCH'
        : status === 403 && msgLower.includes('otro usuario activo')
          ? 'TOKEN_OWNED_BY_OTHER_ACTIVE_USER'
          : undefined;
    return NextResponse.json(
      {
        error: error.message,
        ...(errorCode ? { code: errorCode } : {}),
      },
      { status }
    );
  }

  return NextResponse.json({ success: true, data }, { status: 200 });
}

export async function DELETE(req: NextRequest) {
  const auth = await requireActiveApiUser('api/mobile/device-tokens:DELETE', req);
  if (!auth.ok) return auth.response;

  if (auth.ctx.role !== 'DRIVER') {
    return NextResponse.json(
      { error: 'Permiso denegado: solo el rol DRIVER puede revocar dispositivos.' },
      { status: 403 }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Cuerpo JSON inválido.' }, { status: 400 });
  }

  const parsed = deactivateTokenSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Datos inválidos.' },
      { status: 400 }
    );
  }

  const supabaseUser = await getUserScopedSupabaseClient(auth.ctx.accessToken, auth.ctx.transport);
  const { data, error } = await supabaseUser.rpc('deactivate_device_token_atomic', {
    p_fcm_token: parsed.data.fcm_token ?? null,
    p_installation_id: parsed.data.installation_id ?? null,
  });

  if (error) {
    const status = error.code === '42501' ? 403 : 400;
    return NextResponse.json({ error: error.message }, { status });
  }

  return NextResponse.json({ success: true, data }, { status: 200 });
}
