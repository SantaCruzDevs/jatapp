import { createValidatedAdminClient } from '@/lib/supabase/env-guard';

export type AliasType = 'NIT' | 'EMAIL' | 'LEGACY_SYNTHETIC';

export type ParsedLoginIdentifier =
  | { type: 'EMAIL'; normalized: string }
  | { type: 'NIT'; normalized: string }
  | { type: 'INVALID'; normalized: string };

export interface ProfileLoginAliasRow {
  id: string;
  profile_id: string;
  company_id: string | null;
  alias_type: AliasType;
  alias_value: string;
  alias_normalized: string;
  is_active: boolean;
  is_legacy: boolean;
}

export type ResolveLoginResult =
  | {
      status: 'resolved';
      authEmail: string;
      profileId: string | null;
      isLegacy: boolean;
      source: 'alias_nit' | 'alias_email' | 'legacy_fallback' | 'direct_email';
    }
  | {
      status: 'conflict';
      reason: string;
    }
  | {
      status: 'not_found';
    };

export function createIdentityAdminClient(context = 'corporate-identity') {
  return createValidatedAdminClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    context
  );
}

/**
 * Normaliza un NIT corporativo de forma idéntica a `public.normalize_company_nit(text)`:
 * trim, uppercase, solo alfanuméricos.
 */
export function normalizeCompanyNit(rawNit: string | null | undefined): string | null {
  if (!rawNit) return null;
  const normalized = rawNit.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!normalized) return null;
  const digits = normalized.replace(/\D/g, '');
  if (digits.length < 5) return null;
  return normalized;
}

/**
 * Identifica si un correo pertenece a dominios internos/sintéticos que jamás deben
 * exponerse al navegador ni aceptarse como correo real de contacto (`D-033`, `D-034`).
 */
export function isInternalOrSyntheticEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  const lower = email.trim().toLowerCase();
  return lower.endsWith('@internal.motojat.com') || lower.endsWith('@corp.motojat.com');
}

/**
 * Construye el identificador interno determinista para empresas sin correo real (`D-033`).
 */
export function buildInternalFallbackEmail(companyId: string): string {
  return `corp-${companyId}@internal.motojat.com`;
}

/**
 * Normaliza el identificador ingresado en login (correo electrónico o NIT).
 */
export function normalizeLoginIdentifier(rawIdentifier: string | null | undefined): ParsedLoginIdentifier {
  const trimmed = (rawIdentifier || '').trim();
  if (!trimmed) {
    return { type: 'INVALID', normalized: '' };
  }

  if (trimmed.includes('@')) {
    const lower = trimmed.toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lower)) {
      return { type: 'INVALID', normalized: '' };
    }
    return { type: 'EMAIL', normalized: lower };
  }

  const normalizedNit = normalizeCompanyNit(trimmed);
  if (!normalizedNit) {
    return { type: 'INVALID', normalized: '' };
  }
  return { type: 'NIT', normalized: normalizedNit };
}

/**
 * Resuelve en servidor un identificador (NIT o correo) hacia el correo real de `auth.users`
 * sin exponer nunca emails internos/sintéticos al cliente (`D-033`, `D-034`, `D-035`, `D-038`).
 */
