'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Bike,
  CheckCircle2,
  Clock,
  Eye,
  Filter,
  History,
  Loader2,
  MapPin,
  Phone,
  Search,
  ShieldCheck,
  User,
  X,
  XCircle,
} from 'lucide-react';

interface DriverRequestSummary {
  id: string;
  user_id: string;
  attempt_number: number;
  status: 'PENDING' | 'IN_REVIEW' | 'APPROVED' | 'REJECTED';
  full_name: string | null;
  national_id: string | null;
  phone: string | null;
  moto_brand: string | null;
  moto_model: string | null;
  moto_plate: string | null;
  submitted_at: string | null;
  reviewed_at: string | null;
  assigned_movil_number: number | null;
  created_at: string;
}

interface DriverRequestDetail extends DriverRequestSummary {
  birth_date: string | null;
  blood_type: string | null;
  moto_displacement_cc: number | null;
  emergency_contact_name: string | null;
  emergency_contact_phone: string | null;
  emergency_contact_relation: string | null;
  rejection_reason: string | null;
  reviewed_by: string | null;
}

interface DriverRequestHistoryItem {
  id: string;
  attempt_number: number;
  status: string;
  submitted_at: string | null;
  reviewed_at: string | null;
  rejection_reason: string | null;
  assigned_movil_number: number | null;
}

interface DetailResponse {
  request: DriverRequestDetail;
  history: DriverRequestHistoryItem[];
  availableZones: string[];
  attachments: {
    driverPhotoUrl: string | null;
    motoPhotoUrl: string | null;
    expiresInSeconds: number;
  };
}

const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  PENDING: { label: 'Pendiente', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30' },
  IN_REVIEW: { label: 'En Revisión', cls: 'bg-sky-500/15 text-sky-300 border-sky-500/30' },
  APPROVED: { label: 'Aprobada', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' },
  REJECTED: { label: 'Rechazada', cls: 'bg-rose-500/15 text-rose-300 border-rose-500/30' },
};

function formatDateLaPaz(iso: string | null): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('es-BO', { timeZone: 'America/La_Paz' });
  } catch {
    return iso;
  }
}

