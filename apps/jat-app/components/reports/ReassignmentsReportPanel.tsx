'use client';

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { getRideReassignments } from '@/lib/services/rides';
import {
  getLaPazDateString,
  ReassignmentPeriodPreset,
  resolveReassignmentsPeriodBounds,
} from '@/lib/reports/dashboard-kpis';
import { AlertCircle, Calendar, Loader2, RefreshCw } from 'lucide-react';

interface ReassignmentRow {
  id: string;
  ride_id: string;
  previous_driver_id: string | null;
  previous_movil_number: number;
  new_driver_id: string | null;
  new_movil_number: number;
  reason_category: string;
  reason_detail?: string | null;
  created_at: string;
  ride?: {
    id: string;
    ride_code?: string | null;
    requester_person?: string | null;
    requester_company?: string | null;
  } | null;
  previous_driver?: {
    profile?: { full_name?: string | null } | null;
  } | null;
  new_driver?: {
    profile?: { full_name?: string | null } | null;
  } | null;
  reassigned_by_profile?: {
    full_name?: string | null;
  } | null;
}

const PERIOD_OPTIONS: { id: ReassignmentPeriodPreset; label: string }[] = [
  { id: 'today', label: 'Hoy' },
  { id: 'week', label: 'Esta semana' },
  { id: 'month', label: 'Este mes' },
  { id: 'quarter', label: 'Trimestre' },
  { id: 'semester', label: 'Semestre' },
  { id: 'year', label: 'Año' },
  { id: 'custom', label: 'Personalizado' },
  { id: 'all', label: 'Todo el historial' },
];

