import { NextRequest, NextResponse } from 'next/server';
import { requireActiveApiUser } from '@/lib/auth/require-active-user';
import { assertPasswordChangeNotRequired } from '@/lib/services/auth-server';
import { createClient as createServerClient } from '@/lib/supabase/server';
import {
  createCompanyInvitation,
  getCompanyUsersAndInvitations,
} from '@/lib/services/company-invitations';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * GET /api/company/invitations
 * Lists members, branches, and invitations for the authenticated PRIMARY_ADMIN's root company.
 */
export async function GET() {
  const activeCheck = await requireActiveApiUser('api/company/invitations');
  if (!activeCheck.ok) return activeCheck.response;

  const result = await getCompanyUsersAndInvitations();
  if (result.error || !result.data) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }

  return NextResponse.json({
    success: true,
    ...result.data,
  });
}

/**
 * POST /api/company/invitations
 * Issues a single-use corporate invitation (72h TTL, SHA-256 hashed in DB).
 */
export async function POST(request: NextRequest) {
  const activeCheck = await requireActiveApiUser('api/company/invitations');
  if (!activeCheck.ok) return activeCheck.response;

  const supabase = await createServerClient();
  const pwdCheck = await assertPasswordChangeNotRequired(activeCheck.ctx.userId, supabase);
  if (pwdCheck.blocked) {
    return NextResponse.json(
      { error: pwdCheck.error || 'Debe cambiar su contraseña antes de operar en la plataforma.' },
      { status: 403 }
    );
  }

  const body = await request.json().catch(() => ({}));
  const invitedEmail = typeof body.invited_email === 'string' ? body.invited_email.trim().toLowerCase() : '';
  const corporateRole = body.corporate_role;
  const rawBranchIds = Array.isArray(body.branch_ids) ? body.branch_ids : [];
  const invitedFullName =
    typeof body.invited_full_name === 'string' ? body.invited_full_name.trim() : null;
  const invitedPhone =
    typeof body.invited_phone === 'string' ? body.invited_phone.trim() : null;

  if (!invitedEmail || !invitedEmail.includes('@')) {
    return NextResponse.json(
      { error: 'Debe proporcionar un correo electrónico válido para la invitación.' },
      { status: 400 }
    );
  }

  if (invitedFullName && invitedFullName.length > 120) {
    return NextResponse.json(
      { error: 'El nombre completo opcional no debe superar 120 caracteres.' },
      { status: 400 }
    );
  }

  if (invitedPhone && invitedPhone.length > 30) {
    return NextResponse.json(
      { error: 'El teléfono opcional no debe superar 30 caracteres.' },
      { status: 400 }
    );
  }

  if (corporateRole !== 'PRIMARY_ADMIN' && corporateRole !== 'REQUESTER') {
    return NextResponse.json(
      { error: 'Rol corporativo inválido. Solo se permite Administrador principal o Solicitante.' },
      { status: 400 }
    );
  }

  const branchIds = rawBranchIds.filter(
    (id: unknown): id is string => typeof id === 'string' && UUID_REGEX.test(id)
  );

  const result = await createCompanyInvitation({
    invitedEmail,
    corporateRole,
    branchIds,
    invitedFullName,
    invitedPhone,
  });

  if (result.error || !result.data) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }

  return NextResponse.json(
    {
      success: true,
      invitation: result.data,
    },
    { status: 201 }
  );
}
