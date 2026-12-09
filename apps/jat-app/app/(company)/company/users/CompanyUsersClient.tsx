'use client';

import React, { useState } from 'react';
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
} from 'lucide-react';
import type {
  CompanyBranchOption,
  CompanyInvitationRow,
  CompanyMemberRow,
} from '@/lib/services/company-invitations';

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
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'REQUESTER' | 'PRIMARY_ADMIN'>('REQUESTER');
  const [selectedBranches, setSelectedBranches] = useState<string[]>(
    branches.length > 0 ? [branches[0].id] : []
  );
  const [submitting, setSubmitting] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [issuedUrl, setIssuedUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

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

  async function handleInvite(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setIssuedUrl(null);
    setCopied(false);

    if (!email.trim()) {
      setErrorMsg('Ingrese el correo electrónico del usuario a invitar.');
      return;
    }
    if (role === 'REQUESTER' && selectedBranches.length === 0) {
      setErrorMsg('Seleccione al menos una sucursal o matriz para el solicitante.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/company/invitations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          invited_email: email.trim(),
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
      await refreshList();
    } catch {
      setErrorMsg('Error de red al emitir la invitación.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRevoke(invitationId: string) {
    setErrorMsg(null);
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
      await refreshList();
    } catch {
      setErrorMsg('Error de red al revocar la invitación.');
    } finally {
      setRevokingId(null);
    }
  }

  async function handleCopy() {
    if (!issuedUrl) return;
    await navigator.clipboard.writeText(issuedUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div className="space-y-6">
      {errorMsg && (
        <div className="bg-rose-500/10 border border-rose-500/30 rounded-xl p-4 flex items-start gap-3 text-xs text-rose-200">
          <AlertTriangle className="w-4 h-4 text-rose-400 flex-shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      {issuedUrl && (
        <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-2xl p-5 space-y-3">
          <div className="flex items-center gap-2 text-emerald-300 text-xs font-bold">
            <CheckCircle2 className="w-4 h-4 text-emerald-400" />
            <span>Invitación emitida (vigencia 72 horas, un solo uso)</span>
          </div>
          <p className="text-[11px] text-slate-300">
            Comparta este enlace de un solo uso con el destinatario. Por seguridad, el token no se vuelve a mostrar después de cerrar esta vista:
          </p>
          <div className="flex items-center gap-2">
            <input
              type="text"
              readOnly
              value={issuedUrl}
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
            <label className="text-xs font-semibold text-slate-300 block">
              Correo Electrónico del Invitado
            </label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="solicitante@empresa.com"
              className="w-full bg-[#0F172A] border border-[#334155] rounded-xl px-3.5 py-2.5 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-[#FDDE12]"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-300 block">
              Rol Corporativo Permitido
            </label>
            <select
              value={role}
              onChange={(e) => setRole(e.target.value as 'REQUESTER' | 'PRIMARY_ADMIN')}
              className="w-full bg-[#0F172A] border border-[#334155] rounded-xl px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-[#FDDE12]"
            >
              <option value="REQUESTER">Solicitante (REQUESTER)</option>
              <option value="PRIMARY_ADMIN">Administrador Principal (PRIMARY_ADMIN)</option>
            </select>
          </div>
        </div>

        {role === 'REQUESTER' && branches.length > 0 && (
          <div className="space-y-2">
            <label className="text-xs font-semibold text-slate-300 block">
              Sucursales / Matriz Autorizadas
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {branches.map((b) => (
                <label
                  key={b.id}
                  className="flex items-center gap-2.5 bg-[#0F172A] border border-[#334155] rounded-xl px-3 py-2 text-xs text-slate-200 cursor-pointer"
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
        <div className="space-y-2">
          {members.map((m) => (
            <div
              key={m.id}
              className="bg-[#0F172A] border border-[#334155] rounded-xl px-4 py-3 flex items-center justify-between gap-3"
            >
              <div>
                <p className="text-xs font-semibold text-white">
                  {m.full_name || 'Usuario Corporativo'}
                </p>
                <p className="text-[11px] text-slate-400">
                  Rol: <span className="text-sky-400">{m.corporate_role}</span>
                </p>
              </div>
              <span
                className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                  m.is_active
                    ? 'text-emerald-400 bg-emerald-500/10 border-emerald-500/30'
                    : 'text-slate-400 bg-slate-800 border-slate-700'
                }`}
              >
                {m.is_active ? 'Activo' : 'Inactivo'}
              </span>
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
                  <div>
                    <p className="text-xs font-semibold text-white">{inv.invited_email}</p>
                    <p className="text-[11px] text-slate-400">
                      Rol: {inv.corporate_role} • Expira:{' '}
                      {new Date(inv.expires_at).toLocaleString()}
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
                      {displayStatus}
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
    </div>
  );
}
