import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const appRoot = path.resolve(__dirname, '..');

// Block any accidental network access
globalThis.fetch = async (url) => {
  throw new Error(`NETWORK_BLOCKED: unexpected fetch to ${String(url)}`);
};

let createUserCalls = 0;
let fromCalls = 0;

const mockRequireActiveUser = {
  requireActiveApiUser: async () => ({
    ok: true,
    ctx: {
      userId: '00000000-0000-0000-0000-00000000a001',
      role: 'ADMIN',
      isActive: true,
    },
    supabaseAdmin: {
      auth: {
        admin: {
          createUser: async () => {
            createUserCalls++;
            throw new Error('SECURITY_BREACH: createUser should never be invoked');
          },
        },
      },
      from: (table) => {
        fromCalls++;
        throw new Error(`DB_BLOCKED: unexpected supabaseAdmin.from(${table})`);
      },
    },
  }),
};

const nextServerShim = {
  NextResponse: {
    json(body, init = {}) {
      return {
        status: init.status ?? 200,
        async json() {
          return body;
        },
      };
    },
  },
};

const tsCache = new Map();
function loadTs(relPath) {
  if (tsCache.has(relPath)) return tsCache.get(relPath);
  const full = path.join(appRoot, relPath);
  const src = fs.readFileSync(full, 'utf8');
  const js = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;

  const mod = { exports: {} };
  const fn = new Function('exports', 'require', 'module', '__filename', '__dirname', js);
  fn(
    mod.exports,
    (id) => {
      if (id === 'next/server') return nextServerShim;
      if (id === '@/lib/auth/require-active-user') return mockRequireActiveUser;
      if (id === '@/lib/rbac/user-management') return loadTs('lib/rbac/user-management.ts');
      if (id === '@/types/database.types') return {};
      throw new Error(`UNEXPECTED_REQUIRE: ${id} from ${relPath}`);
    },
    mod,
    full,
    path.dirname(full)
  );
  tsCache.set(relPath, mod.exports);
  return mod.exports;
}

const { POST } = loadTs('app/api/admin/users/route.ts');
assert.equal(typeof POST, 'function', 'Real POST handler must be exported');

function makeRequest(payload) {
  return new Request('http://localhost/api/admin/users', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

// QA-01A: ADMIN attempting to create ADMIN
const resA = await POST(
  makeRequest({
    full_name: 'Synthetic Test Admin',
    email: 'qa01a.admin@synthetic.local',
    password: 'TempPassword123!',
    role: 'ADMIN',
  })
);
const bodyA = await resA.json();
assert.equal(resA.status, 403, `QA-01A expected 403, got ${resA.status}`);
assert.equal(
  bodyA.error,
  'Permiso denegado: El rol ADMIN no está autorizado para asignar el rol ADMIN.'
);
console.log(`[PASS] QA-01A: ADMIN -> ADMIN | status=${resA.status} | error="${bodyA.error}"`);

// QA-01B: ADMIN attempting to create SUPERADMIN
const resB = await POST(
  makeRequest({
    full_name: 'Synthetic Test Superadmin',
    email: 'qa01b.super@synthetic.local',
    password: 'TempPassword123!',
    role: 'SUPERADMIN',
  })
);
const bodyB = await resB.json();
assert.equal(resB.status, 403, `QA-01B expected 403, got ${resB.status}`);
assert.equal(
  bodyB.error,
  'No está permitido crear ni promover cuentas al rol SUPERADMIN.'
);
console.log(`[PASS] QA-01B: ADMIN -> SUPERADMIN | status=${resB.status} | error="${bodyB.error}"`);

assert.equal(createUserCalls, 0, `Expected createUserCalls === 0, got ${createUserCalls}`);
assert.equal(fromCalls, 0, `Expected fromCalls === 0, got ${fromCalls}`);
console.log(`QA01_SUMMARY|total=2|pass=2|createUserCalls=${createUserCalls}|fromCalls=${fromCalls}`);
