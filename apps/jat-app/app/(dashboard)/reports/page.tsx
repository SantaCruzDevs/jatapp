'use client';

import React, { useState, useEffect, useCallback } from 'react';
import Topbar from '@/components/layout/Topbar';
import {
  getExecutiveMetrics,
  getMonthlyBillingEvolution,
  getWeeklyBillingEvolution,
  getDriverPerformanceReport,
  getCompanyPerformanceReport,
  getCompanyDebtRankingPage,
  getDailyMovementLogs,
  exportExecutiveReportCSV,
  savePeriodClosing,
  ExecutiveMetrics,
  DriverPerformanceReport,
  CompanyPerformanceReport,
  DailyMovementRow,
} from '@/lib/services/executive-reports';
import {
  buildPaymentPieSlices,
  getLaPazDateString,
  getLaPazDayBoundsIso,
  getLaPazPeriodDateStrings,
  MonthlyBillingRow,
  PaginatedCompanyDebtResult,
  sortAndSliceDriverRanking,
  WeeklyBillingRow,
} from '@/lib/reports/dashboard-kpis';
import { PaymentMethodDonutChart, BillingEvolutionChart } from '@/components/reports/ReportsCharts';
import DriverReportPanel from '@/components/reports/DriverReportPanel';
import ReassignmentsReportPanel from '@/components/reports/ReassignmentsReportPanel';
import GlobalClosingPanel from '@/components/reports/GlobalClosingPanel';
import DateRangePicker from '@/components/ui/DateRangePicker';
import { formatDateToIsoString, getJatOperationalWeek } from '@/lib/utils/date-helpers';
import { 
  BarChart3, 
  TrendingUp, 
  DollarSign, 
  Calendar, 
  Printer, 
  Download, 
  Loader2, 
  CheckCircle2, 
  AlertCircle, 
  X, 
  Bike, 
  Building2, 
  Lock, 
  ShieldCheck, 
  FileText,
  CreditCard,
  PieChart,
  Users,
  RefreshCw,
  ArrowLeft
} from 'lucide-react';
import Link from 'next/link';
import CompanyAccountTab from '@/app/(dashboard)/clients/companies/[companyId]/components/CompanyAccountTab';

