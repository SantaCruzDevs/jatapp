import React from 'react';
import Topbar from '@/components/layout/Topbar';
import { createClient } from '@/lib/supabase/server';
import { redirect } from 'next/navigation';
import Link from 'next/link';
import { ArrowLeft, Building2, ShieldCheck, Bike, Sparkles } from 'lucide-react';
import { getCorporatePortalContext } from '@/lib/services/corporate-rides';
import CorporateRideRequestForm from '@/components/corporate/CorporateRideRequestForm';

export default async function CompanyNewRidePage() {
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

  const {
    company,
    activeContract,
    contractResolution,
    ticketAllowed,
    contacts,
    userProfile,
    destinations,
    favoriteDrivers,
    favoriteDriversEnabled,
  } = context;
  const companyDisplayName = company.trade_name || company.business_name;

  return (
    <div className="flex-1 flex flex-col min-h-screen bg-[#0F172A]">
      <Topbar
        title="Solicitar Carrera — Despacho Express"
        subtitle={`Empresa: ${companyDisplayName}`}
      />

      <main className="p-4 sm:p-6 lg:p-8 max-w-4xl space-y-6">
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
            href="/company/rides"
            className="inline-flex items-center gap-2 text-xs text-indigo-400 hover:text-indigo-300 transition-colors"
          >
            <Bike className="w-4 h-4" />
            <span>Ver Historial de Carreras</span>
          </Link>
        </div>

        {/* Section Header Banner */}
        <div className="bg-gradient-to-r from-[#1E293B] via-slate-900 to-[#1E293B] border border-[#334155] rounded-3xl p-6 shadow-xl flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="p-3.5 bg-[#FDDE12]/10 border border-[#FDDE12]/30 text-[#FDDE12] rounded-2xl flex-shrink-0">
              <Bike className="w-8 h-8" />
            </div>
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <h2 className="text-xl font-bold text-white font-heading">
                  Nuevo Despacho Corporativo
                </h2>
                <span className="text-[10px] font-semibold text-emerald-400 bg-emerald-500/10 border border-emerald-500/30 px-2 py-0.5 rounded-full flex items-center gap-1">
                  <Sparkles className="w-3 h-3" /> Tarifario & Despacho
                </span>
              </div>
              <p className="text-xs text-slate-300">
                Seleccione una ruta de su tarifario contractual o ingrese un destino personalizado para cotización por Central.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs text-slate-400 bg-[#0F172A]/70 px-3.5 py-2 rounded-xl border border-[#334155]/60 self-start sm:self-auto">
            <Building2 className="w-4 h-4 text-[#FDDE12]" />
            <span className="font-semibold text-slate-200">{companyDisplayName}</span>
          </div>
        </div>

        {/* Interactive Corporate Ride Request Form */}
        <CorporateRideRequestForm
          company={company}
          activeContract={activeContract}
          contractResolution={contractResolution}
          ticketAllowed={ticketAllowed}
          contacts={contacts}
          userProfile={userProfile}
          destinations={destinations}
          favoriteDrivers={favoriteDrivers}
          favoriteDriversEnabled={favoriteDriversEnabled}
        />
      </main>
    </div>
  );
}
