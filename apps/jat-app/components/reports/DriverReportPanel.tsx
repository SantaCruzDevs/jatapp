'use client';

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  DriverAnalyticsRide,
  DriverPerformanceReport,
  getDriverAnalyticsReport,
} from '@/lib/services/executive-reports';
import {
  buildDriverEvolutionByGranularity,
  computeChartYAxisTicks,
  computeDriverReportKPIs,
  DriverEvolutionGranularity,
  DriverTableSortKey,
  filterSortPaginateDriverRows,
  getDaysInMonth,
  getLaPazDateString,
  getLaPazPeriodDateStrings,
  getMonthWeekDateRange,
  sortAndSliceDriverRanking,
} from '@/lib/reports/dashboard-kpis';
import DateRangePicker from '@/components/ui/DateRangePicker';
import {
  ArrowDownUp,
  Bike,
  BarChart3,
  ChevronLeft,
  ChevronRight,
  DollarSign,
  Loader2,
  Search,
  TrendingUp,
  Users,
  AlertCircle,
} from 'lucide-react';

const MONTH_NAMES = [
  'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre',
];

type DriverPeriodMode = 'weekly' | 'monthly' | 'annual' | 'custom';

export default function DriverReportPanel() {
  const initialToday = useMemo(() => getLaPazDateString(new Date()), []);
  const initialYear = Number(initialToday.slice(0, 4));
  const initialMonth = Number(initialToday.slice(5, 7));

  const [mode, setMode] = useState<DriverPeriodMode>('monthly');
  const [selectedYear, setSelectedYear] = useState<number>(initialYear);
  const [selectedMonth, setSelectedMonth] = useState<number>(initialMonth);
  const [selectedWeek, setSelectedWeek] = useState<1 | 2 | 3 | 4 | 5>(1);
  const [customStart, setCustomStart] = useState<string>(initialToday);
  const [customEnd, setCustomEnd] = useState<string>(initialToday);

  const [rows, setRows] = useState<DriverPerformanceReport[]>([]);
  const [rawRides, setRawRides] = useState<DriverAnalyticsRide[]>([]);
  const [excludedUnassignedCount, setExcludedUnassignedCount] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Chart 3 independent selectors (granularity + metric)
  const [evolutionGranularity, setEvolutionGranularity] = useState<DriverEvolutionGranularity>('weekly');
  const [evolutionMetric, setEvolutionMetric] = useState<'rides' | 'billing'>('rides');
  const [hoveredEvoKey, setHoveredEvoKey] = useState<string | null>(null);

  // Table search, sorting & pagination (10/page)
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [sortKey, setSortKey] = useState<DriverTableSortKey>('billing');
  const [sortOrder, setSortOrder] = useState<'desc' | 'asc'>('desc');
  const [tablePage, setTablePage] = useState<number>(1);

  const daysInSelectedMonth = getDaysInMonth(selectedYear, selectedMonth);
  const hasWeek5 = daysInSelectedMonth >= 29;
  const effectiveWeek: 1 | 2 | 3 | 4 | 5 =
    selectedWeek === 5 && !hasWeek5 ? 4 : selectedWeek;

  const activeRange = useMemo(() => {
    if (mode === 'weekly') {
      const w = getMonthWeekDateRange(selectedYear, selectedMonth, effectiveWeek);
      return { startStr: w.startStr, endStr: w.endStr };
    }
    if (mode === 'monthly') {
      const refStr = `${selectedYear}-${String(selectedMonth).padStart(2, '0')}-01`;
      return getLaPazPeriodDateStrings(refStr, 'month');
    }
    if (mode === 'annual') {
      return { startStr: `${selectedYear}-01-01`, endStr: `${selectedYear}-12-31` };
    }
    return { startStr: customStart, endStr: customEnd };
  }, [mode, selectedYear, selectedMonth, effectiveWeek, customStart, customEnd]);

  const loadAnalytics = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    setTablePage(1);
    try {
      const res = await getDriverAnalyticsReport({
        mode,
        year: selectedYear,
        startDateStr: activeRange.startStr,
        endDateStr: activeRange.endStr,
      });
      if (res.error || !res.report) {
        setErrorMsg(res.error?.message || 'Error al cargar reporte analítico de motoqueros');
        setRows([]);
        setRawRides([]);
        setExcludedUnassignedCount(0);
        return;
      }
      setRows(res.report);
      setRawRides(res.rides);
      setExcludedUnassignedCount(res.excludedUnassignedCount);
    } catch (err: unknown) {
      const e = err as Error;
      setErrorMsg(e.message || 'Error al cargar reporte analítico de motoqueros');
      setRows([]);
      setRawRides([]);
      setExcludedUnassignedCount(0);
    } finally {
      setLoading(false);
    }
  }, [mode, selectedYear, activeRange.startStr, activeRange.endStr]);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (active) void loadAnalytics();
    });
    return () => {
      active = false;
    };
  }, [loadAnalytics]);

  const kpis = useMemo(() => computeDriverReportKPIs(rows), [rows]);

  const top10ByRides = useMemo(
    () => sortAndSliceDriverRanking(rows, 'rides', 'desc', 10),
    [rows]
  );

  const top10ByBilling = useMemo(
    () => sortAndSliceDriverRanking(rows, 'billing', 'desc', 10),
    [rows]
  );

  const paginatedTable = useMemo(
    () =>
      filterSortPaginateDriverRows(
        rows,
        searchQuery,
        sortKey,
        sortOrder,
        tablePage,
        10
      ),
    [rows, searchQuery, sortKey, sortOrder, tablePage]
  );

  const handleToggleSort = (key: DriverTableSortKey) => {
    setTablePage(1);
    if (sortKey === key) {
      setSortOrder((prev) => (prev === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortKey(key);
      setSortOrder('desc');
    }
  };

  const yearOptions = useMemo(() => {
    const list: number[] = [];
    for (let y = initialYear; y >= initialYear - 4; y--) list.push(y);
    return list;
  }, [initialYear]);

  const evolution = useMemo(
    () =>
      buildDriverEvolutionByGranularity(
        rawRides,
        evolutionGranularity,
        activeRange.startStr,
        activeRange.endStr
      ),
    [rawRides, evolutionGranularity, activeRange.startStr, activeRange.endStr]
  );

  const maxTopRides = Math.max(...top10ByRides.map((d) => d.total_rides), 0);
  const maxTopBilling = Math.max(...top10ByBilling.map((d) => d.gross_fare), 0);
  const maxEvoVal = Math.max(
    ...evolution.map((p) => (evolutionMetric === 'rides' ? p.total_rides : p.gross_fare)),
    0
  );
  const evoYAxis = useMemo(() => computeChartYAxisTicks(maxEvoVal), [maxEvoVal]);
  const hoveredEvoPoint = evolution.find((p) => p.key === hoveredEvoKey) || null;

  return (
    <div className="space-y-6">
      {/* A. SELECTOR TEMPORAL INDEPENDIENTE */}
      <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-4 sm:p-5 shadow-lg space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-white font-heading flex items-center gap-2">
              <Bike className="w-4 h-4 text-[#FDDE12]" />
              <span>Productividad y Rendimiento de Flota</span>
            </h2>
            <p className="text-[11px] text-slate-400">
              Período analizado: <span className="font-mono text-slate-200">{activeRange.startStr}</span> al{' '}
              <span className="font-mono text-slate-200">{activeRange.endStr}</span>
              <span className="ml-1.5 text-slate-500">
                (según fecha de registro de la carrera)
              </span>
              {excludedUnassignedCount > 0 && (
                <span className="ml-2 text-amber-400">
                  · {excludedUnassignedCount} carrera(s) sin conductor asignado excluidas de todo el análisis
                </span>
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Mode Selector */}
            <div className="inline-flex rounded-xl bg-[#0F172A] border border-[#334155] p-0.5 text-xs">
              {(
                [
                  { id: 'weekly', label: 'Semanal' },
                  { id: 'monthly', label: 'Mensual' },
                  { id: 'annual', label: 'Anual' },
                  { id: 'custom', label: 'Personalizado' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setMode(opt.id)}
                  className={`px-3 py-1.5 rounded-lg font-bold transition-colors ${
                    mode === opt.id
                      ? 'bg-[#FDDE12] text-[#0F172A]'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {/* Year Selector */}
            {mode !== 'custom' && (
              <select
                value={selectedYear}
                onChange={(e) => setSelectedYear(Number(e.target.value))}
                aria-label="Año del reporte de motoqueros"
                className="bg-[#0F172A] border border-[#334155] text-white text-xs rounded-xl px-3 py-2 focus:outline-none focus:border-[#FDDE12]"
              >
                {yearOptions.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            )}

            {/* Month Selector */}
            {(mode === 'weekly' || mode === 'monthly') && (
              <select
                value={selectedMonth}
                onChange={(e) => setSelectedMonth(Number(e.target.value))}
                aria-label="Mes del reporte de motoqueros"
                className="bg-[#0F172A] border border-[#334155] text-white text-xs rounded-xl px-3 py-2 focus:outline-none focus:border-[#FDDE12]"
              >
                {MONTH_NAMES.map((name, idx) => (
                  <option key={name} value={idx + 1}>
                    {name}
                  </option>
                ))}
              </select>
            )}

            {/* Week 1..5 Selector */}
            {mode === 'weekly' && (
              <select
                value={effectiveWeek}
                onChange={(e) => setSelectedWeek(Number(e.target.value) as 1 | 2 | 3 | 4 | 5)}
                aria-label="Semana del mes"
                className="bg-[#0F172A] border border-[#334155] text-white text-xs rounded-xl px-3 py-2 focus:outline-none focus:border-[#FDDE12]"
              >
                <option value={1}>Semana 1 (1–7)</option>
                <option value={2}>Semana 2 (8–14)</option>
                <option value={3}>Semana 3 (15–21)</option>
                <option value={4}>Semana 4 (22–28)</option>
                {hasWeek5 && (
                  <option value={5}>
                    Semana 5 ({daysInSelectedMonth === 29 ? '29' : `29–${daysInSelectedMonth}`})
                  </option>
                )}
              </select>
            )}

            {/* Custom Range */}
            {mode === 'custom' && (
              <DateRangePicker
                startDate={customStart}
                endDate={customEnd}
                preset="custom"
                showPresets={false}
                onRangeChange={(s, e) => {
                  setCustomStart(s);
                  setCustomEnd(e);
                }}
              />
            )}
          </div>
        </div>
      </div>

      {errorMsg && (
        <div className="p-4 bg-rose-500/10 border border-rose-500/30 rounded-xl text-rose-400 text-xs flex items-center gap-2">
          <AlertCircle className="w-4 h-4 flex-shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {loading ? (
        <div className="p-16 text-center text-slate-400 flex flex-col items-center gap-3 bg-[#1E293B] rounded-2xl border border-[#334155]">
          <Loader2 className="w-8 h-8 animate-spin text-[#FDDE12]" />
          <span className="text-xs">Calculando productividad de motoqueros...</span>
        </div>
      ) : (
        <>
          {/* B. 4 INDICADORES PRINCIPALES */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-5 shadow-lg space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-[11px] text-slate-400 font-bold uppercase">MOTOQUEROS ACTIVOS</span>
                <Users className="w-4 h-4 text-[#FDDE12]" />
              </div>
              <div className="text-2xl font-extrabold text-white font-mono">{kpis.activeDrivers}</div>
              <p className="text-[11px] text-slate-400">Con al menos 1 carrera completada</p>
            </div>

            <div className="bg-[#1E293B] border border-sky-500/30 rounded-2xl p-5 shadow-lg space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-[11px] text-sky-400 font-bold uppercase">CARRERAS ATENDIDAS</span>
                <Bike className="w-4 h-4 text-sky-400" />
              </div>
              <div className="text-2xl font-extrabold text-sky-400 font-mono">{kpis.totalRides}</div>
              <p className="text-[11px] text-slate-400">Servicios completados en el período</p>
            </div>

            <div className="bg-[#1E293B] border border-emerald-500/30 rounded-2xl p-5 shadow-lg space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-[11px] text-emerald-400 font-bold uppercase">FACTURACIÓN GENERADA</span>
                <DollarSign className="w-4 h-4 text-emerald-400" />
              </div>
              <div className="text-2xl font-extrabold text-emerald-400 font-mono">
                Bs. {kpis.totalBilling.toFixed(2)}
              </div>
              <p className="text-[11px] text-slate-400">Bruto generado (no es dinero liquidado)</p>
            </div>

            <div className="bg-[#1E293B] border border-purple-500/30 rounded-2xl p-5 shadow-lg space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-[11px] text-purple-400 font-bold uppercase">PROMEDIO POR CARRERA</span>
                <TrendingUp className="w-4 h-4 text-purple-400" />
              </div>
              <div className="text-2xl font-extrabold text-purple-300 font-mono">
                Bs. {kpis.avgPerRide.toFixed(2)}
              </div>
              <p className="text-[11px] text-slate-400">Ticket medio por servicio atendido</p>
            </div>
          </div>

          {/* C. GRÁFICOS 1 Y 2: BARRAS HORIZONTALES TOP 10 */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Gráfico 1: Carreras por motoquero */}
            <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-5 shadow-lg space-y-4">
              <div className="flex items-center justify-between border-b border-[#334155] pb-3">
                <h3 className="font-bold text-sm text-white flex items-center gap-2">
                  <BarChart3 className="w-4 h-4 text-sky-400" />
                  <span>Carreras por Motoquero (Top 10)</span>
                </h3>
                <span className="text-[10px] text-slate-400 font-mono">Cantidad exacta</span>
              </div>

              {top10ByRides.length === 0 ? (
                <p className="text-xs text-slate-400 py-8 text-center">No existen carreras registradas en este período.</p>
              ) : (
                <div className="space-y-3">
                  {top10ByRides.map((d) => {
                    const widthPct = maxTopRides > 0 ? Math.max((d.total_rides / maxTopRides) * 100, 4) : 0;
                    return (
                      <div key={d.driver_id} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold text-slate-200 truncate">
                            <span className="font-mono text-[#FDDE12] mr-1.5">#{d.movil_number}</span>
                            {d.driver_name}
                          </span>
                          <span className="font-mono font-bold text-sky-400 flex-shrink-0 ml-2">
                            {d.total_rides}
                          </span>
                        </div>
                        <div className="w-full h-2.5 bg-[#0F172A] rounded-full overflow-hidden border border-[#334155]">
                          <div
                            className="h-full bg-sky-400 rounded-full transition-all duration-300"
                            style={{ width: `${widthPct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Gráfico 2: Facturación por motoquero */}
            <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-5 shadow-lg space-y-4">
              <div className="flex items-center justify-between border-b border-[#334155] pb-3">
                <h3 className="font-bold text-sm text-white flex items-center gap-2">
                  <BarChart3 className="w-4 h-4 text-emerald-400" />
                  <span>Facturación por Motoquero (Top 10)</span>
                </h3>
                <span className="text-[10px] text-slate-400 font-mono">Importe en Bs.</span>
              </div>

              {top10ByBilling.length === 0 ? (
                <p className="text-xs text-slate-400 py-8 text-center">No existe facturación registrada en este período.</p>
              ) : (
                <div className="space-y-3">
                  {top10ByBilling.map((d) => {
                    const widthPct = maxTopBilling > 0 ? Math.max((d.gross_fare / maxTopBilling) * 100, 4) : 0;
                    return (
                      <div key={d.driver_id} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold text-slate-200 truncate">
                            <span className="font-mono text-[#FDDE12] mr-1.5">#{d.movil_number}</span>
                            {d.driver_name}
                          </span>
                          <span className="font-mono font-bold text-emerald-400 flex-shrink-0 ml-2">
                            Bs. {d.gross_fare.toFixed(2)}
                          </span>
                        </div>
                        <div className="w-full h-2.5 bg-[#0F172A] rounded-full overflow-hidden border border-[#334155]">
                          <div
                            className="h-full bg-emerald-400 rounded-full transition-all duration-300"
                            style={{ width: `${widthPct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* GRÁFICO 3: EVOLUCIÓN DEL RENDIMIENTO */}
          <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-5 shadow-lg space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-[#334155] pb-3">
              <div>
                <h3 className="font-bold text-sm text-white">Evolución del Rendimiento de Flota</h3>
                <p className="text-[11px] text-slate-400">
                  {evolutionGranularity === 'daily' && 'Agrupación diaria'}
                  {evolutionGranularity === 'weekly' && 'Agrupación por semanas laborales (lun–sáb)'}
                  {evolutionGranularity === 'monthly' && 'Agrupación por meses calendario'}
                  {' '}dentro del período{' '}
                  <span className="font-mono text-slate-300">{activeRange.startStr}</span> al{' '}
                  <span className="font-mono text-slate-300">{activeRange.endStr}</span>
                  {' '}({evolution.length} {evolution.length === 1 ? 'período' : 'períodos'})
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {/* Selector independiente de agrupación */}
                <div className="inline-flex rounded-xl bg-[#0F172A] border border-[#334155] p-0.5 text-[11px]" role="group" aria-label="Agrupación temporal del gráfico">
                  {(
                    [
                      { id: 'daily', label: 'Diario' },
                      { id: 'weekly', label: 'Semanal' },
                      { id: 'monthly', label: 'Mensual' },
                    ] as const
                  ).map((g) => (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => {
                        setEvolutionGranularity(g.id);
                        setHoveredEvoKey(null);
                      }}
                      className={`px-2.5 py-1 rounded-lg font-bold transition-colors ${
                        evolutionGranularity === g.id
                          ? 'bg-[#334155] text-[#FDDE12]'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {g.label}
                    </button>
                  ))}
                </div>

                {/* Selector independiente de métrica */}
                <div className="inline-flex rounded-xl bg-[#0F172A] border border-[#334155] p-0.5 text-[11px]" role="group" aria-label="Métrica del gráfico">
                  <button
                    type="button"
                    onClick={() => {
                      setEvolutionMetric('rides');
                      setHoveredEvoKey(null);
                    }}
                    className={`px-3 py-1 rounded-lg font-bold transition-colors ${
                      evolutionMetric === 'rides'
                        ? 'bg-[#FDDE12] text-[#0F172A]'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Carreras
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEvolutionMetric('billing');
                      setHoveredEvoKey(null);
                    }}
                    className={`px-3 py-1 rounded-lg font-bold transition-colors ${
                      evolutionMetric === 'billing'
                        ? 'bg-[#FDDE12] text-[#0F172A]'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Facturación
                  </button>
                </div>
              </div>
            </div>

            {/* Tooltip */}
            <div className="min-h-[38px] px-3.5 py-2 bg-[#0F172A] border border-[#334155] rounded-xl flex flex-wrap items-center justify-between gap-3 text-xs">
              {hoveredEvoPoint ? (
                <>
                  <span className="font-bold text-white">{hoveredEvoPoint.tooltipLabel}</span>
                  <div className="flex items-center gap-4 font-mono text-[11px]">
                    <span className="text-sky-300">Carreras: {hoveredEvoPoint.total_rides}</span>
                    <span className="text-emerald-300">
                      Facturación: Bs. {hoveredEvoPoint.gross_fare.toFixed(2)}
                    </span>
                  </div>
                </>
              ) : (
                <span className="text-[11px] text-slate-400">
                  Pasa el cursor o toca una barra para ver el período, carreras atendidas y facturación exacta.
                </span>
              )}
            </div>

            {evolution.length === 0 ? (
              <div className="h-44 flex items-center justify-center text-xs text-slate-400 bg-[#0F172A]/60 border border-[#334155] rounded-xl">
                Sin períodos disponibles para el rango seleccionado.
              </div>
            ) : (
              (() => {
                const showBarValues = evolution.length <= 16;
                const labelStep =
                  evolution.length <= 16
                    ? 1
                    : evolution.length <= 35
                      ? 2
                      : Math.ceil(evolution.length / 12);
                const chartMinWidth =
                  evolution.length > 40 ? Math.max(520, evolution.length * 10) : 460;

                return (
                  <div className="flex gap-2 bg-[#0F172A]/60 border border-[#334155] rounded-xl p-3">
                    {/* Escala vertical (Eje Y) */}
                    <div className="flex flex-col justify-between h-44 pb-6 pr-2 border-r border-[#334155]/70 text-right font-mono text-[10px] text-slate-400 flex-shrink-0 select-none">
                      {evoYAxis.ticks.map((tick) => (
                        <span key={tick} className="leading-none">
                          {evolutionMetric === 'billing' ? `Bs.${tick >= 1000 ? `${(tick / 1000).toFixed(1)}k` : tick}` : tick}
                        </span>
                      ))}
                    </div>

                    {/* Área de barras con scroll horizontal adaptativo */}
                    <div className="overflow-x-auto flex-1 pb-1">
                      <div
                        className="relative h-44 flex flex-col justify-end"
                        style={{ minWidth: `${chartMinWidth}px` }}
                      >
                        {/* Líneas guía horizontales */}
                        <div className="absolute inset-x-0 top-0 bottom-6 flex flex-col justify-between pointer-events-none">
                          {evoYAxis.ticks.map((tick) => (
                            <div
                              key={tick}
                              className="w-full border-t border-dashed border-[#334155]/60"
                            />
                          ))}
                        </div>

                        {/* Barras */}
                        <div
                          className="relative z-10 grid gap-1 items-end h-full"
                          style={{ gridTemplateColumns: `repeat(${evolution.length}, minmax(0, 1fr))` }}
                        >
                          {evolution.map((pt, idx) => {
                            const val = evolutionMetric === 'rides' ? pt.total_rides : pt.gross_fare;
                            const rawPct = evoYAxis.scaleMax > 0 ? (val / evoYAxis.scaleMax) * 100 : 0;
                            const heightPct = val > 0 ? Math.min(100, Math.max(rawPct, 5)) : 0;
                            const barColor =
                              evolutionMetric === 'rides' ? 'bg-sky-400' : 'bg-emerald-400';
                            const showXLabel =
                              idx % labelStep === 0 || idx === evolution.length - 1;

                            return (
                              <button
                                key={pt.key}
                                type="button"
                                onMouseEnter={() => setHoveredEvoKey(pt.key)}
                                onFocus={() => setHoveredEvoKey(pt.key)}
                                onClick={() => setHoveredEvoKey(pt.key)}
                                className="flex flex-col items-center justify-end h-full group focus:outline-none"
                                aria-label={`${pt.tooltipLabel}: ${pt.total_rides} carreras, Bs. ${pt.gross_fare.toFixed(2)}`}
                              >
                                {/* Área plot (h-[152px] = h-44 (176px) - 24px (pb-6)) */}
                                <div className="w-full max-w-[34px] h-[152px] flex flex-col justify-end items-center relative">
                                  {showBarValues && (
                                    <span
                                      className={`text-[9px] font-mono font-bold mb-1 leading-none ${
                                        val > 0 ? 'text-slate-200' : 'text-slate-500'
                                      }`}
                                    >
                                      {evolutionMetric === 'rides'
                                        ? val
                                        : val > 0
                                          ? Math.round(val)
                                          : '0'}
                                    </span>
                                  )}

                                  <div className="w-full flex-1 flex flex-col justify-end rounded-t-md overflow-hidden bg-slate-800/25 group-hover:ring-1 group-hover:ring-[#FDDE12]/70 transition-all">
                                    {val > 0 ? (
                                      <div
                                        className={`w-full ${barColor} rounded-t-md transition-all duration-300`}
                                        style={{ height: `${heightPct}%` }}
                                      />
                                    ) : (
                                      <div
                                        className="w-full h-[2px] bg-slate-600/80"
                                        title="Sin actividad (0)"
                                      />
                                    )}
                                  </div>
                                </div>

                                {/* Etiqueta eje X */}
                                <span className="h-6 flex items-center justify-center text-[10px] font-bold text-slate-400 group-hover:text-[#FDDE12] whitespace-nowrap">
                                  {showXLabel ? pt.label : ''}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })()
            )}
          </div>

          {/* D. TABLA DE RENDIMIENTO INDIVIDUAL */}
          <div className="bg-[#1E293B] rounded-2xl border border-[#334155] overflow-hidden shadow-xl">
            <div className="p-4 bg-[#0F172A] border-b border-[#334155] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div>
                <h3 className="font-bold text-xs text-white">
                  Rendimiento Individual de Flota ({paginatedTable.totalCount} de {rows.length} motoqueros)
                </h3>
                <p className="text-[11px] text-slate-400">
                  La participación base del 80% es informativa sobre la facturación generada y no representa dinero liquidado o pagado.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => {
                      setSearchQuery(e.target.value);
                      setTablePage(1);
                    }}
                    placeholder="Buscar por nombre o Nº móvil..."
                    aria-label="Buscar motoquero por nombre o móvil"
                    className="bg-[#1E293B] border border-[#334155] text-white placeholder-slate-500 rounded-lg pl-8 pr-3 py-1.5 w-52 focus:outline-none focus:border-[#FDDE12]"
                  />
                </div>
                <span className="text-slate-400">Ordenar por:</span>
                <select
                  value={sortKey}
                  onChange={(e) => {
                    setSortKey(e.target.value as DriverTableSortKey);
                    setTablePage(1);
                  }}
                  aria-label="Ordenar tabla por métrica"
                  className="bg-[#1E293B] border border-[#334155] text-white rounded-lg px-2 py-1.5 focus:outline-none focus:border-[#FDDE12]"
                >
                  <option value="billing">Facturación generada</option>
                  <option value="rides">Carreras atendidas</option>
                  <option value="avg">Promedio por carrera</option>
                </select>
                <button
                  type="button"
                  onClick={() => {
                    setSortOrder((o) => (o === 'desc' ? 'asc' : 'desc'));
                    setTablePage(1);
                  }}
                  className="px-2 py-1.5 bg-[#1E293B] border border-[#334155] hover:border-[#FDDE12] text-slate-200 rounded-lg inline-flex items-center gap-1"
                  title="Cambiar dirección de ordenamiento"
                >
                  <ArrowDownUp className="w-3 h-3" />
                  <span>{sortOrder === 'desc' ? 'Desc' : 'Asc'}</span>
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse min-w-[680px]">
                <thead>
                  <tr className="border-b border-[#334155] bg-[#0F172A]/50 text-slate-400 font-semibold uppercase">
                    <th className="py-3.5 px-4">Móvil</th>
                    <th className="py-3.5 px-4">Nombre</th>
                    <th className="py-3.5 px-4 text-right">
                      <button type="button" onClick={() => handleToggleSort('rides')} className="hover:text-white uppercase font-semibold">
                        Carreras atendidas {sortKey === 'rides' ? (sortOrder === 'desc' ? '↓' : '↑') : ''}
                      </button>
                    </th>
                    <th className="py-3.5 px-4 text-right">
                      <button type="button" onClick={() => handleToggleSort('billing')} className="hover:text-white uppercase font-semibold">
                        Facturación generada {sortKey === 'billing' ? (sortOrder === 'desc' ? '↓' : '↑') : ''}
                      </button>
                    </th>
                    <th className="py-3.5 px-4 text-right">
                      <button type="button" onClick={() => handleToggleSort('avg')} className="hover:text-white uppercase font-semibold">
                        Promedio por carrera {sortKey === 'avg' ? (sortOrder === 'desc' ? '↓' : '↑') : ''}
                      </button>
                    </th>
                    <th className="py-3.5 px-4 text-right">Participación base 80% (info)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#334155] text-slate-300">
                  {paginatedTable.items.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 px-4 text-center text-slate-400">
                        No se encontraron motoqueros que coincidan con la búsqueda.
                      </td>
                    </tr>
                  ) : (
                    paginatedTable.items.map((d) => {
                      const avg = d.total_rides > 0 ? d.gross_fare / d.total_rides : 0;
                      return (
                        <tr key={d.driver_id} className="hover:bg-[#334155]/30">
                          <td className="py-3.5 px-4 font-mono font-bold text-[#FDDE12]">#{d.movil_number}</td>
                          <td className="py-3.5 px-4 font-bold text-white">{d.driver_name}</td>
                          <td className="py-3.5 px-4 text-right font-mono font-bold text-sky-400">{d.total_rides}</td>
                          <td className="py-3.5 px-4 text-right font-mono font-bold text-white">Bs. {d.gross_fare.toFixed(2)}</td>
                          <td className="py-3.5 px-4 text-right font-mono text-purple-300">Bs. {avg.toFixed(2)}</td>
                          <td className="py-3.5 px-4 text-right font-mono text-emerald-400">Bs. {d.driver_80_share.toFixed(2)}</td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {/* Paginación de 10 conductores por página */}
            {paginatedTable.totalCount > 0 && (
              <div className="px-4 py-3 bg-[#0F172A]/60 border-t border-[#334155] flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px] text-slate-400">
                <span>
                  Mostrando <span className="font-mono text-white">{paginatedTable.startIndex}–{paginatedTable.endIndex}</span> de{' '}
                  <span className="font-mono text-white">{paginatedTable.totalCount}</span> motoqueros
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={paginatedTable.page <= 1}
                    onClick={() => setTablePage((p) => Math.max(1, p - 1))}
                    className="px-2.5 py-1 rounded-lg bg-[#1E293B] border border-[#334155] text-slate-200 hover:border-[#FDDE12] disabled:opacity-40 disabled:cursor-not-allowed inline-flex items-center gap-1"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    <span>Anterior</span>
                  </button>
                  <span className="font-mono text-slate-300">
                    Página {paginatedTable.page} de {paginatedTable.totalPages}
                  </span>
                  <button
                    type="button"
                    disabled={paginatedTable.page >= paginatedTable.totalPages}
                    onClick={() => setTablePage((p) => Math.min(paginatedTable.totalPages, p + 1))}
                    className="px-2.5 py-1 rounded-lg bg-[#1E293B] border border-[#334155] text-slate-200 hover:border-[#FDDE12] disabled:opacity-40 disabled:cursor-not-allowed inline-flex items-center gap-1"
                  >
                    <span>Siguiente</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
