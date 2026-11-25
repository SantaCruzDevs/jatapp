'use strict';

const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const tls = require('node:tls');
const dns = require('node:dns');
const http = require('node:http');
const https = require('node:https');

const MOCK_HOST = '127.0.0.1';
const MOCK_PORT = 4545;
const PLACEHOLDER_HOST = 'placeholder-project.supabase.co';
const AUDIT_LOG_PATH = process.env.JAT_POC_AUDIT_LOG || path.join(__dirname, 'network-audit.log');

const ALLOWED_LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '::ffff:127.0.0.1']);

function appendAudit(entry) {
  const line = `[${new Date().toISOString()}] [pid:${process.pid}] ${entry}\n`;
  try {
    fs.appendFileSync(AUDIT_LOG_PATH, line, 'utf8');
  } catch {
    // ignore logging failure
  }
}

appendAudit(`[PRELOAD-INIT] Loaded in ${process.argv.join(' ')}`);

function isLoopbackHost(host) {
  if (!host) return false;
  return ALLOWED_LOOPBACK_HOSTS.has(String(host).toLowerCase());
}

// 1. Lowest-level TCP socket guard: net.Socket.prototype.connect
const originalSocketConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function patchedConnect(...args) {
  let host;
  let port;
  const first = args[0];
  if (first && typeof first === 'object' && !Array.isArray(first)) {
    host = first.host || first.hostname || 'localhost';
    port = first.port;
    if (first.path) {
      // Named pipe / Unix socket (used internally by Next.js / IPC on Windows)
      return originalSocketConnect.apply(this, args);
    }
  } else if (typeof first === 'number') {
    port = first;
    host = typeof args[1] === 'string' ? args[1] : 'localhost';
  } else if (typeof first === 'string') {
    // Named pipe path
    return originalSocketConnect.apply(this, args);
  }

  if (!isLoopbackHost(host)) {
    appendAudit(`[EXTERNAL-BLOCKED] net.Socket.connect host=${host} port=${port}`);
    const err = new Error(`[ISOLATED-NET-GUARD] Blocked external TCP connection to ${host}:${port}`);
    err.code = 'EACCES';
    process.nextTick(() => this.destroy(err));
    return this;
  }

  appendAudit(`[LOCAL-ALLOWED] net.Socket.connect host=${host} port=${port}`);
  return originalSocketConnect.apply(this, args);
};

// 2. TLS guard: tls.connect
const originalTlsConnect = tls.connect;
tls.connect = function patchedTlsConnect(...args) {
  const opts = typeof args[0] === 'object' ? args[0] : { port: args[0], host: args[1] };
  const host = opts?.host || opts?.servername || 'localhost';
  const port = opts?.port;
  if (!isLoopbackHost(host)) {
    appendAudit(`[EXTERNAL-BLOCKED] tls.connect host=${host} port=${port}`);
    const err = new Error(`[ISOLATED-NET-GUARD] Blocked external TLS connection to ${host}:${port}`);
    err.code = 'EACCES';
    throw err;
  }
  return originalTlsConnect.apply(this, args);
};

// 3. DNS guard: dns.lookup
const originalDnsLookup = dns.lookup;
dns.lookup = function patchedDnsLookup(hostname, options, callback) {
  const cb = typeof options === 'function' ? options : callback;
  const opts = typeof options === 'object' ? options : {};
  const lower = String(hostname || '').toLowerCase();

  if (lower === PLACEHOLDER_HOST) {
    appendAudit(`[LOCAL-REWRITE] dns.lookup ${hostname} -> 127.0.0.1`);
    if (opts && opts.all) {
      return process.nextTick(() => cb(null, [{ address: '127.0.0.1', family: 4 }]));
    }
    return process.nextTick(() => cb(null, '127.0.0.1', 4));
  }

  if (!isLoopbackHost(lower)) {
    appendAudit(`[EXTERNAL-BLOCKED] dns.lookup host=${hostname}`);
    const err = new Error(`[ISOLATED-NET-GUARD] Blocked external DNS lookup for ${hostname}`);
    err.code = 'ENOTFOUND';
    return process.nextTick(() => cb(err));
  }

  return originalDnsLookup.call(this, hostname, options, callback);
};

// 4. HTTP / HTTPS request guard + placeholder rewrite
function rewriteIfPlaceholder(urlOrOpts) {
  if (typeof urlOrOpts === 'string') {
    const u = new URL(urlOrOpts);
    if (u.hostname.toLowerCase() === PLACEHOLDER_HOST) {
      return {
        rewritten: `http://${MOCK_HOST}:${MOCK_PORT}${u.pathname}${u.search}`,
        wasPlaceholder: true,
        host: u.hostname,
      };
    }
    return { rewritten: urlOrOpts, wasPlaceholder: false, host: u.hostname };
  }
  const host = urlOrOpts?.hostname || urlOrOpts?.host?.split(':')[0];
  if (host && host.toLowerCase() === PLACEHOLDER_HOST) {
    return {
      rewritten: {
        ...urlOrOpts,
        protocol: 'http:',
        hostname: MOCK_HOST,
        host: `${MOCK_HOST}:${MOCK_PORT}`,
        port: MOCK_PORT,
      },
      wasPlaceholder: true,
      host,
    };
  }
  return { rewritten: urlOrOpts, wasPlaceholder: false, host };
}

const originalHttpsRequest = https.request;
https.request = function patchedHttpsRequest(urlOrOpts, options, cb) {
  const res = rewriteIfPlaceholder(urlOrOpts);
  if (res.wasPlaceholder) {
    appendAudit(`[LOCAL-REWRITE] https.request ${PLACEHOLDER_HOST} -> ${MOCK_HOST}:${MOCK_PORT}`);
    if (typeof options === 'function') {
      return http.request(res.rewritten, options);
    }
    return http.request(res.rewritten, options, cb);
  }
  if (!isLoopbackHost(res.host)) {
    appendAudit(`[EXTERNAL-BLOCKED] https.request host=${res.host}`);
    throw new Error(`[ISOLATED-NET-GUARD] Blocked external HTTPS request to ${res.host}`);
  }
  return originalHttpsRequest.call(this, urlOrOpts, options, cb);
};

// 5. globalThis.fetch guard + placeholder rewrite
if (typeof globalThis.fetch === 'function') {
  const originalFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = async function patchedFetch(input, init) {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return originalFetch(input, init);
    }

    const host = parsed.hostname.toLowerCase();
    if (host === PLACEHOLDER_HOST) {
      const targetUrl = `http://${MOCK_HOST}:${MOCK_PORT}${parsed.pathname}${parsed.search}`;
      appendAudit(`[LOCAL-REWRITE] fetch ${parsed.pathname}${parsed.search} -> ${MOCK_HOST}:${MOCK_PORT}`);
      if (typeof input === 'string' || input instanceof URL) {
        return originalFetch(targetUrl, init);
      }
      const clonedReq = new Request(targetUrl, input);
      return originalFetch(clonedReq, init);
    }

    if (!isLoopbackHost(host)) {
      appendAudit(`[EXTERNAL-BLOCKED] fetch url=${rawUrl}`);
      throw new Error(`[ISOLATED-NET-GUARD] Blocked external fetch to ${rawUrl}`);
    }

    appendAudit(`[LOCAL-ALLOWED] fetch ${rawUrl}`);
    return originalFetch(input, init);
  };
}
