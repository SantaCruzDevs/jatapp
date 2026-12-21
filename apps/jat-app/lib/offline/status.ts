/**
 * Real Connection Status Monitor for JATapp.
 * Combines navigator.onLine, network events, and real HTTP health check against Supabase backend.
 * Distinguishes "device connected to local network" vs "can reach Supabase backend".
 */

import { assertSafeSupabaseUrl } from '@/lib/supabase/env-guard';

export interface ConnectionState {
  isOnline: boolean;
  isBackendReachable: boolean;
  isContingencyMode: boolean;
  lastCheckedAt: string;
}

let connectionState: ConnectionState = {
  isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
  isBackendReachable: true,
  isContingencyMode: false,
  lastCheckedAt: new Date().toISOString(),
};

const listeners = new Set<(state: ConnectionState) => void>();

let monitorInitialized = false;
let healthIntervalId: ReturnType<typeof setInterval> | null = null;
let currentIntervalMs = 60000;

function isTabVisible(): boolean {
  if (typeof document === 'undefined') return true;
  return document.visibilityState === 'visible';
}

function stopHealthTicker() {
  if (healthIntervalId !== null) {
    clearInterval(healthIntervalId);
    healthIntervalId = null;
  }
}

function startHealthTicker() {
  if (typeof window === 'undefined') return;
  if (listeners.size === 0 || !isTabVisible()) {
    stopHealthTicker();
    return;
  }

  const desiredMs = connectionState.isContingencyMode ? 15000 : 60000;
  if (healthIntervalId !== null && currentIntervalMs === desiredMs) {
    return;
  }

  stopHealthTicker();
  currentIntervalMs = desiredMs;
  healthIntervalId = setInterval(() => {
    if (listeners.size === 0 || !isTabVisible()) {
      stopHealthTicker();
      return;
    }
    void checkRealBackendHealth();
  }, desiredMs);
}

const handleOnline = () => {
  if (isTabVisible()) {
    void checkRealBackendHealth();
  }
  startHealthTicker();
};

const handleOffline = () => {
  updateState(false, false);
};

const handleVisibilityChange = () => {
  if (!isTabVisible()) {
    stopHealthTicker();
    return;
  }

  if (listeners.size > 0) {
    const lastMs = Date.parse(connectionState.lastCheckedAt);
    const stale = Number.isNaN(lastMs) || Date.now() - lastMs >= 30000;
    if (connectionState.isContingencyMode || stale) {
      void checkRealBackendHealth();
    }
    startHealthTicker();
  }
};

function ensureMonitorInitialized() {
  if (typeof window === 'undefined' || monitorInitialized) return;
  monitorInitialized = true;
  window.addEventListener('online', handleOnline);
  window.addEventListener('offline', handleOffline);
  document.addEventListener('visibilitychange', handleVisibilityChange);
}

export function stopConnectionMonitor(): void {
  stopHealthTicker();
  if (typeof window !== 'undefined' && monitorInitialized) {
    window.removeEventListener('online', handleOnline);
    window.removeEventListener('offline', handleOffline);
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    monitorInitialized = false;
  }
}

export function subscribeConnectionStatus(callback: (state: ConnectionState) => void): () => void {
  ensureMonitorInitialized();
  listeners.add(callback);
  startHealthTicker();
  // Send initial state
  callback(connectionState);
  return () => {
    listeners.delete(callback);
    if (listeners.size === 0) {
      stopHealthTicker();
    }
  };
}

function notifyListeners() {
  listeners.forEach((cb) => cb({ ...connectionState }));
}

let inFlightHealthCheck: Promise<boolean> | null = null;

/**
 * Executes a real HTTP ping against Supabase Auth health endpoint (returns 200 OK
 * with anon apikey, avoiding normal HTTP 401/405 console noise from /rest/v1/).
 */
export async function checkRealBackendHealth(): Promise<boolean> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    updateState(false, false);
    return false;
  }

  // Original: const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL; (sin validación de entorno en health-check offline)
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ? assertSafeSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL, 'lib/offline/status') : undefined;
  if (!supabaseUrl) {
    updateState(true, true);
    return true;
  }

  if (inFlightHealthCheck) {
    return inFlightHealthCheck;
  }

  inFlightHealthCheck = (async () => {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 4000); // 4s timeout

      const res = await fetch(`${supabaseUrl}/auth/v1/health`, {
        method: 'GET',
        headers: {
          apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '',
        },
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      const reachable = res.ok;
      updateState(true, reachable);
      return reachable;
    } catch {
      updateState(true, false);
      return false;
    } finally {
      inFlightHealthCheck = null;
    }
  })();

  return inFlightHealthCheck;
}

function updateState(online: boolean, backendReachable: boolean) {
  const isContingencyMode = !online || !backendReachable;
  const changed =
    connectionState.isOnline !== online ||
    connectionState.isBackendReachable !== backendReachable ||
    connectionState.isContingencyMode !== isContingencyMode;

  connectionState = {
    isOnline: online,
    isBackendReachable: backendReachable,
    isContingencyMode,
    lastCheckedAt: new Date().toISOString(),
  };

  if (changed) {
    notifyListeners();
    startHealthTicker();
  }
}