export async function resolveLoginAliasServerSide(
  supabaseAdmin: any,
  rawIdentifier: string
): Promise<ResolveLoginResult> {
  const parsed = normalizeLoginIdentifier(rawIdentifier);
  if (parsed.type === 'INVALID') {
    return { status: 'not_found' };
  }

  if (parsed.type === 'EMAIL') {
    // Bloquear intentos de login directo usando dominios internos/sintéticos (`D-034`)
    if (isInternalOrSyntheticEmail(parsed.normalized)) {
      return { status: 'not_found' };
    }

    const { data: aliases, error: aliasErr } = await supabaseAdmin
      .from('profile_login_aliases')
      .select('id, profile_id, company_id, alias_type, alias_normalized, is_active, is_legacy')
      .eq('alias_type', 'EMAIL')
      .eq('alias_normalized', parsed.normalized)
      .eq('is_active', true);

    if (aliasErr) {
      throw new Error(`Error al resolver alias EMAIL: ${aliasErr.message}`);
    }

    const rows = (aliases || []) as ProfileLoginAliasRow[];
    if (rows.length > 1) {
      return {
        status: 'conflict',
        reason: 'Múltiples perfiles activos vinculados al mismo correo. Requiere conciliación administrativa.',
      };
    }

    if (rows.length === 1) {
      const { data: authData, error: authErr } = await supabaseAdmin.auth.admin.getUserById(rows[0].profile_id);
      if (authErr || !authData?.user?.email) {
        return { status: 'not_found' };
      }
      return {
        status: 'resolved',
        authEmail: authData.user.email,
        profileId: rows[0].profile_id,
        isLegacy: Boolean(rows[0].is_legacy),
        source: 'alias_email',
      };
    }

    // Usuarios internos (SUPERADMIN/ADMIN/SUPERVISOR/OPERATOR/DRIVER) o correos sin fila en alias
    return {
      status: 'resolved',
      authEmail: parsed.normalized,
      profileId: null,
      isLegacy: false,
      source: 'direct_email',
    };
  }

  // parsed.type === 'NIT'
  const { data: nitAliases, error: nitErr } = await supabaseAdmin
    .from('profile_login_aliases')
    .select('id, profile_id, company_id, alias_type, alias_normalized, is_active, is_legacy')
    .eq('alias_type', 'NIT')
    .eq('alias_normalized', parsed.normalized)
    .eq('is_active', true);

  if (nitErr) {
    throw new Error(`Error al resolver alias NIT: ${nitErr.message}`);
  }

  const nitRows = (nitAliases || []) as ProfileLoginAliasRow[];
  if (nitRows.length > 1) {
    return {
      status: 'conflict',
      reason: 'Múltiples cuentas corporativas activas asociadas al mismo NIT. Requiere conciliación de Soporte.',
    };
  }

  if (nitRows.length === 1) {
    const { data: authData, error: authErr } = await supabaseAdmin.auth.admin.getUserById(nitRows[0].profile_id);
    if (authErr || !authData?.user?.email) {
      return { status: 'not_found' };
    }
    return {
      status: 'resolved',
      authEmail: authData.user.email,
      profileId: nitRows[0].profile_id,
      isLegacy: Boolean(nitRows[0].is_legacy),
      source: 'alias_nit',
    };
  }

  // Fallback transicional determinista previo a backfill completo (`D-035`, `D-038`):
  // Solo resuelve si la empresa tiene exactamente 1 cuenta CLIENT_USER unívoca legacy (`{digits}@corp.motojat.com`).
  const { data: companiesData, error: compErr } = await supabaseAdmin
    .from('companies')
    .select('id, nit')
    .not('nit', 'is', null);

  if (compErr) {
    throw new Error(`Error al consultar empresas por NIT: ${compErr.message}`);
  }

  const matchingCompanies = (companiesData || []).filter(
    (c: { id: string; nit: string | null }) => normalizeCompanyNit(c.nit) === parsed.normalized
  );

  if (matchingCompanies.length === 0) {
    return { status: 'not_found' };
  }
  if (matchingCompanies.length > 1) {
    return {
      status: 'conflict',
      reason: 'NIT duplicado en múltiples empresas. Requiere conciliación de Soporte.',
    };
  }

  const companyId = matchingCompanies[0].id;
  const { data: links, error: linksErr } = await supabaseAdmin
    .from('company_users')
    .select('profile_id, profiles:profiles!company_users_profile_id_fkey(id, role)')
    .eq('company_id', companyId);

  if (linksErr) {
    throw new Error(`Error al consultar company_users: ${linksErr.message}`);
  }

  const clientCandidates = (links || []).filter(
    (l: any) => l.profiles && l.profiles.role === 'CLIENT_USER'
  );

  if (clientCandidates.length === 0) {
    return { status: 'not_found' };
  }

  if (clientCandidates.length > 1) {
    return {
      status: 'conflict',
      reason: 'La empresa posee múltiples cuentas corporativas sin alias unívoco asignado.',
    };
  }

  const singleProfileId = clientCandidates[0].profile_id as string;
  const { data: authData, error: authErr } = await supabaseAdmin.auth.admin.getUserById(singleProfileId);
  if (authErr || !authData?.user?.email) {
    return { status: 'not_found' };
  }

  const authEmailLower = authData.user.email.toLowerCase();
  const cleanDigits = parsed.normalized.replace(/\D/g, '');
  const expectedLegacyEmail = `${cleanDigits}@corp.motojat.com`.toLowerCase();

  if (authEmailLower !== expectedLegacyEmail && authEmailLower !== buildInternalFallbackEmail(companyId)) {
    return {
      status: 'conflict',
      reason: 'La cuenta corporativa vinculada no coincide con un alias NIT unívoco.',
    };
  }

  return {
    status: 'resolved',
    authEmail: authData.user.email,
    profileId: singleProfileId,
    isLegacy: authEmailLower === expectedLegacyEmail,
    source: 'legacy_fallback',
  };
}

