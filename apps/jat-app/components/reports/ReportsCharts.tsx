'use client';

import React, { useState } from 'react';
import { MonthlyBillingRow, PieSliceItem, WeeklyBillingRow } from '@/lib/reports/dashboard-kpis';

interface PaymentMethodDonutChartProps {
  slices: PieSliceItem[];
  totalRides: number;
}

export function PaymentMethodDonutChart({ slices, totalRides }: PaymentMethodDonutChartProps) {
  const radius = 56;
  const strokeWidth = 22;
  const circumference = 2 * Math.PI * radius;

  const nonZeroSlices = slices.filter((s) => s.count > 0);
  const segments = nonZeroSlices.reduce<
    (PieSliceItem & { dashLength: number; dashOffset: number })[]
  >((acc, slice) => {
    const prevSum = acc.reduce((sum, item) => sum + item.dashLength, 0);
    const dashLength = totalRides > 0 ? (slice.count / totalRides) * circumference : 0;
    acc.push({
      ...slice,
      dashLength,
      dashOffset: -prevSum,
    });
    return acc;
  }, []);

  const percentSum =
    totalRides > 0
      ? slices.reduce((acc, s) => acc + s.percentage, 0).toFixed(1)
      : '0.0';

  return (
    <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-5 shadow-lg space-y-4">
      <div className="flex items-center justify-between border-b border-[#334155] pb-3">
        <div>
          <h3 className="font-bold text-sm text-white">Distribución de Carreras por Método de Pago</h3>
          <p className="text-[11px] text-slate-400">Conteo único de carreras completadas en el período</p>
        </div>
        <span className="text-[10px] font-mono text-slate-400 bg-[#0F172A] px-2 py-1 rounded border border-[#334155]">
          Suma: {percentSum}%
        </span>
      </div>

      <div className="flex flex-col sm:flex-row items-center gap-6">
        {/* SVG Donut */}
        <div className="relative w-40 h-40 flex-shrink-0 flex items-center justify-center">
          <svg viewBox="0 0 160 160" className="w-full h-full -rotate-90" aria-label="Gráfico circular por método de pago">
            <circle
              cx="80"
              cy="80"
              r={radius}
              fill="transparent"
              stroke="#0F172A"
              strokeWidth={strokeWidth}
            />
            {totalRides > 0 &&
              segments.map((seg) => (
                <circle
                  key={seg.key}
                  cx="80"
                  cy="80"
                  r={radius}
                  fill="transparent"
                  stroke={seg.color}
                  strokeWidth={strokeWidth}
                  strokeDasharray={`${seg.dashLength} ${circumference}`}
                  strokeDashoffset={seg.dashOffset}
                  strokeLinecap="butt"
                />
              ))}
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none">
            <span className="text-2xl font-extrabold text-white font-mono leading-none">
              {totalRides}
            </span>
            <span className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider mt-1">
              Carreras
            </span>
          </div>
        </div>

        {/* Legend */}
        <div className="flex-1 w-full space-y-2.5">
          {slices.map((s) => (
            <div
              key={s.key}
              className="p-2.5 bg-[#0F172A] border border-[#334155] rounded-xl flex items-center justify-between gap-3 text-xs"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <span
                  className="w-3 h-3 rounded-full flex-shrink-0"
                  style={{ backgroundColor: s.color }}
                />
                <div className="min-w-0">
                  <p className="font-bold text-white truncate">{s.label}</p>
                  <p className="text-[10px] text-slate-400">
                    {s.count} {s.count === 1 ? 'carrera' : 'carreras'} • Bs. {s.amount.toFixed(2)}
                  </p>
                </div>
              </div>
              <span className="font-mono font-extrabold text-sm text-white flex-shrink-0">
                {s.percentage.toFixed(1)}%
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

interface BillingEvolutionChartProps {
  monthlyRows: MonthlyBillingRow[];
  weeklyRows: WeeklyBillingRow[];
  year: number;
  weeklyRangeLabel: string;
  loading?: boolean;
}

export function BillingEvolutionChart({
  monthlyRows,
  weeklyRows,
  year,
  weeklyRangeLabel,
  loading = false,
}: BillingEvolutionChartProps) {
  const [granularity, setGranularity] = useState<'monthly' | 'weekly'>('monthly');
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);

  const activeItems =
    granularity === 'monthly'
      ? monthlyRows.map((r) => ({
          key: r.monthKey,
          label: r.label,
          tooltipTitle: `${r.label} ${year}`,
          ticket_amount: r.ticket_amount,
          cash_amount: r.cash_amount,
          qr_amount: r.qr_amount,
          unspecified_amount: r.unspecified_amount,
          total_amount: r.total_amount,
          total_rides: r.total_rides,
        }))
      : weeklyRows.map((w) => ({
          key: w.weekKey,
          label: w.label,
          tooltipTitle: `${w.label} (${w.rangeLabel})`,
          ticket_amount: w.ticket_amount,
          cash_amount: w.cash_amount,
          qr_amount: w.qr_amount,
          unspecified_amount: w.unspecified_amount,
          total_amount: w.total_amount,
          total_rides: w.total_rides,
        }));

  const hoveredItem = activeItems.find((i) => i.key === hoveredKey) || null;
  const maxTotal = Math.max(...activeItems.map((r) => r.total_amount), 0);

  return (
    <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-5 shadow-lg space-y-4 relative">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#334155] pb-3">
        <div>
          <h3 className="font-bold text-sm text-white">
            {granularity === 'monthly'
              ? `Evolución Mensual de Facturación (${year})`
              : `Evolución Semanal (${weeklyRangeLabel})`}
          </h3>
          <p className="text-[11px] text-slate-400">
            Barras apiladas por método de pago (Tickets, Efectivo y QR)
          </p>
        </div>

        <div className="flex items-center gap-3 flex-wrap">
          <div className="inline-flex rounded-xl bg-[#0F172A] border border-[#334155] p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => {
                setGranularity('monthly');
                setHoveredKey(null);
              }}
              className={`px-3 py-1 rounded-lg font-bold transition-colors ${
                granularity === 'monthly'
                  ? 'bg-[#FDDE12] text-[#0F172A]'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Mensual
            </button>
            <button
              type="button"
              onClick={() => {
                setGranularity('weekly');
                setHoveredKey(null);
              }}
              className={`px-3 py-1 rounded-lg font-bold transition-colors ${
                granularity === 'weekly'
                  ? 'bg-[#FDDE12] text-[#0F172A]'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Semanal
            </button>
          </div>
        </div>
      </div>

      {/* Legend */}
      <div className="flex items-center gap-4 text-[11px] text-slate-300 flex-wrap">
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-sm bg-purple-500" />
          Tickets
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-sm bg-amber-500" />
          Efectivo
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-sm bg-sky-400" />
          QR
        </span>
      </div>

      {/* Tooltip / Active Bar Summary */}
      <div className="min-h-[38px] px-3.5 py-2 bg-[#0F172A] border border-[#334155] rounded-xl flex flex-wrap items-center justify-between gap-3 text-xs">
        {hoveredItem ? (
          <>
            <div className="font-bold text-white">
              {hoveredItem.tooltipTitle}{' '}
              <span className="text-slate-400 font-normal">({hoveredItem.total_rides} carreras)</span>
            </div>
            <div className="flex items-center gap-4 flex-wrap font-mono text-[11px]">
              <span className="text-purple-300">Tickets: Bs. {hoveredItem.ticket_amount.toFixed(2)}</span>
              <span className="text-amber-300">Efectivo: Bs. {hoveredItem.cash_amount.toFixed(2)}</span>
              <span className="text-sky-300">QR: Bs. {hoveredItem.qr_amount.toFixed(2)}</span>
              {hoveredItem.unspecified_amount > 0 && (
                <span className="text-slate-300">Sin esp.: Bs. {hoveredItem.unspecified_amount.toFixed(2)}</span>
              )}
              <span className="text-[#FDDE12] font-extrabold">Total: Bs. {hoveredItem.total_amount.toFixed(2)}</span>
            </div>
          </>
        ) : (
          <span className="text-[11px] text-slate-400">
            {loading
              ? 'Cargando evolución de facturación...'
              : 'Pasa el cursor o toca una barra para ver el detalle por método y total.'}
          </span>
        )}
      </div>

      {/* Stacked Bars */}
      <div className="overflow-x-auto pb-1">
        {activeItems.length === 0 ? (
          <div className="h-44 flex items-center justify-center text-xs text-slate-400 bg-[#0F172A]/60 border border-[#334155] rounded-xl">
            No hay períodos operativos cerrados o en curso para mostrar.
          </div>
        ) : (
          <div
            className="grid gap-2 items-end h-52 min-w-[460px] pt-4 px-3 bg-[#0F172A]/60 border border-[#334155] rounded-xl"
            style={{ gridTemplateColumns: `repeat(${activeItems.length}, minmax(0, 1fr))` }}
          >
            {activeItems.map((row) => {
              const totalHeightPct =
                maxTotal > 0 ? Math.max((row.total_amount / maxTotal) * 100, row.total_amount > 0 ? 4 : 0) : 0;
              const ticketPct = row.total_amount > 0 ? (row.ticket_amount / row.total_amount) * 100 : 0;
              const cashPct = row.total_amount > 0 ? (row.cash_amount / row.total_amount) * 100 : 0;
              const qrPct = row.total_amount > 0 ? (row.qr_amount / row.total_amount) * 100 : 0;
              const unspPct = row.total_amount > 0 ? (row.unspecified_amount / row.total_amount) * 100 : 0;

              return (
                <button
                  key={row.key}
                  type="button"
                  onMouseEnter={() => setHoveredKey(row.key)}
                  onFocus={() => setHoveredKey(row.key)}
                  onClick={() => setHoveredKey(row.key)}
                  className="flex flex-col items-center justify-end h-full group focus:outline-none pb-2"
                  aria-label={`${row.tooltipTitle}: Total Bs. ${row.total_amount.toFixed(2)}`}
                >
                  <div className="w-full max-w-[38px] h-36 flex flex-col justify-end rounded-t-md overflow-hidden bg-slate-800/40 group-hover:ring-1 group-hover:ring-[#FDDE12]/70 transition-all">
                    <div
                      className="w-full flex flex-col justify-end transition-all duration-300"
                      style={{ height: `${totalHeightPct}%` }}
                    >
                      {unspPct > 0 && (
                        <div className="w-full bg-slate-400" style={{ height: `${unspPct}%` }} />
                      )}
                      {qrPct > 0 && (
                        <div className="w-full bg-sky-400" style={{ height: `${qrPct}%` }} />
                      )}
                      {cashPct > 0 && (
                        <div className="w-full bg-amber-500" style={{ height: `${cashPct}%` }} />
                      )}
                      {ticketPct > 0 && (
                        <div className="w-full bg-purple-500" style={{ height: `${ticketPct}%` }} />
                      )}
                    </div>
                  </div>
                  <span className="text-[10px] font-bold text-slate-400 group-hover:text-[#FDDE12] mt-1.5 whitespace-nowrap">
                    {row.label}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
