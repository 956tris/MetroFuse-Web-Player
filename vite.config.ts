import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';

const BLOCKED_HOST_PATTERNS = [
  /^localhost$/i,
  /^127\./,
  /^0\.0\.0\.0$/,
  /^::1$/,
  /^\[::1\]$/,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /\.local$/i,
];

function isAllowedTarget(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (BLOCKED_HOST_PATTERNS.some((p) => p.test(parsed.hostname))) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 2 * 1024 * 1024) throw new Error('Request payload exceeds 2 MiB limit');
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

// ============================================================================
// Server-Side Proxied Login Session Store (Reverse-Proxy Cookie Jar)
// ============================================================================
interface StoredCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
}

interface LoginProxySession {
  id: string;
  createdAt: number;
  startUrl: string;
  cookieUrl: string;
  cookieField: string;
  requiredCookies: string[];
  allowedHosts: string[];
  lastUrl: string;
  cookies: Map<string, StoredCookie>; // key: domain|name
  completed: boolean;
  capturedValue: string | null;
}

const loginSessions = new Map<string, LoginProxySession>();

// Cached visitorData for YouTube Music InnerTubeX guest playback (prevents LOGIN_REQUIRED bot-check)
let cachedYtmVisitorData: { value: string; fetchedAt: number } | null = null;

async function getYtmVisitorData(): Promise<string | undefined> {
  if (cachedYtmVisitorData && Date.now() - cachedYtmVisitorData.fetchedAt < 10 * 60 * 1000) {
    return cachedYtmVisitorData.value;
  }
  for (const src of ['https://www.youtube.com/sw.js_data', 'https://music.youtube.com/sw.js_data']) {
    try {
      const res = await fetch(src, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        },
      });
      if (!res.ok) continue;
      const text = await res.text();
      const match = /"(Cg[A-Za-z0-9_%-]{16,})"/.exec(text);
      if (match?.[1]) {
        cachedYtmVisitorData = { value: match[1], fetchedAt: Date.now() };
        return match[1];
      }
    } catch {
      // Try next source
    }
  }
  return cachedYtmVisitorData?.value;
}

async function resolveYtmGuestPlayerFallback(videoId: string, hl = 'en', gl = 'US'): Promise<string | null> {
  const visitorData = await getYtmVisitorData();
  const profiles = [
    {
      url: 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
      clientId: '28',
      ua: 'com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
      client: {
        clientName: 'ANDROID_VR',
        clientVersion: '1.65.10',
        osName: 'Android',
        osVersion: '12L',
        deviceMake: 'Oculus',
        deviceModel: 'Quest 3',
        androidSdkVersion: 32,
        hl,
        gl,
        ...(visitorData ? { visitorData } : {}),
      },
    },
    {
      url: 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
      clientId: '5',
      ua: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)',
      client: {
        clientName: 'IOS',
        clientVersion: '20.10.4',
        deviceMake: 'Apple',
        deviceModel: 'iPhone16,2',
        osName: 'iPhone',
        osVersion: '18.3.2.22D82',
        hl,
        gl,
        ...(visitorData ? { visitorData } : {}),
      },
    },
    {
      url: 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
      clientId: '3',
      ua: 'com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip',
      client: {
        clientName: 'ANDROID',
        clientVersion: '20.10.38',
        osName: 'Android',
        osVersion: '14',
        androidSdkVersion: 34,
        hl,
        gl,
        ...(visitorData ? { visitorData } : {}),
      },
    },
    {
      url: 'https://music.youtube.com/youtubei/v1/player?prettyPrint=false',
      clientId: '101',
      ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',
      client: {
        clientName: 'VISIONOS',
        clientVersion: '1.02',
        osName: 'visionOS',
        osVersion: '26.5.23O471',
        deviceMake: 'Apple',
        deviceModel: 'RealityDevice17,1',
        hl,
        gl,
        ...(visitorData ? { visitorData } : {}),
      },
    },
  ];

  for (const p of profiles) {
    try {
      const r = await fetch(p.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-YouTube-Client-Name': p.clientId,
          'X-YouTube-Client-Version': p.client.clientVersion,
          'User-Agent': p.ua,
          ...(visitorData ? { 'X-Goog-Visitor-Id': visitorData } : {}),
        },
        body: JSON.stringify({
          context: { client: p.client, user: {} },
          videoId,
          contentCheckOk: true,
          racyCheckOk: true,
        }),
      });
      if (!r.ok) continue;
      const text = await r.text();
      const parsed = JSON.parse(text) as {
        playabilityStatus?: { status?: string };
        streamingData?: { adaptiveFormats?: Array<{ mimeType?: string; url?: string }> };
      };
      if (
        parsed.playabilityStatus?.status === 'OK' &&
        parsed.streamingData?.adaptiveFormats?.some(
          (f) => /^audio\//.test(f.mimeType || '') && typeof f.url === 'string' && !/[?&]n=/.test(f.url),
        )
      ) {
        return text;
      }
    } catch {
      // Try next profile
    }
  }
  return null;
}