export interface SyncAliasInput {
  profileId: string;
  companyId: string;
  normalizedNit: string | null;
  realEmail: string | null;
  legacySyntheticEmail: string | null;
}

export type SyncAliasResult =
  | { ok: true; synced: AliasType[] }
  | { ok: false; status: 409; code: string; error: string };

function isPgUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const pgErr = err as { code?: string; message?: string; details?: string };
  const code = String(pgErr.code || '').trim();
  if (code === '23505') return true;
  const msg = `${pgErr.message || ''} ${pgErr.details || ''}`.toLowerCase();
  return msg.includes('uq_profile_login_aliases_active_norm') || msg.includes('duplicate key value violates unique constraint');
}

/**
 * Sincroniza de forma idempotente los alias de acceso (`NIT`, `EMAIL`, `LEGACY_SYNTHETIC`)
 * en `public.profile_login_aliases`, detectando colisiones con otros perfiles (`D-035`)
 * tanto en pre-chequeo como ante violación concurrente SQLSTATE `23505` (TOCTOU-safe).
 */
export async function syncCompanyLoginAliases(
  supabaseAdmin: any,
  input: SyncAliasInput
): Promise<SyncAliasResult> {
  const desired: { alias_type: AliasType; alias_value: string; alias_normalized: string; is_legacy: boolean }[] = [];

  if (input.normalizedNit) {
    desired.push({
      alias_type: 'NIT',
      alias_value: input.normalizedNit,
      alias_normalized: input.normalizedNit,
      is_legacy: Boolean(input.legacySyntheticEmail),
    });
  }

  if (input.realEmail && !isInternalOrSyntheticEmail(input.realEmail)) {
    const emailNorm = input.realEmail.trim().toLowerCase();
    desired.push({
      alias_type: 'EMAIL',
      alias_value: emailNorm,
      alias_normalized: emailNorm,
      is_legacy: false,
    });
  }

  if (input.legacySyntheticEmail) {
    const legacyNorm = input.legacySyntheticEmail.trim().toLowerCase();
    desired.push({
      alias_type: 'LEGACY_SYNTHETIC',
      alias_value: legacyNorm,
      alias_normalized: legacyNorm,
      is_legacy: true,
    });
  }

  // 1. Verificar colisiones activas con OTRO profile_id antes de escribir (`D-035`)
  for (const item of desired) {
    const { data: existing, error: checkErr } = await supabaseAdmin
      .from('profile_login_aliases')
      .select('id, profile_id')
      .eq('alias_type', item.alias_type)
      .eq('alias_normalized', item.alias_normalized)
      .eq('is_active', true);

    if (checkErr) {
      throw new Error(`Error al verificar colisión de alias ${item.alias_type}: ${checkErr.message}`);
    }

    const collision = (existing || []).find((r: { profile_id: string }) => r.profile_id !== input.profileId);
    if (collision) {
      return {
        ok: false,
        status: 409,
        code: 'ALIAS_COLLISION_CONFLICT',
        error: `El identificador (${item.alias_type}) ya está asignado a otra cuenta activa. Requiere conciliación manual de Soporte.`,
      };
    }
  }

  // 2. Upsert idempotente por (profile_id, alias_type, alias_normalized)
  //    Si ocurre una condición de carrera concurrente, PostgreSQL lanza SQLSTATE 23505
  //    en `uq_profile_login_aliases_active_norm`, el cual se convierte en 409 CONFLICT.
  const synced: AliasType[] = [];
  for (const item of desired) {
    const { error: upsertErr } = await supabaseAdmin
      .from('profile_login_aliases')
      .upsert(
        {
          profile_id: input.profileId,
          company_id: input.companyId,
          alias_type: item.alias_type,
          alias_value: item.alias_value,
          alias_normalized: item.alias_normalized,
          is_active: true,
          is_legacy: item.is_legacy,
        },
        { onConflict: 'profile_id,alias_type,alias_normalized' }
      );

    if (upsertErr) {
      if (isPgUniqueViolation(upsertErr)) {
        return {
          ok: false,
          status: 409,
          code: 'ALIAS_COLLISION_CONFLICT',
          error: `Conflicto concurrente: el identificador (${item.alias_type}) ya fue asignado a otra cuenta activa.`,
        };
      }
      throw new Error(`Error al registrar alias ${item.alias_type}: ${upsertErr.message}`);
    }
    synced.push(item.alias_type);
  }

  return { ok: true, synced };
}