export default function DriverRequestsPanel() {
  const [requests, setRequests] = useState<DriverRequestSummary[]>([]);
  const [total, setTotal] = useState<number>(0);
  const [page, setPage] = useState<number>(1);
  const [statusFilter, setStatusFilter] = useState<string>('PENDING');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Detail modal
  const [detailOpen, setDetailOpen] = useState<boolean>(false);
  const [detailLoading, setDetailLoading] = useState<boolean>(false);
  const [detailData, setDetailData] = useState<DetailResponse | null>(null);

  // Approval / rejection form state
  const [selectedZone, setSelectedZone] = useState<string>('');
  const [customZone, setCustomZone] = useState<string>('');
  const [movilMode, setMovilMode] = useState<'auto' | 'manual'>('auto');
  const [manualMovil, setManualMovil] = useState<string>('');
  const [rejectReason, setRejectReason] = useState<string>('');
  const [confirmMode, setConfirmMode] = useState<'none' | 'approve' | 'reject'>('none');
  const [submittingAction, setSubmittingAction] = useState<boolean>(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const fetchRequests = useCallback(async () => {
    try {
      const params = new URLSearchParams({
        status: statusFilter,
        page: String(page),
        pageSize: '15',
      });
      if (searchQuery.trim()) {
        params.set('search', searchQuery.trim());
      }
      const res = await fetch(`/api/admin/driver-requests?${params.toString()}`);
      const json = await res.json().catch(() => ({}));
      if (res.status === 401) {
        setErrorMsg('Su sesión expiró. Recargue la página o inicie sesión nuevamente.');
        return;
      }
      if (!res.ok) {
        setErrorMsg(json.error || 'No se pudieron cargar las solicitudes.');
        return;
      }
      setRequests(json.requests || []);
      setTotal(json.total || 0);
    } catch {
      setErrorMsg('Error de red al consultar las solicitudes.');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, page, searchQuery]);

  useEffect(() => {
    let active = true;
    const params = new URLSearchParams({
      status: statusFilter,
      page: String(page),
      pageSize: '15',
    });
    if (searchQuery.trim()) {
      params.set('search', searchQuery.trim());
    }
    fetch(`/api/admin/driver-requests?${params.toString()}`)
      .then(async (res) => {
        const json = await res.json().catch(() => ({}));
        if (!active) return;
        if (res.status === 401) {
          setErrorMsg('Su sesión expiró. Recargue la página o inicie sesión nuevamente.');
          return;
        }
        if (!res.ok) {
          setErrorMsg(json.error || 'No se pudieron cargar las solicitudes.');
          return;
        }
        setRequests(json.requests || []);
        setTotal(json.total || 0);
      })
      .catch(() => {
        if (active) setErrorMsg('Error de red al consultar las solicitudes.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [statusFilter, page, searchQuery]);

  const openDetail = async (requestId: string) => {
    setDetailOpen(true);
    setDetailLoading(true);
    setDetailData(null);
    setModalError(null);
    setSelectedZone('');
    setCustomZone('');
    setMovilMode('auto');
    setManualMovil('');
    setRejectReason('');
    setConfirmMode('none');

    try {
      const res = await fetch(`/api/admin/driver-requests/${requestId}`);
      const json = await res.json().catch(() => ({}));
      if (res.status === 401) {
        setModalError('Su sesión expiró. Inicie sesión nuevamente.');
        return;
      }
      if (!res.ok) {
        setModalError(json.error || 'No se pudo cargar el detalle de la solicitud.');
        return;
      }
      setDetailData(json as DetailResponse);
    } catch {
      setModalError('Error de red al consultar el detalle.');
    } finally {
      setDetailLoading(false);
    }
  };

  const resolvedZone = selectedZone === '__CUSTOM__' ? customZone.trim() : selectedZone.trim();

  const handleApprove = async () => {
    if (!detailData || submittingAction) return;
    if (resolvedZone.length < 2) {
      setModalError('Debe seleccionar una zona operativa válida antes de aprobar.');
      return;
    }
    if (movilMode === 'manual') {
      const num = Number(manualMovil);
      if (!Number.isInteger(num) || num < 1) {
        setModalError('Ingrese un número de móvil válido (>= 1).');
        return;
      }
    }

    setSubmittingAction(true);
    setModalError(null);
    try {
      const res = await fetch(`/api/admin/driver-requests/${detailData.request.id}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          zone: resolvedZone,
          movil_mode: movilMode,
          movil_number: movilMode === 'manual' ? Number(manualMovil) : null,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setModalError(json.error || 'No se pudo aprobar la solicitud.');
        setConfirmMode('none');
        return;
      }
      setSuccessMsg(
        `Solicitud de ${detailData.request.full_name} aprobada. Móvil #${json.movil_number} asignado en zona ${json.zone} (estado inicial offline).`
      );
      setDetailOpen(false);
      await fetchRequests();
    } catch {
      setModalError('Error de red al aprobar la solicitud.');
    } finally {
      setSubmittingAction(false);
    }
  };

  const handleReject = async () => {
    if (!detailData || submittingAction) return;
    const trimmed = rejectReason.trim();
    if (trimmed.length < 10 || trimmed.length > 500) {
      setModalError('El motivo de rechazo debe tener entre 10 y 500 caracteres.');
      return;
    }

    setSubmittingAction(true);
    setModalError(null);
    try {
      const res = await fetch(`/api/admin/driver-requests/${detailData.request.id}/reject`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: trimmed }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setModalError(json.error || 'No se pudo rechazar la solicitud.');
        setConfirmMode('none');
        return;
      }
      setSuccessMsg(`Solicitud de ${detailData.request.full_name} rechazada.`);
      setDetailOpen(false);
      await fetchRequests();
    } catch {
      setModalError('Error de red al rechazar la solicitud.');
    } finally {
      setSubmittingAction(false);
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / 15));

  return (
    <div className="space-y-4 sm:space-y-6">
      {errorMsg && (
        <div className="p-4 bg-rose-950/80 border border-rose-800 text-rose-200 rounded-xl text-xs flex items-center justify-between">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-400 flex-shrink-0" />
            <span>{errorMsg}</span>
          </div>
          <button onClick={() => setErrorMsg(null)} className="text-rose-400 hover:text-rose-200">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {successMsg && (
        <div className="p-4 bg-emerald-950/80 border border-emerald-800 text-emerald-200 rounded-xl text-xs flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0" />
            <span>{successMsg}</span>
          </div>
          <button onClick={() => setSuccessMsg(null)} className="text-emerald-400 hover:text-emerald-200">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Filtros y búsqueda */}
      <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-5 shadow-lg flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => {
              setPage(1);
              setSearchQuery(e.target.value);
            }}
            placeholder="Buscar por nombre, CI, teléfono o placa..."
            className="w-full bg-[#0F172A] border border-[#334155] text-slate-100 text-xs rounded-xl pl-9 pr-4 py-2.5 focus:outline-none focus:border-[#FDDE12]"
          />
        </div>

        <div className="flex items-center gap-2 bg-[#0F172A] border border-[#334155] px-3 py-1.5 rounded-xl">
          <Filter className="w-3.5 h-3.5 text-slate-400" />
          <span className="text-xs text-slate-400 font-medium">Estado:</span>
          <select
            value={statusFilter}
            onChange={(e) => {
              setPage(1);
              setStatusFilter(e.target.value);
            }}
            className="bg-transparent text-xs font-semibold text-slate-200 focus:outline-none cursor-pointer"
          >
            <option value="PENDING" className="bg-[#1E293B]">Pendientes</option>
            <option value="IN_REVIEW" className="bg-[#1E293B]">En Revisión</option>
            <option value="APPROVED" className="bg-[#1E293B]">Aprobadas</option>
            <option value="REJECTED" className="bg-[#1E293B]">Rechazadas</option>
            <option value="ALL" className="bg-[#1E293B]">Todas</option>
          </select>
        </div>
      </div>

      {/* Tabla de solicitudes */}
      <div className="bg-[#1E293B] border border-[#334155] rounded-2xl shadow-xl overflow-hidden">
        {loading ? (
          <div className="py-16 flex flex-col items-center justify-center gap-3 text-slate-400 text-xs">
            <Loader2 className="w-6 h-6 animate-spin text-[#FDDE12]" />
            <span>Cargando solicitudes de motoqueros...</span>
          </div>
        ) : requests.length === 0 ? (
          <div className="py-14 text-center text-slate-400 text-xs">
            No se encontraron solicitudes con los filtros actuales.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#334155] bg-[#0F172A]/60 text-[11px] font-heading uppercase tracking-wider text-slate-400">
                  <th className="py-3.5 px-4">Solicitante</th>
                  <th className="py-3.5 px-4">CI</th>
                  <th className="py-3.5 px-4">Teléfono</th>
                  <th className="py-3.5 px-4">Moto / Placa</th>
                  <th className="py-3.5 px-4">Intento</th>
                  <th className="py-3.5 px-4">Fecha Envío</th>
                  <th className="py-3.5 px-4">Estado</th>
                  <th className="py-3.5 px-4 text-right">Acción</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#334155]/60 text-xs">
                {requests.map((item) => {
                  const badge = STATUS_BADGE[item.status] || STATUS_BADGE.PENDING;
                  return (
                    <tr key={item.id} className="hover:bg-[#0F172A]/40 transition-colors">
                      <td className="py-3.5 px-4 font-medium text-white">{item.full_name || '—'}</td>
                      <td className="py-3.5 px-4 text-slate-300 font-mono">{item.national_id || '—'}</td>
                      <td className="py-3.5 px-4 text-slate-300">{item.phone || '—'}</td>
                      <td className="py-3.5 px-4 text-slate-300">
                        {item.moto_brand || ''} {item.moto_model || ''}{' '}
                        {item.moto_plate ? (
                          <span className="ml-1 px-1.5 py-0.5 rounded bg-[#0F172A] border border-[#334155] font-mono text-[11px] text-[#FDDE12]">
                            {item.moto_plate}
                          </span>
                        ) : null}
                      </td>
                      <td className="py-3.5 px-4 text-slate-300">#{item.attempt_number}</td>
                      <td className="py-3.5 px-4 text-slate-400">{formatDateLaPaz(item.submitted_at)}</td>
                      <td className="py-3.5 px-4">
                        <span className={`inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-semibold border ${badge.cls}`}>
                          {badge.label}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => openDetail(item.id)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#334155] hover:bg-slate-600 text-slate-100 text-xs font-medium transition-colors"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Revisar</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Paginación */}
        {total > 15 && (
          <div className="px-4 py-3 border-t border-[#334155] flex items-center justify-between text-xs text-slate-400">
            <span>
              Página {page} de {totalPages} ({total} solicitudes)
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-3 py-1.5 rounded-lg bg-[#0F172A] border border-[#334155] disabled:opacity-40"
              >
                Anterior
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="px-3 py-1.5 rounded-lg bg-[#0F172A] border border-[#334155] disabled:opacity-40"
              >
                Siguiente
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Modal de Detalle y Resolución */}
      {detailOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6">
          <div className="bg-[#1E293B] border border-[#334155] rounded-2xl w-full max-w-4xl max-h-[92vh] overflow-y-auto shadow-2xl">
            <div className="sticky top-0 z-10 bg-[#1E293B] px-6 py-4 border-b border-[#334155] flex items-center justify-between">
              <div className="flex items-center gap-3">
                <ShieldCheck className="w-5 h-5 text-[#FDDE12]" />
                <div>
                  <h3 className="text-sm font-bold text-white font-heading">
                    Revisión de Solicitud de Motoquero
                  </h3>
                  {detailData && (
                    <p className="text-[11px] text-slate-400">
                      Intento #{detailData.request.attempt_number} · Enviado {formatDateLaPaz(detailData.request.submitted_at)}
                    </p>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDetailOpen(false)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-6">
              {modalError && (
                <div className="p-3 bg-rose-950/80 border border-rose-800 text-rose-200 rounded-xl text-xs flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-400 flex-shrink-0" />
                  <span>{modalError}</span>
                </div>
              )}

              {detailLoading || !detailData ? (
                <div className="py-16 flex flex-col items-center gap-3 text-slate-400 text-xs">
                  <Loader2 className="w-6 h-6 animate-spin text-[#FDDE12]" />
                  <span>Cargando expediente y fotografías firmadas...</span>
                </div>
              ) : (
                <>
                  {/* Bloques de información */}
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div className="bg-[#0F172A] border border-[#334155] rounded-xl p-4 space-y-2 text-xs">
                      <div className="flex items-center gap-2 text-[#FDDE12] font-heading font-semibold uppercase text-[11px]">
                        <User className="w-3.5 h-3.5" />
                        <span>Información Personal</span>
                      </div>
                      <p><span className="text-slate-400">Nombre:</span> <strong className="text-white">{detailData.request.full_name}</strong></p>
                      <p><span className="text-slate-400">CI:</span> <span className="text-slate-200 font-mono">{detailData.request.national_id}</span></p>
                      <p><span className="text-slate-400">Nacimiento:</span> <span className="text-slate-200">{detailData.request.birth_date}</span></p>
                      <p><span className="text-slate-400">Teléfono:</span> <span className="text-slate-200">{detailData.request.phone}</span></p>
                      <p><span className="text-slate-400">Tipo de sangre:</span> <span className="text-rose-300 font-semibold">{detailData.request.blood_type}</span></p>
                    </div>

                    <div className="bg-[#0F172A] border border-[#334155] rounded-xl p-4 space-y-2 text-xs">
                      <div className="flex items-center gap-2 text-[#FDDE12] font-heading font-semibold uppercase text-[11px]">
                        <Bike className="w-3.5 h-3.5" />
                        <span>Motocicleta</span>
                      </div>
                      <p><span className="text-slate-400">Marca:</span> <span className="text-slate-200">{detailData.request.moto_brand}</span></p>
                      <p><span className="text-slate-400">Modelo:</span> <span className="text-slate-200">{detailData.request.moto_model}</span></p>
                      <p><span className="text-slate-400">Cilindrada:</span> <span className="text-slate-200">{detailData.request.moto_displacement_cc} cc</span></p>
                      <p><span className="text-slate-400">Placa:</span> <span className="text-[#FDDE12] font-mono font-bold">{detailData.request.moto_plate}</span></p>
                    </div>

                    <div className="bg-[#0F172A] border border-[#334155] rounded-xl p-4 space-y-2 text-xs">
                      <div className="flex items-center gap-2 text-[#FDDE12] font-heading font-semibold uppercase text-[11px]">
                        <Phone className="w-3.5 h-3.5" />
                        <span>Contacto de Emergencia</span>
                      </div>
                      <p><span className="text-slate-400">Nombre:</span> <span className="text-slate-200">{detailData.request.emergency_contact_name}</span></p>
                      <p><span className="text-slate-400">Teléfono:</span> <span className="text-slate-200">{detailData.request.emergency_contact_phone}</span></p>
                      <p><span className="text-slate-400">Parentesco:</span> <span className="text-slate-200">{detailData.request.emergency_contact_relation}</span></p>
                    </div>
                  </div>

                  {/* Documentación Fotográfica Privada (Signed URLs 90s) */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <h4 className="text-xs font-heading uppercase text-slate-300 font-semibold">
                        Documentación Fotográfica (Enlaces temporales privados)
                      </h4>
                      <span className="text-[11px] text-slate-500">Vigencia: {detailData.attachments.expiresInSeconds}s</span>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="bg-[#0F172A] border border-[#334155] rounded-xl p-3 space-y-2">
                        <p className="text-[11px] text-slate-400 font-medium">Fotografía del Conductor</p>
                        {detailData.attachments.driverPhotoUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={detailData.attachments.driverPhotoUrl}
                            alt="Fotografía del conductor"
                            referrerPolicy="no-referrer"
                            className="w-full h-56 object-contain rounded-lg bg-black/40"
                          />
                        ) : (
                          <div className="h-40 flex items-center justify-center text-xs text-slate-500">Sin fotografía disponible</div>
                        )}
                      </div>
                      <div className="bg-[#0F172A] border border-[#334155] rounded-xl p-3 space-y-2">
                        <p className="text-[11px] text-slate-400 font-medium">Fotografía de la Motocicleta</p>
                        {detailData.attachments.motoPhotoUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={detailData.attachments.motoPhotoUrl}
                            alt="Fotografía de la motocicleta"
                            referrerPolicy="no-referrer"
                            className="w-full h-56 object-contain rounded-lg bg-black/40"
                          />
                        ) : (
                          <div className="h-40 flex items-center justify-center text-xs text-slate-500">Sin fotografía disponible</div>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Historial de Intentos */}
                  {detailData.history.length > 0 && (
                    <div className="bg-[#0F172A] border border-[#334155] rounded-xl p-4 space-y-2">
                      <div className="flex items-center gap-2 text-xs font-heading uppercase text-slate-300 font-semibold">
                        <History className="w-3.5 h-3.5 text-[#FDDE12]" />
                        <span>Historial de Intentos ({detailData.history.length})</span>
                      </div>
                      <div className="space-y-2">
                        {detailData.history.map((h) => (
                          <div key={h.id} className="text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-1 border-b border-[#334155]/50 pb-2 last:border-0 last:pb-0">
                            <span className="text-slate-200 font-medium">
                              Intento #{h.attempt_number} — {STATUS_BADGE[h.status]?.label || h.status}
                              {h.assigned_movil_number ? ` (Móvil #${h.assigned_movil_number})` : ''}
                            </span>
                            <span className="text-[11px] text-slate-400">
                              <Clock className="w-3 h-3 inline mr-1" />
                              {formatDateLaPaz(h.reviewed_at || h.submitted_at)}
                            </span>
                            {h.rejection_reason && (
                              <span className="text-[11px] text-rose-300">Motivo: {h.rejection_reason}</span>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Acciones de Aprobación / Rechazo */}
                  {(detailData.request.status === 'PENDING' || detailData.request.status === 'IN_REVIEW') && (
                    <div className="border-t border-[#334155] pt-5 space-y-4">
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {/* Bloque Aprobar */}
                        <div className="bg-[#0F172A] border border-emerald-900/50 rounded-xl p-4 space-y-3">
                          <h5 className="text-xs font-heading uppercase font-bold text-emerald-300 flex items-center gap-2">
                            <MapPin className="w-4 h-4" />
                            <span>Aprobación y Asignación (D-063)</span>
                          </h5>

                          <div>
                            <label className="block text-[11px] text-slate-300 mb-1">
                              Zona Operativa * (selección obligatoria)
                            </label>
                            <select
                              value={selectedZone}
                              onChange={(e) => setSelectedZone(e.target.value)}
                              className="w-full bg-[#1E293B] border border-[#334155] text-slate-100 text-xs rounded-lg px-3 py-2"
                            >
                              <option value="">— Seleccione una zona —</option>
                              {detailData.availableZones.map((z) => (
                                <option key={z} value={z}>{z}</option>
                              ))}
                              <option value="__CUSTOM__">Otra zona...</option>
                            </select>
                            {selectedZone === '__CUSTOM__' && (
                              <input
                                type="text"
                                value={customZone}
                                onChange={(e) => setCustomZone(e.target.value)}
                                placeholder="Ingrese nombre exacto de zona..."
                                className="mt-2 w-full bg-[#1E293B] border border-[#334155] text-slate-100 text-xs rounded-lg px-3 py-2"
                              />
                            )}
                          </div>

                          <div className="grid grid-cols-2 gap-2">
                            <div>
                              <label className="block text-[11px] text-slate-300 mb-1">Asignación Móvil</label>
                              <select
                                value={movilMode}
                                onChange={(e) => setMovilMode(e.target.value as 'auto' | 'manual')}
                                className="w-full bg-[#1E293B] border border-[#334155] text-slate-100 text-xs rounded-lg px-3 py-2"
                              >
                                <option value="auto">Automática (D-063)</option>
                                <option value="manual">Manual</option>
                              </select>
                            </div>
                            {movilMode === 'manual' && (
                              <div>
                                <label className="block text-[11px] text-slate-300 mb-1">Número de Móvil</label>
                                <input
                                  type="number"
                                  min={1}
                                  value={manualMovil}
                                  onChange={(e) => setManualMovil(e.target.value)}
                                  className="w-full bg-[#1E293B] border border-[#334155] text-slate-100 text-xs rounded-lg px-3 py-2"
                                />
                              </div>
                            )}
                          </div>

                          {confirmMode === 'approve' ? (
                            <div className="p-3 bg-emerald-950/60 border border-emerald-700 rounded-lg space-y-2">
                              <p className="text-[11px] text-emerald-200">
                                ¿Confirmar aprobación de <strong>{detailData.request.full_name}</strong> en zona <strong>{resolvedZone}</strong>? El conductor iniciará en estado <strong>offline</strong>.
                              </p>
                              <div className="flex gap-2">
                                <button
                                  type="button"
                                  disabled={submittingAction}
                                  onClick={handleApprove}
                                  className="flex-1 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-[#0F172A] font-bold text-xs disabled:opacity-50"
                                >
                                  {submittingAction ? 'Aprobando...' : 'Confirmar Aprobación'}
                                </button>
                                <button
                                  type="button"
                                  disabled={submittingAction}
                                  onClick={() => setConfirmMode('none')}
                                  className="px-3 py-2 rounded-lg bg-[#334155] text-slate-200 text-xs"
                                >
                                  Cancelar
                                </button>
                              </div>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={submittingAction || resolvedZone.length < 2}
                              onClick={() => {
                                setModalError(null);
                                setConfirmMode('approve');
                              }}
                              className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs uppercase font-heading disabled:opacity-40"
                            >
                              Aprobar Solicitud
                            </button>
                          )}
                        </div>

                        {/* Bloque Rechazar */}
                        <div className="bg-[#0F172A] border border-rose-900/50 rounded-xl p-4 space-y-3">
                          <h5 className="text-xs font-heading uppercase font-bold text-rose-300 flex items-center gap-2">
                            <XCircle className="w-4 h-4" />
                            <span>Rechazar Solicitud</span>
                          </h5>

                          <div>
                            <label className="block text-[11px] text-slate-300 mb-1">
                              Motivo obligatorio (mín. 10 caracteres)
                            </label>
                            <textarea
                              rows={3}
                              value={rejectReason}
                              onChange={(e) => setRejectReason(e.target.value)}
                              placeholder="Explique qué datos o fotografías deben corregirse..."
                              className="w-full bg-[#1E293B] border border-[#334155] text-slate-100 text-xs rounded-lg px-3 py-2"
                            />
                          </div>

                          {confirmMode === 'reject' ? (
                            <div className="p-3 bg-rose-950/60 border border-rose-700 rounded-lg space-y-2">
                              <p className="text-[11px] text-rose-200">
                                ¿Confirmar rechazo? El solicitante podrá ver este motivo y reenviar un nuevo intento.
                              </p>
                              <div className="flex gap-2">
                                <button
                                  type="button"
                                  disabled={submittingAction}
                                  onClick={handleReject}
                                  className="flex-1 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs disabled:opacity-50"
                                >
                                  {submittingAction ? 'Rechazando...' : 'Confirmar Rechazo'}
                                </button>
                                <button
                                  type="button"
                                  disabled={submittingAction}
                                  onClick={() => setConfirmMode('none')}
                                  className="px-3 py-2 rounded-lg bg-[#334155] text-slate-200 text-xs"
                                >
                                  Cancelar
                                </button>
                              </div>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={submittingAction || rejectReason.trim().length < 10}
                              onClick={() => {
                                setModalError(null);
                                setConfirmMode('reject');
                              }}
                              className="w-full py-2.5 rounded-xl bg-rose-700 hover:bg-rose-600 text-white font-bold text-xs uppercase font-heading disabled:opacity-40"
                            >
                              Rechazar Solicitud
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
