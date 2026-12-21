import { NextResponse, type NextRequest } from 'next/server';
import { requireActiveApiUser } from '@/lib/auth/require-active-user';

export async function GET(request: NextRequest) {
  const auth = await requireActiveApiUser('api/auth/me', request, {
    includeFullProfile: true,
  });
  if (!auth.ok) {
    return auth.response;
  }

  const profile = auth.ctx.profile;
  if (!profile) {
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
