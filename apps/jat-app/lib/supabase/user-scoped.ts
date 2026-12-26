import { createClient as createSupabaseClient, type SupabaseClient } from '@supabase/supabase-js';
import { createClient as createServerClient } from '@/lib/supabase/server';
import { assertSafeSupabaseUrl } from '@/lib/supabase/env-guard';

/**
 * Returns a Supabase client bound to the authenticated user's context
 * (Bearer JWT for mobile Dual Transport or Next.js HttpOnly cookies for WebApp),
 * preserving strict PostgreSQL RLS (`auth.uid()`) without using service_role.
 */
export async function getUserScopedSupabaseClient(
  accessToken: string | null,
  transport: 'bearer' | 'cookie',
  context: string
): Promise<SupabaseClient> {
  if (transport === 'bearer' && accessToken) {
    const supabaseUrl = assertSafeSupabaseUrl(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      `${context}:bearer`
    );
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
    if (!anonKey) {
      throw new Error(`[${context}] NEXT_PUBLIC_SUPABASE_ANON_KEY no está configurada.`);
    }

    return createSupabaseClient(supabaseUrl, anonKey, {
      global: {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      },
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
  }

  return (await createServerClient()) as unknown as SupabaseClient;
}
