'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ShieldCheck, AlertTriangle, Loader2, KeyRound, CheckCircle2 } from 'lucide-react';

/**
 * /auth/accept-invitation
 * H-35: Extracts #token=... exclusively from URL fragment, immediately strips the
 * fragment from browser history via history.replaceState, exchanges it for an
 * HttpOnly session cookie via POST /api/auth/invitation-session, and invokes
 * POST /api/auth/accept-invitation -> accept_company_invitation_atomic().
 */
export default function AcceptInvitationPage() {
  const router = useRouter();
  const [status, setStatus] = useState<'loading' | 'ready' | 'accepting' | 'accepted' | 'missing' | 'unauthenticated' | 'error'>('loading');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [assignedRole, setAssignedRole] = useState<string | null>(null);

  useEffect(() => {
    let active = true;

    async function bootstrapInvitationCookie() {
      try {
        const hash = window.location.hash || '';
        const params = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
        const fragmentToken = params.get('token')?.trim() || '';

        if (fragmentToken) {
          window.history.replaceState(null, '', window.location.pathname);

          const res = await fetch('/api/auth/invitation-session', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: fragmentToken }),
          });

          if (!res.ok) {
            const data = await res.json().catch(() => ({}));
            if (active) {
              setErrorMsg(data.error || 'Token de invitación inválido.');
              setStatus('error');
            }
            return;
          }

          if (active) setStatus('ready');
          return;
        }

        const checkRes = await fetch('/api/auth/invitation-session', { method: 'GET' });
        const checkData = await checkRes.json().catch(() => ({}));
        if (active) {
          setStatus(checkData.hasToken ? 'ready' : 'missing');
        }
      } catch {
        if (active) {
          setErrorMsg('No se pudo inicializar la sesión de invitación.');
          setStatus('error');
        }
      }
    }

    bootstrapInvitationCookie();
    return () => {
      active = false;
    };
  }, []);

  async function handleAccept() {
    setErrorMsg(null);
    setStatus('accepting');
    try {
      const res = await fetch('/api/auth/accept-invitation', {
        method: 'POST',
      });
      const data = await res.json().catch(() => ({}));

      if (res.status === 401) {
        setStatus('unauthenticated');
        return;
      }

      if (!res.ok) {
        setErrorMsg(data.error || 'No se pudo aceptar la invitación.');
        setStatus('error');
        return;
      }

      setAssignedRole(data.acceptance?.corporate_role || null);
      setStatus('accepted');
      setTimeout(() => {
        router.push('/company/account');
      }, 1500);
    } catch {
      setErrorMsg('Error de red al aceptar la invitación.');
      setStatus('error');
    }
  }

  return (
    <div className="min-h-screen bg-[#0F172A] flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-[#1E293B] border border-[#334155] rounded-2xl p-6 shadow-xl space-y-5">
        <div className="flex items-center gap-3">
          <div className="p-3 bg-sky-500/10 border border-sky-500/30 rounded-xl text-sky-400">
            <KeyRound className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-white font-heading">Invitación Corporativa</h1>
            <p className="text-xs text-slate-400">Portal Empresarial MotoJAT</p>
          </div>
        </div>

        {(status === 'loading' || status === 'accepting') && (
          <div className="flex items-center gap-2 text-xs text-slate-300 py-4">
            <Loader2 className="w-4 h-4 animate-spin text-[#FDDE12]" />
            <span>
              {status === 'accepting'
                ? 'Procesando aceptación de invitación...'
                : 'Verificando enlace seguro de invitación...'}
            </span>
          </div>
        )}

        {status === 'ready' && (
          <div className="space-y-4">
            <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-xl p-4 flex items-start gap-3">
              <ShieldCheck className="w-5 h-5 text-emerald-400 flex-shrink-0 mt-0.5" />
              <div className="text-xs text-slate-200 space-y-1">
                <p className="font-semibold text-emerald-300">Sesión de invitación asegurada</p>
                <p className="text-slate-300 leading-relaxed">
                  El token fue resguardado en cookie HttpOnly y eliminado de la barra de direcciones.
                  Presione confirmar para vincular su cuenta a la empresa.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleAccept}
              className="w-full py-2.5 px-4 rounded-xl bg-[#FDDE12] text-slate-950 font-bold text-xs hover:bg-[#FDDE12]/90 transition-colors"
            >
              Aceptar Invitación
            </button>
          </div>
        )}

        {status === 'accepted' && (
          <div className="space-y-4">
            <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-xl p-4 flex items-start gap-3">
              <CheckCircle2 className="w-5 h-5 text-emerald-400 flex-shrink-0 mt-0.5" />
              <div className="text-xs text-slate-200 space-y-1">
                <p className="font-semibold text-emerald-300">Invitación aceptada correctamente</p>
                <p className="text-slate-300">
                  Su cuenta quedó vinculada{assignedRole ? ` con rol ${assignedRole}` : ''}. Redirigiendo al portal...
                </p>
              </div>
            </div>
            <Link
              href="/company/account"
              className="block w-full text-center py-2.5 px-4 rounded-xl bg-[#FDDE12] text-slate-950 font-bold text-xs hover:bg-[#FDDE12]/90 transition-colors"
            >
              Ir a Mi Cuenta Corporativa
            </Link>
          </div>
        )}

        {status === 'unauthenticated' && (
          <div className="space-y-4">
            <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-4 flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-amber-400 flex-shrink-0 mt-0.5" />
              <div className="text-xs text-slate-200">
                Debe iniciar sesión con el correo electrónico invitado antes de aceptar la invitación. Su enlace permanece resguardado en esta sesión.
              </div>
            </div>
            <Link
              href="/login"
              className="block w-full text-center py-2.5 px-4 rounded-xl bg-[#FDDE12] text-slate-950 font-bold text-xs hover:bg-[#FDDE12]/90 transition-colors"
            >
              Iniciar Sesión para Continuar
            </Link>
          </div>
        )}

        {status === 'missing' && (
          <div className="space-y-4">
            <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-4 flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-amber-400 flex-shrink-0 mt-0.5" />
              <div className="text-xs text-slate-300">
                No se detectó un token de invitación activo en el fragmento <code className="text-amber-300">#token=</code> ni en la sesión actual.
              </div>
            </div>
            <Link
              href="/login"
              className="block w-full text-center py-2.5 px-4 rounded-xl border border-[#334155] text-slate-200 font-semibold text-xs hover:bg-slate-800 transition-colors"
            >
              Volver al Login
            </Link>
          </div>
        )}

        {status === 'error' && (
          <div className="space-y-4">
            <div className="bg-rose-500/10 border border-rose-500/30 rounded-xl p-4 flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-rose-400 flex-shrink-0 mt-0.5" />
              <div className="text-xs text-rose-200">{errorMsg}</div>
            </div>
            <Link
              href="/login"
              className="block w-full text-center py-2.5 px-4 rounded-xl border border-[#334155] text-slate-200 font-semibold text-xs hover:bg-slate-800 transition-colors"
            >
              Volver al Login
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
