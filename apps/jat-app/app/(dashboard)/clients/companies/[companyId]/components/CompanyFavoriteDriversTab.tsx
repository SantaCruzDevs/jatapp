'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { createClient } from '@/lib/supabase/client';
import { CompanyFavoriteDriver, Driver, Profile } from '@/types/database.types';

type DriverItem = Driver & { profile?: Profile | null };
import {
  getCompanyFavoriteDrivers,
  addCompanyFavoriteDriver,
  toggleCompanyFavoriteDriverActive,
  updateCompanyFavoriteDriversEnabled,
  getEligibleDriversForFavorites,
} from '@/lib/services/companies';
import {
  Bike,
  Plus,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Power,
  PowerOff,
  UserCheck,
  Phone,
  ShieldCheck,
  Star,
  X,
  Search,
  FileText,
} from 'lucide-react';

interface CompanyFavoriteDriversTabProps {
  companyId: string;
  companyName: string;
  favoriteDriversEnabled?: boolean;
  canManage?: boolean;
  onCompanyUpdated?: () => void;
}

export default function CompanyFavoriteDriversTab({
  companyId,
  companyName,
  favoriteDriversEnabled = false,
  canManage = false,
  onCompanyUpdated,
}: CompanyFavoriteDriversTabProps) {
  const [favorites, setFavorites] = useState<CompanyFavoriteDriver[]>([]);
  const [eligibleDrivers, setEligibleDrivers] = useState<DriverItem[]>([]);
  const [isEnabled, setIsEnabled] = useState(favoriteDriversEnabled);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Modal states
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [selectedDriverId, setSelectedDriverId] = useState('');
  const [notesInput, setNotesInput] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isTogglingMaster, setIsTogglingMaster] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      setErrorMsg(null);
      const [favs, allEligible] = await Promise.all([
        getCompanyFavoriteDrivers(companyId),
        getEligibleDriversForFavorites(),
      ]);
      setFavorites(favs);
      setEligibleDrivers(allEligible);
    } catch (err: any) {
      setErrorMsg(err.message || 'Error al cargar los motoqueros favoritos.');
    } finally {
      setLoading(false);
    }
  }, [companyId]);

  useEffect(() => {
    queueMicrotask(() => {
      setIsEnabled(favoriteDriversEnabled);
    });
  }, [favoriteDriversEnabled]);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (active) void loadData();
    });
    return () => {
      active = false;
    };
  }, [loadData]);

  // Toggle master switch
  const handleToggleMasterEnabled = async () => {
    if (!canManage) return;
    const nextState = !isEnabled;
    const actionDesc = nextState
      ? 'habilitar la selección de choferes favoritos para esta empresa'
      : 'deshabilitar la selección de choferes favoritos (las solicitudes corporativas no podrán elegir conductor)';

    if (!window.confirm(`¿Confirma ${actionDesc}?`)) {
      return;
    }

    try {
      setIsTogglingMaster(true);
      setErrorMsg(null);
      await updateCompanyFavoriteDriversEnabled(companyId, nextState);
      setIsEnabled(nextState);
      setSuccessMsg(`Preferencia corporativa ${nextState ? 'habilitada' : 'deshabilitada'} exitosamente.`);
      if (onCompanyUpdated) onCompanyUpdated();
    } catch (err: any) {
      setErrorMsg(err.message || 'Error al actualizar la configuración general de favoritos.');
    } finally {
      setIsTogglingMaster(false);
    }
  };

  // Open Add Modal
  const handleOpenAddModal = () => {
    setSelectedDriverId('');
    setNotesInput('');
    setModalError(null);
    setIsAddModalOpen(true);
  };

  // Submit Add Favorite
  const handleAddFavorite = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);

    if (!selectedDriverId) {
      setModalError('Debe seleccionar un motoquero de la lista.');
      return;
    }

    try {
      setIsSubmitting(true);
      await addCompanyFavoriteDriver(companyId, selectedDriverId, notesInput);
      setSuccessMsg('Motoquero agregado exitosamente a la lista de favoritos de la empresa.');
      setIsAddModalOpen(false);
      await loadData();
    } catch (err: any) {
      setModalError(err.message || 'Error al asociar el motoquero favorito.');
    } finally {
      setIsSubmitting(false);
    }
  };

  // Toggle single favorite active
  const handleToggleActive = async (fav: CompanyFavoriteDriver) => {
    if (!canManage) return;
    const actionDesc = fav.is_active ? 'desactivar' : 'activar';
    const movil = fav.driver?.movil_number ? `Móvil #${fav.driver.movil_number}` : 'este conductor';

    if (!window.confirm(`¿Confirma ${actionDesc} a ${movil} como favorito de la empresa?`)) {
      return;
    }

    try {
      await toggleCompanyFavoriteDriverActive(fav.id, !fav.is_active);
      setSuccessMsg(`Vínculo de ${movil} ${fav.is_active ? 'desactivado' : 'activado'} correctamente.`);
      await loadData();
    } catch (err: any) {
      setErrorMsg(err.message || `Error al ${actionDesc} el motoquero favorito.`);
    }
  };

  // Filter available drivers for modal select (exclude already added)
  const existingDriverIds = new Set(favorites.map((f) => f.driver_id));
  const availableToSelect = eligibleDrivers.filter((d) => !existingDriverIds.has(d.id));

  const filteredFavorites = favorites.filter((f) => {
    const name = f.driver?.profile?.full_name?.toLowerCase() || '';
    const movil = f.driver?.movil_number?.toString() || '';
    const plate = f.driver?.vehicle_plate?.toLowerCase() || '';
    const term = searchTerm.toLowerCase();
    return name.includes(term) || movil.includes(term) || plate.includes(term);
  });

  const getDriverStatusBadge = (status?: string) => {
    switch (status) {
      case 'available':
        return (
          <span className="px-2 py-0.5 bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 text-[10px] font-bold rounded uppercase">
            Disponible
          </span>
        );
      case 'busy':
        return (
          <span className="px-2 py-0.5 bg-amber-500/10 text-amber-300 border border-amber-500/30 text-[10px] font-bold rounded uppercase">
            En Carrera (Busy)
          </span>
        );
      case 'offline':
        return (
          <span className="px-2 py-0.5 bg-slate-700/50 text-slate-400 border border-slate-600 text-[10px] font-bold rounded uppercase">
            Desconectado (Offline)
          </span>
        );
      case 'baja':
        return (
          <span className="px-2 py-0.5 bg-rose-500/20 text-rose-300 border border-rose-500/40 text-[10px] font-bold rounded uppercase">
            Dado de Baja
          </span>
        );
      default:
        return (
          <span className="px-2 py-0.5 bg-slate-800 text-slate-400 text-[10px] font-bold rounded uppercase">
            {status || 'Desconocido'}
          </span>
        );
    }
  };

  return (
    <div className="space-y-4">
      {/* Notifications */}
      {successMsg && (
        <div className="p-3 bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 rounded-xl text-xs flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
            <span>{successMsg}</span>
          </div>
          <button onClick={() => setSuccessMsg(null)} className="text-emerald-400/60 hover:text-emerald-400">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {errorMsg && (
        <div className="p-3 bg-rose-500/10 border border-rose-500/30 text-rose-400 rounded-xl text-xs flex items-center justify-between">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 flex-shrink-0" />
            <span>{errorMsg}</span>
          </div>
          <button onClick={() => setErrorMsg(null)} className="text-rose-400/60 hover:text-rose-400">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Configuration Header Card with Master Switch */}
      <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-5 flex flex-col md:flex-row md:items-center justify-between gap-4 shadow-md">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Star className="w-5 h-5 text-[#FDDE12]" />
            <h3 className="text-sm font-bold text-white">
              Gestión de Motoqueros Favoritos
            </h3>
          </div>
          <p className="text-xs text-slate-400 max-w-xl">
            Permite a los usuarios autorizados de <strong className="text-slate-200">{companyName}</strong> seleccionar conductores preferidos al solicitar carreras corporativas.
          </p>
        </div>

        {/* Master Switch */}
        <div className="flex items-center gap-4 bg-[#0F172A] p-3 rounded-xl border border-[#334155]">
          <div className="text-right">
            <span className="text-xs font-bold text-white block">
              {isEnabled ? 'Servicio Habilitado' : 'Servicio Deshabilitado'}
            </span>
            <span className="text-[10px] text-slate-400">
              {isEnabled ? 'Clientes pueden elegir favorito' : 'Selección de favorito bloqueada'}
            </span>
          </div>

          {canManage ? (
            <button
              onClick={handleToggleMasterEnabled}
              disabled={isTogglingMaster}
              title={isEnabled ? 'Haga clic para deshabilitar' : 'Haga clic para habilitar'}
              className={`relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                isEnabled ? 'bg-[#FDDE12]' : 'bg-slate-700'
              } disabled:opacity-50`}
            >
              <span
                className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-slate-900 shadow ring-0 transition duration-200 ease-in-out ${
                  isEnabled ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          ) : (
            <span
              className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                isEnabled ? 'bg-emerald-500/20 text-emerald-300' : 'bg-slate-800 text-slate-400'
              }`}
            >
              {isEnabled ? 'ACTIVO' : 'INACTIVO'}
            </span>
          )}
        </div>
      </div>

      {/* Subheader & Search */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 absolute left-3 top-2.5 text-slate-400" />
          <input
            type="text"
            placeholder="Buscar motoquero por nombre, móvil o placa..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full pl-9 pr-3 py-2 bg-[#0F172A] border border-[#334155] rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-[#FDDE12]"
          />
        </div>

        <div className="flex items-center gap-2">
          {canManage && (
            <button
              onClick={handleOpenAddModal}
              disabled={!isEnabled}
              title={!isEnabled ? 'Debe habilitar el servicio arriba para asociar favoritos' : ''}
              className="py-2 px-3 bg-[#FDDE12] hover:bg-yellow-400 text-slate-950 font-bold rounded-xl text-xs flex items-center gap-1.5 shadow-md shadow-[#FDDE12]/20 transition-all disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <Plus className="w-4 h-4" />
              <span>Asociar Motoquero</span>
            </button>
          )}
        </div>
      </div>

      {/* List of Favorites */}
      {loading ? (
        <div className="p-8 text-center bg-[#1E293B] border border-[#334155] rounded-2xl">
          <Loader2 className="w-6 h-6 text-[#FDDE12] animate-spin mx-auto mb-2" />
          <p className="text-xs text-slate-400">Cargando motoqueros favoritos...</p>
        </div>
      ) : filteredFavorites.length === 0 ? (
        <div className="p-8 text-center bg-[#1E293B] border border-[#334155] rounded-2xl space-y-3">
          <Bike className="w-8 h-8 text-slate-500 mx-auto" />
          <div className="space-y-1">
            <h4 className="text-sm font-bold text-white">Sin motoqueros favoritos asociados</h4>
            <p className="text-xs text-slate-400 max-w-md mx-auto">
              Esta empresa no tiene motoqueros asignados como favoritos. Cuando el cliente solicite carreras, el despacho será asignado automáticamente por Central.
            </p>
          </div>
          {canManage && isEnabled && (
            <button
              onClick={handleOpenAddModal}
              className="py-1.5 px-3 bg-[#FDDE12]/10 hover:bg-[#FDDE12]/20 text-[#FDDE12] border border-[#FDDE12]/30 font-bold rounded-xl text-xs inline-flex items-center gap-1.5"
            >
              <Plus className="w-4 h-4" />
              <span>Asociar primer motoquero</span>
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {filteredFavorites.map((fav) => {
            const driver = fav.driver;
            const profile = driver?.profile;

            return (
              <div
                key={fav.id}
                className={`p-4 bg-[#1E293B] border rounded-2xl space-y-3 transition-all ${
                  fav.is_active
                    ? 'border-[#334155] hover:border-[#FDDE12]/40'
                    : 'border-slate-800 opacity-60 bg-slate-900/40'
                }`}
              >
                {/* Header: Driver Name, Movil & Operational Status */}
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-xl bg-slate-800 border border-slate-700 flex items-center justify-center font-bold text-xs text-[#FDDE12]">
                      #{driver?.movil_number || '??'}
                    </div>
                    <div>
                      <h4 className="font-bold text-white text-xs">
                        {profile?.full_name || 'Motoquero JAT'}
                      </h4>
                      <p className="text-[11px] text-slate-400 font-mono flex items-center gap-1">
                        <Phone className="w-3 h-3 text-sky-400" />
                        <span>{profile?.phone || 'Sin teléfono'}</span>
                      </p>
                    </div>
                  </div>

                  <div className="text-right">
                    {getDriverStatusBadge(driver?.status)}
                  </div>
                </div>

                {/* Vehicle & Link Information */}
                <div className="p-2.5 bg-[#0F172A] rounded-xl border border-[#334155]/60 space-y-1 text-xs">
                  <div className="flex items-center justify-between text-[11px] text-slate-300">
                    <span className="text-slate-500">Vehículo / Placa:</span>
                    <span className="font-mono font-medium">
                      {driver?.vehicle_type || 'Moto'} ({driver?.vehicle_plate || 'Sin placa'})
                    </span>
                  </div>

                  <div className="flex items-center justify-between text-[11px] text-slate-300">
                    <span className="text-slate-500">Vínculo con Empresa:</span>
                    <span
                      className={`font-bold ${
                        fav.is_active ? 'text-emerald-400' : 'text-slate-400'
                      }`}
                    >
                      {fav.is_active ? '● Activo' : '○ Inactivo'}
                    </span>
                  </div>

                  {fav.notes && (
                    <div className="pt-1 border-t border-[#334155]/40 text-[10px] text-amber-200/80 italic">
                      &quot;{fav.notes}&quot;
                    </div>
                  )}
                </div>

                {/* Actions Footer */}
                {canManage && (
                  <div className="flex items-center justify-between gap-2 pt-1 border-t border-[#334155]/40 text-xs">
                    <span className="text-[10px] text-slate-500 font-mono">
                      Vinculado: {new Date(fav.created_at).toLocaleDateString()}
                    </span>

                    <button
                      onClick={() => handleToggleActive(fav)}
                      className={`px-2.5 py-1 rounded-lg font-medium flex items-center gap-1 transition-colors text-[11px] ${
                        fav.is_active
                          ? 'text-amber-400 hover:bg-amber-500/10'
                          : 'text-emerald-400 hover:bg-emerald-500/10'
                      }`}
                    >
                      {fav.is_active ? <PowerOff className="w-3.5 h-3.5" /> : <Power className="w-3.5 h-3.5" />}
                      <span>{fav.is_active ? 'Desactivar' : 'Activar'}</span>
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Modal: Add Favorite Driver */}
      {isAddModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm animate-in fade-in duration-150">
          <div className="bg-[#1E293B] border border-[#334155] w-full max-w-md rounded-2xl shadow-2xl p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-[#334155] pb-3">
              <h3 className="font-bold text-white text-sm flex items-center gap-2">
                <Bike className="w-4 h-4 text-[#FDDE12]" />
                <span>Asociar Motoquero Favorito</span>
              </h3>
              <button
                onClick={() => setIsAddModalOpen(false)}
                className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {modalError && (
              <div className="p-3 bg-rose-500/10 border border-rose-500/30 text-rose-400 rounded-xl text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 flex-shrink-0" />
                <span>{modalError}</span>
              </div>
            )}

            <form onSubmit={handleAddFavorite} className="space-y-3.5 text-xs">
              <div>
                <label className="text-slate-300 font-medium block mb-1">
                  Seleccionar Motoquero Habilitado <span className="text-rose-400">*</span>
                </label>
                {availableToSelect.length === 0 ? (
                  <p className="text-amber-400 italic bg-amber-500/10 p-2.5 rounded-xl border border-amber-500/30">
                    No hay más motoqueros disponibles para asociar (todos los conductores activos ya están vinculados o dados de baja).
                  </p>
                ) : (
                  <select
                    required
                    value={selectedDriverId}
                    onChange={(e) => setSelectedDriverId(e.target.value)}
                    className="w-full px-3 py-2 bg-[#0F172A] border border-[#334155] rounded-xl text-white focus:outline-none focus:border-[#FDDE12]"
                  >
                    <option value="">-- Elija un motoquero --</option>
                    {availableToSelect.map((d) => (
                      <option key={d.id} value={d.id}>
                        Móvil #{d.movil_number} — {d.profile?.full_name || 'Conductor'} ({d.vehicle_type} {d.vehicle_plate}) [Estado: {d.status}]
                      </option>
                    ))}
                  </select>
                )}
                <span className="text-[10px] text-slate-500 block mt-0.5">
                  Solo se listan conductores no dados de baja que aún no pertenecen a los favoritos de esta empresa.
                </span>
              </div>

              <div>
                <label className="text-slate-300 font-medium block mb-1">
                  Notas u Observaciones Operativas (Opcional)
                </label>
                <textarea
                  rows={2}
                  placeholder="Ej: Chofer preferido para entregas de laboratorio de alta urgencia"
                  value={notesInput}
                  onChange={(e) => setNotesInput(e.target.value)}
                  className="w-full px-3 py-2 bg-[#0F172A] border border-[#334155] rounded-xl text-white placeholder-slate-500 focus:outline-none focus:border-[#FDDE12]"
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-[#334155]">
                <button
                  type="button"
                  onClick={() => setIsAddModalOpen(false)}
                  disabled={isSubmitting}
                  className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold rounded-xl"
                >
                  Cancelar
                </button>

                <button
                  type="submit"
                  disabled={isSubmitting || availableToSelect.length === 0}
                  className="px-4 py-2 bg-[#FDDE12] hover:bg-yellow-400 text-slate-950 font-bold rounded-xl flex items-center gap-1.5 shadow-md shadow-[#FDDE12]/20 disabled:opacity-50"
                >
                  {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                  <span>Asociar a Favoritos</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
