'use client';

import React, { useState, useMemo } from 'react';
import Link from 'next/link';
import {
  Bike,
  Search,
  SlidersHorizontal,
  Clock,
  CheckCircle2,
  AlertCircle,
  MapPin,
  User,
  PlusCircle,
  FileText,
  Calendar,
  DollarSign,
  ChevronRight,
  ShieldCheck,
  RefreshCw,
} from 'lucide-react';
import { CorporateRideDetails } from '@/lib/services/corporate-rides';
import { RideStatus } from '@/types/database.types';

interface CompanyRidesListProps {
  initialRides: CorporateRideDetails[];
  companyName: string;
}

export default function CompanyRidesList({ initialRides = [], companyName }: CompanyRidesListProps) {
  const [rides, setRides] = useState<CorporateRideDetails[]>(initialRides);
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'completed' | 'cancelled'>('all');
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      const res = await fetch('/api/company/rides');
      const data = await res.json();
      if (data.success && Array.isArray(data.rides)) {
        setRides(data.rides);
      }
    } catch (e) {
      console.error('Error refreshing rides:', e);
    } finally {
      setIsRefreshing(false);
    }
  };

  const filteredRides = useMemo(() => {
    return rides.filter((ride) => {
      // Status filter
      if (statusFilter === 'active') {
        if (!['pending', 'assigned', 'ontheway'].includes(ride.status)) return false;
      } else if (statusFilter === 'completed') {
        if (ride.status !== 'completed') return false;
      } else if (statusFilter === 'cancelled') {
        if (ride.status !== 'cancelled') return false;
      }

      // Search term
      if (searchTerm.trim() !== '') {
        const term = searchTerm.toLowerCase().trim();
        const code = (ride.ride_code || '').toLowerCase();
        const person = (ride.requester_person || '').toLowerCase();
        const pickup = (ride.pickup_address || '').toLowerCase();
        const dest = (ride.destination_address || '').toLowerCase();
        const movil = ride.driver?.movil_number ? String(ride.driver.movil_number) : '';
        const driverName = (ride.driver?.profile?.full_name || '').toLowerCase();

        return (
          code.includes(term) ||
          person.includes(term) ||
          pickup.includes(term) ||
          dest.includes(term) ||
          movil.includes(term) ||
          driverName.includes(term)
        );
      }

      return true;
    });
  }, [rides, statusFilter, searchTerm]);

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
      {/* Search and Filters Bar */}
      <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        {/* Search Input */}
        <div className="relative flex-1">
          <input
            type="text"
            placeholder="Buscar por código, solicitante, dirección o móvil..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full bg-[#0F172A] border border-[#334155] rounded-xl pl-9 pr-4 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-[#FDDE12] transition-colors"
          />
          <Search className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
        </div>

        {/* Status Filter Tabs */}
        <div className="flex items-center gap-1.5 bg-[#0F172A] p-1 rounded-xl border border-[#334155] overflow-x-auto">
          <button
            type="button"
            onClick={() => setStatusFilter('all')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors flex-shrink-0 ${
              statusFilter === 'all'
                ? 'bg-[#1E293B] text-[#FDDE12] shadow'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            Todas ({rides.length})
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter('active')}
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
            onClick={() => setStatusFilter('completed')}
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
            onClick={() => setStatusFilter('cancelled')}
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
          onClick={handleRefresh}
          disabled={isRefreshing}
          className="p-2 bg-[#0F172A] border border-[#334155] hover:border-slate-500 rounded-xl text-slate-400 hover:text-white transition-colors flex-shrink-0"
          title="Actualizar listado"
        >
          <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin text-[#FDDE12]' : ''}`} />
        </button>
      </div>

      {/* Rides Table / List */}
      {filteredRides.length === 0 ? (
        <div className="bg-[#1E293B] border border-[#334155] rounded-3xl p-10 text-center space-y-4">
          <div className="w-14 h-14 rounded-2xl bg-[#0F172A] border border-[#334155] text-slate-400 flex items-center justify-center mx-auto">
            <Bike className="w-7 h-7" />
          </div>
          <div className="max-w-md mx-auto space-y-1">
            <h4 className="text-base font-bold text-white font-heading">
              {searchTerm || statusFilter !== 'all'
                ? 'No se encontraron carreras con los filtros seleccionados'
                : 'Aún no tienes solicitudes de carrera registradas'}
            </h4>
            <p className="text-xs text-slate-400 leading-relaxed">
              {searchTerm || statusFilter !== 'all'
                ? 'Intenta restablecer los filtros de búsqueda o comprobar el término ingresado.'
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
          {filteredRides.map((ride) => (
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

                  <div className="border-t border-[#334155]/60 pt-2 flex items-center justify-between">
                    <span className="text-[11px] text-slate-400">Total Tarifa:</span>
                    {ride.fare_status === 'pending_confirmation' ? (
                      <span className="text-xs font-bold text-amber-400 font-mono">
                        Por cotizar
                      </span>
                    ) : (
                      <span className="text-sm font-bold font-mono text-[#FDDE12]">
                        Bs. {Number(ride.total_fare).toFixed(2)}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
