import React from 'react';
import Topbar from '@/components/layout/Topbar';
import { createClient } from '@/lib/supabase/server';
import { redirect } from 'next/navigation';
import Link from 'next/link';
import { 
  Building2, 
  Wallet, 
  FileText, 
  Bike, 
  Users, 
  CheckCircle2, 
  ShieldCheck, 
  MapPin, 
  Phone, 
  Mail, 
  FileCheck2,
  ChevronRight,
  PlusCircle
} from 'lucide-react';
import { Company, EffectiveCompanyContractResolution } from '@/types/database.types';
import { getCorporateRoleLabel, getPlatformRoleLabel } from '@/lib/i18n/corporate-labels';

export default async function CompanyAccountPortalPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) {
    redirect('/login');
  }

  // Resolve active linked company via company_users using auth.uid()
  const { data: linkData } = await supabase
    .from('company_users')
    .select('company_id, corporate_role, is_active, companies:companies!company_users_company_id_fkey(*)')
    .eq('profile_id', user.id)
    .eq('is_active', true)
    .maybeSingle();

  if (!linkData || linkData.corporate_role === 'LEGACY_SHARED') {
    redirect('/login');
  }

  const isPrimaryAdmin = linkData.corporate_role === 'PRIMARY_ADMIN';
  const company = (linkData.companies as unknown) as Company | undefined;
  const companyDisplayName = company?.trade_name || company?.business_name || 'Cuenta Corporativa';

  let contractResolution: EffectiveCompanyContractResolution | null = null;
  if (company?.id) {
    const { data: resRows } = await supabase.rpc('resolve_effective_company_contract', {
      p_company_id: company.id,
    });
    contractResolution = (Array.isArray(resRows) ? resRows[0] : resRows) as EffectiveCompanyContractResolution | null;
  }
  const ticketAllowed = Boolean(contractResolution?.ticket_allowed);

  return (
    <div className="flex-1 flex flex-col min-h-screen bg-[#0F172A]">
      <Topbar
        title={`Portal Empresa — ${companyDisplayName}`}
        subtitle="Inicio y estado general de la cuenta corporativa"
      />

      <main className="p-4 sm:p-6 lg:p-8 max-w-5xl space-y-6">
        {/* Banner Welcome & Identity */}
        <div className="bg-gradient-to-r from-[#1E293B] to-slate-900 border border-[#334155] rounded-2xl p-6 shadow-xl flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center gap-4 min-w-0">
            <div className="p-3.5 bg-[#FDDE12]/10 border border-[#FDDE12]/30 text-[#FDDE12] rounded-2xl flex-shrink-0">
              <Building2 className="w-8 h-8" />
            </div>
            <div className="min-w-0">
              <h2 className="text-xl font-bold text-white font-heading truncate">
                {companyDisplayName}
              </h2>
              {company?.trade_name && company?.business_name && company.trade_name !== company.business_name && (
                <p className="text-xs text-slate-400 truncate">
                  Razón Social: {company.business_name}
                </p>
              )}
              <div className="flex flex-wrap items-center gap-2 mt-1 text-xs text-slate-400">
                <span>NIT: <strong className="text-slate-300">{company?.nit || 'No registrado'}</strong></span>
                <span>•</span>
                <span>Estado: <span className="text-emerald-400 font-semibold uppercase">{company?.status || 'Activo'}</span></span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 px-4 py-2 rounded-xl font-semibold self-start md:self-auto flex-shrink-0">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            <span>Acceso Autorizado</span>
          </div>
        </div>

        {/* Corporate Status Grid */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-5 space-y-2">
            <div className="flex items-center justify-between text-slate-400">
              <span className="text-xs font-semibold uppercase tracking-wider">Modalidad Comercial</span>
              <FileCheck2 className="w-4 h-4 text-[#FDDE12]" />
            </div>
            <div className="text-lg font-bold text-white font-heading">
              {ticketAllowed ? 'Vales / Tickets' : 'Efectivo / QR'}
            </div>
            <p className="text-[11px] text-slate-400">
              {ticketAllowed
                ? contractResolution?.contract_source === 'INHERITED'
                  ? `Habilitado mediante convenio heredado de matriz (${contractResolution.contract_number || 'Activo'}).`
                  : contractResolution?.contract_status === 'expired_operative'
                  ? 'Habilitado bajo prórroga operativa activa.'
                  : 'Empresa habilitada para carreras con modalidad de crédito ticket.'
                : 'Servicios abonados al contado mediante efectivo o código QR.'}
            </p>
          </div>

          <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-5 space-y-2">
            <div className="flex items-center justify-between text-slate-400">
              <span className="text-xs font-semibold uppercase tracking-wider">Tratamiento Fiscal</span>
              <Wallet className="w-4 h-4 text-[#FDDE12]" />
            </div>
            <div className="text-lg font-bold text-white font-heading">
              {company?.tax_mode || 'SIN_FACTURA'}
            </div>
            <p className="text-[11px] text-slate-400">
              Régimen impositivo configurado para la liquidación mensual.
            </p>
          </div>

          <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-5 space-y-2">
            <div className="flex items-center justify-between text-slate-400">
              <span className="text-xs font-semibold uppercase tracking-wider">Seguridad Multitenant</span>
              <CheckCircle2 className="w-4 h-4 text-emerald-400" />
            </div>
            <div className="text-lg font-bold text-emerald-400 font-heading">
              Acceso Privado
            </div>
            <p className="text-[11px] text-slate-400">
              Protección nativa a nivel de motor de base de datos activa.
            </p>
          </div>
        </div>

        {/* Hero Request Action Banner */}
        <div className="bg-gradient-to-r from-amber-500/10 via-[#FDDE12]/15 to-indigo-500/10 border-2 border-[#FDDE12]/40 rounded-3xl p-6 sm:p-7 shadow-2xl flex flex-col md:flex-row md:items-center justify-between gap-6 relative overflow-hidden">
          <div className="space-y-2 max-w-xl">
            <div className="flex items-center gap-2">
              <span className="px-2.5 py-0.5 rounded-full bg-[#FDDE12]/20 border border-[#FDDE12]/40 text-[#FDDE12] text-[10px] font-bold tracking-wider uppercase flex items-center gap-1">
                <Bike className="w-3.5 h-3.5" /> Despacho Inmediato MotoJAT
              </span>
            </div>
            <h3 className="text-xl sm:text-2xl font-bold text-white font-heading">
              ¿Necesitas enviar o recoger un documento o paquete?
            </h3>
            <p className="text-xs text-slate-300 leading-relaxed">
              Solicita un motoquero corporativo en 1 clic. Asignación directa desde nuestra Central de Despacho con tarifa express regulada.
            </p>
          </div>

          <Link
            href="/company/rides/new"
            className="px-6 py-3.5 bg-[#FDDE12] hover:bg-[#e2c60e] text-[#0F172A] font-bold rounded-2xl flex items-center justify-center gap-2.5 transition-all shadow-xl shadow-[#FDDE12]/20 text-sm flex-shrink-0 group"
          >
            <PlusCircle className="w-5 h-5 text-[#0F172A]" />
            <span>Solicitar Carrera Ahora</span>
            <ChevronRight className="w-4 h-4 text-[#0F172A] group-hover:translate-x-0.5 transition-transform" />
          </Link>
        </div>

        {/* Contact and Operational Details */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-6 space-y-4">
            <h3 className="text-sm font-bold text-white font-heading uppercase tracking-wider border-b border-[#334155] pb-3">
              Datos Operativos Registrados
            </h3>
            <div className="space-y-3 text-xs">
              <div className="flex items-start gap-3">
                <MapPin className="w-4 h-4 text-slate-400 flex-shrink-0 mt-0.5" />
                <div>
                  <span className="text-slate-400 block font-medium">Dirección Fiscal / Operativa:</span>
                  <span className="text-slate-200">{company?.address || 'Sin dirección registrada'}</span>
                </div>
              </div>

              <div className="flex items-center gap-3">
                <Phone className="w-4 h-4 text-slate-400 flex-shrink-0" />
                <div>
                  <span className="text-slate-400 block font-medium">Teléfono Central:</span>
                  <span className="text-slate-200">{company?.phone || 'Sin teléfono registrado'}</span>
                </div>
              </div>

              <div className="flex items-center gap-3">
                <Mail className="w-4 h-4 text-slate-400 flex-shrink-0" />
                <div>
                  <span className="text-slate-400 block font-medium">Correo Electrónico:</span>
                  <span className="text-slate-200">{company?.email || 'Sin correo registrado'}</span>
                </div>
              </div>
            </div>
          </div>

          <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-6 space-y-4">
            <h3 className="text-sm font-bold text-white font-heading uppercase tracking-wider border-b border-[#334155] pb-3">
              Usuario en Sesión
            </h3>
            <div className="space-y-3 text-xs">
              <div>
                <span className="text-slate-400 block font-medium">Correo Autenticado:</span>
                <span className="text-slate-200 font-mono">{user.email}</span>
              </div>
              <div>
                <span className="text-slate-400 block font-medium">Rol de Plataforma:</span>
                <span className="text-[#FDDE12] font-semibold">{getPlatformRoleLabel('CLIENT_USER')}</span>
              </div>
              <div>
                <span className="text-slate-400 block font-medium">Rol Empresarial:</span>
                <span className="text-slate-200 font-semibold">
                  {getCorporateRoleLabel(isPrimaryAdmin ? 'PRIMARY_ADMIN' : 'REQUESTER')}
                </span>
              </div>
              <div>
                <span className="text-slate-400 block font-medium">Alcance de Acceso:</span>
                <span className="text-slate-300">Vinculado exclusivamente a los expedientes de esta empresa</span>
              </div>
            </div>
          </div>
        </div>

        {/* Quick Access Modules Navigation */}
        <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-6 space-y-4">
          <h3 className="text-sm font-bold text-white font-heading uppercase tracking-wider">
            Accesos a Módulos Corporativos
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <Link
              href="/company/rides/new"
              className="p-4 bg-[#0F172A] hover:bg-[#0F172A]/80 border border-[#334155] hover:border-[#FDDE12]/60 rounded-xl transition-all group flex flex-col justify-between"
            >
              <div>
                <div className="flex items-center justify-between mb-2">
                  <PlusCircle className="w-5 h-5 text-[#FDDE12]" />
                  <ChevronRight className="w-4 h-4 text-slate-500 group-hover:text-white transition-colors" />
                </div>
                <h4 className="text-xs font-bold text-white group-hover:text-[#FDDE12] transition-colors">
                  Solicitar Carrera
                </h4>
                <p className="text-[10px] text-slate-400 mt-1">
                  Nuevo despacho express
                </p>
              </div>
              <span className="mt-3 text-[9px] font-semibold text-emerald-400 bg-emerald-500/10 border border-emerald-500/30 px-2 py-0.5 rounded w-fit flex items-center gap-1">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
                Disponible
              </span>
            </Link>

            <Link
              href="/company/rides"
              className="p-4 bg-[#0F172A] hover:bg-[#0F172A]/80 border border-[#334155] hover:border-[#FDDE12]/60 rounded-xl transition-all group flex flex-col justify-between"
            >
              <div>
                <div className="flex items-center justify-between mb-2">
                  <Bike className="w-5 h-5 text-indigo-400" />
                  <ChevronRight className="w-4 h-4 text-slate-500 group-hover:text-white transition-colors" />
                </div>
                <h4 className="text-xs font-bold text-white group-hover:text-[#FDDE12] transition-colors">
                  Historial de Carreras
                </h4>
                <p className="text-[10px] text-slate-400 mt-1">
                  Monitoreo y seguimiento en vivo
                </p>
              </div>
              <span className="mt-3 text-[9px] font-semibold text-indigo-400 bg-indigo-500/10 border border-indigo-500/30 px-2 py-0.5 rounded w-fit">
                Seguimiento Activo
              </span>
            </Link>

            {isPrimaryAdmin && (
              <Link
                href="/company/tickets"
                className="p-4 bg-[#0F172A] hover:bg-[#0F172A]/80 border border-[#334155] hover:border-[#FDDE12]/60 rounded-xl transition-all group flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <FileText className="w-5 h-5 text-emerald-400" />
                    <ChevronRight className="w-4 h-4 text-slate-500 group-hover:text-white transition-colors" />
                  </div>
                  <h4 className="text-xs font-bold text-white group-hover:text-[#FDDE12] transition-colors">
                    Tickets Corporativos
                  </h4>
                  <p className="text-[10px] text-slate-400 mt-1">
                    Vales y comprobantes
                  </p>
                </div>
                <span className="mt-3 text-[9px] font-semibold text-emerald-400/90 bg-emerald-500/10 px-2 py-0.5 rounded w-fit">
                  Próximamente
                </span>
              </Link>
            )}

            {isPrimaryAdmin && (
              <Link
                href="/company/users"
                className="p-4 bg-[#0F172A] hover:bg-[#0F172A]/80 border border-[#334155] hover:border-[#FDDE12]/60 rounded-xl transition-all group flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <Users className="w-5 h-5 text-sky-400" />
                    <ChevronRight className="w-4 h-4 text-slate-500 group-hover:text-white transition-colors" />
                  </div>
                  <h4 className="text-xs font-bold text-white group-hover:text-[#FDDE12] transition-colors">
                    Usuarios & Solicitantes
                  </h4>
                  <p className="text-[10px] text-slate-400 mt-1">
                    Gestión de personal
                  </p>
                </div>
                <span className="mt-3 text-[9px] font-semibold text-sky-400/90 bg-sky-400/10 px-2 py-0.5 rounded w-fit">
                  Admin Principal
                </span>
              </Link>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
