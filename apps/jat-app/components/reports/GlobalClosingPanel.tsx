'use client';

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  evaluateAnnualClosingEligibility,
  evaluateMonthlyClosingEligibility,
  getLaPazDateString,
  GlobalClosingSnapshotSummary,
  MonthlyClosingRecordLike,
  PeriodClosingDriverBalanceSummary,
  resolveGlobalClosingRoleCapabilities,
} from '@/lib/reports/dashboard-kpis';
import { ExecutiveMetrics, getExecutiveMetrics } from '@/lib/services/executive-reports';
import { getCurrentUserProfileClient } from '@/lib/services/auth';
import { getUserPermissions } from '@/lib/services/permissions';
import {
  createIdempotencyKey,
  executeAnnualClosingAtomic,
  executeMonthlyClosingAtomic,
  fetchGlobalClosingConfig,
  fetchGlobalClosingHistory,
  invalidateValidatedClosingAtomic,
  prepareAnnualClosingAtomic,
  prepareMonthlyClosingAtomic,
  prepareMonthlyClosingPreview,
  reopenGlobalClosingAtomic,
  validateAnnualClosingAtomic,
  validateMonthlyClosingAtomic,
  verifyClosingReconciliation,
} from '@/lib/services/global-closing';
import GlobalClosingHistoryModal from './GlobalClosingHistoryModal';
import {
  AlertTriangle,
  Award,
  Calendar,
  CheckCircle2,
  Eye,
  History,
  Info,
  Loader2,
  Lock,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from 'lucide-react';

const MONTH_NAMES = [
  'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre',
];

type ReconciliationVisualTone = 'verified' | 'warning' | 'error';

interface ReconciliationControlItem {
  key: string;
  label: string;
  description: string;
  statusLabel: string;
  tone: ReconciliationVisualTone;
}

export const RECONCILIATION_CONTROLS: Record<
  string,
  { order: number; label: string; description: string }
> = {
  split_80_20_ok: {
    order: 1,
    label: 'Distribución de ingresos',
    description: 'Participación de motoqueros (80%) y comisión MotoJAT (20%).',
  },
  payment_methods_ok: {
    order: 2,
    label: 'Métodos de pago',
    description: 'Verificación de efectivo, QR y Ticket.',
  },
  drivers_non_compensated_ok: {
    order: 3,
    label: 'Saldos pendientes de motoqueros',
    description: 'Control de importes pendientes de pagar y cobrar sin compensación indebida.',
  },
  receivables_rollforward_ok: {
    order: 4,
    label: 'Cuentas por cobrar',
    description: 'Continuidad de saldos pendientes de cobro a empresas.',
  },
  annual_receivables_rollforward_ok: {
    order: 4,
    label: 'Cuentas por cobrar',
    description: 'Continuidad de saldos pendientes de cobro a empresas.',
  },
  paid_settlements_ok: {
    order: 5,
    label: 'Pagos emitidos a motoqueros',
    description: 'Validación de dinero saliente por liquidaciones pagadas (SETTLEMENT_PAID).',
  },
  renditions_received_ok: {
    order: 6,
    label: 'Rendiciones recibidas',
    description: 'Validación de dinero entrante por rendiciones de motoqueros (RENDITION_RECEIVED).',
  },
  void_reversals_ok: {
    order: 7,
    label: 'Ajustes por anulaciones excepcionales',
    description: 'Reversos extraordinarios entre períodos (SETTLEMENT_VOIDED), sin alterar pagos ni rendiciones.',
  },
  driver_balances_consistency_ok: {
    order: 8,
    label: 'Correspondencia detalle vs. globales',
    description: 'Coincidencia exacta entre el detalle por motoquero y los totales globales del cierre.',
  },
};

function mapReconciliationValue(value: unknown): {
  statusLabel: string;
  tone: ReconciliationVisualTone;
} {
  if (value === true) {
    return { statusLabel: 'Verificado', tone: 'verified' };
  }
  if (value === false) {
    return { statusLabel: 'Error de validación', tone: 'error' };
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toUpperCase();
    if (normalized === 'OK' || normalized === 'VERIFIED' || normalized === 'PASSED') {
      return { statusLabel: 'Verificado', tone: 'verified' };
    }
    if (normalized === 'ERROR' || normalized === 'FAILED' || normalized === 'BLOCKED') {
      return { statusLabel: 'Error de validación', tone: 'error' };
    }
  }
  return { statusLabel: 'Requiere revisión', tone: 'warning' };
}

export function buildHumanizedReconciliationControls(
  report: Record<string, unknown>
): ReconciliationControlItem[] {
  return Object.entries(report)
    .filter(([key]) => key !== 'reserve_fund_status' && !key.startsWith('reserve_fund'))
    .filter(([key]) => key in RECONCILIATION_CONTROLS)
    .sort(([a], [b]) => RECONCILIATION_CONTROLS[a].order - RECONCILIATION_CONTROLS[b].order)
    .map(([key, value]) => {
      const meta = RECONCILIATION_CONTROLS[key];
      const mapped = mapReconciliationValue(value);
      return {
        key,
        label: meta.label,
        description: meta.description,
        statusLabel: mapped.statusLabel,
        tone: mapped.tone,
      };
    });
}

const STATUS_BADGES: Record<
  'pending' | 'draft' | 'validated' | 'closed' | 'reopened',
  { label: string; className: string }
> = {
  pending: {
    label: 'Pendiente de preparación',
    className: 'bg-slate-500/10 text-slate-300 border-slate-500/30',
  },
  draft: {
    label: 'Preparado (Borrador)',
    className: 'bg-sky-500/10 text-sky-300 border-sky-500/30',
  },
  validated: {
    label: 'Validado',
    className: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30',
  },
  closed: {
    label: 'Cerrado Oficial',
    className: 'bg-purple-500/10 text-purple-300 border-purple-500/30',
  },
  reopened: {
    label: 'Reabierto (esperando nueva versión)',
    className: 'bg-amber-500/10 text-amber-300 border-amber-500/30',
  },
};

export interface GlobalClosingPanelFixtureData {
  snapshot?: GlobalClosingSnapshotSummary | null;
  driverBalances?: PeriodClosingDriverBalanceSummary[];
  closings?: MonthlyClosingRecordLike[];
  reconciliationReport?: Record<string, unknown> | null;
  openingMonthKey?: string;
  selectedYear?: number;
  selectedMonth?: number;
  selectedAnnualYear?: number;
}

export default function GlobalClosingPanel({
  fixtureData,
}: {
  fixtureData?: GlobalClosingPanelFixtureData;
} = {}) {
  const todayLaPaz = useMemo(() => getLaPazDateString(new Date()), []);
  const currentYear = Number(todayLaPaz.slice(0, 4));
  const currentMonth = Number(todayLaPaz.slice(5, 7));

  const defaultYear = currentMonth === 1 ? currentYear - 1 : currentYear;
  const defaultMonth = currentMonth === 1 ? 12 : currentMonth - 1;

  // Monthly & annual independent selectors
  const [selectedYear, setSelectedYear] = useState<number>(fixtureData?.selectedYear ?? defaultYear);
  const [selectedMonth, setSelectedMonth] = useState<number>(fixtureData?.selectedMonth ?? defaultMonth);
  const [selectedAnnualYear, setSelectedAnnualYear] = useState<number>(
    fixtureData?.selectedAnnualYear ?? currentYear
  );

  // Backend config
  const [openingMonthKey, setOpeningMonthKey] = useState<string>(
    fixtureData?.openingMonthKey ?? '2026-10'
  );

  // User role & granular capabilities
  const [userRole, setUserRole] = useState<string | null>(fixtureData ? 'SUPERADMIN' : null);
  const [grantedPermKeys, setGrantedPermKeys] = useState<string[]>([]);
  const [loadingAuth, setLoadingAuth] = useState<boolean>(!fixtureData);

  // Real backend closings
  const [closings, setClosings] = useState<MonthlyClosingRecordLike[]>(
    fixtureData?.closings ?? []
  );
  const [loadingHistory, setLoadingHistory] = useState<boolean>(false);

  // Read-only metrics preview for the selected monthly bounds
  const [previewMetrics, setPreviewMetrics] = useState<ExecutiveMetrics | null>(null);
  const [cutPreview, setCutPreview] = useState<{
    snapshot: GlobalClosingSnapshotSummary | null;
    driver_balances: PeriodClosingDriverBalanceSummary[];
    reconciliation_report: Record<string, unknown>;
    reconciliation_passed: boolean;
  } | null>(null);
  const [loadingPreview, setLoadingPreview] = useState<boolean>(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  // Concurrency & idempotency guards
  const historyReqSeqRef = useRef<number>(0);
  const pendingIdemKeyRef = useRef<{ action: string; key: string } | null>(null);
  const [inFlightOp, setInFlightOp] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);
  const [reconciliationByClosingId, setReconciliationByClosingId] = useState<
    Record<string, Record<string, unknown>>
  >({});

  // Modals
  const [isHistoryOpen, setIsHistoryOpen] = useState<boolean>(false);
  const [historyInitialClosing, setHistoryInitialClosing] = useState<MonthlyClosingRecordLike | null>(null);
  const [isReopenModalOpen, setIsReopenModalOpen] = useState<boolean>(false);
  const [reopenTarget, setReopenTarget] = useState<MonthlyClosingRecordLike | null>(null);
  const [reopenReason, setReopenReason] = useState<string>('');
  const [isInvalidateModalOpen, setIsInvalidateModalOpen] = useState<boolean>(false);
  const [invalidateTarget, setInvalidateTarget] = useState<MonthlyClosingRecordLike | null>(null);
  const [invalidateReason, setInvalidateReason] = useState<string>('');

  const roleCaps = useMemo(
    () => resolveGlobalClosingRoleCapabilities(userRole, grantedPermKeys),
    [userRole, grantedPermKeys]
  );

  const loadBackendState = useCallback(async () => {
    const reqId = ++historyReqSeqRef.current;
    setLoadingHistory(true);
    try {
      const [cfg, historyRows] = await Promise.all([
        fetchGlobalClosingConfig(),
        fetchGlobalClosingHistory(),
      ]);
      if (reqId !== historyReqSeqRef.current) return; // Stale response guard
      setOpeningMonthKey(cfg.openingMonthKey);
      setClosings(historyRows);
    } catch (err: unknown) {
      if (reqId !== historyReqSeqRef.current) return;
      setActionError((err as Error).message || 'No se pudo cargar el historial desde PostgreSQL.');
    } finally {
      if (reqId === historyReqSeqRef.current) setLoadingHistory(false);
    }
  }, []);

  useEffect(() => {
    if (fixtureData) return;
    let active = true;
    (async () => {
      try {
        const profile = await getCurrentUserProfileClient();
        if (!active) return;
        setUserRole(profile?.role || null);
        if (profile?.role === 'SUPERVISOR' && profile.id) {
          const perms = await getUserPermissions(profile.id);
          if (active) setGrantedPermKeys(perms.map((p) => p.permission_key));
        }
      } catch {
        if (active) setUserRole(null);
      } finally {
        if (active) setLoadingAuth(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [fixtureData]);

  useEffect(() => {
    if (fixtureData) return;
    let active = true;
    if (!loadingAuth && roleCaps.canView) {
      queueMicrotask(() => {
        if (active) void loadBackendState();
      });
    }
    return () => {
      active = false;
    };
  }, [loadingAuth, roleCaps.canView, loadBackendState, fixtureData]);

  const eligibility = useMemo(
    () =>
      evaluateMonthlyClosingEligibility(
        selectedYear,
        selectedMonth,
        closings,
        openingMonthKey,
        new Date()
      ),
    [selectedYear, selectedMonth, closings, openingMonthKey]
  );

  const annualEligibility = useMemo(
    () => evaluateAnnualClosingEligibility(selectedAnnualYear, closings, openingMonthKey),
    [selectedAnnualYear, closings, openingMonthKey]
  );

  const loadMonthlyPreview = useCallback(async () => {
    setLoadingPreview(true);
    setPreviewError(null);
    try {
      const endInclusiveIso = new Date(
        new Date(eligibility.bounds.periodEndIso).getTime() - 1
      ).toISOString();
      const [{ metrics, error }, cutRes] = await Promise.all([
        getExecutiveMetrics(eligibility.bounds.periodStartIso, endInclusiveIso),
        prepareMonthlyClosingPreview(selectedYear, selectedMonth).catch(() => null),
      ]);
      setCutPreview(cutRes);
      if (error) {
        setPreviewError(error.message);
        setPreviewMetrics(null);
      } else {
        setPreviewMetrics(metrics);
      }
    } catch (err: unknown) {
      setPreviewError((err as Error).message || 'Error al cargar vista previa mensual.');
      setPreviewMetrics(null);
      setCutPreview(null);
    } finally {
      setLoadingPreview(false);
    }
  }, [eligibility.bounds.periodStartIso, eligibility.bounds.periodEndIso, selectedYear, selectedMonth]);

  useEffect(() => {
    if (fixtureData) return;
    let active = true;
    queueMicrotask(() => {
      if (active) void loadMonthlyPreview();
    });
    return () => {
      active = false;
    };
  }, [loadMonthlyPreview, fixtureData]);

  const yearOptions = useMemo(() => {
    const list: number[] = [];
    for (let y = currentYear; y >= currentYear - 2; y--) list.push(y);
    return list;
  }, [currentYear]);

  const getOrCreateIdemKey = (actionSignature: string): string => {
    if (pendingIdemKeyRef.current?.action === actionSignature) {
      return pendingIdemKeyRef.current.key;
    }
    const key = createIdempotencyKey(actionSignature);
    pendingIdemKeyRef.current = { action: actionSignature, key };
    return key;
  };

  const runRpcMutation = async (
    actionSignature: string,
    fn: (idemKey: string) => Promise<{
      closing_id?: string;
      closing_code?: string;
      idempotent_replay?: boolean;
      reconciliation_report?: Record<string, unknown>;
    }>,
    successBuilder: (res: { closing_code?: string; idempotent_replay?: boolean }) => string
  ) => {
    if (inFlightOp) return; // Double-click guard
    setInFlightOp(actionSignature);
    setActionError(null);
    setFeedbackMsg(null);
    const idemKey = getOrCreateIdemKey(actionSignature);
    try {
      const res = await fn(idemKey);
      pendingIdemKeyRef.current = null;
      if (res.closing_id && res.reconciliation_report) {
        setReconciliationByClosingId((prev) => ({
          ...prev,
          [res.closing_id!]: res.reconciliation_report!,
        }));
      }
      await loadBackendState();
      setFeedbackMsg(successBuilder(res));
    } catch (err: unknown) {
      setActionError((err as Error).message || 'Error al ejecutar operación en backend.');
    } finally {
      setInFlightOp(null);
    }
  };

  const handlePrepareMonthly = () => {
    if (!eligibility.canPrepare || !roleCaps.canPrepare) return;
    const sig = `prep-m-${selectedYear}-${selectedMonth}`;
    void runRpcMutation(
      sig,
      (k) => prepareMonthlyClosingAtomic(selectedYear, selectedMonth, k),
      (res) => `Borrador ${res.closing_code || ''} preparado en PostgreSQL.`
    );
  };

  const handleValidateMonthly = () => {
    const draft = eligibility.activeOrLatestVersion;
    if (!draft || draft.status !== 'draft' || !roleCaps.canPrepare) return;
    void runRpcMutation(
      `val-m-${draft.id}`,
      (k) => validateMonthlyClosingAtomic(draft.id, k),
      (res) =>
        `${res.closing_code || draft.closing_code} validado con snapshot candidato SHA-256.`
    );
  };

  const handleExecuteMonthly = () => {
    const val = eligibility.activeOrLatestVersion;
    if (!val || val.status !== 'validated' || !roleCaps.canExecute) return;
    void runRpcMutation(
      `exec-m-${val.id}`,
      (k) => executeMonthlyClosingAtomic(val.id, k),
      (res) =>
        `${res.closing_code || val.closing_code} cerrado oficialmente con snapshot inmutable.`
    );
  };

  const handlePrepareAnnual = () => {
    if (annualEligibility.closedMonthsCount !== 12 || !roleCaps.canPrepare) return;
    void runRpcMutation(
      `prep-a-${selectedAnnualYear}`,
      (k) => prepareAnnualClosingAtomic(selectedAnnualYear, k),
      (res) => `Borrador anual ${res.closing_code || ''} preparado.`
    );
  };

  const handleValidateAnnual = () => {
    const draft = annualEligibility.activeOrLatestAnnualVersion;
    if (!draft || draft.status !== 'draft' || !roleCaps.canPrepare) return;
    void runRpcMutation(
      `val-a-${draft.id}`,
      (k) => validateAnnualClosingAtomic(draft.id, k),
      (res) => `Cierre anual ${res.closing_code || draft.closing_code} validado.`
    );
  };

  const handleExecuteAnnual = () => {
    const val = annualEligibility.activeOrLatestAnnualVersion;
    if (!val || val.status !== 'validated' || !roleCaps.canExecute) return;
    void runRpcMutation(
      `exec-a-${val.id}`,
      (k) => executeAnnualClosingAtomic(val.id, k),
      (res) =>
        `Cierre anual ${res.closing_code || val.closing_code} ejecutado y congelado.`
    );
  };

  const handleConfirmInvalidate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!invalidateTarget || invalidateTarget.status !== 'validated' || !roleCaps.canInvalidate) {
      return;
    }
    if (invalidateReason.trim().length < 10) return;
    const target = invalidateTarget;
    const reason = invalidateReason.trim();
    setIsInvalidateModalOpen(false);
    await runRpcMutation(
      `inv-${target.id}`,
      (k) => invalidateValidatedClosingAtomic(target.id, reason, k),
      (res) => `${res.closing_code || target.closing_code} invalidado a Borrador.`
    );
    setInvalidateReason('');
    setInvalidateTarget(null);
  };

  const handleConfirmReopen = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reopenTarget || reopenTarget.status !== 'closed' || !roleCaps.canReopen) return;
    if (reopenReason.trim().length < 10) return;
    const target = reopenTarget;
    const reason = reopenReason.trim();
    setIsReopenModalOpen(false);
    await runRpcMutation(
      `reopen-${target.id}`,
      (k) => reopenGlobalClosingAtomic(target.id, reason, k),
      (res) =>
        `${res.closing_code || target.closing_code} reabierto. Puede prepararse la versión V${
          target.version + 1
        }.`
    );
    setReopenReason('');
    setReopenTarget(null);
  };

  if (loadingAuth) {
    return (
      <div className="p-12 bg-[#1E293B] border border-[#334155] rounded-2xl flex items-center justify-center gap-2 text-xs text-slate-400">
        <Loader2 className="w-5 h-5 animate-spin text-[#FDDE12]" />
        <span>Verificando permisos de Cierre Global...</span>
      </div>
    );
  }

  if (!roleCaps.canView) {
    return (
      <div className="p-8 bg-[#1E293B] border border-[#334155] rounded-2xl text-center space-y-2 text-xs text-slate-300">
        <Lock className="w-6 h-6 text-slate-400 mx-auto" />
        <p className="font-bold text-white">Acceso restringido al módulo de Cierre Global</p>
        <p className="text-slate-400">
          No cuentas con autorización vigente para consultar o gestionar cierres financieros.
        </p>
      </div>
    );
  }

  const badge = STATUS_BADGES[eligibility.lifecycleStatus];
  const isMonthClosed = eligibility.lifecycleStatus === 'closed';
  const activeMonthRec = eligibility.activeOrLatestVersion;
  const activeAnnualRec = annualEligibility.activeOrLatestAnnualVersion;

  return (
    <div className="space-y-6">
      {/* CONSOLA MENSUAL */}
      <div className="p-6 sm:p-8 bg-[#1E293B] border-2 border-purple-500/40 rounded-2xl shadow-2xl space-y-6">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="p-3 bg-purple-500/10 border border-purple-500/30 text-purple-400 rounded-xl">
              <Lock className="w-6 h-6" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-lg font-bold text-white font-heading">
                  Consola de Cierre Global Mensual
                </h3>
                <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${badge.className}`}>
                  {badge.label}
                </span>
              </div>
              <p className="text-xs text-slate-400">
                Cierres oficiales mensuales · Apertura operativa:{' '}
                <span className="font-mono text-slate-200">{openingMonthKey}</span>
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setHistoryInitialClosing(null);
                setIsHistoryOpen(true);
              }}
              className="px-3.5 py-2 bg-[#0F172A] hover:bg-slate-800 text-[#FDDE12] border border-[#FDDE12]/30 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 transition-colors"
            >
              <History className="w-4 h-4" />
              <span>Ver historial</span>
            </button>

            <Calendar className="w-4 h-4 text-[#FDDE12] ml-1" />
            <select
              value={selectedMonth}
              onChange={(e) => {
                setSelectedMonth(Number(e.target.value));
                setFeedbackMsg(null);
                setActionError(null);
              }}
              aria-label="Mes del cierre global"
              className="bg-[#0F172A] border border-[#334155] text-white text-xs rounded-xl px-3 py-2 focus:outline-none focus:border-[#FDDE12]"
            >
              {MONTH_NAMES.map((name, idx) => {
                const m = idx + 1;
                const check = evaluateMonthlyClosingEligibility(
                  selectedYear,
                  m,
                  closings,
                  openingMonthKey,
                  new Date()
                );
                const disabledMark =
                  !check.canPrepare &&
                  !check.canValidate &&
                  !check.canExecute &&
                  check.lifecycleStatus === 'pending'
                    ? ' (No elegible)'
                    : '';
                return (
                  <option key={name} value={m}>
                    {name} {selectedYear}
                    {disabledMark}
                  </option>
                );
              })}
            </select>

            <select
              value={selectedYear}
              onChange={(e) => {
                setSelectedYear(Number(e.target.value));
                setFeedbackMsg(null);
                setActionError(null);
              }}
              aria-label="Año del cierre global"
              className="bg-[#0F172A] border border-[#334155] text-white text-xs rounded-xl px-3 py-2 focus:outline-none focus:border-[#FDDE12]"
            >
              {yearOptions.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          </div>
        </div>

        {loadingHistory && (
          <div className="p-2.5 bg-slate-800/70 border border-[#334155] rounded-xl text-[11px] text-slate-300 flex items-center gap-2">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-[#FDDE12]" />
            <span>Sincronizando estado oficial desde PostgreSQL...</span>
          </div>
        )}

        {actionError && (
          <div className="p-3 bg-rose-500/10 border border-rose-500/30 rounded-xl text-xs text-rose-300 flex items-center gap-2">
            <XCircle className="w-4 h-4 flex-shrink-0" />
            <span>{actionError}</span>
          </div>
        )}

        {feedbackMsg && (
          <div className="p-3 bg-emerald-500/10 border border-emerald-500/30 rounded-xl text-xs text-emerald-300 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
            <span>{feedbackMsg}</span>
          </div>
        )}

        {/* Información del período, continuidad y versión */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs bg-[#0F172A] p-4 rounded-xl border border-[#334155]">
          <div>
            <span className="text-slate-400 block text-[10px] uppercase font-bold">Período Seleccionado</span>
            <p className="font-bold text-white mt-0.5">
              {MONTH_NAMES[selectedMonth - 1]} {selectedYear}
            </p>
            <p className="font-mono text-[11px] text-slate-300 mt-0.5">
              {eligibility.bounds.displayRangeLabel}
            </p>
            <p className="font-mono text-[10px] text-slate-500">
              Intervalo: {eligibility.bounds.semiOpenLabel}
            </p>
          </div>

          <div>
            <span className="text-slate-400 block text-[10px] uppercase font-bold">Continuidad Cronológica</span>
            {eligibility.previousMonthClosing ? (
              <p className="text-emerald-300 mt-0.5">
                Arrastra saldo de <strong className="font-mono">{eligibility.previousMonthClosing.closing_code}</strong>
              </p>
            ) : (
              <p className="text-slate-300 mt-0.5">
                {eligibility.bounds.monthKey === openingMonthKey
                  ? 'Primer mes operativo configurado'
                  : 'Sin cierre previo del mes anterior'}
              </p>
            )}
            {eligibility.nextEligibleMonthKey && (
              <p className="text-[11px] text-slate-400 mt-0.5">
                Siguiente mes elegible: <span className="font-mono text-[#FDDE12]">{eligibility.nextEligibleMonthKey}</span>
              </p>
            )}
          </div>

          <div>
            <span className="text-slate-400 block text-[10px] uppercase font-bold">Versionamiento</span>
            {activeMonthRec ? (
              <div className="mt-0.5 space-y-0.5">
                <p className="font-mono font-bold text-purple-300">
                  {activeMonthRec.closing_code} (V{activeMonthRec.version})
                </p>
                {activeMonthRec.candidate_snapshot_sha256 && (
                  <p className="text-[10px] font-mono text-emerald-300 truncate">
                    SHA-256: {activeMonthRec.candidate_snapshot_sha256.slice(0, 16)}…
                  </p>
                )}
                {eligibility.parentReopenedVersion && (
                  <p className="text-[11px] text-amber-300">
                    Versión anterior: {eligibility.parentReopenedVersion.closing_code} · Motivo:{' '}
                    {eligibility.parentReopenedVersion.reopen_reason}
                  </p>
                )}
              </div>
            ) : (
              <p className="text-slate-400 mt-0.5">Sin versiones creadas para este mes</p>
            )}
          </div>
        </div>

        {/* Estado informativo cuando el período ya está cerrado o no es elegible */}
        {isMonthClosed && activeMonthRec ? (
          <div className="p-4 bg-[#0F172A] border border-purple-500/40 rounded-xl text-xs text-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-1">
              <p className="font-bold text-purple-300">
                Período cerrado oficialmente: {activeMonthRec.closing_code} (V{activeMonthRec.version})
              </p>
              {!roleCaps.canReopen && (
                <p className="text-slate-300">
                  Este cierre ya fue ejecutado y está protegido. Si necesitas corregir información de este período, contacta a Soporte JATapp para solicitar una revisión.
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => {
                setHistoryInitialClosing(activeMonthRec);
                setIsHistoryOpen(true);
              }}
              className="px-3 py-1.5 bg-purple-500/15 hover:bg-purple-500/25 text-purple-200 border border-purple-500/30 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1.5 flex-shrink-0"
            >
              <Eye className="w-3.5 h-3.5" />
              <span>Consultar snapshot</span>
            </button>
          </div>
        ) : (
          eligibility.ineligibleReason && (
            <div className="p-3.5 bg-slate-800/80 border border-[#334155] rounded-xl text-xs text-slate-300 flex items-center gap-2">
              <Info className="w-4 h-4 text-sky-400 flex-shrink-0" />
              <span>{eligibility.ineligibleReason}</span>
            </div>
          )
        )}

        {/* Vista previa financiera de solo lectura */}
        {(() => {
          const displaySummary: GlobalClosingSnapshotSummary | null =
            fixtureData?.snapshot ??
            activeMonthRec?.snapshot_summary ??
            cutPreview?.snapshot ??
            (previewMetrics
              ? {
                  gross_facturacion: previewMetrics.gross_facturacion,
                  driver_payout_80: previewMetrics.driver_payout_80,
                  central_commission_20: previewMetrics.central_commission_20,
                  cash_facturacion: previewMetrics.cash_facturacion,
                  qr_facturacion: previewMetrics.qr_facturacion,
                  ticket_facturacion: previewMetrics.ticket_facturacion,
                  period_corporate_payments: previewMetrics.period_corporate_payments,
                  paid_settlements_amount: previewMetrics.paid_settlements_amount,
                  renditions_received_amount: 0,
                  void_reversals_amount: 0,
                  closing_drivers_payable: 0,
                  closing_drivers_receivable: 0,
                  closing_receivables: 0,
                }
              : null);

          if (previewError && !displaySummary) {
            return (
              <div className="p-3 bg-rose-500/10 border border-rose-500/30 rounded-xl text-xs text-rose-300">
                {previewError}
              </div>
            );
          }

          if ((loadingPreview && !fixtureData) || !displaySummary) {
            return (
              <div className="p-8 flex items-center justify-center gap-2 text-xs text-slate-400 bg-[#0F172A]/60 rounded-xl border border-[#334155]">
                <Loader2 className="w-4 h-4 animate-spin text-[#FDDE12]" />
                <span>Cargando métricas del mes seleccionado...</span>
              </div>
            );
          }

          const paidOut = displaySummary.paid_settlements_amount ?? 0;
          const rendIn = displaySummary.renditions_received_amount ?? 0;
          const voidAdj = displaySummary.void_reversals_amount ?? 0;
          const drvPay = displaySummary.closing_drivers_payable ?? 0;
          const drvRec = displaySummary.closing_drivers_receivable ?? 0;
          const compRecv = displaySummary.closing_receivables ?? 0;

          return (
            <div className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs bg-[#0F172A] p-5 rounded-xl border border-[#334155]">
                <div className="space-y-2">
                  <p className="text-slate-400">
                    Facturación Bruta del Mes:{' '}
                    <strong className="text-white font-mono">
                      Bs. {displaySummary.gross_facturacion.toFixed(2)}
                    </strong>
                  </p>
                  <p className="text-slate-400">
                    Participación Motoqueros (80%):{' '}
                    <strong className="text-sky-300 font-mono">
                      Bs. {displaySummary.driver_payout_80.toFixed(2)}
                    </strong>
                  </p>
                  <p className="text-slate-400">
                    Efectivo + QR retenido por flota:{' '}
                    <strong className="text-amber-400 font-mono">
                      Bs. {(displaySummary.cash_facturacion + displaySummary.qr_facturacion).toFixed(2)}
                    </strong>
                  </p>
                </div>
                <div className="space-y-2">
                  <p className="text-slate-400">
                    Comisión Bruta MotoJAT (20%):{' '}
                    <strong className="text-[#FDDE12] font-mono">
                      Bs. {displaySummary.central_commission_20.toFixed(2)}
                    </strong>
                  </p>
                  <p className="text-slate-400">
                    Cobros de Empresas (Mes):{' '}
                    <strong className="text-emerald-400 font-mono">
                      Bs. {displaySummary.period_corporate_payments.toFixed(2)}
                    </strong>
                  </p>
                  <p className="text-slate-400">
                    Cuentas por Cobrar a Empresas (Cierre):{' '}
                    <strong className="text-emerald-300 font-mono">
                      Bs. {compRecv.toFixed(2)}
                    </strong>
                  </p>
                </div>
              </div>

              {/* Desglose separado de Flujos con Motoqueros y Saldos de Cierre */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
                <div className="p-3.5 bg-[#0F172A] border border-[#334155] rounded-xl space-y-1">
                  <span className="text-[10px] text-slate-400 uppercase font-bold block">
                    1. Pagos Emitidos (MotoJAT)
                  </span>
                  <p className="text-base font-extrabold font-mono text-sky-400">
                    Bs. {paidOut.toFixed(2)}
                  </p>
                  <span className="text-[10px] text-slate-500 block">Dinero saliente (SETTLEMENT_PAID)</span>
                </div>

                <div className="p-3.5 bg-[#0F172A] border border-[#334155] rounded-xl space-y-1">
                  <span className="text-[10px] text-slate-400 uppercase font-bold block">
                    2. Rendiciones Recibidas
                  </span>
                  <p className="text-base font-extrabold font-mono text-emerald-400">
                    Bs. {rendIn.toFixed(2)}
                  </p>
                  <span className="text-[10px] text-slate-500 block">Dinero entrante (RENDITION_RECEIVED)</span>
                </div>

                <div className="p-3.5 bg-[#0F172A] border border-amber-500/30 rounded-xl space-y-1">
                  <span className="text-[10px] text-amber-300 uppercase font-bold block">
                    3. Reverso Extraordinario
                  </span>
                  <p className="text-base font-extrabold font-mono text-amber-300">
                    Bs. {voidAdj.toFixed(2)}
                  </p>
                  <span className="text-[10px] text-amber-400/80 block">
                    Ajuste excepcional por anulaciones (no ordinario)
                  </span>
                </div>

                <div className="p-3.5 bg-[#0F172A] border border-[#334155] rounded-xl space-y-1">
                  <span className="text-[10px] text-slate-400 uppercase font-bold block">
                    4. Pendiente de Pagar
                  </span>
                  <p className="text-base font-extrabold font-mono text-sky-200">
                    Bs. {drvPay.toFixed(2)}
                  </p>
                  <span className="text-[10px] text-slate-500 block">Obligación por pagar a motoqueros</span>
                </div>

                <div className="p-3.5 bg-[#0F172A] border border-[#334155] rounded-xl space-y-1">
                  <span className="text-[10px] text-slate-400 uppercase font-bold block">
                    5. Pendiente de Cobrar
                  </span>
                  <p className="text-base font-extrabold font-mono text-rose-300">
                    Bs. {drvRec.toFixed(2)}
                  </p>
                  <span className="text-[10px] text-slate-500 block">Por cobrar a motoqueros</span>
                </div>
              </div>
            </div>
          );
        })()}

        {/* Conciliaciones del cierre */}
        {(() => {
          const effectiveSnapshot =
            fixtureData?.snapshot ?? activeMonthRec?.snapshot_summary ?? cutPreview?.snapshot ?? null;
          const effectiveDriverBalances =
            fixtureData?.driverBalances ??
            activeMonthRec?.driver_balances ??
            cutPreview?.driver_balances;
          const baseReport =
            fixtureData?.reconciliationReport ??
            (activeMonthRec ? reconciliationByClosingId[activeMonthRec.id] : null) ??
            activeMonthRec?.reconciliation_report ??
            cutPreview?.reconciliation_report ??
            null;

          if (!baseReport && !effectiveSnapshot) return null;

          const verification = verifyClosingReconciliation(
            effectiveSnapshot,
            effectiveDriverBalances
          );
          const mergedReport: Record<string, unknown> = {
            ...(baseReport ?? {}),
            ...(effectiveSnapshot
              ? {
                  split_80_20_ok:
                    (baseReport?.split_80_20_ok ?? true) && verification.split_80_20_ok,
                  payment_methods_ok:
                    (baseReport?.payment_methods_ok ?? true) && verification.payment_methods_ok,
                  drivers_non_compensated_ok:
                    (baseReport?.drivers_non_compensated_ok ?? true) &&
                    verification.drivers_non_compensated_ok,
                  paid_settlements_ok: verification.paid_settlements_ok,
                  renditions_received_ok: verification.renditions_received_ok,
                  void_reversals_ok: verification.void_reversals_ok,
                  driver_balances_consistency_ok: verification.driver_balances_consistency_ok,
                }
              : {}),
          };

          const controls = buildHumanizedReconciliationControls(mergedReport);
          if (controls.length === 0) return null;
          const hasError = controls.some((c) => c.tone === 'error') || verification.has_discrepancy;
          const hasWarning = controls.some((c) => c.tone === 'warning');
          const containerBorder = hasError
            ? 'border-rose-500/40'
            : hasWarning
              ? 'border-amber-500/40'
              : 'border-emerald-500/30';
          const headerColor = hasError
            ? 'text-rose-300'
            : hasWarning
              ? 'text-amber-300'
              : 'text-emerald-300';

          return (
            <div className={`p-4 bg-[#0F172A] border ${containerBorder} rounded-xl text-xs space-y-3`}>
              <div className="flex items-center justify-between gap-2">
                <h4 className={`font-bold ${headerColor}`}>
                  {hasError
                    ? 'Conciliaciones del cierre — Descuadre detectado'
                    : 'Conciliaciones del cierre'}
                </h4>
                <span className="text-[11px] font-mono text-slate-400">
                  {activeMonthRec?.closing_code ?? `${selectedYear}-${String(selectedMonth).padStart(2, '0')}`}
                </span>
              </div>
              {verification.has_discrepancy && (
                <div className="p-3 bg-rose-500/10 border border-rose-500/30 rounded-lg text-[11px] text-rose-200 space-y-1">
                  {verification.discrepancies.map((msg, i) => (
                    <p key={i}>• {msg}</p>
                  ))}
                </div>
              )}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {controls.map((item) => {
                  const badgeClasses =
                    item.tone === 'verified'
                      ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                      : item.tone === 'error'
                        ? 'bg-rose-500/10 text-rose-300 border-rose-500/30'
                        : 'bg-amber-500/10 text-amber-300 border-amber-500/30';

                  return (
                    <div
                      key={item.key}
                      className="p-3 bg-[#1E293B] rounded-xl border border-[#334155] flex items-start justify-between gap-3"
                    >
                      <div className="space-y-0.5 min-w-0">
                        <p className="font-semibold text-slate-100 text-xs">
                          {item.label}
                        </p>
                        <p className="text-[11px] text-slate-400 leading-snug">
                          {item.description}
                        </p>
                      </div>
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] font-semibold flex-shrink-0 ${badgeClasses}`}
                      >
                        {item.tone === 'verified' ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                        ) : item.tone === 'error' ? (
                          <XCircle className="w-3.5 h-3.5 text-rose-400" />
                        ) : (
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
                        )}
                        <span>{item.statusLabel}</span>
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })()}

        {/* Acciones reales de flujo mensual */}
        <div className="pt-4 border-t border-[#334155] flex flex-wrap items-center justify-end gap-3">
          {roleCaps.canReopen && eligibility.canReopen && activeMonthRec && (
            <button
              type="button"
              disabled={inFlightOp !== null}
              onClick={() => {
                setReopenTarget(activeMonthRec);
                setIsReopenModalOpen(true);
              }}
              className="px-4 py-2.5 bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 border border-amber-500/30 font-bold rounded-xl text-xs flex items-center gap-2 transition-colors disabled:opacity-40"
            >
              <RotateCcw className="w-4 h-4" />
              <span>Reabrir cierre</span>
            </button>
          )}

          {roleCaps.canInvalidate && activeMonthRec?.status === 'validated' && (
            <button
              type="button"
              disabled={inFlightOp !== null}
              onClick={() => {
                setInvalidateTarget(activeMonthRec);
                setIsInvalidateModalOpen(true);
              }}
              className="px-4 py-2.5 bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 border border-rose-500/30 font-bold rounded-xl text-xs flex items-center gap-2 transition-colors disabled:opacity-40"
            >
              <ShieldAlert className="w-4 h-4" />
              <span>Invalidar validación</span>
            </button>
          )}

          {roleCaps.canPrepare && (
            <>
              <button
                type="button"
                disabled={!eligibility.canPrepare || inFlightOp !== null}
                onClick={handlePrepareMonthly}
                className="px-4 py-2.5 bg-sky-500/20 hover:bg-sky-500/30 text-sky-200 border border-sky-500/40 font-bold rounded-xl text-xs disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                1. Preparar Borrador
              </button>

              <button
                type="button"
                disabled={!eligibility.canValidate || inFlightOp !== null}
                onClick={handleValidateMonthly}
                className="px-4 py-2.5 bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 border border-emerald-500/40 font-bold rounded-xl text-xs disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                2. Validar Cierre
              </button>
            </>
          )}

          {roleCaps.canExecute && (
            <button
              type="button"
              disabled={!eligibility.canExecute || inFlightOp !== null}
              onClick={handleExecuteMonthly}
              className="px-5 py-2.5 bg-purple-500 hover:bg-purple-400 text-white font-extrabold rounded-xl text-xs flex items-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed transition-all shadow-lg"
            >
              <ShieldCheck className="w-4 h-4" />
              <span>3. Ejecutar Cierre Mensual</span>
            </button>
          )}
        </div>
      </div>

      {/* SECCIÓN INDEPENDIENTE: CIERRE ANUAL */}
      <div className="p-6 bg-[#1E293B] border border-[#334155] rounded-2xl shadow-lg space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#334155] pb-3">
          <div className="flex items-center gap-3">
            <div className="p-2.5 bg-[#FDDE12]/10 border border-[#FDDE12]/30 text-[#FDDE12] rounded-xl">
              <Award className="w-5 h-5" />
            </div>
            <div>
              <h4 className="text-sm font-bold text-white font-heading">
                {annualEligibility.isPartialOpeningYear
                  ? `Cierre Anual — Resumen de gestión parcial ${selectedAnnualYear}`
                  : `Cierre Anual ${selectedAnnualYear}`}
              </h4>
              <p className="text-[11px] text-slate-400">
                Consolidación anual independiente (enero–diciembre) basada únicamente en snapshots mensuales cerrados
              </p>
            </div>
          </div>

          <select
            value={selectedAnnualYear}
            onChange={(e) => setSelectedAnnualYear(Number(e.target.value))}
            aria-label="Año del cierre anual"
            className="bg-[#0F172A] border border-[#334155] text-white text-xs rounded-xl px-3 py-2 focus:outline-none focus:border-[#FDDE12]"
          >
            {yearOptions.map((y) => (
              <option key={y} value={y}>
                Gestión {y}
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
          <div className="p-4 bg-[#0F172A] border border-[#334155] rounded-xl space-y-1">
            <span className="text-[10px] text-slate-400 uppercase font-bold">Cobertura Mensual</span>
            <p className="text-lg font-extrabold font-mono text-white">
              {annualEligibility.closedMonthsCount}/12 meses cerrados
            </p>
            {annualEligibility.sourceMonthVersionKeys.length > 0 && (
              <span className="text-[10px] font-mono text-slate-400 block truncate">
                {annualEligibility.sourceMonthVersionKeys.join(', ')}
              </span>
            )}
          </div>

          <div className="p-4 bg-[#0F172A] border border-[#334155] rounded-xl space-y-1">
            <span className="text-[10px] text-slate-400 uppercase font-bold">Estado Cierre Anual</span>
            <p className="text-sm font-bold text-purple-300">
              {annualEligibility.isPartialOpeningYear
                ? 'Resumen parcial (no cerrable)'
                : STATUS_BADGES[annualEligibility.annualStatus].label}
            </p>
            {annualEligibility.needsAnnualReview && (
              <span className="text-[10px] text-amber-300 block">
                Requiere revisión por reapertura mensual
              </span>
            )}
          </div>

          <div className="p-4 bg-[#0F172A] border border-[#334155] rounded-xl space-y-1">
            <span className="text-[10px] text-slate-400 uppercase font-bold">Flujo Anual Facturado</span>
            <p className="text-lg font-extrabold font-mono text-emerald-400">
              Bs. {annualEligibility.consolidatedSummary.gross_facturacion.toFixed(2)}
            </p>
            <span className="text-[10px] text-slate-400 block">
              CxC Inicial/Cierre: Bs. {(annualEligibility.consolidatedSummary.opening_receivables ?? 0).toFixed(2)} / Bs. {(annualEligibility.consolidatedSummary.closing_receivables ?? 0).toFixed(2)}
            </span>
          </div>

          <div className="p-4 bg-[#0F172A] border border-[#334155] rounded-xl space-y-1">
            <span className="text-[10px] text-slate-400 uppercase font-bold">Comisión Bruta MotoJAT (20%)</span>
            <p className="text-lg font-extrabold font-mono text-[#FDDE12]">
              Bs. {annualEligibility.consolidatedSummary.central_commission_20.toFixed(2)}
            </p>
            <span className="text-[10px] text-slate-400 block">
              Pagos: Bs. {annualEligibility.consolidatedSummary.paid_settlements_amount.toFixed(2)} · Rend.: Bs. {(annualEligibility.consolidatedSummary.renditions_received_amount ?? 0).toFixed(2)}
              {(annualEligibility.consolidatedSummary.void_reversals_amount ?? 0) !== 0
                ? ` · Rev. Ext.: Bs. ${(annualEligibility.consolidatedSummary.void_reversals_amount ?? 0).toFixed(2)}`
                : ''}
            </span>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs pt-2">
          <span className="text-slate-400">{annualEligibility.reason}</span>
          <div className="flex flex-wrap items-center gap-2 flex-shrink-0">
            <button
              type="button"
              onClick={() => {
                setHistoryInitialClosing(activeAnnualRec);
                setIsHistoryOpen(true);
              }}
              className="px-3.5 py-2 bg-[#0F172A] hover:bg-slate-800 text-slate-200 border border-[#334155] rounded-xl font-semibold inline-flex items-center gap-1.5"
            >
              <History className="w-3.5 h-3.5" />
              <span>Historial anual</span>
            </button>

            {roleCaps.canReopen && activeAnnualRec?.status === 'closed' && (
              <button
                type="button"
                disabled={inFlightOp !== null}
                onClick={() => {
                  setReopenTarget(activeAnnualRec);
                  setIsReopenModalOpen(true);
                }}
                className="px-3.5 py-2 bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 border border-amber-500/30 font-bold rounded-xl"
              >
                Reabrir Anual
              </button>
            )}

            {roleCaps.canPrepare && !annualEligibility.isPartialOpeningYear && (
              <>
                <button
                  type="button"
                  disabled={
                    annualEligibility.closedMonthsCount !== 12 ||
                    (activeAnnualRec !== null && activeAnnualRec.status !== 'reopened') ||
                    inFlightOp !== null
                  }
                  onClick={handlePrepareAnnual}
                  className="px-3.5 py-2 bg-sky-500/20 hover:bg-sky-500/30 text-sky-200 border border-sky-500/40 font-bold rounded-xl disabled:opacity-40"
                >
                  1. Preparar Anual
                </button>
                <button
                  type="button"
                  disabled={activeAnnualRec?.status !== 'draft' || inFlightOp !== null}
                  onClick={handleValidateAnnual}
                  className="px-3.5 py-2 bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 border border-emerald-500/40 font-bold rounded-xl disabled:opacity-40"
                >
                  2. Validar Anual
                </button>
              </>
            )}

            {roleCaps.canExecute && !annualEligibility.isPartialOpeningYear && (
              <button
                type="button"
                disabled={activeAnnualRec?.status !== 'validated' || inFlightOp !== null}
                onClick={handleExecuteAnnual}
                className="px-4 py-2 bg-[#FDDE12] hover:bg-[#e5c910] text-[#0F172A] font-extrabold rounded-xl disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                3. Ejecutar Cierre Anual
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Modal de Historial y Detalle */}
      <GlobalClosingHistoryModal
        isOpen={isHistoryOpen}
        onClose={() => setIsHistoryOpen(false)}
        closings={closings}
        initialSelectedClosing={historyInitialClosing}
        canDownloadPdf={roleCaps.canDownload}
      />

      {/* Modal de Invalidación (VALIDATED -> DRAFT) */}
      {isInvalidateModalOpen && roleCaps.canInvalidate && invalidateTarget && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmInvalidate}
            className="bg-[#1E293B] border border-[#334155] rounded-2xl w-full max-w-md p-6 shadow-2xl space-y-4 text-xs"
          >
            <h3 className="text-base font-bold text-white font-heading">
              Invalidar validación ({invalidateTarget.closing_code})
            </h3>
            <p className="text-slate-300">
              El cierre volverá a estado <strong className="text-sky-300">Borrador</strong> para incorporar operaciones posteriores antes de revalidar. Motivo obligatorio (mínimo 10 caracteres):
            </p>
            <textarea
              required
              minLength={10}
              rows={3}
              value={invalidateReason}
              onChange={(e) => setInvalidateReason(e.target.value)}
              placeholder="Ej. Se registró un ajuste empresarial posterior a la validación..."
              className="w-full bg-[#0F172A] border border-[#334155] rounded-xl p-3 text-white placeholder-slate-500 focus:outline-none focus:border-[#FDDE12]"
            />
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setIsInvalidateModalOpen(false)}
                className="px-4 py-2 bg-slate-800 text-slate-300 rounded-xl"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={invalidateReason.trim().length < 10}
                className="px-4 py-2 bg-rose-500 text-white font-bold rounded-xl disabled:opacity-40"
              >
                Confirmar invalidación
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal de Reapertura (solo visible para SUPERADMIN) */}
      {isReopenModalOpen && roleCaps.canReopen && reopenTarget && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmReopen}
            className="bg-[#1E293B] border border-[#334155] rounded-2xl w-full max-w-md p-6 shadow-2xl space-y-4 text-xs"
          >
            <h3 className="text-base font-bold text-white font-heading">
              Reabrir cierre ({reopenTarget.closing_code})
            </h3>
            <p className="text-slate-300">
              La versión actual se conservará íntegra como <strong className="text-amber-300">Reabierta</strong>. Ingresa el motivo obligatorio (mínimo 10 caracteres):
            </p>
            <textarea
              required
              minLength={10}
              rows={3}
              value={reopenReason}
              onChange={(e) => setReopenReason(e.target.value)}
              placeholder="Ej. Corrección de tarifa de carrera corporativa pendiente de ajuste..."
              className="w-full bg-[#0F172A] border border-[#334155] rounded-xl p-3 text-white placeholder-slate-500 focus:outline-none focus:border-[#FDDE12]"
            />
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setIsReopenModalOpen(false)}
                className="px-4 py-2 bg-slate-800 text-slate-300 rounded-xl"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={reopenReason.trim().length < 10}
                className="px-4 py-2 bg-amber-500 text-[#0F172A] font-bold rounded-xl disabled:opacity-40"
              >
                Confirmar reapertura
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
