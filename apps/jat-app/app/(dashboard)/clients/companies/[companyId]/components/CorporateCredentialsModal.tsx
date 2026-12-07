'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
  Key,
  ShieldCheck,
  ShieldAlert,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  X,
  Copy,
  Check,
  Eye,
  EyeOff,
  Mail,
  Lock,
  RefreshCw,
  AlertCircle,
  Building2,
  Clock,
  ArrowRight,
  UserCheck
} from 'lucide-react';

interface CompanyData {
  id: string;
  business_name: string;
  trade_name: string | null;
  status: 'active' | 'inactive' | 'suspended';
  contact_email: string | null;
  phone: string | null;
  has_nit: boolean;
  raw_nit: string | null;
  clean_nit: string | null;
}

interface AccountData {
  exists: boolean;
  profile_id?: string;
  full_name?: string;
  auth_username?: string;
  identity_mode?: 'REAL_EMAIL' | 'INTERNAL_FALLBACK' | 'LEGACY_SYNTHETIC';
  has_real_email?: boolean;
  is_legacy_synthetic?: boolean;
  must_change_password?: boolean;
  password_changed_at?: string | null;
  created_at?: string;
}

interface PermissionsData {
  can_manage: boolean;
  user_role: string;
}

interface CredentialsGetResponse {
  success: boolean;
  company: CompanyData;
  account: AccountData;
  permissions: PermissionsData;
  error?: string;
  code?: string;
  count?: number;
}

interface CredentialsPostResponse {
  success: boolean;
  action: 'create_account' | 'reset_password';
  company_id: string;
  user_id: string;
  username_nit: string;
  temp_password: string;
  must_change_password: boolean;
  email_delivery: {
    sent: boolean;
    recipient: string | null;
    error: string | null;
  };
}

export interface CorporateCredentialsModalProps {
  companyId: string;
  companyName: string;
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: () => void;
}

