import { createClient as createServerClient } from '@/lib/supabase/server';

export interface CompanyMemberRow {
  id: string;
  profile_id: string;
  company_id: string;
  corporate_role: 'PRIMARY_ADMIN' | 'REQUESTER' | 'LEGACY_SHARED';
  is_active: boolean;
  created_at: string;
  full_name: string | null;
}

export interface CompanyInvitationRow {
  id: string;
  root_company_id: string;
  invited_email: string;
  corporate_role: 'PRIMARY_ADMIN' | 'REQUESTER';
  status: 'PENDING' | 'ACCEPTED' | 'REVOKED' | 'EXPIRED';
  expires_at: string;
  accepted_at: string | null;
  created_at: string;
  branches: { branch_company_id: string }[];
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
    const code = rpcErr?.code;
    return {
      data: null,
      error: rpcErr?.message || 'Error al consultar miembros e invitaciones corporativas.',
      status: code === '42501' ? 403 : 500,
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
        corporate_role: m.corporate_role,
        is_active: Boolean(m.is_active),
        created_at: m.created_at,
        full_name: m.full_name || null,
      }))
    : [];

  const invitations: CompanyInvitationRow[] = Array.isArray(payload.invitations)
    ? payload.invitations.map((inv) => ({
        id: inv.id,
        root_company_id: inv.root_company_id,
        invited_email: inv.invited_email,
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
}) {
  const scope = await resolvePrimaryAdminScope();
  if (scope.error || !scope.supabase) {
    return { data: null, error: scope.error, status: scope.status };
  }

  const { data, error } = await scope.supabase.rpc('create_company_invitation_atomic', {
    p_invited_email: params.invitedEmail,
    p_corporate_role: params.corporateRole,
    p_branch_ids: params.branchIds && params.branchIds.length > 0 ? params.branchIds : null,
  });

  if (error) {
    const status = error.code === '42501' ? 403 : 400;
    return { data: null, error: error.message, status };
  }

  const payload = data as {
    invitation_id: string;
    root_company_id: string;
    invited_email: string;
    corporate_role: string;
    status: string;
    expires_at: string;
    raw_token: string;
  };

  return {
    data: {
      invitation_id: payload.invitation_id,
      root_company_id: payload.root_company_id,
      invited_email: payload.invited_email,
      corporate_role: payload.corporate_role,
      status: payload.status,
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
    const status =
      error.code === '42501' ? 403 : error.code === 'P0404' ? 404 : 400;
    return { data: null, error: error.message, status };
  }

  return { data, error: null, status: 200 };
}