function cleanupExpiredSessions() {
  const cutoff = Date.now() - 15 * 60 * 1000;
  for (const [id, sess] of loginSessions.entries()) {
    if (sess.createdAt < cutoff) loginSessions.delete(id);
  }
}

function hostMatchesDomain(hostname: string, domain: string): boolean {
  const h = hostname.toLowerCase();
  const d = domain.toLowerCase().replace(/^\./, '');
  return h === d || h.endsWith(`.${d}`);
}

function isHostAllowedForSession(hostname: string, session: LoginProxySession): boolean {
  if (session.allowedHosts.length === 0) return true;
  return session.allowedHosts.some((allowed) => hostMatchesDomain(hostname, allowed));
}

function ingestSetCookies(session: LoginProxySession, responseUrl: URL, setCookies: string[]) {
  for (const raw of setCookies) {
    const parts = raw.split(';').map((p) => p.trim());
    const eq = parts[0].indexOf('=');
    if (eq <= 0) continue;
    const name = parts[0].slice(0, eq).trim();
    const value = parts[0].slice(eq + 1).trim();
    let domain = responseUrl.hostname.toLowerCase();
    let path = '/';
    for (const attr of parts.slice(1)) {
      const aEq = attr.indexOf('=');
      const k = (aEq > 0 ? attr.slice(0, aEq) : attr).trim().toLowerCase();
      const v = aEq > 0 ? attr.slice(aEq + 1).trim() : '';
      if (k === 'domain' && v) domain = v.toLowerCase().replace(/^\./, '');
      else if (k === 'path' && v) path = v;
    }
    session.cookies.set(`${domain}|${name}`, { name, value, domain, path });
  }

  // Check if any requiredCookie is present for cookieUrl's host
  try {
    const targetHost = new URL(session.cookieUrl).hostname.toLowerCase();
    const matching = Array.from(session.cookies.values()).filter((c) => hostMatchesDomain(targetHost, c.domain));
    const names = new Set(matching.map((c) => c.name));
    const matchedRequired =
      session.requiredCookies.length > 0 && session.requiredCookies.some((reqName) => names.has(reqName));
    if (matchedRequired) {
      // Build deduplicated cookie header string (or single token value if field is 'token')
      const dedup = new Map<string, string>();
      for (const c of matching) dedup.set(c.name, c.value);
      if (session.cookieField === 'token') {
        const found = session.requiredCookies.find((n) => dedup.has(n));
        session.capturedValue = found ? dedup.get(found) || null : null;
      } else {
        session.capturedValue = Array.from(dedup.entries())
          .map(([k, v]) => `${k}=${v}`)
          .join('; ');
      }
      if (session.capturedValue) session.completed = true;
    }
  } catch {
    // Ignore URL parse error
  }
}

