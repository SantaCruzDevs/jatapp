'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Bike,
  Building2,
  MapPin,
  Package,
  FileText,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Loader2,
  ShieldCheck,
  ArrowRight,
  PlusCircle,
  User,
  Phone,
  Sparkles,
  Copy,
  Check,
  Star,
  Info,
} from 'lucide-react';
import {
  Company,
  CompanyContract,
  Customer,
  Profile,
  PaymentMethod,
  CompanyDestination,
  CompanyFavoriteDriver,
  EffectiveCompanyContractResolution,
} from '@/types/database.types';
import type { CorporateRideProjection } from '@/lib/services/corporate-rides';

interface CorporateRideRequestFormProps {
  company: Company;
  activeContract: CompanyContract | null;
  contractResolution?: EffectiveCompanyContractResolution | null;
  ticketAllowed: boolean;
  contacts: Customer[];
  userProfile: Profile;
  destinations?: CompanyDestination[];
  favoriteDrivers?: CompanyFavoriteDriver[];
  favoriteDriversEnabled?: boolean;
  onSuccess?: (ride: CorporateRideProjection) => void;
}

interface FormErrors {
  requesterPerson?: string;
  pickupAddress?: string;
  destinationAddress?: string;
  cargoDescription?: string;
  deliveryNotes?: string;
  paymentMethod?: string;
}

/**
 * Intelligent helper to parse unified delivery notes into recipient and delivery instructions
 * for full backward compatibility with Central dispatch and timeline audits.
 */
function parseDeliveryNotes(input: string): { recipient_name: string; observations: string } {
  const trimmed = input.trim();
  const newlineIdx = trimmed.indexOf('\n');
  if (newlineIdx > 0) {
    const p1 = trimmed.slice(0, newlineIdx).trim();
    const p2 = trimmed.slice(newlineIdx + 1).trim();
    if (p1 && p2) return { recipient_name: p1, observations: p2 };
  }
  const dotMatch = trimmed.match(/^([^.]+)\.\s*([\s\S]+)$/);
  if (dotMatch && dotMatch[1].trim() && dotMatch[2].trim()) {
    return { recipient_name: dotMatch[1].trim(), observations: dotMatch[2].trim() };
  }
  const dashMatch = trimmed.match(/^([^-;]+)[-;]\s*([\s\S]+)$/);
  if (dashMatch && dashMatch[1].trim() && dashMatch[2].trim()) {
    return { recipient_name: dashMatch[1].trim(), observations: dashMatch[2].trim() };
  }
  return { recipient_name: trimmed, observations: trimmed };
}

const CARGO_PRESETS = [
  'Documentos',
  'Otros',
  'Productos',
  'Repuestos',
  'Sobre cerrado',
] as const;

