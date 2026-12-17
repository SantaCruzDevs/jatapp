'use client';

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import Topbar from '@/components/layout/Topbar';
import { getCurrentUserProfileClient } from '@/lib/services/auth';
import { getDriverByProfileId, DriverWithProfile } from '@/lib/services/drivers';
import { 
  getDriverCashSummary, 
  getDriverSettlements, 
  getSettlementItemsBySettlementId,
  formatDriverPortalSettlementBadge,
  DriverCashSummary, 
  DriverSettlementWithDetails 
} from '@/lib/services/driver-settlements';
import { DriverSettlementItem } from '@/types/database.types';
import { 
  Wallet, 
  Bike, 
  CheckCircle2, 
  AlertCircle, 
  Loader2, 
  Star, 
  DollarSign, 
  Clock, 
  FileText,
  Calendar,
  CreditCard,
  QrCode,
  ArrowUpRight,
  X,
  Eye,
  Receipt,
  Gift,
  Tag
} from 'lucide-react';

const MONTHS = [
  { value: 0, label: 'Enero' },
  { value: 1, label: 'Febrero' },
  { value: 2, label: 'Marzo' },
  { value: 3, label: 'Abril' },
  { value: 4, label: 'Mayo' },
  { value: 5, label: 'Junio' },
  { value: 6, label: 'Julio' },
  { value: 7, label: 'Agosto' },
  { value: 8, label: 'Septiembre' },
  { value: 9, label: 'Octubre' },
  { value: 10, label: 'Noviembre' },
  { value: 11, label: 'Diciembre' },
];

