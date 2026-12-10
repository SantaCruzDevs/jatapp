import React from 'react';
import Link from 'next/link';
import { redirect, notFound } from 'next/navigation';
import { AlertCircle, ArrowLeft } from 'lucide-react';
import Topbar from '@/components/layout/Topbar';
import { createClient } from '@/lib/supabase/server';
import {
  getCorporatePortalContext,
  getCorporateRideDigitalTicket,
} from '@/lib/services/corporate-rides';
import CorporateDigitalTicketView from '@/components/corporate/CorporateDigitalTicketView';

interface CorporateRideTicketPageProps {
  params: Promise<{
    id: string;
  }>;
}

export default async function CorporateRideTicketPage({ params }: CorporateRideTicketPageProps) {
  const { id } = await params;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect('/login');
  }

  const context = await getCorporatePortalContext(user.id);
  if (!context) {
    notFound();
  }

  const result = await getCorporateRideDigitalTicket(id, context.rootCompanyId, context.company);

  if (result.notFound) {
    notFound();
  }

  if (result.error || !result.ticket) {
    return (
      <div className="flex-1 flex flex-col min-h-screen bg-[#0F172A]">
        <div className="print:hidden">
          <Topbar
            title="Comprobante Digital"
            subtitle="Error al consultar el comprobante de carrera"
          />
        </div>
        <main className="p-6 max-w-2xl mx-auto w-full space-y-4">
          <div className="bg-rose-950/50 border border-rose-500/40 rounded-2xl p-6 text-rose-200 space-y-4">
            <div className="flex items-center gap-3">
              <AlertCircle className="w-6 h-6 text-rose-400 flex-shrink-0" />
              <div>
                <h2 className="text-sm font-bold text-white">
                  No se pudo cargar el comprobante digital
                </h2>
                <p className="text-xs text-rose-200/90 mt-1">
                  {result.error || 'Ocurrió un error inesperado al consultar el comprobante.'}
                </p>
              </div>
            </div>
            <Link
              href="/company/rides"
              className="inline-flex items-center gap-2 px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl text-xs font-medium transition-colors"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Volver al Historial</span>
            </Link>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col min-h-screen bg-[#0F172A] print:bg-white print:min-h-0">
      <div className="print:hidden">
        <Topbar
          title={`Ticket Digital — ${result.ticket.rideCode}`}
          subtitle="Comprobante operativo de servicio expreso MotoJAT"
        />
      </div>

      <CorporateDigitalTicketView ticket={result.ticket} />
    </div>
  );
}
