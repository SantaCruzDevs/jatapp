import { createClient as createServerClient } from '@/lib/supabase/server';

export interface CompanyMemberBranchRow {
  id: string;
  branch_company_id: string;
  granted_at: string;
}

export interface CompanyMemberRow {
  id: string;
  profile_id: string;
  company_id: string;
  root_company_id: string | null;
  customer_id: string | null;
  corporate_role: 'PRIMARY_ADMIN' | 'REQUESTER' | 'LEGACY_SHARED';
  is_active: boolean;
  created_at: string;
  full_name: string | null;
  phone: string | null;
  email: string | null;
  branches: CompanyMemberBranchRow[];
}

export interface CompanyInvitationRow {
  id: string;
  root_company_id: string;
  invited_email: string;
  invited_full_name: string | null;
  invited_phone: string | null;
  corporate_role: 'PRIMARY_ADMIN' | 'REQUESTER';
  status: 'PENDING' | 'ACCEPTED' | 'REVOKED' | 'EXPIRED';
  expires_at: string;
  accepted_at: string | null;
  created_at: string;
  branches: { branch_company_id: string }[];
}

function mapCorporateRpcError(
  err: { code?: string; message?: string } | null | undefined,
  context: string
): { message: string; status: number } {
  console.error(`[${context}] RPC error:`, { code: err?.code, message: err?.message });
  const raw = String(err?.message || '').toUpperCase();
  const code = err?.code;

  if (raw.includes('UNAUTHORIZED')) {
    return { message: 'Sesión no válida o expirada.', status: 401 };
  }
  if (raw.includes('CORPORATE_ADMIN_REQUIRED') || raw.includes('PRIMARY_ADMIN_REQUIRED')) {
    return { message: 'Solo el Administrador principal activo puede realizar esta operación.', status: 403 };
  }
  if (raw.includes('CROSS_COMPANY_ACCESS_DENIED')) {
    return { message: 'No tiene permisos para administrar usuarios de otra empresa.', status: 403 };
  }
  if (raw.includes('SELF_MODIFICATION_FORBIDDEN')) {
    return { message: 'No puede modificar ni desactivar su propia cuenta desde esta vista.', status: 403 };
  }
  if (raw.includes('TARGET_MUST_BE_REQUESTER')) {
    return { message: 'Solo se pueden editar cuentas con rol Solicitante.', status: 403 };
  }
  if (raw.includes('MULTIPLE_ACTIVE_MEMBERSHIPS')) {
    return { message: 'Conflicto en la vinculación empresarial del usuario.', status: 409 };
  }
  if (raw.includes('ROOT_COMPANY_INACTIVE')) {
    return { message: 'La empresa corporativa no se encuentra activa.', status: 403 };
  }
  if (raw.includes('COMPANY_USER_NOT_FOUND') || raw.includes('INVITATION_NOT_FOUND') || code === 'P0404') {
    return { message: 'El registro solicitado no existe o no está disponible.', status: 404 };
  }
  if (raw.includes('FULL_NAME_REQUIRED')) {
    return { message: 'El nombre completo es obligatorio.', status: 400 };
  }
  if (raw.includes('INVALID_BRANCH_FOR_COMPANY')) {
    return { message: 'Una o más sucursales seleccionadas no pertenecen a su empresa o están inactivas.', status: 400 };
  }
  if (raw.includes('INVALID_INVITED_EMAIL')) {
    return { message: 'Debe proporcionar un correo electrónico válido.', status: 400 };
  }
  if (raw.includes('INVALID_CORPORATE_ROLE')) {
    return { message: 'El rol corporativo seleccionado no es válido.', status: 400 };
  }
  if (code === '42501') {
    return { message: 'No posee permisos suficientes para realizar esta operación.', status: 403 };
  }
  if (code === '22023' || code === '23505') {
    return { message: 'Los datos enviados no son válidos o generan un conflicto.', status: 400 };
  }
  return { message: 'No se pudo completar la operación solicitada. Intente nuevamente.', status: 500 };
}

export interface CompanyBranchOption {
  id: string;
  business_name: string;
  trade_name: string | null;
  parent_company_id: string | null;
}

async function resolvePrimaryAdminScope() {
  const supabase = await createServerClient();
  const {
    data: { user },
    error: authErr,
  } = await supabase.auth.getUser();

  if (authErr || !user) {
    return { error: 'Sesión no válida o expirada.', status: 401 as const };
  }

  const { data: membership } = await supabase
    .from('company_users')
    .select('id, company_id, root_company_id, corporate_role, is_active')
    .eq('profile_id', user.id)
    .eq('is_active', true)
    .maybeSingle();

  if (!membership || membership.corporate_role !== 'PRIMARY_ADMIN') {
    return {
      error: 'Solo el Administrador Principal activo puede gestionar usuarios e invitaciones.',
      status: 403 as const,
    };
  }

  const rootCompanyId =
    (membership.root_company_id as string | null) || membership.company_id;

  return { supabase, user, rootCompanyId, error: null, status: 200 as const };
}

