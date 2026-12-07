import crypto from 'node:crypto';
import { createValidatedAdminClient } from '@/lib/supabase/env-guard';

export interface RateLimitCheckResult {
  allowed: boolean;
  unavailable?: boolean;
  remaining: number;
  retryAfterSeconds: number;
  isDistributed: boolean;
  degraded?: boolean;
  adapter: 'in_memory_l1' | 'hybrid_l1_postgres_l2' | 'external_distributed';
}

export interface LoginRateLimiter {
  readonly isDistributed: boolean;
  checkAndConsume(ip: string, identifier: string): Promise<RateLimitCheckResult>;
  recordFailure?(ip: string, identifier: string): Promise<void>;
  clearFailure?(ip: string, identifier: string): Promise<void>;
  reset?(): void;
}

export interface RateLimiterConfig {
  windowMs: number;
  failureWindowMs: number;
  maxPerIp: number;
  maxPerIpId: number;
  ipIdFailureThreshold: number;
  idFailureThreshold: number;
  strictL1MaxPerIp: number;
  strictL1MaxPerIpId: number;
  maxEntries: number;
  l2TimeoutMs: number;
  circuitFailureThreshold: number;
  circuitGraceWindowMs: number;
  circuitOpenDurationMs: number;
}

function getPositiveInt(raw: string | undefined, fallback: number): number {
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

export function getLoginRateLimitConfig(): RateLimiterConfig {
  return {
    windowMs: getPositiveInt(process.env.LOGIN_RATE_LIMIT_WINDOW_MS, 60_000),
    failureWindowMs: getPositiveInt(process.env.LOGIN_RATE_LIMIT_FAILURE_WINDOW_MS, 900_000),
    maxPerIp: getPositiveInt(process.env.LOGIN_RATE_LIMIT_MAX_IP, 30),
    maxPerIpId: getPositiveInt(process.env.LOGIN_RATE_LIMIT_MAX_IP_ID, 10),
    ipIdFailureThreshold: getPositiveInt(process.env.LOGIN_RATE_LIMIT_IP_ID_FAILURES, 8),
    idFailureThreshold: getPositiveInt(process.env.LOGIN_RATE_LIMIT_ID_FAILURES, 20),
    strictL1MaxPerIp: getPositiveInt(process.env.LOGIN_RATE_LIMIT_STRICT_L1_IP, 5),
    strictL1MaxPerIpId: getPositiveInt(process.env.LOGIN_RATE_LIMIT_STRICT_L1_IP_ID, 3),
    maxEntries: getPositiveInt(process.env.LOGIN_RATE_LIMIT_MAX_ENTRIES, 5_000),
    l2TimeoutMs: getPositiveInt(process.env.LOGIN_RATE_LIMIT_L2_TIMEOUT_MS, 1_500),
    circuitFailureThreshold: getPositiveInt(process.env.LOGIN_RATE_LIMIT_CIRCUIT_FAILURES, 5),
    circuitGraceWindowMs: getPositiveInt(process.env.LOGIN_RATE_LIMIT_CIRCUIT_GRACE_MS, 60_000),
    circuitOpenDurationMs: getPositiveInt(process.env.LOGIN_RATE_LIMIT_CIRCUIT_OPEN_MS, 30_000),
  };
}

/**
 * Extrae la IP del cliente priorizando encabezados confiables de Vercel/proxy
 * (`x-real-ip`, `x-vercel-forwarded-for`) sobre `x-forwarded-for` para mitigar spoofing.
 */
export function extractClientIp(headers: { get(name: string): string | null }): string {
  const realIp = headers.get('x-real-ip')?.trim();
  if (realIp) return realIp;

  const vercelFwd = headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim();
  if (vercelFwd) return vercelFwd;

  const xff = headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  if (xff) return xff;

  return 'local';
}

/**
 * Genera un hash SHA-256 truncado para no almacenar ni registrar NITs/correos/IPs en claro.
 */
export function hashRateLimitKey(scope: 'ip' | 'id' | 'ip_id', rawValue: string): string {
  const normalized = rawValue.trim().toLowerCase();
  const digest = crypto.createHash('sha256').update(`${scope}:${normalized}`).digest('hex');
  return `${scope}:${digest.slice(0, 32)}`;
}

interface BucketEntry {
  count: number;
  windowStart: number;
}

/**
 * Capa L1 en memoria (local a cada instancia serverless; NO compartida entre réplicas).
 * Sirve como micro-escudo de latencia 0ms contra ráfagas locales y como degradación acotada.
 */
export class InMemoryLoginRateLimiter implements LoginRateLimiter {
  public readonly isDistributed = false;
  private readonly buckets = new Map<string, BucketEntry>();
  private readonly configProvider: () => RateLimiterConfig;

  constructor(configProvider: () => RateLimiterConfig = getLoginRateLimitConfig) {
    this.configProvider = configProvider;
  }

  private pruneExpired(now: number, windowMs: number, maxEntries: number) {
    for (const [k, entry] of this.buckets.entries()) {
      if (now - entry.windowStart >= windowMs) {
        this.buckets.delete(k);
      }
    }
    while (this.buckets.size >= maxEntries) {
      const oldestKey = this.buckets.keys().next().value;
      if (!oldestKey) break;
      this.buckets.delete(oldestKey);
    }
  }

  private consumeBucket(
    key: string,
    max: number,
    now: number,
    windowMs: number
  ): { allowed: boolean; remaining: number; retryAfterSeconds: number } {
    const existing = this.buckets.get(key);
    if (!existing || now - existing.windowStart >= windowMs) {
      this.buckets.set(key, { count: 1, windowStart: now });
      return {
        allowed: true,
        remaining: Math.max(0, max - 1),
        retryAfterSeconds: Math.ceil(windowMs / 1000),
      };
    }

    existing.count += 1;
    const allowed = existing.count <= max;
    const retryAfterSeconds = Math.max(1, Math.ceil((windowMs - (now - existing.windowStart)) / 1000));
    return {
      allowed,
      remaining: Math.max(0, max - existing.count),
      retryAfterSeconds,
    };
  }

  public async checkWithLimits(
    ip: string,
    identifier: string,
    maxPerIp: number,
    maxPerIpId: number,
    now: number = Date.now()
  ): Promise<RateLimitCheckResult> {
    const cfg = this.configProvider();
    this.pruneExpired(now, cfg.windowMs, cfg.maxEntries);

    const ipKey = hashRateLimitKey('ip', ip || 'unknown');
    const ipIdKey = hashRateLimitKey('ip_id', `${ip || 'unknown'}|${identifier || 'empty'}`);

    const ipRes = this.consumeBucket(ipKey, maxPerIp, now, cfg.windowMs);
    const ipIdRes = this.consumeBucket(ipIdKey, maxPerIpId, now, cfg.windowMs);

    const allowed = ipRes.allowed && ipIdRes.allowed;
    return {
      allowed,
      remaining: Math.min(ipRes.remaining, ipIdRes.remaining),
      retryAfterSeconds: allowed ? 0 : Math.max(ipRes.retryAfterSeconds, ipIdRes.retryAfterSeconds),
      isDistributed: false,
      adapter: 'in_memory_l1',
    };
  }

  public async checkAndConsume(ip: string, identifier: string): Promise<RateLimitCheckResult> {
    const cfg = this.configProvider();
    return this.checkWithLimits(ip, identifier, cfg.maxPerIp, cfg.maxPerIpId);
  }

  public reset() {
    this.buckets.clear();
  }
}

export interface L2RpcClient {
  rpc(fnName: string, params: Record<string, unknown>): Promise<{ data: any; error: any }>;
}

/**
 * Adaptador Híbrido L1 (In-Memory) + L2 (PostgreSQL LOGGED RPC vía service_role) con Circuit Breaker.
 *
 * NOTA ARQUITECTÓNICA SOBRE EL CIRCUIT BREAKER:
 * El estado del Circuit Breaker (`consecutiveFailures`, `firstFailureAt`, `circuitOpenUntil`) es
 * **estrictamente local a cada instancia serverless de Vercel** (no compartido entre réplicas).
 * Si L2 falla de forma sostenida en una instancia, el circuito abre devolviendo `unavailable: true`
 * (HTTP 503) para evitar que la degradación L1 se convierta en una ventana indefinida de evasión.
 */
export class HybridPostgresLoginRateLimiter implements LoginRateLimiter {
  public readonly isDistributed = true;
  private readonly l1: InMemoryLoginRateLimiter;
  private readonly configProvider: () => RateLimiterConfig;
  private readonly l2ClientFactory: () => L2RpcClient;
  private readonly nowProvider: () => number;

  // Estado del Circuit Breaker (local a la instancia)
  private consecutiveFailures = 0;
  private firstFailureAt: number | null = null;
  private circuitOpenUntil: number | null = null;

  constructor(options?: {
    configProvider?: () => RateLimiterConfig;
    l2ClientFactory?: () => L2RpcClient;
    nowProvider?: () => number;
  }) {
    this.configProvider = options?.configProvider || getLoginRateLimitConfig;
    this.l1 = new InMemoryLoginRateLimiter(this.configProvider);
    this.nowProvider = options?.nowProvider || (() => Date.now());
    this.l2ClientFactory =
      options?.l2ClientFactory ||
      (() =>
        createValidatedAdminClient(
          process.env.NEXT_PUBLIC_SUPABASE_URL,
          process.env.SUPABASE_SERVICE_ROLE_KEY,
          'rate-limiter-l2'
        ) as unknown as L2RpcClient);
  }

  private async callL2WithTimeout(fnName: string, params: Record<string, unknown>, timeoutMs: number): Promise<any> {
    const client = this.l2ClientFactory();
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const rpcPromise = client.rpc(fnName, params);
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('L2_RPC_TIMEOUT')), timeoutMs);
      });
      const { data, error } = await Promise.race([rpcPromise, timeoutPromise]);
      if (error) {
        throw new Error(`L2_RPC_ERROR:${error.code || 'UNKNOWN'}`);
      }
      return data;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private markL2Success() {
    this.consecutiveFailures = 0;
    this.firstFailureAt = null;
    this.circuitOpenUntil = null;
  }

  private recordL2ErrorAndCheckOpen(now: number, cfg: RateLimiterConfig): boolean {
    if (this.firstFailureAt === null) {
      this.firstFailureAt = now;
    }
    this.consecutiveFailures += 1;

    const elapsedGrace = now - this.firstFailureAt;
    if (
      this.consecutiveFailures >= cfg.circuitFailureThreshold ||
      elapsedGrace > cfg.circuitGraceWindowMs
    ) {
      this.circuitOpenUntil = now + cfg.circuitOpenDurationMs;
      return true;
    }
    return false;
  }

  public getCircuitState() {
    return {
      consecutiveFailures: this.consecutiveFailures,
      firstFailureAt: this.firstFailureAt,
      circuitOpenUntil: this.circuitOpenUntil,
    };
  }

  public async checkAndConsume(ip: string, identifier: string): Promise<RateLimitCheckResult> {
    const cfg = this.configProvider();
    const now = this.nowProvider();

    // 1. Micro-escudo L1 local (frena ráfagas repetitivas en la misma instancia sin tocar PostgreSQL)
    const l1Pre = await this.l1.checkWithLimits(ip, identifier, cfg.maxPerIp, cfg.maxPerIpId, now);
    if (!l1Pre.allowed) {
      return {
        ...l1Pre,
        isDistributed: true,
        adapter: 'hybrid_l1_postgres_l2',
      };
    }

    // 2. Verificar si el Circuit Breaker de L2 está abierto en esta instancia
    if (this.circuitOpenUntil !== null && now < this.circuitOpenUntil) {
      return {
        allowed: false,
        unavailable: true,
        remaining: 0,
        retryAfterSeconds: Math.max(1, Math.ceil((this.circuitOpenUntil - now) / 1000)),
        isDistributed: false,
        degraded: true,
        adapter: 'hybrid_l1_postgres_l2',
      };
    }

    const ipHash = hashRateLimitKey('ip', ip || 'unknown');
    const idHash = hashRateLimitKey('id', identifier || 'empty');
    const ipIdHash = hashRateLimitKey('ip_id', `${ip || 'unknown'}|${identifier || 'empty'}`);

    // 3. Consultar L2 PostgreSQL (autoritativo compartido entre instancias)
    try {
      const data = await this.callL2WithTimeout(
        'check_login_rate_limit_atomic',
        {
          p_ip_hash: ipHash,
          p_ip_id_hash: ipIdHash,
          p_id_hash: idHash,
          p_window_ms: cfg.windowMs,
          p_max_ip: cfg.maxPerIp,
          p_max_ip_id: cfg.maxPerIpId,
          p_failure_window_ms: cfg.failureWindowMs,
        },
        cfg.l2TimeoutMs
      );

      this.markL2Success();
      const allowed = Boolean(data?.allowed);
      return {
        allowed,
        remaining: typeof data?.remaining === 'number' ? data.remaining : allowed ? 1 : 0,
        retryAfterSeconds: typeof data?.retry_after_seconds === 'number' ? data.retry_after_seconds : allowed ? 0 : 60,
        isDistributed: true,
        adapter: 'hybrid_l1_postgres_l2',
      };
    } catch {
      const opened = this.recordL2ErrorAndCheckOpen(now, cfg);
      if (opened) {
        console.error('[RATE_LIMIT_L2_CIRCUIT_OPEN] Cortocircuito abierto por fallo sostenido de L2.');
        return {
          allowed: false,
          unavailable: true,
          remaining: 0,
          retryAfterSeconds: Math.max(1, Math.ceil(cfg.circuitOpenDurationMs / 1000)),
          isDistributed: false,
          degraded: true,
          adapter: 'hybrid_l1_postgres_l2',
        };
      }

      // Degradación controlada breve a L1 estricto (sin PII en logs)
      console.warn('[RATE_LIMIT_L2_DEGRADED] Degradando temporalmente a L1 estricto.');
      const strictL1 = await this.l1.checkWithLimits(
        `degraded:${ip}`,
        identifier,
        cfg.strictL1MaxPerIp,
        cfg.strictL1MaxPerIpId,
        now
      );
      return {
        ...strictL1,
        degraded: true,
        isDistributed: false,
        adapter: 'hybrid_l1_postgres_l2',
      };
    }
  }

  public async recordFailure(ip: string, identifier: string): Promise<void> {
    const cfg = this.configProvider();
    const now = this.nowProvider();
    if (this.circuitOpenUntil !== null && now < this.circuitOpenUntil) {
      return;
    }

    const idHash = hashRateLimitKey('id', identifier || 'empty');
    const ipIdHash = hashRateLimitKey('ip_id', `${ip || 'unknown'}|${identifier || 'empty'}`);

    try {
      await this.callL2WithTimeout(
        'record_login_failure_atomic',
        {
          p_ip_id_hash: ipIdHash,
          p_id_hash: idHash,
          p_failure_window_ms: cfg.failureWindowMs,
          p_ip_id_threshold: cfg.ipIdFailureThreshold,
          p_id_threshold: cfg.idFailureThreshold,
        },
        cfg.l2TimeoutMs
      );
      this.markL2Success();
    } catch {
      this.recordL2ErrorAndCheckOpen(now, cfg);
      console.warn('[RATE_LIMIT_L2_RECORD_FAILURE_ERROR] No se pudo registrar fallo en L2.');
    }
  }

  public async clearFailure(ip: string, identifier: string): Promise<void> {
    const cfg = this.configProvider();
    const ipIdHash = hashRateLimitKey('ip_id', `${ip || 'unknown'}|${identifier || 'empty'}`);

    try {
      await this.callL2WithTimeout(
        'clear_login_failure_atomic',
        { p_ip_id_hash: ipIdHash },
        cfg.l2TimeoutMs
      );
      this.markL2Success();
    } catch {
      // No bloquear un login ya autenticado si la limpieza de ip_id falla transitoriamente
      console.warn('[RATE_LIMIT_L2_CLEAR_FAILURE_ERROR] No se pudo limpiar cubeta ip_id en L2.');
    }
  }

  public reset() {
    this.l1.reset();
    this.consecutiveFailures = 0;
    this.firstFailureAt = null;
    this.circuitOpenUntil = null;
  }
}

let activeRateLimiter: LoginRateLimiter = new HybridPostgresLoginRateLimiter();

export function getLoginRateLimiter(): LoginRateLimiter {
  return activeRateLimiter;
}

export function setLoginRateLimiter(limiter: LoginRateLimiter) {
  activeRateLimiter = limiter;
}
