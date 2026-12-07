import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export const PROD_PROJECT_REF = 'kttrzfwgccsukwkgogox';
export const STAGING_PROJECT_REF = 'sfasatzcowqwrtgsbagh';
export const PROD_SUPABASE_HOST = `${PROD_PROJECT_REF}.supabase.co`;
export const STAGING_SUPABASE_HOST = `${STAGING_PROJECT_REF}.supabase.co`;
const PLACEHOLDER_SUPABASE_HOST = 'placeholder-project.supabase.co';

function isLocalHostname(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '::1' ||
    hostname.startsWith('192.168.') ||
    hostname.startsWith('10.') ||
    hostname.startsWith('30.30.')
  );
}

/**
 * Distingue despliegue legítimo de Producción frente a desarrollo/ejecución local o Staging.
 * No depende de NODE_ENV ni permite que una variable pública (NEXT_PUBLIC_APP_ENV) autorice
 * Producción por sí sola en servidor durante `next build` / `next start` locales.
 */
// Original:
// export function isAuthorizedProductionDeployment(): boolean {
//   if (process.env.NODE_ENV === 'development') return false;
//   if (typeof window !== 'undefined' && isLocalHostname(window.location.hostname)) return false;
//   const isProdDeployFlag =
//     process.env.VERCEL_ENV === 'production' ||
//     process.env.NEXT_PUBLIC_VERCEL_ENV === 'production' ||
//     process.env.NEXT_PUBLIC_APP_ENV === 'production';
//   return isProdDeployFlag;
// }
// Motivo del reemplazo: una variable pública (NEXT_PUBLIC_APP_ENV) no debe autorizar Producción por sí sola en servidor; se exige evidencia confiable de despliegue productivo (VERCEL=1 + VERCEL_ENV=production o bandera server-only).
export function isAuthorizedProductionDeployment(): boolean {
  if (process.env.NODE_ENV === 'development') {
    return false;
  }

  if (typeof window !== 'undefined') {
    if (isLocalHostname(window.location.hostname)) {
      return false;
    }
    return process.env.NEXT_PUBLIC_VERCEL_ENV === 'production';
  }

  const isVercelProduction =
    process.env.VERCEL === '1' && process.env.VERCEL_ENV === 'production';
  const isExplicitServerProd = process.env.JATAPP_PRODUCTION_DEPLOY === 'true';

  return isVercelProduction || isExplicitServerProd;
}

/**
 * Validación fail-closed con parsing estricto `new URL()`:
 * - Exige protocolo HTTPS.
 * - Valida hostname y Project Ref exactos (rechaza dominios parecidos o subdominios).
 * - Bloquea Producción (`kttrzfwgccsukwkgogox.supabase.co`) en toda ejecución local o Staging.
 */
// Original:
// export function assertSafeSupabaseUrl(rawUrl: string | undefined, context = 'Supabase client'): string {
//   const url = (rawUrl || '').trim();
//   if (!url) throw new Error(`[ENV-GUARD] URL de Supabase no configurada (${context}).`);
//   if (url.includes(PROD_PROJECT_REF) && !isAuthorizedProductionDeployment()) {
//     throw new Error(...);
//   }
//   return url;
// }
// Motivo del reemplazo: reemplazar coincidencia por subcadena (`includes`) por validación exacta de protocolo HTTPS, hostname y Project Ref mediante `new URL()`.
export function assertSafeSupabaseUrl(rawUrl: string | undefined, context = 'Supabase client'): string {
  const url = (rawUrl || '').trim();
  if (!url) {
    throw new Error(`[ENV-GUARD] URL de Supabase no configurada (${context}).`);
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`[ENV-GUARD] URL de Supabase malformada (${context}).`);
  }

  if (parsed.protocol !== 'https:') {
    const host = parsed.hostname.toLowerCase();
    const isStrictlyLocalHost = host === '127.0.0.1' || host === 'localhost';
    const allowLocalHttp =
      typeof window === 'undefined' &&
      !isAuthorizedProductionDeployment() &&
      process.env.JATAPP_ALLOW_LOCAL_HTTP_SUPABASE === 'true';

    if (parsed.protocol === 'http:' && isStrictlyLocalHost && allowLocalHttp) {
      return url;
    }

    throw new Error(`[ENV-GUARD] BLOQUEADO (${context}): Se requiere protocolo HTTPS.`);
  }

  const host = parsed.hostname.toLowerCase();

  if (host === PLACEHOLDER_SUPABASE_HOST) {
    return url;
  }

  if (host === STAGING_SUPABASE_HOST) {
    return url;
  }

  if (host === PROD_SUPABASE_HOST) {
    if (!isAuthorizedProductionDeployment()) {
      throw new Error(
        `[ENV-GUARD] BLOQUEADO (${context}): La ejecución local o Staging no puede conectarse al proyecto de Producción (${PROD_PROJECT_REF}). Verifica .env.development.local y utiliza Staging (${STAGING_PROJECT_REF}).`
      );
    }
    return url;
  }

  throw new Error(
    `[ENV-GUARD] BLOQUEADO (${context}): Hostname Supabase no autorizado (${host}).`
  );
}

/**
 * Inicializa un cliente administrativo (`SERVICE_ROLE`) validando que:
 * 1) No se ejecute en el navegador.
 * 2) La URL pase `assertSafeSupabaseUrl`.
 */
export function createValidatedAdminClient(
  rawUrl = process.env.NEXT_PUBLIC_SUPABASE_URL,
  serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY,
  context = 'admin-service-role'
): SupabaseClient {
  if (typeof window !== 'undefined') {
    throw new Error(`[ENV-GUARD] BLOQUEADO (${context}): SERVICE_ROLE no puede utilizarse en el navegador.`);
  }

  const supabaseUrl = assertSafeSupabaseUrl(rawUrl, context);
  const key = (serviceRoleKey || '').trim();

  if (!key) {
    throw new Error(`[ENV-GUARD] Credenciales administrativas del servidor no configuradas (${context}).`);
  }

  return createClient(supabaseUrl, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}
