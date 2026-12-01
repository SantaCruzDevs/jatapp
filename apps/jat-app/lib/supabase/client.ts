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

  const supabaseUrl = assertSafeSupabaseUrl(rawUrl, 'browser-client');

  return createBrowserClient(supabaseUrl, supabaseAnonKey);
}