export interface CorporateProfileCandidate {
  id: string;
  full_name: string;
  role: string;
  is_active?: boolean | null;
  must_change_password?: boolean;
  password_changed_at?: string | null;
  created_at: string;
  auth_email?: string | null;
  identity_mode?: 'REAL_EMAIL' | 'INTERNAL_FALLBACK' | 'LEGACY_SYNTHETIC';
}

export type CorporateResolutionResult =
  | { status: 'none'; profile: null }
  | { status: 'found'; profile: CorporateProfileCandidate }
  | { status: 'conflict'; error: string; count: number };

async function verifyCorporateAuthCandidate(
  supabaseAdmin: any,
  cand: CorporateProfileCandidate,
  expectedRealEmail: string | null,
  expectedInternalEmail: string,
  expectedLegacyEmail: string | null
): Promise<CorporateResolutionResult> {
  const { data: authData, error: authErr } = await supabaseAdmin.auth.admin.getUserById(cand.id);
  if (authErr || !authData?.user?.email) {
    return {
      status: 'conflict',
      count: 1,
      error: 'No se pudo verificar la identidad Auth de la cuenta corporativa vinculada.',
    };
  }

  const authEmail = authData.user.email.toLowerCase();
  if (expectedRealEmail && authEmail === expectedRealEmail) {
    return {
      status: 'found',
      profile: { ...cand, auth_email: authEmail, identity_mode: 'REAL_EMAIL' },
    };
  }
  if (authEmail === expectedInternalEmail) {
    return {
      status: 'found',
      profile: { ...cand, auth_email: authEmail, identity_mode: 'INTERNAL_FALLBACK' },
    };
  }
  if (expectedLegacyEmail && authEmail === expectedLegacyEmail) {
    return {
      status: 'found',
      profile: { ...cand, auth_email: authEmail, identity_mode: 'LEGACY_SYNTHETIC' },
    };
  }

  return {
    status: 'conflict',
    count: 1,
    error:
      'La cuenta vinculada no coincide con ninguno de los identificadores corporativos válidos de la empresa. Concilie manualmente en administración de usuarios.',
  };
}

/**
 * Resolución determinista de la identidad corporativa vinculada a una empresa (`D-033`, `D-035`, `D-038`).
 * - Con 1 único CLIENT_USER: conserva validación directa de identidad Auth.
 * - Con >1 CLIENT_USER: exige NIT normalizado válido y exactamente 1 perfil activo vinculado
 *   al alias NIT activo de esa empresa en `profile_login_aliases`. Nunca elige por antigüedad.
 */