export default function CorporateRideRequestForm({
  company,
  activeContract,
  contractResolution = null,
  ticketAllowed,
  contacts = [],
  userProfile,
  destinations = [],
  favoriteDrivers = [],
  favoriteDriversEnabled = false,
  onSuccess,
}: CorporateRideRequestFormProps) {
  const router = useRouter();

  const companyDisplayName = company.trade_name || company.business_name;

  // Active and alphabetically sorted contractual routes (Spanish collation, case-insensitive)
  const sortedDestinations = React.useMemo(() => {
    return (destinations || [])
      .filter((d) => d.is_active !== false)
      .sort((a, b) => (a.label || '').localeCompare(b.label || '', 'es', { sensitivity: 'base' }));
  }, [destinations]);

  // Selected route state ('custom' or destination ID)
  const [selectedDestinationId, setSelectedDestinationId] = useState<string>(() => {
    const active = (destinations || []).filter((d) => d.is_active !== false);
    if (active.length === 0) return 'custom';
    const sorted = [...active].sort((a, b) =>
      (a.label || '').localeCompare(b.label || '', 'es', { sensitivity: 'base' })
    );
    return sorted[0].id;
  });

  // Addresses
  const [pickupAddress, setPickupAddress] = useState<string>(() => {
    const active = (destinations || []).filter((d) => d.is_active !== false);
    if (active.length > 0) {
      const sorted = [...active].sort((a, b) =>
        (a.label || '').localeCompare(b.label || '', 'es', { sensitivity: 'base' })
      );
      if (sorted[0].origin_address) return sorted[0].origin_address;
    }
    return company.address || '';
  });

  const [destinationAddress, setDestinationAddress] = useState<string>(() => {
    const active = (destinations || []).filter((d) => d.is_active !== false);
    if (active.length > 0) {
      const sorted = [...active].sort((a, b) =>
        (a.label || '').localeCompare(b.label || '', 'es', { sensitivity: 'base' })
      );
      return sorted[0].destination_address || '';
    }
    return '';
  });

  // Requester & Contact
  const [selectedCustomerId, setSelectedCustomerId] = useState<string>('');
  const [requesterPerson, setRequesterPerson] = useState<string>(userProfile?.full_name || '');

  // Cargo & Delivery Consignee
  const [cargoType, setCargoType] = useState<string>('Documentos');
  const [cargoDescription, setCargoDescription] = useState<string>('');
  const [deliveryNotes, setDeliveryNotes] = useState<string>('');

  // Payment Method (Default: Ticket if contract active, otherwise Efectivo)
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>(
    ticketAllowed ? 'Ticket' : 'Efectivo'
  );

  // Preferred Favorite Driver (Optional)
  const [preferredDriverId, setPreferredDriverId] = useState<string>('');

  // UI Flow State
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FormErrors>({});
  const [createdRide, setCreatedRide] = useState<CorporateRideProjection | null>(null);
  const [createdDetails, setCreatedDetails] = useState<{
    fare_status?: string;
    is_contractual?: boolean;
    matched_destination_label?: string | null;
    favorite_assignment?: any;
  } | null>(null);
  const [copiedCode, setCopiedCode] = useState<boolean>(false);

  // Sync route selection
  const handleDestinationSelect = (destId: string) => {
    setSelectedDestinationId(destId);
    if (destId === 'custom') {
      // Clear ONLY the dependent destination address, preserving all other fields
      setDestinationAddress('');
      if (fieldErrors.destinationAddress) {
        setFieldErrors((prev) => ({ ...prev, destinationAddress: undefined }));
      }
      // Revert to company address if desired
      if (company.address) {
        setPickupAddress(company.address);
      }
    } else {
      const match = sortedDestinations.find((d) => d.id === destId);
      if (match) {
        setDestinationAddress(match.destination_address);
        if (fieldErrors.destinationAddress) {
          setFieldErrors((prev) => ({ ...prev, destinationAddress: undefined }));
        }
        if (match.origin_address) {
          setPickupAddress(match.origin_address);
        } else if (company.address) {
          setPickupAddress(company.address);
        }
      }
    }
  };

  // Determine current active destination info
  const currentDestination = sortedDestinations.find((d) => d.id === selectedDestinationId);
  const isContractualRoute = Boolean(currentDestination);
  const contractualFare = currentDestination ? Number(currentDestination.base_fare) : 0;

  // Handle contact selection shortcut
  const handleSelectContact = (contactId: string) => {
    setSelectedCustomerId(contactId);
    if (!contactId) {
      setRequesterPerson(userProfile?.full_name || '');
      return;
    }
    const found = contacts.find((c) => c.id === contactId);
    if (found) {
      setRequesterPerson(found.full_name);
    }
  };

  // Quick use company address
  const handleUseCompanyAddress = () => {
    if (company.address) {
      setPickupAddress(company.address);
    }
  };

  // Submit Handler
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return; // Prevent double submit
    setErrorMessage(null);

    const cleanRequester = requesterPerson.trim();
    const cleanPickup = pickupAddress.trim();
    const cleanDest = destinationAddress.trim();
    const cleanCargo = cargoDescription.trim();
    const cleanDeliveryNotes = deliveryNotes.trim();

    // Mandatory Field Validations with Field-Level Tracking
    const newErrors: FormErrors = {};

    if (!cleanRequester) {
      newErrors.requesterPerson = 'Por favor ingrese el nombre de la persona solicitante.';
    }
    if (!cleanPickup) {
      newErrors.pickupAddress = 'Por favor ingrese la dirección de recojo (origen).';
    }
    if (!cleanDest) {
      newErrors.destinationAddress = 'Por favor ingrese la dirección de entrega (destino).';
    }
    if (!cleanCargo) {
      newErrors.cargoDescription =
        cargoType === 'Otros'
          ? 'Por favor describa obligatoriamente el contenido de la carga para la opción "Otros".'
          : 'Por favor describa el contenido de la carga o envío.';
    }
    if (!cleanDeliveryNotes) {
      newErrors.deliveryNotes = 'Por favor ingrese la persona que recibe e instrucciones de entrega.';
    }

    if (paymentMethod === 'Ticket' && !ticketAllowed) {
      newErrors.paymentMethod = 'Su empresa no cuenta con un contrato activo de tickets. Seleccione Efectivo o QR.';
    }

    if (Object.keys(newErrors).length > 0) {
      setFieldErrors(newErrors);
      setErrorMessage(Object.values(newErrors)[0]);
      return;
    }

    setFieldErrors({});

    setIsSubmitting(true);

    const parsedNotes = parseDeliveryNotes(cleanDeliveryNotes);

    try {
      const res = await fetch('/api/company/rides', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requester_person: cleanRequester,
          customer_id: selectedCustomerId || null,
          destination_id: selectedDestinationId !== 'custom' ? selectedDestinationId : null,
          pickup_address: cleanPickup,
          destination_address: cleanDest,
          cargo_type: cargoType,
          cargo_description: cleanCargo,
          recipient_name: parsedNotes.recipient_name,
          observations: parsedNotes.observations,
          delivery_notes: cleanDeliveryNotes,
          preferred_driver_id: preferredDriverId || null,
          payment_method: paymentMethod,
        }),
      });

      const data = await res.json();

      if (!res.ok || !data.success) {
        setErrorMessage(data.error || 'Ocurrió un error al registrar la solicitud.');
        setIsSubmitting(false);
        return;
      }

      setCreatedRide(data.ride as CorporateRideProjection);
      setCreatedDetails({
        fare_status: data.fare_status,
        is_contractual: data.is_contractual,
        matched_destination_label: data.matched_destination_label,
        favorite_assignment: data.favorite_assignment,
      });
      setIsSubmitting(false);

      if (onSuccess) {
        onSuccess(data.ride as CorporateRideProjection);
      }
    } catch (err: unknown) {
      setErrorMessage((err as Error).message || 'Error de conexión con el servidor.');
      setIsSubmitting(false);
    }
  };

  const handleCopyCode = () => {
    if (createdRide?.ride_code) {
      navigator.clipboard.writeText(createdRide.ride_code);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2000);
    }
  };

  const handleResetForm = () => {
    setCreatedRide(null);
    setCreatedDetails(null);
    setCargoDescription('');
    setDeliveryNotes('');
    setPreferredDriverId('');
    setErrorMessage(null);
    setFieldErrors({});
    if (sortedDestinations.length > 0) {
      handleDestinationSelect(sortedDestinations[0].id);
    } else {
      setSelectedDestinationId('custom');
      setDestinationAddress('');
      if (company.address) {
        setPickupAddress(company.address);
      }
    }
  };

  // SUCCESS STATE VIEW
  if (createdRide) {
    const isPendingFare = createdRide.fare_status === 'pending_confirmation';
    const isAssigned = createdRide.status === 'assigned';
    const favAssigned = createdDetails?.favorite_assignment?.assigned;
    const favPendingFare = createdDetails?.favorite_assignment?.fare_pending;

    return (
      <div className="bg-[#1E293B] border border-[#334155] rounded-3xl p-6 sm:p-8 shadow-2xl space-y-6 animate-scaleUp">
        <div className="flex flex-col items-center text-center space-y-3">
          <div className="w-16 h-16 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 flex items-center justify-center shadow-lg shadow-emerald-500/10">
            <CheckCircle2 className="w-10 h-10" />
          </div>
          <div>
            <span className="text-[11px] font-semibold text-emerald-400 uppercase tracking-widest bg-emerald-500/10 px-3 py-1 rounded-full border border-emerald-500/20">
              Solicitud Registrada Exitosamente
            </span>
            <h3 className="text-2xl font-bold text-white font-heading mt-2">
              {isAssigned ? 'Carrera Asignada a Chofer' : 'Carrera en Central de Despacho'}
            </h3>
            <p className="text-xs text-slate-300 max-w-md mx-auto mt-1">
              {isPendingFare
                ? 'La solicitud fue ingresada a la Central. Al ser un destino fuera de tarifario, un operador cotizará la tarifa antes de iniciar el viaje.'
                : isAssigned
                ? 'Se ha asignado inmediatamente a su chofer favorito. El conductor se encuentra notificado para el recojo.'
                : 'Tu solicitud ha sido ingresada a la Central de Operaciones de MotoJAT. Un operador asignará un motoquero en breve.'}
            </p>
          </div>
        </div>

        {/* Official Ride Code Badge & Status */}
        <div className="bg-[#0F172A] border border-[#334155] rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <span className="text-[10px] uppercase font-bold text-slate-400 tracking-wider block">
              Código Oficial de Servicio
            </span>
            <div className="flex items-center gap-2">
              <span className="text-xl sm:text-2xl font-mono font-bold text-[#FDDE12]">
                {createdRide.ride_code}
              </span>
              <button
                type="button"
                onClick={handleCopyCode}
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition-colors"
                title="Copiar código"
              >
                {copiedCode ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isPendingFare ? (
              <span className="px-3 py-1 bg-amber-500/10 border border-amber-500/30 text-amber-300 rounded-xl text-xs font-bold uppercase flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
                Tarifa Por Cotizar
              </span>
            ) : (
              <span className="px-3 py-1 bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 rounded-xl text-xs font-bold uppercase flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5" />
                Tarifa Pactada Confirmada
              </span>
            )}

            {isAssigned ? (
              <span className="px-3 py-1 bg-sky-500/10 border border-sky-500/30 text-sky-300 rounded-xl text-xs font-bold uppercase flex items-center gap-1.5">
                <Bike className="w-3.5 h-3.5" />
                Asignado a Favorito
              </span>
            ) : (
              <span className="px-3 py-1 bg-slate-800 text-slate-300 rounded-xl text-xs font-semibold">
                Pendiente de Asignación
              </span>
            )}
          </div>
        </div>

        {/* Favorite Assignment Notice if applicable */}
        {favPendingFare && (
          <div className="p-3 bg-indigo-500/10 border border-indigo-500/30 rounded-xl text-indigo-300 text-xs flex items-center gap-2">
            <Star className="w-4 h-4 text-indigo-400 flex-shrink-0" />
            <span>
              Preferencia de chofer favorito guardada en la solicitud. La asignación se completará automáticamente en cuanto Central cotice la tarifa.
            </span>
          </div>
        )}

        {/* Summary Card */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
          <div className="bg-[#0F172A]/70 border border-[#334155]/60 rounded-xl p-4 space-y-2">
            <div className="flex items-center gap-2 text-slate-400 font-semibold">
              <User className="w-3.5 h-3.5 text-sky-400" />
              <span>Solicitante & Empresa</span>
            </div>
            <p className="text-white font-medium pl-5">{createdRide.requester_person}</p>
            <p className="text-slate-400 text-[11px] pl-5">{companyDisplayName}</p>
          </div>

          <div className="bg-[#0F172A]/70 border border-[#334155]/60 rounded-xl p-4 space-y-2">
            <div className="flex items-center gap-2 text-slate-400 font-semibold">
              <FileText className="w-3.5 h-3.5 text-[#FDDE12]" />
              <span>Tarifa & Forma de Pago</span>
            </div>
            <p className="text-white font-medium pl-5">
              Modalidad: <strong className="text-[#FDDE12]">{createdRide.payment_method}</strong>
            </p>
            <p className="text-slate-400 text-[11px] pl-5">
              {isPendingFare ? (
                <span className="text-amber-400 font-semibold">Tarifa: A cotizar por Central</span>
              ) : (
                <span>Tarifa Base: Bs. {Number(createdRide.total_fare).toFixed(2)}</span>
              )}
            </p>
          </div>

          <div className="sm:col-span-2 bg-[#0F172A]/70 border border-[#334155]/60 rounded-xl p-4 space-y-3">
            <div className="flex items-start gap-3">
              <MapPin className="w-4 h-4 text-emerald-400 flex-shrink-0 mt-0.5" />
              <div className="space-y-0.5 min-w-0">
                <span className="text-slate-400 text-[11px] block">Punto de Recojo (Origen):</span>
                <p className="text-white font-medium text-xs break-words">{createdRide.pickup_address}</p>
              </div>
            </div>

            <div className="flex items-start gap-3 border-t border-[#334155]/60 pt-2.5">
              <MapPin className="w-4 h-4 text-rose-400 flex-shrink-0 mt-0.5" />
              <div className="space-y-0.5 min-w-0">
                <span className="text-slate-400 text-[11px] block">Punto de Entrega (Destino):</span>
                <p className="text-white font-medium text-xs break-words">{createdRide.destination_address}</p>
              </div>
            </div>

            {createdRide.cargo_description && (
              <div className="flex items-start gap-3 border-t border-[#334155]/60 pt-2.5">
                <Package className="w-4 h-4 text-sky-400 flex-shrink-0 mt-0.5" />
                <div className="space-y-0.5 min-w-0">
                  <span className="text-slate-400 text-[11px] block">Contenido del Envío:</span>
                  <p className="text-slate-200 text-xs break-words">{createdRide.cargo_description}</p>
                </div>
              </div>
            )}

            {createdRide.observations && (
              <div className="flex items-start gap-3 border-t border-[#334155]/60 pt-2.5">
                <Info className="w-4 h-4 text-amber-400 flex-shrink-0 mt-0.5" />
                <div className="space-y-0.5 min-w-0">
                  <span className="text-slate-400 text-[11px] block">Persona que Recibe e Instrucciones:</span>
                  <p className="text-slate-300 text-xs break-words">{createdRide.observations}</p>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2">
          <button
            type="button"
            onClick={handleResetForm}
            className="w-full sm:w-auto px-5 py-2.5 rounded-xl border border-[#334155] text-slate-300 hover:text-white hover:bg-slate-800 transition-colors text-xs font-semibold flex items-center justify-center gap-2"
          >
            <PlusCircle className="w-4 h-4 text-[#FDDE12]" />
            <span>Solicitar Otra Carrera</span>
          </button>

          <Link
            href="/company/rides"
            className="w-full sm:w-auto px-6 py-2.5 rounded-xl bg-[#FDDE12] text-[#0F172A] hover:bg-[#e2c60e] transition-all text-xs font-bold flex items-center justify-center gap-2 shadow-lg shadow-[#FDDE12]/10"
          >
            <span>Ver Seguimiento en Historial</span>
            <ArrowRight className="w-4 h-4" />
          </Link>
        </div>
      </div>
    );
  }

  // STANDARD FORM VIEW
  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      {/* Error Alert Banner */}
      {errorMessage && (
        <div className="p-4 bg-rose-500/10 border border-rose-500/30 rounded-2xl text-rose-300 flex items-start gap-3 animate-fadeIn text-xs">
          <AlertCircle className="w-5 h-5 flex-shrink-0 mt-0.5 text-rose-400" />
          <div className="space-y-0.5 flex-1">
            <span className="font-bold block">No fue posible registrar la solicitud</span>
            <p className="text-rose-200/90 leading-relaxed">{errorMessage}</p>
          </div>
        </div>
      )}

      {/* Section 1: Solicitante & Identidad */}
      <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-5 space-y-4">
        <div className="flex items-center justify-between border-b border-[#334155] pb-3">
          <div className="flex items-center gap-2 text-white font-bold text-sm font-heading">
            <Building2 className="w-4 h-4 text-[#FDDE12]" />
            <span>1. Datos del Solicitante y Empresa Titular</span>
          </div>
          <span className="text-[10px] text-slate-400 font-mono">
            NIT: <strong className="text-slate-300">{company.nit || 's/n'}</strong>
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
          <div>
            <label className="block text-slate-300 font-medium mb-1.5">
              Empresa Titular <span className="text-slate-500">(Inmutable)</span>
            </label>
            <div className="w-full bg-[#0F172A] border border-[#334155] rounded-xl px-3.5 py-2.5 text-slate-300 font-semibold flex items-center justify-between">
              <span className="truncate">{companyDisplayName}</span>
              <span title="Identidad Corporativa Validada" className="flex items-center">
                <ShieldCheck className="w-4 h-4 text-emerald-400 flex-shrink-0" />
              </span>
            </div>
          </div>

          <div>
            <label htmlFor="requester-person" className="block text-slate-300 font-medium mb-1.5">
              Nombre de la Persona Solicitante <span className="text-rose-400">*</span>
            </label>
            <input
              id="requester-person"
              type="text"
              required
              placeholder="Ej. Ing. Juan Pérez"
              value={requesterPerson}
              onChange={(e) => {
                setRequesterPerson(e.target.value);
                if (fieldErrors.requesterPerson) {
                  setFieldErrors((prev) => ({ ...prev, requesterPerson: undefined }));
                }
              }}
              className={`w-full bg-[#0F172A] border ${
                fieldErrors.requesterPerson ? 'border-rose-500' : 'border-[#334155]'
              } rounded-xl px-3.5 py-2.5 text-white placeholder-slate-500 focus:outline-none focus:border-[#FDDE12] transition-colors`}
            />
            {fieldErrors.requesterPerson && (
              <p className="text-rose-400 text-[11px] flex items-center gap-1 mt-1">
                <AlertCircle className="w-3.5 h-3.5 flex-shrink-0" />
                <span>{fieldErrors.requesterPerson}</span>
              </p>
            )}
          </div>
        </div>

        {/* Contact Presets (if company has registered contacts) */}
        {contacts.length > 0 && (
          <div className="pt-1">
            <span className="text-[11px] text-slate-400 block mb-1.5 font-medium">
              O seleccionar contacto registrado de la empresa:
            </span>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => handleSelectContact('')}
                className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors border ${
                  !selectedCustomerId
                    ? 'bg-[#FDDE12]/20 border-[#FDDE12]/40 text-[#FDDE12]'
                    : 'bg-[#0F172A] border-[#334155] text-slate-400 hover:text-white'
                }`}
              >
                👤 Yo ({userProfile?.full_name || 'En sesión'})
              </button>
              {contacts.map((contact) => (
                <button
                  key={contact.id}
                  type="button"
                  onClick={() => handleSelectContact(contact.id)}
                  className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors border flex items-center gap-1.5 ${
                    selectedCustomerId === contact.id
                      ? 'bg-[#FDDE12]/20 border-[#FDDE12]/40 text-[#FDDE12]'
                      : 'bg-[#0F172A] border-[#334155] text-slate-400 hover:text-white'
                  }`}
                >
                  <span>{contact.full_name}</span>
                  {contact.phone && <span className="text-[10px] text-slate-500 font-mono">({contact.phone})</span>}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Section 2: Tarifario Contractual & Destinos */}
      <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-5 space-y-4">
        <div className="flex items-center justify-between border-b border-[#334155] pb-3">
          <div className="flex items-center gap-2 text-white font-bold text-sm font-heading">
            <MapPin className="w-4 h-4 text-[#FDDE12]" />
            <span>2. Origen, Destino y Tarifario Contractual</span>
          </div>
          {sortedDestinations.length > 0 ? (
            <span className="text-[10px] text-emerald-400 bg-emerald-500/10 border border-emerald-500/30 px-2 py-0.5 rounded-full font-semibold">
              {sortedDestinations.length} {sortedDestinations.length === 1 ? 'ruta en convenio' : 'rutas en convenio'}
            </span>
          ) : (
            <span className="text-[10px] text-amber-400 bg-amber-500/10 border border-amber-500/30 px-2 py-0.5 rounded-full font-semibold">
              Tarifario abierto
            </span>
          )}
        </div>

        {/* Contractual Route Compact Selector - ALWAYS VISIBLE */}
        <div className="space-y-1.5 text-xs">
          <label htmlFor="destination-route-select" className="block text-slate-300 font-medium">
            Ruta del Tarifario Corporativo:
          </label>
          <div className="relative">
            <select
              id="destination-route-select"
              value={selectedDestinationId}
              onChange={(e) => handleDestinationSelect(e.target.value)}
              className="w-full bg-[#0F172A] border border-[#334155] rounded-xl px-3.5 py-2.5 text-white focus:outline-none focus:border-[#FDDE12] transition-colors text-xs font-medium cursor-pointer"
            >
              {sortedDestinations.map((dest) => (
                <option key={dest.id} value={dest.id} className="bg-[#0F172A] text-white">
                  {dest.label} — Bs. {Number(dest.base_fare).toFixed(2).replace('.', ',')}{dest.tariff_source === 'INHERITED' ? ' (Tarifa Matriz)' : ''}
                </option>
              ))}
              <option value="custom" className="bg-[#0F172A] text-amber-300 font-semibold">
                Otra ubicación (solicitar cotización)
              </option>
            </select>
          </div>
          {sortedDestinations.length === 0 ? (
            <div className="p-2.5 bg-slate-800/80 border border-[#334155] rounded-xl text-slate-300 text-xs flex items-center gap-2 mt-1">
              <Info className="w-4 h-4 text-amber-400 flex-shrink-0" />
              <span>
                Su empresa no registra rutas contractuales con tarifa fija. Seleccione <strong>Otra ubicación (solicitar cotización)</strong> para cotizar con Central.
              </span>
            </div>
          ) : isContractualRoute && currentDestination?.destination_address ? (
            <p className="text-[11px] text-slate-400 pl-1 pt-0.5 truncate">
              <span className="text-slate-500 font-semibold">Destino registrado:</span>{' '}
              <span className="text-slate-300">{currentDestination.destination_address}</span>
            </p>
          ) : null}
        </div>

        {/* Address Inputs */}
        <div className="space-y-4 text-xs pt-1">
          {/* Pickup Address */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label htmlFor="pickup-address" className="text-slate-300 font-medium flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-emerald-400 inline-block"></span>
                Dirección de Recojo (Origen) <span className="text-rose-400">*</span>
              </label>
              {company.address && (
                <button
                  type="button"
                  onClick={handleUseCompanyAddress}
                  className="text-[11px] text-[#FDDE12] hover:underline flex items-center gap-1"
                >
                  <span>Usar dirección fiscal</span>
                </button>
              )}
            </div>
            <input
              id="pickup-address"
              type="text"
              required
              placeholder="Ej. Calle Murillo #450, Edif. Torre Azul, Piso 3"
              value={pickupAddress}
              onChange={(e) => {
                setPickupAddress(e.target.value);
                if (fieldErrors.pickupAddress) {
                  setFieldErrors((prev) => ({ ...prev, pickupAddress: undefined }));
                }
              }}
              className={`w-full bg-[#0F172A] border ${
                fieldErrors.pickupAddress ? 'border-rose-500' : 'border-[#334155]'
              } rounded-xl px-3.5 py-2.5 text-white placeholder-slate-500 focus:outline-none focus:border-[#FDDE12] transition-colors`}
            />
            {fieldErrors.pickupAddress && (
              <p className="text-rose-400 text-[11px] flex items-center gap-1 mt-1">
                <AlertCircle className="w-3.5 h-3.5 flex-shrink-0" />
                <span>{fieldErrors.pickupAddress}</span>
              </p>
            )}
          </div>

          {/* Delivery Destination Address */}
          <div>
            <label htmlFor="destination-address" className="text-slate-300 font-medium mb-1.5 flex items-center justify-between">
              <span className="flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-rose-400 inline-block"></span>
                Dirección de Entrega (Destino) <span className="text-rose-400">*</span>
              </span>
              {isContractualRoute && (
                <span className="text-[10px] text-emerald-400 font-normal">
                  Ruta contractual: {currentDestination?.label}
                </span>
              )}
            </label>
            {isContractualRoute ? (
              <div className="space-y-1">
                <input
                  id="destination-address"
                  type="text"
                  readOnly
                  value={destinationAddress}
                  className="w-full bg-[#0F172A]/70 border border-[#334155] rounded-xl px-3.5 py-2.5 text-slate-300 text-xs font-medium cursor-not-allowed select-none"
                  title="Destino fijado por tarifario contractual."
                />
                <p className="text-[11px] text-slate-400 pl-0.5">
                  <span className="text-emerald-400 font-semibold">✓ Destino fijado por tarifario contractual.</span> Para otra dirección, elija <strong className="text-amber-300">Otra ubicación (solicitar cotización)</strong> en el menú de rutas.
                </p>
              </div>
            ) : (
              <div>
                <input
                  id="destination-address"
                  type="text"
                  required
                  placeholder="Ej. Av. Ballivián Calle 12, Calacoto, Sucursal Sur"
                  value={destinationAddress}
                  onChange={(e) => {
                    setDestinationAddress(e.target.value);
                    if (fieldErrors.destinationAddress) {
                      setFieldErrors((prev) => ({ ...prev, destinationAddress: undefined }));
                    }
                  }}
                  className={`w-full bg-[#0F172A] border ${
                    fieldErrors.destinationAddress ? 'border-rose-500' : 'border-[#334155]'
                  } rounded-xl px-3.5 py-2.5 text-white placeholder-slate-500 focus:outline-none focus:border-[#FDDE12] transition-colors`}
                />
                {fieldErrors.destinationAddress && (
                  <p className="text-rose-400 text-[11px] flex items-center gap-1 mt-1">
                    <AlertCircle className="w-3.5 h-3.5 flex-shrink-0" />
                    <span>{fieldErrors.destinationAddress}</span>
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Route Pricing Notice Badge */}
          {isContractualRoute ? (
            <div className="p-3 bg-emerald-500/10 border border-emerald-500/30 rounded-xl text-emerald-300 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0" />
                <span>
                  <strong>Tarifa fija por convenio:</strong> {currentDestination?.label}
                </span>
              </div>
              <span className="font-mono font-bold text-white text-xs">
                Bs. {contractualFare.toFixed(2)}
              </span>
            </div>
          ) : (
            <div className="p-3.5 bg-amber-500/10 border border-amber-500/30 rounded-xl text-amber-200 space-y-1">
              <div className="flex items-center gap-2 font-bold text-amber-300">
                <AlertTriangle className="w-4 h-4 text-amber-400 flex-shrink-0" />
                <span>Ruta fuera del tarifario contractual — Solicitud de Cotización</span>
              </div>
              <p className="text-[11px] text-amber-200/90 leading-relaxed pl-6">
                Esta solicitud se registrará como <strong>cotización pendiente de precio</strong>. Un operador de Central establecerá la tarifa antes de habilitar el despacho de la carrera.
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Section 3: Carga y Consignas de Entrega */}
      <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-5 space-y-4">
        <div className="flex items-center justify-between border-b border-[#334155] pb-3">
          <div className="flex items-center gap-2 text-white font-bold text-sm font-heading">
            <Package className="w-4 h-4 text-[#FDDE12]" />
            <span>3. Contenido del Envío y Destinatario</span>
          </div>
        </div>

        <div className="space-y-4 text-xs">
          {/* Cargo Type Select */}
          <div className="space-y-1.5">
            <label htmlFor="cargo-type-select" className="block text-slate-300 font-medium">
              Tipo de Carga / Encomienda <span className="text-rose-400">*</span>
            </label>
            <select
              id="cargo-type-select"
              value={cargoType}
              onChange={(e) => {
                setCargoType(e.target.value);
                if (fieldErrors.cargoDescription) {
                  setFieldErrors((prev) => ({ ...prev, cargoDescription: undefined }));
                }
              }}
              className="w-full bg-[#0F172A] border border-[#334155] rounded-xl px-3.5 py-2.5 text-white focus:outline-none focus:border-[#FDDE12] transition-colors text-xs font-medium cursor-pointer"
            >
              {CARGO_PRESETS.map((preset) => (
                <option key={preset} value={preset} className="bg-[#0F172A] text-white">
                  {preset}
                </option>
              ))}
            </select>
          </div>

          {/* Cargo Specific Description */}
          <div className="space-y-1.5">
            <label htmlFor="cargo-description" className="block text-slate-300 font-medium">
              Descripción Específica del Envío{' '}
              {cargoType === 'Otros' && (
                <span className="text-amber-400 font-semibold">(Obligatorio detallar para &quot;Otros&quot;)</span>
              )}
              <span className="text-rose-400">*</span>
            </label>
            <input
              id="cargo-description"
              type="text"
              required
              placeholder={
                cargoType === 'Otros'
                  ? 'Especifique obligatoriamente el tipo y contenido del paquete u objeto a transportar...'
                  : 'Ej. Facturas y contratos de compra, repuestos de bomba 2kg, medicamentos en cadena de frío...'
              }
              value={cargoDescription}
              onChange={(e) => {
                setCargoDescription(e.target.value);
                if (fieldErrors.cargoDescription) {
                  setFieldErrors((prev) => ({ ...prev, cargoDescription: undefined }));
                }
              }}
              className={`w-full bg-[#0F172A] border ${
                fieldErrors.cargoDescription ? 'border-rose-500' : 'border-[#334155]'
              } rounded-xl px-3.5 py-2.5 text-white placeholder-slate-500 focus:outline-none focus:border-[#FDDE12] transition-colors`}
            />
            {fieldErrors.cargoDescription && (
              <p className="text-rose-400 text-[11px] flex items-center gap-1 mt-1">
                <AlertCircle className="w-3.5 h-3.5 flex-shrink-0" />
                <span>{fieldErrors.cargoDescription}</span>
              </p>
            )}
          </div>

          {/* Persona que recibe e instrucciones de entrega (UNIFICADO) */}
          <div className="space-y-1.5">
            <label htmlFor="delivery-notes" className="block text-slate-300 font-medium">
              Persona que recibe e instrucciones de entrega <span className="text-rose-400">*</span>
            </label>
            <textarea
              id="delivery-notes"
              required
              rows={2}
              placeholder="Ej.: María López, 70000000. Entregar en recepción y llamar al llegar."
              value={deliveryNotes}
              onChange={(e) => {
                setDeliveryNotes(e.target.value);
                if (fieldErrors.deliveryNotes) {
                  setFieldErrors((prev) => ({ ...prev, deliveryNotes: undefined }));
                }
              }}
              className={`w-full bg-[#0F172A] border ${
                fieldErrors.deliveryNotes ? 'border-rose-500' : 'border-[#334155]'
              } rounded-xl px-3.5 py-2.5 text-white placeholder-slate-500 focus:outline-none focus:border-[#FDDE12] transition-colors resize-none text-xs`}
            />
            {fieldErrors.deliveryNotes && (
              <p className="text-rose-400 text-[11px] flex items-center gap-1 mt-1">
                <AlertCircle className="w-3.5 h-3.5 flex-shrink-0" />
                <span>{fieldErrors.deliveryNotes}</span>
              </p>
            )}
            <p className="text-[11px] text-slate-500">
              Indique en este único campo el nombre de la persona que recibe, teléfono de contacto y las indicaciones para la entrega.
            </p>
          </div>
        </div>
      </div>

      {/* Section 4: Motoqueros Favoritos (Conditional on company policy) */}
      {favoriteDriversEnabled && favoriteDrivers.length > 0 && (
        <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-[#334155] pb-3">
            <div className="flex items-center gap-2 text-white font-bold text-sm font-heading">
              <Star className="w-4 h-4 text-[#FDDE12]" />
              <span>4. Preferencia de Motoquero Favorito</span>
            </div>
            <span className="text-[10px] text-[#FDDE12] bg-[#FDDE12]/10 border border-[#FDDE12]/30 px-2 py-0.5 rounded-full font-semibold">
              Opcional
            </span>
          </div>

          <div className="space-y-2 text-xs">
            <label className="block text-slate-300 font-medium">
              Seleccionar chofer preferencial de la empresa:
            </label>
            <select
              value={preferredDriverId}
              onChange={(e) => setPreferredDriverId(e.target.value)}
              className="w-full bg-[#0F172A] border border-[#334155] rounded-xl px-3.5 py-2.5 text-white focus:outline-none focus:border-[#FDDE12] transition-colors"
            >
              <option value="">Sin preferencia (Asignación libre por Central)</option>
              {favoriteDrivers.map((fav) => {
                const movil = fav.driver?.movil_number || '?';
                const name = fav.driver?.profile?.full_name || 'Conductor';
                const status = fav.driver?.status || 'offline';
                const statusLabel =
                  status === 'available'
                    ? '🟢 Disponible'
                    : status === 'busy'
                    ? '🟡 En carrera'
                    : '⚪ Desconectado';

                return (
                  <option key={fav.driver_id} value={fav.driver_id}>
                    Móvil #{movil} — {name} ({statusLabel})
                  </option>
                );
              })}
            </select>
            <p className="text-[11px] text-slate-400">
              Si el motoquero no estuviera disponible al momento del despacho, la Central asignará automáticamente otro móvil libre sin demorar su servicio.
            </p>
          </div>
        </div>
      )}

      {/* Section 5: Forma de Pago & Tarifa Liquidada */}
      <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-5 space-y-4">
        <div className="flex items-center justify-between border-b border-[#334155] pb-3">
          <div className="flex items-center gap-2 text-white font-bold text-sm font-heading">
            <FileText className="w-4 h-4 text-[#FDDE12]" />
            <span>5. Forma de Pago y Liquidación</span>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          {/* Option Ticket */}
          <label
            className={`border rounded-2xl p-4 flex flex-col justify-between cursor-pointer transition-all ${
              paymentMethod === 'Ticket'
                ? 'bg-[#FDDE12]/10 border-[#FDDE12] shadow-md shadow-[#FDDE12]/5'
                : 'bg-[#0F172A] border-[#334155] hover:border-slate-500'
            } ${!ticketAllowed ? 'opacity-50 cursor-not-allowed' : ''}`}
          >
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-bold text-white text-sm">Ticket / Vale</span>
                <input
                  type="radio"
                  name="paymentMethod"
                  value="Ticket"
                  disabled={!ticketAllowed}
                  checked={paymentMethod === 'Ticket'}
                  onChange={() => {
                    setPaymentMethod('Ticket');
                    if (fieldErrors.paymentMethod) {
                      setFieldErrors((prev) => ({ ...prev, paymentMethod: undefined }));
                    }
                  }}
                  className="accent-[#FDDE12]"
                />
              </div>
              <p className="text-[11px] text-slate-300">
                Crédito corporativo con liquidación periódica mensual.
              </p>
            </div>
            <div className="mt-3 space-y-1">
              {ticketAllowed ? (
                <span className="text-[9px] font-bold text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 rounded-md flex items-center gap-1 w-fit">
                  <CheckCircle2 className="w-3 h-3" />{' '}
                  {contractResolution?.contract_source === 'INHERITED'
                    ? `Convenio Heredado de Matriz (${activeContract?.contract_number || contractResolution.contract_number || 'CC-OK'})`
                    : `Convenio Propio Activo (${activeContract?.contract_number || contractResolution?.contract_number || 'CC-OK'})`}
                </span>
              ) : (
                <span className="text-[9px] font-bold text-amber-400 bg-amber-400/10 px-2 py-0.5 rounded-md w-fit block">
                  Sin Convenio Activo
                </span>
              )}
              {ticketAllowed && contractResolution?.contract_status === 'expired_operative' && (
                <span className="text-[9px] font-semibold text-amber-300 bg-amber-500/10 border border-amber-500/30 px-2 py-0.5 rounded-md block w-fit">
                  Prórroga operativa activa ({contractResolution.warning_code})
                </span>
              )}
            </div>
          </label>

          {/* Option QR */}
          <label
            className={`border rounded-2xl p-4 flex flex-col justify-between cursor-pointer transition-all ${
              paymentMethod === 'QR'
                ? 'bg-[#FDDE12]/10 border-[#FDDE12] shadow-md shadow-[#FDDE12]/5'
                : 'bg-[#0F172A] border-[#334155] hover:border-slate-500'
            }`}
          >
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-bold text-white text-sm">Pago QR</span>
                <input
                  type="radio"
                  name="paymentMethod"
                  value="QR"
                  checked={paymentMethod === 'QR'}
                  onChange={() => {
                    setPaymentMethod('QR');
                    if (fieldErrors.paymentMethod) {
                      setFieldErrors((prev) => ({ ...prev, paymentMethod: undefined }));
                    }
                  }}
                  className="accent-[#FDDE12]"
                />
              </div>
              <p className="text-[11px] text-slate-300">
                Abono inmediato mediante código QR generado por el chofer al llegar.
              </p>
            </div>
            <div className="mt-3">
              <span className="text-[9px] font-bold text-sky-400 bg-sky-500/10 px-2 py-0.5 rounded-md w-fit block">
                Al Contado Express
              </span>
            </div>
          </label>

          {/* Option Cash */}
          <label
            className={`border rounded-2xl p-4 flex flex-col justify-between cursor-pointer transition-all ${
              paymentMethod === 'Efectivo'
                ? 'bg-[#FDDE12]/10 border-[#FDDE12] shadow-md shadow-[#FDDE12]/5'
                : 'bg-[#0F172A] border-[#334155] hover:border-slate-500'
            }`}
          >
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-bold text-white text-sm">Efectivo</span>
                <input
                  type="radio"
                  name="paymentMethod"
                  value="Efectivo"
                  checked={paymentMethod === 'Efectivo'}
                  onChange={() => {
                    setPaymentMethod('Efectivo');
                    if (fieldErrors.paymentMethod) {
                      setFieldErrors((prev) => ({ ...prev, paymentMethod: undefined }));
                    }
                  }}
                  className="accent-[#FDDE12]"
                />
              </div>
              <p className="text-[11px] text-slate-300">
                Abono en efectivo contra entrega directa en punto de recojo o destino.
              </p>
            </div>
            <div className="mt-3">
              <span className="text-[9px] font-bold text-slate-400 bg-slate-800 px-2 py-0.5 rounded-md w-fit block">
                Al Contado
              </span>
            </div>
          </label>
        </div>

        {fieldErrors.paymentMethod && (
          <p className="text-rose-400 text-[11px] flex items-center gap-1">
            <AlertCircle className="w-3.5 h-3.5 flex-shrink-0" />
            <span>{fieldErrors.paymentMethod}</span>
          </p>
        )}

        {/* Dynamic Pricing Summary Card */}
        <div className="bg-[#0F172A] border border-[#334155] rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <span className="text-[11px] font-bold text-slate-300 uppercase tracking-wider block">
              {isContractualRoute
                ? `Tarifa Pactada por Convenio: ${currentDestination?.label}`
                : 'Solicitud de Cotización — Fuera de Tarifario'}
            </span>
            <p className="text-[11px] text-slate-400 leading-relaxed">
              {isContractualRoute
                ? 'Precio contractual fijo acordado con MotoJAT para esta ruta.'
                : 'Esta solicitud se registrará como cotización pendiente. La Central de Operaciones cotizará el importe antes de habilitar el servicio.'}
            </p>
          </div>
          <div className="text-right">
            {isContractualRoute ? (
              <>
                <span className="text-2xl font-bold font-heading text-[#FDDE12]">
                  Bs. {contractualFare.toFixed(2)}
                </span>
                <span className="text-[10px] text-emerald-400 block font-semibold">Tarifa Pactada Fija</span>
              </>
            ) : (
              <>
                <span className="text-lg font-bold font-heading text-amber-400">
                  Por Cotizar
                </span>
                <span className="text-[10px] text-slate-400 block">Cotizada por Central</span>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Submission CTA */}
      <div className="flex flex-col sm:flex-row items-center justify-between gap-4 pt-2">
        <Link
          href="/company/account"
          className="w-full sm:w-auto px-5 py-3 rounded-2xl border border-[#334155] text-slate-300 hover:text-white hover:bg-slate-800 transition-colors text-xs font-semibold text-center"
        >
          Cancelar y Volver al Inicio
        </Link>

        <button
          type="submit"
          disabled={isSubmitting}
          className={`w-full sm:w-auto px-8 py-3.5 ${
            isContractualRoute
              ? 'bg-[#FDDE12] hover:bg-[#e2c60e] text-[#0F172A] shadow-[#FDDE12]/20'
              : 'bg-amber-400 hover:bg-amber-300 text-slate-950 shadow-amber-400/20'
          } font-bold rounded-2xl flex items-center justify-center gap-2.5 transition-all disabled:opacity-50 shadow-xl text-sm`}
        >
          {isSubmitting ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin text-current" />
              <span>
                {isContractualRoute ? 'Registrando Carrera...' : 'Enviando Solicitud de Cotización...'}
              </span>
            </>
          ) : isContractualRoute ? (
            <>
              <Bike className="w-5 h-5 text-[#0F172A]" />
              <span>Confirmar y Solicitar Carrera</span>
            </>
          ) : (
            <>
              <FileText className="w-5 h-5 text-slate-950" />
              <span>Solicitar Cotización</span>
            </>
          )}
        </button>
      </div>
    </form>
  );
}
