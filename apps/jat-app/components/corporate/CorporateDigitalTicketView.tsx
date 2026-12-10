'use client';

import React from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  Printer,
  Bike,
  CheckCircle2,
  Clock,
  Ban,
  QrCode,
  ShieldCheck,
  Ticket,
} from 'lucide-react';
import { DigitalTicket, formatPaymentMethodLabel } from '@/lib/services/tickets';

interface CorporateDigitalTicketViewProps {
  ticket: DigitalTicket;
}

export default function CorporateDigitalTicketView({ ticket }: CorporateDigitalTicketViewProps) {
  const handlePrint = () => {
    window.print();
  };

  const renderDriverStatus = () => {
    if (!ticket.driver_id) {
      return (
        <p className="text-slate-500 italic font-semibold">
          Pendiente de Asignación
        </p>
      );
    }

    if (ticket.driver_movil) {
      return (
        <p className="font-extrabold text-slate-900 text-base sm:text-lg leading-tight truncate">
          Móvil #{ticket.driver_movil} {ticket.driver_name ? `(${ticket.driver_name})` : ''}
        </p>
      );
    }

    return (
      <p className="font-bold text-slate-800 text-sm sm:text-base leading-tight">
        Móvil asignado (Central)
      </p>
    );
  };

  return (
    <main className="p-4 sm:p-6 space-y-6 flex-1 max-w-3xl mx-auto w-full print:p-0 print:max-w-none print:space-y-0">
      {/* Navigation & Print Toolbar (Hidden on Print) */}
      <div className="print:hidden flex flex-wrap items-center justify-between gap-3 bg-[#1E293B] p-4 rounded-2xl border border-[#334155] shadow-lg">
        <Link
          href="/company/rides"
          className="px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl text-xs font-medium flex items-center gap-2 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Volver al Historial</span>
        </Link>

        <button
          type="button"
          onClick={handlePrint}
          className="px-4 py-2 bg-[#FDDE12] hover:bg-[#e5c90f] text-[#0F172A] rounded-xl text-xs font-bold flex items-center gap-2 transition-colors shadow-md shadow-[#FDDE12]/10"
        >
          <Printer className="w-4 h-4" />
          <span>Imprimir Comprobante</span>
        </button>
      </div>

      {/* DIGITAL TICKET DETAILED PRINTABLE CARD */}
      <div className="bg-white text-slate-900 rounded-2xl shadow-2xl overflow-hidden border border-slate-200 print:shadow-none print:border-none print:rounded-none print:p-0">
        {/* Header Brand */}
        <div className="bg-[#0F172A] text-white p-6 border-b-4 border-[#FDDE12] print:bg-white print:text-black print:border-b-2 print:border-black print:p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="text-xl font-extrabold tracking-tight font-heading">
                MOTOSERVI JUSTO A TIEMPO S.R.L.
              </h1>
              <p className="text-xs text-[#FDDE12] font-mono print:text-slate-700">
                COMPROBANTE DIGITAL DE SERVICIO DE MENSAJERÍA &amp; CARGO
              </p>
            </div>
            <div className="text-right space-y-1">
              <span className="inline-block px-3 py-1 bg-slate-800 text-[#FDDE12] border border-slate-700 rounded-lg text-xs font-mono font-bold print:bg-slate-100 print:text-black print:border-slate-300">
                {ticket.serviceCode}
              </span>
              {ticket.corporateTicketCode && (
                <div className="flex items-center justify-end gap-1 text-[11px] font-mono text-slate-300 print:text-slate-700">
                  <Ticket className="w-3.5 h-3.5" />
                  <span>Vale: {ticket.corporateTicketCode}</span>
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="p-6 space-y-6 text-xs print:p-4 print:space-y-4">
          {/* Conductor & Vehicle Section */}
          <div className="bg-slate-100/70 border border-slate-200/90 rounded-2xl p-4 flex items-center justify-between gap-4 print:bg-slate-100 print:border-slate-300">
            <div className="flex items-center gap-3.5 min-w-0 flex-1">
              <div className="p-2.5 bg-slate-900 text-[#FDDE12] rounded-xl flex-shrink-0 print:bg-slate-900 print:text-[#FDDE12]">
                <Bike className="w-7 h-7 sm:w-8 sm:h-8" />
              </div>
              <div className="min-w-0">
                <span className="text-[10px] text-slate-500 font-extrabold uppercase tracking-wider block mb-0.5">
                  CONDUCTOR MOTOJAT
                </span>
                {renderDriverStatus()}
              </div>
            </div>

            {ticket.driver_plate && (
              <>
                <div className="h-10 w-px bg-slate-300/80 flex-shrink-0" />
                <div className="flex items-center gap-2.5 min-w-0 flex-shrink-0">
                  <div>
                    <span className="text-[10px] text-slate-500 font-extrabold uppercase tracking-wider block mb-0.5">
                      PLACA DE VEHÍCULO
                    </span>
                    <p className="font-mono font-extrabold text-slate-900 text-base sm:text-lg leading-tight">
                      {ticket.driver_plate}
                    </p>
                  </div>
                </div>
              </>
            )}
          </div>

          {/* Status Banner */}
          {ticket.status === 'cancelled' ? (
            <div className="p-3 bg-rose-50 border-2 border-rose-400 text-rose-700 rounded-xl text-center font-extrabold uppercase tracking-widest text-sm flex items-center justify-center gap-2">
              <Ban className="w-5 h-5" />
              <span>COMPROBANTE ANULADO / INVALIDADO</span>
            </div>
          ) : ticket.status === 'completed' ? (
            <div className="p-3 bg-emerald-50 border border-emerald-400 text-emerald-800 rounded-xl text-center font-bold uppercase tracking-wider text-xs flex items-center justify-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              <span>SERVICIO COMPLETADO Y VERIFICADO POR MOTOJAT</span>
            </div>
          ) : (
            <div className="p-3 bg-amber-50 border border-amber-400 text-amber-800 rounded-xl text-center font-bold uppercase tracking-wider text-xs flex items-center justify-center gap-2">
              <Clock className="w-4 h-4 text-amber-600" />
              <span>SERVICIO EN CURSO ({ticket.status.toUpperCase()})</span>
            </div>
          )}

          {/* Grid Details */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 border-b border-slate-200 pb-4">
            <div>
              <span className="text-[10px] text-slate-500 font-bold uppercase block mb-1">
                CÓDIGO DE CARRERA
              </span>
              <p className="font-mono font-bold text-slate-900 text-sm">{ticket.rideCode}</p>
            </div>
            <div>
              <span className="text-[10px] text-slate-500 font-bold uppercase block mb-1">
                FECHA Y HORA EMISIÓN (BOLIVIA)
              </span>
              <p className="font-mono text-slate-800">
                {new Date(ticket.created_at).toLocaleString('es-BO', {
                  timeZone: 'America/La_Paz',
                  year: 'numeric',
                  month: 'long',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </p>
            </div>
          </div>

          {/* Customer & Company Details */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 border-b border-slate-200 pb-4">
            <div>
              <span className="text-[10px] text-slate-500 font-bold uppercase block mb-1">
                SOLICITANTE / CLIENTE
              </span>
              <p className="font-bold text-slate-900">{ticket.requester_person}</p>
              {ticket.customer_phone && (
                <p className="text-slate-600 font-mono">Tel: {ticket.customer_phone}</p>
              )}
            </div>
            <div>
              <span className="text-[10px] text-slate-500 font-bold uppercase block mb-1">
                EMPRESA CORPORATIVA
              </span>
              <p className="font-bold text-slate-900">{ticket.requester_company}</p>
              {ticket.company_nit && (
                <p className="text-slate-600 font-mono">NIT: {ticket.company_nit}</p>
              )}
            </div>
          </div>

          {/* Route Details */}
          <div className="border-b border-slate-200 pb-4 space-y-2">
            <span className="text-[10px] text-slate-500 font-bold uppercase block">
              DETALLE DEL RECORRIDO
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-slate-50 p-3 rounded-xl border border-slate-200 print:bg-white print:border-slate-300">
              <div>
                <span className="text-[10px] text-emerald-700 font-bold uppercase block">
                  ORIGEN / RECOJO
                </span>
                <p className="text-slate-800 font-medium">{ticket.pickup_address}</p>
              </div>
              <div>
                <span className="text-[10px] text-rose-700 font-bold uppercase block">
                  DESTINO / ENTREGA
                </span>
                <p className="text-slate-800 font-medium">{ticket.destination_address}</p>
              </div>
            </div>

            <div className="bg-amber-50/70 p-3 rounded-xl border border-amber-200 print:bg-white print:border-slate-300">
              <span className="text-[10px] text-amber-800 font-bold uppercase block mb-0.5">
                CONTENIDO / QUÉ LLEVA
              </span>
              <p className="text-slate-900 font-semibold">
                {ticket.cargo_description || 'Sin especificar'}
              </p>
            </div>
          </div>

          {/* Financial Breakdown */}
          <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 space-y-2 print:bg-white print:border-slate-300">
            <span className="text-[10px] text-slate-500 font-bold uppercase block">
              DESGLOSE DE TARIFA Y PAGO
            </span>
            <div className="flex justify-between text-slate-700">
              <span>Tarifa Base de Carrera:</span>
              <span className="font-mono">Bs. {ticket.initial_fare.toFixed(2)}</span>
            </div>
            {ticket.wait_time_minutes > 0 && (
              <div className="flex justify-between text-slate-700">
                <span>Tiempo de Espera ({ticket.wait_time_minutes} min):</span>
                <span className="font-mono">Bs. {ticket.wait_time_cost.toFixed(2)}</span>
              </div>
            )}
            {ticket.surcharge_status === 'approved' && Number(ticket.surcharge_amount) > 0 && (
              <div className="flex justify-between text-emerald-800 font-semibold">
                <span>
                  Sobrecargo Aprobado ({ticket.surcharge_reason || 'Servicio adicional'}):
                </span>
                <span className="font-mono">+ Bs. {Number(ticket.surcharge_amount).toFixed(2)}</span>
              </div>
            )}
            <div className="flex justify-between text-slate-700 pt-1 border-t border-slate-200">
              <span>Forma de Pago:</span>
              <span className="font-bold text-slate-900">
                {formatPaymentMethodLabel(ticket.payment_method)}
              </span>
            </div>
            <div className="flex justify-between text-slate-700">
              <span>Estado de Comprobante:</span>
              <span className="font-bold text-slate-900">{ticket.settlement_status}</span>
            </div>
            {ticket.observations && (
              <div className="flex justify-between gap-4 text-slate-700">
                <span>Observaciones:</span>
                <span className="font-medium text-slate-900 text-right">{ticket.observations}</span>
              </div>
            )}
            <div className="flex justify-between items-center text-slate-900 pt-2 border-t-2 border-slate-900 font-extrabold text-base">
              <span>TARIFA FINAL AUTORIZADA:</span>
              <span className="font-mono text-emerald-700">Bs. {ticket.total_fare.toFixed(2)}</span>
            </div>
          </div>

          {/* Footer Verification */}
          <div className="pt-2 flex items-center justify-between gap-4 border-t border-slate-200">
            <div className="space-y-1">
              <div className="flex items-center gap-1 text-slate-900 font-bold">
                <ShieldCheck className="w-4 h-4 text-emerald-600" />
                <span>Verificación Anti-manipulación MotoJAT</span>
              </div>
              <p className="text-[10px] text-slate-500 max-w-md">
                Este comprobante digital cuenta con firma de autenticidad basada en hash criptográfico.
              </p>
              <p className="text-[10px] font-mono text-slate-400">Token: {ticket.publicToken}</p>
            </div>

            <div className="p-2 bg-slate-100 border border-slate-300 rounded-xl text-center flex flex-col items-center">
              <QrCode className="w-12 h-12 text-slate-800" />
              <span className="text-[9px] font-mono text-slate-600 mt-1">MotoJAT Digital</span>
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
