import { NextRequest, NextResponse } from 'next/server';
import { requireActiveApiUser } from '@/lib/auth/require-active-user';
import { assertPasswordChangeNotRequired } from '@/lib/services/auth-server';
import { createClient as createServerClient } from '@/lib/supabase/server';
import { revokeCompanyInvitation } from '@/lib/services/company-invitations';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * DELETE /api/company/invitations/[id]
 * Revokes a pending invitation within the authenticated PRIMARY_ADMIN's root company.
 */
export async function DELETE(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const activeCheck = await requireActiveApiUser('api/company/invitations/[id]');
  if (!activeCheck.ok) return activeCheck.response;

  const supabase = await createServerClient();
  const pwdCheck = await assertPasswordChangeNotRequired(activeCheck.ctx.userId, supabase);
  if (pwdCheck.blocked) {
    return NextResponse.json(
      { error: pwdCheck.error || 'Debe cambiar su contraseña antes de operar en la plataforma.' },
      { status: 403 }
    );
  }

  const { id } = await context.params;
  if (!id || !UUID_REGEX.test(id)) {
    return NextResponse.json({ error: 'ID de invitación inválido.' }, { status: 400 });
  }

  const result = await revokeCompanyInvitation(id);
  if (result.error) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }

  return NextResponse.json({
    success: true,
    ...(result.data as Record<string, unknown>),
  });
}
