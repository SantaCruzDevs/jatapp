import { NextResponse, type NextRequest } from 'next/server';
import { requireActiveApiUser } from '@/lib/auth/require-active-user';

export async function GET(request: NextRequest) {
  const auth = await requireActiveApiUser('api/auth/me', request);
  if (!auth.ok) {
    return auth.response;
  }

  const { data: profile, error: profileErr } = await auth.supabaseAdmin
    .from('profiles')
    .select(
      'id, full_name, phone, role, avatar_url, is_active, must_change_password, token_valid_after, created_at, updated_at'
    )
    .eq('id', auth.ctx.userId)
    .maybeSingle();

  if (profileErr || !profile) {
    return NextResponse.json(
      { error: 'No se pudo obtener el perfil del usuario autenticado.' },
      { status: 404 }
    );
  }

  return NextResponse.json(
    {
      authenticated: true,
      user: {
        id: auth.ctx.userId,
        role: auth.ctx.role,
      },
      profile,
    },
    {
      status: 200,
      headers: {
        'Cache-Control': 'no-store',
      },
    }
  );
}