export async function resolveDeterministicCorporateProfile(
  supabaseAdmin: any,
  companyId: string,
  normalizedNit: string | null,
  realContactEmail: string | null
): Promise<CorporateResolutionResult> {
  const cleanDigits = normalizedNit ? normalizedNit.replace(/\D/g, '') : null;
  const expectedLegacyEmail = cleanDigits ? `${cleanDigits}@corp.motojat.com`.toLowerCase() : null;
  const expectedInternalEmail = buildInternalFallbackEmail(companyId).toLowerCase();
  const expectedRealEmail =
    realContactEmail && !isInternalOrSyntheticEmail(realContactEmail)
      ? realContactEmail.trim().toLowerCase()
      : null;

  const { data: links, error: linksErr } = await supabaseAdmin
    .from('company_users')
    .select('profile_id, created_at, profiles:profiles!company_users_profile_id_fkey(id, full_name, role, is_active, must_change_password, password_changed_at, created_at)')
    .eq('company_id', companyId)
    .order('created_at', { ascending: true });

  if (linksErr) {
    throw new Error(`Error al consultar usuarios vinculados a la empresa: ${linksErr.message}`);
  }

  const clientCandidates: CorporateProfileCandidate[] = [];
  for (const link of (links as any[]) || []) {
    const p = link.profiles as any;
    if (p && p.role === 'CLIENT_USER') {
      clientCandidates.push({
        id: p.id,
        full_name: p.full_name,
        role: p.role,
        is_active: p.is_active,
        must_change_password: p.must_change_password,
        password_changed_at: p.password_changed_at,
        created_at: p.created_at || link.created_at,
      });
    }
  }

  if (clientCandidates.length === 0) {
    return { status: 'none', profile: null };
  }

  if (clientCandidates.length === 1) {
    return verifyCorporateAuthCandidate(
      supabaseAdmin,
      clientCandidates[0],
      expectedRealEmail,
      expectedInternalEmail,
      expectedLegacyEmail
    );
  }

  // Múltiples CLIENT_USER: exigir NIT normalizado válido y exactamente 1 alias NIT activo + perfil activo
  if (!normalizedNit) {
    return {
      status: 'conflict',
      count: clientCandidates.length,
      error: `Se detectaron ${clientCandidates.length} cuentas corporativas vinculadas a esta empresa sin NIT válido para resolución determinística. Concilie manualmente los registros antes de gestionar credenciales.`,
    };
  }

  const { data: nitAliases, error: aliasErr } = await supabaseAdmin
    .from('profile_login_aliases')
    .select('id, profile_id, company_id, alias_type, alias_normalized, is_active')
    .eq('alias_type', 'NIT')
    .eq('alias_normalized', normalizedNit)
    .eq('company_id', companyId)
    .eq('is_active', true);

  if (aliasErr) {
    throw new Error(`Error al consultar alias NIT corporativo: ${aliasErr.message}`);
  }

  const aliasRows = ((nitAliases || []) as any[]).filter(
    (a) =>
      a.alias_type === 'NIT' &&
      a.alias_normalized === normalizedNit &&
      a.company_id === companyId &&
      a.is_active === true
  );

  if (aliasRows.length !== 1) {
    return {
      status: 'conflict',
      count: clientCandidates.length,
      error: `Se detectaron ${clientCandidates.length} cuentas corporativas vinculadas a esta empresa. Concilie manualmente los registros antes de gestionar credenciales.`,
    };
  }

  const matchedProfileIds = new Set(aliasRows.map((a) => a.profile_id as string));
  const activeMatchedCandidates = clientCandidates.filter(
    (c) => matchedProfileIds.has(c.id) && c.is_active !== false
  );

  if (activeMatchedCandidates.length !== 1) {
    return {
      status: 'conflict',
      count: clientCandidates.length,
      error: `Se detectaron ${clientCandidates.length} cuentas corporativas vinculadas a esta empresa sin identidad administrativa activa unívoca. Concilie manualmente los registros antes de gestionar credenciales.`,
    };
  }

  return verifyCorporateAuthCandidate(
    supabaseAdmin,
    activeMatchedCandidates[0],
    expectedRealEmail,
    expectedInternalEmail,
    expectedLegacyEmail
  );
}
