# JATapp — Estrategia de Entornos y Aislamiento Staging / Production

## 1. Mapa de Entornos

| Entorno | Proyecto Supabase (`ref`) | Origen de Variables | Mecanismo de Carga |
|---|---|---|---|
| **Desarrollo Local (Staging)** | `sfasatzcowqwrtgsbagh` | `apps/jat-app/.env.staging`, `.env.development.local`, `.env.local` | `pnpm --filter jat-app dev:staging` (carga explícita de `.env.staging` via `scripts/run-dev-staging.mjs`) o `pnpm --filter jat-app dev` (Next.js carga `.env.development.local` / `.env.local`, ambos apuntando a Staging). |
| **Vercel Preview (`staging`)** | `sfasatzcowqwrtgsbagh` | Vercel Project Settings (`Preview` Environment) | Inyectado por Vercel en build/runtime; `VERCEL_ENV=preview`, por lo que `env-guard.ts` rechaza cualquier URL de Producción (`kttrzfwgccsukwkgogox`). |
| **Vercel Production (`main`)** | `kttrzfwgccsukwkgogox` | Vercel Project Settings (`Production` Environment) | Inyectado por Vercel únicamente cuando `VERCEL=1 && VERCEL_ENV=production` (o `JATAPP_PRODUCTION_DEPLOY=true` en servidor). |

---

## 2. Reglas de Seguridad Fail-Closed

1. **Clientes Next.js (`client.ts`, `server.ts`, `middleware.ts`):**
   - Exigen `NEXT_PUBLIC_SUPABASE_URL` y `NEXT_PUBLIC_SUPABASE_ANON_KEY` (sin fallbacks placeholder).
   - Validan la URL mediante `assertSafeSupabaseUrl()` (`lib/supabase/env-guard.ts`), bloqueando Producción en todo entorno local o Preview.
2. **Scripts QA (`apps/jat-app/scripts/`):**
   - Utilizan el helper centralizado `scripts/qa-env-guard.ts` (`loadStagingQaEnv`, `assertStagingOnlyUrl`, `createQaAdminClient`).
   - Rechazan Producción (`kttrzfwgccsukwkgogox`), placeholders y cualquier host distinto de `sfasatzcowqwrtgsbagh.supabase.co`.
3. **Resguardo local:**
   - `.env.local` en el workspace fue aislado hacia Staging; la copia previa fue respaldada fuera de Git (`F:\Backups Antigravity\JATapp\EnvBackup\.env.local.prod_backup`).