export default function ExecutiveReportsPage() {
  const [metrics, setMetrics] = useState<ExecutiveMetrics | null>(null);
  const [monthlyEvolution, setMonthlyEvolution] = useState<MonthlyBillingRow[]>([]);
  const [weeklyEvolution, setWeeklyEvolution] = useState<WeeklyBillingRow[]>([]);
  const [driverReport, setDriverReport] = useState<DriverPerformanceReport[]>([]);
  const [companyReport, setCompanyReport] = useState<CompanyPerformanceReport[]>([]);
  const [dailyLogs, setDailyLogs] = useState<DailyMovementRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Tabs: 'kpis' | 'daily' | 'drivers' | 'companies' | 'reassignments' | 'close'
  const [activeTab, setActiveTab] = useState<'kpis' | 'daily' | 'drivers' | 'companies' | 'reassignments' | 'close'>('kpis');

  // Period Selector (internal America/La_Paz)
  type PeriodPreset = 'today' | 'week' | 'month' | 'quarter' | 'semester' | 'year' | 'custom';
  const [periodPreset, setPeriodPreset] = useState<PeriodPreset>('today');
  const [startDate, setStartDate] = useState<string>(() => getLaPazDateString(new Date()));
  const [endDate, setEndDate] = useState<string>(() => getLaPazDateString(new Date()));

  // Rankings Controls (independent of Dashboard period selector)
  const [driverRankMetric, setDriverRankMetric] = useState<'rides' | 'billing'>('billing');
  const [driverRankOrder, setDriverRankOrder] = useState<'desc' | 'asc'>('desc');
  const [driverRankPeriod, setDriverRankPeriod] = useState<'week' | 'month' | 'year'>('month');
  const [driverRankRows, setDriverRankRows] = useState<DriverPerformanceReport[]>([]);
  const [loadingDriverRank, setLoadingDriverRank] = useState<boolean>(false);

  const [companyRankOrder, setCompanyRankOrder] = useState<'desc' | 'asc'>('desc');
  const [companyRankPage, setCompanyRankPage] = useState<number>(1);
  const [companyRankResult, setCompanyRankResult] =
    useState<PaginatedCompanyDebtResult<CompanyPerformanceReport> | null>(null);
  const [loadingCompanyRank, setLoadingCompanyRank] = useState<boolean>(false);

  // Independent Annual Statement Modal (Etapa 2)
  const [isAnnualStatementModalOpen, setIsAnnualStatementModalOpen] = useState(false);

  // Global Closing Modal State
  const [isClosingModalOpen, setIsClosingModalOpen] = useState(false);
  const [isClosingSuccess, setIsClosingSuccess] = useState(false);

  // Corporate Account Statement Modal State
  const [selectedCompanyForAccountModal, setSelectedCompanyForAccountModal] = useState<{ id: string; businessName: string } | null>(null);

  // Keyboard Escape listener to close account statement modal
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && selectedCompanyForAccountModal) {
        setSelectedCompanyForAccountModal(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedCompanyForAccountModal]);

  // Map report period to initialDateFilter for CompanyAccountTab
  const getMappedInitialDateFilter = (): 'all' | 'today' | 'week' | 'month' => {
    if (periodPreset === 'today') return 'today';
    if (periodPreset === 'week') return 'week';
    if (periodPreset === 'month') return 'month';
    return 'all';
  };

  const activeYear = Number((periodPreset === 'custom' ? endDate : getLaPazDateString(new Date())).slice(0, 4)) || new Date().getFullYear();

  const resolvedRangeStrings = (() => {
    const todayStr = getLaPazDateString(new Date());
    if (periodPreset === 'today') return { startStr: todayStr, endStr: todayStr };
    if (periodPreset === 'week') {
      const ref = new Date(`${todayStr}T12:00:00.000-04:00`);
      const { startOfWeek, endOfWeek } = getJatOperationalWeek(ref);
      return { startStr: formatDateToIsoString(startOfWeek), endStr: formatDateToIsoString(endOfWeek) };
    }
    if (periodPreset === 'custom') return { startStr: startDate, endStr: endDate };
    return getLaPazPeriodDateStrings(todayStr, periodPreset);
  })();

  // Weekly chart uses current month when 'today' or 'week' is selected, or the active range otherwise
  const weeklyChartRange = (() => {
    const todayStr = getLaPazDateString(new Date());
    if (periodPreset === 'today' || periodPreset === 'week') {
      return getLaPazPeriodDateStrings(todayStr, 'month');
    }
    return resolvedRangeStrings;
  })();

  const loadData = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);

    const { startIso, endIso } = getLaPazDayBoundsIso(
      resolvedRangeStrings.startStr,
      resolvedRangeStrings.endStr
    );

    try {
      const [metRes, monthlyRes, weeklyRes, drvRes, compRes, logsRes] = await Promise.all([
        getExecutiveMetrics(startIso, endIso),
        getMonthlyBillingEvolution(activeYear),
        getWeeklyBillingEvolution(weeklyChartRange.startStr, weeklyChartRange.endStr),
        getDriverPerformanceReport(startIso, endIso),
        getCompanyPerformanceReport(),
        getDailyMovementLogs(startIso, endIso),
      ]);

      if (metRes.metrics) setMetrics(metRes.metrics);
      if (monthlyRes.rows) setMonthlyEvolution(monthlyRes.rows);
      if (weeklyRes.rows) setWeeklyEvolution(weeklyRes.rows);
      if (drvRes.report) setDriverReport(drvRes.report);
      if (compRes.report) setCompanyReport(compRes.report);
      if (logsRes.logs) setDailyLogs(logsRes.logs);

      if (metRes.error) setErrorMsg(metRes.error.message);
    } catch (err: unknown) {
      const error = err as Error;
      setErrorMsg(error.message || 'Error al consolidar reportes ejecutivos');
    } finally {
      setLoading(false);
    }
  }, [
    resolvedRangeStrings.startStr,
    resolvedRangeStrings.endStr,
    weeklyChartRange.startStr,
    weeklyChartRange.endStr,
    activeYear,
  ]);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (active) void loadData();
    });
    return () => {
      active = false;
    };
  }, [loadData]);

  // Independent Driver Ranking Loader (week | month | year in America/La_Paz)
  const loadDriverRanking = useCallback(async () => {
    setLoadingDriverRank(true);
    const todayStr = getLaPazDateString(new Date());
    let rankStrings: { startStr: string; endStr: string };
    if (driverRankPeriod === 'week') {
      const ref = new Date(`${todayStr}T12:00:00.000-04:00`);
      const { startOfWeek, endOfWeek } = getJatOperationalWeek(ref);
      rankStrings = {
        startStr: formatDateToIsoString(startOfWeek),
        endStr: formatDateToIsoString(endOfWeek),
      };
    } else {
      rankStrings = getLaPazPeriodDateStrings(todayStr, driverRankPeriod);
    }

    const { startIso, endIso } = getLaPazDayBoundsIso(rankStrings.startStr, rankStrings.endStr);
    try {
      const { report } = await getDriverPerformanceReport(startIso, endIso);
      if (report) setDriverRankRows(report);
    } finally {
      setLoadingDriverRank(false);
    }
  }, [driverRankPeriod]);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (active) void loadDriverRanking();
    });
    return () => {
      active = false;
    };
  }, [loadDriverRanking]);

  // Independent Historical Company Debt Ranking Loader (10 per page)
  const loadCompanyRanking = useCallback(async () => {
    setLoadingCompanyRank(true);
    try {
      const { result } = await getCompanyDebtRankingPage({
        order: companyRankOrder,
        page: companyRankPage,
        pageSize: 10,
      });
      if (result) setCompanyRankResult(result);
    } finally {
      setLoadingCompanyRank(false);
    }
  }, [companyRankOrder, companyRankPage]);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (active) void loadCompanyRanking();
    });
    return () => {
      active = false;
    };
  }, [loadCompanyRanking]);

  // Independent Annual Statement action (does NOT print Dashboard)
  const handleOpenAnnualStatement = () => {
    setIsAnnualStatementModalOpen(true);
  };

  // Export CSV
  const handleExportCSV = () => {
    if (!metrics) return;
    const csvStr = exportExecutiveReportCSV(metrics, dailyLogs, driverReport, companyReport);
    const blob = new Blob([csvStr], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Reporte_Ejecutivo_MotoJAT_${new Date().toISOString().split('T')[0]}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Execute Global Period Closing
  const handleConfirmGlobalClose = async () => {
    if (metrics) {
      await savePeriodClosing(metrics);
    }
    setIsClosingSuccess(true);
    setSuccessMsg(`Cierre Global de Período congelado y registrado en base de datos con éxito.`);
    setTimeout(() => {
      setIsClosingModalOpen(false);
      setIsClosingSuccess(false);
    }, 1500);
  };

  return (
    <div className="flex-1 flex flex-col min-h-screen bg-[#0F172A]">
      <div className="print:hidden">
        <Topbar
          title="Movimiento Diario, Reportes Ejecutivos & Cierre Global"
          subtitle="Consolidación financiera estratégica MotoJAT, rentabilidad y auditoría de corte"
        />
      </div>

      <main className="p-3 sm:p-6 lg:p-8 space-y-4 sm:space-y-6 flex-1 max-w-[1700px] w-full mx-auto">
        {/* Feedback Banners */}
        {errorMsg && (
          <div className="print:hidden p-4 bg-rose-500/10 border border-rose-500/30 rounded-xl text-rose-400 text-sm flex items-center justify-between">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-5 h-5 flex-shrink-0" />
              <span>{errorMsg}</span>
            </div>
            <button onClick={() => setErrorMsg(null)} className="text-slate-400 hover:text-white">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {successMsg && (
          <div className="print:hidden p-4 bg-emerald-500/10 border border-emerald-500/30 rounded-xl text-emerald-400 text-sm flex items-center justify-between">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-5 h-5 flex-shrink-0" />
              <span>{successMsg}</span>
            </div>
            <button onClick={() => setSuccessMsg(null)} className="text-slate-400 hover:text-white">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Toolbar Bar (Hidden on Print) */}
        <div className="print:hidden flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-4 bg-[#1E293B] p-5 rounded-2xl border border-[#334155] shadow-lg">
          {/* Tab Selector */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => setActiveTab('kpis')}
              className={`px-4 py-2.5 rounded-xl font-bold text-xs flex items-center gap-2 transition-all ${
                activeTab === 'kpis' ? 'bg-[#FDDE12] text-[#0F172A] shadow-md' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
              }`}
            >
              <BarChart3 className="w-4 h-4" />
              <span>Dashboard & KPIs</span>
            </button>

            <button
              onClick={() => setActiveTab('daily')}
              className={`px-4 py-2.5 rounded-xl font-bold text-xs flex items-center gap-2 transition-all ${
                activeTab === 'daily' ? 'bg-[#FDDE12] text-[#0F172A] shadow-md' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
              }`}
            >
              <Calendar className="w-4 h-4" />
              <span>Movimiento Diario</span>
            </button>

            <button
              onClick={() => setActiveTab('drivers')}
              className={`px-4 py-2.5 rounded-xl font-bold text-xs flex items-center gap-2 transition-all ${
                activeTab === 'drivers' ? 'bg-[#FDDE12] text-[#0F172A] shadow-md' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
              }`}
            >
              <Bike className="w-4 h-4" />
              <span>Reporte Motoqueros</span>
            </button>

            <button
              onClick={() => setActiveTab('companies')}
              className={`px-4 py-2.5 rounded-xl font-bold text-xs flex items-center gap-2 transition-all ${
                activeTab === 'companies' ? 'bg-[#FDDE12] text-[#0F172A] shadow-md' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
              }`}
            >
              <Building2 className="w-4 h-4" />
              <span>Reporte Empresas</span>
            </button>

            <button
              onClick={() => setActiveTab('reassignments')}
              className={`px-4 py-2.5 rounded-xl font-bold text-xs flex items-center gap-2 transition-all ${
                activeTab === 'reassignments' ? 'bg-[#FDDE12] text-[#0F172A] shadow-md' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
              }`}
            >
              <RefreshCw className="w-4 h-4" />
              <span>Reasignaciones</span>
            </button>

            <button
              onClick={() => setActiveTab('close')}
              className={`px-4 py-2.5 rounded-xl font-bold text-xs flex items-center gap-2 transition-all ${
                activeTab === 'close' ? 'bg-purple-500 text-white shadow-md' : 'bg-purple-500/10 text-purple-300 border border-purple-500/30 hover:bg-purple-500/20'
              }`}
            >
              <Lock className="w-4 h-4" />
              <span>Cierre Global</span>
            </button>
          </div>

          {/* Exports & Independent Annual Statement */}
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={handleOpenAnnualStatement}
              className="px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-[#FDDE12] border border-slate-700 rounded-xl text-xs font-bold flex items-center gap-2 transition-colors"
              title="Estado Financiero Anual Mensualizado (Etapa 2)"
            >
              <Printer className="w-4 h-4" />
              <span>Estado Financiero Anual</span>
            </button>

            <button
              type="button"
              onClick={handleExportCSV}
              className="p-2 bg-slate-800 hover:bg-slate-700 text-sky-400 border border-slate-700 rounded-xl"
              title="Exportar a Excel (CSV)"
            >
              <Download className="w-4.5 h-4.5" />
            </button>
          </div>
        </div>

        {/* Loading Indicator */}
        {loading ? (
          <div className="p-16 text-center text-slate-400 flex flex-col items-center gap-3">
            <Loader2 className="w-8 h-8 animate-spin text-[#FDDE12]" />
            <span className="text-xs">Consolidando matriz financiera y reportes ejecutivos...</span>
          </div>
        ) : !metrics ? (
          <p className="p-12 text-center text-slate-400 text-xs">No fue posible consolidar la matriz financiera.</p>
        ) : (
          <div className="space-y-6">
            {/* PRINTABLE INSTITUTIONAL HEADER */}
            <div className="hidden print:block bg-white text-slate-900 p-4 border-b-2 border-black space-y-1 mb-6">
              <h1 className="text-xl font-black font-heading">MOTOSERVI JUSTO A TIEMPO S.R.L.</h1>
              <p className="text-xs font-mono font-bold">INFORME EJECUTIVO GLOBAL DE MOVIMIENTO DIARIO Y COBRANZA</p>
              <p className="text-[10px] text-slate-600">
                Período: {new Date(metrics.period_start).toLocaleDateString('es-BO')} al {new Date(metrics.period_end).toLocaleDateString('es-BO')} • Fecha Emisión: {new Date().toLocaleString('es-BO')}
              </p>
            </div>

            {/* TAB 1: DASHBOARD & KPIS EXECUTIVOS */}
            {activeTab === 'kpis' && (
              <div className="space-y-6">
                {/* FILA 1: SALDOS ACTUALES (HISTÓRICOS AL MOMENTO ACTUAL) */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                      Saldos Actuales (Acumulado histórico vigente — independiente del filtro temporal)
                    </span>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {/* Por cobrar a empresas */}
                    <div className="bg-[#1E293B] border border-indigo-500/40 rounded-2xl p-5 shadow-lg space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] text-indigo-400 font-bold uppercase">POR COBRAR A EMPRESAS</span>
                        <span className="text-[10px] px-2 py-0.5 rounded bg-indigo-500/10 text-indigo-300 border border-indigo-500/20 font-semibold">
                          Saldo actual
                        </span>
                      </div>
                      <div className="text-2xl font-extrabold text-indigo-300 font-mono">
                        Bs. {metrics.company_accounts_receivable.toFixed(2)}
                      </div>
                      <p className="text-[11px] text-slate-400">
                        Saldo pendiente total en cuentas corrientes corporativas
                      </p>
                    </div>

                    {/* Liquidaciones pendientes (solo Por pagar a motoqueros; sin compensar entre conductores) */}
                    <div className="bg-[#1E293B] border border-emerald-500/40 rounded-2xl p-5 shadow-lg space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] text-emerald-400 font-bold uppercase">
                          LIQUIDACIONES PENDIENTES — POR PAGAR A MOTOQUEROS
                        </span>
                        <span className="text-[10px] px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/20 font-semibold">
                          Sin compensación
                        </span>
                      </div>
                      <div className="text-2xl font-extrabold text-emerald-400 font-mono">
                        Bs. {metrics.pending_to_pay_drivers.toFixed(2)}
                      </div>
                      <p className="text-[11px] text-slate-400">
                        {metrics.drivers_to_pay_count} {metrics.drivers_to_pay_count === 1 ? 'motoquero con saldo a favor' : 'motoqueros con saldo a favor'} (carreras por liquidar + cierres pendientes de pago)
                      </p>
                    </div>
                  </div>
                </div>

                {/* FILA 2: RESULTADOS DEL PERÍODO (CON SELECTOR TEMPORAL EN EL ENCABEZADO) */}
                <div className="space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-[#1E293B]/60 border border-[#334155] rounded-2xl px-4 py-3">
                    <div>
                      <h2 className="text-xs font-bold uppercase tracking-wider text-white">
                        Resultados del Período
                      </h2>
                      <p className="text-[11px] text-slate-400">
                        Del {resolvedRangeStrings.startStr} al {resolvedRangeStrings.endStr}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={periodPreset}
                        onChange={(e) => setPeriodPreset(e.target.value as PeriodPreset)}
                        aria-label="Selector temporal de resultados del período"
                        className="bg-[#0F172A] border border-[#334155] text-white text-xs rounded-xl px-3 py-2 focus:outline-none focus:border-[#FDDE12]"
                      >
                        <option value="today">Hoy</option>
                        <option value="week">Semana actual</option>
                        <option value="month">Mes actual</option>
                        <option value="quarter">Trimestre actual</option>
                        <option value="semester">Semestre actual</option>
                        <option value="year">Año actual</option>
                        <option value="custom">Rango personalizado</option>
                      </select>

                      {periodPreset === 'custom' && (
                        <DateRangePicker
                          startDate={startDate}
                          endDate={endDate}
                          preset={periodPreset}
                          showPresets={false}
                          onRangeChange={(s, e) => {
                            setStartDate(s);
                            setEndDate(e);
                            setPeriodPreset('custom');
                          }}
                        />
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                    <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-5 shadow-lg space-y-1">
                      <span className="text-[11px] text-slate-400 font-bold uppercase">FACTURACIÓN TOTAL</span>
                      <div className="text-2xl font-extrabold text-white font-mono">
                        Bs. {metrics.gross_facturacion.toFixed(2)}
                      </div>
                      <p className="text-[11px] text-slate-400">
                        {metrics.total_completed_rides} carreras completadas (base 80/20)
                      </p>
                    </div>

                    <div className="bg-[#1E293B] border border-[#FDDE12]/40 rounded-2xl p-5 shadow-lg space-y-1">
                      <span className="text-[11px] text-[#FDDE12] font-bold uppercase">PARTICIPACIÓN MOTOJAT (20%)</span>
                      <div className="text-2xl font-extrabold text-[#FDDE12] font-mono">
                        Bs. {metrics.central_commission_20.toFixed(2)}
                      </div>
                      <p className="text-[11px] text-slate-400">
                        20% bruto del período (no incluye gastos operativos)
                      </p>
                    </div>

                    <div className="bg-[#1E293B] border border-emerald-500/30 rounded-2xl p-5 shadow-lg space-y-1">
                      <span className="text-[11px] text-emerald-400 font-bold uppercase">LIQUIDACIONES PAGADAS</span>
                      <div className="text-2xl font-extrabold text-emerald-400 font-mono">
                        Bs. {metrics.paid_settlements_amount.toFixed(2)}
                      </div>
                      <p className="text-[11px] text-slate-400">
                        {metrics.paid_settlements_count} liquidaciones pagadas en el período
                      </p>
                    </div>

                    <div className="bg-[#1E293B] border border-sky-500/30 rounded-2xl p-5 shadow-lg space-y-1">
                      <span className="text-[11px] text-sky-400 font-bold uppercase">BONOS ENTREGADOS</span>
                      <div className="text-2xl font-extrabold text-sky-400 font-mono">
                        Bs. {metrics.bonuses_delivered_amount.toFixed(2)}
                      </div>
                      <p className="text-[11px] text-slate-400">
                        Bonos efectivos registrados al liquidar y pagar
                      </p>
                    </div>
                  </div>

                  {/* INDICADOR SECUNDARIO: COBROS DE EMPRESAS DEL PERÍODO */}
                  <div className="bg-[#0F172A] border border-teal-500/30 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <CreditCard className="w-4 h-4 text-teal-400 flex-shrink-0" />
                      <div>
                        <span className="text-xs font-bold text-teal-300 uppercase">
                          Cobros de Empresas del Período
                        </span>
                        <span className="text-[11px] text-slate-400 ml-2">
                          (Abonos recibidos en el rango — distinto de Tickets emitidos)
                        </span>
                      </div>
                    </div>
                    <span className="text-base font-extrabold text-teal-300 font-mono">
                      Bs. {metrics.period_corporate_payments.toFixed(2)}
                    </span>
                  </div>
                </div>

                {/* FILA 3: GRÁFICO CIRCULAR Y EVOLUCIÓN MENSUAL / SEMANAL */}
                <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
                  <PaymentMethodDonutChart
                    slices={buildPaymentPieSlices(metrics)}
                    totalRides={metrics.total_completed_rides}
                  />
                  <BillingEvolutionChart
                    monthlyRows={monthlyEvolution}
                    weeklyRows={weeklyEvolution}
                    year={activeYear}
                    weeklyRangeLabel={`${weeklyChartRange.startStr} al ${weeklyChartRange.endStr}`}
                    loading={loading}
                  />
                </div>

                {/* RANKINGS (2 TABLAS INTERACTIVAS) */}
                {(() => {
                  const rankedDrivers = sortAndSliceDriverRanking(
                    driverRankRows,
                    driverRankMetric,
                    driverRankOrder,
                    10
                  );

                  const periodLabel =
                    driverRankPeriod === 'week'
                      ? 'Semanal'
                      : driverRankPeriod === 'month'
                        ? 'Mensual'
                        : 'Anual';

                  const driverTitle = `Top 10 Motoqueros — ${
                    driverRankOrder === 'desc' ? 'Mayor' : 'Menor'
                  } ${
                    driverRankMetric === 'rides' ? 'Carreras Atendidas' : 'Facturación Generada'
                  } (${periodLabel})`;

                  const companyTitle = `Empresas — ${
                    companyRankOrder === 'desc' ? 'Mayor' : 'Menor'
                  } Saldo Pendiente`;

                  const companyItems = companyRankResult?.items || [];
                  const companyTotal = companyRankResult?.totalCount || 0;
                  const currentCompanyPage = companyRankResult?.page || 1;
                  const totalCompanyPages = companyRankResult?.totalPages || 1;

                  return (
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                      {/* Ranking Motoqueros (período independiente) */}
                      <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-5 shadow-lg space-y-4">
                        <div className="flex flex-col gap-2.5 border-b border-[#334155] pb-3">
                          <div className="flex items-center justify-between gap-2">
                            <h3 className="font-bold text-sm text-white flex items-center gap-2">
                              <Bike className="w-4 h-4 text-[#FDDE12] flex-shrink-0" />
                              <span>{driverTitle}</span>
                            </h3>
                            {loadingDriverRank && (
                              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#FDDE12] flex-shrink-0" />
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <select
                              value={driverRankPeriod}
                              onChange={(e) => setDriverRankPeriod(e.target.value as 'week' | 'month' | 'year')}
                              aria-label="Período de ranking de motoqueros"
                              className="bg-[#0F172A] border border-[#334155] text-white text-[11px] rounded-lg px-2 py-1 focus:outline-none focus:border-[#FDDE12]"
                            >
                              <option value="week">Semanal</option>
                              <option value="month">Mensual</option>
                              <option value="year">Anual</option>
                            </select>
                            <select
                              value={driverRankMetric}
                              onChange={(e) => setDriverRankMetric(e.target.value as 'rides' | 'billing')}
                              aria-label="Métrica de ranking de motoqueros"
                              className="bg-[#0F172A] border border-[#334155] text-white text-[11px] rounded-lg px-2 py-1 focus:outline-none focus:border-[#FDDE12]"
                            >
                              <option value="billing">Facturación generada</option>
                              <option value="rides">Carreras atendidas</option>
                            </select>
                            <select
                              value={driverRankOrder}
                              onChange={(e) => setDriverRankOrder(e.target.value as 'desc' | 'asc')}
                              aria-label="Orden de ranking de motoqueros"
                              className="bg-[#0F172A] border border-[#334155] text-white text-[11px] rounded-lg px-2 py-1 focus:outline-none focus:border-[#FDDE12]"
                            >
                              <option value="desc">Mayor a menor</option>
                              <option value="asc">Menor a mayor</option>
                            </select>
                          </div>
                        </div>
                        {rankedDrivers.length === 0 ? (
                          <p className="text-xs text-slate-400 py-6 text-center">
                            {loadingDriverRank
                              ? 'Cargando ranking de motoqueros...'
                              : `Sin actividad de motoqueros en el período ${periodLabel.toLowerCase()}.`}
                          </p>
                        ) : (
                          <div className="space-y-2">
                            {rankedDrivers.map((d, idx) => (
                              <div key={d.driver_id} className="p-2.5 bg-[#0F172A] border border-[#334155] rounded-xl flex items-center justify-between text-xs gap-2">
                                <div className="flex items-center gap-2.5 min-w-0">
                                  <span className="w-6 h-6 rounded-md bg-slate-800 text-slate-300 font-bold flex items-center justify-center font-mono text-[11px] flex-shrink-0">
                                    {idx + 1}
                                  </span>
                                  <span className="px-2 py-0.5 rounded bg-slate-800 text-[#FDDE12] font-bold font-mono text-[11px] flex-shrink-0">
                                    #{d.movil_number}
                                  </span>
                                  <span className="font-bold text-white truncate">{d.driver_name}</span>
                                </div>
                                <span className={`font-mono font-bold flex-shrink-0 ${driverRankMetric === 'rides' ? 'text-sky-400' : 'text-emerald-400'}`}>
                                  {driverRankMetric === 'rides'
                                    ? `${d.total_rides} carreras`
                                    : `Bs. ${d.gross_fare.toFixed(2)}`}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Ranking Empresas (saldo histórico actual, paginado 10 por página, excluye saldos cero) */}
                      <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-5 shadow-lg space-y-4">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[#334155] pb-3">
                          <div>
                            <h3 className="font-bold text-sm text-white flex items-center gap-2">
                              <Building2 className="w-4 h-4 text-indigo-400" />
                              <span>{companyTitle}</span>
                              {loadingCompanyRank && (
                                <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-400" />
                              )}
                            </h3>
                            <span className="text-[10px] text-slate-400">
                              Saldo histórico actual • Excluye saldos Bs. 0.00
                            </span>
                          </div>
                          <select
                            value={companyRankOrder}
                            onChange={(e) => {
                              setCompanyRankOrder(e.target.value as 'desc' | 'asc');
                              setCompanyRankPage(1);
                            }}
                            aria-label="Orden de ranking de empresas"
                            className="bg-[#0F172A] border border-[#334155] text-white text-[11px] rounded-lg px-2 py-1 focus:outline-none focus:border-[#FDDE12]"
                          >
                            <option value="desc">Mayor a menor</option>
                            <option value="asc">Menor a mayor</option>
                          </select>
                        </div>

                        {companyItems.length === 0 ? (
                          <p className="text-xs text-slate-400 py-6 text-center">
                            {loadingCompanyRank
                              ? 'Cargando saldos de empresas...'
                              : 'Sin empresas con saldo pendiente mayor a cero.'}
                          </p>
                        ) : (
                          <>
                            <div className="space-y-2">
                              {companyItems.map((c, idx) => (
                                <div key={c.company_id} className="p-2.5 bg-[#0F172A] border border-[#334155] rounded-xl flex items-center justify-between text-xs gap-2">
                                  <div className="flex items-center gap-2.5 min-w-0">
                                    <span className="w-6 h-6 rounded-md bg-slate-800 text-slate-300 font-bold flex items-center justify-center font-mono text-[11px] flex-shrink-0">
                                      {(companyRankResult?.startIndex || 1) + idx}
                                    </span>
                                    <div className="min-w-0">
                                      <p className="font-bold text-white truncate">{c.business_name}</p>
                                      <span className="text-[10px] text-slate-400">NIT: {c.nit || 'Sin NIT'}</span>
                                    </div>
                                  </div>
                                  <span className={`font-mono font-bold flex-shrink-0 ${companyRankOrder === 'desc' ? 'text-rose-300' : 'text-indigo-300'}`}>
                                    Bs. {c.pending_balance.toFixed(2)}
                                  </span>
                                </div>
                              ))}
                            </div>

                            {companyTotal > 10 && (
                              <div className="pt-2 border-t border-[#334155] flex items-center justify-between gap-2 text-[11px] text-slate-400">
                                <span>
                                  Mostrando {companyRankResult?.startIndex}–{companyRankResult?.endIndex} de {companyTotal} empresas
                                </span>
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    disabled={currentCompanyPage <= 1 || loadingCompanyRank}
                                    onClick={() => setCompanyRankPage((p) => Math.max(1, p - 1))}
                                    className="px-2 py-1 rounded bg-[#0F172A] border border-[#334155] text-slate-200 hover:border-[#FDDE12] disabled:opacity-40 disabled:cursor-not-allowed"
                                  >
                                    Anterior
                                  </button>
                                  <span className="font-mono px-1.5 text-slate-300">
                                    {currentCompanyPage}/{totalCompanyPages}
                                  </span>
                                  <button
                                    type="button"
                                    disabled={currentCompanyPage >= totalCompanyPages || loadingCompanyRank}
                                    onClick={() => setCompanyRankPage((p) => Math.min(totalCompanyPages, p + 1))}
                                    className="px-2 py-1 rounded bg-[#0F172A] border border-[#334155] text-slate-200 hover:border-[#FDDE12] disabled:opacity-40 disabled:cursor-not-allowed"
                                  >
                                    Siguiente
                                  </button>
                                </div>
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  );
                })()}
              </div>
            )}

            {/* TAB 2: MOVIMIENTO DIARIO (LOG TABLE) */}
            {activeTab === 'daily' && (
              <div className="bg-[#1E293B] rounded-2xl border border-[#334155] overflow-hidden shadow-xl">
                <div className="p-4 bg-[#0F172A] border-b border-[#334155] font-bold text-xs text-white">
                  Desglose Diario de Movimientos ({dailyLogs.length} días)
                </div>

                {dailyLogs.length === 0 ? (
                  <p className="p-12 text-center text-slate-400 text-xs">No hay movimientos registrados en este rango de fechas.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs border-collapse min-w-[700px]">
                      <thead>
                        <tr className="border-b border-[#334155] bg-[#0F172A]/50 text-slate-400 font-semibold uppercase">
                          <th className="py-3 px-4">Fecha</th>
                          <th className="py-3 px-4">Carreras</th>
                          <th className="py-3 px-4 text-right">Facturación Bruta</th>
                          <th className="py-3 px-4 text-right">Efectivo</th>
                          <th className="py-3 px-4 text-right">Pago QR</th>
                          <th className="py-3 px-4 text-right">Tickets</th>
                          <th className="py-3 px-4 text-right">Motoqueros 80%</th>
                          <th className="py-3 px-4 text-right">Central 20%</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#334155] text-slate-300">
                        {dailyLogs.map((l) => (
                          <tr key={l.date_label} className="hover:bg-[#334155]/30">
                            <td className="py-3 px-4 font-mono font-bold text-sky-400">{l.date_label}</td>
                            <td className="py-3 px-4 font-bold text-white">{l.total_rides}</td>
                            <td className="py-3 px-4 text-right font-mono font-bold text-white">Bs. {l.gross_fare.toFixed(2)}</td>
                            <td className="py-3 px-4 text-right font-mono text-amber-400">Bs. {l.cash_fare.toFixed(2)}</td>
                            <td className="py-3 px-4 text-right font-mono text-sky-400">Bs. {l.qr_fare.toFixed(2)}</td>
                            <td className="py-3 px-4 text-right font-mono text-purple-400">Bs. {l.ticket_fare.toFixed(2)}</td>
                            <td className="py-3 px-4 text-right font-mono text-emerald-400 font-bold">Bs. {l.driver_80.toFixed(2)}</td>
                            <td className="py-3 px-4 text-right font-mono text-indigo-300 font-bold">Bs. {l.central_20.toFixed(2)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {/* TAB 3: REPORTE POR MOTOQUERO */}
            {activeTab === 'drivers' && <DriverReportPanel />}

            {/* TAB 4: REPORTE POR EMPRESA */}
            {activeTab === 'companies' && (
              <div className="bg-[#1E293B] rounded-2xl border border-[#334155] overflow-hidden shadow-xl">
                <div className="p-4 bg-[#0F172A] border-b border-[#334155] font-bold text-xs text-white flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                  <span>Reporte de Cuentas Corrientes Corporativas ({companyReport.length} empresas)</span>
                  <span className="text-[11px] text-slate-400 font-normal">Haz clic en cualquier empresa para ver su Estado de Cuenta</span>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-[#334155] bg-[#0F172A]/50 text-slate-400 font-semibold uppercase">
                        <th className="py-3.5 px-4">Empresa Corporativa</th>
                        <th className="py-3.5 px-4">NIT</th>
                        <th className="py-3.5 px-4 text-right">Total Cargos (Tickets)</th>
                        <th className="py-3.5 px-4 text-right">Total Pagos</th>
                        <th className="py-3.5 px-4 text-right">Saldo Pendiente</th>
                        <th className="py-3.5 px-4 text-right">Estado Cobranza</th>
                        <th className="py-3.5 px-4 text-center">Acción</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#334155] text-slate-300">
                      {companyReport.map((c) => (
                        <tr
                          key={c.company_id}
                          onClick={() => setSelectedCompanyForAccountModal({ id: c.company_id, businessName: c.business_name })}
                          className="hover:bg-[#334155]/50 cursor-pointer transition-colors group"
                          tabIndex={0}
                          role="button"
                          title={`Ver Estado de Cuenta Corporativo de ${c.business_name}`}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              setSelectedCompanyForAccountModal({ id: c.company_id, businessName: c.business_name });
                            }
                          }}
                        >
                          <td className="py-3.5 px-4 font-bold text-white group-hover:text-[#FDDE12] transition-colors">
                            {c.business_name}
                          </td>
                          <td className="py-3.5 px-4 font-mono text-slate-400">{c.nit || 'Sin NIT'}</td>
                          <td className="py-3.5 px-4 text-right font-mono text-purple-400 font-bold">Bs. {c.total_charges.toFixed(2)}</td>
                          <td className="py-3.5 px-4 text-right font-mono text-emerald-400 font-bold">Bs. {c.total_payments.toFixed(2)}</td>
                          <td className="py-3.5 px-4 text-right font-mono text-white font-extrabold">Bs. {c.pending_balance.toFixed(2)}</td>
                          <td className="py-3.5 px-4 text-right">
                            {c.cobranza_status === 'PAGADO' && (
                              <span className="px-2 py-0.5 bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 rounded text-[10px] font-bold">PAGADO</span>
                            )}
                            {c.cobranza_status === 'PARCIALMENTE_PAGADO' && (
                              <span className="px-2 py-0.5 bg-sky-500/10 text-sky-400 border border-sky-500/30 rounded text-[10px] font-bold">PARCIALMENTE PAGADO</span>
                            )}
                            {c.cobranza_status === 'PENDIENTE' && (
                              <span className="px-2 py-0.5 bg-amber-500/10 text-amber-400 border border-amber-500/30 rounded text-[10px] font-bold">PENDIENTE</span>
                            )}
                          </td>
                          <td className="py-3.5 px-4 text-center">
                            <span className="px-2.5 py-1 bg-slate-800 group-hover:bg-[#FDDE12] text-slate-300 group-hover:text-[#0F172A] rounded-lg border border-slate-700 group-hover:border-[#FDDE12] text-[11px] font-bold transition-all inline-flex items-center gap-1">
                              <span>Ver Cuenta</span>
                              <CreditCard className="w-3.5 h-3.5" />
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* TAB 5: TRAZABILIDAD DE REASIGNACIONES OPERATIVAS */}
            {activeTab === 'reassignments' && <ReassignmentsReportPanel />}

            {/* TAB 6: CIERRE GLOBAL DE PERÍODO */}
            {activeTab === 'close' && <GlobalClosingPanel />}
          </div>
        )}
      </main>

      {/* GLOBAL CLOSING CONFIRMATION MODAL */}
      {isClosingModalOpen && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-[#1E293B] border border-[#334155] rounded-2xl w-full max-w-md p-6 shadow-2xl space-y-5 animate-scaleUp text-center">
            <div className="p-3 bg-purple-500/10 border border-purple-500/30 text-purple-400 rounded-2xl w-14 h-14 mx-auto flex items-center justify-center">
              <Lock className="w-8 h-8" />
            </div>

            <div>
              <h3 className="text-base font-bold text-white font-heading">
                Confirmar Cierre Global de Período
              </h3>
              <p className="text-xs text-slate-300 mt-2">
                Esta acción auditará y congelará la facturación de Bs. {metrics?.gross_facturacion.toFixed(2)} para el corte seleccionado.
              </p>
            </div>

            {isClosingSuccess ? (
              <div className="p-4 bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 rounded-xl text-xs font-bold flex items-center justify-center gap-2">
                <CheckCircle2 className="w-5 h-5" />
                <span>¡Cierre Global Ejecutado y Registrado!</span>
              </div>
            ) : (
              <div className="flex items-center justify-center gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setIsClosingModalOpen(false)}
                  className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-medium"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={handleConfirmGlobalClose}
                  className="px-5 py-2 bg-purple-500 hover:bg-purple-400 text-white font-bold rounded-xl text-xs flex items-center gap-1.5 shadow-md"
                >
                  <span>Confirmar Cierre</span>
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* INDEPENDENT ANNUAL FINANCIAL STATEMENT MODAL (ETAPA 2 PENDING) */}
      {isAnnualStatementModalOpen && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4 animate-fadeIn">
          <div className="bg-[#1E293B] border border-[#334155] rounded-2xl w-full max-w-lg p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-[#334155] pb-3">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-[#FDDE12]/10 border border-[#FDDE12]/30 text-[#FDDE12] rounded-xl">
                  <FileText className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-white font-heading">
                    Estado Financiero Anual Mensualizado MotoJAT
                  </h3>
                  <span className="text-[11px] text-amber-300 font-semibold">
                    Pendiente de implementación — Etapa 2 / Etapa 3
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsAnnualStatementModalOpen(false)}
                className="p-1.5 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 text-xs text-slate-300 leading-relaxed">
              <p>
                La impresión directa del Dashboard ha sido deshabilitada para evitar reportes incompletos. El documento oficial independiente incluirá:
              </p>
              <ul className="list-disc pl-5 space-y-1 text-slate-300">
                <li>Resumen ejecutivo anual ({activeYear}).</li>
                <li>Tabla mensualizada de enero a diciembre y totales anuales.</li>
                <li>Saldos al cierre de cada mes (por cobrar y liquidación flota).</li>
                <li>Anexo de movimientos y exportación a PDF / Excel.</li>
              </ul>
            </div>

            <div className="pt-3 border-t border-[#334155] flex justify-end">
              <button
                type="button"
                onClick={() => setIsAnnualStatementModalOpen(false)}
                className="px-4 py-2 bg-[#FDDE12] hover:bg-[#e2c60e] text-[#0F172A] font-bold rounded-xl text-xs"
              >
                Entendido
              </button>
            </div>
          </div>
        </div>
      )}

      {/* FULL-SCREEN OVERLAY MODAL: ESTADO DE CUENTA CORPORATIVO */}
      {selectedCompanyForAccountModal && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-md z-50 flex flex-col overflow-y-auto animate-fadeIn print:bg-white print:static print:overflow-visible">
          {/* Modal Header Bar */}
          <div className="sticky top-0 z-20 bg-[#1E293B] border-b border-[#334155] p-4 sm:p-5 shadow-2xl flex items-center justify-between print:hidden">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setSelectedCompanyForAccountModal(null)}
                className="p-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl border border-slate-700 transition-colors flex items-center gap-1.5 text-xs font-semibold"
                title="Volver al Reporte de Empresas (Esc)"
              >
                <ArrowLeft className="w-4 h-4 text-[#FDDE12]" />
                <span className="hidden sm:inline">Volver a Reporte Empresas</span>
              </button>
              <div>
                <h3 className="text-base sm:text-lg font-bold text-white font-heading flex items-center gap-2">
                  <Building2 className="w-5 h-5 text-[#FDDE12]" />
                  <span>Estado de Cuenta Corporativo — {selectedCompanyForAccountModal.businessName}</span>
                </h3>
                <p className="text-[11px] text-slate-400">
                  Consulta detallada de movimientos, abonos y facturación corporativa en vivo
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setSelectedCompanyForAccountModal(null)}
              className="p-2 text-slate-400 hover:text-white rounded-xl hover:bg-slate-800 transition-colors"
              title="Cerrar modal (Esc)"
            >
              <X className="w-6 h-6" />
            </button>
          </div>

          {/* Modal Body Container */}
          <div className="flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto space-y-6">
            <CompanyAccountTab
              companyId={selectedCompanyForAccountModal.id}
              initialDateFilter={getMappedInitialDateFilter()}
            />
          </div>
        </div>
      )}
    </div>
  );
}
