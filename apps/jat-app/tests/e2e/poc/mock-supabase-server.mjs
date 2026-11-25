import http from 'node:http';

const PORT = 4545;
const HOST = '127.0.0.1';

const USERS_BY_TOKEN = {
  'poc-token-admin': {
    user: {
      id: '11111111-1111-4111-8111-111111111111',
      aud: 'authenticated',
      role: 'authenticated',
      email: 'admin.poc@jat.local',
      user_metadata: { role: 'ADMIN', full_name: 'Admin PoC Local' },
    },
    profile: {
      id: '11111111-1111-4111-8111-111111111111',
      full_name: 'Admin PoC Local',
      role: 'ADMIN',
      phone: '70000001',
      avatar_url: null,
      must_change_password: false,
      created_at: '2026-11-01T00:00:00Z',
      updated_at: '2026-11-01T00:00:00Z',
    },
  },
  'poc-token-driver': {
    user: {
      id: '22222222-2222-4222-8222-222222222222',
      aud: 'authenticated',
      role: 'authenticated',
      email: 'driver.poc@jat.local',
      user_metadata: { role: 'DRIVER', full_name: 'Motoquero PoC Local' },
    },
    profile: {
      id: '22222222-2222-4222-8222-222222222222',
      full_name: 'Motoquero PoC Local',
      role: 'DRIVER',
      phone: '70000002',
      avatar_url: null,
      must_change_password: false,
      created_at: '2026-11-01T00:00:00Z',
      updated_at: '2026-11-01T00:00:00Z',
    },
  },
};

const requestLog = [];

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

  if (url.pathname === '/__poc/logs') {
    return sendJson(res, 200, { calls: requestLog });
  }

  requestLog.push({
    ts: new Date().toISOString(),
    method: req.method,
    path: `${url.pathname}${url.search}`,
    hasBearer: Boolean(token),
    token: token || null,
  });

  if (url.pathname === '/auth/v1/user') {
    const entry = USERS_BY_TOKEN[token];
    if (!entry) {
      return sendJson(res, 401, { error: 'invalid_token', message: 'Invalid or missing PoC token' });
    }
    return sendJson(res, 200, entry.user);
  }

  if (url.pathname === '/rest/v1/profiles') {
    const idFilter = url.searchParams.get('id') || '';
    const targetId = idFilter.startsWith('eq.') ? idFilter.slice(3) : '';
    const match = Object.values(USERS_BY_TOKEN).find((e) => e.profile.id === targetId);
    const accept = req.headers.accept || '';
    const wantsObject = accept.includes('application/vnd.pgrst.object+json');
    if (!match) {
      return wantsObject
        ? sendJson(res, 406, { code: 'PGRST116', message: '0 rows' })
        : sendJson(res, 200, []);
    }
    return sendJson(res, 200, wantsObject ? match.profile : [match.profile]);
  }

  if (url.pathname === '/rest/v1/system_settings') {
    const accept = req.headers.accept || '';
    const wantsObject = accept.includes('application/vnd.pgrst.object+json');
    return sendJson(res, 200, wantsObject ? { value: 'false' } : [{ value: 'false' }]);
  }

  return sendJson(res, 200, []);
});

server.listen(PORT, HOST, () => {
  console.log(`[MOCK-SUPABASE] Listening on http://${HOST}:${PORT}`);
});
