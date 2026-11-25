import { createClient } from '@supabase/supabase-js';
import * as fs from 'fs';
import * as path from 'path';
import ws from 'ws';
import { assertSafeSupabaseUrl } from '../lib/supabase/env-guard';

// Original: const envPath = path.resolve(__dirname, '../.env.local'); (apuntaba a Producción; prohibido usar .env.local como fallback en scripts de prueba)
const envPath = path.resolve(__dirname, '../.env.development.local');
if (!fs.existsSync(envPath)) {
  throw new Error('[ENV-GUARD] No existe .env.development.local. Ejecución detenida.');
}
const envContent = fs.readFileSync(envPath, 'utf8');
const env: Record<string, string> = {};
envContent.split('\n').forEach((line) => {
  const [k, ...rest] = line.split('=');
  if (k && rest.length > 0) env[k.trim()] = rest.join('=').trim();
});

const supabaseUrl = assertSafeSupabaseUrl(env.NEXT_PUBLIC_SUPABASE_URL, 'scripts/check_profiles');
const client = createClient(supabaseUrl, env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
  auth: { persistSession: false },
  realtime: { transport: ws as any },
});

async function main() {
  await client.auth.signInWithPassword({
    email: 'admin_cap_qa@motojat.com',
    password: 'TestPassword123!',
  });
  const { data, error } = await client.from('profiles').select('id, full_name, role');
  console.log('Profiles in DB:', data, 'Error:', error);
}

main().catch(console.error);
