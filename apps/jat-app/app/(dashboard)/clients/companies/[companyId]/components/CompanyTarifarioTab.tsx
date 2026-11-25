'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { createClient } from '@/lib/supabase/client';
import { CompanyDestination } from '@/types/database.types';
import {
  getCompanyDestinations,
  createCompanyDestination,
  updateCompanyDestination,
  toggleCompanyDestinationActive,
} from '@/lib/services/companies';
import {
  MapPin,
  Plus,
  Edit,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Power,
  PowerOff,
  Navigation,
  DollarSign,
  Building2,
  X,
  Search,
} from 'lucide-react';

interface CompanyTarifarioTabProps {
  companyId: string;
  companyName: string;
  companyAddress?: string | null;
  canManage?: boolean;
}

export default function CompanyTarifarioTab({
  companyId,
  companyName,
  companyAddress,
  canManage = false,
}: CompanyTarifarioTabProps) {
  const [destinations, setDestinations] = useState<CompanyDestination[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Modal states
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [editingDestination, setEditingDestination] = useState<CompanyDestination | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Form fields
  const [formLabel, setFormLabel] = useState('');
  const [formOrigin, setFormOrigin] = useState('');
  const [formDestination, setFormDestination] = useState('');
  const [formFare, setFormFare] = useState('');

  const loadDestinations = useCallback(async () => {
    try {
      setLoading(true);
      setErrorMsg(null);
      const data = await getCompanyDestinations(companyId);
      setDestinations(data);
    } catch (err: any) {
      setErrorMsg(err.message || 'Error al cargar el tarifario corporativo.');
    } finally {
      setLoading(false);
    }
  }, [companyId]);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (active) void loadDestinations();
    });
    return () => {
      active = false;
    };
  }, [loadDestinations]);

  // Open Add Modal
  const handleOpenAddModal = () => {
    setFormLabel('');
    setFormOrigin('');
    setFormDestination('');
    setFormFare('');
    setFormError(null);
    setIsAddModalOpen(true);
  };

  // Open Edit Modal
  const handleOpenEditModal = (dest: CompanyDestination) => {
    setEditingDestination(dest);
    setFormLabel(dest.label);
    setFormOrigin(dest.origin_address || '');
    setFormDestination(dest.destination_address);
    setFormFare(dest.base_fare.toString());
    setFormError(null);
  };

  // Submit Create or Edit
  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!formLabel.trim()) {
      setFormError('El nombre o etiqueta del destino es obligatorio.');
      return;
    }

    if (!formDestination.trim()) {
      setFormError('La dirección de destino es obligatoria.');
      return;
    }

    const parsedFare = parseFloat(formFare);
    if (isNaN(parsedFare) || !isFinite(parsedFare) || parsedFare <= 0) {
      setFormError('La tarifa base debe ser un valor numérico estrictamente mayor a 0 Bs.');
      return;
    }

    try {
      setIsSubmitting(true);

      if (editingDestination) {
        // Edit
        await updateCompanyDestination(editingDestination.id, {
          label: formLabel,
          origin_address: formOrigin,
          destination_address: formDestination,
          base_fare: parsedFare,
        });
        setSuccessMsg(`Destino "${formLabel.trim()}" actualizado exitosamente.`);
        setEditingDestination(null);
      } else {
        // Create
        await createCompanyDestination(companyId, {
          label: formLabel,
          origin_address: formOrigin,
          destination_address: formDestination,
          base_fare: parsedFare,
        });
        setSuccessMsg(`Destino "${formLabel.trim()}" agregado al tarifario corporativo.`);
        setIsAddModalOpen(false);
      }

      await loadDestinations();
    } catch (err: any) {
      setFormError(err.message || 'Error al guardar el destino.');
    } finally {
      setIsSubmitting(false);
    }
  };

  // Toggle active/inactive
  const handleToggleActive = async (dest: CompanyDestination) => {
    const actionText = dest.is_active ? 'desactivar' : 'activar';
    if (!window.confirm(`¿Confirma ${actionText} la ruta "${dest.label}"?`)) {
      return;
    }

    try {
      await toggleCompanyDestinationActive(dest.id, !dest.is_active);
      setSuccessMsg(`Ruta "${dest.label}" ${dest.is_active ? 'desactivada' : 'activada'} correctamente.`);
      await loadDestinations();
    } catch (err: any) {
      setErrorMsg(err.message || `Error al ${actionText} el destino.`);
    }
  };

  const filteredDestinations = destinations.filter(
    (d) =>
      d.label.toLowerCase().includes(searchTerm.toLowerCase()) ||
      d.destination_address.toLowerCase().includes(searchTerm.toLowerCase()) ||
      (d.origin_address && d.origin_address.toLowerCase().includes(searchTerm.toLowerCase()))
  );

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

      {/* Header Bar */}
      <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-md">
        <div>
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <MapPin className="w-4 h-4 text-[#FDDE12]" />
            <span>Tarifario Corporativo y Destinos Autorizados</span>
          </h3>
          <p className="text-xs text-slate-400">
            Catálogo contractual de tramos y precios pactados para <strong className="text-slate-200">{companyName}</strong>.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {canManage && (
            <button
              onClick={handleOpenAddModal}
              className="py-2 px-3 bg-[#FDDE12] hover:bg-yellow-400 text-slate-950 font-bold rounded-xl text-xs flex items-center gap-1.5 shadow-md shadow-[#FDDE12]/20 transition-all"
            >
              <Plus className="w-4 h-4" />
              <span>Nuevo Destino</span>
            </button>
          )}
        </div>
      </div>

      {/* Search & Filter */}
      <div className="flex items-center gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 absolute left-3 top-2.5 text-slate-400" />
          <input
            type="text"
            placeholder="Buscar por nombre, origen o destino..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full pl-9 pr-3 py-2 bg-[#0F172A] border border-[#334155] rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-[#FDDE12]"
          />
        </div>
        <span className="text-xs text-slate-400 font-mono">
          Total: {filteredDestinations.length}
        </span>
      </div>

      {/* Content List */}
      {loading ? (
        <div className="p-8 text-center bg-[#1E293B] border border-[#334155] rounded-2xl">
          <Loader2 className="w-6 h-6 text-[#FDDE12] animate-spin mx-auto mb-2" />
          <p className="text-xs text-slate-400">Cargando destinos configurados...</p>
        </div>
      ) : filteredDestinations.length === 0 ? (
        <div className="p-8 text-center bg-[#1E293B] border border-[#334155] rounded-2xl space-y-3">
          <Navigation className="w-8 h-8 text-slate-500 mx-auto" />
          <div className="space-y-1">
            <h4 className="text-sm font-bold text-white">Sin destinos configurados</h4>
            <p className="text-xs text-slate-400 max-w-md mx-auto">
              Esta empresa aún no cuenta con tarifas por convenio registradas. Los pedidos fuera de tarifario requerirán cotización previa de Central.
            </p>
          </div>
          {canManage && (
            <button
              onClick={handleOpenAddModal}
              className="py-1.5 px-3 bg-[#FDDE12]/10 hover:bg-[#FDDE12]/20 text-[#FDDE12] border border-[#FDDE12]/30 font-bold rounded-xl text-xs inline-flex items-center gap-1.5"
            >
              <Plus className="w-4 h-4" />
              <span>Registrar primer destino</span>
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {filteredDestinations.map((dest) => (
            <div
              key={dest.id}
              className={`p-4 bg-[#1E293B] border rounded-2xl space-y-3 transition-all ${
                dest.is_active
                  ? 'border-[#334155] hover:border-[#FDDE12]/40'
                  : 'border-slate-800 opacity-60 bg-slate-900/40'
              }`}
            >
              {/* Header: Label, Status, and Fare */}
              <div className="flex items-start justify-between gap-2">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <h4 className="font-bold text-white text-xs">{dest.label}</h4>
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                        dest.is_active
                          ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/30'
                          : 'bg-slate-700/40 text-slate-400 border border-slate-700'
                      }`}
                    >
                      {dest.is_active ? 'Activo' : 'Inactivo'}
                    </span>
                  </div>
                  <span className="text-[10px] text-slate-500 font-mono">
                    ID: {dest.id.substring(0, 8)}
                  </span>
                </div>

                <div className="text-right">
                  <span className="text-[10px] text-slate-400 block">Tarifa Base</span>
                  <span className="font-bold font-mono text-[#FDDE12] text-sm">
                    Bs. {Number(dest.base_fare).toFixed(2)}
                  </span>
                </div>
              </div>

              {/* Route Path */}
              <div className="p-2.5 bg-[#0F172A] rounded-xl border border-[#334155]/60 space-y-1.5 text-xs">
                <div className="flex items-start gap-1.5">
                  <Building2 className="w-3.5 h-3.5 text-emerald-400 flex-shrink-0 mt-0.5" />
                  <div className="text-slate-300">
                    <span className="text-[10px] text-slate-500 block uppercase font-bold">Origen</span>
                    {dest.origin_address ? (
                      <span>{dest.origin_address}</span>
                    ) : (
                      <span className="text-slate-400 italic">
                        Sede Principal ({companyAddress || 'Dirección fiscal de empresa'})
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex items-start gap-1.5 pt-1 border-t border-[#334155]/40">
                  <MapPin className="w-3.5 h-3.5 text-rose-400 flex-shrink-0 mt-0.5" />
                  <div className="text-slate-300">
                    <span className="text-[10px] text-slate-500 block uppercase font-bold">Destino</span>
                    <span>{dest.destination_address}</span>
                  </div>
                </div>
              </div>

              {/* Actions Footer */}
              {canManage && (
                <div className="flex items-center justify-end gap-2 pt-1 border-t border-[#334155]/40 text-xs">
                  <button
                    onClick={() => handleToggleActive(dest)}
                    className={`px-2.5 py-1 rounded-lg font-medium flex items-center gap-1 transition-colors text-[11px] ${
                      dest.is_active
                        ? 'text-amber-400 hover:bg-amber-500/10'
                        : 'text-emerald-400 hover:bg-emerald-500/10'
                    }`}
                  >
                    {dest.is_active ? <PowerOff className="w-3.5 h-3.5" /> : <Power className="w-3.5 h-3.5" />}
                    <span>{dest.is_active ? 'Desactivar' : 'Activar'}</span>
                  </button>

                  <button
                    onClick={() => handleOpenEditModal(dest)}
                    className="px-2.5 py-1 text-slate-300 hover:text-white hover:bg-slate-800 rounded-lg font-medium flex items-center gap-1 transition-colors text-[11px]"
                  >
                    <Edit className="w-3.5 h-3.5 text-sky-400" />
                    <span>Editar</span>
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Modal: Add or Edit Destination */}
      {(isAddModalOpen || editingDestination) && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm animate-in fade-in duration-150">
          <div className="bg-[#1E293B] border border-[#334155] w-full max-w-lg rounded-2xl shadow-2xl p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-[#334155] pb-3">
              <h3 className="font-bold text-white text-sm flex items-center gap-2">
                <MapPin className="w-4 h-4 text-[#FDDE12]" />
                <span>{editingDestination ? 'Editar Destino / Tarifa' : 'Nuevo Destino en Tarifario'}</span>
              </h3>
              <button
                onClick={() => {
                  setIsAddModalOpen(false);
                  setEditingDestination(null);
                }}
                className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {formError && (
              <div className="p-3 bg-rose-500/10 border border-rose-500/30 text-rose-400 rounded-xl text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 flex-shrink-0" />
                <span>{formError}</span>
              </div>
            )}

            <form onSubmit={handleSubmitForm} className="space-y-3.5 text-xs">
              <div>
                <label className="text-slate-300 font-medium block mb-1">
                  Nombre descriptivo / Etiqueta de la ruta <span className="text-rose-400">*</span>
                </label>
                <input
                  type="text"
                  required
                  placeholder="Ej: Sede Norte a Aeropuerto Viru Viru"
                  value={formLabel}
                  onChange={(e) => setFormLabel(e.target.value)}
                  className="w-full px-3 py-2 bg-[#0F172A] border border-[#334155] rounded-xl text-white placeholder-slate-500 focus:outline-none focus:border-[#FDDE12]"
                />
                <span className="text-[10px] text-slate-500 block mt-0.5">
                  Debe ser único por empresa para diferenciar opciones hacia un mismo destino.
                </span>
              </div>

              <div>
                <label className="text-slate-300 font-medium block mb-1">
                  Dirección de Origen (Opcional)
                </label>
                <input
                  type="text"
                  placeholder="Dejar en blanco para usar la Sede Principal de la empresa"
                  value={formOrigin}
                  onChange={(e) => setFormOrigin(e.target.value)}
                  className="w-full px-3 py-2 bg-[#0F172A] border border-[#334155] rounded-xl text-white placeholder-slate-500 focus:outline-none focus:border-[#FDDE12]"
                />
                <span className="text-[10px] text-slate-500 block mt-0.5">
                  Especifique solo si parte de una sucursal o almacén secundario.
                </span>
              </div>

              <div>
                <label className="text-slate-300 font-medium block mb-1">
                  Dirección de Destino <span className="text-rose-400">*</span>
                </label>
                <input
                  type="text"
                  required
                  placeholder="Ej: Av. G77 km 8, Parque Industrial Latinoamericano"
                  value={formDestination}
                  onChange={(e) => setFormDestination(e.target.value)}
                  className="w-full px-3 py-2 bg-[#0F172A] border border-[#334155] rounded-xl text-white placeholder-slate-500 focus:outline-none focus:border-[#FDDE12]"
                />
              </div>

              <div>
                <label className="text-slate-300 font-medium block mb-1">
                  Tarifa Base Pactada (Bs.) <span className="text-rose-400">*</span>
                </label>
                <div className="relative">
                  <span className="absolute left-3 top-2 text-slate-400 font-bold">Bs.</span>
                  <input
                    type="number"
                    step="0.50"
                    min="1"
                    required
                    placeholder="0.00"
                    value={formFare}
                    onChange={(e) => setFormFare(e.target.value)}
                    className="w-full pl-9 pr-3 py-2 bg-[#0F172A] border border-[#334155] rounded-xl text-white font-mono font-bold placeholder-slate-500 focus:outline-none focus:border-[#FDDE12]"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-[#334155]">
                <button
                  type="button"
                  onClick={() => {
                    setIsAddModalOpen(false);
                    setEditingDestination(null);
                  }}
                  disabled={isSubmitting}
                  className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold rounded-xl"
                >
                  Cancelar
                </button>

                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-4 py-2 bg-[#FDDE12] hover:bg-yellow-400 text-slate-950 font-bold rounded-xl flex items-center gap-1.5 shadow-md shadow-[#FDDE12]/20 disabled:opacity-50"
                >
                  {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                  <span>{editingDestination ? 'Guardar Cambios' : 'Registrar Destino'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
