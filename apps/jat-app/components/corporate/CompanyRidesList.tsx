'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import {
  Bike,
  Search,
  CheckCircle2,
  AlertCircle,
  MapPin,
  PlusCircle,
  Calendar,
  RefreshCw,
  ChevronLeft,
  ChevronRight,
  FilterX,
  FileText,
} from 'lucide-react';
import { CorporateRideDetails } from '@/lib/services/corporate-rides';
import { RideStatus } from '@/types/database.types';
import type { RideHistoryPeriod } from '@/lib/dates/la-paz-range';

interface CompanyRidesListProps {
  initialRides: CorporateRideDetails[];
  initialTotalCount?: number;
  initialUnfilteredTotalCount?: number;
  initialPage?: number;
  initialPageSize?: number;
  initialTotalPages?: number;
  initialError?: string | null;
  defaultLaPazDate?: string;
  defaultLaPazMonth?: string;
  defaultLaPazYear?: number;
  defaultLaPazSemester?: 1 | 2;
  companyName: string;
}

export default function CompanyRidesList({
  initialRides = [],
  initialTotalCount,
  initialUnfilteredTotalCount,
  initialPage = 1,
  initialPageSize = 20,
  initialTotalPages = 1,
  initialError = null,
  defaultLaPazDate = '2026-12-09',
  defaultLaPazMonth = '2026-12',
  defaultLaPazYear = 2026,
  defaultLaPazSemester = 2,
  companyName,
}: CompanyRidesListProps) {
  const [rides, setRides] = useState<CorporateRideDetails[]>(initialRides);
  const [totalCount, setTotalCount] = useState<number>(initialTotalCount ?? initialRides.length);
  const [overallTotalCount, setOverallTotalCount] = useState<number>(
    initialUnfilteredTotalCount ?? initialTotalCount ?? initialRides.length
  );
  const [page, setPage] = useState<number>(initialPage);
  const [totalPages, setTotalPages] = useState<number>(initialTotalPages);
  const [errorMsg, setErrorMsg] = useState<string | null>(initialError);

  const [searchTerm, setSearchTerm] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'completed' | 'cancelled'>('all');
  const [period, setPeriod] = useState<RideHistoryPeriod>('all');
  const [dayValue, setDayValue] = useState<string>(defaultLaPazDate);
  const [monthValue, setMonthValue] = useState<string>(defaultLaPazMonth);
  const [yearValue, setYearValue] = useState<number>(defaultLaPazYear);
  const [semesterValue, setSemesterValue] = useState<1 | 2>(defaultLaPazSemester);
  const [rangeFrom, setRangeFrom] = useState<string>(defaultLaPazDate);
  const [rangeTo, setRangeTo] = useState<string>(defaultLaPazDate);

  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [respondingRideId, setRespondingRideId] = useState<string | null>(null);
  const [quoteActionMsg, setQuoteActionMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const handleQuoteResponse = async (
    rideId: string,
    quoteId: string,
    decision: 'ACCEPT' | 'REJECT'
  ) => {
    try {
      setRespondingRideId(rideId);
      setQuoteActionMsg(null);
      const res = await fetch(`/api/company/rides/${rideId}/quote-response`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          quote_id: quoteId,
          decision,
          reason: decision === 'REJECT' ? 'Rechazada por el cliente desde portal web' : undefined,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        setQuoteActionMsg({
          type: 'error',
          text: json.error || 'No se pudo procesar su respuesta a la cotización.',
        });
      } else {
        setQuoteActionMsg({
          type: 'success',
          text:
            decision === 'ACCEPT'
              ? json.assigned_on_accept
                ? `Cotización aceptada y Móvil #${json.movil_number} asignado automáticamente.`
                : 'Cotización aceptada. Central asignará un motoquero a la brevedad.'
              : 'Cotización rechazada y carrera cancelada.',
        });
      }
      await fetchFilteredRides({ targetPage: page });
    } catch (err: unknown) {
      setQuoteActionMsg({
        type: 'error',
        text: (err as Error)?.message || 'Error de conexión al responder la cotización.',
      });
    } finally {
      setRespondingRideId(null);
    }
  };

  const fetchFilteredRides = async (overrides?: {
    targetPage?: number;
    targetStatus?: 'all' | 'active' | 'completed' | 'cancelled';
    targetPeriod?: RideHistoryPeriod;
    targetSearch?: string;
    targetDay?: string;
    targetMonth?: string;
    targetYear?: number;
    targetSemester?: 1 | 2;
    targetFrom?: string;
    targetTo?: string;
  }) => {
    const p = overrides?.targetPage ?? page;
    const st = overrides?.targetStatus ?? statusFilter;
    const per = overrides?.targetPeriod ?? period;
    const q = overrides?.targetSearch ?? searchTerm;
    const d = overrides?.targetDay ?? dayValue;
    const m = overrides?.targetMonth ?? monthValue;
    const y = overrides?.targetYear ?? yearValue;
    const sem = overrides?.targetSemester ?? semesterValue;
    const f = overrides?.targetFrom ?? rangeFrom;
    const t = overrides?.targetTo ?? rangeTo;

    setIsRefreshing(true);
    setErrorMsg(null);
    try {
      const params = new URLSearchParams();
      params.set('page', String(p));
      params.set('pageSize', String(initialPageSize));
      params.set('status', st);
      params.set('period', per);
      if (q.trim()) params.set('q', q.trim());
      if (per === 'day') params.set('date', d);
      if (per === 'month') params.set('month', m);
      if (per === 'year') params.set('year', String(y));
      if (per === 'semester') {
        params.set('year', String(y));
        params.set('semester', String(sem));
      }
      if (per === 'range') {
        params.set('from', f);
        params.set('to', t);
      }

      const res = await fetch(`/api/company/rides?${params.toString()}`);
      const data = await res.json();
      if (!res.ok || !data.success) {
        setErrorMsg(data.error || 'No se pudo consultar el historial de carreras.');
        return;
      }

      setRides(Array.isArray(data.rides) ? data.rides : []);
      if (data.pagination) {
        setPage(data.pagination.page);
        setTotalCount(data.pagination.totalCount);
        if (typeof data.pagination.unfilteredTotalCount === 'number') {
          setOverallTotalCount(data.pagination.unfilteredTotalCount);
        } else if (st === 'all' && per === 'all' && q.trim() === '') {
          setOverallTotalCount(data.pagination.totalCount);
        }
        setTotalPages(data.pagination.totalPages);
      }
    } catch (e) {
      console.error('Error refreshing rides:', e);
      setErrorMsg('Error de conexión al consultar carreras.');
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleStatusChange = (nextStatus: 'all' | 'active' | 'completed' | 'cancelled') => {
    setStatusFilter(nextStatus);
    setPage(1);
    fetchFilteredRides({ targetPage: 1, targetStatus: nextStatus });
  };

  const handlePeriodChange = (nextPeriod: RideHistoryPeriod) => {
    setPeriod(nextPeriod);
    setPage(1);
    fetchFilteredRides({ targetPage: 1, targetPeriod: nextPeriod });
  };

  const handleResetFilters = () => {
    setSearchTerm('');
    setStatusFilter('all');
    setPeriod('all');
    setPage(1);
    fetchFilteredRides({
      targetPage: 1,
      targetStatus: 'all',
      targetPeriod: 'all',
      targetSearch: '',
    });
  };

  const getStatusBadge = (status: RideStatus) => {
    switch (status) {
      case 'pending':
        return (
          <span className="px-2.5 py-1 rounded-full bg-amber-400/10 border border-amber-400/30 text-amber-400 text-[10px] font-bold uppercase flex items-center gap-1.5">
            <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse"></span>
            Pendiente
          </span>
        );
      case 'assigned':
        return (
          <span className="px-2.5 py-1 rounded-full bg-sky-400/10 border border-sky-400/30 text-sky-400 text-[10px] font-bold uppercase flex items-center gap-1.5">
            <Bike className="w-3 h-3" />
            Asignado
          </span>
        );
      case 'ontheway':
        return (
          <span className="px-2.5 py-1 rounded-full bg-indigo-400/10 border border-indigo-400/30 text-indigo-400 text-[10px] font-bold uppercase flex items-center gap-1.5">
            <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-ping"></span>
            En Camino
          </span>
        );
      case 'completed':
        return (
          <span className="px-2.5 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 text-[10px] font-bold uppercase flex items-center gap-1.5">
            <CheckCircle2 className="w-3 h-3" />
            Completado
          </span>
        );
      case 'cancelled':
        return (
          <span className="px-2.5 py-1 rounded-full bg-rose-500/10 border border-rose-500/30 text-rose-400 text-[10px] font-bold uppercase flex items-center gap-1.5">
            <AlertCircle className="w-3 h-3" />
            Cancelado
          </span>
        );
      default:
        return (
          <span className="px-2.5 py-1 rounded-full bg-slate-800 text-slate-300 text-[10px] font-semibold">
            {status}
          </span>
        );
    }
  };

  const formatDate = (isoString?: string) => {
    if (!isoString) return '-';
    try {
      const d = new Date(isoString);
      return d.toLocaleString('es-BO', {
        timeZone: 'America/La_Paz',
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return isoString;
    }
  };

  return (
    <div className="space-y-5">
      {/* Search, Status and Temporal Filters Bar */}
      <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          {/* Search Input */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setPage(1);
              fetchFilteredRides({ targetPage: 1 });
            }}
            className="relative flex-1 flex items-center gap-2"
          >
            <div className="relative flex-1">
              <label htmlFor="rides-search-input" className="sr-only">
                Buscar carreras
              </label>
              <input
                id="rides-search-input"
                name="search"
                type="text"
                placeholder="Buscar por código, solicitante o dirección..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full bg-[#0F172A] border border-[#334155] rounded-xl pl-9 pr-4 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-[#FDDE12] transition-colors"
              />
              <Search className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
            </div>
            <button
              type="submit"
              disabled={isRefreshing}
              className="px-3 py-2 bg-[#0F172A] border border-[#334155] hover:border-[#FDDE12]/60 rounded-xl text-xs font-semibold text-slate-200 hover:text-white transition-colors"
            >
              Buscar
            </button>
          </form>

          {/* Status Filter Tabs */}
          <div className="flex items-center gap-1.5 bg-[#0F172A] p-1 rounded-xl border border-[#334155] overflow-x-auto">
            <button
              type="button"
              onClick={() => handleStatusChange('all')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors flex-shrink-0 ${
                statusFilter === 'all'
                  ? 'bg-[#1E293B] text-[#FDDE12] shadow'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Todas ({overallTotalCount})
            </button>
            <button
              type="button"
              onClick={() => handleStatusChange('active')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors flex-shrink-0 ${
                statusFilter === 'active'
                  ? 'bg-[#1E293B] text-sky-400 shadow'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              En Curso
            </button>
            <button
              type="button"
              onClick={() => handleStatusChange('completed')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors flex-shrink-0 ${
                statusFilter === 'completed'
                  ? 'bg-[#1E293B] text-emerald-400 shadow'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Completadas
            </button>
            <button
              type="button"
              onClick={() => handleStatusChange('cancelled')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors flex-shrink-0 ${
                statusFilter === 'cancelled'
                  ? 'bg-[#1E293B] text-rose-400 shadow'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Canceladas
            </button>
          </div>

          {/* Refresh Button */}
          <button
            type="button"
            onClick={() => fetchFilteredRides()}
            disabled={isRefreshing}
            aria-label="Actualizar listado"
            className="p-2 bg-[#0F172A] border border-[#334155] hover:border-slate-500 rounded-xl text-slate-400 hover:text-white transition-colors flex-shrink-0"
            title="Actualizar listado"
          >
            <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin text-[#FDDE12]' : ''}`} />
          </button>
        </div>

        {/* Temporal Filters (America/La_Paz) */}
        <div className="flex flex-wrap items-end gap-2.5 pt-2 border-t border-[#334155]/60">
          <div className="space-y-1">
            <label htmlFor="rides-period-select" className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 block">
              Período (Hora Bolivia)
            </label>
            <select
              id="rides-period-select"
              name="period"
              value={period}
              onChange={(e) => handlePeriodChange(e.target.value as RideHistoryPeriod)}
              className="bg-[#0F172A] border border-[#334155] rounded-xl px-3 py-1.5 text-xs text-white focus:outline-none focus:border-[#FDDE12]"
            >
              <option value="all">Todo el historial</option>
              <option value="current_month">Mes actual</option>
              <option value="day">Día específico</option>
              <option value="month">Mes específico</option>
              <option value="semester">Semestre</option>
              <option value="year">Año</option>
              <option value="range">Rango de fechas</option>
            </select>
          </div>

          {period === 'day' && (
            <div className="space-y-1">
              <label htmlFor="rides-day-input" className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 block">
                Día
              </label>
              <input
                id="rides-day-input"
                name="date"
                type="date"
                value={dayValue}
                onChange={(e) => {
                  const val = e.target.value;
                  setDayValue(val);
                  setPage(1);
                  if (val) fetchFilteredRides({ targetPage: 1, targetDay: val });
                }}
                className="bg-[#0F172A] border border-[#334155] rounded-xl px-3 py-1.5 text-xs text-white focus:outline-none focus:border-[#FDDE12]"
              />
            </div>
          )}

          {period === 'month' && (
            <div className="space-y-1">
              <label htmlFor="rides-month-input" className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 block">
                Mes
              </label>
              <input
                id="rides-month-input"
                name="month"
                type="month"
                value={monthValue}
                onChange={(e) => {
                  const val = e.target.value;
                  setMonthValue(val);
                  setPage(1);
                  if (val) fetchFilteredRides({ targetPage: 1, targetMonth: val });
                }}
                className="bg-[#0F172A] border border-[#334155] rounded-xl px-3 py-1.5 text-xs text-white focus:outline-none focus:border-[#FDDE12]"
              />
            </div>
          )}

          {(period === 'year' || period === 'semester') && (
            <div className="space-y-1">
              <label htmlFor="rides-year-input" className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 block">
                Año
              </label>
              <input
                id="rides-year-input"
                name="year"
                type="number"
                min={2020}
                max={2100}
                value={yearValue}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setYearValue(val);
                  setPage(1);
                  if (val >= 2000 && val <= 2100) {
                    fetchFilteredRides({ targetPage: 1, targetYear: val });
                  }
                }}
                className="w-24 bg-[#0F172A] border border-[#334155] rounded-xl px-3 py-1.5 text-xs text-white focus:outline-none focus:border-[#FDDE12]"
              />
            </div>
          )}

          {period === 'semester' && (
            <div className="space-y-1">
              <label htmlFor="rides-semester-select" className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 block">
                Semestre
              </label>
              <select
                id="rides-semester-select"
                name="semester"
                value={semesterValue}
                onChange={(e) => {
                  const val = Number(e.target.value) as 1 | 2;
                  setSemesterValue(val);
                  setPage(1);
                  fetchFilteredRides({ targetPage: 1, targetSemester: val });
                }}
                className="bg-[#0F172A] border border-[#334155] rounded-xl px-3 py-1.5 text-xs text-white focus:outline-none focus:border-[#FDDE12]"
              >
                <option value={1}>1er Semestre (Ene–Jun)</option>
                <option value={2}>2do Semestre (Jul–Dic)</option>
              </select>
            </div>
          )}

          {period === 'range' && (
            <>
              <div className="space-y-1">
                <label htmlFor="rides-from-input" className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 block">
                  Desde
                </label>
                <input
                  id="rides-from-input"
                  name="from"
                  type="date"
                  value={rangeFrom}
                  onChange={(e) => setRangeFrom(e.target.value)}
                  className="bg-[#0F172A] border border-[#334155] rounded-xl px-3 py-1.5 text-xs text-white focus:outline-none focus:border-[#FDDE12]"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="rides-to-input" className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 block">
                  Hasta
                </label>
                <input
                  id="rides-to-input"
                  name="to"
                  type="date"
                  value={rangeTo}
                  onChange={(e) => setRangeTo(e.target.value)}
                  className="bg-[#0F172A] border border-[#334155] rounded-xl px-3 py-1.5 text-xs text-white focus:outline-none focus:border-[#FDDE12]"
                />
              </div>
              <button
                type="button"
                onClick={() => {
                  setPage(1);
                  fetchFilteredRides({ targetPage: 1 });
                }}
                disabled={isRefreshing}
                className="px-3 py-1.5 bg-[#FDDE12] text-[#0F172A] font-bold rounded-xl text-xs hover:bg-[#e2c60e] transition-colors"
              >
                Aplicar rango
              </button>
            </>
          )}

          {(period !== 'all' || statusFilter !== 'all' || searchTerm.trim() !== '') && (
            <button
              type="button"
              onClick={handleResetFilters}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-medium transition-colors"
            >
              <FilterX className="w-3.5 h-3.5" />
              <span>Limpiar</span>
            </button>
          )}
        </div>

        {errorMsg && (
          <div role="alert" className="p-3 bg-rose-950/50 border border-rose-500/40 rounded-xl text-xs text-rose-200 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-400 flex-shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {quoteActionMsg && (
          <div
            role="status"
            className={`p-3 rounded-xl text-xs flex items-center gap-2 border ${
              quoteActionMsg.type === 'success'
                ? 'bg-emerald-950/50 border-emerald-500/40 text-emerald-200'
                : 'bg-rose-950/50 border-rose-500/40 text-rose-200'
            }`}
          >
            <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
            <span>{quoteActionMsg.text}</span>
          </div>
        )}
      </div>

      {/* Rides Table / List */}
      {rides.length === 0 ? (
        <div className="bg-[#1E293B] border border-[#334155] rounded-3xl p-10 text-center space-y-4">
          <div className="w-14 h-14 rounded-2xl bg-[#0F172A] border border-[#334155] text-slate-400 flex items-center justify-center mx-auto">
            <Bike className="w-7 h-7" />
          </div>
          <div className="max-w-md mx-auto space-y-1">
            <h4 className="text-base font-bold text-white font-heading">
              {searchTerm || statusFilter !== 'all' || period !== 'all'
                ? 'No se encontraron carreras con los filtros seleccionados'
                : 'Aún no tienes solicitudes de carrera registradas'}
            </h4>
            <p className="text-xs text-slate-400 leading-relaxed">
              {searchTerm || statusFilter !== 'all' || period !== 'all'
                ? 'Intenta restablecer los filtros de búsqueda o período.'
                : 'Puedes solicitar tu primer despacho express de inmediato utilizando el botón inferior.'}
            </p>
          </div>

          <div className="pt-2">
            <Link
              href="/company/rides/new"
              className="inline-flex items-center gap-2 text-xs font-bold bg-[#FDDE12] text-[#0F172A] px-5 py-2.5 rounded-xl hover:bg-[#e2c60e] transition-all shadow-md shadow-[#FDDE12]/10"
            >
              <PlusCircle className="w-4 h-4" />
              <span>Solicitar Carrera Ahora</span>
            </Link>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {rides.map((ride) => (
            <div
              key={ride.id}
              className="bg-[#1E293B] hover:bg-[#1E293B]/90 border border-[#334155] hover:border-[#FDDE12]/40 rounded-2xl p-4 sm:p-5 transition-all shadow-lg space-y-3 group"
            >
              {/* Header row: Code, Date, Status */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#334155]/60 pb-3">
                <div className="flex items-center gap-3">
                  <span className="font-mono font-bold text-sm text-[#FDDE12]">
                    {ride.ride_code}
                  </span>
                  <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                    <Calendar className="w-3.5 h-3.5 text-slate-500" />
                    <span>{formatDate(ride.created_at)}</span>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {getStatusBadge(ride.status)}
                  <Link
                    href={`/company/rides/${ride.id}/ticket`}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#0F172A] border border-[#334155] hover:border-[#FDDE12]/70 text-[11px] font-semibold text-slate-200 hover:text-[#FDDE12] transition-colors"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>Ver ticket</span>
                  </Link>
                </div>
              </div>

              {/* Body grid: Addresses, Person, Driver, Payment */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                {/* Addresses */}
                <div className="md:col-span-2 space-y-2">
                  <div className="flex items-start gap-2.5">
                    <MapPin className="w-3.5 h-3.5 text-emerald-400 flex-shrink-0 mt-0.5" />
                    <div className="space-y-0.5 min-w-0">
                      <span className="text-[10px] uppercase font-semibold text-slate-400 block">Origen:</span>
                      <p className="text-slate-200 font-medium truncate">{ride.pickup_address}</p>
                    </div>
                  </div>

                  <div className="flex items-start gap-2.5">
                    <MapPin className="w-3.5 h-3.5 text-rose-400 flex-shrink-0 mt-0.5" />
                    <div className="space-y-0.5 min-w-0">
                      <span className="text-[10px] uppercase font-semibold text-slate-400 block">Destino:</span>
                      <p className="text-slate-200 font-medium truncate">{ride.destination_address}</p>
                    </div>
                  </div>

                  {ride.cargo_description && (
                    <div className="text-[11px] text-slate-300 pl-6 bg-[#0F172A]/50 p-2 rounded-lg border border-[#334155]/40">
                      <span className="text-slate-400 font-medium">Carga:</span> {ride.cargo_description}
                    </div>
                  )}
                </div>

                {/* Dispatch & Driver details */}
                <div className="space-y-2 bg-[#0F172A]/40 p-3 rounded-xl border border-[#334155]/50 flex flex-col justify-between">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-slate-400">Solicitante:</span>
                      <span className="font-semibold text-white truncate max-w-[140px]">
                        {ride.requester_person}
                      </span>
                    </div>

                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-slate-400">Motoquero:</span>
                      {ride.driver ? (
                        <span className="font-semibold text-white flex items-center gap-1 truncate max-w-[140px]">
                          <span className="text-[#FDDE12] font-mono">Móvil #{ride.driver.movil_number}</span>
                          <span className="text-slate-300 text-[10px]">({ride.driver.profile?.full_name || 'Chofer'})</span>
                        </span>
                      ) : (
                        <span className="text-amber-400/90 italic text-[10px]">Por asignar en Central</span>
                      )}
                    </div>

                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-slate-400">Medio de Pago:</span>
                      <span className="font-semibold text-[#FDDE12]">{ride.payment_method || 'Efectivo'}</span>
                    </div>
                  </div>

                  <div className="border-t border-[#334155]/60 pt-2 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] text-slate-400">Total Tarifa:</span>
                      {(ride.effective_fare_status || ride.fare_status) === 'pending_confirmation' ? (
                        <span className="text-xs font-bold text-amber-400 font-mono">
                          Por cotizar
                        </span>
                      ) : (ride.effective_fare_status || ride.fare_status) === 'quoted' && ride.active_quote ? (
                        <span className="text-sm font-bold font-mono text-[#FDDE12]">
                          Cotizada: Bs. {Number(ride.active_quote.proposed_fare).toFixed(2)}
                        </span>
                      ) : (ride.effective_fare_status || ride.fare_status) === 'expired' ? (
                        <span className="text-xs font-bold text-rose-400 font-mono">
                          Cotización vencida
                        </span>
                      ) : (ride.effective_fare_status || ride.fare_status) === 'rejected' ? (
                        <span className="text-xs font-bold text-rose-400 font-mono">
                          Cotización rechazada
                        </span>
                      ) : (
                        <span className="text-sm font-bold font-mono text-[#FDDE12]">
                          Bs. {Number(ride.total_fare).toFixed(2)}
                        </span>
                      )}
                    </div>

                    {(ride.effective_fare_status || ride.fare_status) === 'quoted' && ride.active_quote && (
                      <div className="p-2 rounded-xl bg-amber-500/10 border border-amber-400/40 space-y-2">
                        <p className="text-[11px] text-amber-200">
                          Central cotizó <strong>Bs. {Number(ride.active_quote.proposed_fare).toFixed(2)}</strong>. Acepta o rechaza para continuar:
                        </p>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={respondingRideId === ride.id}
                            onClick={() => handleQuoteResponse(ride.id, ride.active_quote!.id, 'ACCEPT')}
                            className="flex-1 py-1.5 px-2.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-bold text-[11px]"
                          >
                            {respondingRideId === ride.id ? 'Procesando...' : 'Aceptar Tarifa'}
                          </button>
                          <button
                            type="button"
                            disabled={respondingRideId === ride.id}
                            onClick={() => handleQuoteResponse(ride.id, ride.active_quote!.id, 'REJECT')}
                            className="py-1.5 px-2.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 disabled:opacity-50 text-rose-200 font-bold text-[11px]"
                          >
                            Rechazar
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          ))}

          {/* Pagination Controls */}
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2 bg-[#1E293B] border border-[#334155] rounded-2xl px-4 py-3 text-xs text-slate-300">
            <span>
              Mostrando página <strong>{page}</strong> de <strong>{totalPages}</strong> ({totalCount} carreras)
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={isRefreshing || page <= 1}
                onClick={() => {
                  const prev = Math.max(1, page - 1);
                  setPage(prev);
                  fetchFilteredRides({ targetPage: prev });
                }}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-[#0F172A] border border-[#334155] disabled:opacity-40 hover:border-[#FDDE12]/60 transition-colors"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>Anterior</span>
              </button>
              <button
                type="button"
                disabled={isRefreshing || page >= totalPages}
                onClick={() => {
                  const next = Math.min(totalPages, page + 1);
                  setPage(next);
                  fetchFilteredRides({ targetPage: next });
                }}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-[#0F172A] border border-[#334155] disabled:opacity-40 hover:border-[#FDDE12]/60 transition-colors"
              >
                <span>Siguiente</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
