import { createBrowserClient } from '@supabase/ssr';
import { assertSafeSupabaseUrl } from './env-guard';

export function createClient() {
  // Original: const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://placeholder-project.supabase.co'; (sin validación de entorno, permitía conexión accidental a Producción)
  const supabaseUrl = assertSafeSupabaseUrl(
    process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://placeholder-project.supabase.co',
    'browser-client'
  );
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || 'placeholder-key';

  return createBrowserClient(supabaseUrl, supabaseAnonKey);
}
