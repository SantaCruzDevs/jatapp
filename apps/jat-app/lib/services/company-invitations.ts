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

  const { supabase, rootCompanyId } = scope;

  const [membersRes, invitationsRes, branchesRes] = await Promise.all([
    supabase
      .from('company_users')
      .select('id, profile_id, company_id, corporate_role, is_active, created_at, profiles:profiles!company_users_profile_id_fkey(full_name)')
      .eq('root_company_id', rootCompanyId)
      .order('created_at', { ascending: true }),
    supabase
      .from('company_invitations')
      .select(
        'id, root_company_id, invited_email, corporate_role, status, expires_at, accepted_at, created_at, company_invitation_branches(branch_company_id)'
      )
      .eq('root_company_id', rootCompanyId)
      .order('created_at', { ascending: false })
      .limit(50),
    supabase
      .from('companies')
      .select('id, business_name, trade_name, parent_company_id')
      .or(`id.eq.${rootCompanyId},parent_company_id.eq.${rootCompanyId}`)
      .eq('status', 'active')
      .order('business_name', { ascending: true }),
  ]);

  if (membersRes.error) {
    return { data: null, error: membersRes.error.message, status: 500 };
  }
  if (invitationsRes.error) {
    return { data: null, error: invitationsRes.error.message, status: 500 };
  }

  const members: CompanyMemberRow[] = (membersRes.data || []).map((m) => ({
    id: m.id,
    profile_id: m.profile_id,
    company_id: m.company_id,
    corporate_role: m.corporate_role as CompanyMemberRow['corporate_role'],
    is_active: Boolean(m.is_active),
    created_at: m.created_at,
    full_name: (m.profiles as unknown as { full_name?: string | null } | null)?.full_name || null,
  }));

  const invitations: CompanyInvitationRow[] = (invitationsRes.data || []).map((inv) => ({
    id: inv.id,
    root_company_id: inv.root_company_id,
    invited_email: inv.invited_email,
    corporate_role: inv.corporate_role as 'PRIMARY_ADMIN' | 'REQUESTER',
    status: inv.status as CompanyInvitationRow['status'],
    expires_at: inv.expires_at,
    accepted_at: inv.accepted_at,
    created_at: inv.created_at,
    branches: (inv.company_invitation_branches as unknown as { branch_company_id: string }[]) || [],
  }));

  return {
    data: {
      rootCompanyId,
      members,
      invitations,
      branches: (branchesRes.data || []) as CompanyBranchOption[],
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
