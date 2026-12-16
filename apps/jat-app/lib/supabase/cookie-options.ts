import type { CookieOptions } from '@supabase/ssr';

export function isHttpsEnvironment(requestUrl?: string): boolean {
  if (requestUrl) {
    try {
      const parsed = new URL(requestUrl);
      if (parsed.protocol === 'https:') return true;
      if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') {
        return false;
      }
    } catch {
      // Fallback below
    }
  }
  return process.env.VERCEL === '1' || process.env.NODE_ENV === 'production';
}

/**
 * Enforces HttpOnly + SameSite=Lax + Secure (on HTTPS) on all Supabase auth cookies
 * so browser JavaScript can never read access_token or refresh_token (`D-055`).
 */
export function withHttpOnlyCookieOptions(
  options: CookieOptions | undefined,
  isHttps: boolean
): CookieOptions {
  return {
    ...options,
    path: options?.path || '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttps,
  };
}

/**
 * Verifies same-origin on state-changing browser BFF requests to mitigate CSRF.
 */
export function isSameOriginRequest(request: Request): boolean {
  const method = request.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return true;
  }

  const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
  if (!host) return false;

  const origin = request.headers.get('origin');
  if (origin) {
    try {
      return new URL(origin).host === host;
    } catch {
      return false;
    }
  }

  const referer = request.headers.get('referer');
  if (referer) {
    try {
      return new URL(referer).host === host;
    } catch {
      return false;
    }
  }

  // Reject state-changing browser requests missing both Origin and Referer
  return false;
}
