'use client';

import React, { useState } from 'react';
import {
  CompanyAccountSummary,
  getCompanyAccountIndicatorDetails,
} from '@/lib/services/company-account';
import { CompanyIndicatorDetails } from '@/lib/reports/dashboard-kpis';
import {
  AlertCircle,
  CheckCircle2,
  CreditCard,
  DollarSign,
  FileText,
  Loader2,
  Receipt,
  X,
} from 'lucide-react';

type IndicatorModalType = 'billed' | 'payments' | 'pending' | null;

interface CompanyIndicatorsSectionProps {
  companyId: string;
  summary: CompanyAccountSummary;
}

export default function CompanyIndicatorsSection({
  companyId,
  summary,
}: CompanyIndicatorsSectionProps) {
  const [activeModal, setActiveModal] = useState<IndicatorModalType>(null);
  const [details, setDetails] = useState<CompanyIndicatorDetails | null>(null);
  const [loadingDetails, setLoadingDetails] = useState<boolean>(false);
  const [detailsError, setDetailsError] = useState<string | null>(null);

  const handleOpenIndicator = async (type: Exclude<IndicatorModalType, null>) => {
    setActiveModal(type);
    setLoadingDetails(true);
    setDetailsError(null);
    const { details: resDetails, error } = await getCompanyAccountIndicatorDetails(companyId);
    if (error || !resDetails) {
      setDetailsError(error?.message || 'No se pudo cargar el detalle de conciliación.');
      setDetails(null);
    } else {
      setDetails(resDetails);
    }
    setLoadingDetails(false);
  };

  const formatLaPazDateTime = (iso: string) => {
    const d = new Date(iso);
    return `${d.toLocaleDateString('es-BO', { timeZone: 'America/La_Paz' })} ${d.toLocaleTimeString('es-BO', {
      timeZone: 'America/La_Paz',
      hour: '2-digit',
      minute: '2-digit',
    })}`;
  };

  const formatLaPazDate = (iso: string) =>
    new Date(iso).toLocaleDateString('es-BO', { timeZone: 'America/La_Paz' });

  return (
    <>
      {/* 3 Interactive Summary Cards + Optional Real Credit Balance */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {/* Indicador 1: Total Facturado */}
        <button
          type="button"
          onClick={() => void handleOpenIndicator('billed')}
          className="text-left p-5 bg-[#1E293B] border border-[#334155] hover:border-purple-400/60 rounded-2xl shadow-lg transition-all group cursor-pointer space-y-1.5"
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-purple-300">
              1. Total Facturado Histórico
            </span>
            <FileText className="w-4 h-4 text-purple-400 group-hover:scale-110 transition-transform" />
          </div>
          <div className="text-2xl font-black font-mono text-white">
            Bs. {summary.total_charges.toFixed(2)}
          </div>
          <p className="text-[11px] text-slate-400">
            Base Bs. {summary.subtotal_base.toFixed(2)} + Imp. Bs. {summary.tax_breakdown.tax_amount.toFixed(2)}
          </p>
          <span className="inline-block text-[10px] font-semibold text-purple-300 group-hover:underline">
            Clic para ver detalle de cargos →
          </span>
        </button>

        {/* Indicador 2: Ingresos Recibidos */}
        <button
          type="button"
          onClick={() => void handleOpenIndicator('payments')}
          className="text-left p-5 bg-[#1E293B] border border-[#334155] hover:border-emerald-400/60 rounded-2xl shadow-lg transition-all group cursor-pointer space-y-1.5"
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-300">
              2. Ingresos Recibidos de Empresa
            </span>
            <DollarSign className="w-4 h-4 text-emerald-400 group-hover:scale-110 transition-transform" />
          </div>
          <div className="text-2xl font-black font-mono text-emerald-400">
            Bs. {summary.total_payments.toFixed(2)}
          </div>
          <p className="text-[11px] text-slate-400">
            Pagos corporativos válidos recibidos por MotoJAT
          </p>
          <span className="inline-block text-[10px] font-semibold text-emerald-300 group-hover:underline">
            Clic para ver historial de pagos →
          </span>
        </button>

        {/* Indicador 3: Deuda Pendiente Actual */}
        <button
          type="button"
          onClick={() => void handleOpenIndicator('pending')}
          className="text-left p-5 bg-[#1E293B] border border-[#FDDE12]/40 hover:border-[#FDDE12] rounded-2xl shadow-lg transition-all group cursor-pointer space-y-1.5"
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#FDDE12]">
              3. Deuda Pendiente Actual
            </span>
            <CreditCard className="w-4 h-4 text-[#FDDE12] group-hover:scale-110 transition-transform" />
          </div>
          <div className="text-2xl font-black font-mono text-white">
            Bs. {summary.pending_balance.toFixed(2)}
          </div>
          <p className="text-[11px] text-slate-400">
            {summary.credit_balance > 0
              ? `Saldo a favor consolidado: Bs. ${summary.credit_balance.toFixed(2)}`
              : summary.total_adjustments !== 0
                ? `Incluye ajustes netos: Bs. ${summary.total_adjustments.toFixed(2)}`
                : 'Deuda histórica consolidada vigente'}
          </p>
          <span className="inline-block text-[10px] font-semibold text-[#FDDE12] group-hover:underline">
            Clic para ver tickets con deuda →
          </span>
        </button>
      </div>

      {/* Real Credit Balance Banner (only when consolidated net balance < 0) */}
      {summary.credit_balance > 0 && (
        <div className="p-4 bg-sky-500/10 border border-sky-500/30 rounded-xl flex items-center justify-between text-xs">
          <div className="flex items-center gap-2 text-sky-300">
            <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
            <span>
              <strong>Saldo a Favor Real Consolidado:</strong> La empresa registra un excedente neto a favor luego de cubrir la totalidad de cargos e impuestos.
            </span>
          </div>
          <span className="font-mono font-extrabold text-sky-300 text-sm">
            Bs. {summary.credit_balance.toFixed(2)}
          </span>
        </div>
      )}

      {/* Drill-down Modal */}
      {activeModal && (
        <div className="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-[#1E293B] border border-[#334155] rounded-2xl w-full max-w-5xl max-h-[88vh] flex flex-col shadow-2xl overflow-hidden">
            {/* Modal Header */}
            <div className="p-5 bg-[#0F172A] border-b border-[#334155] flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <Receipt className="w-5 h-5 text-[#FDDE12]" />
                <div>
                  <h3 className="text-sm font-bold text-white font-heading">
                    {activeModal === 'billed' && 'Detalle de Total Facturado Histórico'}
                    {activeModal === 'payments' && 'Detalle de Ingresos Recibidos de la Empresa'}
                    {activeModal === 'pending' && 'Detalle de Deuda Pendiente Actual'}
                  </h3>
                  <p className="text-[11px] text-slate-400">
                    {summary.company.business_name} · Conciliación histórica consolidada
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setActiveModal(null)}
                className="text-slate-400 hover:text-white p-1.5 rounded-lg hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-5 overflow-y-auto flex-1 space-y-4 text-xs">
              {loadingDetails ? (
                <div className="py-12 flex flex-col items-center gap-3 text-slate-400">
                  <Loader2 className="w-7 h-7 animate-spin text-[#FDDE12]" />
                  <span>Calculando conciliación detallada...</span>
                </div>
              ) : detailsError || !details ? (
                <div className="p-4 bg-rose-500/10 border border-rose-500/30 rounded-xl text-rose-400 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 flex-shrink-0" />
                  <span>{detailsError || 'Error al cargar detalle.'}</span>
                </div>
              ) : (
                <>
                  {/* MODAL 1: TOTAL FACTURADO */}
                  {activeModal === 'billed' && (
                    <div className="overflow-x-auto rounded-xl border border-[#334155]">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="border-b border-[#334155] bg-[#0F172A] text-slate-400 uppercase text-[10px]">
                            <th className="py-2.5 px-3">Nº Ticket</th>
                            <th className="py-2.5 px-3">Fecha</th>
                            <th className="py-2.5 px-3">Móvil</th>
                            <th className="py-2.5 px-3">Origen → Destino</th>
                            <th className="py-2.5 px-3 text-right">Base</th>
                            <th className="py-2.5 px-3 text-right">Impuesto</th>
                            <th className="py-2.5 px-3 text-right">Total Facturado</th>
                            <th className="py-2.5 px-3 text-center">Estado Pago</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#334155] text-slate-300">
                          {details.billed_charges.map((item) => (
                            <tr key={item.ride_id} className="hover:bg-[#334155]/30">
                              <td className="py-2.5 px-3 font-mono font-bold text-white">{item.ticket_code}</td>
                              <td className="py-2.5 px-3 font-mono text-slate-400">{formatLaPazDate(item.date)}</td>
                              <td className="py-2.5 px-3 font-mono text-[#FDDE12]">{item.movil_number}</td>
                              <td className="py-2.5 px-3 max-w-[240px] truncate" title={`${item.origin} → ${item.destination}`}>
                                {item.origin} → {item.destination}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono">Bs. {item.base_amount.toFixed(2)}</td>
                              <td className="py-2.5 px-3 text-right font-mono text-amber-300">Bs. {item.tax_amount.toFixed(2)}</td>
                              <td className="py-2.5 px-3 text-right font-mono font-bold text-white">Bs. {item.total_with_tax.toFixed(2)}</td>
                              <td className="py-2.5 px-3 text-center">
                                <span
                                  className={`px-2 py-0.5 rounded text-[10px] font-bold border ${
                                    item.payment_status === 'PAGADO'
                                      ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                                      : item.payment_status === 'PARCIAL'
                                        ? 'bg-sky-500/10 text-sky-400 border-sky-500/30'
                                        : 'bg-amber-500/10 text-amber-400 border-amber-500/30'
                                  }`}
                                >
                                  {item.payment_status}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                        <tfoot>
                          <tr className="border-t-2 border-[#334155] bg-[#0F172A] font-bold text-white">
                            <td colSpan={4} className="py-3 px-3">
                              TOTAL ({details.billed_charges.length} cargos históricos)
                            </td>
                            <td className="py-3 px-3 text-right font-mono">Bs. {summary.subtotal_base.toFixed(2)}</td>
                            <td className="py-3 px-3 text-right font-mono text-amber-300">
                              Bs. {summary.tax_breakdown.tax_amount.toFixed(2)}
                            </td>
                            <td className="py-3 px-3 text-right font-mono text-purple-300">
                              Bs. {summary.total_charges.toFixed(2)}
                            </td>
                            <td />
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                  )}

                  {/* MODAL 2: INGRESOS RECIBIDOS */}
                  {activeModal === 'payments' && (
                    <div className="space-y-3">
                      <div className="p-3 bg-emerald-500/10 border border-emerald-500/30 rounded-xl text-[11px] text-emerald-300">
                        Estos importes corresponden exclusivamente a pagos directos realizados por la empresa a MotoJAT (no incluyen cobros en efectivo o QR realizados por motoqueros en ruta).
                      </div>
                      <div className="overflow-x-auto rounded-xl border border-[#334155]">
                        <table className="w-full text-left border-collapse">
                          <thead>
                            <tr className="border-b border-[#334155] bg-[#0F172A] text-slate-400 uppercase text-[10px]">
                              <th className="py-2.5 px-3">Fecha y Hora</th>
                              <th className="py-2.5 px-3">Comprobante</th>
                              <th className="py-2.5 px-3">Método</th>
                              <th className="py-2.5 px-3">Referencia</th>
                              <th className="py-2.5 px-3 text-right">Importe Recibido</th>
                              <th className="py-2.5 px-3 text-right">Aplicado a Base</th>
                              <th className="py-2.5 px-3 text-right">No Aplicado a Base</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#334155] text-slate-300">
                            {details.received_payments.map((p) => (
                              <tr key={p.id} className="hover:bg-[#334155]/30">
                                <td className="py-2.5 px-3 font-mono text-slate-400">{formatLaPazDateTime(p.date)}</td>
                                <td className="py-2.5 px-3 font-mono font-bold text-white">{p.receipt_code}</td>
                                <td className="py-2.5 px-3">{p.payment_method}</td>
                                <td className="py-2.5 px-3 font-mono text-slate-400">{p.reference_number || '—'}</td>
                                <td className="py-2.5 px-3 text-right font-mono font-bold text-emerald-400">
                                  Bs. {p.amount.toFixed(2)}
                                </td>
                                <td className="py-2.5 px-3 text-right font-mono">Bs. {p.applied_amount.toFixed(2)}</td>
                                <td className="py-2.5 px-3 text-right font-mono text-slate-400">
                                  {p.unapplied_amount > 0 ? `Bs. ${p.unapplied_amount.toFixed(2)}` : '—'}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                          <tfoot>
                            <tr className="border-t-2 border-[#334155] bg-[#0F172A] font-bold text-white">
                              <td colSpan={4} className="py-3 px-3">
                                TOTAL INGRESOS RECIBIDOS ({details.received_payments.length} pagos)
                              </td>
                              <td className="py-3 px-3 text-right font-mono text-emerald-400">
                                Bs. {summary.total_payments.toFixed(2)}
                              </td>
                              <td colSpan={2} />
                            </tr>
                          </tfoot>
                        </table>
                      </div>
                    </div>
                  )}

                  {/* MODAL 3: DEUDA PENDIENTE ACTUAL */}
                  {activeModal === 'pending' && (
                    <div className="space-y-3">
                      <div className="overflow-x-auto rounded-xl border border-[#334155]">
                        <table className="w-full text-left border-collapse">
                          <thead>
                            <tr className="border-b border-[#334155] bg-[#0F172A] text-slate-400 uppercase text-[10px]">
                              <th className="py-2.5 px-3">Nº Ticket</th>
                              <th className="py-2.5 px-3">Fecha</th>
                              <th className="py-2.5 px-3 text-right">Original c/Imp.</th>
                              <th className="py-2.5 px-3 text-right">Pagos Aplicados</th>
                              <th className="py-2.5 px-3 text-right">Saldo Pendiente</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#334155] text-slate-300">
                            {details.pending_debt_items.length === 0 ? (
                              <tr>
                                <td colSpan={5} className="py-6 px-3 text-center text-slate-400">
                                  No existen tickets individuales con saldo pendiente.
                                </td>
                              </tr>
                            ) : (
                              details.pending_debt_items.map((item) => (
                                <tr key={item.ride_id} className="hover:bg-[#334155]/30">
                                  <td className="py-2.5 px-3 font-mono font-bold text-white">{item.ticket_code}</td>
                                  <td className="py-2.5 px-3 font-mono text-slate-400">{formatLaPazDate(item.date)}</td>
                                  <td className="py-2.5 px-3 text-right font-mono">Bs. {item.original_with_tax.toFixed(2)}</td>
                                  <td className="py-2.5 px-3 text-right font-mono text-emerald-400">
                                    Bs. {item.applied_amount.toFixed(2)}
                                  </td>
                                  <td className="py-2.5 px-3 text-right font-mono font-bold text-[#FDDE12]">
                                    Bs. {item.pending_amount.toFixed(2)}
                                  </td>
                                </tr>
                              ))
                            )}
                          </tbody>
                          <tfoot>
                            {details.applicable_adjustments !== 0 && (
                              <tr className="border-t border-[#334155] bg-[#0F172A]/70 text-purple-300">
                                <td colSpan={4} className="py-2.5 px-3 font-semibold">
                                  Ajustes / Notas de Crédito-Débito aplicables
                                </td>
                                <td className="py-2.5 px-3 text-right font-mono font-bold">
                                  {details.applicable_adjustments >= 0 ? '+' : '-'} Bs. {Math.abs(details.applicable_adjustments).toFixed(2)}
                                </td>
                              </tr>
                            )}
                            {Math.abs(details.unallocated_payment_offset) > 0.009 && (
                              <tr className="border-t border-[#334155] bg-[#0F172A]/70 text-sky-300">
                                <td colSpan={4} className="py-2.5 px-3 font-semibold">
                                  Diferencia por pagos parciales / no asignados a tickets
                                </td>
                                <td className="py-2.5 px-3 text-right font-mono font-bold">
                                  {details.unallocated_payment_offset >= 0 ? '+' : '-'} Bs. {Math.abs(details.unallocated_payment_offset).toFixed(2)}
                                </td>
                              </tr>
                            )}
                            <tr className="border-t-2 border-[#334155] bg-[#0F172A] font-bold text-white">
                              <td colSpan={4} className="py-3 px-3">
                                DEUDA PENDIENTE CONSOLIDADA ACTUAL
                              </td>
                              <td className="py-3 px-3 text-right font-mono text-[#FDDE12]">
                                Bs. {summary.pending_balance.toFixed(2)}
                              </td>
                            </tr>
                          </tfoot>
                        </table>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
