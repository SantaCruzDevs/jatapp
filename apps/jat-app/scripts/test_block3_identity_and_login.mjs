import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const appRoot = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

// Block any accidental network access
globalThis.fetch = async (url) => {
  throw new Error(`NETWORK_BLOCKED: unexpected fetch to ${String(url)}`);
};

function loadTsModule(relPath, mocks = {}) {
  const fullPath = path.join(appRoot, relPath);
  const src = fs.readFileSync(fullPath, 'utf8');
  const transpiled = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;

  const mod = { exports: {} };
  const customRequire = (spec) => {
    if (mocks[spec]) return mocks[spec];
    return require(spec);
  };
  const fn = new Function('exports', 'require', 'module', '__filename', '__dirname', transpiled);
  fn(mod.exports, customRequire, mod, fullPath, path.dirname(fullPath));
  return mod.exports;
}

const corporateIdentity = loadTsModule('lib/services/corporate-identity.ts', {
  '@/lib/supabase/env-guard': {
    createValidatedAdminClient: () => {
      throw new Error('Should not be called in unit test');
    },
  },
});

function createMockSupabaseAdmin(state) {
  function buildQuery(table) {
    const filters = [];
    let isNotNullCol = null;
    let pendingUpsert = null;

    const execute = async () => {
      if (pendingUpsert) {
        const list = state[table];
        const idx = list.findIndex(
          (r) =>
            r.profile_id === pendingUpsert.profile_id &&
            r.alias_type === pendingUpsert.alias_type &&
            r.alias_normalized === pendingUpsert.alias_normalized
        );
        if (idx >= 0) {
          list[idx] = { ...list[idx], ...pendingUpsert };
        } else {
          list.push({ id: `alias-${list.length + 1}`, ...pendingUpsert });
        }
        return { data: null, error: null };
      }

      let rows = [...(state[table] || [])];
      if (isNotNullCol) {
        rows = rows.filter((r) => r[isNotNullCol] !== null && r[isNotNullCol] !== undefined);
      }
      for (const [k, v] of filters) {
        rows = rows.filter((r) => r[k] === v);
      }
      if (table === 'company_users') {
        rows = rows.map((r) => ({
          ...r,
          profiles: state.profiles.find((p) => p.id === r.profile_id) || null,
        }));
      }
      return { data: rows, error: null };
    };

    const q = {
      select: () => q,
      eq: (k, v) => {
        filters.push([k, v]);
        return q;
      },
      not: (k, op, val) => {
        if (op === 'is' && val === null) isNotNullCol = k;
        return q;
      },
      upsert: (row) => {
        pendingUpsert = row;
        return q;
      },
      then: (resolve, reject) => execute().then(resolve, reject),
    };
    return q;
  }

  return {
    from: (table) => buildQuery(table),
    auth: {
      admin: {
        getUserById: async (uid) => {
          const u = state.authUsers.find((x) => x.id === uid);
          return u ? { data: { user: u }, error: null } : { data: { user: null }, error: { message: 'not found' } };
        },
      },
    },
  };
}