export async function getCompanyUsersAndInvitations(): Promise<{
  data: {
    rootCompanyId: string;
    members: CompanyMemberRow[];
    invitations: CompanyInvitationRow[];
    branches: CompanyBranchOption[];
  } | null;
  error: string | null;
  status: number;
}> {
  const scope = await resolvePrimaryAdminScope();
  if (scope.error || !scope.supabase || !scope.rootCompanyId) {
    return { data: null, error: scope.error, status: scope.status };
  }

  const { supabase } = scope;

  const { data: rpcData, error: rpcErr } = await supabase.rpc(
    'get_company_users_and_invitations_atomic'
  );

  if (rpcErr || !rpcData || typeof rpcData !== 'object') {
    const mapped = mapCorporateRpcError(rpcErr, 'getCompanyUsersAndInvitations');
    return {
      data: null,
      error: mapped.message,
      status: mapped.status,
    };
  }

  const payload = rpcData as {
    root_company_id?: string;
    members?: CompanyMemberRow[];
    invitations?: Array<
      Omit<CompanyInvitationRow, 'branches'> & {
        branches?: { branch_company_id: string }[];
      }
    >;
    branches?: CompanyBranchOption[];
  };

  const members: CompanyMemberRow[] = Array.isArray(payload.members)
    ? payload.members.map((m) => ({
        id: m.id,
        profile_id: m.profile_id,
        company_id: m.company_id,
        root_company_id: m.root_company_id || null,
        customer_id: m.customer_id || null,
        corporate_role: m.corporate_role,
        is_active: Boolean(m.is_active),
        created_at: m.created_at,
        full_name: m.full_name || null,
        phone: m.phone || null,
        email: m.email || null,
        branches: Array.isArray(m.branches) ? m.branches : [],
      }))
    : [];

  const invitations: CompanyInvitationRow[] = Array.isArray(payload.invitations)
    ? payload.invitations.map((inv) => ({
        id: inv.id,
        root_company_id: inv.root_company_id,
        invited_email: inv.invited_email,
        invited_full_name: inv.invited_full_name || null,
        invited_phone: inv.invited_phone || null,
        corporate_role: inv.corporate_role,
        status: inv.status,
        expires_at: inv.expires_at,
        accepted_at: inv.accepted_at,
        created_at: inv.created_at,
        branches: Array.isArray(inv.branches) ? inv.branches : [],
      }))
    : [];

  const branches: CompanyBranchOption[] = Array.isArray(payload.branches)
    ? payload.branches
    : [];

  return {
    data: {
      rootCompanyId: payload.root_company_id || scope.rootCompanyId,
      members,
      invitations,
      branches,
    },
    error: null,
    status: 200,
  };
}

export async function createCompanyInvitation(params: {
  invitedEmail: string;
  corporateRole: 'PRIMARY_ADMIN' | 'REQUESTER';
  branchIds?: string[];
  invitedFullName?: string | null;
  invitedPhone?: string | null;
}) {
  const scope = await resolvePrimaryAdminScope();
  if (scope.error || !scope.supabase) {
    return { data: null, error: scope.error, status: scope.status };
  }

  const { data, error } = await scope.supabase.rpc('create_company_invitation_atomic', {
    p_invited_email: params.invitedEmail,
    p_corporate_role: params.corporateRole,
    p_branch_ids: params.branchIds && params.branchIds.length > 0 ? params.branchIds : null,
    p_invited_full_name: params.invitedFullName?.trim() || null,
    p_invited_phone: params.invitedPhone?.trim() || null,
  });

  if (error) {
    const mapped = mapCorporateRpcError(error, 'createCompanyInvitation');
    return { data: null, error: mapped.message, status: mapped.status };
  }

  const payload = data as {
    id?: string;
    invitation_id?: string;
    root_company_id: string;
    invited_email: string;
    invited_full_name?: string | null;
    invited_phone?: string | null;
    corporate_role: string;
    status?: string;
    expires_at: string;
    raw_token: string;
  };

  return {
    data: {
      invitation_id: payload.invitation_id || payload.id || '',
      root_company_id: payload.root_company_id,
      invited_email: payload.invited_email,
      invited_full_name: payload.invited_full_name || null,
      invited_phone: payload.invited_phone || null,
      corporate_role: payload.corporate_role,
      status: payload.status || 'PENDING',
      expires_at: payload.expires_at,
      invite_path: `/auth/accept-invitation#token=${payload.raw_token}`,
    },
    error: null,
    status: 201,
  };
}

export async function revokeCompanyInvitation(invitationId: string) {
  const scope = await resolvePrimaryAdminScope();
  if (scope.error || !scope.supabase) {
    return { data: null, error: scope.error, status: scope.status };
  }

  const { data, error } = await scope.supabase.rpc('revoke_company_invitation_atomic', {
    p_invitation_id: invitationId,
  });

  if (error) {
    const mapped = mapCorporateRpcError(error, 'revokeCompanyInvitation');
    return { data: null, error: mapped.message, status: mapped.status };
  }

  return { data, error: null, status: 200 };
}

export async function updateCompanyRequester(params: {
  companyUserId: string;
  fullName: string;
  phone?: string | null;
  branchIds: string[];
  isActive: boolean;
  reason?: string | null;
}) {
  const scope = await resolvePrimaryAdminScope();
  if (scope.error || !scope.supabase) {
    return { data: null, error: scope.error, status: scope.status };
  }

  const { data, error } = await scope.supabase.rpc('update_company_requester_atomic', {
    p_company_user_id: params.companyUserId,
    p_full_name: params.fullName,
    p_phone: params.phone?.trim() || null,
    p_branch_ids: params.branchIds,
    p_is_active: params.isActive,
    p_reason: params.reason?.trim() || null,
  });

  if (error) {
    const mapped = mapCorporateRpcError(error, 'updateCompanyRequester');
    return { data: null, error: mapped.message, status: mapped.status };
  }

  return { data, error: null, status: 200 };
}