export default function ReassignmentsReportPanel() {
  const initialToday = useMemo(() => getLaPazDateString(new Date()), []);
  const [preset, setPreset] = useState<ReassignmentPeriodPreset>('month');
  const [customStart, setCustomStart] = useState<string>(initialToday);
  const [customEnd, setCustomEnd] = useState<string>(initialToday);

  const [reassignments, setReassignments] = useState<ReassignmentRow[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const resolvedBounds = useMemo(
    () => resolveReassignmentsPeriodBounds(preset, customStart, customEnd, initialToday),
    [preset, customStart, customEnd, initialToday]
  );

  const loadReassignments = useCallback(async () => {
    if (resolvedBounds.error) {
      setErrorMsg(resolvedBounds.error);
      setReassignments([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    setErrorMsg(null);
    try {
      const { data, error } = await getRideReassignments({
        startDate: resolvedBounds.startIso,
        endDate: resolvedBounds.endIso,
      });

      if (error || !data) {
        setErrorMsg(error?.message || 'Error al cargar reasignaciones operativas.');
        setReassignments([]);
        return;
      }

      setReassignments(data as ReassignmentRow[]);
    } catch (err: unknown) {
      const e = err as Error;
      setErrorMsg(e.message || 'Error al cargar reasignaciones operativas.');
      setReassignments([]);
    } finally {
      setLoading(false);
    }
  }, [resolvedBounds.startIso, resolvedBounds.endIso, resolvedBounds.error]);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (active) void loadReassignments();
    });
    return () => {
      active = false;
    };
  }, [loadReassignments]);

  return (
    <div className="space-y-6">
      <div className="p-6 bg-[#1E293B] border border-[#334155] rounded-2xl shadow-lg space-y-4">
        <div className="flex items-center gap-3">
          <div className="p-3 bg-amber-500/10 border border-amber-500/30 text-amber-400 rounded-xl">
            <RefreshCw className="w-6 h-6" />
          </div>
          <div>
            <h3 className="text-lg font-bold text-white font-heading">
              Trazabilidad de Reasignaciones Operativas
            </h3>
            <p className="text-xs text-slate-400">
              Auditoría y control de carreras transferidas de un motoquero a otro por motivos de fuerza mayor u operativos
            </p>
          </div>
        </div>

        {/* Selector de período debajo del encabezado y antes de las tarjetas */}
        <div className="pt-2 border-t border-[#334155]/70 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Período de reasignaciones">
            {PERIOD_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setPreset(opt.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                  preset === opt.id
                    ? 'bg-[#FDDE12] text-[#0F172A] shadow-sm'
                    : 'bg-[#0F172A] text-slate-300 border border-[#334155] hover:text-white hover:border-slate-500'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            {preset === 'custom' && (
              <div className="flex flex-wrap items-center gap-2">
                <Calendar className="w-4 h-4 text-[#FDDE12]" />
                <input
                  type="date"
                  value={customStart}
                  onChange={(e) => setCustomStart(e.target.value)}
                  aria-label="Fecha inicial de reasignaciones"
                  className="bg-[#0F172A] border border-[#334155] text-white text-xs rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-[#FDDE12]"
                />
                <span className="text-slate-400">al</span>
                <input
                  type="date"
                  value={customEnd}
                  onChange={(e) => setCustomEnd(e.target.value)}
                  aria-label="Fecha final de reasignaciones"
                  className="bg-[#0F172A] border border-[#334155] text-white text-xs rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-[#FDDE12]"
                />
              </div>
            )}

            {preset === 'all' ? (
              <span className="text-[11px] font-mono text-slate-400">
                Mostrando todo el historial registrado
              </span>
            ) : (
              resolvedBounds.startStr &&
              resolvedBounds.endStr && (
                <span className="text-[11px] font-mono text-slate-400">
                  {resolvedBounds.startStr} al {resolvedBounds.endStr}
                </span>
              )
            )}
          </div>
        </div>

        {errorMsg && (
          <div className="p-3 bg-rose-500/10 border border-rose-500/30 rounded-xl text-rose-400 text-xs flex items-center gap-2">
            <AlertCircle className="w-4 h-4 flex-shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Summary Metric Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs pt-2">
          <div className="p-4 bg-[#0F172A] border border-[#334155] rounded-xl space-y-1">
            <span className="text-slate-400 uppercase text-[10px] font-bold tracking-wider">Total Reasignaciones</span>
            <p className="text-2xl font-bold text-white font-mono">{reassignments.length}</p>
            <p className="text-[10px] text-slate-500">Carreras reasignadas en el período</p>
          </div>

          <div className="p-4 bg-[#0F172A] border border-[#334155] rounded-xl space-y-1">
            <span className="text-slate-400 uppercase text-[10px] font-bold tracking-wider">Motivo Frecuente</span>
            <p className="text-sm font-bold text-amber-400 truncate">
              {(() => {
                if (reassignments.length === 0) return 'N/A';
                const counts: Record<string, number> = {};
                reassignments.forEach((r) => {
                  counts[r.reason_category] = (counts[r.reason_category] || 0) + 1;
                });
                let top = '';
                let max = 0;
                Object.entries(counts).forEach(([cat, cnt]) => {
                  if (cnt > max) {
                    max = cnt;
                    top = cat;
                  }
                });
                const categoryLabels: Record<string, string> = {
                  PINCHADURA: 'Pinchadura',
                  ACCIDENTE: 'Accidente',
                  FALLA_MECANICA: 'Falla Mecánica',
                  INDISPONIBILIDAD_MOTOQUERO: 'Indisposición',
                  PROBLEMA_MOVIL: 'Problema Móvil',
                  OTRO: 'Otro',
                };
                return `${categoryLabels[top] || top} (${max})`;
              })()}
            </p>
            <p className="text-[10px] text-slate-500">Causa principal registrada</p>
          </div>

          <div className="p-4 bg-[#0F172A] border border-[#334155] rounded-xl space-y-1">
            <span className="text-slate-400 uppercase text-[10px] font-bold tracking-wider">Motoquero Reemplazado (Top)</span>
            <p className="text-sm font-bold text-rose-400 truncate">
              {(() => {
                if (reassignments.length === 0) return 'N/A';
                const counts: Record<string, { movil: number; count: number }> = {};
                reassignments.forEach((r) => {
                  const k = r.previous_driver_id || 'unknown';
                  if (!counts[k]) counts[k] = { movil: r.previous_movil_number, count: 0 };
                  counts[k].count += 1;
                });
                let topMovil = 0;
                let max = 0;
                Object.values(counts).forEach((val) => {
                  if (val.count > max) {
                    max = val.count;
                    topMovil = val.movil;
                  }
                });
                return topMovil ? `Móvil #${topMovil} (${max})` : 'N/A';
              })()}
            </p>
            <p className="text-[10px] text-slate-500">Mayor cantidad de cesiones</p>
          </div>

          <div className="p-4 bg-[#0F172A] border border-[#334155] rounded-xl space-y-1">
            <span className="text-slate-400 uppercase text-[10px] font-bold tracking-wider">Motoquero Receptor (Top)</span>
            <p className="text-sm font-bold text-emerald-400 truncate">
              {(() => {
                if (reassignments.length === 0) return 'N/A';
                const counts: Record<string, { movil: number; count: number }> = {};
                reassignments.forEach((r) => {
                  const k = r.new_driver_id || 'unknown';
                  if (!counts[k]) counts[k] = { movil: r.new_movil_number, count: 0 };
                  counts[k].count += 1;
                });
                let topMovil = 0;
                let max = 0;
                Object.values(counts).forEach((val) => {
                  if (val.count > max) {
                    max = val.count;
                    topMovil = val.movil;
                  }
                });
                return topMovil ? `Móvil #${topMovil} (${max})` : 'N/A';
              })()}
            </p>
            <p className="text-[10px] text-slate-500">Mayor soporte otorgado</p>
          </div>
        </div>
      </div>

      {/* Detailed Traceability Table */}
      <div className="bg-[#1E293B] border border-[#334155] rounded-2xl shadow-lg overflow-hidden">
        <div className="p-4 bg-[#0F172A] border-b border-[#334155] flex items-center justify-between">
          <h4 className="font-bold text-white text-xs uppercase tracking-wider">
            Historial Detallado de Reasignaciones ({reassignments.length})
          </h4>
        </div>

        {loading ? (
          <div className="p-12 text-center text-slate-400 flex flex-col items-center gap-3">
            <Loader2 className="w-7 h-7 animate-spin text-[#FDDE12]" />
            <span className="text-xs">Cargando reasignaciones operativas...</span>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-slate-300">
              <thead className="bg-[#0F172A]/80 border-b border-[#334155] text-[11px] font-bold text-slate-400 uppercase">
                <tr>
                  <th className="p-3">Fecha y Hora</th>
                  <th className="p-3">Código Carrera</th>
                  <th className="p-3">Solicitante</th>
                  <th className="p-3">Motoquero Reemplazado</th>
                  <th className="p-3">Motoquero Receptor</th>
                  <th className="p-3">Motivo Operativo</th>
                  <th className="p-3">Detalle</th>
                  <th className="p-3">Operador</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#334155]">
                {reassignments.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="p-8 text-center text-slate-500">
                      No hay registros de reasignaciones para el período seleccionado.
                    </td>
                  </tr>
                ) : (
                  reassignments.map((r) => (
                    <tr key={r.id} className="hover:bg-slate-800/50 transition-colors">
                      <td className="p-3 font-mono text-[11px] text-slate-400 whitespace-nowrap">
                        {new Date(r.created_at).toLocaleString('es-BO', {
                          timeZone: 'America/La_Paz',
                          day: '2-digit',
                          month: '2-digit',
                          year: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </td>
                      <td className="p-3 font-mono font-bold text-sky-400 whitespace-nowrap">
                        {r.ride?.ride_code || 'N/A'}
                      </td>
                      <td className="p-3">
                        <div className="font-medium text-white">{r.ride?.requester_person || 'N/A'}</div>
                        <div className="text-[10px] text-indigo-300">{r.ride?.requester_company || 'Particular'}</div>
                      </td>
                      <td className="p-3">
                        <span className="font-bold text-amber-400">Móvil #{r.previous_movil_number}</span>
                        {r.previous_driver?.profile?.full_name && (
                          <span className="text-[10px] text-slate-400 block">{r.previous_driver.profile.full_name}</span>
                        )}
                      </td>
                      <td className="p-3">
                        <span className="font-bold text-emerald-400">Móvil #{r.new_movil_number}</span>
                        {r.new_driver?.profile?.full_name && (
                          <span className="text-[10px] text-slate-400 block">{r.new_driver.profile.full_name}</span>
                        )}
                      </td>
                      <td className="p-3 whitespace-nowrap">
                        {r.reason_category === 'PINCHADURA' && (
                          <span className="px-2 py-0.5 bg-amber-500/10 text-amber-400 border border-amber-500/30 rounded text-[10px] font-bold">
                            🔧 PINCHADURA
                          </span>
                        )}
                        {r.reason_category === 'ACCIDENTE' && (
                          <span className="px-2 py-0.5 bg-rose-500/10 text-rose-400 border border-rose-500/30 rounded text-[10px] font-bold">
                            🚨 ACCIDENTE
                          </span>
                        )}
                        {r.reason_category === 'FALLA_MECANICA' && (
                          <span className="px-2 py-0.5 bg-purple-500/10 text-purple-400 border border-purple-500/30 rounded text-[10px] font-bold">
                            ⚙️ FALLA MECÁNICA
                          </span>
                        )}
                        {r.reason_category === 'INDISPONIBILIDAD_MOTOQUERO' && (
                          <span className="px-2 py-0.5 bg-sky-500/10 text-sky-400 border border-sky-500/30 rounded text-[10px] font-bold">
                            👤 INDISPOSICIÓN
                          </span>
                        )}
                        {r.reason_category === 'PROBLEMA_MOVIL' && (
                          <span className="px-2 py-0.5 bg-indigo-500/10 text-indigo-400 border border-indigo-500/30 rounded text-[10px] font-bold">
                            📱 PROBLEMA MÓVIL
                          </span>
                        )}
                        {r.reason_category === 'OTRO' && (
                          <span className="px-2 py-0.5 bg-slate-500/10 text-slate-300 border border-slate-500/30 rounded text-[10px] font-bold">
                            📋 OTRO
                          </span>
                        )}
                      </td>
                      <td className="p-3 max-w-[200px] truncate text-slate-300">
                        {r.reason_detail || '-'}
                      </td>
                      <td className="p-3 text-slate-300 whitespace-nowrap">
                        {r.reassigned_by_profile?.full_name || 'Sistema'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
