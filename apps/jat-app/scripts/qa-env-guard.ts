import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import * as fs from 'fs';
import * as path from 'path';
import ws from 'ws';
import {
  PROD_PROJECT_REF,
  PROD_SUPABASE_HOST,
  STAGING_PROJECT_REF,
  STAGING_SUPABASE_HOST,
  assertSafeSupabaseUrl,
} from '../lib/supabase/env-guard';

export interface StagingQaEnv {
  supabaseUrl: string;
  supabaseAnonKey: string;
  supabaseServiceRoleKey: string;
  sourceFile: string;
}

/**
 * Valida de forma estricta que una URL pertenezca exclusivamente a Supabase Staging.
 * Rechaza Production, placeholders y hosts desconocidos incluso si se pasa manualmente.
 */
export function assertStagingOnlyUrl(rawUrl: string | undefined, context: string): string {
  const checked = assertSafeSupabaseUrl(rawUrl, context);
  const host = new URL(checked).hostname.toLowerCase();

  if (host === PROD_SUPABASE_HOST || checked.includes(PROD_PROJECT_REF)) {
    throw new Error(
      `[QA-ENV-GUARD] BLOQUEADO (${context}): Production (${PROD_PROJECT_REF}) prohibido en scripts QA.`
    );
  }

  if (host !== STAGING_SUPABASE_HOST) {
    throw new Error(
      `[QA-ENV-GUARD] BLOQUEADO (${context}): Se requiere exactamente Staging (${STAGING_PROJECT_REF}), recibido '${host}'.`
    );
  }

  return checked;
}

function parseEnvFile(filePath: string): Record<string, string> {
  const result: Record<string, string> = {};
  const content = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf('=');
    if (idx > 0) {
      result[trimmed.slice(0, idx).trim()] = trimmed.slice(idx + 1).trim();
    }
  }
  return result;
}

/**
 * Carga y valida variables de entorno de QA exclusivamente desde .env.staging o .env.development.local.
 */
export function loadStagingQaEnv(context: string): StagingQaEnv {
  const appRoot = path.resolve(__dirname, '..');
  const candidates = ['.env.staging', '.env.development.local'];
  let chosenPath: string | null = null;

  for (const name of candidates) {
    const full = path.join(appRoot, name);
    if (fs.existsSync(full)) {
      chosenPath = full;
      break;
    }
  }

  if (!chosenPath) {
    throw new Error(
      `[QA-ENV-GUARD] (${context}): No existe .env.staging ni .env.development.local.`
    );
  }

  const parsed = parseEnvFile(chosenPath);
  const supabaseUrl = assertStagingOnlyUrl(parsed.NEXT_PUBLIC_SUPABASE_URL, context);
  const supabaseAnonKey = (parsed.NEXT_PUBLIC_SUPABASE_ANON_KEY || '').trim();
  const supabaseServiceRoleKey = (parsed.SUPABASE_SERVICE_ROLE_KEY || '').trim();

  if (!supabaseAnonKey || !supabaseServiceRoleKey) {
    throw new Error(
      `[QA-ENV-GUARD] (${context}): Faltan NEXT_PUBLIC_SUPABASE_ANON_KEY o SUPABASE_SERVICE_ROLE_KEY en ${path.basename(chosenPath)}.`
    );
  }

  return {
    supabaseUrl,
    supabaseAnonKey,
    supabaseServiceRoleKey,
    sourceFile: path.basename(chosenPath),
  };
}

/**
 * Crea un cliente administrativo (service_role) validado exclusivamente contra Staging.
 */
export function createQaAdminClient(context: string, envOverride?: StagingQaEnv): SupabaseClient {
  const env = envOverride ?? loadStagingQaEnv(context);
  assertStagingOnlyUrl(env.supabaseUrl, context);

  if (!env.supabaseServiceRoleKey) {
    throw new Error(`[QA-ENV-GUARD] (${context}): SUPABASE_SERVICE_ROLE_KEY ausente.`);
  }

  return createClient(env.supabaseUrl, env.supabaseServiceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    realtime: { transport: ws as unknown as typeof WebSocket },
  });
}
