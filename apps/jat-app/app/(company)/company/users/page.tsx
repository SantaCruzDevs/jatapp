import React from 'react';
import Topbar from '@/components/layout/Topbar';
import { createClient } from '@/lib/supabase/server';
import { redirect } from 'next/navigation';
import Link from 'next/link';
import { 
  Users, 
  ArrowLeft, 
  ShieldCheck, 
  UserCheck, 
  Mail, 
  KeyRound, 
  Info,
  Clock
} from 'lucide-react';
import { Company } from '@/types/database.types';

export default async function CompanyUsersPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) {
    redirect('/login');
  }

  // Resolve linked company via company_users using auth.uid()
  const { data: linkData } = await supabase
    .from('company_users')
    .select('company_id, companies(*)')
    .eq('profile_id', user.id)
    .single();

  const company = (linkData?.companies as unknown) as Company | undefined;
  const companyDisplayName = company?.trade_name || company?.business_name || 'Cuenta Corporativa';

  // Fetch current user profile
  const { data: profile } = await supabase
    .from('profiles')
    .select('full_name, role')
    .eq('id', user.id)
    .single();

  return (
    <div className="flex-1 flex flex-col min-h-screen bg-[#0F172A]">
      <Topbar
        title="Usuarios & Solicitantes"
        subtitle={`Empresa: ${companyDisplayName} — Gestión de accesos corporativos`}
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
          <div className="p-3.5 bg-sky-500/10 border border-sky-500/30 text-sky-400 rounded-2xl flex-shrink-0">
            <Users className="w-7 h-7" />
          </div>
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-bold text-white font-heading">
                Personal Corporativo y Solicitantes
              </h2>
              <span className="text-[10px] font-semibold text-sky-400 bg-sky-500/10 border border-sky-500/30 px-2 py-0.5 rounded-full">
                Fase 2 — En Preparación
              </span>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Administración de cuentas autorizadas, emisión de invitaciones y control de solicitantes habilitados para <strong>{companyDisplayName}</strong>.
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
              <div className="w-10 h-10 rounded-full bg-[#1E293B] border border-[#334155] flex items-center justify-center text-sm font-bold text-white">
                👤
              </div>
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
                Rol Asignado
              </span>
              <span className="text-xs font-semibold text-slate-300">
                Empresa / Cliente (CLIENT_USER)
              </span>
            </div>
          </div>
        </div>

        {/* Multi-User Architecture Notice */}
        <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-6 space-y-4">
          <div className="flex items-start gap-3">
            <Info className="w-5 h-5 text-sky-400 flex-shrink-0 mt-0.5" />
            <div className="space-y-2">
              <h3 className="text-sm font-bold text-white font-heading">
                Modelo Multiusuario por Empresa (company_users)
              </h3>
              <p className="text-xs text-slate-300 leading-relaxed">
                La arquitectura del sistema permite asociar múltiples usuarios independientes con credenciales propias de Supabase Auth a la misma empresa operativa.
              </p>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 text-xs text-slate-400">
                <div className="bg-[#0F172A]/60 p-3 rounded-xl border border-[#334155]/60 space-y-1">
                  <span className="font-semibold text-slate-200 block flex items-center gap-1.5">
                    <KeyRound className="w-3.5 h-3.5 text-sky-400" />
                    Credenciales Individuales
                  </span>
                  <p className="text-[11px] leading-relaxed">
                    Cada integrante cuenta con su propio correo y contraseña, permitiendo auditar con exactitud qué usuario solicitó cada servicio.
                  </p>
                </div>

                <div className="bg-[#0F172A]/60 p-3 rounded-xl border border-[#334155]/60 space-y-1">
                  <span className="font-semibold text-slate-200 block flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                    Sin Duplicidad de Modelos
                  </span>
                  <p className="text-[11px] leading-relaxed">
                    La vinculación se basa estrictamente en la tabla relacional <code className="text-sky-400">public.company_users</code> sin duplicar mecanismos de autorización ni crear roles paralelos.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
