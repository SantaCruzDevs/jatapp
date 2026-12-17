import { NextResponse, type NextRequest } from 'next/server';
import { createServerClient, type CookieOptions } from '@supabase/ssr';
import { assertSafeSupabaseUrl } from '@/lib/supabase/env-guard';
import {
  isHttpsEnvironment,
  isSameOriginRequest,
  withHttpOnlyCookieOptions,
} from '@/lib/supabase/cookie-options';

const ALLOWED_PREFIXES = ['rest/v1/', 'storage/v1/', 'functions/v1/'];
const ALLOWED_EXACT_AUTH = new Set(['auth/v1/user', 'auth/v1/recover']);

const FORWARDED_REQUEST_HEADERS = [
  'accept',
  'accept-profile',
  'content-profile',
  'content-type',
  'prefer',
  'range',
  'x-client-info',
  'x-upsert',
];

function isAllowedUpstreamPath(joinedPath: string): boolean {
  if (ALLOWED_EXACT_AUTH.has(joinedPath)) return true;
  return ALLOWED_PREFIXES.some((prefix) => joinedPath.startsWith(prefix));
}

async function handleProxy(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> }
) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json(
      { error: 'Solicitud CSRF rechazada (origen inválido).' },
      { status: 403 }
    );
  }

  const { path } = await context.params;
  const joinedPath = (path || []).join('/');

  if (!joinedPath || joinedPath.includes('..') || !isAllowedUpstreamPath(joinedPath)) {
    return NextResponse.json(
      { error: 'Ruta Supabase no permitida en el proxy BFF.' },
      { status: 403 }
    );
  }

  const rawUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!rawUrl || !anonKey) {
    return NextResponse.json(
      { error: 'Configuración Supabase incompleta en el servidor.' },
      { status: 500 }
    );
  }

  const supabaseUrl = assertSafeSupabaseUrl(rawUrl, 'api/supabase-proxy');
  const isHttps = isHttpsEnvironment(request.url);
  const pendingCookies: { name: string; value: string; options: CookieOptions }[] = [];
  const cookieMap = new Map<string, string>(
    request.cookies.getAll().map((c) => [c.name, c.value])
  );

  const supabaseServer = createServerClient(supabaseUrl, anonKey, {
    cookies: {
      getAll() {
        return Array.from(cookieMap.entries()).map(([name, value]) => ({ name, value }));
      },
      setAll(cookiesToSet: { name: string; value: string; options: CookieOptions }[]) {
        cookiesToSet.forEach((c) => {
          pendingCookies.push(c);
          if (c.value) {
            cookieMap.set(c.name, c.value);
          } else {
            cookieMap.delete(c.name);
          }
        });
      },
    },
  });

  let accessToken: string | null = null;
  if (joinedPath !== 'auth/v1/recover') {
    const {
      data: { user },
      error: userErr,
    } = await supabaseServer.auth.getUser();

    if (userErr || !user) {
      return NextResponse.json(
        { error: 'Sesión no autenticada o expirada.' },
        { status: 401 }
      );
    }

    const {
      data: { session },
    } = await supabaseServer.auth.getSession();

    accessToken = session?.access_token ?? null;
    if (!accessToken) {
      return NextResponse.json(
        { error: 'Token de sesión no disponible en el servidor.' },
        { status: 401 }
      );
    }
  }

  const upstreamUrl = `${supabaseUrl.replace(/\/+$/, '')}/${joinedPath}${request.nextUrl.search}`;
  const upstreamHeaders = new Headers();
  upstreamHeaders.set('apikey', anonKey);
  if (accessToken) {
    upstreamHeaders.set('Authorization', `Bearer ${accessToken}`);
  }

  for (const headerName of FORWARDED_REQUEST_HEADERS) {
    const val = request.headers.get(headerName);
    if (val) {
      upstreamHeaders.set(headerName, val);
    }
  }

  const method = request.method.toUpperCase();
  const hasBody = method !== 'GET' && method !== 'HEAD';
  const bodyBuffer = hasBody ? await request.arrayBuffer() : undefined;

  const upstreamRes = await fetch(upstreamUrl, {
    method,
    headers: upstreamHeaders,
    body: bodyBuffer && bodyBuffer.byteLength > 0 ? bodyBuffer : undefined,
    redirect: 'manual',
  });

  const responseHeaders = new Headers();
  upstreamRes.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (
      lower === 'set-cookie' ||
      lower === 'content-encoding' ||
      lower === 'content-length' ||
      lower === 'transfer-encoding'
    ) {
      return;
    }
    responseHeaders.set(key, value);
  });

  const resBody = method === 'HEAD' ? null : await upstreamRes.arrayBuffer();
  const res = new NextResponse(resBody, {
    status: upstreamRes.status,
    statusText: upstreamRes.statusText,
    headers: responseHeaders,
  });

  for (const { name, value, options } of pendingCookies) {
    res.cookies.set(name, value, withHttpOnlyCookieOptions(options, isHttps));
  }

  return res;
}

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ path: string[] }> }
) {
  return handleProxy(req, ctx);
}

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ path: string[] }> }
) {
  return handleProxy(req, ctx);
}

export async function PUT(
  req: NextRequest,
  ctx: { params: Promise<{ path: string[] }> }
) {
  return handleProxy(req, ctx);
}

export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ path: string[] }> }
) {
  return handleProxy(req, ctx);
}

export async function DELETE(
  req: NextRequest,
  ctx: { params: Promise<{ path: string[] }> }
) {
  return handleProxy(req, ctx);
}

export async function HEAD(
  req: NextRequest,
  ctx: { params: Promise<{ path: string[] }> }
) {
  return handleProxy(req, ctx);
}