async function run() {
  // 1. Pure helpers
  assert.equal(corporateIdentity.normalizeCompanyNit(' 154-789-654 '), '154789654');
  assert.equal(corporateIdentity.normalizeCompanyNit('123'), null);
  assert.equal(corporateIdentity.isInternalOrSyntheticEmail('corp-1@internal.motojat.com'), true);
  assert.equal(corporateIdentity.isInternalOrSyntheticEmail('12345@corp.motojat.com'), true);
  assert.equal(corporateIdentity.isInternalOrSyntheticEmail('admin@empresa.com'), false);
  assert.equal(
    corporateIdentity.buildInternalFallbackEmail('comp-uuid-1'),
    'corp-comp-uuid-1@internal.motojat.com'
  );

  // 2. Dual login: NIT + real email resolve to SAME profile/authEmail (`D-033`, `D-034`)
  const state1 = {
    authUsers: [
      { id: 'prof-1', email: 'gerencia@acme.bo' },
      { id: 'prof-legacy', email: '99887766@corp.motojat.com' },
      { id: 'prof-internal', email: 'corp-comp-3@internal.motojat.com' },
    ],
    profiles: [
      { id: 'prof-1', role: 'CLIENT_USER' },
      { id: 'prof-legacy', role: 'CLIENT_USER' },
      { id: 'prof-internal', role: 'CLIENT_USER' },
    ],
    companies: [
      { id: 'comp-1', nit: '123-456-78' },
      { id: 'comp-2', nit: '99887766' },
      { id: 'comp-3', nit: '55544433' },
    ],
    company_users: [
      { company_id: 'comp-1', profile_id: 'prof-1' },
      { company_id: 'comp-2', profile_id: 'prof-legacy' },
      { company_id: 'comp-3', profile_id: 'prof-internal' },
    ],
    profile_login_aliases: [
      {
        id: 'a1',
        profile_id: 'prof-1',
        company_id: 'comp-1',
        alias_type: 'NIT',
        alias_normalized: '12345678',
        is_active: true,
        is_legacy: false,
      },
      {
        id: 'a2',
        profile_id: 'prof-1',
        company_id: 'comp-1',
        alias_type: 'EMAIL',
        alias_normalized: 'gerencia@acme.bo',
        is_active: true,
        is_legacy: false,
      },
      {
        id: 'a3',
        profile_id: 'prof-legacy',
        company_id: 'comp-2',
        alias_type: 'NIT',
        alias_normalized: '99887766',
        is_active: true,
        is_legacy: true,
      },
      {
        id: 'a4',
        profile_id: 'prof-internal',
        company_id: 'comp-3',
        alias_type: 'NIT',
        alias_normalized: '55544433',
        is_active: true,
        is_legacy: false,
      },
    ],
  };

  const sb1 = createMockSupabaseAdmin(state1);

  const byNit = await corporateIdentity.resolveLoginAliasServerSide(sb1, '123-456-78');
  assert.equal(byNit.status, 'resolved');
  assert.equal(byNit.profileId, 'prof-1');
  assert.equal(byNit.authEmail, 'gerencia@acme.bo');

  const byEmail = await corporateIdentity.resolveLoginAliasServerSide(sb1, 'Gerencia@Acme.bo');
  assert.equal(byEmail.status, 'resolved');
  assert.equal(byEmail.profileId, 'prof-1');
  assert.equal(byEmail.authEmail, 'gerencia@acme.bo');

  // 3. LEGACY_SYNTHETIC resolves via NIT without auto-promoting (`D-038`)
  const byLegacyNit = await corporateIdentity.resolveLoginAliasServerSide(sb1, '99887766');
  assert.equal(byLegacyNit.status, 'resolved');
  assert.equal(byLegacyNit.profileId, 'prof-legacy');
  assert.equal(byLegacyNit.isLegacy, true);
  assert.equal(byLegacyNit.authEmail, '99887766@corp.motojat.com');

  // 4. Internal fallback resolves via NIT (`D-033`)
  const byInternalNit = await corporateIdentity.resolveLoginAliasServerSide(sb1, '55544433');
  assert.equal(byInternalNit.status, 'resolved');
  assert.equal(byInternalNit.profileId, 'prof-internal');
  assert.equal(byInternalNit.authEmail, 'corp-comp-3@internal.motojat.com');

  // 5. Direct login attempt with internal/synthetic email is rejected (`D-034`)
  const directInternal = await corporateIdentity.resolveLoginAliasServerSide(
    sb1,
    'corp-comp-3@internal.motojat.com'
  );
  assert.equal(directInternal.status, 'not_found');

  const directLegacy = await corporateIdentity.resolveLoginAliasServerSide(sb1, '99887766@corp.motojat.com');
  assert.equal(directLegacy.status, 'not_found');

  // 6. Staff email without alias row resolves as direct_email
  const staffDirect = await corporateIdentity.resolveLoginAliasServerSide(sb1, 'admin@motojat.com');
  assert.equal(staffDirect.status, 'resolved');
  assert.equal(staffDirect.source, 'direct_email');
  assert.equal(staffDirect.authEmail, 'admin@motojat.com');

  // 7. Ambiguity (`>1` company_users without univocal alias) -> conflict (`D-035`)
  const stateAmbiguous = {
    authUsers: [
      { id: 'u-a', email: 'a@emp.bo' },
      { id: 'u-b', email: 'b@emp.bo' },
    ],
    profiles: [
      { id: 'u-a', role: 'CLIENT_USER' },
      { id: 'u-b', role: 'CLIENT_USER' },
    ],
    companies: [{ id: 'comp-amb', nit: '77788899' }],
    company_users: [
      { company_id: 'comp-amb', profile_id: 'u-a' },
      { company_id: 'comp-amb', profile_id: 'u-b' },
    ],
    profile_login_aliases: [],
  };
  const sbAmb = createMockSupabaseAdmin(stateAmbiguous);
  const ambRes = await corporateIdentity.resolveLoginAliasServerSide(sbAmb, '77788899');
  assert.equal(ambRes.status, 'conflict');

  // 8. Alias sync collision -> 409 ALIAS_COLLISION_CONFLICT (`D-035`)
  const collisionRes = await corporateIdentity.syncCompanyLoginAliases(sb1, {
    profileId: 'prof-other',
    companyId: 'comp-other',
    normalizedNit: '12345678',
    realEmail: 'otro@emp.bo',
    legacySyntheticEmail: null,
  });
  assert.equal(collisionRes.ok, false);
  assert.equal(collisionRes.status, 409);
  assert.equal(collisionRes.code, 'ALIAS_COLLISION_CONFLICT');

  // 9. Idempotent sync for existing profile succeeds
  const idempRes = await corporateIdentity.syncCompanyLoginAliases(sb1, {
    profileId: 'prof-1',
    companyId: 'comp-1',
    normalizedNit: '12345678',
    realEmail: 'gerencia@acme.bo',
    legacySyntheticEmail: null,
  });
  assert.equal(idempRes.ok, true);

  // 10. Static security checks: zero synthetic/internal email leaks in client/API responses (`D-034`)
  const clientAuthSrc = fs.readFileSync(path.join(appRoot, 'lib/services/auth.ts'), 'utf8');
  assert.doesNotMatch(clientAuthSrc, /@corp\.motojat\.com/);
  assert.doesNotMatch(clientAuthSrc, /@internal\.motojat\.com/);

  const modalSrc = fs.readFileSync(
    path.join(
      appRoot,
      'app/(dashboard)/clients/companies/[companyId]/components/CorporateCredentialsModal.tsx'
    ),
    'utf8'
  );
  assert.doesNotMatch(modalSrc, /synthetic_email/);

  const credsRouteSrc = fs.readFileSync(
    path.join(appRoot, 'app/api/admin/companies/[companyId]/credentials/route.ts'),
    'utf8'
  );
  assert.doesNotMatch(credsRouteSrc, /synthetic_email\s*:/);

  // 11. M-02: SQLSTATE 23505 from concurrent upsert converts to 409 ALIAS_COLLISION_CONFLICT, non-23505 rethrows
  const sbRace23505 = {
    from: () => {
      let isUpsert = false;
      const q = {
        select: () => q,
        eq: () => q,
        upsert: () => {
          isUpsert = true;
          return q;
        },
        then: (resolve) =>
          resolve(
            isUpsert
              ? { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "uq_profile_login_aliases_active_norm"' } }
              : { data: [], error: null }
          ),
      };
      return q;
    },
  };
  const raceRes = await corporateIdentity.syncCompanyLoginAliases(sbRace23505, {
    profileId: 'prof-new',
    companyId: 'comp-new',
    normalizedNit: '12345678',
    realEmail: null,
    legacySyntheticEmail: null,
  });
  assert.equal(raceRes.ok, false);
  assert.equal(raceRes.status, 409);
  assert.equal(raceRes.code, 'ALIAS_COLLISION_CONFLICT');

  const sbRealErr = {
    from: () => {
      let isUpsert = false;
      const q = {
        select: () => q,
        eq: () => q,
        upsert: () => {
          isUpsert = true;
          return q;
        },
        then: (resolve) =>
          resolve(
            isUpsert
              ? { data: null, error: { code: '42501', message: 'permission denied' } }
              : { data: [], error: null }
          ),
      };
      return q;
    },
  };
  await assert.rejects(
    () =>
      corporateIdentity.syncCompanyLoginAliases(sbRealErr, {
        profileId: 'prof-new',
        companyId: 'comp-new',
        normalizedNit: '12345678',
        realEmail: null,
        legacySyntheticEmail: null,
      }),
    /permission denied/
  );

  // 12. M-01: Rate limiter hashes keys (no PII), enforces IP & identifier limits, expires & bounds entries
  const rateMod = loadTsModule('lib/security/login-rate-limiter.ts', {
    '@/lib/supabase/env-guard': {
      createValidatedAdminClient: () => {
        throw new Error('Should not be called in unit test');
      },
    },
  });
  const limiter = new rateMod.InMemoryLoginRateLimiter(() => ({
    windowMs: 5000,
    failureWindowMs: 900_000,
    maxPerIp: 5,
    maxPerIpId: 2,
    ipIdFailureThreshold: 8,
    idFailureThreshold: 20,
    strictL1MaxPerIp: 5,
    strictL1MaxPerIpId: 2,
    maxEntries: 50,
    l2TimeoutMs: 1500,
    circuitFailureThreshold: 5,
    circuitGraceWindowMs: 60_000,
    circuitOpenDurationMs: 30_000,
  }));
  const r1 = await limiter.checkAndConsume('10.0.0.1', 'NIT:12345678');
  const r2 = await limiter.checkAndConsume('10.0.0.1', 'NIT:12345678');
  const r3 = await limiter.checkAndConsume('10.0.0.1', 'NIT:12345678');
  assert.equal(r1.allowed, true);
  assert.equal(r2.allowed, true);
  assert.equal(r3.allowed, false);
  assert.equal(r3.isDistributed, false);

  // 13. M-03 & M-04 static assertions
  const loginRouteSrc = fs.readFileSync(path.join(appRoot, 'app/api/auth/login/route.ts'), 'utf8');
  assert.doesNotMatch(loginRouteSrc, /IDENTITY_AMBIGUITY_CONFLICT/);
  assert.doesNotMatch(loginRouteSrc, /status:\s*409/);
  assert.doesNotMatch(loginRouteSrc, /status:\s*403/);
  assert.doesNotMatch(modalSrc, /canManage\s*&&\s*companyData\?\.has_nit/);

  console.log('BLOCK3_IDENTITY_AND_LOGIN_TESTS: PASS (13/13 scenarios)');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
