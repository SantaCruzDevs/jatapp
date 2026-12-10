'use client';

import React, { useMemo, useState } from 'react';
import {
  UserPlus,
  Copy,
  Check,
  XCircle,
  Clock,
  Users,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Pencil,
  Building2,
  Phone,
  Mail,
  X,
  ShieldCheck,
} from 'lucide-react';
import type {
  CompanyBranchOption,
  CompanyInvitationRow,
  CompanyMemberRow,
} from '@/lib/services/company-invitations';
import {
  getAccountStatusLabel,
  getCorporateRoleLabel,
  getInvitationStatusLabel,
} from '@/lib/i18n/corporate-labels';

interface Props {
  initialMembers: CompanyMemberRow[];
  initialInvitations: CompanyInvitationRow[];
  branches: CompanyBranchOption[];
  companyDisplayName: string;
}

export default function CompanyUsersClient({
  initialMembers,
  initialInvitations,
  branches,
  companyDisplayName,
}: Props) {
  const [members, setMembers] = useState<CompanyMemberRow[]>(initialMembers);
  const [invitations, setInvitations] = useState<CompanyInvitationRow[]>(initialInvitations);

  // Invitation form state
  const [email, setEmail] = useState('');
  const [invitedFullName, setInvitedFullName] = useState('');
  const [invitedPhone, setInvitedPhone] = useState('');
  const [role, setRole] = useState<'REQUESTER' | 'PRIMARY_ADMIN'>('REQUESTER');
  const [selectedBranches, setSelectedBranches] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [issuedUrl, setIssuedUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // Edit modal state (REQUESTER only)
  const [editingMember, setEditingMember] = useState<CompanyMemberRow | null>(null);
  const [editFullName, setEditFullName] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editBranchIds, setEditBranchIds] = useState<string[]>([]);
  const [editIsActive, setEditIsActive] = useState(true);
  const [editReason, setEditReason] = useState('');
  const [confirmingSave, setConfirmingSave] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);
  const [editErrorMsg, setEditErrorMsg] = useState<string | null>(null);

  const branchMap = useMemo(() => {
    const map = new Map<string, CompanyBranchOption>();
    for (const b of branches) {
      map.set(b.id, b);
    }
    return map;
  }, [branches]);

  async function refreshList() {
    const res = await fetch('/api/company/invitations', { method: 'GET' });
    if (res.ok) {
      const data = await res.json();
      setMembers(data.members || []);
      setInvitations(data.invitations || []);
    }
  }

  function toggleBranch(branchId: string) {
    setSelectedBranches((prev) =>
      prev.includes(branchId) ? prev.filter((id) => id !== branchId) : [...prev, branchId]
    );
  }

  function toggleEditBranch(branchId: string) {
    setConfirmingSave(false);
    setEditBranchIds((prev) =>
      prev.includes(branchId) ? prev.filter((id) => id !== branchId) : [...prev, branchId]
    );
  }

  function openEditModal(member: CompanyMemberRow) {
    if (member.corporate_role !== 'REQUESTER') return;
    setEditingMember(member);
    setEditFullName(member.full_name || '');
    setEditPhone(member.phone || '');
    setEditBranchIds(member.branches.map((b) => b.branch_company_id));
    setEditIsActive(member.is_active);
    setEditReason('');
    setConfirmingSave(false);
    setEditErrorMsg(null);
  }

  function closeEditModal() {
    if (savingEdit) return;
    setEditingMember(null);
    setConfirmingSave(false);
    setEditErrorMsg(null);
  }

  async function handleInvite(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    setIssuedUrl(null);
    setCopied(false);

    if (!email.trim()) {
      setErrorMsg('Ingrese el correo electrónico del usuario a invitar.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/company/invitations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          invited_email: email.trim(),
          invited_full_name: invitedFullName.trim() || null,
          invited_phone: invitedPhone.trim() || null,
          corporate_role: role,
          branch_ids: role === 'REQUESTER' ? selectedBranches : [],
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorMsg(data.error || 'No se pudo emitir la invitación.');
        return;
      }

      const origin = typeof window !== 'undefined' ? window.location.origin : '';
      setIssuedUrl(`${origin}${data.invitation.invite_path}`);
      setEmail('');
      setInvitedFullName('');
      setInvitedPhone('');
      setSelectedBranches([]);
      await refreshList();
    } catch {
      setErrorMsg('Error de red al emitir la invitación.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRevoke(invitationId: string) {
    setErrorMsg(null);
    setSuccessMsg(null);
    setRevokingId(invitationId);
    try {
      const res = await fetch(`/api/company/invitations/${invitationId}`, {
        method: 'DELETE',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorMsg(data.error || 'No se pudo revocar la invitación.');
        return;
      }
      setSuccessMsg('Invitación revocada correctamente.');
      await refreshList();
    } catch {
      setErrorMsg('Error de red al revocar la invitación.');
    } finally {
      setRevokingId(null);
    }
  }

  async function handleEditSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingMember || savingEdit) return;
    setEditErrorMsg(null);

    const cleanName = editFullName.trim();
    if (!cleanName) {
      setEditErrorMsg('El nombre completo es obligatorio.');
      return;
    }

    if (!confirmingSave) {
      setConfirmingSave(true);
      return;
    }

    setSavingEdit(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await fetch(`/api/company/users/${editingMember.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          full_name: cleanName,
          phone: editPhone.trim() || null,
          branch_ids: editIsActive ? editBranchIds : [],
          is_active: editIsActive,
          reason: editReason.trim() || null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setEditErrorMsg(data.error || 'No se pudo actualizar el solicitante.');
        setConfirmingSave(false);
        return;
      }

      await refreshList();
      setSuccessMsg(`Datos de ${cleanName} actualizados correctamente.`);
      setEditingMember(null);
      setConfirmingSave(false);
    } catch {
      setEditErrorMsg('Error de red al guardar los cambios.');
      setConfirmingSave(false);
    } finally {
      setSavingEdit(false);
    }
  }

  async function handleCopy() {
    if (!issuedUrl) return;
    await navigator.clipboard.writeText(issuedUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  const isDeactivating = Boolean(editingMember && editingMember.is_active && !editIsActive);

  return (
    <div className="space-y-6">
      {errorMsg && (
        <div role="alert" className="bg-rose-500/10 border border-rose-500/30 rounded-xl p-4 flex items-start gap-3 text-xs text-rose-200">
          <AlertTriangle className="w-4 h-4 text-rose-400 flex-shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      {successMsg && (
        <div role="status" className="bg-emerald-500/10 border border-emerald-500/30 rounded-xl p-4 flex items-start gap-3 text-xs text-emerald-200">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0 mt-0.5" />
          <span>{successMsg}</span>
        </div>
      )}

      {issuedUrl && (
        <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-2xl p-5 space-y-3">
          <div className="flex items-center gap-2 text-emerald-300 text-xs font-bold">
            <CheckCircle2 className="w-4 h-4 text-emerald-400" />
            <span>Invitación emitida (vigencia 72 horas, un solo uso)</span>
          </div>
          <p className="text-[11px] text-slate-300">
            Comparta este enlace de un solo uso con el destinatario. Por seguridad, el enlace no se vuelve a mostrar después de cerrar esta vista:
          </p>
          <div className="flex items-center gap-2">
            <input
              type="text"
              readOnly
              value={issuedUrl}
              aria-label="Enlace de invitación"
              className="flex-1 bg-[#0F172A] border border-[#334155] rounded-lg px-3 py-2 text-xs text-sky-300 font-mono"
            />
            <button
              type="button"
              onClick={handleCopy}
              className="px-3 py-2 rounded-lg bg-[#FDDE12] text-slate-950 font-bold text-xs flex items-center gap-1.5 hover:bg-[#FDDE12]/90"
            >
              {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'Copiado' : 'Copiar'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Invite Form */}
      <form
        onSubmit={handleInvite}
        className="bg-[#1E293B] border border-[#334155] rounded-2xl p-6 space-y-4"
      >
        <div className="flex items-center gap-2 border-b border-[#334155] pb-3">
          <UserPlus className="w-4 h-4 text-[#FDDE12]" />
          <h3 className="text-sm font-bold text-white font-heading uppercase tracking-wider">
            Invitar Usuario Corporativo ({companyDisplayName})
          </h3>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label htmlFor="invite-email" className="text-xs font-semibold text-slate-300 block">
              Correo Electrónico del Invitado *
            </label>
            <input
              id="invite-email"
              name="invited_email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="solicitante@empresa.com"
              className="w-full bg-[#0F172A] border border-[#334155] rounded-xl px-3.5 py-2.5 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-[#FDDE12]"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="invite-role" className="text-xs font-semibold text-slate-300 block">
              Rol Corporativo *
            </label>
            <select
              id="invite-role"
              name="corporate_role"
              value={role}
              onChange={(e) => setRole(e.target.value as 'REQUESTER' | 'PRIMARY_ADMIN')}
              className="w-full bg-[#0F172A] border border-[#334155] rounded-xl px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-[#FDDE12]"
            >
              <option value="REQUESTER">{getCorporateRoleLabel('REQUESTER')}</option>
              <option value="PRIMARY_ADMIN">{getCorporateRoleLabel('PRIMARY_ADMIN')}</option>
            </select>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="invite-fullname" className="text-xs font-semibold text-slate-300 block">
              Nombre Completo (opcional)
            </label>
            <input
              id="invite-fullname"
              name="invited_full_name"
              type="text"
              maxLength={120}
              value={invitedFullName}
              onChange={(e) => setInvitedFullName(e.target.value)}
              placeholder="Ej. María Fernanda López"
              className="w-full bg-[#0F172A] border border-[#334155] rounded-xl px-3.5 py-2.5 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-[#FDDE12]"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="invite-phone" className="text-xs font-semibold text-slate-300 block">
              Teléfono (opcional)
            </label>
            <input
              id="invite-phone"
              name="invited_phone"
              type="tel"
              maxLength={30}
              value={invitedPhone}
              onChange={(e) => setInvitedPhone(e.target.value)}
              placeholder="Ej. 70012345"
              className="w-full bg-[#0F172A] border border-[#334155] rounded-xl px-3.5 py-2.5 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-[#FDDE12]"
            />
          </div>
        </div>

        {role === 'REQUESTER' && branches.length > 0 && (
          <div className="space-y-2">
            <span className="text-xs font-semibold text-slate-300 block">
              Unidades y Sucursales Autorizadas (opcional; si no selecciona sucursales operará desde la Matriz)
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {branches.map((b) => (
                <label
                  key={b.id}
                  className="flex items-center gap-2.5 bg-[#0F172A] border border-[#334155] rounded-xl px-3 py-2 text-xs text-slate-200 cursor-pointer hover:border-slate-500 transition-colors"
                >
                  <input
                    type="checkbox"
                    checked={selectedBranches.includes(b.id)}
                    onChange={() => toggleBranch(b.id)}
                    className="accent-[#FDDE12]"
                  />
                  <span>
                    {b.trade_name || b.business_name}{' '}
                    <span className="text-[10px] text-slate-400">
                      ({b.parent_company_id ? 'Sucursal' : 'Matriz'})
                    </span>
                  </span>
                </label>
              ))}
            </div>
          </div>
        )}

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={submitting}
            className="px-4 py-2.5 rounded-xl bg-[#FDDE12] text-slate-950 font-bold text-xs flex items-center gap-2 hover:bg-[#FDDE12]/90 disabled:opacity-50"
          >
            {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <UserPlus className="w-4 h-4" />}
            <span>{submitting ? 'Emitiendo...' : 'Emitir Invitación (72h)'}</span>
          </button>
        </div>
      </form>

      {/* Active Members List */}
      <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-6 space-y-4">
        <div className="flex items-center justify-between border-b border-[#334155] pb-3">
          <h3 className="text-sm font-bold text-white font-heading uppercase tracking-wider flex items-center gap-2">
            <Users className="w-4 h-4 text-emerald-400" />
            <span>Miembros de la Empresa ({members.length})</span>
          </h3>
        </div>
        <div className="space-y-2.5">
          {members.map((m) => (
            <div
              key={m.id}
              className="bg-[#0F172A] border border-[#334155] rounded-xl px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div className="space-y-1.5 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-xs font-bold text-white">
                    {m.full_name || 'Usuario corporativo'}
                  </p>
                  <span className="text-[10px] font-semibold text-sky-300 bg-sky-500/10 border border-sky-500/30 px-2 py-0.5 rounded-full">
                    {getCorporateRoleLabel(m.corporate_role)}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
                  {m.email && (
                    <span className="inline-flex items-center gap-1 font-mono">
                      <Mail className="w-3 h-3 text-slate-500" />
                      {m.email}
                    </span>
                  )}
                  {m.phone && (
                    <span className="inline-flex items-center gap-1 font-mono">
                      <Phone className="w-3 h-3 text-slate-500" />
                      {m.phone}
                    </span>
                  )}
                </div>

                {m.corporate_role === 'REQUESTER' && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    <Building2 className="w-3 h-3 text-slate-500" />
                    {m.branches && m.branches.length > 0 ? (
                      m.branches.map((cub) => {
                        const unit = branchMap.get(cub.branch_company_id);
                        return (
                          <span
                            key={cub.id}
                            className="text-[10px] text-slate-300 bg-slate-800 border border-slate-700 px-2 py-0.5 rounded-md"
                          >
                            {unit ? `${unit.trade_name || unit.business_name} (${unit.parent_company_id ? 'Sucursal' : 'Matriz'})` : 'Sucursal asignada'}
                          </span>
                        );
                      })
                    ) : (
                      <span className="text-[10px] text-slate-400 italic">
                        Operación directa desde Matriz
                      </span>
                    )}
                  </div>
                )}
              </div>

              <div className="flex items-center gap-2 self-start sm:self-center flex-shrink-0">
                <span
                  className={`text-[10px] font-semibold px-2.5 py-0.5 rounded-full border ${
                    m.is_active
                      ? 'text-emerald-400 bg-emerald-500/10 border-emerald-500/30'
                      : 'text-slate-400 bg-slate-800 border-slate-700'
                  }`}
                >
                  {getAccountStatusLabel(m.is_active)}
                </span>

                {m.corporate_role === 'REQUESTER' && (
                  <button
                    type="button"
                    onClick={() => openEditModal(m)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1E293B] border border-[#334155] hover:border-[#FDDE12]/70 text-[11px] font-semibold text-slate-200 hover:text-[#FDDE12] transition-colors"
                  >
                    <Pencil className="w-3 h-3" />
                    <span>Editar</span>
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Invitations List */}
      <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-6 space-y-4">
        <div className="flex items-center justify-between border-b border-[#334155] pb-3">
          <h3 className="text-sm font-bold text-white font-heading uppercase tracking-wider flex items-center gap-2">
            <Clock className="w-4 h-4 text-sky-400" />
            <span>Invitaciones Emitidas ({invitations.length})</span>
          </h3>
        </div>
        {invitations.length > 0 ? (
          <div className="space-y-2">
            {invitations.map((inv) => {
              const displayStatus = inv.status;

              return (
                <div
                  key={inv.id}
                  className="bg-[#0F172A] border border-[#334155] rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="space-y-0.5">
                    <p className="text-xs font-semibold text-white">
                      {inv.invited_full_name ? `${inv.invited_full_name} (${inv.invited_email})` : inv.invited_email}
                    </p>
                    <p className="text-[11px] text-slate-400">
                      Rol: {getCorporateRoleLabel(inv.corporate_role)}
                      {inv.invited_phone ? ` • Tel: ${inv.invited_phone}` : ''}
                      {' • Expira: '}
                      {new Date(inv.expires_at).toLocaleString('es-BO', { timeZone: 'America/La_Paz' })}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`text-[10px] font-semibold px-2.5 py-0.5 rounded-full border ${
                        displayStatus === 'ACCEPTED'
                          ? 'text-emerald-400 bg-emerald-500/10 border-emerald-500/30'
                          : displayStatus === 'PENDING'
                            ? 'text-amber-400 bg-amber-500/10 border-amber-500/30'
                            : 'text-rose-400 bg-rose-500/10 border-rose-500/30'
                      }`}
                    >
                      {getInvitationStatusLabel(displayStatus)}
                    </span>
                    {displayStatus === 'PENDING' && (
                      <button
                        type="button"
                        disabled={revokingId === inv.id}
                        onClick={() => handleRevoke(inv.id)}
                        className="px-2.5 py-1 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-300 text-[11px] font-semibold hover:bg-rose-500/20 flex items-center gap-1 disabled:opacity-50"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        <span>{revokingId === inv.id ? 'Revocando...' : 'Revocar'}</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="text-xs text-slate-400">No hay invitaciones registradas.</p>
        )}
      </div>

      {/* Edit REQUESTER Modal */}
      {editingMember && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-requester-title"
          className="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4"
        >
          <div className="bg-[#1E293B] border border-[#334155] rounded-2xl max-w-lg w-full shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-[#334155]">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[#FDDE12]" />
                <h4 id="edit-requester-title" className="text-sm font-bold text-white font-heading">
                  Editar {getCorporateRoleLabel('REQUESTER')}
                </h4>
              </div>
              <button
                type="button"
                onClick={closeEditModal}
                disabled={savingEdit}
                aria-label="Cerrar ventana"
                className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleEditSubmit} className="p-6 space-y-4 max-h-[80vh] overflow-y-auto">
              {editErrorMsg && (
                <div role="alert" className="bg-rose-500/10 border border-rose-500/30 rounded-xl p-3 flex items-start gap-2.5 text-xs text-rose-200">
                  <AlertTriangle className="w-4 h-4 text-rose-400 flex-shrink-0 mt-0.5" />
                  <span>{editErrorMsg}</span>
                </div>
              )}

              <div className="space-y-1.5">
                <label htmlFor="edit-email" className="text-xs font-semibold text-slate-300 block">
                  Correo Electrónico (solo lectura)
                </label>
                <input
                  id="edit-email"
                  type="email"
                  readOnly
                  value={editingMember.email || 'No disponible'}
                  className="w-full bg-[#0F172A]/60 border border-[#334155] rounded-xl px-3.5 py-2 text-xs text-slate-400 font-mono cursor-not-allowed"
                />
                <p className="text-[10px] text-slate-400">
                  El correo identifica la cuenta de acceso y no puede modificarse desde este módulo.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label htmlFor="edit-fullname" className="text-xs font-semibold text-slate-300 block">
                    Nombre Completo *
                  </label>
                  <input
                    id="edit-fullname"
                    name="full_name"
                    type="text"
                    required
                    maxLength={120}
                    value={editFullName}
                    onChange={(e) => {
                      setEditFullName(e.target.value);
                      setConfirmingSave(false);
                    }}
                    className="w-full bg-[#0F172A] border border-[#334155] rounded-xl px-3.5 py-2 text-xs text-white focus:outline-none focus:border-[#FDDE12]"
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="edit-phone" className="text-xs font-semibold text-slate-300 block">
                    Teléfono
                  </label>
                  <input
                    id="edit-phone"
                    name="phone"
                    type="tel"
                    maxLength={30}
                    value={editPhone}
                    onChange={(e) => {
                      setEditPhone(e.target.value);
                      setConfirmingSave(false);
                    }}
                    placeholder="Ej. 70012345"
                    className="w-full bg-[#0F172A] border border-[#334155] rounded-xl px-3.5 py-2 text-xs text-white focus:outline-none focus:border-[#FDDE12]"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <span className="text-xs font-semibold text-slate-300 block">
                  Estado de la Cuenta en {companyDisplayName}
                </span>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setEditIsActive(true);
                      setConfirmingSave(false);
                    }}
                    className={`px-3.5 py-2 rounded-xl text-xs font-semibold border transition-colors ${
                      editIsActive
                        ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-300'
                        : 'bg-[#0F172A] border-[#334155] text-slate-400 hover:text-white'
                    }`}
                  >
                    {getAccountStatusLabel(true)}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditIsActive(false);
                      setConfirmingSave(false);
                    }}
                    className={`px-3.5 py-2 rounded-xl text-xs font-semibold border transition-colors ${
                      !editIsActive
                        ? 'bg-rose-500/15 border-rose-500/50 text-rose-300'
                        : 'bg-[#0F172A] border-[#334155] text-slate-400 hover:text-white'
                    }`}
                  >
                    {getAccountStatusLabel(false)}
                  </button>
                </div>
              </div>

              {editIsActive && branches.length > 0 && (
                <div className="space-y-2">
                  <span className="text-xs font-semibold text-slate-300 block">
                    Sucursales / Unidades Autorizadas
                  </span>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-40 overflow-y-auto pr-1">
                    {branches.map((b) => (
                      <label
                        key={b.id}
                        className="flex items-center gap-2.5 bg-[#0F172A] border border-[#334155] rounded-xl px-3 py-2 text-xs text-slate-200 cursor-pointer hover:border-slate-500 transition-colors"
                      >
                        <input
                          type="checkbox"
                          checked={editBranchIds.includes(b.id)}
                          onChange={() => toggleEditBranch(b.id)}
                          className="accent-[#FDDE12]"
                        />
                        <span>
                          {b.trade_name || b.business_name}{' '}
                          <span className="text-[10px] text-slate-400">
                            ({b.parent_company_id ? 'Sucursal' : 'Matriz'})
                          </span>
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              {isDeactivating && (
                <div className="space-y-1.5">
                  <label htmlFor="edit-reason" className="text-xs font-semibold text-amber-300 block">
                    Motivo de desactivación (opcional)
                  </label>
                  <input
                    id="edit-reason"
                    name="reason"
                    type="text"
                    maxLength={240}
                    value={editReason}
                    onChange={(e) => setEditReason(e.target.value)}
                    placeholder="Ej. Cambio de personal o suspensión temporal"
                    className="w-full bg-[#0F172A] border border-amber-500/40 rounded-xl px-3.5 py-2 text-xs text-white focus:outline-none focus:border-amber-400"
                  />
                </div>
              )}

              {confirmingSave && (
                <div className={`rounded-xl p-3 text-xs border ${
                  isDeactivating
                    ? 'bg-rose-500/10 border-rose-500/40 text-rose-200'
                    : 'bg-amber-500/10 border-amber-500/40 text-amber-200'
                }`}>
                  {isDeactivating
                    ? `¿Confirma desactivar a ${editFullName.trim()}? Se revocará su acceso y sus asignaciones de sucursales activas en ${companyDisplayName}.`
                    : `¿Confirma guardar los cambios de ${editFullName.trim()}?`}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#334155]">
                <button
                  type="button"
                  onClick={closeEditModal}
                  disabled={savingEdit}
                  className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-medium transition-colors"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className={`px-4 py-2 rounded-xl font-bold text-xs flex items-center gap-2 transition-colors disabled:opacity-50 ${
                    isDeactivating && confirmingSave
                      ? 'bg-rose-500 hover:bg-rose-400 text-white'
                      : 'bg-[#FDDE12] hover:bg-[#FDDE12]/90 text-slate-950'
                  }`}
                >
                  {savingEdit && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>
                    {savingEdit
                      ? 'Guardando...'
                      : confirmingSave
                        ? isDeactivating
                          ? 'Confirmar Desactivación'
                          : 'Confirmar Cambios'
                        : 'Guardar Cambios'}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