export default function CorporateCredentialsModal({
  companyId,
  companyName,
  isOpen,
  onClose,
  onSuccess,
}: CorporateCredentialsModalProps) {
  const [data, setData] = useState<CredentialsGetResponse | null>(null);
  const [loadingFetch, setLoadingFetch] = useState<boolean>(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [fetchErrorCode, setFetchErrorCode] = useState<string | null>(null);

  const [confirmAction, setConfirmAction] = useState<'create_account' | 'reset_password' | null>(null);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [result, setResult] = useState<CredentialsPostResponse | null>(null);

  const [showPassword, setShowPassword] = useState<boolean>(false);
  const [copiedField, setCopiedField] = useState<'password' | 'username' | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);

  // Cargar estado de credenciales corporativas desde el servidor
  const fetchCredentialsStatus = useCallback(async () => {
    if (!companyId) return;
    setLoadingFetch(true);
    setFetchError(null);
    setFetchErrorCode(null);
    setConfirmAction(null);
    setSubmitError(null);
    setResult(null);

    try {
      const res = await fetch(`/api/admin/companies/${companyId}/credentials`, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
        },
      });

      const body = await res.json();

      if (!res.ok) {
        setFetchError(body.error || 'Error al consultar las credenciales corporativas.');
        setFetchErrorCode(body.code || null);
        return;
      }

      setData(body);
    } catch (err: unknown) {
      setFetchError((err as Error).message || 'Error de conexión con el servidor.');
    } finally {
      setLoadingFetch(false);
    }
  }, [companyId]);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      if (isOpen) {
        void fetchCredentialsStatus();
      } else {
        setData(null);
        setFetchError(null);
        setFetchErrorCode(null);
        setConfirmAction(null);
        setSubmitting(false);
        setSubmitError(null);
        setResult(null);
        setShowPassword(false);
        setCopiedField(null);
        setCopyError(null);
      }
    });
    return () => {
      active = false;
    };
  }, [isOpen, fetchCredentialsStatus]);

  if (!isOpen) return null;

  // Ejecutar creación de cuenta o restablecimiento de contraseña
  const handleExecuteAction = async () => {
    if (!confirmAction) return;

    setSubmitting(true);
    setSubmitError(null);

    try {
      const res = await fetch(`/api/admin/companies/${companyId}/credentials`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          action: confirmAction,
        }),
      });

      const body = await res.json();

      if (!res.ok) {
        setSubmitError(body.error || 'Ocurrió un error al procesar la solicitud.');
        return;
      }

      setResult(body);
      setConfirmAction(null);
      if (onSuccess) {
        onSuccess();
      }
    } catch (err: unknown) {
      setSubmitError((err as Error).message || 'Error de conexión con el servidor al emitir credenciales.');
    } finally {
      setSubmitting(false);
    }
  };

  // Fallback defensivo mediante textarea temporal y document.execCommand
  const copyTextFallback = (text: string): boolean => {
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.top = '0';
      textarea.style.left = '0';
      textarea.style.width = '2em';
      textarea.style.height = '2em';
      textarea.style.padding = '0';
      textarea.style.border = 'none';
      textarea.style.outline = 'none';
      textarea.style.boxShadow = 'none';
      textarea.style.background = 'transparent';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();
      const successful = document.execCommand('copy');
      document.body.removeChild(textarea);
      return successful;
    } catch (err) {
      console.warn('[ClipboardFallback] Fallo al ejecutar execCommand:', err);
      return false;
    }
  };

  const handleCopy = async (text: string, field: 'password' | 'username') => {
    setCopyError(null);
    let copied = false;

    // 1. Intentar con navigator.clipboard.writeText si está disponible
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        copied = true;
      } catch (err) {
        console.warn('[Clipboard] navigator.clipboard.writeText fue rechazado, ejecutando fallback:', err);
        // Intentar fallback si la promesa falló (ej. origen no seguro o permisos denegados)
        copied = copyTextFallback(text);
      }
    } else {
      // 2. Si navigator.clipboard no existe, recurrir directamente al fallback
      copied = copyTextFallback(text);
    }

    if (copied) {
      setCopiedField(field);
      setTimeout(() => setCopiedField((curr) => (curr === field ? null : curr)), 2500);
    } else {
      setCopiedField(null);
      setCopyError(
        field === 'password'
          ? 'No se pudo copiar automáticamente la contraseña. Por favor selecciónela y cópiela manualmente.'
          : 'No se pudo copiar automáticamente el usuario. Por favor selecciónelo y cópielo manualmente.'
      );
      setTimeout(() => setCopyError(null), 4000);
    }
  };

  const companyData = data?.company;
  const accountData = data?.account;
  const permissions = data?.permissions;
  const canManage = permissions?.can_manage ?? false;

  return (
    <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="bg-[#1E293B] border border-[#334155] rounded-2xl w-full max-w-xl p-6 shadow-2xl space-y-5 animate-scaleUp text-slate-200">
        {/* Header */}
        <div className="flex items-center justify-between pb-3 border-b border-[#334155]">
          <div className="flex items-center gap-3">
            <div className="p-2.5 bg-amber-500/10 border border-amber-500/30 text-amber-400 rounded-xl">
              <Key className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-white font-heading">
                Credenciales de Acceso Corporativo
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                {companyName}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition-colors"
            title="Cerrar ventana"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        {loadingFetch ? (
          <div className="py-12 text-center text-slate-400 flex flex-col items-center gap-3">
            <Loader2 className="w-8 h-8 animate-spin text-[#FDDE12]" />
            <span className="text-xs">Consultando estado de credenciales de la empresa...</span>
          </div>
        ) : fetchError ? (
          <div className="space-y-4">
            <div className="p-4 bg-rose-500/10 border border-rose-500/30 rounded-xl text-rose-300 text-xs space-y-2">
              <div className="flex items-center gap-2 font-bold text-rose-400 text-sm">
                <ShieldAlert className="w-5 h-5 flex-shrink-0" />
                <span>
                  {fetchErrorCode === 'MULTIPLE_CORPORATE_ACCOUNTS_CONFLICT' ||
                  fetchErrorCode === 'SINGLE_ACCOUNT_MISMATCH_CONFLICT'
                    ? 'Conflicto de Identidad Corporativa'
                    : 'Error al consultar credenciales'}
                </span>
              </div>
              <p className="leading-relaxed">{fetchError}</p>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={fetchCredentialsStatus}
                className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-colors"
              >
                <RefreshCw className="w-4 h-4" />
                <span>Reintentar</span>
              </button>
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 bg-[#334155] hover:bg-slate-600 text-white rounded-xl text-xs font-bold transition-colors"
              >
                Cerrar
              </button>
            </div>
          </div>
        ) : result ? (
          /* RESULT VIEW (Post-Creation or Post-Reset) */
          <div className="space-y-5">
            <div className="p-4 bg-emerald-500/10 border border-emerald-500/30 rounded-xl text-emerald-300 text-xs flex items-center gap-2.5">
              <CheckCircle2 className="w-5 h-5 text-emerald-400 flex-shrink-0" />
              <div>
                <strong className="block font-bold text-sm text-emerald-300">
                  {result.action === 'create_account'
                    ? '¡Acceso corporativo generado con éxito!'
                    : '¡Contraseña temporal restablecida con éxito!'}
                </strong>
                <span className="text-emerald-400/90 text-[11px]">
                  El usuario deberá cambiar la contraseña obligatoriamente en su primer inicio de sesión.
                </span>
              </div>
            </div>

            {/* Credential Card */}
            <div className="p-4 bg-[#0F172A] border border-[#334155] rounded-xl space-y-3.5">
              <div className="flex items-center justify-between pb-2 border-b border-[#334155]">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5 text-[#FDDE12]" />
                  Credenciales Corporativas Emitidas
                </span>
                <span className="px-2 py-0.5 bg-amber-500/10 border border-amber-500/30 text-amber-300 text-[10px] font-bold rounded-full">
                  Primer uso obligatorio
                </span>
              </div>

              {/* Username (NIT) */}
              <div className="flex items-center justify-between text-xs py-1">
                <span className="text-slate-400">Usuario (NIT):</span>
                <div className="flex items-center gap-2">
                  <span className="font-mono font-bold text-white text-sm bg-slate-800/80 px-2.5 py-1 rounded-lg border border-slate-700">
                    {result.username_nit}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleCopy(result.username_nit, 'username')}
                    className="p-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white rounded-lg border border-slate-700 transition-colors"
                    title="Copiar usuario"
                  >
                    {copiedField === 'username' ? (
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              </div>

              {/* Temporary Password */}
              <div className="flex items-center justify-between text-xs py-1">
                <span className="text-slate-400">Contraseña Temporal:</span>
                <div className="flex items-center gap-2">
                  <span className="font-mono font-bold text-[#FDDE12] text-sm bg-slate-800/80 px-2.5 py-1 rounded-lg border border-slate-700 select-all tracking-wider">
                    {showPassword ? result.temp_password : '••••••••••••••'}
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="p-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white rounded-lg border border-slate-700 transition-colors"
                    title={showPassword ? 'Ocultar contraseña' : 'Ver contraseña'}
                  >
                    {showPassword ? (
                      <EyeOff className="w-3.5 h-3.5 text-amber-400" />
                    ) : (
                      <Eye className="w-3.5 h-3.5" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCopy(result.temp_password, 'password')}
                    className="p-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white rounded-lg border border-slate-700 transition-colors"
                    title="Copiar contraseña temporal"
                  >
                    {copiedField === 'password' ? (
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              </div>

              {copyError ? (
                <p className="text-[11px] text-rose-400 text-right font-medium">
                  {copyError}
                </p>
              ) : copiedField ? (
                <p className="text-[11px] text-emerald-400 text-right font-medium">
                  {copiedField === 'password' ? 'Contraseña copiada al portapapeles' : 'Usuario copiado al portapapeles'}
                </p>
              ) : null}
            </div>

            {/* Email Delivery Status */}
            <div className="space-y-2">
              {result.email_delivery.sent ? (
                <div className="p-3.5 bg-emerald-500/10 border border-emerald-500/30 rounded-xl text-xs text-emerald-300 flex items-start gap-2.5">
                  <Mail className="w-4 h-4 text-emerald-400 flex-shrink-0 mt-0.5" />
                  <div>
                    <strong className="block font-bold">Notificación por correo enviada</strong>
                    <span className="text-[11px] text-emerald-400/90">
                      Se enviaron las credenciales e instrucciones oficiales a: <strong>{result.email_delivery.recipient}</strong>
                    </span>
                  </div>
                </div>
              ) : (
                <div className="p-3.5 bg-amber-500/10 border border-amber-500/30 rounded-xl text-xs text-amber-200 space-y-1.5">
                  <div className="flex items-center gap-2 font-bold text-amber-300">
                    <AlertTriangle className="w-4 h-4 text-amber-400 flex-shrink-0" />
                    <span>Entrega manual obligatoria</span>
                  </div>
                  <p className="text-[11px] text-amber-200/90 leading-relaxed">
                    {result.email_delivery.error ||
                      'No se pudo despachar el correo automático. Copie la contraseña temporal arriba y entréguela directamente al contacto autorizado de la empresa.'}
                  </p>
                </div>
              )}
            </div>

            <div className="p-3 bg-slate-800/60 border border-slate-700 rounded-xl text-[11px] text-slate-400">
              <strong className="text-slate-300 block mb-0.5">Nota de seguridad:</strong>
              Por razones de confidencialidad, la contraseña temporal no se almacena en texto plano en la base de datos y no podrá ser consultada nuevamente una vez cerrada esta ventana.
            </div>

            {/* Footer */}
            <div className="flex justify-end pt-2 border-t border-[#334155]">
              <button
                type="button"
                onClick={onClose}
                className="px-5 py-2.5 bg-[#FDDE12] hover:bg-[#e2c60e] text-[#0F172A] rounded-xl text-xs font-bold transition-all shadow-md active:scale-95"
              >
                Entendido y Cerrar
              </button>
            </div>
          </div>
        ) : (
          /* MAIN CREDENTIALS STATUS VIEW */
          <div className="space-y-4">
            {/* NIT Info Banner (D-033 híbrida: permite operar sin NIT usando correo real o fallback interno) */}
            {!companyData?.has_nit ? (
              <div className="p-4 bg-sky-500/10 border border-sky-500/30 rounded-xl text-sky-200 text-xs space-y-1.5">
                <div className="flex items-center gap-2 font-bold text-sky-300 text-sm">
                  <AlertCircle className="w-5 h-5 flex-shrink-0" />
                  <span>Empresa sin NIT registrado (Identidad Híbrida D-033)</span>
                </div>
                <p className="leading-relaxed text-slate-300">
                  {companyData?.contact_email
                    ? `Las credenciales se emitirán utilizando el correo corporativo registrado (${companyData.contact_email}). Si posteriormente registra un NIT, podrá iniciar sesión con ambos.`
                    : 'La empresa no posee NIT ni correo registrado; el servidor asignará una identidad interna segura y la contraseña deberá entregarse manualmente.'}
                </p>
              </div>
            ) : null}

            {/* Company & Identity Summary */}
            <div className="p-4 bg-[#0F172A] border border-[#334155] rounded-xl space-y-2.5 text-xs">
              <div className="flex justify-between items-center py-1 border-b border-[#334155]/60">
                <span className="text-slate-400 flex items-center gap-1.5">
                  <Building2 className="w-3.5 h-3.5 text-slate-400" />
                  Razón Social:
                </span>
                <strong className="text-white font-medium">{companyData?.business_name}</strong>
              </div>

              <div className="flex justify-between items-center py-1 border-b border-[#334155]/60">
                <span className="text-slate-400">Identificador de Acceso:</span>
                <span className="font-mono font-bold text-[#FDDE12]">
                  {companyData?.clean_nit || companyData?.contact_email || 'Acceso Interno (Sin NIT/Correo)'}
                </span>
              </div>

              <div className="flex justify-between items-center py-1 border-b border-[#334155]/60">
                <span className="text-slate-400 flex items-center gap-1.5">
                  <Mail className="w-3.5 h-3.5 text-slate-400" />
                  Correo de Notificación:
                </span>
                <span className={`font-mono ${companyData?.contact_email ? 'text-slate-200' : 'text-amber-400 italic'}`}>
                  {companyData?.contact_email || 'Sin correo (requerirá entrega manual)'}
                </span>
              </div>

              <div className="flex justify-between items-center py-1">
                <span className="text-slate-400">Estado de Cuenta:</span>
                {accountData?.exists ? (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 rounded-full font-bold text-[10px]">
                    <CheckCircle2 className="w-3 h-3" />
                    Cuenta Activa
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 bg-slate-800 border border-slate-700 text-slate-400 rounded-full font-bold text-[10px]">
                    <Clock className="w-3 h-3" />
                    Sin cuenta creada
                  </span>
                )}
              </div>
            </div>

            {/* Account Details if exists */}
            {accountData?.exists && (
              <div className="p-3.5 bg-slate-800/40 border border-slate-700/60 rounded-xl space-y-2 text-xs">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-slate-400">Primer Inicio / Contraseña:</span>
                  <span className={`font-semibold ${accountData.must_change_password ? 'text-amber-400' : 'text-emerald-400'}`}>
                    {accountData.must_change_password
                      ? 'Cambio obligatorio pendiente'
                      : 'Contraseña personalizada por cliente'}
                  </span>
                </div>

                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-slate-400">Último cambio de contraseña:</span>
                  <span className="text-slate-300 font-mono">
                    {accountData.password_changed_at
                      ? new Date(accountData.password_changed_at).toLocaleString('es-BO')
                      : 'Aún no modificada por el cliente'}
                  </span>
                </div>

                {accountData.created_at && (
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-slate-400">Fecha de creación:</span>
                    <span className="text-slate-300 font-mono">
                      {new Date(accountData.created_at).toLocaleDateString('es-BO')}
                    </span>
                  </div>
                )}
              </div>
            )}

            {/* Non-authorized role warning */}
            {!canManage && (
              <div className="p-3 bg-slate-800/70 border border-slate-700 rounded-xl text-xs text-slate-400 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-slate-400 flex-shrink-0 mt-0.5" />
                <span>
                  Modo de solo lectura: Su rol actual ({permissions?.user_role || 'No autorizado'}) no posee privilegios para emitir o restablecer credenciales corporativas (requiere rol <strong>SUPERADMIN</strong> o <strong>ADMIN</strong>).
                </span>
              </div>
            )}

            {/* Error banner during submission */}
            {submitError && (
              <div className="p-3 bg-rose-500/10 border border-rose-500/30 rounded-xl text-rose-300 text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-rose-400 flex-shrink-0" />
                <span>{submitError}</span>
              </div>
            )}

            {/* Confirmation Box */}
            {confirmAction && (
              <div className="p-4 bg-amber-500/10 border border-amber-500/40 rounded-xl space-y-3 animate-fadeIn">
                <div className="flex items-center gap-2 text-amber-300 font-bold text-xs">
                  <AlertTriangle className="w-4 h-4 text-amber-400" />
                  <span>
                    {confirmAction === 'create_account'
                      ? 'Confirmar emisión de cuenta corporativa'
                      : 'Confirmar restablecimiento de contraseña'}
                  </span>
                </div>

                <p className="text-[11px] text-amber-200/90 leading-relaxed">
                  {confirmAction === 'create_account'
                    ? 'Se creará el usuario corporativo vinculado al NIT con rol CLIENT_USER y se generará una contraseña temporal de 14 caracteres de alta seguridad.'
                    : 'Esta acción invalidará de inmediato todas las sesiones activas del cliente y generará una nueva contraseña temporal de alta seguridad.'}
                </p>

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => {
                      setConfirmAction(null);
                      setSubmitError(null);
                    }}
                    className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-lg text-xs font-semibold transition-colors"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={handleExecuteAction}
                    className="px-4 py-1.5 bg-amber-500 hover:bg-amber-600 text-slate-950 font-bold rounded-lg text-xs flex items-center gap-1.5 transition-colors shadow-sm"
                  >
                    {submitting ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Procesando...</span>
                      </>
                    ) : (
                      <>
                        <Check className="w-3.5 h-3.5" />
                        <span>Sí, proceder</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}

            {/* Modal Actions Footer */}
            {!confirmAction && (
              <div className="flex items-center justify-between pt-3 border-t border-[#334155]">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-semibold transition-colors"
                >
                  Cerrar
                </button>

                {canManage && (
                  <div>
                    {!accountData?.exists ? (
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmAction('create_account');
                          setSubmitError(null);
                        }}
                        className="px-4 py-2 bg-[#FDDE12] hover:bg-[#e2c60e] text-[#0F172A] rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all shadow-md active:scale-95"
                      >
                        <UserCheck className="w-4 h-4" />
                        <span>Generar Acceso Corporativo</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmAction('reset_password');
                          setSubmitError(null);
                        }}
                        className="px-4 py-2 bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-300 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all active:scale-95"
                      >
                        <RefreshCw className="w-4 h-4 text-amber-400" />
                        <span>Restablecer Contraseña</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
