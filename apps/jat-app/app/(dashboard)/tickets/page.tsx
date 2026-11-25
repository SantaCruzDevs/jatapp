'use client';

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import Topbar from '@/components/layout/Topbar';
import {
  getDigitalTickets,
  DigitalTicket,
  formatPaymentMethodLabel,
  TicketCompanyOption,
  matchesCompanyOption,
  matchesTicketCompanyFilter,
  matchesTicketDriverFilter,
} from '@/lib/services/tickets';
import { getCurrentUserProfileClient } from '@/lib/services/auth';
import {
  getDriverByProfileId,
  getDrivers,
  DriverWithProfile,
  matchesDriverQuery,
  normalizeDriverSearchText,
} from '@/lib/services/drivers';
import { createClient } from '@/lib/supabase/client';
import { PaymentMethod, RideStatus } from '@/types/database.types';
import { 
  FileText, 
  Search, 
  Printer, 
  QrCode, 
  ExternalLink, 
  CheckCircle2, 
  Ban, 
  Clock, 
  Bike, 
  Building2, 
  DollarSign, 
  Loader2, 
  AlertCircle, 
  X,
  Filter
} from 'lucide-react';
import DateRangePicker from '@/components/ui/DateRangePicker';
import Link from 'next/link';

/**
 * Calcula distancia de edición entre dos cadenas normalizadas para sugerencias
 * aproximadas en el desplegable (ej. "Fama" -> "Farmacorp") sin alterar el filtrado exacto.
 */
function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[] = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j];
      if (a[i - 1] === b[j - 1]) {
        dp[j] = prev;
      } else {
        dp[j] = 1 + Math.min(prev, dp[j], dp[j - 1]);
      }
      prev = temp;
    }
  }
  return dp[n];
}

function isApproximateCompanyMatch(company: TicketCompanyOption, query: string): boolean {
  const cleanQuery = normalizeDriverSearchText(query);
  if (cleanQuery.length < 3) return false;
  const maxDist = cleanQuery.length <= 4 ? 1 : 2;

  const candidates = [
    normalizeDriverSearchText(company.trade_name || ''),
    normalizeDriverSearchText(company.business_name || ''),
  ].filter(Boolean);

  for (const cand of candidates) {
    const words = cand.split(/\s+/).filter((w) => w.length >= 3);
    for (const word of words) {
      const prefixLen = Math.min(word.length, cleanQuery.length + 1);
      const prefix = word.slice(0, prefixLen);
      if (editDistance(cleanQuery, prefix) <= maxDist) return true;
      const sameLenPrefix = word.slice(0, Math.min(word.length, cleanQuery.length));
      if (editDistance(cleanQuery, sameLenPrefix) <= maxDist) return true;
    }
  }
  return false;
}

