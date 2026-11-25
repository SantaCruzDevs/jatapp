'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import {
  Bike,
  Lock,
  Eye,
  EyeOff,
  AlertCircle,
  CheckCircle2,
  XCircle,
  Loader2,
  ShieldCheck,
  LogOut,
} from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { logoutUser } from '@/lib/services/auth';

export default function ForcePasswordChangePage() {
  const router = useRouter();

  const [checkingSession, setCheckingSession] = useState(true);
  const [userId, setUserId] = useState<string | null>(null);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [fullName, setFullName] = useState<string | null>(null);
  const [cleanNit, setCleanNit] = useState<string | null>(null);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);

  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // 1. Verificar sesión activa y confirmar si tiene must_change_password pendiente
  useEffect(() => {
    let isMounted = true;

    async function checkAuthContext() {
      try {
        const supabase = createClient();
        const {
          data: { user },
        } = await supabase.auth.getUser();

        if (!user) {
          router.push('/login');
          return;
        }

        const { data: profile } = await supabase
          .from('profiles')
          .select('id, full_name, role, must_change_password')
          .eq('id', user.id)
          .single();

        // Si el usuario ya completó el cambio, redirigir a su portal habitual
        if (profile && !profile.must_change_password) {
          if (profile.role === 'CLIENT_USER') {
            router.push('/company/account');
          } else if (['SUPERADMIN', 'ADMIN'].includes(profile.role)) {
            router.push('/admin');
          } else {
            router.push('/operations');
          }
          return;
        }

        if (isMounted) {
          setUserId(user.id);
          setUserEmail(user.email || null);
          setFullName(profile?.full_name || user.user_metadata?.full_name || null);

          // Extraer NIT de metadata o email sintético
          let nit = (user.user_metadata?.nit as string) || '';
          if (!nit && user.email) {
            const match = user.email.match(/^(?:nit-)?(\d+)@corp/);
            if (match) nit = match[1];
          }
          setCleanNit(nit || null);
          setCheckingSession(false);
        }
      } catch (err) {
        console.error('[ForcePasswordChange] Error al verificar contexto de sesión:', err);
        if (isMounted) {
          router.push('/login');
        }
      }
    }

    checkAuthContext();

    return () => {
      isMounted = false;
      // Limpieza defensiva en desmontaje
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    };
  }, [router]);

  // 2. Reglas visuales de complejidad en tiempo real
  const rules = useMemo(() => {
    const minLength = newPassword.length >= 10;
    const hasUpper = /[A-Z]/.test(newPassword);
    const hasLower = /[a-z]/.test(newPassword);
    const hasNumber = /[0-9]/.test(newPassword);
    const hasSymbol = /[!@#$%^&*()_+\-=\[\]{}|;:,.<>?]/.test(newPassword);
    const noNit = cleanNit && cleanNit.length >= 4 ? !newPassword.includes(cleanNit) : true;
    const matchesConfirm = Boolean(newPassword && confirmPassword && newPassword === confirmPassword);
    const notIdentical = Boolean(newPassword && currentPassword && newPassword !== currentPassword);

    const allValid =
      minLength && hasUpper && hasLower && hasNumber && hasSymbol && noNit && matchesConfirm && notIdentical;

    return {
      minLength,
      hasUpper,
      hasLower,
      hasNumber,
      hasSymbol,
      noNit,
      matchesConfirm,
      notIdentical,
      allValid,
    };
  }, [newPassword, confirmPassword, currentPassword, cleanNit]);

  // 3. Manejo de envío seguro al backend
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    if (!currentPassword) {
      setErrorMsg('Debe ingresar su contraseña temporal actual.');
      return;
    }

    if (!newPassword) {
      setErrorMsg('Debe ingresar una nueva contraseña.');
      return;
    }

    if (currentPassword === newPassword) {
      setErrorMsg('La nueva contraseña no puede ser idéntica a la contraseña temporal actual.');
      return;
    }

    if (newPassword !== confirmPassword) {
      setErrorMsg('La nueva contraseña y su confirmación no coinciden.');
      return;
    }

    if (!rules.minLength || !rules.hasUpper || !rules.hasLower || !rules.hasNumber || !rules.hasSymbol) {
      setErrorMsg('La nueva contraseña no cumple con todas las políticas de seguridad requeridas.');
      return;
    }

    if (!rules.noNit && cleanNit) {
      setErrorMsg('Por seguridad, la nueva contraseña no debe contener el NIT de la empresa.');
      return;
    }

    setLoading(true);

    try {
      const res = await fetch('/api/auth/force-password-change', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          currentPassword,
          newPassword,
        }),
      });

      const data = await res.json().catch(() => ({}));

      if (!res.ok || !data.success) {
        setErrorMsg(data.error || 'Ocurrió un error al procesar el cambio de contraseña. Verifique sus datos.');
        // Limpiar campos sensibles tras fallo
        setCurrentPassword('');
        setLoading(false);
        return;
      }

      // Éxito confirmado por el servidor
      setSuccessMsg('¡Contraseña actualizada exitosamente! Redirigiendo a su portal corporativo...');

      // Limpieza inmediata de memoria
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');

      setTimeout(() => {
        router.push('/company/account');
        router.refresh();
      }, 1500);
    } catch (err: unknown) {
      console.error('[ForcePasswordChange] Error de red:', err);
      setErrorMsg('Error de conexión con el servidor. Por favor intente nuevamente.');
      setLoading(false);
    }
  };

  const handleLogout = async () => {
    try {
      await logoutUser();
      router.push('/login');
    } catch (err) {
      console.error('[ForcePasswordChange] Error al cerrar sesión:', err);
      router.push('/login');
    }
  };

  if (checkingSession) {
    return (
      <div className="min-h-screen bg-[#0F172A] flex flex-col justify-center items-center p-4">
        <div className="flex flex-col items-center justify-center py-8 space-y-3">
          <Loader2 className="w-8 h-8 animate-spin text-[#FDDE12]" />
          <p className="text-xs text-slate-300">Verificando estado de seguridad de la cuenta...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#0F172A] flex flex-col justify-center items-center p-4 relative">
      {/* Background glow accents */}
      <div className="absolute top-1/4 left-1/2 -translate-x-1/2 -translate-y-1/2 w-96 h-96 bg-[#FDDE12]/10 rounded-full blur-3xl pointer-events-none" />

      <div className="w-full max-w-md bg-[#1E293B] border border-[#334155] rounded-2xl shadow-2xl p-6 sm:p-8 relative z-10">
        {/* Brand Header */}
        <div className="flex flex-col items-center text-center mb-6">
          <div className="flex items-center gap-3 mb-2">
            <Bike className="w-9 h-9 text-[#FDDE12]" />
            <div className="flex flex-col leading-none items-start">
              <span className="text-[10px] uppercase tracking-widest font-bold text-slate-300">Motoservi</span>
              <span className="text-3xl font-black text-[#FDDE12] uppercase font-heading tracking-wide">JAT</span>
            </div>
          </div>
          <span className="text-[#0F172A] text-[10px] font-extrabold tracking-widest bg-[#FDDE12] px-3 py-0.5 rounded uppercase font-heading">
            Acceso Corporativo
          </span>
          <h2 className="text-lg font-bold font-heading text-white mt-4 flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-[#FDDE12]" />
            Cambio Obligatorio de Contraseña
          </h2>
          <p className="text-xs text-slate-400 mt-1 max-w-xs leading-relaxed">
            Por políticas de seguridad, debe sustituir su contraseña temporal por una nueva contraseña confidencial.
          </p>
        </div>

        {/* Identity Pill */}
        {(fullName || cleanNit) && (
          <div className="mb-6 bg-[#0F172A] border border-[#334155] rounded-xl p-3 flex flex-col gap-1 text-xs">
            {fullName && (
              <div className="text-slate-300">
                <span className="text-slate-500 font-medium">Empresa:</span>{' '}
                <strong className="text-white">{fullName}</strong>
              </div>
            )}
            {cleanNit && (
              <div className="text-slate-300">
                <span className="text-slate-500 font-medium">Usuario (NIT):</span>{' '}
                <strong className="font-mono text-[#FDDE12]">{cleanNit}</strong>
              </div>
            )}
          </div>
        )}

        {/* Error Alert */}
        {errorMsg && (
          <div className="mb-5 p-4 bg-rose-950/80 border border-rose-800 text-rose-200 rounded-xl text-xs flex items-start gap-3">
            <AlertCircle className="w-4 h-4 text-rose-400 flex-shrink-0 mt-0.5" />
            <div className="leading-relaxed">{errorMsg}</div>
          </div>
        )}

        {/* Success Alert */}
        {successMsg && (
          <div className="mb-5 p-4 bg-emerald-950/80 border border-emerald-800 text-emerald-200 rounded-xl text-xs flex items-start gap-3">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0 mt-0.5" />
            <div className="leading-relaxed">{successMsg}</div>
          </div>
        )}

        {/* Form */}
        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Current Temporary Password */}
          <div>
            <label className="block text-xs font-semibold text-slate-300 uppercase tracking-wider mb-1.5">
              Contraseña Temporal Actual
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type={showCurrent ? 'text' : 'password'}
                required
                autoComplete="current-password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="Ingrese la contraseña temporal"
                className="w-full bg-[#0F172A] border border-[#334155] text-slate-100 text-sm rounded-xl pl-10 pr-10 py-2.5 focus:outline-none focus:border-[#FDDE12] transition-colors"
              />
              <button
                type="button"
                onClick={() => setShowCurrent(!showCurrent)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200"
              >
                {showCurrent ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {/* New Password */}
          <div>
            <label className="block text-xs font-semibold text-slate-300 uppercase tracking-wider mb-1.5">
              Nueva Contraseña Confidencial
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type={showNew ? 'text' : 'password'}
                required
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Mínimo 10 caracteres"
                className="w-full bg-[#0F172A] border border-[#334155] text-slate-100 text-sm rounded-xl pl-10 pr-10 py-2.5 focus:outline-none focus:border-[#FDDE12] transition-colors"
              />
              <button
                type="button"
                onClick={() => setShowNew(!showNew)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200"
              >
                {showNew ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {/* Confirm Password */}
          <div>
            <label className="block text-xs font-semibold text-slate-300 uppercase tracking-wider mb-1.5">
              Confirmar Nueva Contraseña
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type={showConfirm ? 'text' : 'password'}
                required
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Repita la nueva contraseña"
                className="w-full bg-[#0F172A] border border-[#334155] text-slate-100 text-sm rounded-xl pl-10 pr-10 py-2.5 focus:outline-none focus:border-[#FDDE12] transition-colors"
              />
              <button
                type="button"
                onClick={() => setShowConfirm(!showConfirm)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200"
              >
                {showConfirm ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {/* Dynamic Complexity Checklist */}
          <div className="bg-[#0F172A]/70 border border-[#334155]/60 rounded-xl p-3 space-y-1.5 text-[11px]">
            <p className="text-slate-400 font-semibold uppercase tracking-wider text-[10px] mb-1">
              Requisitos de Seguridad:
            </p>
            <div className="grid grid-cols-2 gap-x-2 gap-y-1">
              <span className={`flex items-center gap-1.5 ${rules.minLength ? 'text-emerald-400' : 'text-slate-400'}`}>
                {rules.minLength ? <CheckCircle2 className="w-3.5 h-3.5 flex-shrink-0" /> : <span className="w-3.5 h-3.5 rounded-full border border-slate-600 inline-block flex-shrink-0" />}
                Mínimo 10 caracteres
              </span>
              <span className={`flex items-center gap-1.5 ${rules.hasUpper ? 'text-emerald-400' : 'text-slate-400'}`}>
                {rules.hasUpper ? <CheckCircle2 className="w-3.5 h-3.5 flex-shrink-0" /> : <span className="w-3.5 h-3.5 rounded-full border border-slate-600 inline-block flex-shrink-0" />}
                Al menos 1 mayúscula
              </span>
              <span className={`flex items-center gap-1.5 ${rules.hasLower ? 'text-emerald-400' : 'text-slate-400'}`}>
                {rules.hasLower ? <CheckCircle2 className="w-3.5 h-3.5 flex-shrink-0" /> : <span className="w-3.5 h-3.5 rounded-full border border-slate-600 inline-block flex-shrink-0" />}
                Al menos 1 minúscula
              </span>
              <span className={`flex items-center gap-1.5 ${rules.hasNumber ? 'text-emerald-400' : 'text-slate-400'}`}>
                {rules.hasNumber ? <CheckCircle2 className="w-3.5 h-3.5 flex-shrink-0" /> : <span className="w-3.5 h-3.5 rounded-full border border-slate-600 inline-block flex-shrink-0" />}
                Al menos 1 número
              </span>
              <span className={`flex items-center gap-1.5 ${rules.hasSymbol ? 'text-emerald-400' : 'text-slate-400'}`}>
                {rules.hasSymbol ? <CheckCircle2 className="w-3.5 h-3.5 flex-shrink-0" /> : <span className="w-3.5 h-3.5 rounded-full border border-slate-600 inline-block flex-shrink-0" />}
                Al menos 1 símbolo (!@#$)
              </span>
              <span className={`flex items-center gap-1.5 ${rules.noNit ? 'text-emerald-400' : 'text-rose-400'}`}>
                {rules.noNit ? <CheckCircle2 className="w-3.5 h-3.5 flex-shrink-0" /> : <XCircle className="w-3.5 h-3.5 flex-shrink-0" />}
                Sin NIT corporativo
              </span>
            </div>
            {confirmPassword && (
              <div className="pt-1 border-t border-[#334155]/60 mt-1">
                <span className={`flex items-center gap-1.5 ${rules.matchesConfirm ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {rules.matchesConfirm ? <CheckCircle2 className="w-3.5 h-3.5 flex-shrink-0" /> : <XCircle className="w-3.5 h-3.5 flex-shrink-0" />}
                  {rules.matchesConfirm ? 'Las contraseñas coinciden' : 'Las contraseñas no coinciden'}
                </span>
              </div>
            )}
          </div>

          {/* Submit Button */}
          <button
            type="submit"
            disabled={loading || Boolean(successMsg)}
            className="w-full bg-[#FDDE12] hover:bg-[#e5c810] text-[#0F172A] font-extrabold text-sm py-3 px-4 rounded-xl shadow-lg transition-all flex items-center justify-center gap-2 uppercase tracking-wider font-heading disabled:opacity-50 disabled:cursor-not-allowed mt-2"
          >
            {loading ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Actualizando...
              </>
            ) : (
              'Actualizar Contraseña y Acceder'
            )}
          </button>
        </form>

        {/* Safe Logout Option */}
        <div className="mt-6 pt-4 border-t border-[#334155] text-center">
          <button
            type="button"
            onClick={handleLogout}
            className="text-xs text-slate-400 hover:text-slate-200 inline-flex items-center gap-1.5 transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Cerrar sesión y completar más tarde</span>
          </button>
        </div>
      </div>
    </div>
  );
}
