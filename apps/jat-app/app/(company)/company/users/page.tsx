import React from 'react';
import Topbar from '@/components/layout/Topbar';
import { createClient } from '@/lib/supabase/server';
import { redirect } from 'next/navigation';
import Link from 'next/link';
import { Users, ArrowLeft, UserCheck, Mail, AlertCircle } from 'lucide-react';
import { Company } from '@/types/database.types';
import { getCompanyUsersAndInvitations } from '@/lib/services/company-invitations';
import { getCorporateRoleLabel } from '@/lib/i18n/corporate-labels';
import CompanyUsersClient from './CompanyUsersClient';

export default async function CompanyUsersPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect('/login');
  }

  // Resolve active linked company via company_users using auth.uid()
  const { data: linkData } = await supabase
    .from('company_users')
    .select('company_id, root_company_id, corporate_role, is_active, companies:companies!company_users_company_id_fkey(*)')
    .eq('profile_id', user.id)
    .eq('is_active', true)
    .maybeSingle();

  if (!linkData || linkData.corporate_role === 'LEGACY_SHARED') {
    redirect('/login');
  }

  // D-046 / D-047: /company/users management is exclusive to PRIMARY_ADMIN
  if (linkData.corporate_role !== 'PRIMARY_ADMIN') {
    redirect('/company/account');
  }

  const company = (linkData.companies as unknown) as Company | undefined;
  const companyDisplayName = company?.trade_name || company?.business_name || 'Cuenta Corporativa';

  const [{ data: profile }, usersDataRes] = await Promise.all([
    supabase.from('profiles').select('full_name, role').eq('id', user.id).single(),
    getCompanyUsersAndInvitations(),
  ]);

  const initialMembers = usersDataRes.data?.members || [];
  const initialInvitations = usersDataRes.data?.invitations || [];
  const branches = usersDataRes.data?.branches || [];

  return (
    <div className="flex-1 flex flex-col min-h-screen bg-[#0F172A]">
      <Topbar
        title="Usuarios & Solicitantes"
        subtitle={`Empresa: ${companyDisplayName} — Gestión de accesos corporativos`}
      />

      <main className="p-4 sm:p-6 lg:p-8 max-w-5xl space-y-6">
        <Link
          href="/company/account"
          className="inline-flex items-center gap-2 text-xs text-slate-400 hover:text-white transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Volver a Mi Cuenta</span>
        </Link>

        {/* Section Header Banner */}
        <div className="bg-gradient-to-r from-[#1E293B] to-slate-900 border border-[#334155] rounded-2xl p-6 shadow-xl flex items-start gap-4">
          <div className="p-3.5 bg-sky-500/10 border border-sky-500/30 text-sky-400 rounded-2xl flex-shrink-0">
            <Users className="w-7 h-7" />
          </div>
          <div className="space-y-1">
            <h2 className="text-lg font-bold text-white font-heading">
              Personal Corporativo e Invitaciones
            </h2>
            <p className="text-xs text-slate-300 leading-relaxed">
              Administración de cuentas autorizadas, emisión de invitaciones de un solo uso (72h) y revocación para{' '}
              <strong>{companyDisplayName}</strong>.
            </p>
          </div>
        </div>

        {/* Current Authenticated Member Card */}
        <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-6 space-y-4">
          <div className="flex items-center justify-between border-b border-[#334155] pb-3">
            <h3 className="text-sm font-bold text-white font-heading uppercase tracking-wider flex items-center gap-2">
              <UserCheck className="w-4 h-4 text-emerald-400" />
              <span>Usuario Actual Conectado</span>
            </h3>
            <span className="text-[10px] font-semibold text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-2.5 py-0.5 rounded-full">
              Vinculado a {companyDisplayName}
            </span>
          </div>

          <div className="bg-[#0F172A] border border-[#334155] rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div>
                <span className="text-sm font-bold text-white block">
                  {profile?.full_name || 'Usuario Corporativo'}
                </span>
                <span className="text-xs text-slate-400 flex items-center gap-1.5 mt-0.5">
                  <Mail className="w-3 h-3 text-slate-500" />
                  {user.email}
                </span>
              </div>
            </div>

            <div className="text-left sm:text-right">
              <span className="text-[10px] font-semibold text-[#FDDE12] uppercase tracking-wider block">
                Rol Corporativo
              </span>
              <span className="text-xs font-semibold text-slate-300">
                {getCorporateRoleLabel('PRIMARY_ADMIN')}
              </span>
            </div>
          </div>
        </div>

        {usersDataRes.error || !usersDataRes.data ? (
          <div
            role="alert"
            className="bg-rose-950/50 border border-rose-500/40 rounded-2xl p-6 text-rose-200 space-y-2"
          >
            <div className="flex items-center gap-2 font-bold text-sm text-rose-300">
              <AlertCircle className="w-4 h-4 flex-shrink-0" />
              <span>Error al cargar personal e invitaciones de {companyDisplayName}</span>
            </div>
            <p className="text-xs text-rose-200/90">
              {usersDataRes.error || 'No se pudo obtener la información administrativa desde el servidor.'}
            </p>
          </div>
        ) : (
          <CompanyUsersClient
            initialMembers={initialMembers}
            initialInvitations={initialInvitations}
            branches={branches}
            companyDisplayName={companyDisplayName}
          />
        )}
      </main>
    </div>
  );
}