function buildCookieHeader(session: LoginProxySession, targetUrl: URL): string {
  const map = new Map<string, string>();
  for (const c of session.cookies.values()) {
    if (hostMatchesDomain(targetUrl.hostname, c.domain)) {
      map.set(c.name, c.value);
    }
  }
  return Array.from(map.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function buildLoginProxyShim(sessionId: string, pageUrl: string, allowedHosts: string[]): string {
  const proxyPrefix = `/api/login-proxy/${sessionId}?url=`;
  return `<base href="${pageUrl.replace(/"/g, '&quot;')}">
<script>(function(){
  var PREFIX = ${JSON.stringify(proxyPrefix)};
  var ALLOWED = ${JSON.stringify(allowedHosts)};
  var PAGE_URL = ${JSON.stringify(pageUrl)};
  function allowed(h){
    if (!ALLOWED.length) return true;
    h = (h||'').toLowerCase();
    return ALLOWED.some(function(a){ a = a.toLowerCase().replace(/^\\./,''); return h === a || h.endsWith('.'+a); });
  }
  function rewrite(raw){
    try {
      if (!raw || typeof raw !== 'string') return raw;
      if (raw.indexOf('/api/login-proxy/') === 0) return raw;
      if (/^(javascript|data|blob|mailto|#)/i.test(raw)) return raw;
      var u = new URL(raw, PAGE_URL);
      if ((u.protocol === 'https:' || u.protocol === 'http:') && allowed(u.hostname)) {
        return PREFIX + encodeURIComponent(u.toString());
      }
    } catch(e){}
    return raw;
  }
  var origFetch = window.fetch;
  if (origFetch) {
    window.fetch = function(input, init){
      if (typeof input === 'string') return origFetch.call(this, rewrite(input), init);
      if (input && input.url) {
        var r = rewrite(input.url);
        if (r !== input.url) return origFetch.call(this, new Request(r, input), init);
      }
      return origFetch.apply(this, arguments);
    };
  }
  var origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function(method, url){
    var args = Array.prototype.slice.call(arguments);
    if (typeof url === 'string') args[1] = rewrite(url);
    return origOpen.apply(this, args);
  };
  document.addEventListener('click', function(e){
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    var r = rewrite(a.getAttribute('href'));
    if (r && r.indexOf('/api/login-proxy/') === 0) {
      e.preventDefault();
      window.location.href = r;
    }
  }, true);
  document.addEventListener('submit', function(e){
    var f = e.target;
    if (!f || !f.getAttribute) return;
    var act = f.getAttribute('action') || PAGE_URL;
    var r = rewrite(act);
    if (r && r.indexOf('/api/login-proxy/') === 0) {
      f.setAttribute('action', r);
    }
  }, true);
})();</script>`;
}

function attachProxyMiddleware(middlewares: { use: (path: string, fn: (req: IncomingMessage, res: ServerResponse) => void) => void }) {
  // 1. Proxied Login Session Control API
  middlewares.use('/api/login-session', async (req, res) => {
    cleanupExpiredSessions();
    try {
      const reqUrl = new URL(req.url || '/', 'http://localhost');
      const path = reqUrl.pathname.replace(/^\/+/, '');

      // POST /api/login-session/create
      if (req.method === 'POST' && path === 'create') {
        const body = JSON.parse((await readBody(req)).toString('utf8')) as {
          url: string;
          cookieUrl?: string;
          cookieField?: string;
          requiredCookies?: string[];
          allowedHosts?: string[];
        };
        const start = isAllowedTarget(body.url);
        if (!start) {
          res.statusCode = 400;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ error: 'Invalid login URL' }));
          return;
        }
        const id = randomUUID();
        const session: LoginProxySession = {
          id,
          createdAt: Date.now(),
          startUrl: start.toString(),
          cookieUrl: body.cookieUrl || start.origin,
          cookieField: body.cookieField || 'cookie',
          requiredCookies: Array.isArray(body.requiredCookies) ? body.requiredCookies : [],
          allowedHosts: Array.isArray(body.allowedHosts) ? body.allowedHosts : [start.hostname],
          lastUrl: start.toString(),
          cookies: new Map(),
          completed: false,
          capturedValue: null,
        };
        loginSessions.set(id, session);
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            sessionId: id,
            proxyStartUrl: `/api/login-proxy/${id}?url=${encodeURIComponent(start.toString())}`,
          }),
        );
        return;
      }

      // GET /api/login-session/:id/status
      const statusMatch = /^([^/]+)\/status$/.exec(path);
      if (req.method === 'GET' && statusMatch) {
        const session = loginSessions.get(statusMatch[1]);
        if (!session) {
          res.statusCode = 404;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ error: 'Session not found' }));
          return;
        }
        const cookieCount = session.cookies.size;
        const result = {
          completed: session.completed,
          cookieField: session.cookieField,
          cookieValue: session.completed ? session.capturedValue : null,
          cookieCount,
          currentUrl: session.lastUrl,
        };
        if (session.completed) {
          loginSessions.delete(session.id);
        }
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(result));
        return;
      }

      // DELETE /api/login-session/:id
      if (req.method === 'DELETE' && path) {
        loginSessions.delete(path.split('/')[0]);
        res.statusCode = 200;
        res.end('OK');
        return;
      }

      res.statusCode = 404;
      res.end('Not Found');
    } catch (err) {
      res.statusCode = 500;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Login session error' }));
    }
  });

  // 2. Proxied Login Reverse-Proxy Frame Endpoint (/api/login-proxy/:sessionId?url=...)
  middlewares.use('/api/login-proxy', async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://localhost');
      const sessionId = reqUrl.pathname.replace(/^\/+/, '').split('/')[0];
      const session = loginSessions.get(sessionId);
      if (!session) {
        res.statusCode = 410;
        res.setHeader('content-type', 'text/html; charset=utf-8');
        res.end('<h3>Login session expired. Close and click Sign in again.</h3>');
        return;
      }

      const rawTarget = reqUrl.searchParams.get('url');
      const target = rawTarget ? isAllowedTarget(rawTarget) : isAllowedTarget(session.lastUrl);
      if (!target || !isHostAllowedForSession(target.hostname, session)) {
        res.statusCode = 403;
        res.setHeader('content-type', 'text/plain');
        res.end(`Disallowed login host: ${target?.hostname || rawTarget || 'unknown'}`);
        return;
      }

      session.lastUrl = target.toString();
      const method = (req.method || 'GET').toUpperCase();
      const upstreamHeaders: Record<string, string> = {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: String(req.headers.accept || 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'),
        'Accept-Language': String(req.headers['accept-language'] || 'en-US,en;q=0.9'),
        Origin: target.origin,
        Referer: session.lastUrl,
      };
      if (req.headers['content-type']) upstreamHeaders['Content-Type'] = String(req.headers['content-type']);
      const cookieHeader = buildCookieHeader(session, target);
      if (cookieHeader) upstreamHeaders.Cookie = cookieHeader;

      const reqBody = method === 'GET' || method === 'HEAD' ? undefined : await readBody(req);
      const upstream = await fetch(target.toString(), {
        method,
        headers: upstreamHeaders,
        body: reqBody ? new Uint8Array(reqBody) : undefined,
        redirect: 'manual',
      });

      const setCookies =
        typeof upstream.headers.getSetCookie === 'function'
          ? upstream.headers.getSetCookie()
          : upstream.headers.get('set-cookie')
            ? [upstream.headers.get('set-cookie')!]
            : [];
      if (setCookies.length > 0) {
        ingestSetCookies(session, target, setCookies);
      }

      // Handle redirects through our proxy so cookies stay captured
      const location = upstream.headers.get('location');
      if (location && upstream.status >= 300 && upstream.status < 400) {
        const nextUrl = new URL(location, target);
        if (isHostAllowedForSession(nextUrl.hostname, session)) {
          res.statusCode = 302;
          res.setHeader('Location', `/api/login-proxy/${sessionId}?url=${encodeURIComponent(nextUrl.toString())}`);
          res.end();
          return;
        }
      }

      // If cookies already satisfied requiredCookies, show immediate completion page inside iframe
      if (session.completed) {
        res.statusCode = 200;
        res.setHeader('content-type', 'text/html; charset=utf-8');
        res.end(
          `<!doctype html><html><body style="background:#141218;color:#e6e0e9;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0">
          <div style="text-align:center"><h2>Session captured!</h2><p>Finishing MetroFuse sign-in...</p></div></body></html>`,
        );
        return;
      }

      const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
      res.statusCode = upstream.status;
      res.setHeader('content-type', contentType);
      // Intentionally omit X-Frame-Options & CSP so the login page renders inside the MetroFuse modal iframe

      if (contentType.includes('text/html')) {
        let html = await upstream.text();
        const shim = buildLoginProxyShim(sessionId, target.toString(), session.allowedHosts);
        if (/<head[^>]*>/i.test(html)) {
          html = html.replace(/<head([^>]*)>/i, `<head$1>${shim}`);
        } else {
          html = `${shim}${html}`;
        }
        res.end(html);
        return;
      }

      const buf = Buffer.from(await upstream.arrayBuffer());
      res.end(buf);
    } catch (err) {
      res.statusCode = 502;
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(
        `<div style="font-family:sans-serif;padding:24px;color:#ffb4ab;background:#141218">
          <h3>Proxied login request failed</h3>
          <p>${err instanceof Error ? err.message : 'Unknown error'}</p>
        </div>`,
      );
    }
  });

  // 3. General Plugin host.http & RANGE_HTTP Stream Proxy
  middlewares.use('/api/proxy', async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://localhost');

      if (req.method === 'GET' && reqUrl.searchParams.has('url')) {
        const target = isAllowedTarget(reqUrl.searchParams.get('url') || '');
        if (!target) {
          res.statusCode = 400;
          res.end('Invalid or disallowed target URL');
          return;
        }
        const headers: Record<string, string> = {
          'user-agent':
            reqUrl.searchParams.get('ua') ||
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        };
        const rawRange = req.headers.range ? String(req.headers.range) : null;
        if (target.hostname.toLowerCase().endsWith('.googlevideo.com')) {
          const CHUNK = 512 * 1024;
          const clen = Number(target.searchParams.get('clen'));
          const maxByte = Number.isSafeInteger(clen) && clen > 0 ? clen - 1 : null;
          const m = rawRange ? /^bytes=(\d+)-(\d*)$/i.exec(rawRange.trim()) : null;
          const start = m ? Number(m[1]) : 0;
          const reqEnd = m?.[2] ? Number(m[2]) : null;
          let end = reqEnd !== null && reqEnd >= start ? Math.min(reqEnd, start + CHUNK - 1) : start + CHUNK - 1;
          if (maxByte !== null && end > maxByte) end = maxByte;
          headers.range = `bytes=${start}-${Math.max(start, end)}`;
        } else if (rawRange) {
          headers.range = rawRange;
        }

        const upstream = await fetch(target.toString(), { headers, redirect: 'follow' });
        res.statusCode = upstream.status;
        const passHeaders = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'cache-control'];
        for (const h of passHeaders) {
          const val = upstream.headers.get(h);
          if (val) res.setHeader(h, val);
        }
        res.setHeader('access-control-allow-origin', '*');
        res.setHeader('access-control-expose-headers', 'content-length, content-range, accept-ranges, content-type');

        if (upstream.body) {
          const nodeStream = Readable.fromWeb(upstream.body as unknown as NodeReadableStream);
          nodeStream.on('error', () => {
            if (!res.writableEnded) res.end();
          });
          req.on('close', () => nodeStream.destroy());
          nodeStream.pipe(res);
        } else {
          res.end();
        }
        return;
      }

      if (req.method === 'POST') {
        const raw = await readBody(req);
        const payload = JSON.parse(raw.toString('utf8')) as {
          url: string;
          method?: string;
          headers?: Record<string, string>;
          body?: string;
          timeoutMs?: number;
          maxBytes?: number;
        };
        const target = isAllowedTarget(payload.url);
        if (!target) {
          res.statusCode = 400;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ error: 'Invalid or disallowed target URL' }));
          return;
        }

        const method = (payload.method || 'GET').toUpperCase();
        const allowedMethods = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
        if (!allowedMethods.has(method)) {
          res.statusCode = 405;
          res.end(JSON.stringify({ error: 'Unsupported HTTP method' }));
          return;
        }

        const controller = new AbortController();
        const timeout = Math.min(Math.max(Number(payload.timeoutMs) || 12000, 1000), 30000);
        const timer = setTimeout(() => controller.abort(), timeout);

        try {
          const upstreamHeaders: Record<string, string> = {};
          for (const [k, v] of Object.entries(payload.headers || {})) {
            if (typeof v === 'string') upstreamHeaders[k] = v;
          }
          if (!Object.keys(upstreamHeaders).some((k) => k.toLowerCase() === 'user-agent')) {
            upstreamHeaders['User-Agent'] =
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
          }

          const upstream = await fetch(target.toString(), {
            method,
            headers: upstreamHeaders,
            body: method === 'GET' || method === 'HEAD' ? undefined : payload.body,
            redirect: 'follow',
            signal: controller.signal,
          });

          const maxBytes = Math.min(Number(payload.maxBytes) || 2 * 1024 * 1024, 4 * 1024 * 1024);
          const buf = Buffer.from(await upstream.arrayBuffer());
          const sliced = buf.length > maxBytes ? buf.subarray(0, maxBytes) : buf;
          let responseBodyText = sliced.toString('utf8');
          const headersObj: Record<string, string> = {};
          upstream.headers.forEach((value, key) => {
            headersObj[key] = value;
          });

          // Auto-recover guest YouTube Music /youtubei/v1/player LOGIN_REQUIRED / UNPLAYABLE
          // using MetroFuse InnerTubeX VISIONOS / ANDROID_VR + visitorData profile
          if (
            method === 'POST' &&
            /\/youtubei\/v1\/player\b/.test(target.pathname) &&
            /youtube\.com$|googleapis\.com$/i.test(target.hostname) &&
            payload.body
          ) {
            try {
              const parsedRes = JSON.parse(responseBodyText) as {
                playabilityStatus?: { status?: string };
                streamingData?: { adaptiveFormats?: Array<{ mimeType?: string; url?: string }> };
              };
              const hasDirectAudio = parsedRes.streamingData?.adaptiveFormats?.some(
                (f) => /^audio\//.test(f.mimeType || '') && f.url,
              );
              if (parsedRes.playabilityStatus?.status !== 'OK' || !hasDirectAudio) {
                const reqJson = JSON.parse(payload.body) as {
                  videoId?: string;
                  context?: { client?: { hl?: string; gl?: string } };
                };
                if (reqJson.videoId) {
                  const recovered = await resolveYtmGuestPlayerFallback(
                    reqJson.videoId,
                    reqJson.context?.client?.hl || 'en',
                    reqJson.context?.client?.gl || 'US',
                  );
                  if (recovered) responseBodyText = recovered;
                }
              }
            } catch {
              // Keep original response
            }
          }

          res.statusCode = 200;
          res.setHeader('content-type', 'application/json');
          res.end(
            JSON.stringify({
              status: upstream.status,
              headers: headersObj,
              body: responseBodyText,
            }),
          );
        } finally {
          clearTimeout(timer);
        }
        return;
      }

      res.statusCode = 405;
      res.end('Method Not Allowed');
    } catch (error) {
      res.statusCode = 502;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : 'Proxy request failed' }));
    }
  });
}

function metroFuseProxyPlugin(): Plugin {
  return {
    name: 'metrofuse-cors-proxy',
    configureServer(server) {
      attachProxyMiddleware(server.middlewares);
    },
    configurePreviewServer(server) {
      attachProxyMiddleware(server.middlewares);
    },
  };
}

export default defineConfig({
  plugins: [react(), metroFuseProxyPlugin()],
  optimizeDeps: { exclude: ['@ffmpeg/ffmpeg'] },
  server: {
    port: 5174,
  },
  preview: {
    port: 4174,
  },
});