export default function DriverBalancePage() {
  const [driver, setDriver] = useState<DriverWithProfile | null>(null);
  const [pendingSummary, setPendingSummary] = useState<DriverCashSummary | null>(null);
  const [allSettlements, setAllSettlements] = useState<DriverSettlementWithDetails[]>([]);
  
  // Custom Month and Year filter state for historical settlements
  const [selectedYear, setSelectedYear] = useState<number | 'all'>('all');
  const [selectedMonth, setSelectedMonth] = useState<number | 'all'>('all');
  
  const [loading, setLoading] = useState(true);
  const [sessionVerified, setSessionVerified] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Drilldown modal state
  const [selectedSettlement, setSelectedSettlement] = useState<DriverSettlementWithDetails | null>(null);
  const [settlementItems, setSettlementItems] = useState<DriverSettlementItem[]>([]);
  const [loadingItems, setLoadingItems] = useState(false);
  const [itemsError, setItemsError] = useState<string | null>(null);

  // Initial load: Driver profile, pending balance (strictly unliquidated rides), and historical settlements
  useEffect(() => {
    let isMounted = true;

    async function initData() {
      setLoading(true);
      setErrorMsg(null);
      try {
        const profile = await getCurrentUserProfileClient();
        if (!profile) {
          if (isMounted) {
            setSessionVerified(false);
            setErrorMsg('No se pudo verificar la sesión del conductor.');
          }
          return;
        }

        if (isMounted) setSessionVerified(true);
        const { driver: drv, error: drvErr } = await getDriverByProfileId(profile.id);
        if (drvErr || !drv) {
          if (isMounted) {
            setDriver(null);
            setErrorMsg('Tu usuario no está asociado a un perfil de motoquero registrado en la flota.');
          }
          return;
        }

        if (isMounted) setDriver(drv);

        // Fetch pending balance and all historical settlements concurrently
        // onlyPending = true, periodFilter = 'all' guarantees strictly pending completed rides
        const [sumRes, setRes] = await Promise.all([
          getDriverCashSummary(drv.id, 'all', undefined, undefined, true),
          getDriverSettlements(drv.id),
        ]);

        if (isMounted) {
          if (sumRes.summary) setPendingSummary(sumRes.summary);
          if (setRes.data) setAllSettlements(setRes.data);
        }
      } catch (err: unknown) {
        if (isMounted) {
          setErrorMsg((err as Error).message || 'Error al cargar mi balance financiero');
        }
      } finally {
        if (isMounted) setLoading(false);
      }
    }

    initData();

    return () => {
      isMounted = false;
    };
  }, []);

  // Compute available years dynamically from settlements data
  const availableYears = useMemo(() => {
    const currentYear = new Date().getFullYear();
    const yearsSet = new Set<number>();
    yearsSet.add(currentYear);
    allSettlements.forEach((st) => {
      const d = new Date(st.created_at || st.period_end);
      if (!isNaN(d.getFullYear())) {
        yearsSet.add(d.getFullYear());
      }
    });
    return Array.from(yearsSet).sort((a, b) => b - a);
  }, [allSettlements]);

  // Filter settlements strictly by the selected month/year
  // NEVER recalculates or touches pending balance
  const filteredSettlements = useMemo(() => {
    if (selectedYear === 'all' && selectedMonth === 'all') {
      return allSettlements;
    }

    return allSettlements.filter((st) => {
      const targetDate = new Date(st.created_at || st.period_end);
      if (isNaN(targetDate.getTime())) return false;

      const matchesYear = selectedYear === 'all' || targetDate.getFullYear() === selectedYear;
      const matchesMonth = selectedMonth === 'all' || targetDate.getMonth() === selectedMonth;

      return matchesYear && matchesMonth;
    });
  }, [allSettlements, selectedYear, selectedMonth]);

  // Status helper mapping database fields to friendly UI statuses
  const getSettlementStatusBadge = useCallback((st: DriverSettlementWithDetails) => {
    return formatDriverPortalSettlementBadge(st);
  }, []);

  // Open historical settlement drilldown modal
  const handleOpenSettlementDetail = useCallback(async (st: DriverSettlementWithDetails) => {
    setSelectedSettlement(st);
    setSettlementItems([]);
    setItemsError(null);
    setLoadingItems(true);

    try {
      const { data, error } = await getSettlementItemsBySettlementId(st.id);
      if (error) {
        setItemsError('No se pudieron cargar los registros detallados de esta liquidación.');
      } else {
        setSettlementItems(data || []);
      }
    } catch (err: unknown) {
      setItemsError((err as Error).message || 'Error al cargar el detalle de la liquidación.');
    } finally {
      setLoadingItems(false);
    }
  }, []);

  const handleCloseModal = () => {
    setSelectedSettlement(null);
    setSettlementItems([]);
    setItemsError(null);
  };

  // Pending balance figures
  const totalPendingRides = pendingSummary?.total_rides || 0;
  const cashCollected = totalPendingRides > 0 ? (pendingSummary?.cash_amount || 0) : 0;
  const qrCollected = totalPendingRides > 0 ? (pendingSummary?.qr_amount || 0) : 0;
  const ticketCollected = totalPendingRides > 0 ? (pendingSummary?.ticket_amount || 0) : 0;
  const porCobrar = totalPendingRides > 0 ? (pendingSummary?.net_balance || 0) : 0;

  return (
    <div className="flex-1 flex flex-col min-h-screen bg-[#0F172A]">
      <Topbar
        title="MI BALANCE"
        subtitle="Arqueo de caja personal, ganancias 80/20 y estado de liquidación de tickets"
      />

      <main className="p-6 space-y-6 flex-1 max-w-5xl mx-auto w-full">
        {errorMsg && (
          <div className="p-4 bg-rose-500/10 border border-rose-500/30 rounded-xl text-rose-400 text-sm flex items-center gap-2">
            <AlertCircle className="w-5 h-5 flex-shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {loading ? (
          <div className="p-16 text-center text-slate-400 flex flex-col items-center gap-3">
            <Loader2 className="w-8 h-8 animate-spin text-[#FDDE12]" />
            <span className="text-xs">Cargando mi balance financiero...</span>
          </div>
        ) : !sessionVerified ? (
        <div className="p-8 bg-[#1E293B] border border-rose-800/60 rounded-2xl text-center text-slate-300 space-y-2">
          <AlertCircle className="w-8 h-8 mx-auto text-rose-400" />
          <p className="text-sm font-semibold text-white">No se pudo verificar la sesión del conductor</p>
          <p className="text-xs text-slate-400">Recarga la página o vuelve a iniciar sesión para continuar.</p>
        </div>
      ) : !driver ? (
          <div className="p-8 bg-[#1E293B] border border-[#334155] rounded-2xl text-center text-slate-400 space-y-2">
            <Bike className="w-10 h-10 mx-auto text-[#FDDE12]" />
            <p className="text-sm font-semibold text-white">Sin Perfil de Conductor Asignado</p>
            <p className="text-xs">Solicita a un administrador vincular tu cuenta de usuario a un número de móvil de la flota.</p>
          </div>
        ) : (
          <div className="space-y-6">
            {/* Header Driver Card */}
            <div className="bg-[#1E293B] p-6 rounded-2xl border border-[#334155] shadow-lg flex flex-col sm:flex-row items-center justify-between gap-4">
              <div className="flex items-center gap-4">
                <div className="w-14 h-14 rounded-2xl bg-[#0F172A] border-2 border-[#FDDE12] text-[#FDDE12] font-black flex items-center justify-center text-xl shadow-md">
                  #{driver.movil_number}
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-lg font-bold text-white font-heading">
                      {driver.profile?.full_name || `Conductor Móvil #${driver.movil_number}`}
                    </h2>
                    <span className="px-2.5 py-0.5 bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 rounded text-[10px] font-bold uppercase">
                      {driver.status}
                    </span>
                  </div>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Vehículo: <strong className="text-slate-200">{driver.vehicle_type}</strong> (Placa: <strong className="font-mono text-slate-200">{driver.vehicle_plate}</strong>) • Zona: {driver.zone}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 bg-[#0F172A] px-4 py-2 rounded-xl border border-[#334155]">
                <Star className="w-4 h-4 fill-amber-400 text-amber-400" />
                <span className="font-bold text-white text-sm">{Number(driver.rating).toFixed(1)}</span>
                <span className="text-xs text-slate-400">Calificación</span>
              </div>
            </div>

            {/* MI BALANCE ACTUAL — Tarjeta Horizontal Independiente (Siempre Pendiente) */}
            <div className="space-y-2">
              <div className="flex items-center justify-between px-1">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-black uppercase tracking-wider text-slate-300">
                    Mi Balance Actual
                  </span>
                  <span className="text-[11px] text-slate-500 font-mono">
                    ({totalPendingRides} {totalPendingRides === 1 ? 'carrera pendiente' : 'carreras pendientes'})
                  </span>
                </div>
                {totalPendingRides === 0 && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/10 text-emerald-400 border border-emerald-500/30">
                    <CheckCircle2 className="w-3 h-3" /> Caja al día
                  </span>
                )}
              </div>

              <div className="bg-[#1E293B] border border-[#334155] rounded-2xl shadow-xl overflow-hidden">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-[#334155]">
                  {/* 1. EFECTIVO */}
                  <div className="p-5 flex flex-col justify-between space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">Efectivo</span>
                      <div className="p-2 rounded-xl bg-amber-500/10 text-amber-400 border border-amber-500/20">
                        <DollarSign className="w-4 h-4" />
                      </div>
                    </div>
                    <div>
                      <div className="text-2xl font-black text-white font-mono">
                        Bs. {cashCollected.toFixed(2)}
                      </div>
                      <p className="text-[11px] text-slate-400 mt-1">Cobrado en mano por el motoquero</p>
                    </div>
                  </div>

                  {/* 2. QR */}
                  <div className="p-5 flex flex-col justify-between space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">QR</span>
                      <div className="p-2 rounded-xl bg-sky-500/10 text-sky-400 border border-sky-500/20">
                        <QrCode className="w-4 h-4" />
                      </div>
                    </div>
                    <div>
                      <div className="text-2xl font-black text-white font-mono">
                        Bs. {qrCollected.toFixed(2)}
                      </div>
                      <p className="text-[11px] text-slate-400 mt-1">Cobrado vía QR por el motoquero</p>
                    </div>
                  </div>

                  {/* 3. TICKETS */}
                  <div className="p-5 flex flex-col justify-between space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">Tickets</span>
                      <div className="p-2 rounded-xl bg-indigo-500/10 text-indigo-400 border border-indigo-500/20">
                        <FileText className="w-4 h-4" />
                      </div>
                    </div>
                    <div>
                      <div className="text-2xl font-black text-white font-mono">
                        Bs. {ticketCollected.toFixed(2)}
                      </div>
                      <p className="text-[11px] text-slate-400 mt-1">Importe total generado en tickets</p>
                    </div>
                  </div>

                  {/* 4. POR COBRAR (Mayor énfasis visual) */}
                  <div
                    className={`p-5 flex flex-col justify-between space-y-3 relative overflow-hidden transition-all ${
                      porCobrar > 0.009
                        ? 'bg-gradient-to-br from-emerald-950/60 via-[#1E293B] to-emerald-900/30 border-l-4 border-l-emerald-400'
                        : porCobrar < -0.009
                        ? 'bg-gradient-to-br from-rose-950/60 via-[#1E293B] to-rose-900/30 border-l-4 border-l-rose-400'
                        : 'bg-[#0F172A]/80 border-l-4 border-l-[#FDDE12]'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-black uppercase tracking-wider text-[#FDDE12]">
                        Por Cobrar
                      </span>
                      <div
                        className={`p-2 rounded-xl border ${
                          porCobrar > 0.009
                            ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                            : porCobrar < -0.009
                            ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                            : 'bg-[#FDDE12]/10 text-[#FDDE12] border-[#FDDE12]/30'
                        }`}
                      >
                        <Wallet className="w-4 h-4" />
                      </div>
                    </div>
                    <div>
                      <div
                        className={`text-3xl font-black font-mono tracking-tight ${
                          porCobrar > 0.009
                            ? 'text-emerald-400'
                            : porCobrar < -0.009
                            ? 'text-rose-400'
                            : 'text-[#FDDE12]'
                        }`}
                      >
                        {porCobrar < -0.009 ? `- Bs. ${Math.abs(porCobrar).toFixed(2)}` : `Bs. ${porCobrar.toFixed(2)}`}
                      </div>
                      <p className="text-[11px] font-medium mt-1 text-slate-300">
                        {totalPendingRides === 0
                          ? 'Caja al día'
                          : porCobrar > 0.009
                          ? 'MotoJAT debe liquidar al motoquero'
                          : porCobrar < -0.009
                          ? 'Motoquero debe rendir a Central'
                          : 'Caja conciliada (Bs. 0.00)'}
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* SECCIÓN HISTÓRICA: Mis Liquidaciones Históricas */}
            <div className="bg-[#1E293B] rounded-2xl border border-[#334155] overflow-hidden shadow-xl space-y-4 p-5">
              {/* Header de la Sección Histórica con Selector de Mes y Año Personalizado */}
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-[#334155]">
                <div>
                  <h3 className="text-sm font-bold text-white flex items-center gap-2">
                    <Receipt className="w-4 h-4 text-[#FDDE12]" />
                    <span>Mis Liquidaciones Históricas</span>
                    <span className="px-2 py-0.5 rounded-full bg-[#0F172A] border border-[#334155] text-xs font-mono text-[#FDDE12]">
                      {filteredSettlements.length}
                    </span>
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Historial de cierres de caja y pagos registrados por administración (Regla 80/20)
                  </p>
                </div>

                {/* Selector Personalizado: Mes y Año + Opción Todo */}
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-1.5 text-slate-400 mr-1">
                    <Calendar className="w-3.5 h-3.5 text-[#FDDE12]" />
                    <span className="text-[10px] font-black uppercase tracking-wider text-slate-300">
                      FILTRAR HISTORIAL:
                    </span>
                  </div>

                  {/* Botón Todo */}
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedYear('all');
                      setSelectedMonth('all');
                    }}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all border ${
                      selectedYear === 'all' && selectedMonth === 'all'
                        ? 'bg-[#FDDE12] text-[#0F172A] border-[#FDDE12] shadow-sm'
                        : 'bg-[#0F172A] text-slate-300 border-[#334155] hover:text-white hover:border-slate-500'
                    }`}
                  >
                    Todo
                  </button>

                  {/* Selector de Mes */}
                  <div className="relative">
                    <select
                      value={selectedMonth}
                      onChange={(e) => {
                        const val = e.target.value === 'all' ? 'all' : Number(e.target.value);
                        setSelectedMonth(val);
                      }}
                      className={`px-3 py-1.5 rounded-xl bg-[#0F172A] border text-xs font-medium focus:outline-none transition-colors cursor-pointer ${
                        selectedMonth !== 'all'
                          ? 'border-[#FDDE12] text-white'
                          : 'border-[#334155] text-slate-300 hover:text-white'
                      }`}
                    >
                      <option value="all">Todos los meses</option>
                      {MONTHS.map((m) => (
                        <option key={m.value} value={m.value}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Selector de Año */}
                  <div className="relative">
                    <select
                      value={selectedYear}
                      onChange={(e) => {
                        const val = e.target.value === 'all' ? 'all' : Number(e.target.value);
                        setSelectedYear(val);
                      }}
                      className={`px-3 py-1.5 rounded-xl bg-[#0F172A] border text-xs font-medium font-mono focus:outline-none transition-colors cursor-pointer ${
                        selectedYear !== 'all'
                          ? 'border-[#FDDE12] text-white'
                          : 'border-[#334155] text-slate-300 hover:text-white'
                      }`}
                    >
                      <option value="all">Todos los años</option>
                      {availableYears.map((yr) => (
                        <option key={yr} value={yr}>
                          {yr}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              {/* Contenido / Tabla Histórica con Columnas Actualizadas */}
              {filteredSettlements.length === 0 ? (
                <div className="p-12 text-center text-slate-500 text-xs space-y-2">
                  <Receipt className="w-8 h-8 mx-auto text-slate-600" />
                  <p className="text-slate-400 font-medium">No se encontraron liquidaciones para el período seleccionado.</p>
                  <p className="text-[11px] text-slate-500">
                    Prueba seleccionando otro mes o año, o pulsa «Todo» para ver todas las liquidaciones históricas.
                  </p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-[#334155] bg-[#0F172A]/50 text-slate-400 font-semibold uppercase">
                        <th className="py-3 px-4">PERÍODO</th>
                        <th className="py-3 px-4 text-center">CARRERAS</th>
                        <th className="py-3 px-4">TOTAL FACTURADO</th>
                        <th className="py-3 px-4">TOTAL PAGADO</th>
                        <th className="py-3 px-4">ESTADO</th>
                        <th className="py-3 px-4">FECHA DE PAGO</th>
                        <th className="py-3 px-4 text-right">VER DETALLE</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#334155] text-slate-300">
                      {filteredSettlements.map((st) => {
                        const statusBadge = getSettlementStatusBadge(st);
                        const stStatus = st.settlement_status || st.status;
                        const isVoided = stStatus === 'voided';
                        const payStatus = st.payment_status || 'pending_payment';
                        const isPaid = !isVoided && payStatus === 'paid';
                        const isRenditionReceived = !isVoided && payStatus === 'rendition_received';
                        const isConciliado = !isVoided && (payStatus === 'not_applicable' || st.result_type === 'conciliado');
                        const hasNetBalance = typeof st.final_net_balance === 'number' && !isNaN(st.final_net_balance);

                        let totalPaidDisplay = '—';
                        if (isVoided) {
                          totalPaidDisplay = '—';
                        } else if (isConciliado) {
                          totalPaidDisplay = 'Bs. 0.00';
                        } else if (isPaid && hasNetBalance) {
                          totalPaidDisplay = st.result_type === 'motojat_paga'
                            ? `Bs. ${Number(st.final_net_balance).toFixed(2)}`
                            : 'Bs. 0.00';
                        } else if (isRenditionReceived) {
                          const receivedAmt = st.rendition_received_amount ?? (hasNetBalance ? Math.abs(Number(st.final_net_balance)) : null);
                          totalPaidDisplay = receivedAmt !== null ? `Bs. ${Number(receivedAmt).toFixed(2)}` : '—';
                        }

                        // Fecha real de pago o recepción de rendición
                        const paymentDateDisplay = (isPaid && st.paid_at)
                          ? new Date(st.paid_at).toLocaleDateString('es-BO')
                          : (isRenditionReceived && st.rendition_received_at)
                            ? new Date(st.rendition_received_at).toLocaleDateString('es-BO')
                            : '—';

                        const amountColorClass = isPaid
                          ? 'text-emerald-400'
                          : isRenditionReceived
                            ? 'text-sky-400'
                            : isConciliado
                              ? 'text-slate-300'
                              : 'text-slate-500';

                        return (
                          <tr
                            key={st.id}
                            onClick={() => handleOpenSettlementDetail(st)}
                            className="hover:bg-[#334155]/40 cursor-pointer transition-colors group"
                          >
                            <td className="py-3 px-4 font-mono text-slate-300 font-medium">
                              {new Date(st.period_start).toLocaleDateString('es-BO')} → {new Date(st.period_end).toLocaleDateString('es-BO')}
                            </td>
                            <td className="py-3 px-4 font-bold text-white text-center">
                              <span className="px-2 py-0.5 rounded-full bg-[#0F172A] border border-[#334155]">
                                {st.total_rides}
                              </span>
                            </td>
                            <td className="py-3 px-4 font-mono font-bold text-slate-200">
                              Bs. {Number(st.gross_amount).toFixed(2)}
                            </td>
                            <td className={`py-3 px-4 font-mono font-extrabold ${amountColorClass}`}>
                              {totalPaidDisplay}
                            </td>
                            <td className="py-3 px-4">
                              <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${statusBadge.classes}`}>
                                {statusBadge.label}
                              </span>
                            </td>
                            <td className="py-3 px-4 text-slate-400 font-mono text-[11px]">
                              {paymentDateDisplay}
                            </td>
                            <td className="py-3 px-4 text-right">
                              <button
                                type="button"
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#0F172A] border border-[#334155] text-slate-300 group-hover:text-[#FDDE12] group-hover:border-[#FDDE12]/50 text-[11px] font-medium transition-colors"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                <span>Ver Detalle</span>
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {/* MODAL: DETALLE DE LIQUIDACIÓN HISTÓRICA (Snapshot Inmutable) */}
        {selectedSettlement && (
          <div className="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4">
            <div className="bg-[#1E293B] border border-[#334155] rounded-2xl max-w-2xl w-full max-h-[90vh] flex flex-col shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150">
              {/* Modal Header */}
              <div className="p-5 bg-[#0F172A] border-b border-[#334155] flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-[#FDDE12]/10 border border-[#FDDE12]/30 text-[#FDDE12] flex items-center justify-center font-bold">
                    <Receipt className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-bold text-white font-heading">
                        Detalle de Liquidación Histórica
                      </h3>
                      {(() => {
                        const badge = getSettlementStatusBadge(selectedSettlement);
                        return (
                          <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${badge.classes}`}>
                            {badge.label}
                          </span>
                        );
                      })()}
                    </div>
                    <p className="text-xs text-slate-400 font-mono mt-0.5">
                      ID: {selectedSettlement.settlement_code || selectedSettlement.id.substring(0, 8)} • Cierre: {new Date(selectedSettlement.created_at).toLocaleString('es-BO')}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleCloseModal}
                  className="p-2 text-slate-400 hover:text-white rounded-xl hover:bg-[#334155]/50 transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Modal Body */}
              <div className="p-5 overflow-y-auto space-y-5 flex-1">
                {/* Desglose Financiero Histórico Almacenado */}
                <div className="bg-[#0F172A] p-4 rounded-xl border border-[#334155] space-y-3">
                  <div className="flex items-center justify-between border-b border-[#334155] pb-2">
                    <span className="text-xs font-black uppercase tracking-wider text-slate-300">
                      Resumen Financiero del Cierre
                    </span>
                    <span className="text-xs font-mono text-slate-400">
                      {new Date(selectedSettlement.period_start).toLocaleDateString('es-BO')} → {new Date(selectedSettlement.period_end).toLocaleDateString('es-BO')}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
                    <div className="p-2.5 rounded-lg bg-[#1E293B] border border-[#334155]">
                      <span className="text-slate-400 block text-[10px] uppercase font-bold">Total Carreras</span>
                      <span className="text-white font-mono font-bold text-sm mt-0.5 block">
                        {selectedSettlement.total_rides}
                      </span>
                    </div>

                    <div className="p-2.5 rounded-lg bg-[#1E293B] border border-[#334155]">
                      <span className="text-slate-400 block text-[10px] uppercase font-bold">Importe Bruto</span>
                      <span className="text-slate-200 font-mono font-bold text-sm mt-0.5 block">
                        Bs. {Number(selectedSettlement.gross_amount).toFixed(2)}
                      </span>
                    </div>

                    <div className="p-2.5 rounded-lg bg-[#1E293B] border border-[#334155]">
                      <span className="text-emerald-400 block text-[10px] uppercase font-bold">Participación Base (80%)</span>
                      <span className="text-emerald-400 font-mono font-bold text-sm mt-0.5 block">
                        Bs. {Number(selectedSettlement.driver_base_share ?? (selectedSettlement.gross_amount * 0.8)).toFixed(2)}
                      </span>
                    </div>

                    <div className="p-2.5 rounded-lg bg-[#1E293B] border border-[#334155]">
                      <span className="text-amber-400 block text-[10px] uppercase font-bold">Efectivo Recaudado</span>
                      <span className="text-white font-mono font-bold text-sm mt-0.5 block">
                        Bs. {Number(selectedSettlement.cash_collected ?? 0).toFixed(2)}
                      </span>
                    </div>

                    <div className="p-2.5 rounded-lg bg-[#1E293B] border border-[#334155]">
                      <span className="text-sky-400 block text-[10px] uppercase font-bold">QR Recaudado</span>
                      <span className="text-white font-mono font-bold text-sm mt-0.5 block">
                        Bs. {Number(selectedSettlement.qr_collected ?? 0).toFixed(2)}
                      </span>
                    </div>

                    <div className="p-2.5 rounded-lg bg-[#1E293B] border border-[#334155]">
                      <span className="text-indigo-400 block text-[10px] uppercase font-bold">Tickets Recaudados</span>
                      <span className="text-white font-mono font-bold text-sm mt-0.5 block">
                        Bs. {Number(selectedSettlement.ticket_collected ?? 0).toFixed(2)}
                      </span>
                    </div>
                  </div>

                  {/* Bonos y Descuentos */}
                  {((selectedSettlement.bonus_amount && Number(selectedSettlement.bonus_amount) > 0) ||
                    (selectedSettlement.discount_amount && Number(selectedSettlement.discount_amount) > 0)) && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                      {selectedSettlement.bonus_amount && Number(selectedSettlement.bonus_amount) > 0 && (
                        <div className="p-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs">
                          <span className="text-emerald-400 flex items-center gap-1 font-bold text-[10px] uppercase">
                            <Gift className="w-3 h-3" /> Bono Aplicado
                          </span>
                          <span className="text-emerald-300 font-mono font-bold text-sm mt-0.5 block">
                            + Bs. {Number(selectedSettlement.bonus_amount).toFixed(2)}
                          </span>
                        </div>
                      )}

                      {selectedSettlement.discount_amount && Number(selectedSettlement.discount_amount) > 0 && (
                        <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs">
                          <span className="text-rose-400 flex items-center gap-1 font-bold text-[10px] uppercase">
                            <Tag className="w-3 h-3" /> Descuento Aplicado
                          </span>
                          <span className="text-rose-300 font-mono font-bold text-sm mt-0.5 block">
                            - Bs. {Number(selectedSettlement.discount_amount).toFixed(2)}
                          </span>
                          {selectedSettlement.discount_reason && (
                            <span className="text-[10px] text-slate-400 mt-1 block">
                              Motivo: {selectedSettlement.discount_reason}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Saldo Neto Final / Total Desembolsado / Rendición */}
                  <div className="p-3 rounded-lg bg-[#1E293B] border border-[#334155] flex items-center justify-between gap-4">
                    <div>
                      <span className="text-xs font-bold text-white uppercase block">
                        {(selectedSettlement.settlement_status || selectedSettlement.status) === 'voided'
                          ? 'Liquidación Anulada'
                          : selectedSettlement.payment_status === 'paid'
                            ? 'Total Pagado (Desembolso Confirmado)'
                            : selectedSettlement.payment_status === 'rendition_received'
                              ? 'Rendición Recibida por Central'
                              : selectedSettlement.payment_status === 'pending_rendition'
                                ? 'Rendición Pendiente a Central'
                                : selectedSettlement.payment_status === 'not_applicable' || selectedSettlement.result_type === 'conciliado'
                                  ? 'Liquidación Conciliada'
                                  : 'Saldo Neto a Desembolsar (Pendiente)'}
                      </span>
                      <span className="text-[10px] text-slate-400 block">
                        {(selectedSettlement.settlement_status || selectedSettlement.status) === 'voided'
                          ? `Liquidación anulada${selectedSettlement.void_reason ? ` (${selectedSettlement.void_reason})` : ''}; sin movimiento monetario`
                          : selectedSettlement.payment_status === 'rendition_received'
                            ? `Motoquero rindió Bs. ${Number(selectedSettlement.rendition_received_amount ?? Math.abs(Number(selectedSettlement.final_net_balance ?? 0))).toFixed(2)}${selectedSettlement.rendition_received_at ? ` el ${new Date(selectedSettlement.rendition_received_at).toLocaleDateString('es-BO')}` : ''}${selectedSettlement.rendition_reference ? ` (Ref: ${selectedSettlement.rendition_reference})` : ''}`
                            : selectedSettlement.payment_status === 'pending_rendition' || selectedSettlement.result_type === 'motoquero_rinde'
                              ? 'Motoquero debe rendir este saldo a Central'
                              : selectedSettlement.payment_status === 'not_applicable' || selectedSettlement.result_type === 'conciliado'
                                ? 'Caja conciliada en Bs. 0.00 (sin movimiento monetario)'
                                : selectedSettlement.payment_status === 'paid'
                                  ? `MotoJAT liquidó al motoquero${selectedSettlement.paid_at ? ` el ${new Date(selectedSettlement.paid_at).toLocaleDateString('es-BO')}` : ''}`
                                  : 'Pendiente de pago por MotoJAT'}
                      </span>
                    </div>
                    <div className="text-xl font-black font-mono text-[#FDDE12]">
                      {(selectedSettlement.settlement_status || selectedSettlement.status) === 'voided'
                        ? '—'
                        : selectedSettlement.payment_status === 'rendition_received'
                          ? `Bs. ${Number(selectedSettlement.rendition_received_amount ?? Math.abs(Number(selectedSettlement.final_net_balance ?? 0))).toFixed(2)}`
                          : typeof selectedSettlement.final_net_balance === 'number'
                            ? `Bs. ${Number(selectedSettlement.final_net_balance).toFixed(2)}`
                            : '—'}
                    </div>
                  </div>
                </div>

                {/* Lista de Carreras Incluidas en la Liquidación (Snapshot Inmutable) */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-bold text-slate-300 uppercase tracking-wider">
                      Carreras Incluidas ({settlementItems.length})
                    </h4>
                    <span className="text-[10px] text-slate-500 font-mono">Snapshot Histórico Inmutable</span>
                  </div>

                  {loadingItems ? (
                    <div className="p-8 text-center text-slate-400 flex flex-col items-center gap-2 bg-[#0F172A] rounded-xl border border-[#334155]">
                      <Loader2 className="w-6 h-6 animate-spin text-[#FDDE12]" />
                      <span className="text-xs">Cargando carreras de la liquidación...</span>
                    </div>
                  ) : itemsError ? (
                    <div className="p-4 bg-rose-500/10 border border-rose-500/30 rounded-xl text-rose-400 text-xs">
                      {itemsError}
                    </div>
                  ) : settlementItems.length === 0 ? (
                    <div className="p-6 text-center text-slate-500 text-xs bg-[#0F172A] rounded-xl border border-[#334155]">
                      No se encontraron detalles individuales de carreras para esta liquidación.
                    </div>
                  ) : (
                    <div className="bg-[#0F172A] rounded-xl border border-[#334155] overflow-hidden max-h-60 overflow-y-auto">
                      <table className="w-full text-left text-xs border-collapse">
                        <thead className="sticky top-0 bg-[#0F172A] border-b border-[#334155] text-slate-400 font-semibold uppercase text-[10px]">
                          <tr>
                            <th className="py-2.5 px-3">Código</th>
                            <th className="py-2.5 px-3">Fecha</th>
                            <th className="py-2.5 px-3">Medio de Pago</th>
                            <th className="py-2.5 px-3 text-right">Importe</th>
                            <th className="py-2.5 px-3 text-right">80% Motoquero</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#334155] text-slate-300">
                          {settlementItems.map((item, idx) => {
                            const method = item.payment_method_snapshot || item.payment_method || 'Efectivo';
                            const fare = Number(item.fare_amount_snapshot ?? item.gross_fare ?? 0);
                            const share = Number(item.driver_share_snapshot ?? item.driver_share_amount ?? (fare * 0.8));
                            const rideCode = item.ride?.ride_code || item.ride_code || `#${item.ride_id.substring(0, 8)}`;
                            const dateStr = item.ride_created_at || item.created_at;

                            return (
                              <tr key={item.id || idx} className="hover:bg-[#1E293B]/50 font-mono text-[11px]">
                                <td className="py-2 px-3 font-bold text-white">
                                  {rideCode}
                                </td>
                                <td className="py-2 px-3 text-slate-400">
                                  {new Date(dateStr).toLocaleDateString('es-BO', {
                                    day: '2-digit',
                                    month: '2-digit',
                                    hour: '2-digit',
                                    minute: '2-digit'
                                  })}
                                </td>
                                <td className="py-2 px-3">
                                  <span
                                    className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                      method === 'Efectivo'
                                        ? 'bg-amber-500/10 text-amber-400 border border-amber-500/20'
                                        : method === 'QR'
                                        ? 'bg-sky-500/10 text-sky-400 border border-sky-500/20'
                                        : 'bg-indigo-500/10 text-indigo-400 border border-indigo-500/20'
                                    }`}
                                  >
                                    {method}
                                  </span>
                                </td>
                                <td className="py-2 px-3 text-right text-slate-200">
                                  Bs. {fare.toFixed(2)}
                                </td>
                                <td className="py-2 px-3 text-right text-emerald-400 font-bold">
                                  Bs. {share.toFixed(2)}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>

              {/* Modal Footer */}
              <div className="p-4 bg-[#0F172A] border-t border-[#334155] flex justify-end">
                <button
                  type="button"
                  onClick={handleCloseModal}
                  className="px-4 py-2 bg-[#334155] hover:bg-[#475569] text-white rounded-xl text-xs font-bold transition-colors"
                >
                  Cerrar
                </button>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