export default function TicketsPage() {
  const [tickets, setTickets] = useState<DigitalTicket[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [paymentFilter, setPaymentFilter] = useState<string>('all');
  const [settlementFilter, setSettlementFilter] = useState<string>('all');
  const [dateRangeFilter, setDateRangeFilter] = useState<string>('all');
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');

  // Smart filters: Empresa / Cliente & Motoquero
  const [companyQuery, setCompanyQuery] = useState<string>('');
  const [selectedCompanyId, setSelectedCompanyId] = useState<string | null>(null);
  const [isCompanyDropdownOpen, setIsCompanyDropdownOpen] = useState<boolean>(false);
  const [companyOptions, setCompanyOptions] = useState<TicketCompanyOption[]>([]);
  const companyContainerRef = useRef<HTMLDivElement>(null);

  const [driverQuery, setDriverQuery] = useState<string>('');
  const [selectedDriverId, setSelectedDriverId] = useState<string | null>(null);
  const [isDriverDropdownOpen, setIsDriverDropdownOpen] = useState<boolean>(false);
  const [driverOptions, setDriverOptions] = useState<DriverWithProfile[]>([]);
  const driverContainerRef = useRef<HTMLDivElement>(null);

  const [userRole, setUserRole] = useState<string | null>(null);
  const [driverId, setDriverId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Close dropdowns on outside click / touch
  useEffect(() => {
    const handleClickOutside = (e: PointerEvent) => {
      if (companyContainerRef.current && !companyContainerRef.current.contains(e.target as Node)) {
        setIsCompanyDropdownOpen(false);
      }
      if (driverContainerRef.current && !driverContainerRef.current.contains(e.target as Node)) {
        setIsDriverDropdownOpen(false);
      }
    };
    document.addEventListener('pointerdown', handleClickOutside);
    return () => document.removeEventListener('pointerdown', handleClickOutside);
  }, []);

  // Load company & driver catalog options only for non-DRIVER roles (respects RLS, zero N+1)
  useEffect(() => {
    if (!userRole || userRole === 'DRIVER') return;
    let active = true;
    const loadCatalogOptions = async () => {
      try {
        const supabase = createClient();
        const [compRes, drvRes] = await Promise.all([
          supabase.from('companies').select('id, business_name, trade_name').order('business_name', { ascending: true }),
          getDrivers(undefined, true),
        ]);
        if (!active) return;
        if (compRes.data) {
          setCompanyOptions(compRes.data as TicketCompanyOption[]);
        }
        if (drvRes.data) {
          setDriverOptions(drvRes.data);
        }
      } catch (err) {
        console.error('Error loading filter options:', err);
      }
    };
    loadCatalogOptions();
    return () => { active = false; };
  }, [userRole]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      // 1. Detect active user role and driver profile if DRIVER
      const profile = await getCurrentUserProfileClient();
      let drvId: string | undefined = undefined;
      let resolvedIsDriver = false;

      if (profile) {
        setUserRole(profile.role);
        if (profile.role === 'DRIVER') {
          resolvedIsDriver = true;
          const { driver: drv } = await getDriverByProfileId(profile.id);
          if (drv) {
            drvId = drv.id;
            setDriverId(drv.id);
          } else {
            // DRIVER sin registro en public.drivers: no exponer carreras
            setTickets([]);
            setLoading(false);
            return;
          }
        }
      } else {
        setTickets([]);
        setLoading(false);
        return;
      }

      const pMethod = paymentFilter !== 'all' ? (paymentFilter as PaymentMethod) : undefined;
      // DRIVER siempre ve únicamente carreras completadas, independientemente de statusFilter
      const st: RideStatus | undefined = resolvedIsDriver
        ? 'completed'
        : statusFilter !== 'all'
          ? (statusFilter as RideStatus)
          : undefined;
      const sFilter = settlementFilter !== 'all' ? (settlementFilter as 'pending_settlement' | 'settled') : undefined;

      const { data, error } = await getDigitalTickets({
        search: search,
        paymentMethod: pMethod,
        status: st,
        driverId: drvId,
        dateRange: dateRangeFilter,
        startDate: startDate || undefined,
        endDate: endDate || undefined,
        settlementFilter: sFilter,
      });

      if (error) setErrorMsg(error.message);
      else setTickets(data || []);
    } catch (err: unknown) {
      const error = err as Error;
      setErrorMsg(error.message || 'Error al cargar comprobantes digitales');
    } finally {
      setLoading(false);
    }
  }, [search, statusFilter, paymentFilter, settlementFilter, dateRangeFilter, startDate, endDate]);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (active) void loadData();
    });
    return () => {
      active = false;
    };
  }, [loadData]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    loadData();
  };

  const isDriver = userRole === 'DRIVER';
  const showStaffFilters = userRole !== null && userRole !== 'DRIVER';

  // Para DRIVER, derivar opciones de empresa únicamente desde sus propios tickets cargados;
  // para staff, combinar catálogo global con empresas presentes en tickets.
  const effectiveCompanyOptions = useMemo<TicketCompanyOption[]>(() => {
    const map = new Map<string, TicketCompanyOption>();

    if (!isDriver) {
      for (const comp of companyOptions) {
        map.set(comp.id, comp);
      }
    }

    for (const t of tickets) {
      const name = (t.company_trade_name || t.company_business_name || t.requester_company || '').trim();
      if (!name) continue;
      const key = t.company_id || `name:${normalizeDriverSearchText(name)}`;
      if (!map.has(key)) {
        map.set(key, {
          id: t.company_id || '',
          trade_name: t.company_trade_name || t.requester_company || null,
          business_name: t.company_business_name || t.requester_company || name,
        });
      }
    }

    return Array.from(map.values()).sort((a, b) =>
      (a.trade_name || a.business_name).localeCompare(b.trade_name || b.business_name, 'es')
    );
  }, [companyOptions, tickets, isDriver]);

  // Filtered options for smart dropdowns
  const filteredCompanyOptions = useMemo(() => {
    if (!companyQuery.trim() || selectedCompanyId) return effectiveCompanyOptions;
    return effectiveCompanyOptions.filter((c) => matchesCompanyOption(c, companyQuery));
  }, [effectiveCompanyOptions, companyQuery, selectedCompanyId]);

  const approximateCompanySuggestions = useMemo(() => {
    if (!companyQuery.trim() || selectedCompanyId || filteredCompanyOptions.length > 0) return [];
    return effectiveCompanyOptions.filter((c) => isApproximateCompanyMatch(c, companyQuery));
  }, [effectiveCompanyOptions, companyQuery, selectedCompanyId, filteredCompanyOptions.length]);

  const filteredDriverOptions = useMemo(() => {
    if (!driverQuery.trim() || selectedDriverId) return driverOptions;
    return driverOptions.filter((d) => matchesDriverQuery(d, driverQuery));
  }, [driverOptions, driverQuery, selectedDriverId]);

  // Combined filtering of tickets
  const filteredTickets = useMemo(() => {
    return tickets.filter((t) => {
      if (isDriver && t.status !== 'completed') return false;
      if (!matchesTicketCompanyFilter(t, companyQuery, selectedCompanyId)) return false;
      if (showStaffFilters && !matchesTicketDriverFilter(t, driverQuery, selectedDriverId)) return false;
      return true;
    });
  }, [tickets, companyQuery, selectedCompanyId, driverQuery, selectedDriverId, isDriver, showStaffFilters]);

  const hasExtraFilters =
    Boolean(companyQuery.trim()) ||
    Boolean(selectedCompanyId) ||
    (showStaffFilters && (Boolean(driverQuery.trim()) || Boolean(selectedDriverId))) ||
    Boolean(search.trim()) ||
    (showStaffFilters && statusFilter !== 'all') ||
    paymentFilter !== 'all' ||
    settlementFilter !== 'all' ||
    dateRangeFilter !== 'all';

  const handleClearExtraFilters = () => {
    setCompanyQuery('');
    setSelectedCompanyId(null);
    setDriverQuery('');
    setSelectedDriverId(null);
    setSearch('');
    setStatusFilter('all');
    setPaymentFilter('all');
    setSettlementFilter('all');
    setDateRangeFilter('all');
    setStartDate('');
    setEndDate('');
  };

  const getStatusBadge = (status: RideStatus) => {
    if (status === 'completed') {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 font-bold rounded-md text-[10px] uppercase">
          <CheckCircle2 className="w-3 h-3" />
          COMPLETADA
        </span>
      );
    }
    if (status === 'cancelled') {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 bg-rose-500/10 border border-rose-500/30 text-rose-400 font-bold rounded-md text-[10px] uppercase">
          <Ban className="w-3 h-3" />
          CANCELADA
        </span>
      );
    }
    if (status === 'ontheway') {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 bg-purple-500/10 border border-purple-500/30 text-purple-400 font-bold rounded-md text-[10px] uppercase">
          <Bike className="w-3 h-3" />
          EN CAMINO
        </span>
      );
    }
    if (status === 'assigned') {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 bg-sky-500/10 border border-sky-500/30 text-sky-400 font-bold rounded-md text-[10px] uppercase">
          <Bike className="w-3 h-3" />
          ASIGNADO
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 bg-amber-500/10 border border-amber-500/30 text-amber-400 font-bold rounded-md text-[10px] uppercase">
        <Clock className="w-3 h-3" />
        PENDIENTE
      </span>
    );
  };

  const getSettlementBadge = (status: 'COBRADO' | 'PENDIENTE DE LIQUIDACIÓN' | 'LIQUIDADO' | 'CANCELADO') => {
    if (status === 'PENDIENTE DE LIQUIDACIÓN') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-amber-500/10 border border-amber-500/30 text-amber-400 font-bold rounded-md text-[10px] uppercase">
          <Clock className="w-3 h-3" />
          PENDIENTE LIQUIDACIÓN
        </span>
      );
    }
    if (status === 'LIQUIDADO') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-sky-500/10 border border-sky-500/30 text-sky-400 font-bold rounded-md text-[10px] uppercase">
          <CheckCircle2 className="w-3 h-3" />
          LIQUIDADO
        </span>
      );
    }
    if (status === 'CANCELADO') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-slate-500/10 border border-slate-500/30 text-slate-400 font-bold rounded-md text-[10px] uppercase">
          <Ban className="w-3 h-3" />
          N/A (CANCELADO)
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 font-bold rounded-md text-[10px] uppercase">
        <CheckCircle2 className="w-3 h-3" />
        COBRADO
      </span>
    );
  };

  return (
    <div className="flex-1 flex flex-col min-h-screen bg-[#0F172A]">
      <Topbar
        title={isDriver ? "HISTORIAL DE CARRERAS" : "Catálogo Universal de Tickets Digitales"}
        subtitle={isDriver ? "Historial completo de mis carreras completadas y comprobantes de servicio" : "Emisión, visualización, impresión y verificación de comprobantes digitales de servicio MotoJAT"}
      />

      <main className="p-3 sm:p-6 lg:p-8 space-y-4 sm:space-y-6 flex-1 max-w-7xl mx-auto w-full">
        {/* Feedback Banner */}
        {errorMsg && (
          <div className="p-4 bg-rose-500/10 border border-rose-500/30 rounded-xl text-rose-400 text-sm flex items-center justify-between animate-fadeIn">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-5 h-5 flex-shrink-0" />
              <span>{errorMsg}</span>
            </div>
            <button onClick={() => setErrorMsg(null)} className="text-slate-400 hover:text-white">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Toolbar & Filters Bar */}
        <div className="flex flex-col gap-4 bg-[#1E293B] p-4 sm:p-5 rounded-2xl border border-[#334155] shadow-lg">
          {/* Header Row: Title, Counter & Clear Filters */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-[#334155]">
            <div className="flex items-center gap-3">
              <div className="p-3 bg-[#FDDE12]/10 border border-[#FDDE12]/30 text-[#FDDE12] rounded-xl flex-shrink-0">
                <FileText className="w-6 h-6" />
              </div>
              <div>
                <h2 className="text-lg font-bold text-white font-heading">
                  {isDriver ? "Historial de Carreras" : "Directorio de Comprobantes"} ({filteredTickets.length})
                </h2>
                <p className="text-xs text-slate-400">
                  {isDriver ? "Carreras completadas, comprobantes y estado de liquidación de tickets" : "1 Carrera = 1 Comprobante Digital (Efectivo, QR o Vale Corporativo)"}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-3 flex-wrap">
              {!loading && (
                <span className="text-xs text-slate-400">
                  Mostrando <strong className="text-white font-semibold">{filteredTickets.length}</strong> de <strong className="text-white font-semibold">{tickets.length}</strong> comprobantes
                </span>
              )}
              {hasExtraFilters && (
                <button
                  type="button"
                  onClick={handleClearExtraFilters}
                  className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold rounded-xl transition-colors flex items-center gap-1.5 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5 text-slate-400" />
                  <span>Limpiar filtros</span>
                </button>
              )}
            </div>
          </div>

          {/* Search & Select Filters Grid */}
          <form onSubmit={handleSearchSubmit} className="space-y-3">
            {/* Row 1: Smart Search Inputs */}
            <div className={`grid grid-cols-1 gap-3 ${showStaffFilters ? 'md:grid-cols-3' : 'md:grid-cols-2'}`}>
              {/* Search by Code / Solicitante */}
              <div className="relative">
                <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                <input
                  type="text"
                  placeholder="Buscar SJ-..., TC-..., JAT-..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="w-full bg-[#0F172A] border border-[#334155] rounded-xl pl-9 pr-8 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-[#FDDE12]"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    aria-label="Limpiar búsqueda de código"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white p-0.5 rounded cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {/* Filtro Inteligente: Empresa / Cliente */}
              <div ref={companyContainerRef} className="relative">
                <Building2 className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                <input
                  type="text"
                  placeholder="Filtrar por empresa o razón social..."
                  value={companyQuery}
                  autoComplete="off"
                  autoCorrect="off"
                  spellCheck={false}
                  onFocus={() => setIsCompanyDropdownOpen(true)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      setIsCompanyDropdownOpen(false);
                      (e.currentTarget as HTMLInputElement).blur();
                    }
                  }}
                  onChange={(e) => {
                    setCompanyQuery(e.target.value);
                    setSelectedCompanyId(null);
                    setIsCompanyDropdownOpen(true);
                  }}
                  className="w-full bg-[#0F172A] border border-[#334155] rounded-xl pl-9 pr-8 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-[#FDDE12]"
                />
                {(companyQuery || selectedCompanyId) && (
                  <button
                    type="button"
                    onClick={() => {
                      setCompanyQuery('');
                      setSelectedCompanyId(null);
                      setIsCompanyDropdownOpen(false);
                    }}
                    aria-label="Limpiar filtro de empresa"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white p-0.5 rounded cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}

                {isCompanyDropdownOpen && (filteredCompanyOptions.length > 0 || approximateCompanySuggestions.length > 0) && (
                  <div className="absolute z-30 left-0 right-0 mt-1 max-h-56 overflow-y-auto bg-[#0F172A] border border-[#334155] rounded-xl shadow-2xl divide-y divide-[#334155]/60">
                    {filteredCompanyOptions.length > 0 ? (
                      filteredCompanyOptions.slice(0, 20).map((comp, idx) => {
                        const displayTitle = comp.trade_name || comp.business_name;
                        const hasDifferentBusinessName = comp.trade_name && comp.business_name && comp.trade_name !== comp.business_name;
                        return (
                          <button
                            key={comp.id || `${displayTitle}-${idx}`}
                            type="button"
                            onPointerDown={(e) => e.preventDefault()}
                            onClick={() => {
                              setSelectedCompanyId(comp.id || null);
                              setCompanyQuery(displayTitle);
                              setIsCompanyDropdownOpen(false);
                            }}
                            className={`w-full text-left px-3 py-2.5 text-xs hover:bg-[#1E293B] active:bg-[#1E293B] transition-colors flex flex-col gap-0.5 cursor-pointer ${
                              comp.id && selectedCompanyId === comp.id ? 'bg-[#1E293B] text-[#FDDE12]' : 'text-slate-200'
                            }`}
                          >
                            <span className="font-semibold truncate">{displayTitle}</span>
                            {hasDifferentBusinessName && (
                              <span className="text-[10px] text-slate-400 truncate">Razón Social: {comp.business_name}</span>
                            )}
                          </button>
                        );
                      })
                    ) : (
                      <>
                        <div className="px-3 py-1.5 text-[10px] uppercase tracking-wider font-semibold text-amber-400 bg-amber-500/10">
                          ¿Quisiste decir...?
                        </div>
                        {approximateCompanySuggestions.slice(0, 10).map((comp, idx) => {
                          const displayTitle = comp.trade_name || comp.business_name;
                          const hasDifferentBusinessName = comp.trade_name && comp.business_name && comp.trade_name !== comp.business_name;
                          return (
                            <button
                              key={comp.id || `approx-${displayTitle}-${idx}`}
                              type="button"
                              onPointerDown={(e) => e.preventDefault()}
                              onClick={() => {
                                setSelectedCompanyId(comp.id || null);
                                setCompanyQuery(displayTitle);
                                setIsCompanyDropdownOpen(false);
                              }}
                              className="w-full text-left px-3 py-2.5 text-xs hover:bg-[#1E293B] active:bg-[#1E293B] transition-colors flex flex-col gap-0.5 cursor-pointer text-slate-200"
                            >
                              <span className="font-semibold truncate">{displayTitle}</span>
                              {hasDifferentBusinessName && (
                                <span className="text-[10px] text-slate-400 truncate">Razón Social: {comp.business_name}</span>
                              )}
                            </button>
                          );
                        })}
                      </>
                    )}
                  </div>
                )}
              </div>

              {/* Filtro Inteligente: Motoquero (solo staff/admin) */}
              {showStaffFilters && (
                <div ref={driverContainerRef} className="relative">
                  <Bike className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                  <input
                    type="text"
                    placeholder="Filtrar motoquero por nombre o móvil..."
                    value={driverQuery}
                    autoComplete="off"
                    onFocus={() => setIsDriverDropdownOpen(true)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        setIsDriverDropdownOpen(false);
                        (e.currentTarget as HTMLInputElement).blur();
                      }
                    }}
                    onChange={(e) => {
                      setDriverQuery(e.target.value);
                      setSelectedDriverId(null);
                      setIsDriverDropdownOpen(true);
                    }}
                    className="w-full bg-[#0F172A] border border-[#334155] rounded-xl pl-9 pr-8 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-[#FDDE12]"
                  />
                  {(driverQuery || selectedDriverId) && (
                    <button
                      type="button"
                      onClick={() => {
                        setDriverQuery('');
                        setSelectedDriverId(null);
                        setIsDriverDropdownOpen(false);
                      }}
                      aria-label="Limpiar filtro de motoquero"
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white p-0.5 rounded cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}

                  {isDriverDropdownOpen && filteredDriverOptions.length > 0 && (
                    <div className="absolute z-30 left-0 right-0 mt-1 max-h-56 overflow-y-auto bg-[#0F172A] border border-[#334155] rounded-xl shadow-2xl divide-y divide-[#334155]/60">
                      {filteredDriverOptions.slice(0, 20).map((drv) => {
                        const drvName = drv.profile?.full_name || `Motoquero #${drv.movil_number}`;
                        return (
                          <button
                            key={drv.id}
                            type="button"
                            onPointerDown={(e) => e.preventDefault()}
                            onClick={() => {
                              setSelectedDriverId(drv.id);
                              setDriverQuery(`#${drv.movil_number} — ${drvName}`);
                              setIsDriverDropdownOpen(false);
                            }}
                            className={`w-full text-left px-3 py-2.5 text-xs hover:bg-[#1E293B] active:bg-[#1E293B] transition-colors flex items-center justify-between gap-2 cursor-pointer ${
                              selectedDriverId === drv.id ? 'bg-[#1E293B] text-[#FDDE12]' : 'text-slate-200'
                            }`}
                          >
                            <span className="font-semibold truncate">{drvName}</span>
                            <span className="font-mono text-[11px] font-bold text-[#FDDE12] flex-shrink-0">Móvil #{drv.movil_number}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Row 2: Existing Category Selects */}
            <div className={`grid grid-cols-1 sm:grid-cols-2 gap-3 ${showStaffFilters ? 'lg:grid-cols-4' : 'lg:grid-cols-3'}`}>
              <select
                value={dateRangeFilter}
                onChange={(e) => setDateRangeFilter(e.target.value)}
                className="w-full bg-[#0F172A] border border-[#334155] rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-[#FDDE12]"
              >
                <option value="all">Todo el Historial</option>
                <option value="today">Hoy</option>
                <option value="week">Esta semana</option>
                <option value="month">Este mes</option>
                <option value="last_month">Mes anterior</option>
                <option value="last_3_months">Últimos 3 meses</option>
                <option value="custom">Rango Personalizado</option>
              </select>

              <select
                value={paymentFilter}
                onChange={(e) => setPaymentFilter(e.target.value)}
                className="w-full bg-[#0F172A] border border-[#334155] rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-[#FDDE12]"
              >
                <option value="all">Todas las formas de pago</option>
                <option value="Efectivo">Efectivo</option>
                <option value="QR">Pago QR</option>
                <option value="Ticket">Ticket</option>
              </select>

              <select
                value={settlementFilter}
                onChange={(e) => setSettlementFilter(e.target.value)}
                className="w-full bg-[#0F172A] border border-[#334155] rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-[#FDDE12]"
              >
                <option value="all">Todas las liquidaciones</option>
                <option value="pending_settlement">Pendientes de liquidación</option>
                <option value="settled">Liquidados</option>
              </select>

              {showStaffFilters && (
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="w-full bg-[#0F172A] border border-[#334155] rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-[#FDDE12]"
                >
                  <option value="all">Todos los estados</option>
                  <option value="completed">Completadas</option>
                  <option value="ontheway">En camino</option>
                  <option value="assigned">Asignadas</option>
                  <option value="cancelled">Anuladas / Canceladas</option>
                </select>
              )}
            </div>
          </form>

          {/* Custom Date Pickers & Range Selection */}
          {dateRangeFilter === 'custom' && (
            <div className="pt-3 border-t border-[#334155] flex flex-wrap items-center gap-3 text-xs">
              <span className="text-slate-400 flex items-center gap-1 font-semibold">
                Rango de Fechas:
              </span>
              <DateRangePicker
                startDate={startDate}
                endDate={endDate}
                preset={dateRangeFilter}
                showPresets={false}
                onRangeChange={(s, e) => {
                  setStartDate(s);
                  setEndDate(e);
                  setDateRangeFilter('custom');
                }}
              />
              <button
                type="button"
                onClick={loadData}
                className="px-3.5 py-2 bg-[#FDDE12] hover:bg-[#e2c60e] text-[#0F172A] font-bold rounded-xl transition-all active:scale-95"
              >
                Aplicar Filtro
              </button>
            </div>
          )}
        </div>

        {/* Tickets Table */}
        <div className="bg-[#1E293B] rounded-2xl border border-[#334155] overflow-hidden shadow-xl">
          {loading ? (
            <div className="p-12 text-center text-slate-400 flex flex-col items-center gap-3">
              <Loader2 className="w-8 h-8 animate-spin text-[#FDDE12]" />
              <span className="text-xs">Cargando historial de carreras...</span>
            </div>
          ) : filteredTickets.length === 0 ? (
            <div className="p-12 text-center text-slate-400 flex flex-col items-center gap-3">
              <FileText className="w-12 h-12 text-slate-600" />
              <p className="text-sm font-semibold text-slate-300">No se encontraron comprobantes para los criterios seleccionados</p>
              <p className="text-xs text-slate-500 max-w-sm">
                {isDriver
                  ? "No se hallaron carreras propias que coincidan con los filtros seleccionados."
                  : "Ajusta los filtros de búsqueda o limpia los criterios para ver todo el directorio."}
              </p>
              {hasExtraFilters && (
                <button
                  type="button"
                  onClick={handleClearExtraFilters}
                  className="mt-1 px-3.5 py-2 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold rounded-xl transition-colors cursor-pointer"
                >
                  Limpiar filtros
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs min-w-[750px]">
                <thead>
                  <tr className="border-b border-[#334155] bg-[#0F172A]/50 text-slate-400 font-semibold uppercase tracking-wider">
                    <th className="py-3.5 px-4">Comprobante / Carrera</th>
                    <th className="py-3.5 px-4">Solicitante / Empresa</th>
                    {!isDriver && <th className="py-3.5 px-4">Motoquero</th>}
                    <th className="py-3.5 px-4">Fecha & Hora</th>
                    <th className="py-3.5 px-4">Forma de Pago</th>
                    <th className="py-3.5 px-4">Importe Total</th>
                    <th className="py-3.5 px-4">Estado Carrera</th>
                    <th className="py-3.5 px-4">Liquidación</th>
                    <th className="py-3.5 px-4 text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#334155] text-slate-300">
                  {filteredTickets.map((t) => {
                    const publicUrl = `/t/${t.rideCode}?t=${t.publicToken}`;
                    return (
                      <tr key={t.id} className="hover:bg-[#334155]/30 transition-colors">
                        <td className="py-3.5 px-4">
                          <div className="space-y-0.5">
                            <Link
                              href={`/tickets/${t.rideCode}`}
                              className="font-mono font-bold text-sky-400 hover:underline flex items-center gap-1.5"
                            >
                              <FileText className="w-3.5 h-3.5 text-sky-400" />
                              <span>{t.serviceCode || t.ticketCode}</span>
                            </Link>
                            {t.corporateTicketCode && t.corporateTicketCode !== (t.serviceCode || t.ticketCode) && (
                              <div className="text-[10px] text-indigo-300 font-mono font-bold">
                                Ticket: {t.corporateTicketCode}
                              </div>
                            )}
                            <div className="text-[10px] text-slate-500 font-mono">
                              Servicio: {t.rideCode}
                            </div>
                          </div>
                        </td>

                        <td className="py-3.5 px-4">
                          <div>
                            <p className="font-semibold text-white">{t.requester_person}</p>
                            <p className="text-[11px] text-indigo-300">{t.requester_company}</p>
                            {t.company_nit && (
                              <span className="text-[10px] text-slate-500 font-mono">NIT: {t.company_nit}</span>
                            )}
                          </div>
                        </td>

                        {!isDriver && (
                          <td className="py-3.5 px-4">
                            {t.driver_movil ? (
                              <div className="flex items-center gap-1.5 text-emerald-400 font-medium">
                                <Bike className="w-3.5 h-3.5" />
                                <span>Móvil #{t.driver_movil}</span>
                              </div>
                            ) : (
                              <span className="text-amber-400 italic text-[11px]">Sin Asignar</span>
                            )}
                          </td>
                        )}

                        <td className="py-3.5 px-4 text-slate-400 font-mono text-[11px]">
                          <div>
                            {new Date(t.created_at).toLocaleDateString('es-BO', {
                              day: '2-digit',
                              month: 'short',
                              year: 'numeric',
                            })}
                          </div>
                          <div className="text-[10px] text-slate-500">
                            {new Date(t.created_at).toLocaleTimeString('es-BO', {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </div>
                        </td>

                        <td className="py-3.5 px-4">
                          <span className="px-2 py-0.5 bg-slate-800 border border-slate-700 text-slate-200 rounded font-bold text-[11px]">
                            {formatPaymentMethodLabel(t.payment_method)}
                          </span>
                        </td>

                        <td className="py-3.5 px-4 font-mono font-bold text-white text-sm">
                          Bs. {t.total_fare.toFixed(2)}
                        </td>

                        <td className="py-3.5 px-4">{getStatusBadge(t.status)}</td>
                        <td className="py-3.5 px-4">{getSettlementBadge(t.settlement_status)}</td>

                        <td className="py-3.5 px-4 text-right">
                          <div className="flex items-center justify-end gap-1.5">
                            <Link
                              href={`/tickets/${t.rideCode}`}
                              title="Ver e Imprimir Ticket Digital"
                              className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 rounded-lg font-medium text-[11px] flex items-center gap-1 transition-colors"
                            >
                              <Printer className="w-3.5 h-3.5 text-[#FDDE12]" />
                              <span>Ticket</span>
                            </Link>

                            <a
                              href={publicUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              title="Verificación QR Pública Anti-manipulación"
                              className="p-1.5 bg-sky-500/10 hover:bg-sky-500/20 border border-sky-500/30 text-sky-400 rounded-lg transition-colors"
                            >
                              <QrCode className="w-3.5 h-3.5" />
                            </a>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

