import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const appRoot = path.resolve(__dirname, '..');
const envStagingPath = path.join(appRoot, '.env.staging');

if (!fs.existsSync(envStagingPath)) {
  console.error('[dev:staging] ERROR: apps/jat-app/.env.staging no existe.');
  process.exit(1);
}

const loaded = {};
const content = fs.readFileSync(envStagingPath, 'utf8');
for (const line of content.split(/\r?\n/)) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) continue;
  const idx = trimmed.indexOf('=');
  if (idx > 0) {
    loaded[trimmed.slice(0, idx).trim()] = trimmed.slice(idx + 1).trim();
  }
}

const url = (loaded.NEXT_PUBLIC_SUPABASE_URL || '').trim();
const anonKey = (loaded.NEXT_PUBLIC_SUPABASE_ANON_KEY || '').trim();

if (!url || !anonKey) {
  console.error('[dev:staging] ERROR: Faltan NEXT_PUBLIC_SUPABASE_URL o NEXT_PUBLIC_SUPABASE_ANON_KEY en .env.staging.');
  process.exit(1);
}

let parsed;
try {
  parsed = new URL(url);
} catch {
  console.error('[dev:staging] ERROR: NEXT_PUBLIC_SUPABASE_URL malformada en .env.staging.');
  process.exit(1);
}

if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'sfasatzcowqwrtgsbagh.supabase.co') {
  console.error('[dev:staging] BLOQUEADO: NEXT_PUBLIC_SUPABASE_URL no apunta exactamente a Staging (sfasatzcowqwrtgsbagh).');
  process.exit(1);
}

const env = { ...process.env, ...loaded };
delete env.JATAPP_PRODUCTION_DEPLOY;
delete env.DATABASE_URL;

console.log('[dev:staging] Iniciando Next.js en modo desarrollo apuntando exclusivamente a Staging (sfasatzcowqwrtgsbagh).');

const child = spawn('npx', ['next', 'dev'], {
  cwd: appRoot,
  env,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});

child.on('exit', (code) => process.exit(code ?? 0));
