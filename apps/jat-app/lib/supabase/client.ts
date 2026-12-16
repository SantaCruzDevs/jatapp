import { createBrowserClient } from '@supabase/ssr';
import { assertSafeSupabaseUrl } from './env-guard';

export function createClient() {
  const rawUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!rawUrl || !supabaseAnonKey) {
    throw new Error(
      '[JATapp ENV] Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_ANON_KEY'
    );
  }

  // Validates target environment (blocks accidental Production URL in Staging/Local)
  assertSafeSupabaseUrl(rawUrl, 'browser-client');

  const proxyUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/api/supabase`
      : 'http://127.0.0.1/api/supabase';

  return createBrowserClient(proxyUrl, supabaseAnonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}
