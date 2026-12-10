import React from 'react';
import Topbar from '@/components/layout/Topbar';
import { createClient } from '@/lib/supabase/server';
import { redirect } from 'next/navigation';
import Link from 'next/link';
import { 
  FileText, 
  ArrowLeft, 
  ShieldCheck, 
  CheckCircle2, 
  AlertCircle,
  Clock,
  Download
} from 'lucide-react';
import { EffectiveCompanyContractResolution } from '@/types/database.types';
import { getCorporatePortalContext } from '@/lib/services/corporate-rides';

export default async function CompanyTicketsPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) {
    redirect('/login');
  }

  // Enforce valid active corporate membership & PRIMARY_ADMIN role (BLOCK 4B-3)
  const context = await getCorporatePortalContext(user.id);
  if (!context) {
    redirect('/login');
  }
  if (context.corporateRole !== 'PRIMARY_ADMIN') {
    redirect('/company/account');
  }

  const { company } = context;
  const companyDisplayName = company.trade_name || company.business_name || 'Cuenta Corporativa';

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
        title="Tickets Corporativos"
        subtitle={`Empresa: ${companyDisplayName} — Vales y comprobantes digitales`}
      />

      <main className="p-4 sm:p-6 lg:p-8 max-w-5xl space-y-6">
        {/* Navigation Breadcrumb Back */}
        <Link
          href="/company/account"
          className="inline-flex items-center gap-2 text-xs text-slate-400 hover:text-white transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Volver a Mi Cuenta</span>
        </Link>

        {/* Section Header Banner */}
        <div className="bg-gradient-to-r from-[#1E293B] to-slate-900 border border-[#334155] rounded-2xl p-6 shadow-xl flex items-start gap-4">
          <div className="p-3.5 bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 rounded-2xl flex-shrink-0">
            <FileText className="w-7 h-7" />
          </div>
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-bold text-white font-heading">
                Gestión de Tickets Digitales
              </h2>
              <span className="text-[10px] font-semibold text-emerald-400 bg-emerald-500/10 border border-emerald-500/30 px-2 py-0.5 rounded-full">
                Próximamente
              </span>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Consulta, verificación de vales y descarga de respaldos digitales de carreras para <strong>{companyDisplayName}</strong>.
            </p>
          </div>
        </div>

        {/* Contract Eligibility Card */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-5 space-y-3">
            <span className="text-xs font-semibold text-slate-400 uppercase tracking-wider block">
              Estado de Modalidad Ticket
            </span>
            <div className="flex items-center gap-3">
              {ticketAllowed ? (
                <>
                  <CheckCircle2 className="w-6 h-6 text-emerald-400 flex-shrink-0" />
                  <div>
                    <span className="text-sm font-bold text-white block">
                      {contractResolution?.contract_source === 'INHERITED'
                        ? 'Convenio Heredado de Matriz Habilitado'
                        : 'Convenio de Tickets Habilitado'}
                    </span>
                    <span className="text-xs text-slate-400">
                      {contractResolution?.contract_status === 'expired_operative'
                        ? 'Operando bajo prórroga operativa activa.'
                        : 'Su empresa puede recibir vales corporativos digitales.'}
                    </span>
                  </div>
                </>
              ) : (
                <>
                  <AlertCircle className="w-6 h-6 text-amber-400 flex-shrink-0" />
                  <div>
                    <span className="text-sm font-bold text-white block">Modalidad Contado (Sin Tickets)</span>
                    <span className="text-xs text-slate-400">Sus carreras operan bajo modalidad de Efectivo o QR.</span>
                  </div>
                </>
              )}
            </div>
          </div>

          <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-5 space-y-3">
            <span className="text-xs font-semibold text-slate-400 uppercase tracking-wider block">
              Seguridad RLS en Tickets
            </span>
            <div className="flex items-center gap-3">
              <ShieldCheck className="w-6 h-6 text-emerald-400 flex-shrink-0" />
              <div>
                <span className="text-sm font-bold text-white block">Aislamiento por Empresa</span>
                <span className="text-xs text-slate-400">Protección PostgreSQL en <code className="text-emerald-400">corporate_tickets_select_policy</code>.</span>
              </div>
            </div>
          </div>
        </div>

        {/* Information Placeholder */}
        <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-8 text-center space-y-4">
          <div className="w-12 h-12 rounded-full bg-emerald-500/10 text-emerald-400 flex items-center justify-center mx-auto">
            <Download className="w-6 h-6" />
          </div>
          <div className="max-w-md mx-auto space-y-2">
            <h3 className="text-base font-bold text-white font-heading">
              Descarga y Auditoría Digital en Preparación
            </h3>
            <p className="text-xs text-slate-400 leading-relaxed">
              En las siguientes actualizaciones de la plataforma, este módulo le permitirá visualizar el detalle de cada ticket emitido (código TK / SJ), validar la firma del destinatario y exportar resúmenes periódicos para su conciliación administrativa.
            </p>
          </div>
        </div>
      </main>
    </div>
  );
}
