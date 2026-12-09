import React from 'react';
import Topbar from '@/components/layout/Topbar';
import { createClient } from '@/lib/supabase/server';
import { redirect } from 'next/navigation';
import Link from 'next/link';
import { 
  BarChart3, 
  ArrowLeft, 
  Lock, 
  ShieldAlert, 
  Headset, 
  CheckCircle2, 
  Clock,
  Sparkles
} from 'lucide-react';
import { Company } from '@/types/database.types';

export default async function CompanyReportsPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) {
    redirect('/login');
  }

  // Resolve linked company via company_users using auth.uid()
  const { data: linkData } = await supabase
    .from('company_users')
    .select('company_id, companies:companies!company_users_company_id_fkey(*)')
    .eq('profile_id', user.id)
    .eq('is_active', true)
    .single();

  const company = (linkData?.companies as unknown) as Company | undefined;
  const companyDisplayName = company?.trade_name || company?.business_name || 'Cuenta Corporativa';
  const isReportsEnabled = Boolean(company?.reports_enabled);

  return (
    <div className="flex-1 flex flex-col min-h-screen bg-[#0F172A]">
      <Topbar
        title="Reportes de Consumo"
        subtitle={`Empresa: ${companyDisplayName} — Analítica y métricas corporativas`}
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

        {!isReportsEnabled ? (
          /* Reports Disabled State (Default for all companies) */
          <div className="bg-[#1E293B] border border-amber-500/30 rounded-2xl p-8 shadow-xl text-center space-y-5 max-w-2xl mx-auto my-8">
            <div className="w-16 h-16 rounded-2xl bg-amber-500/10 border border-amber-500/20 text-amber-400 flex items-center justify-center mx-auto">
              <Lock className="w-8 h-8" />
            </div>

            <div className="space-y-2">
              <h2 className="text-lg font-bold text-white font-heading">
                Módulo de Reportes No Habilitado
              </h2>
              <p className="text-xs text-slate-300 leading-relaxed">
                El acceso a métricas analíticas y reportes consolidados de consumo se encuentra deshabilitado por defecto para <strong>{companyDisplayName}</strong>.
              </p>
            </div>

            <div className="bg-[#0F172A] border border-[#334155] rounded-xl p-4 text-xs text-slate-400 space-y-2 text-left">
              <span className="font-semibold text-slate-200 block flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 text-amber-400" />
                Permiso Granular Configurable por Empresa
              </span>
              <p className="text-[11px] leading-relaxed text-slate-400">
                Por políticas de privacidad y control comercial, este permiso es independiente para cada empresa y debe ser habilitado exclusivamente por la administración autorizada de MotoJAT. La cuenta corporativa no puede autogestionar este permiso.
              </p>
            </div>

            <div className="pt-2 flex flex-col sm:flex-row items-center justify-center gap-3">
              <Link
                href="/company/account"
                className="w-full sm:w-auto px-5 py-2.5 rounded-xl text-xs font-semibold bg-[#334155] hover:bg-slate-600 text-white transition-colors"
              >
                Volver al Panel Principal
              </Link>
            </div>
          </div>
        ) : (
          /* Reports Enabled State (When authorized by MotoJAT administration) */
          <div className="space-y-6">
            <div className="bg-gradient-to-r from-[#1E293B] to-slate-900 border border-[#334155] rounded-2xl p-6 shadow-xl flex items-start gap-4">
              <div className="p-3.5 bg-indigo-500/10 border border-indigo-500/30 text-indigo-400 rounded-2xl flex-shrink-0">
                <BarChart3 className="w-7 h-7" />
              </div>
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <h2 className="text-lg font-bold text-white font-heading">
                    Métricas de Consumo y Analítica
                  </h2>
                  <span className="text-[10px] font-semibold text-emerald-400 bg-emerald-500/10 border border-emerald-500/30 px-2 py-0.5 rounded-full">
                    Módulo Autorizado
                  </span>
                </div>
                <p className="text-xs text-slate-300 leading-relaxed">
                  Consolidado periódico de servicios, gastos mensuales y reportes de volumen para <strong>{companyDisplayName}</strong>.
                </p>
              </div>
            </div>

            <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-8 text-center space-y-4">
              <div className="w-12 h-12 rounded-full bg-indigo-500/10 text-indigo-400 flex items-center justify-center mx-auto">
                <Clock className="w-6 h-6" />
              </div>
              <div className="max-w-md mx-auto space-y-2">
                <h3 className="text-base font-bold text-white font-heading">
                  Reportes en Proceso de Construcción
                </h3>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Su empresa cuenta con la autorización activa para consultar reportes. La visualización de gráficos y resúmenes ejecutivos se desplegará en la siguiente etapa de la plataforma.
                </p>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
