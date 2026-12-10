import { NextRequest, NextResponse } from 'next/server';
import { requireActiveApiUser } from '@/lib/auth/require-active-user';
import { assertPasswordChangeNotRequired } from '@/lib/services/auth-server';
import { createClient as createServerClient } from '@/lib/supabase/server';
import { updateCompanyRequester } from '@/lib/services/company-invitations';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * PATCH /api/company/users/[id]
 * Updates a corporate REQUESTER (full_name, phone, branch_ids, is_active)
 * strictly for the authenticated active PRIMARY_ADMIN's root company.
 */
export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const activeCheck = await requireActiveApiUser('api/company/users/[id]');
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
  const companyUserId = typeof id === 'string' ? id.trim() : '';
  if (!UUID_REGEX.test(companyUserId)) {
    return NextResponse.json(
      { error: 'Identificador de miembro inválido.' },
      { status: 400 }
    );
  }

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    return NextResponse.json(
      { error: 'Cuerpo de solicitud inválido.' },
      { status: 400 }
    );
  }

  const fullName = typeof body.full_name === 'string' ? body.full_name.trim() : '';
  if (!fullName || fullName.length > 120) {
    return NextResponse.json(
      { error: 'El nombre completo es obligatorio y no debe superar 120 caracteres.' },
      { status: 400 }
    );
  }

  const rawPhone = body.phone;
  if (rawPhone !== undefined && rawPhone !== null && typeof rawPhone !== 'string') {
    return NextResponse.json(
      { error: 'El número de teléfono debe ser texto válido.' },
      { status: 400 }
    );
  }
  const phone = typeof rawPhone === 'string' ? rawPhone.trim() : null;
  if (phone && phone.length > 30) {
    return NextResponse.json(
      { error: 'El número de teléfono no debe superar 30 caracteres.' },
      { status: 400 }
    );
  }

  if (typeof body.is_active !== 'boolean') {
    return NextResponse.json(
      { error: 'El estado de la cuenta (activo/inactivo) es obligatorio.' },
      { status: 400 }
    );
  }

  const rawBranchIds = body.branch_ids;
  if (!Array.isArray(rawBranchIds)) {
    return NextResponse.json(
      { error: 'La lista de sucursales autorizadas es inválida.' },
      { status: 400 }
    );
  }

  const branchIds: string[] = [];
  for (const item of rawBranchIds) {
    if (typeof item !== 'string' || !UUID_REGEX.test(item.trim())) {
      return NextResponse.json(
        { error: 'Uno o más identificadores de sucursal son inválidos.' },
        { status: 400 }
      );
    }
    branchIds.push(item.trim());
  }

  const rawReason = body.reason;
  if (rawReason !== undefined && rawReason !== null && typeof rawReason !== 'string') {
    return NextResponse.json(
      { error: 'El motivo debe ser texto válido.' },
      { status: 400 }
    );
  }
  const reason = typeof rawReason === 'string' ? rawReason.trim().slice(0, 240) : null;

  const result = await updateCompanyRequester({
    companyUserId,
    fullName,
    phone,
    branchIds,
    isActive: body.is_active,
    reason,
  });

  if (result.error || !result.data) {
    return NextResponse.json(
      { error: result.error || 'No se pudo actualizar el usuario corporativo.' },
      { status: result.status }
    );
  }

  return NextResponse.json({
    success: true,
    member: result.data,
  });
}
