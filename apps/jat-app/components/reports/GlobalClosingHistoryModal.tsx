'use client';

import React, { useMemo, useState } from 'react';
import {
  MonthlyClosingRecordLike,
} from '@/lib/reports/dashboard-kpis';
import {
  Download,
  Eye,
  FileText,
  History,
  Info,
  RotateCcw,
  X,
} from 'lucide-react';

const MONTH_NAMES = [
  'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre',
];

const STATUS_LABELS: Record<string, { label: string; badgeClass: string }> = {
  draft: { label: 'Borrador', badgeClass: 'bg-sky-500/10 text-sky-300 border-sky-500/30' },
  validated: { label: 'Validado', badgeClass: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30' },
  closed: { label: 'Cerrado', badgeClass: 'bg-purple-500/10 text-purple-300 border-purple-500/30' },
  reopened: { label: 'Reabierto', badgeClass: 'bg-amber-500/10 text-amber-300 border-amber-500/30' },
};

interface GlobalClosingHistoryModalProps {
  isOpen: boolean;
  onClose: () => void;
  closings: MonthlyClosingRecordLike[];
  initialSelectedClosing?: MonthlyClosingRecordLike | null;
  canDownloadPdf: boolean;
}

export default function GlobalClosingHistoryModal({
  isOpen,
  onClose,
  closings,
  initialSelectedClosing = null,
  canDownloadPdf,
}: GlobalClosingHistoryModalProps) {
  const [filterYear, setFilterYear] = useState<string>('all');
  const [filterMonth, setFilterMonth] = useState<string>('all');
  const [filterType, setFilterType] = useState<'all' | 'monthly' | 'annual'>('all');
  const [filterStatus, setFilterStatus] = useState<string>('all');
  const [selectedClosing, setSelectedClosing] = useState<MonthlyClosingRecordLike | null>(
    initialSelectedClosing
  );
  const [pdfNotice, setPdfNotice] = useState<string | null>(null);

  const availableYears = useMemo(() => {
    const set = new Set<number>(closings.map((c) => c.period_year));
    return Array.from(set).sort((a, b) => b - a);
  }, [closings]);

  const filteredClosings = useMemo(() => {
    return [...closings]
      .filter((c) => {
        const cType = c.closing_type || 'monthly';
        if (filterYear !== 'all' && c.period_year !== Number(filterYear)) return false;
        if (filterType !== 'all' && cType !== filterType) return false;
        if (filterMonth !== 'all' && c.period_month !== Number(filterMonth)) return false;
        if (filterStatus !== 'all' && c.status !== filterStatus) return false;
        return true;
      })
      .sort((a, b) => {
        if (a.period_year !== b.period_year) return b.period_year - a.period_year;
        if (a.period_month !== b.period_month) return b.period_month - a.period_month;
        return b.version - a.version;
      });
  }, [closings, filterYear, filterMonth, filterType, filterStatus]);

  const activeDetail = selectedClosing || initialSelectedClosing;

  const relatedVersions = useMemo(() => {
    if (!activeDetail) return [];
    const dType = activeDetail.closing_type || 'monthly';
    return closings
      .filter(
        (c) =>
          (c.closing_type || 'monthly') === dType &&
          c.period_year === activeDetail.period_year &&
          c.period_month === activeDetail.period_month
      )
      .sort((a, b) => b.version - a.version);
  }, [closings, activeDetail]);

  if (!isOpen) return null;

  const formatPeriodLabel = (c: MonthlyClosingRecordLike) =>
    (c.closing_type || 'monthly') === 'annual'
      ? `Anual ${c.period_year} (Ene–Dic)`
      : `${MONTH_NAMES[c.period_month - 1]} ${c.period_year}`;

  const handleRequestSnapshotPdf = (c: MonthlyClosingRecordLike) => {
    const s = c.snapshot_summary;
    if (!s) {
      setPdfNotice(`El cierre ${c.closing_code} aún no tiene snapshot congelado.`);
      return;
    }
    const win = window.open('', '_blank', 'width=840,height=900');
    if (!win) {
      setPdfNotice(`Habilita las ventanas emergentes para imprimir el Acta PDF de ${c.closing_code}.`);
      return;
    }
    win.document.write(`<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Acta ${c.closing_code}</title>
      <style>body{font-family:system-ui,sans-serif;padding:32px;color:#0f172a}h1{font-size:18px;margin-bottom:4px}
      .meta{font-size:12px;color:#475569;margin-bottom:20px}table{width:100%;border-collapse:collapse;margin-top:12px;font-size:13px}
      th,td{border:1px solid #cbd5e1;padding:8px;text-align:left}th{background:#f1f5f9}.mono{font-family:monospace}</style>
      </head><body>
      <h1>Acta Oficial de Cierre Global — ${c.closing_code}</h1>
      <div class="meta">Período: ${formatPeriodLabel(c)} · Versión: V${c.version} · Estado: ${c.status.toUpperCase()} · SHA-256: <span class="mono">${s.snapshot_sha256 || c.candidate_snapshot_sha256 || 'N/D'}</span></div>
      <table>
        <tr><th>Indicador (Snapshot Inmutable)</th><th>Valor</th></tr>
        <tr><td>Facturación Bruta</td><td class="mono">Bs. ${s.gross_facturacion.toFixed(2)}</td></tr>
        <tr><td>Participación Motoqueros (80%)</td><td class="mono">Bs. ${s.driver_payout_80.toFixed(2)}</td></tr>
        <tr><td>Comisión Bruta MotoJAT (20%, no utilidad neta)</td><td class="mono">Bs. ${s.central_commission_20.toFixed(2)}</td></tr>
        <tr><td>Cobros Empresariales</td><td class="mono">Bs. ${s.period_corporate_payments.toFixed(2)}</td></tr>
        <tr><td>Cuentas por Cobrar (Inicial / Cierre)</td><td class="mono">Bs. ${(s.opening_receivables ?? 0).toFixed(2)} / Bs. ${(s.closing_receivables ?? 0).toFixed(2)}</td></tr>
        <tr><td>Liquidaciones Pagadas (Saliente)</td><td class="mono">Bs. ${s.paid_settlements_amount.toFixed(2)}</td></tr>
        <tr><td>Rendiciones Recibidas (Entrante)</td><td class="mono">Bs. ${(s.renditions_received_amount ?? 0).toFixed(2)}</td></tr>
        <tr><td>Reverso Extraordinario por Anulaciones</td><td class="mono">Bs. ${(s.void_reversals_amount ?? 0).toFixed(2)}</td></tr>
        <tr><td>Por Pagar a Motoqueros (Cierre)</td><td class="mono">Bs. ${(s.closing_drivers_payable ?? 0).toFixed(2)}</td></tr>
        <tr><td>Por Cobrar a Motoqueros (Cierre)</td><td class="mono">Bs. ${(s.closing_drivers_receivable ?? 0).toFixed(2)}</td></tr>
      </table>
      </body></html>`);
    win.document.close();
    win.focus();
    win.print();
    setPdfNotice(`Acta PDF de ${c.closing_code} generada directamente desde el snapshot inmutable.`);
  };

  return (
    <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="bg-[#1E293B] border border-[#334155] rounded-2xl w-full max-w-6xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="p-5 bg-[#0F172A] border-b border-[#334155] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <History className="w-5 h-5 text-[#FDDE12]" />
            <div>
              <h3 className="text-sm font-bold text-white font-heading">
                Historial y Consulta de Cierres (Solo Lectura)
              </h3>
              <p className="text-[11px] text-slate-400">
                Fotografías históricas inmutables · Sin recálculo sobre datos operativos actuales
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setSelectedClosing(null);
              setPdfNotice(null);
              onClose();
            }}
            className="text-slate-400 hover:text-white p-1.5 rounded-lg hover:bg-slate-800"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto flex-1 space-y-5 text-xs">
          {/* Filters */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 bg-[#0F172A]/70 p-3.5 rounded-xl border border-[#334155]">
            <div>
              <label className="block text-[10px] uppercase font-bold text-slate-400 mb-1">Año</label>
              <select
                value={filterYear}
                onChange={(e) => setFilterYear(e.target.value)}
                aria-label="Filtrar historial por año"
                className="w-full bg-[#1E293B] border border-[#334155] text-white rounded-lg px-2.5 py-1.5"
              >
                <option value="all">Todos los años</option>
                {availableYears.map((y) => (
                  <option key={y} value={String(y)}>
                    {y}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[10px] uppercase font-bold text-slate-400 mb-1">Tipo</label>
              <select
                value={filterType}
                onChange={(e) => setFilterType(e.target.value as 'all' | 'monthly' | 'annual')}
                aria-label="Filtrar historial por tipo"
                className="w-full bg-[#1E293B] border border-[#334155] text-white rounded-lg px-2.5 py-1.5"
              >
                <option value="all">Todos (Mensual y Anual)</option>
                <option value="monthly">Mensual</option>
                <option value="annual">Anual</option>
              </select>
            </div>

            <div>
              <label className="block text-[10px] uppercase font-bold text-slate-400 mb-1">Período</label>
              <select
                value={filterMonth}
                onChange={(e) => setFilterMonth(e.target.value)}
                aria-label="Filtrar historial por período"
                className="w-full bg-[#1E293B] border border-[#334155] text-white rounded-lg px-2.5 py-1.5"
              >
                <option value="all">Todos los períodos</option>
                <option value="0">Cierre Anual (Ene–Dic)</option>
                {MONTH_NAMES.map((m, idx) => (
                  <option key={m} value={String(idx + 1)}>
                    {m}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[10px] uppercase font-bold text-slate-400 mb-1">Estado</label>
              <select
                value={filterStatus}
                onChange={(e) => setFilterStatus(e.target.value)}
                aria-label="Filtrar historial por estado"
                className="w-full bg-[#1E293B] border border-[#334155] text-white rounded-lg px-2.5 py-1.5"
              >
                <option value="all">Todos los estados</option>
                <option value="closed">Cerrado</option>
                <option value="reopened">Reabierto</option>
                <option value="validated">Validado</option>
                <option value="draft">Borrador</option>
              </select>
            </div>
          </div>

          {/* Table */}
          <div className="overflow-x-auto rounded-xl border border-[#334155]">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#334155] bg-[#0F172A] text-slate-400 uppercase text-[10px]">
                  <th className="py-2.5 px-3">Código</th>
                  <th className="py-2.5 px-3">Tipo</th>
                  <th className="py-2.5 px-3">Período</th>
                  <th className="py-2.5 px-3">Versión</th>
                  <th className="py-2.5 px-3">Estado</th>
                  <th className="py-2.5 px-3">Ejecución</th>
                  <th className="py-2.5 px-3">Responsable</th>
                  <th className="py-2.5 px-3 text-right">Detalle</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#334155] text-slate-300">
                {filteredClosings.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-8 px-4 text-center text-slate-400">
                      No existen cierres registrados que coincidan con los filtros seleccionados.
                    </td>
                  </tr>
                ) : (
                  filteredClosings.map((c) => {
                    const st = STATUS_LABELS[c.status] || STATUS_LABELS.draft;
                    return (
                      <tr key={c.id} className="hover:bg-[#334155]/30">
                        <td className="py-2.5 px-3 font-mono font-bold text-white">{c.closing_code}</td>
                        <td className="py-2.5 px-3">
                          {(c.closing_type || 'monthly') === 'annual' ? 'Anual' : 'Mensual'}
                        </td>
                        <td className="py-2.5 px-3 font-semibold text-slate-200">{formatPeriodLabel(c)}</td>
                        <td className="py-2.5 px-3 font-mono">V{c.version}</td>
                        <td className="py-2.5 px-3">
                          <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${st.badgeClass}`}>
                            {st.label}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 font-mono text-slate-400">
                          {c.closed_at
                            ? new Date(c.closed_at).toLocaleString('es-BO', { timeZone: 'America/La_Paz' })
                            : '—'}
                        </td>
                        <td className="py-2.5 px-3 text-slate-300">{c.closed_by_name || '—'}</td>
                        <td className="py-2.5 px-3 text-right">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedClosing(c);
                              setPdfNotice(null);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 bg-purple-500/15 hover:bg-purple-500/25 text-purple-300 border border-purple-500/30 rounded-lg text-[11px] font-semibold"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>Ver detalle</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Selected Snapshot Detail */}
          {activeDetail && (
            <div className="p-5 bg-[#0F172A] border border-purple-500/40 rounded-2xl space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#334155] pb-3">
                <div className="flex items-center gap-2.5">
                  <FileText className="w-5 h-5 text-[#FDDE12]" />
                  <div>
                    <h4 className="font-bold text-white text-sm font-mono">
                      {activeDetail.closing_code} · {formatPeriodLabel(activeDetail)} (V{activeDetail.version})
                    </h4>
                    <p className="text-[11px] text-slate-400">
                      Snapshot histórico inmutable · Solo lectura
                    </p>
                  </div>
                </div>
                {canDownloadPdf && activeDetail.status === 'closed' && (
                  <button
                    type="button"
                    onClick={() => handleRequestSnapshotPdf(activeDetail)}
                    className="px-3.5 py-2 bg-[#FDDE12]/10 hover:bg-[#FDDE12]/20 text-[#FDDE12] border border-[#FDDE12]/30 rounded-xl font-bold text-xs inline-flex items-center gap-1.5"
                  >
                    <Download className="w-4 h-4" />
                    <span>Descargar Acta PDF</span>
                  </button>
                )}
              </div>

              {pdfNotice && (
                <div className="p-3 bg-sky-500/10 border border-sky-500/30 rounded-xl text-sky-300 flex items-center gap-2">
                  <Info className="w-4 h-4 flex-shrink-0" />
                  <span>{pdfNotice}</span>
                </div>
              )}

              {activeDetail.snapshot_summary ? (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 font-mono">
                    <div className="p-3 bg-[#1E293B] rounded-xl border border-[#334155]">
                      <span className="text-[10px] text-slate-400 uppercase block">Facturación Bruta</span>
                      <strong className="text-white text-sm">
                        Bs. {activeDetail.snapshot_summary.gross_facturacion.toFixed(2)}
                      </strong>
                    </div>
                    <div className="p-3 bg-[#1E293B] rounded-xl border border-[#334155]">
                      <span className="text-[10px] text-slate-400 uppercase block">Base Motoqueros (80%)</span>
                      <strong className="text-sky-300 text-sm">
                        Bs. {activeDetail.snapshot_summary.driver_payout_80.toFixed(2)}
                      </strong>
                    </div>
                    <div className="p-3 bg-[#1E293B] rounded-xl border border-[#334155]">
                      <span className="text-[10px] text-slate-400 uppercase block">Comisión Bruta (20%)</span>
                      <strong className="text-[#FDDE12] text-sm">
                        Bs. {activeDetail.snapshot_summary.central_commission_20.toFixed(2)}
                      </strong>
                    </div>
                    <div className="p-3 bg-[#1E293B] rounded-xl border border-[#334155]">
                      <span className="text-[10px] text-slate-400 uppercase block">Cobros Empresas</span>
                      <strong className="text-emerald-400 text-sm">
                        Bs. {activeDetail.snapshot_summary.period_corporate_payments.toFixed(2)}
                      </strong>
                    </div>
                    <div className="p-3 bg-[#1E293B] rounded-xl border border-[#334155]">
                      <span className="text-[10px] text-slate-400 uppercase block">Pagos / Rendiciones</span>
                      <strong className="text-sky-300 text-xs font-mono">
                        Bs. {activeDetail.snapshot_summary.paid_settlements_amount.toFixed(2)} / Bs. {(activeDetail.snapshot_summary.renditions_received_amount ?? 0).toFixed(2)}
                      </strong>
                    </div>
                    <div className="p-3 bg-[#1E293B] rounded-xl border border-[#334155]">
                      <span className="text-[10px] text-slate-400 uppercase block">Por Pagar Motoqueros</span>
                      <strong className="text-sky-300 text-sm">
                        Bs. {(activeDetail.snapshot_summary.closing_drivers_payable ?? 0).toFixed(2)}
                      </strong>
                    </div>
                    <div className="p-3 bg-[#1E293B] rounded-xl border border-[#334155]">
                      <span className="text-[10px] text-slate-400 uppercase block">Por Cobrar Motoqueros</span>
                      <strong className="text-amber-300 text-sm">
                        Bs. {(activeDetail.snapshot_summary.closing_drivers_receivable ?? 0).toFixed(2)}
                      </strong>
                    </div>
                  </div>
                  {(activeDetail.snapshot_summary.snapshot_sha256 || activeDetail.candidate_snapshot_sha256) && (
                    <p className="text-[10px] font-mono text-slate-400 break-all">
                      SHA-256: {activeDetail.snapshot_summary.snapshot_sha256 || activeDetail.candidate_snapshot_sha256}
                    </p>
                  )}
                </div>
              ) : (
                <p className="text-slate-400">
                  Este borrador aún no tiene snapshot ejecutado.
                </p>
              )}

              {(activeDetail.observations ||
                activeDetail.reopen_reason ||
                activeDetail.invalidation_reason ||
                (activeDetail.annual_divergences && activeDetail.annual_divergences.length > 0)) && (
                <div className="p-3 bg-[#1E293B] rounded-xl border border-[#334155] space-y-1.5">
                  {activeDetail.observations && (
                    <p className="text-slate-300">
                      <strong>Observaciones:</strong> {activeDetail.observations}
                    </p>
                  )}
                  {activeDetail.invalidation_reason && (
                    <p className="text-sky-300">
                      <strong>Motivo de invalidación:</strong> {activeDetail.invalidation_reason}
                    </p>
                  )}
                  {activeDetail.reopen_reason && (
                    <p className="text-amber-300 flex items-center gap-1.5">
                      <RotateCcw className="w-3.5 h-3.5 flex-shrink-0" />
                      <span>
                        <strong>Motivo de reapertura ({activeDetail.reopened_by_name || 'Soporte'}):</strong>{' '}
                        {activeDetail.reopen_reason}
                      </span>
                    </p>
                  )}
                  {activeDetail.annual_divergences && activeDetail.annual_divergences.length > 0 && (
                    <p className="text-amber-300">
                      <strong>Divergencias anuales detectadas:</strong>{' '}
                      {activeDetail.annual_divergences
                        .map(
                          (d) =>
                            `Mes ${String(d.period_month).padStart(2, '0')} (Snapshot V${d.snapshot_version} → Actual ${
                              d.current_version ? `V${d.current_version}` : 'Reabierto'
                            })`
                        )
                        .join(', ')}
                    </p>
                  )}
                </div>
              )}

              {/* All versions of same period */}
              {relatedVersions.length > 0 && (
                <div className="space-y-1.5">
                  <span className="text-[10px] uppercase font-bold text-slate-400">
                    Versiones registradas para este período ({relatedVersions.length})
                  </span>
                  <div className="flex flex-wrap gap-2">
                    {relatedVersions.map((rv) => (
                      <button
                        key={rv.id}
                        type="button"
                        onClick={() => setSelectedClosing(rv)}
                        className={`px-3 py-1 rounded-lg border text-[11px] font-mono ${
                          rv.id === activeDetail.id
                            ? 'bg-purple-500/20 border-purple-400 text-white'
                            : 'bg-[#1E293B] border-[#334155] text-slate-300 hover:border-slate-500'
                        }`}
                      >
                        {rv.closing_code} ({STATUS_LABELS[rv.status]?.label || rv.status})
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
