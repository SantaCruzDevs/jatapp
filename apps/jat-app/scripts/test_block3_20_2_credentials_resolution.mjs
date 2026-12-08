import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const appRoot = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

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

function makeMockAdmin({ companyUsers = [], aliases = [], authUsers = {}, aliasError = null }) {
  const buildQuery = (table) => {
    const filters = [];
    const execute = async () => {
      if (table === 'profile_login_aliases' && aliasError) {
        return { data: null, error: aliasError };
      }
      const rows = table === 'company_users' ? companyUsers : aliases;
      const matched = rows.filter((r) => filters.every(([col, val]) => r[col] === val));
      return { data: matched, error: null };
    };
    const q = {
      select: () => q,
      eq: (col, val) => {
        filters.push([col, val]);
        return q;
      },
      order: () => execute(),
      then: (res, rej) => execute().then(res, rej),
    };
    return q;
  };

  return {
    from: (table) => buildQuery(table),
    auth: {
      admin: {
        getUserById: async (uid) => {
          const u = authUsers[uid];
          if (!u) return { data: null, error: { message: 'Not found' } };
          return { data: { user: u }, error: null };
        },
      },
    },
  };
}

async function run() {
  const compId = 'comp-farma-001';

  // 1. Administrador único
  {
    const sb = makeMockAdmin({
      companyUsers: [
        {
          company_id: compId,
          created_at: '2026-12-01T00:00:00Z',
          profiles: { id: 'u-admin', full_name: 'Admin Unico', role: 'CLIENT_USER', is_active: true, created_at: '2026-12-01T00:00:00Z' },
        },
      ],
      authUsers: { 'u-admin': { id: 'u-admin', email: 'admin@empresa.bo' } },
    });
    const res = await corporateIdentity.resolveDeterministicCorporateProfile(sb, compId, '123456789', 'admin@empresa.bo');
    assert.equal(res.status, 'found');
    assert.equal(res.profile.id, 'u-admin');
    assert.equal(res.profile.identity_mode, 'REAL_EMAIL');
  }

  // 2. Farmacorp: 1 admin con alias NIT activo + 2 solicitantes sin alias
  {
    const sb = makeMockAdmin({
      companyUsers: [
        {
          company_id: compId,
          created_at: '2026-12-01T01:00:00Z',
          profiles: { id: 'u-sol1', full_name: 'Solicitante 1', role: 'CLIENT_USER', is_active: true, created_at: '2026-12-01T01:00:00Z' },
        },
        {
          company_id: compId,
          created_at: '2026-12-01T02:00:00Z',
          profiles: { id: 'u-admin', full_name: 'Admin Farmacorp', role: 'CLIENT_USER', is_active: true, created_at: '2026-12-01T02:00:00Z' },
        },
        {
          company_id: compId,
          created_at: '2026-12-01T03:00:00Z',
          profiles: { id: 'u-sol2', full_name: 'Solicitante 2', role: 'CLIENT_USER', is_active: true, created_at: '2026-12-01T03:00:00Z' },
        },
      ],
      aliases: [
        { id: 'al-1', profile_id: 'u-admin', company_id: compId, alias_type: 'NIT', alias_normalized: '123456789', is_active: true },
      ],
      authUsers: {
        'u-admin': { id: 'u-admin', email: 'admin@farmacorp.bo' },
        'u-sol1': { id: 'u-sol1', email: 'sol1@farmacorp.bo' },
        'u-sol2': { id: 'u-sol2', email: 'sol2@farmacorp.bo' },
      },
    });
    // Nota: u-sol1 es más antiguo, pero debe resolverse u-admin por alias NIT activo
    const res = await corporateIdentity.resolveDeterministicCorporateProfile(sb, compId, '123456789', 'admin@farmacorp.bo');
    assert.equal(res.status, 'found');
    assert.equal(res.profile.id, 'u-admin');
    assert.equal(res.profile.identity_mode, 'REAL_EMAIL');
  }

  // 3. Alias NIT duplicados (2 activos) -> 409 conflict
  {
    const sb = makeMockAdmin({
      companyUsers: [
        { company_id: compId, profiles: { id: 'u-1', full_name: 'A1', role: 'CLIENT_USER', is_active: true } },
        { company_id: compId, profiles: { id: 'u-2', full_name: 'A2', role: 'CLIENT_USER', is_active: true } },
      ],
      aliases: [
        { id: 'al-1', profile_id: 'u-1', company_id: compId, alias_type: 'NIT', alias_normalized: '123456789', is_active: true },
        { id: 'al-2', profile_id: 'u-2', company_id: compId, alias_type: 'NIT', alias_normalized: '123456789', is_active: true },
      ],
    });
    const res = await corporateIdentity.resolveDeterministicCorporateProfile(sb, compId, '123456789', null);
    assert.equal(res.status, 'conflict');
    assert.equal(res.count, 2);
  }

  // 4. Sin alias NIT activo con múltiples CLIENT_USER -> 409 conflict
  {
    const sb = makeMockAdmin({
      companyUsers: [
        { company_id: compId, profiles: { id: 'u-1', full_name: 'A1', role: 'CLIENT_USER', is_active: true } },
        { company_id: compId, profiles: { id: 'u-2', full_name: 'A2', role: 'CLIENT_USER', is_active: true } },
      ],
      aliases: [],
    });
    const res = await corporateIdentity.resolveDeterministicCorporateProfile(sb, compId, '123456789', null);
    assert.equal(res.status, 'conflict');
  }

  // 5. Administrador desactivado -> 409 conflict (no promueve solicitantes)
  {
    const sb = makeMockAdmin({
      companyUsers: [
        { company_id: compId, profiles: { id: 'u-admin', full_name: 'Admin', role: 'CLIENT_USER', is_active: false } },
        { company_id: compId, profiles: { id: 'u-sol1', full_name: 'Sol1', role: 'CLIENT_USER', is_active: true } },
      ],
      aliases: [
        { id: 'al-1', profile_id: 'u-admin', company_id: compId, alias_type: 'NIT', alias_normalized: '123456789', is_active: true },
      ],
    });
    const res = await corporateIdentity.resolveDeterministicCorporateProfile(sb, compId, '123456789', 'admin@farmacorp.bo');
    assert.equal(res.status, 'conflict');
  }

  // 6. Alias desactivado -> 409 conflict
  {
    const sb = makeMockAdmin({
      companyUsers: [
        { company_id: compId, profiles: { id: 'u-admin', full_name: 'Admin', role: 'CLIENT_USER', is_active: true } },
        { company_id: compId, profiles: { id: 'u-sol1', full_name: 'Sol1', role: 'CLIENT_USER', is_active: true } },
      ],
      aliases: [
        { id: 'al-1', profile_id: 'u-admin', company_id: compId, alias_type: 'NIT', alias_normalized: '123456789', is_active: false },
      ],
    });
    const res = await corporateIdentity.resolveDeterministicCorporateProfile(sb, compId, '123456789', 'admin@farmacorp.bo');
    assert.equal(res.status, 'conflict');
  }

  // 7. NIT o company_id diferente -> 409 conflict
  {
    const sb = makeMockAdmin({
      companyUsers: [
        { company_id: compId, profiles: { id: 'u-admin', full_name: 'Admin', role: 'CLIENT_USER', is_active: true } },
        { company_id: compId, profiles: { id: 'u-sol1', full_name: 'Sol1', role: 'CLIENT_USER', is_active: true } },
      ],
      aliases: [
        { id: 'al-1', profile_id: 'u-admin', company_id: 'other-comp', alias_type: 'NIT', alias_normalized: '123456789', is_active: true },
        { id: 'al-2', profile_id: 'u-admin', company_id: compId, alias_type: 'NIT', alias_normalized: '999999999', is_active: true },
      ],
    });
    const res = await corporateIdentity.resolveDeterministicCorporateProfile(sb, compId, '123456789', 'admin@farmacorp.bo');
    assert.equal(res.status, 'conflict');
  }

  // 8. Empresa sin NIT con múltiples CLIENT_USER -> 409 conflict
  {
    const sb = makeMockAdmin({
      companyUsers: [
        { company_id: compId, profiles: { id: 'u-admin', full_name: 'Admin', role: 'CLIENT_USER', is_active: true } },
        { company_id: compId, profiles: { id: 'u-sol1', full_name: 'Sol1', role: 'CLIENT_USER', is_active: true } },
      ],
      aliases: [
        { id: 'al-1', profile_id: 'u-admin', company_id: compId, alias_type: 'NIT', alias_normalized: '123456789', is_active: true },
      ],
    });
    const res = await corporateIdentity.resolveDeterministicCorporateProfile(sb, compId, null, 'admin@farmacorp.bo');
    assert.equal(res.status, 'conflict');
  }

  // 9. LEGACY_SYNTHETIC con alias NIT activo + solicitantes -> resuelve como LEGACY_SYNTHETIC sin exponer correo técnico
  {
    const sb = makeMockAdmin({
      companyUsers: [
        { company_id: compId, profiles: { id: 'u-leg', full_name: 'Legacy Admin', role: 'CLIENT_USER', is_active: true } },
        { company_id: compId, profiles: { id: 'u-sol1', full_name: 'Sol1', role: 'CLIENT_USER', is_active: true } },
      ],
      aliases: [
        { id: 'al-1', profile_id: 'u-leg', company_id: compId, alias_type: 'NIT', alias_normalized: '123456789', is_active: true, is_legacy: true },
      ],
      authUsers: {
        'u-leg': { id: 'u-leg', email: '123456789@corp.motojat.com' },
        'u-sol1': { id: 'u-sol1', email: 'sol1@farmacorp.bo' },
      },
    });
    const res = await corporateIdentity.resolveDeterministicCorporateProfile(sb, compId, '123456789', null);
    assert.equal(res.status, 'found');
    assert.equal(res.profile.id, 'u-leg');
    assert.equal(res.profile.identity_mode, 'LEGACY_SYNTHETIC');
  }

  // 10. Error de base de datos al consultar profile_login_aliases -> fallo cerrado (lanza error -> HTTP 500 en route)
  {
    const sb = makeMockAdmin({
      companyUsers: [
        { company_id: compId, profiles: { id: 'u-1', full_name: 'A1', role: 'CLIENT_USER', is_active: true } },
        { company_id: compId, profiles: { id: 'u-2', full_name: 'A2', role: 'CLIENT_USER', is_active: true } },
      ],
      aliasError: { message: 'connection refused' },
    });
    await assert.rejects(
      () => corporateIdentity.resolveDeterministicCorporateProfile(sb, compId, '123456789', null),
      /connection refused/
    );
  }

  console.log('BLOCK3_20_2_CREDENTIALS_RESOLUTION_TESTS: PASS (10/10 scenarios)');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
