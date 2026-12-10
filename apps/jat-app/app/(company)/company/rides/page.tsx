import React from 'react';
import Topbar from '@/components/layout/Topbar';
import { createClient } from '@/lib/supabase/server';
import { redirect } from 'next/navigation';
import Link from 'next/link';
import {
  Bike,
  ArrowLeft,
  PlusCircle,
  Building2,
  ShieldCheck,
} from 'lucide-react';
import { getCorporatePortalContext, getCompanyRides } from '@/lib/services/corporate-rides';
import { getCurrentLaPazDateParts } from '@/lib/dates/la-paz-range';
import CompanyRidesList from '@/components/corporate/CompanyRidesList';

export default async function CompanyRidesHistoryPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect('/login');
  }

  const context = await getCorporatePortalContext(user.id);
  if (!context) {
    redirect('/company/account');
  }

  const { company } = context;
  const companyDisplayName = company.trade_name || company.business_name;

  // Fetch initial paginated rides for this root company (RLS enforces REQUESTER vs PRIMARY_ADMIN)
  const ridesRes = await getCompanyRides(context.rootCompanyId, {
    page: 1,
    pageSize: 20,
  });
  const laPazNow = getCurrentLaPazDateParts();

  return (
    <div className="flex-1 flex flex-col min-h-screen bg-[#0F172A]">
      <Topbar
        title="Historial de Carreras"
        subtitle={`Empresa: ${companyDisplayName} — Seguimiento de despachos`}
      />

      <main className="p-4 sm:p-6 lg:p-8 max-w-5xl space-y-6">
        {/* Navigation Breadcrumb Back */}
        <div className="flex items-center justify-between">
          <Link
            href="/company/account"
            className="inline-flex items-center gap-2 text-xs text-slate-400 hover:text-white transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Volver a Mi Cuenta</span>
          </Link>

          <Link
            href="/company/rides/new"
            className="inline-flex items-center gap-2 text-xs bg-[#FDDE12] text-[#0F172A] font-bold px-3.5 py-1.5 rounded-xl hover:bg-[#e2c60e] transition-all shadow-md shadow-[#FDDE12]/10"
          >
            <PlusCircle className="w-4 h-4" />
            <span>Solicitar Nueva Carrera</span>
          </Link>
        </div>

        {/* Section Header Banner */}
        <div className="bg-gradient-to-r from-[#1E293B] via-slate-900 to-[#1E293B] border border-[#334155] rounded-3xl p-6 shadow-xl flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="p-3.5 bg-indigo-500/10 border border-indigo-500/30 text-indigo-400 rounded-2xl flex-shrink-0">
              <Bike className="w-8 h-8" />
            </div>
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <h2 className="text-xl font-bold text-white font-heading">
                  Monitoreo de Carreras y Despachos
                </h2>
                <span className="text-[10px] font-semibold text-emerald-400 bg-emerald-500/10 border border-emerald-500/30 px-2 py-0.5 rounded-full">
                  En Tiempo Real
                </span>
              </div>
              <p className="text-xs text-slate-300">
                Trazabilidad completa de servicios express solicitados por <strong>{companyDisplayName}</strong>.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 px-3.5 py-2 rounded-xl font-semibold self-start sm:self-auto flex-shrink-0">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            <span>Historial Privado</span>
          </div>
        </div>

        {/* Interactive Rides List & Tracking View */}
        <CompanyRidesList
          initialRides={ridesRes.data || []}
          initialTotalCount={ridesRes.totalCount}
          initialUnfilteredTotalCount={ridesRes.unfilteredTotalCount}
          initialPage={ridesRes.page}
          initialPageSize={ridesRes.pageSize}
          initialTotalPages={ridesRes.totalPages}
          initialError={ridesRes.error}
          defaultLaPazDate={laPazNow.ymd}
          defaultLaPazMonth={laPazNow.ym}
          defaultLaPazYear={laPazNow.year}
          defaultLaPazSemester={laPazNow.semester}
          companyName={companyDisplayName}
        />
      </main>
    </div>
  );
}
