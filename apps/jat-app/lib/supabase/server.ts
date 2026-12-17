import { createServerClient, type CookieOptions } from '@supabase/ssr';
import { cookies } from 'next/headers';
import { assertSafeSupabaseUrl } from './env-guard';
import { isHttpsEnvironment, withHttpOnlyCookieOptions } from './cookie-options';

export async function createClient() {
  const cookieStore = await cookies();
  const isHttps = isHttpsEnvironment();

  // Original: const supabaseUrl = assertSafeSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://placeholder-project.supabase.co', 'server-client');
  // Original: const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || 'placeholder-key';
  // Motivo del reemplazo: fail-closed sin fallbacks placeholder, consistente con client.ts y middleware.ts.
  const rawUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!rawUrl || !supabaseAnonKey) {
    throw new Error(
      '[JATapp ENV] Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_ANON_KEY (server-client)'
    );
  }

  const supabaseUrl = assertSafeSupabaseUrl(rawUrl, 'server-client');

  const cookieMap = new Map<string, string>(
    cookieStore.getAll().map((c) => [c.name, c.value])
  );

  return createServerClient(supabaseUrl, supabaseAnonKey, {
    cookies: {
      getAll() {
        return Array.from(cookieMap.entries()).map(([name, value]) => ({ name, value }));
      },
      setAll(cookiesToSet: { name: string; value: string; options: CookieOptions }[]) {
        cookiesToSet.forEach(({ name, value }) => {
          if (value) {
            cookieMap.set(name, value);
          } else {
            cookieMap.delete(name);
          }
        });
        try {
          cookiesToSet.forEach(({ name, value, options }) =>
            cookieStore.set(name, value, withHttpOnlyCookieOptions(options, isHttps))
          );
        } catch {
          // The `setAll` method was called from a Server Component.
        }
      },
    },
  });
}
