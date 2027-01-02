import { DurableObject } from 'cloudflare:workers';
import { connect } from 'cloudflare:sockets';
import { handleDiscordRequest, type DiscordEnv } from './discord';
export { DiscordPresenceSession } from './discord';

const EGRESS_REGIONS = ['enam', 'wnam', 'eeur', 'weur', 'apac'] as const;
type EgressRegion = (typeof EGRESS_REGIONS)[number];
const egressIpToRegion = new Map<string, EgressRegion>();

function decodeChunkedBody(raw: Uint8Array): Uint8Array {
  const chunks: Uint8Array[] = [];
  let total = 0;
  let i = 0;
  while (i < raw.byteLength) {
    // Find CRLF ending chunk size line
    let lineEnd = -1;
    for (let j = i; j + 1 < raw.byteLength; j++) {
      if (raw[j] === 13 && raw[j + 1] === 10) {
        lineEnd = j;
        break;
      }
    }
    if (lineEnd < 0) break;
    const sizeLine = new TextDecoder().decode(raw.subarray(i, lineEnd)).split(';')[0].trim();
    const size = parseInt(sizeLine, 16);
    if (!Number.isFinite(size) || size <= 0) break;
    const dataStart = lineEnd + 2;
    const dataEnd = Math.min(dataStart + size, raw.byteLength);
    chunks.push(raw.subarray(dataStart, dataEnd));
    total += dataEnd - dataStart;
    i = dataEnd + 2; // skip trailing CRLF
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.byteLength; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, Math.min(i + chunk, bytes.byteLength)));
  }
  return btoa(bin);
}

function isRecaptchaUrl(u: URL): boolean {
  const h = u.hostname.toLowerCase();
  return u.pathname.toLowerCase().startsWith('/recaptcha/') || h === 'recaptcha.net' || h.endsWith('.recaptcha.net');
}

function isAuxiliarySubframeUrl(u: URL): boolean {
  if (isRecaptchaUrl(u)) return true;
  return /^\/(?:_\/bscframe|accounts\/CheckConnection|RotateCookiesPage|CheckConnection)/i.test(u.pathname);
}

/**
 * Raw HTTP/1.1 over TLS via `cloudflare:sockets` `connect()`.
 * Completely omits Cloudflare-injected fetch headers (`CF-Worker`, `CF-Ray`,
 * `CF-Connecting-IP`, `CDN-Loop`, `X-Forwarded-*`) that YouTube uses to flag Workers.
 */
async function rawTlsHttpRequest(opts: {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  maxBytes?: number;
}): Promise<{ status: number; headers: Record<string, string>; setCookies: string[]; body: string }> {
  const parsed = new URL(opts.url);
  if (parsed.protocol !== 'https:') {
    throw new Error('rawTlsHttpRequest only supports https:');
  }
  const port = parsed.port ? Number(parsed.port) : 443;
  const method = (opts.method || 'GET').toUpperCase();
  const encoder = new TextEncoder();
  const bodyBytes = opts.body && method !== 'GET' && method !== 'HEAD' ? encoder.encode(opts.body) : null;

  const reqLines: string[] = [
    `${method} ${parsed.pathname}${parsed.search} HTTP/1.1`,
    `Host: ${parsed.host}`,
    'Connection: close',
    'Accept-Encoding: identity',
  ];
  const seen = new Set(['host', 'connection', 'accept-encoding', 'content-length']);
  for (const [k, v] of Object.entries(opts.headers || {})) {
    const lk = k.toLowerCase();
    if (seen.has(lk) || !v || /[\r\n]/.test(k) || /[\r\n]/.test(v)) continue;
    seen.add(lk);
    reqLines.push(`${k}: ${v}`);
  }
  if (bodyBytes) {
    reqLines.push(`Content-Length: ${bodyBytes.byteLength}`);
  }
  reqLines.push('', '');

  const headBytes = encoder.encode(reqLines.join('\r\n'));
  const socket = connect({ hostname: parsed.hostname, port }, { secureTransport: 'on', allowHalfOpen: true });
  const writer = socket.writable.getWriter();
  const reader = socket.readable.getReader();

  try {
    await writer.write(headBytes);
    if (bodyBytes) await writer.write(bodyBytes);

    const cap = Math.min(opts.maxBytes ?? 2 * 1024 * 1024, 4 * 1024 * 1024) + 65536;
    const parts: Uint8Array[] = [];
    let total = 0;
    while (total < cap) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        parts.push(value);
        total += value.byteLength;
      }
    }

    const full = new Uint8Array(total);
    let offset = 0;
    for (const p of parts) {
      full.set(p, offset);
      offset += p.byteLength;
    }

    // Split headers and body on \r\n\r\n
    let sep = -1;
    for (let i = 0; i + 3 < full.byteLength; i++) {
      if (full[i] === 13 && full[i + 1] === 10 && full[i + 2] === 13 && full[i + 3] === 10) {
        sep = i;
        break;
      }
    }
    if (sep < 0) throw new Error('Malformed HTTP response from TLS socket');

    const headerText = new TextDecoder().decode(full.subarray(0, sep));
    const lines = headerText.split('\r\n');
    const statusMatch = /^HTTP\/\d(?:\.\d)?\s+(\d{3})/.exec(lines[0] || '');
    const status = statusMatch ? Number(statusMatch[1]) : 502;
    const resHeaders: Record<string, string> = {};
    const setCookies: string[] = [];
    for (const line of lines.slice(1)) {
      const idx = line.indexOf(':');
      if (idx > 0) {
        const key = line.slice(0, idx).trim().toLowerCase();
        const val = line.slice(idx + 1).trim();
        resHeaders[key] = val;
        if (key === 'set-cookie' && val) setCookies.push(val);
      }
    }

    let rawBody: Uint8Array = full.subarray(sep + 4);
    if ((resHeaders['transfer-encoding'] || '').toLowerCase().includes('chunked')) {
      rawBody = decodeChunkedBody(rawBody);
    }
    const maxBody = opts.maxBytes ?? 2 * 1024 * 1024;
    if (rawBody.byteLength > maxBody) rawBody = rawBody.subarray(0, maxBody);

    return { status, headers: resHeaders, setCookies, body: new TextDecoder().decode(rawBody) };
  } finally {
    try { reader.releaseLock(); } catch {}
    try { writer.releaseLock(); } catch {}
    try { await socket.close(); } catch {}
  }
}

/**
 * Streaming HTTP/1.1 GET/HEAD over raw TLS `cloudflare:sockets` `connect()` for googlevideo.com.
 * Completely omits Cloudflare-injected fetch headers (`CF-Worker`, `CF-Ray`, `CF-Connecting-IP`, etc.)
 * and keeps the exact same TCP/TLS egress path used by `rawTlsHttpRequest` during player resolution.
 * Follows up to 3 HTTPS redirects to allowed hosts.
 */
async function rawTlsStreamRequest(opts: {
  url: string;
  method?: string;
  headers?: Record<string, string>;
}): Promise<Response> {
  const encoder = new TextEncoder();
  const method = (opts.method || 'GET').toUpperCase() === 'HEAD' ? 'HEAD' : 'GET';
  let currentUrl = opts.url;

  for (let hop = 0; hop < 4; hop++) {
    const parsed = isAllowedTarget(currentUrl);
    if (!parsed || parsed.protocol !== 'https:') {
      return new Response('Invalid or disallowed target URL', { status: 400 });
    }
    const port = parsed.port ? Number(parsed.port) : 443;
    const reqLines: string[] = [
      `${method} ${parsed.pathname}${parsed.search} HTTP/1.1`,
      `Host: ${parsed.host}`,
      'Connection: close',
      'Accept: */*',
      'Accept-Encoding: identity',
    ];
    const seen = new Set(['host', 'connection', 'accept', 'accept-encoding']);
    for (const [k, v] of Object.entries(opts.headers || {})) {
      const lk = k.toLowerCase();
      if (seen.has(lk) || !v || /[\r\n]/.test(k) || /[\r\n]/.test(v)) continue;
      seen.add(lk);
      reqLines.push(`${k}: ${v}`);
    }
    reqLines.push('', '');

    const socket = connect({ hostname: parsed.hostname, port }, { secureTransport: 'on', allowHalfOpen: true });
    const writer = socket.writable.getWriter();
    const reader = socket.readable.getReader();

    try {
      await writer.write(encoder.encode(reqLines.join('\r\n')));
      try { writer.releaseLock(); } catch {}

      // Accumulate header bytes until \r\n\r\n
      const headerChunks: Uint8Array[] = [];
      let headerTotal = 0;
      let sepIndex = -1;
      let combined = new Uint8Array(0);
      while (headerTotal < 65536) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        headerChunks.push(value);
        headerTotal += value.byteLength;
        combined = new Uint8Array(headerTotal);
        let off = 0;
        for (const c of headerChunks) {
          combined.set(c, off);
          off += c.byteLength;
        }
        for (let i = 0; i + 3 < combined.byteLength; i++) {
          if (combined[i] === 13 && combined[i + 1] === 10 && combined[i + 2] === 13 && combined[i + 3] === 10) {
            sepIndex = i;
            break;
          }
        }
        if (sepIndex >= 0) break;
      }

      if (sepIndex < 0) {
        try { reader.releaseLock(); } catch {}
        try { await socket.close(); } catch {}
        throw new Error('Malformed HTTP response headers from TLS stream');
      }

      const headerText = new TextDecoder().decode(combined.subarray(0, sepIndex));
      const lines = headerText.split('\r\n');
      const statusMatch = /^HTTP\/\d(?:\.\d)?\s+(\d{3})/.exec(lines[0] || '');
      const status = statusMatch ? Number(statusMatch[1]) : 502;
      const resHeaders = new Headers();
      for (const line of lines.slice(1)) {
        const idx = line.indexOf(':');
        if (idx > 0) {
          const key = line.slice(0, idx).trim().toLowerCase();
          const val = line.slice(idx + 1).trim();
          if (key && val) resHeaders.append(key, val);
        }
      }

      if ([301, 302, 303, 307, 308].includes(status)) {
        const loc = resHeaders.get('location');
        try { reader.releaseLock(); } catch {}
        try { await socket.close(); } catch {}
        if (!loc) return new Response('Redirect missing location', { status: 502 });
        currentUrl = new URL(loc, parsed.toString()).toString();
        continue;
      }

      const outHeaders = new Headers();
      for (const key of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'cache-control']) {
        const val = resHeaders.get(key);
        if (val) outHeaders.set(key, val);
      }
      if (!outHeaders.has('accept-ranges') && (status === 200 || status === 206)) {
        outHeaders.set('accept-ranges', 'bytes');
      }
      if (status === 200 || status === 206) {
        outHeaders.set('cache-control', 'private, max-age=300');
      }
      outHeaders.set('x-proxy-transport', 'connect');
      outHeaders.set('Access-Control-Allow-Origin', '*');
      outHeaders.set('Access-Control-Expose-Headers', 'content-length, content-range, accept-ranges, content-type, x-proxy-transport');

      if (method === 'HEAD') {
        try { reader.releaseLock(); } catch {}
        try { await socket.close(); } catch {}
        return new Response(null, { status, headers: outHeaders });
      }

      const leftover = combined.subarray(sepIndex + 4);
      const isChunked = (resHeaders.get('transfer-encoding') || '').toLowerCase().includes('chunked');
      if (isChunked) {
        const parts: Uint8Array[] = leftover.byteLength > 0 ? [leftover] : [];
        let total = leftover.byteLength;
        const maxChunked = 10 * 1024 * 1024;
        while (total < maxChunked) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            parts.push(value);
            total += value.byteLength;
          }
        }
        try { reader.releaseLock(); } catch {}
        try { await socket.close(); } catch {}
        const raw = new Uint8Array(total);
        let off = 0;
        for (const p of parts) {
          raw.set(p, off);
          off += p.byteLength;
        }
        const decoded = decodeChunkedBody(raw);
        outHeaders.set('content-length', String(decoded.byteLength));
        return new Response(decoded, { status, headers: outHeaders });
      }

      const expectedLengthRaw = Number(resHeaders.get('content-length'));
      const expectedLength = Number.isFinite(expectedLengthRaw) && expectedLengthRaw >= 0 ? expectedLengthRaw : null;
      let bytesSent = 0;
      let closed = false;
      const closeAll = async () => {
        if (closed) return;
        closed = true;
        try { reader.releaseLock(); } catch {}
        try { await socket.close(); } catch {}
      };
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          if (leftover.byteLength > 0) {
            const slice =
              expectedLength !== null && leftover.byteLength > expectedLength
                ? leftover.subarray(0, expectedLength)
                : leftover;
            controller.enqueue(slice);
            bytesSent += slice.byteLength;
          }
          if (expectedLength !== null && bytesSent >= expectedLength) {
            await closeAll();
            controller.close();
          }
        },
        async pull(controller) {
          if (closed) return;
          if (expectedLength !== null && bytesSent >= expectedLength) {
            await closeAll();
            controller.close();
            return;
          }
          try {
            const { value, done } = await reader.read();
            if (done) {
              await closeAll();
              controller.close();
              return;
            }
            if (value && value.byteLength > 0) {
              const remaining = expectedLength !== null ? expectedLength - bytesSent : value.byteLength;
              const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
              controller.enqueue(slice);
              bytesSent += slice.byteLength;
              if (expectedLength !== null && bytesSent >= expectedLength) {
                await closeAll();
                controller.close();
              }
            }
          } catch (err) {
            await closeAll();
            controller.error(err);
          }
        },
        async cancel() {
          await closeAll();
        },
      });
      return new Response(stream, { status, headers: outHeaders });
    } catch (err) {
      try { writer.releaseLock(); } catch {}
      try { reader.releaseLock(); } catch {}
      try { await socket.close(); } catch {}
      throw err;
    }
  }
  return new Response('Too many redirects', { status: 502 });
}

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

function hostMatchesDomain(hostname: string, domain: string): boolean {
  const h = hostname.toLowerCase();
  const d = domain.toLowerCase().replace(/^\./, '');
  return h === d || h.endsWith(`.${d}`);
}

interface StoredCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  httpOnly?: boolean;
}

interface LoginSessionConfig {
  sessionId: string;
  startUrl: string;
  cookieUrl: string;
  cookieField: string;
  requiredCookies: string[];
  allowedHosts: string[];
  lastUrl: string;
  completed: boolean;
  capturedValue: string | null;
  requiredCookieSeenAt?: number;
}

function isLoginHostAllowed(hostname: string, allowedHosts: string[]): boolean {
  if (allowedHosts.length === 0) return true;
  const h = hostname.toLowerCase();
  if (allowedHosts.some((a) => hostMatchesDomain(h, a))) return true;
  // Support regional Google sign-in ccTLD redirects (e.g. accounts.google.co.uk / .de / .nl / .fr)
  if (
    allowedHosts.some((a) => a.toLowerCase() === 'accounts.google.com') &&
    /^accounts\.google\.[a-z]{2,3}(?:\.[a-z]{2})?$/.test(h)
  ) {
    return true;
  }
  return false;
}

function buildLoginProxyShim(
  sessionId: string,
  pageUrl: string,
  allowedHosts: string[],
  initialCookies: Array<{ name: string; value: string; domain: string }>,
): string {
  return `<base href="${pageUrl.replace(/"/g, '&quot;')}">
<script>(function(){
  var SESSION_ID = ${JSON.stringify(sessionId)};
  var PROXY_ORIGIN = window.location.origin;
  var PREFIX = PROXY_ORIGIN + '/api/login-proxy/' + SESSION_ID + '?url=';
  var COOKIE_SYNC_URL = PROXY_ORIGIN + '/api/login-session/' + SESSION_ID + '/cookies';
  var ALLOWED = ${JSON.stringify(allowedHosts)};
  var PAGE_URL = ${JSON.stringify(pageUrl)};
  var origFetch = window.fetch;
  var origOpen = XMLHttpRequest.prototype.open;
  var origSend = XMLHttpRequest.prototype.send;
  var origPush = window.history && window.history.pushState;
  var origReplace = window.history && window.history.replaceState;

  // Align window.location.pathname/search with the upstream SPA route so client routers match
  try {
    var initU = new URL(PAGE_URL);
    if (origReplace) {
      origReplace.call(window.history, null, '', (initU.pathname || '/') + initU.search + initU.hash);
    }
  } catch(e){}

  function allowed(h){
    if (!ALLOWED.length) return true;
    h = (h||'').toLowerCase();
    if (ALLOWED.some(function(a){ a = a.toLowerCase().replace(/^\\./,''); return h === a || h.endsWith('.'+a); })) return true;
    if (ALLOWED.some(function(a){ return a.toLowerCase() === 'accounts.google.com'; }) && /^accounts\\.google\\.[a-z]{2,3}(?:\\.[a-z]{2})?$/.test(h)) return true;
    return false;
  }

  function resolveUpstream(raw){
    if (raw instanceof URL) raw = raw.href;
    if (!raw || typeof raw !== 'string') return null;
    if (raw.indexOf(PREFIX) === 0 || raw.indexOf('/api/login-proxy/') === 0 || raw.indexOf('/api/login-session/') === 0) return null;
    if (/^(javascript|data|blob|mailto|#)/i.test(raw)) return null;
    try {
      var u = new URL(raw, PAGE_URL);
      // If page code built a URL from window.location.origin (the proxy origin), map it back to upstream origin
      if (u.origin === PROXY_ORIGIN) {
        if (u.pathname.indexOf('/api/login-proxy/') === 0 || u.pathname.indexOf('/api/login-session/') === 0) return null;
        var baseU = new URL(PAGE_URL);
        u = new URL(u.pathname + u.search + u.hash, baseU.origin);
      }
      return u;
    } catch(e){ return null; }
  }

  function rewrite(raw){
    var u = resolveUpstream(raw);
    if (!u) return raw instanceof URL ? raw.href : raw;
    if (u.pathname.indexOf('/recaptcha/') === 0 || /(?:^|\.)recaptcha\.net$/i.test(u.hostname)) {
      return raw instanceof URL ? raw.href : raw;
    }
    if ((u.protocol === 'https:' || u.protocol === 'http:') && allowed(u.hostname)) {
      return PREFIX + encodeURIComponent(u.toString());
    }
    return raw instanceof URL ? raw.href : raw;
  }

  // Prevent dynamically injected cross-origin scripts from failing CORS, and route nested allowed-host iframes through the login proxy
  try {
    var origSetAttr = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function(name, value){
      var ln = String(name || '').toLowerCase();
      if (this.tagName === 'SCRIPT' && (ln === 'crossorigin' || ln === 'integrity')) return;
      if (this.tagName === 'LINK' && ln === 'crossorigin') {
        var rel = (this.getAttribute('rel') || '').toLowerCase();
        var asAttr = (this.getAttribute('as') || '').toLowerCase();
        if (rel !== 'preload' || asAttr !== 'font') return;
      }
      if (this.tagName === 'IFRAME' && ln === 'src' && typeof value === 'string') {
        value = rewrite(value);
      }
      return origSetAttr.call(this, name, value);
    };
    var iframeSrcDesc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'src');
    if (iframeSrcDesc && iframeSrcDesc.set) {
      Object.defineProperty(HTMLIFrameElement.prototype, 'src', {
        configurable: true,
        get: function(){ return iframeSrcDesc.get ? iframeSrcDesc.get.call(this) : this.getAttribute('src'); },
        set: function(v){ return iframeSrcDesc.set.call(this, rewrite(v)); }
      });
    }
    // Allow nested proxied auth iframes (e.g. secure.soundcloud.com -> soundcloud.com) to postMessage across same-origin proxy
    var origPostMessage = window.postMessage;
    if (origPostMessage) {
      window.postMessage = function(msg, targetOrigin, transfer){
        if (typeof targetOrigin === 'string' && targetOrigin !== '*' && targetOrigin !== PROXY_ORIGIN) {
          try {
            var tu = new URL(targetOrigin);
            if (allowed(tu.hostname)) targetOrigin = PROXY_ORIGIN;
          } catch(e){}
        }
        return transfer !== undefined
          ? origPostMessage.call(this, msg, targetOrigin, transfer)
          : origPostMessage.call(this, msg, targetOrigin);
      };
    }
    Object.defineProperty(HTMLScriptElement.prototype, 'crossOrigin', {
      configurable: true,
      get: function(){ return null; },
      set: function(){}
    });
    Object.defineProperty(HTMLScriptElement.prototype, 'integrity', {
      configurable: true,
      get: function(){ return ''; },
      set: function(){}
    });
  } catch(e){}

  // Bidirectional virtual document.cookie jar synced with LoginSessionDO
  var cookieJar = {};
  (function(seed){
    for (var i = 0; i < seed.length; i++) {
      if (seed[i] && seed[i].name) cookieJar[seed[i].name] = seed[i].value;
    }
  })(${JSON.stringify(initialCookies)});

  function applyServerCookiesHeader(raw){
    if (!raw) return;
    try {
      var list = JSON.parse(raw);
      if (!Array.isArray(list)) return;
      for (var i = 0; i < list.length; i++) {
        var item = list[i];
        if (!item || !item.name) continue;
        if (item.expired || item.value === '') delete cookieJar[item.name];
        else cookieJar[item.name] = item.value;
      }
    } catch(e){}
  }

  try {
    Object.defineProperty(Document.prototype, 'cookie', {
      configurable: true,
      get: function(){
        var pairs = [];
        for (var k in cookieJar) {
          if (Object.prototype.hasOwnProperty.call(cookieJar, k)) pairs.push(k + '=' + cookieJar[k]);
        }
        return pairs.join('; ');
      },
      set: function(val){
        try {
          var s = String(val || '');
          var parts = s.split(';').map(function(p){ return p.trim(); });
          var eq = parts[0].indexOf('=');
          if (eq <= 0) return;
          var name = parts[0].slice(0, eq).trim();
          var value = parts[0].slice(eq + 1).trim();
          var expired = false;
          for (var i = 1; i < parts.length; i++) {
            var aEq = parts[i].indexOf('=');
            var ak = (aEq > 0 ? parts[i].slice(0, aEq) : parts[i]).trim().toLowerCase();
            var av = aEq > 0 ? parts[i].slice(aEq + 1).trim() : '';
            if (ak === 'max-age' && Number(av) <= 0) expired = true;
            else if (ak === 'expires' && av) {
              var ts = Date.parse(av);
              if (isFinite(ts) && ts <= Date.now()) expired = true;
            }
          }
          if (expired || value === '') delete cookieJar[name];
          else cookieJar[name] = value;
          if (origFetch) {
            origFetch.call(window, COOKIE_SYNC_URL, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ raw: s, pageUrl: PAGE_URL }),
              keepalive: true,
              credentials: 'same-origin'
            }).catch(function(){});
          }
        } catch(e){}
      }
    });
  } catch(e){}

  if (origFetch) {
    window.fetch = function(input, init){
      var rawUrl = typeof input === 'string' ? input : (input instanceof URL ? input.href : (input && input.url ? input.url : null));
      var rewritten = rawUrl ? rewrite(rawUrl) : null;
      if (rewritten && rewritten.indexOf(PREFIX) === 0) {
        var nextInit = init ? Object.assign({}, init) : {};
        var hdrs = new Headers((input && typeof input !== 'string' && !(input instanceof URL) && input.headers) ? input.headers : undefined);
        if (init && init.headers) {
          new Headers(init.headers).forEach(function(v, k){ hdrs.set(k, v); });
        }
        hdrs.set('X-MF-Page-Url', PAGE_URL);
        hdrs.set('X-MF-Proxy-Mode', 'xhr');
        nextInit.headers = hdrs;
        nextInit.mode = 'same-origin';
        nextInit.credentials = 'same-origin';
        if (input && typeof input !== 'string' && !(input instanceof URL)) {
          if (!nextInit.method && input.method) nextInit.method = input.method;
          if (!nextInit.signal && input.signal) nextInit.signal = input.signal;
          if (!nextInit.redirect && input.redirect) nextInit.redirect = input.redirect;
          if (nextInit.body === undefined && input.method && input.method !== 'GET' && input.method !== 'HEAD') {
            return input.clone().arrayBuffer().then(function(buf){
              nextInit.body = buf;
              return origFetch.call(window, rewritten, nextInit).then(function(res){
                applyServerCookiesHeader(res.headers.get('x-mf-set-cookies'));
                return res;
              });
            });
          }
        }
        return origFetch.call(window, rewritten, nextInit).then(function(res){
          applyServerCookiesHeader(res.headers.get('x-mf-set-cookies'));
          return res;
        });
      }
      return origFetch.apply(this, arguments);
    };
  }

  XMLHttpRequest.prototype.open = function(method, url){
    var args = Array.prototype.slice.call(arguments);
    var rawUrl = url instanceof URL ? url.href : url;
    if (typeof rawUrl === 'string') {
      var r = rewrite(rawUrl);
      args[1] = r;
      this._mfProxied = (r.indexOf(PREFIX) === 0);
    } else {
      this._mfProxied = false;
    }
    return origOpen.apply(this, args);
  };
  XMLHttpRequest.prototype.send = function(){
    if (this._mfProxied) {
      try {
        this.setRequestHeader('X-MF-Page-Url', PAGE_URL);
        this.setRequestHeader('X-MF-Proxy-Mode', 'xhr');
      } catch(e){}
      var self = this;
      this.addEventListener('readystatechange', function(){
        if (self.readyState === 2 || self.readyState === 4) {
          try { applyServerCookiesHeader(self.getResponseHeader('x-mf-set-cookies')); } catch(e){}
        }
      });
    }
    return origSend.apply(this, arguments);
  };

  if (navigator.sendBeacon) {
    var origBeacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = function(url, data){
      var r = rewrite(url);
      return origBeacon(r, data);
    };
  }

  var origWinOpen = window.open;
  if (origWinOpen) {
    window.open = function(url){
      var args = Array.prototype.slice.call(arguments);
      if (typeof url === 'string' || url instanceof URL) args[0] = rewrite(url);
      return origWinOpen.apply(this, args);
    };
  }

  if (window.history) {
    if (origPush) {
      window.history.pushState = function(state, title, url){
        try {
          if (typeof url === 'string' || url instanceof URL) {
            var nextU = resolveUpstream(url);
            if (nextU && allowed(nextU.hostname)) {
              PAGE_URL = nextU.toString();
              return origPush.call(this, state, title, (nextU.pathname || '/') + nextU.search + nextU.hash);
            }
          }
          return origPush.apply(this, arguments);
        } catch(e){ return undefined; }
      };
    }
    if (origReplace) {
      window.history.replaceState = function(state, title, url){
        try {
          if (typeof url === 'string' || url instanceof URL) {
            var nextU = resolveUpstream(url);
            if (nextU && allowed(nextU.hostname)) {
              PAGE_URL = nextU.toString();
              return origReplace.call(this, state, title, (nextU.pathname || '/') + nextU.search + nextU.hash);
            }
          }
          return origReplace.apply(this, arguments);
        } catch(e){ return undefined; }
      };
    }
  }

  var origFormSubmit = HTMLFormElement && HTMLFormElement.prototype && HTMLFormElement.prototype.submit;
  if (origFormSubmit) {
    HTMLFormElement.prototype.submit = function(){
      try {
        var act = this.getAttribute('action') || PAGE_URL;
        var r = rewrite(act);
        if (r && r.indexOf(PREFIX) === 0) this.setAttribute('action', r);
      } catch(e){}
      return origFormSubmit.apply(this, arguments);
    };
  }
  document.addEventListener('click', function(e){
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    var r = rewrite(a.getAttribute('href'));
    if (r && r.indexOf(PREFIX) === 0) {
      e.preventDefault();
      window.location.href = r;
    }
  }, true);
  document.addEventListener('submit', function(e){
    var f = e.target;
    if (!f || !f.getAttribute) return;
    var act = f.getAttribute('action') || PAGE_URL;
    var r = rewrite(act);
    if (r && r.indexOf(PREFIX) === 0) {
      f.setAttribute('action', r);
    }
  }, true);
})();</script>`;
}

/**
 * SQLite-backed Durable Object holding an isolated, ephemeral per-login-session
 * cookie jar and reverse-proxy handler. Auto-deletes after 15 minutes via alarm.
 */
export class LoginSessionDO extends DurableObject<Env> {
  private loaded = false;
  private configCache: LoginSessionConfig | null = null;
  private cookiesCache: Record<string, StoredCookie> = {};

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    const [cfg, jar] = await Promise.all([
      this.ctx.storage.get<LoginSessionConfig>('config'),
      this.ctx.storage.get<Record<string, StoredCookie>>('cookies'),
    ]);
    this.configCache = cfg ?? null;
    this.cookiesCache = jar ?? {};
    this.loaded = true;
  }

  private evaluateCompletion(config: LoginSessionConfig, cookies: Record<string, StoredCookie>, onFinalHost: boolean, isRedirect: boolean): void {
    if (config.completed) return;
    try {
      const targetHost = new URL(config.cookieUrl).hostname.toLowerCase();
      const matching = Object.values(cookies).filter((c) => hostMatchesDomain(targetHost, c.domain));
      const names = new Set(matching.map((c) => c.name));
      const hasRequired =
        config.requiredCookies.length > 0 && config.requiredCookies.some((reqName) => names.has(reqName));
      if (!hasRequired) return;

      if (!isRedirect && !config.requiredCookieSeenAt) {
        config.requiredCookieSeenAt = Date.now();
      }
      // Finalize immediately once we land on the target host without a pending redirect,
      // or after a short grace window if an auth-host XHR captured the cookie and the SPA tried to navigate away.
      const graceElapsed =
        !isRedirect && typeof config.requiredCookieSeenAt === 'number' && Date.now() - config.requiredCookieSeenAt >= 1200;
      if ((!isRedirect && onFinalHost) || graceElapsed) {
        const dedup = new Map<string, string>();
        for (const c of matching) dedup.set(c.name, c.value);
        if (config.cookieField === 'token') {
          const found = config.requiredCookies.find((n) => dedup.has(n));
          config.capturedValue = found ? dedup.get(found) || null : null;
        } else {
          config.capturedValue = Array.from(dedup.entries())
            .map(([k, v]) => `${k}=${v}`)
            .join('; ');
        }
        if (config.capturedValue) config.completed = true;
      }
    } catch {
      // Ignore URL parse error
    }
  }

  async initSession(input: {
    sessionId: string;
    url: string;
    cookieUrl?: string;
    cookieField?: string;
    requiredCookies?: string[];
    allowedHosts?: string[];
  }): Promise<{ sessionId: string; proxyStartUrl: string }> {
    const start = isAllowedTarget(input.url);
    if (!start) throw new Error('Invalid login URL');

    const config: LoginSessionConfig = {
      sessionId: input.sessionId,
      startUrl: start.toString(),
      cookieUrl: input.cookieUrl || start.origin,
      cookieField: input.cookieField || 'cookie',
      requiredCookies: Array.isArray(input.requiredCookies) ? input.requiredCookies : [],
      allowedHosts: Array.isArray(input.allowedHosts) ? input.allowedHosts : [start.hostname],
      lastUrl: start.toString(),
      completed: false,
      capturedValue: null,
    };

    this.configCache = config;
    this.cookiesCache = {};
    this.loaded = true;
    await this.ctx.storage.put('config', config);
    await this.ctx.storage.put('cookies', {});
    await this.ctx.storage.setAlarm(Date.now() + 15 * 60 * 1000);

    return {
      sessionId: input.sessionId,
      proxyStartUrl: `/api/login-proxy/${input.sessionId}?url=${encodeURIComponent(start.toString())}`,
    };
  }

  async mergeClientCookie(raw: string, pageUrl?: string): Promise<void> {
    await this.ensureLoaded();
    if (!this.configCache || !raw) return;
    const hostUrl = isAllowedTarget(pageUrl || this.configCache.lastUrl || this.configCache.startUrl);
    if (!hostUrl) return;

    const parts = raw.split(';').map((p) => p.trim());
    const eq = parts[0].indexOf('=');
    if (eq <= 0) return;
    const name = parts[0].slice(0, eq).trim();
    const value = parts[0].slice(eq + 1).trim();
    let domain = hostUrl.hostname.toLowerCase();
    let path = '/';
    let expired = false;
    for (const attr of parts.slice(1)) {
      const aEq = attr.indexOf('=');
      const k = (aEq > 0 ? attr.slice(0, aEq) : attr).trim().toLowerCase();
      const v = aEq > 0 ? attr.slice(aEq + 1).trim() : '';
      if (k === 'domain' && v) {
        const cleaned = v.toLowerCase().replace(/^\./, '');
        if (hostMatchesDomain(hostUrl.hostname, cleaned)) domain = cleaned;
      } else if (k === 'path' && v) {
        path = v;
      } else if (k === 'max-age' && Number(v) <= 0) {
        expired = true;
      } else if (k === 'expires' && v) {
        const ts = Date.parse(v);
        if (Number.isFinite(ts) && ts <= Date.now()) expired = true;
      }
    }
    const key = `${domain}|${name}`;
    if (expired || value === '') delete this.cookiesCache[key];
    else this.cookiesCache[key] = { name, value, domain, path, httpOnly: false };

    const targetHost = new URL(this.configCache.cookieUrl).hostname.toLowerCase();
    this.evaluateCompletion(this.configCache, this.cookiesCache, hostMatchesDomain(hostUrl.hostname, targetHost), false);
    await Promise.all([
      this.ctx.storage.put('cookies', this.cookiesCache),
      this.ctx.storage.put('config', this.configCache),
    ]);
  }

  async getStatus(): Promise<{
    found: boolean;
    completed: boolean;
    cookieField: string;
    cookieValue: string | null;
    cookieCount: number;
    currentUrl: string;
  }> {
    await this.ensureLoaded();
    const config = this.configCache;
    if (!config) {
      return { found: false, completed: false, cookieField: 'cookie', cookieValue: null, cookieCount: 0, currentUrl: '' };
    }
    this.evaluateCompletion(config, this.cookiesCache, false, false);
    if (config.completed) {
      await this.ctx.storage.put('config', config);
    }
    return {
      found: true,
      completed: config.completed,
      cookieField: config.cookieField,
      cookieValue: config.completed ? config.capturedValue : null,
      cookieCount: Object.keys(this.cookiesCache).length,
      currentUrl: config.lastUrl,
    };
  }

  async destroy(): Promise<void> {
    this.configCache = null;
    this.cookiesCache = {};
    this.loaded = true;
    await this.ctx.storage.deleteAll();
  }

  async alarm(): Promise<void> {
    this.configCache = null;
    this.cookiesCache = {};
    this.loaded = true;
    await this.ctx.storage.deleteAll();
  }

  /**
   * Stateless RPC helper invoked on regional Durable Objects (`locationHint`)
   * to execute YouTube player resolution over raw TLS `connect()` from a clean egress region.
   */
  async proxyYoutubePlayer(videoId: string, hl = 'en', gl = 'US', poToken?: string): Promise<string | null> {
    return resolveYtmGuestPlayerFallback(videoId, hl, gl, false, poToken);
  }

  /**
   * Stateless RPC stream proxy for IP-bound googlevideo.com URLs minted in this DO's region.
   */
  async proxyStreamRange(targetUrl: string, rangeHeader: string | null, method: string): Promise<Response> {
    const target = isAllowedTarget(targetUrl);
    if (!target) return new Response('Invalid target', { status: 400 });
    const boundedRange = normalizeStreamRange(target, rangeHeader);
    const headerObj: Record<string, string> = {
      'User-Agent': streamUserAgentForTarget(target),
    };
    if (boundedRange) headerObj['Range'] = boundedRange;
    try {
      const clean = await rawTlsStreamRequest({
        url: target.toString(),
        method,
        headers: headerObj,
      });
      if (clean.status === 200 || clean.status === 206) return clean;
    } catch {
      // Fall back to fetch below
    }
    const headers = new Headers(headerObj);
    const upstream = await fetch(target.toString(), {
      method: method === 'HEAD' ? 'HEAD' : 'GET',
      headers,
      redirect: 'follow',
    });
    const outHeaders = new Headers();
    for (const key of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'cache-control']) {
      const val = upstream.headers.get(key);
      if (val) outHeaders.set(key, val);
    }
    outHeaders.set('x-proxy-transport', 'fetch');
    outHeaders.set('Access-Control-Allow-Origin', '*');
    outHeaders.set('Access-Control-Expose-Headers', 'content-length, content-range, accept-ranges, content-type, x-proxy-transport');
    return new Response(method === 'HEAD' ? null : upstream.body, {
      status: upstream.status,
      headers: outHeaders,
    });
  }

  async fetch(request: Request): Promise<Response> {
    await this.ensureLoaded();
    const config = this.configCache;
    if (!config) {
      return new Response('<h3>Login session expired. Close and click Sign in again.</h3>', {
        status: 410,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    }

    const reqUrl = new URL(request.url);
    const rawTarget = reqUrl.searchParams.get('url');
    const target = rawTarget ? isAllowedTarget(rawTarget) : isAllowedTarget(config.lastUrl);

    if (!target || !isLoginHostAllowed(target.hostname, config.allowedHosts)) {
      return new Response(`Disallowed login host: ${target?.hostname || rawTarget || 'unknown'}`, {
        status: 403,
        headers: { 'content-type': 'text/plain' },
      });
    }

    const isXhr = request.headers.get('x-mf-proxy-mode') === 'xhr';
    const clientPageUrl = request.headers.get('x-mf-page-url');
    const pageUrlObj = clientPageUrl ? isAllowedTarget(clientPageUrl) : null;
    const previousUrl = pageUrlObj?.toString() || config.lastUrl || config.startUrl;
    if (!isXhr && !isAuxiliarySubframeUrl(target)) {
      config.lastUrl = target.toString();
    }

    const method = request.method.toUpperCase();
    const upstreamHeaders = new Headers();
    upstreamHeaders.set(
      'User-Agent',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    );
    upstreamHeaders.set('Accept', request.headers.get('accept') || 'text/html,application/xhtml+xml,*/*;q=0.8');
    upstreamHeaders.set('Accept-Language', request.headers.get('accept-language') || 'en-US,en;q=0.9');
    if (method !== 'GET' && method !== 'HEAD') {
      upstreamHeaders.set('Origin', pageUrlObj?.origin || target.origin);
    } else if (isXhr && pageUrlObj) {
      upstreamHeaders.set('Origin', pageUrlObj.origin);
    }
    upstreamHeaders.set('Referer', previousUrl);

    const blockedForward = new Set([
      'host',
      'origin',
      'referer',
      'cookie',
      'connection',
      'content-length',
      'transfer-encoding',
      'accept-encoding',
      'user-agent',
      'accept',
      'accept-language',
      'x-real-ip',
      'x-mf-page-url',
      'x-mf-proxy-mode',
      'upgrade-insecure-requests',
      'pragma',
      'cache-control',
    ]);
    request.headers.forEach((val, key) => {
      const lower = key.toLowerCase();
      if (
        blockedForward.has(lower) ||
        lower.startsWith('cf-') ||
        lower.startsWith('x-forwarded-') ||
        lower.startsWith('sec-fetch-') ||
        lower.startsWith('sec-ch-') ||
        lower.startsWith('x-mf-')
      ) {
        return;
      }
      if (!upstreamHeaders.has(key)) upstreamHeaders.set(key, val);
    });

    const cookiePairs = new Map<string, string>();
    for (const c of Object.values(this.cookiesCache)) {
      if (hostMatchesDomain(target.hostname, c.domain)) cookiePairs.set(c.name, c.value);
    }
    if (cookiePairs.size > 0) {
      upstreamHeaders.set(
        'Cookie',
        Array.from(cookiePairs.entries())
          .map(([k, v]) => `${k}=${v}`)
          .join('; '),
      );
    }

    const upstream = await fetch(target.toString(), {
      method,
      headers: upstreamHeaders,
      body: method === 'GET' || method === 'HEAD' ? undefined : request.body,
      redirect: 'manual',
    });

    const setCookies =
      typeof upstream.headers.getSetCookie === 'function'
        ? upstream.headers.getSetCookie()
        : upstream.headers.get('set-cookie')
          ? [upstream.headers.get('set-cookie')!]
          : [];

    const clientVisibleUpdates: Array<{ name: string; value: string; domain: string; expired?: boolean }> = [];
    if (setCookies.length > 0) {
      for (const raw of setCookies) {
        const parts = raw.split(';').map((p) => p.trim());
        const eq = parts[0].indexOf('=');
        if (eq <= 0) continue;
        const name = parts[0].slice(0, eq).trim();
        const value = parts[0].slice(eq + 1).trim();
        let domain = target.hostname.toLowerCase();
        let path = '/';
        let expired = false;
        let httpOnly = false;
        for (const attr of parts.slice(1)) {
          const aEq = attr.indexOf('=');
          const k = (aEq > 0 ? attr.slice(0, aEq) : attr).trim().toLowerCase();
          const v = aEq > 0 ? attr.slice(aEq + 1).trim() : '';
          if (k === 'domain' && v) domain = v.toLowerCase().replace(/^\./, '');
          else if (k === 'path' && v) path = v;
          else if (k === 'httponly') httpOnly = true;
          else if (k === 'max-age' && Number(v) <= 0) expired = true;
          else if (k === 'expires' && v) {
            const ts = Date.parse(v);
            if (Number.isFinite(ts) && ts <= Date.now()) expired = true;
          }
        }
        const key = `${domain}|${name}`;
        if (expired || value === '') delete this.cookiesCache[key];
        else this.cookiesCache[key] = { name, value, domain, path, httpOnly };

        if (!httpOnly) {
          clientVisibleUpdates.push({ name, value, domain, ...(expired ? { expired: true } : {}) });
        }
      }
      await this.ctx.storage.put('cookies', this.cookiesCache);
    }

    const isRedirect = upstream.status >= 300 && upstream.status < 400 && Boolean(upstream.headers.get('location'));
    try {
      const targetHost = new URL(config.cookieUrl).hostname.toLowerCase();
      this.evaluateCompletion(config, this.cookiesCache, hostMatchesDomain(target.hostname, targetHost), isRedirect);
    } catch {
      // Ignore URL parse error
    }

    await this.ctx.storage.put('config', config);

    const location = upstream.headers.get('location');
    if (location && upstream.status >= 300 && upstream.status < 400) {
      const nextUrl = new URL(location, target);
      if (isLoginHostAllowed(nextUrl.hostname, config.allowedHosts)) {
        const redirHeaders = new Headers({
          Location: `${reqUrl.origin}/api/login-proxy/${config.sessionId}?url=${encodeURIComponent(nextUrl.toString())}`,
        });
        if (clientVisibleUpdates.length > 0) {
          redirHeaders.set('X-MF-Set-Cookies', JSON.stringify(clientVisibleUpdates));
        }
        return new Response(null, { status: upstream.status === 307 || upstream.status === 308 ? upstream.status : 302, headers: redirHeaders });
      }
      return new Response(null, {
        status: upstream.status,
        headers: { Location: nextUrl.toString() },
      });
    }

    if (config.completed && !isXhr) {
      return new Response(
        `<!doctype html><html><body style="background:#141218;color:#e6e0e9;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0">
        <div style="text-align:center"><h2>Session captured!</h2><p>Finishing MetroFuse sign-in...</p></div></body></html>`,
        { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
      );
    }

    const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
    if (contentType.includes('text/html') && !isXhr) {
      let html = await upstream.text();
      // Remove meta CSP and upstream <base> tags so our proxy base + bridge work cleanly
      html = html.replace(/<meta[^>]+http-equiv\s*=\s*["']?content-security-policy["']?[^>]*>/gi, '');
      html = html.replace(/<base\b[^>]*>/gi, '');
      // Rewrite <meta http-equiv="refresh" content="0;url=..."> to stay inside the login proxy
      html = html.replace(
        /(<meta[^>]+http-equiv\s*=\s*["']?refresh["']?[^>]+content\s*=\s*["'][^"']*url=)([^"']+)(["'][^>]*>)/gi,
        (full, pre: string, rawRefreshUrl: string, post: string) => {
          try {
            const u = new URL(rawRefreshUrl.trim(), target);
            if (isLoginHostAllowed(u.hostname, config.allowedHosts)) {
              return `${pre}${reqUrl.origin}/api/login-proxy/${config.sessionId}?url=${encodeURIComponent(u.toString())}${post}`;
            }
          } catch {
            // Keep original
          }
          return full;
        },
      );
      // Strip crossorigin/integrity on <script> tags so upstream CDN JS (gstatic, sndcdn, dzcdn) loads without CORS rejection
      html = html.replace(/<script\b[^>]*>/gi, (tag) =>
        tag
          .replace(/\s+crossorigin(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/gi, '')
          .replace(/\s+integrity\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, ''),
      );
      // Strip crossorigin/integrity on non-font <link> tags (manifests, stylesheets)
      html = html.replace(/<link\b[^>]*>/gi, (tag) => {
        if (/\bas\s*=\s*["']?font["']?/i.test(tag)) return tag;
        return tag
          .replace(/\s+crossorigin(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/gi, '')
          .replace(/\s+integrity\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
      });
      // Rewrite static <iframe src="..."> pointing to allowed hosts (excluding /recaptcha/ frames) so nested auth iframes stay inside the login proxy
      html = html.replace(
        /(<iframe\b[^>]*?\bsrc\s*=\s*["'])([^"']+)(["'][^>]*>)/gi,
        (full, pre: string, rawSrc: string, post: string) => {
          try {
            const u = new URL(rawSrc.trim(), target);
            if (
              (u.protocol === 'https:' || u.protocol === 'http:') &&
              !isRecaptchaUrl(u) &&
              isLoginHostAllowed(u.hostname, config.allowedHosts)
            ) {
              return `${pre}${reqUrl.origin}/api/login-proxy/${config.sessionId}?url=${encodeURIComponent(u.toString())}${post}`;
            }
          } catch {
            // Keep original
          }
          return full;
        },
      );

      const visibleCookies = Object.values(this.cookiesCache)
        .filter((c) => !c.httpOnly && hostMatchesDomain(target.hostname, c.domain))
        .map((c) => ({ name: c.name, value: c.value, domain: c.domain }));
      const shim = buildLoginProxyShim(config.sessionId, target.toString(), config.allowedHosts, visibleCookies);
      if (/<head[^>]*>/i.test(html)) {
        html = html.replace(/<head([^>]*)>/i, `<head$1>${shim}`);
      } else {
        html = `${shim}${html}`;
      }
      return new Response(html, {
        status: upstream.status,
        headers: { 'content-type': contentType },
      });
    }

    const outHeaders = new Headers({ 'content-type': contentType });
    if (clientVisibleUpdates.length > 0) {
      outHeaders.set('X-MF-Set-Cookies', JSON.stringify(clientVisibleUpdates));
    }
    return new Response(upstream.body, {
      status: upstream.status,
      headers: outHeaders,
    });
  }
}

// ============================================================================
// YouTube Music Multi-Client Guest Audio/Video Recovery (Cloudflare-Verified)
// ============================================================================
let cachedVisitorData: { value: string; expiresAt: number } | null = null;

async function fetchTextClean(opts: {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  maxBytes?: number;
}): Promise<{ status: number; headers: Record<string, string>; setCookies: string[]; body: string; transport: 'connect' | 'fetch' }> {
  try {
    const res = await rawTlsHttpRequest(opts);
    return { ...res, transport: 'connect' };
  } catch {
    const method = (opts.method || 'GET').toUpperCase();
    const res = await fetch(opts.url, {
      method,
      headers: opts.headers,
      body: method === 'GET' || method === 'HEAD' ? undefined : opts.body,
      redirect: 'follow',
    });
    const maxBytes = opts.maxBytes ?? 2 * 1024 * 1024;
    const buf = new Uint8Array(await res.arrayBuffer());
    const sliced = buf.byteLength > maxBytes ? buf.slice(0, maxBytes) : buf;
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      headers[k] = v;
    });
    const setCookies =
      typeof res.headers.getSetCookie === 'function'
        ? res.headers.getSetCookie()
        : res.headers.get('set-cookie')
          ? [res.headers.get('set-cookie')!]
          : [];
    return { status: res.status, headers, setCookies, body: new TextDecoder().decode(sliced), transport: 'fetch' };
  }
}

async function fetchYtmVisitorData(forceFresh = false): Promise<string | undefined> {
  if (!forceFresh && cachedVisitorData && cachedVisitorData.expiresAt > Date.now()) {
    return cachedVisitorData.value;
  }
  const sources = ['https://www.youtube.com/sw.js_data', 'https://music.youtube.com/sw.js_data'];
  for (const src of sources) {
    try {
      const res = await fetchTextClean({
        url: src,
        method: 'GET',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Accept: '*/*',
        },
        maxBytes: 256 * 1024,
      });
      if (res.status !== 200) continue;
      const match = /"(Cg[A-Za-z0-9_%-]{16,})"/.exec(res.body)?.[1];
      if (match) {
        cachedVisitorData = { value: match, expiresAt: Date.now() + 2 * 60 * 1000 };
        return match;
      }
    } catch {
      // Try next source
    }
  }
  return undefined;
}

function hasUsableDirectAudio(parsed: {
  playabilityStatus?: { status?: string };
  streamingData?: { adaptiveFormats?: Array<{ mimeType?: string; url?: string; drmFamilies?: unknown; drmTrackType?: unknown }> };
}): boolean {
  if (parsed.playabilityStatus?.status !== 'OK') return false;
  return Boolean(
    parsed.streamingData?.adaptiveFormats?.some(
      (f) =>
        /^audio\//.test(f.mimeType || '') &&
        !f.drmFamilies &&
        !f.drmTrackType &&
        typeof f.url === 'string' &&
        /^https:\/\/[^/?#]+\.googlevideo\.com\//.test(f.url) &&
        !/[?&]n=/.test(f.url),
    ),
  );
}

const YOUTUBE_MAX_SAFE_RANGE_BYTES = 9_500_000; // Stay under YouTube's ~10 MB anti-throttle single-range ceiling

function computeYoutubeChunkBytes(target: URL, start: number, maxCapOverride?: number): number {
  const client = (target.searchParams.get('c') || '').toUpperCase();
  // ANDROID_VR hits an unattested 1 MiB cutoff; keep small chunks for VR fallback only
  if (client === 'ANDROID_VR') return 256 * 1024;

  const mime = (target.searchParams.get('mime') || '').toLowerCase();
  const clen = Number(target.searchParams.get('clen'));
  const dur = Number(target.searchParams.get('dur'));
  const bytesPerSec = Number.isFinite(clen) && clen > 0 && Number.isFinite(dur) && dur > 0 ? clen / dur : 0;
  const isVideo = mime.startsWith('video/') || (!mime.startsWith('audio/') && clen >= 15_000_000);

  let chunkBytes: number;
  if (isVideo) {
    if (start === 0) {
      // Fast startup probe + first ~3s of frames: 2 MiB (SD/HD) to 4 MiB (1440p/4K)
      const targetStartup = bytesPerSec > 0 ? Math.round(bytesPerSec * 3) : 2 * 1024 * 1024;
      chunkBytes = Math.max(2 * 1024 * 1024, Math.min(targetStartup, 4 * 1024 * 1024));
    } else if (bytesPerSec >= 1_000_000 || clen >= 120_000_000) {
      // 1440p / 4K 2160p streams: 8 MiB steady-state chunks (~5-6s per request)
      chunkBytes = 8 * 1024 * 1024;
    } else if (bytesPerSec >= 300_000 || clen >= 35_000_000) {
      // 1080p HD streams: 4 MiB chunks (~10s per request)
      chunkBytes = 4 * 1024 * 1024;
    } else {
      // 360p-720p streams: 2 MiB chunks
      chunkBytes = 2 * 1024 * 1024;
    }
  } else {
    // Audio streams (Opus/AAC): 512 KiB instant startup (~25s), then 4 MiB steady-state so an entire song finishes in ~2 Worker requests
    chunkBytes = start === 0 ? 512 * 1024 : 4 * 1024 * 1024;
  }

  const ceiling = Math.min(maxCapOverride ?? YOUTUBE_MAX_SAFE_RANGE_BYTES, YOUTUBE_MAX_SAFE_RANGE_BYTES);
  return Math.min(chunkBytes, ceiling);
}

function normalizeStreamRange(target: URL, rawRange: string | null, maxCapOverride?: number): string | null {
  const isGoogleVideo = target.hostname.toLowerCase().endsWith('.googlevideo.com');
  if (!isGoogleVideo) return rawRange;

  const clenRaw = Number(target.searchParams.get('clen'));
  const maxByte = Number.isSafeInteger(clenRaw) && clenRaw > 0 ? clenRaw - 1 : null;
  const client = (target.searchParams.get('c') || '').toUpperCase();
  const explicitCeiling = Math.min(
    maxCapOverride ?? (client === 'ANDROID_VR' ? 256 * 1024 : YOUTUBE_MAX_SAFE_RANGE_BYTES),
    YOUTUBE_MAX_SAFE_RANGE_BYTES,
  );

  if (!rawRange) {
    const chunk = computeYoutubeChunkBytes(target, 0, maxCapOverride);
    const end = maxByte !== null ? Math.min(chunk - 1, maxByte) : chunk - 1;
    return `bytes=0-${end}`;
  }
  const m = /^bytes=(\d+)-(\d*)$/i.exec(rawRange.trim());
  if (!m) return rawRange;
  const start = Number(m[1]);
  const reqEnd = m[2] ? Number(m[2]) : null;
  // Respect explicit bounded browser ranges (e.g. moov/Cues header probes or MSE segments) up to YouTube's safe ceiling;
  // bound open-ended `bytes=start-` requests with bitrate-adaptive chunking so 4K video uses 4-8 MiB chunks instead of 256 KiB.
  let end =
    reqEnd !== null && reqEnd >= start
      ? Math.min(reqEnd, start + explicitCeiling - 1)
      : start + computeYoutubeChunkBytes(target, start, maxCapOverride) - 1;
  if (maxByte !== null && end > maxByte) end = maxByte;
  if (end < start) end = start;
  return `bytes=${start}-${end}`;
}

function streamUserAgentForTarget(target: URL): string {
  if (target.hostname.toLowerCase().endsWith('.googlevideo.com')) {
    const c = (target.searchParams.get('c') || '').toUpperCase();
    if (c === 'ANDROID_VR') {
      return 'com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip';
    }
    if (c === 'IOS' || c === 'IOS_MUSIC') {
      return 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)';
    }
    if (c === 'ANDROID' || c === 'ANDROID_MUSIC') {
      return 'com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip';
    }
    if (c === 'VISIONOS') {
      return 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15';
    }
  }
  return 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
}

async function resolveYtmGuestPlayerFallback(
  videoId: string,
  hl = 'en',
  gl = 'US',
  retryFresh = true,
  poToken?: string,
): Promise<string | null> {
  const visitorData = await fetchYtmVisitorData(!retryFresh);
  // Ordered for full-song playback past the 1 MiB / 60s cutoff:
  // VISIONOS 0.1 streams 100% of tracks (0 -> EOF) without a PO token; ANDROID_VR is kept last as a fallback.
  const profiles = [
    {
      url: 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
      clientId: '101',
      ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
      client: {
        clientName: 'VISIONOS',
        clientVersion: '0.1',
        osName: 'visionOS',
        osVersion: '1.3.21O771',
        deviceMake: 'Apple',
        deviceModel: 'RealityDevice14,1',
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
  ];

  for (const p of profiles) {
    try {
      const r = await fetchTextClean({
        url: p.url,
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
          ...(poToken ? { serviceIntegrityDimensions: { poToken } } : {}),
        }),
        maxBytes: 2 * 1024 * 1024,
      });
      if (r.status !== 200) continue;
      const text = r.body;
      const parsed = JSON.parse(text) as {
        playabilityStatus?: { status?: string };
        streamingData?: { adaptiveFormats?: Array<{ mimeType?: string; url?: string }> };
      };
      if (hasUsableDirectAudio(parsed)) {
        return text;
      }
    } catch {
      // Try next profile
    }
  }
  if (retryFresh) {
    cachedVisitorData = null;
    return resolveYtmGuestPlayerFallback(videoId, hl, gl, false, poToken);
  }
  return null;
}

function recordStreamEgressIp(playerJsonText: string, region: EgressRegion) {
  try {
    const parsed = JSON.parse(playerJsonText) as {
      streamingData?: { adaptiveFormats?: Array<{ url?: string }> };
    };
    const firstUrl = parsed.streamingData?.adaptiveFormats?.find((f) => typeof f.url === 'string')?.url;
    if (!firstUrl) return;
    const ip = new URL(firstUrl).searchParams.get('ip');
    if (ip) {
      egressIpToRegion.set(ip, region);
      if (egressIpToRegion.size > 64) {
        const oldest = egressIpToRegion.keys().next().value;
        if (oldest) egressIpToRegion.delete(oldest);
      }
    }
  } catch {
    // Ignore
  }
}

async function resolveYtmAcrossRegions(
  env: Env,
  videoId: string,
  hl = 'en',
  gl = 'US',
  poToken?: string,
): Promise<string | null> {
  // 1. Try local PoP over raw TLS connect() (zero CF headers)
  const local = await resolveYtmGuestPlayerFallback(videoId, hl, gl, false, poToken);
  if (local) return local;

  // 2. If local Cloudflare PoP IP is flagged by YouTube, hop to regional Durable Objects
  for (const region of EGRESS_REGIONS) {
    try {
      const stub = env.LOGIN_SESSIONS.get(env.LOGIN_SESSIONS.idFromName(`yt-egress-${region}`), {
        locationHint: region,
      });
      const recovered = await stub.proxyYoutubePlayer(videoId, hl, gl, poToken);
      if (recovered) {
        recordStreamEgressIp(recovered, region);
        return recovered;
      }
    } catch {
      // Try next region
    }
  }
  return null;
}

function decodeJsSingleQuoted(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '\\' && i + 1 < raw.length) {
      const next = raw[++i];
      if (next === 'x' && i + 2 < raw.length) {
        out += String.fromCharCode(parseInt(raw.slice(i + 1, i + 3), 16));
        i += 2;
      } else if (next === 'u' && i + 4 < raw.length) {
        out += String.fromCharCode(parseInt(raw.slice(i + 1, i + 5), 16));
        i += 4;
      } else if (next === 'n') out += '\n';
      else if (next === 'r') out += '\r';
      else if (next === 't') out += '\t';
      else out += next;
    } else {
      out += raw[i];
    }
  }
  return out;
}

async function resolveYtmSearchHtmlFallback(
  query: string,
  cookieHeader?: string | null,
  acceptLanguage?: string | null,
): Promise<string | null> {
  try {
    const res = await fetch(`https://music.youtube.com/search?q=${encodeURIComponent(query)}`, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml',
        ...(acceptLanguage ? { 'Accept-Language': acceptLanguage } : { 'Accept-Language': 'en-US,en;q=0.9' }),
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      },
      redirect: 'follow',
    });
    if (!res.ok) return null;
    const html = await res.text();
    const re = /initialData\.push\(\{path:\s*'((?:\\.|[^'\\])*)'[\s\S]*?data:\s*'((?:\\.|[^'\\])*)'/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(html)) !== null) {
      const path = decodeJsSingleQuoted(m[1]);
      if (path === '/search' || path.startsWith('/search')) {
        const decoded = decodeJsSingleQuoted(m[2]);
        JSON.parse(decoded);
        return decoded;
      }
    }
  } catch {
    // Fall through
  }
  return null;
}

function checkProxyOrigin(
  request: Request,
  workerOrigin: string,
  allowedOriginsRaw?: string,
): { allowed: boolean; allowOrigin: string } {
  const configured = (allowedOriginsRaw || '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  if (configured.length === 0) return { allowed: true, allowOrigin: '*' };

  const originHeader = request.headers.get('Origin')?.trim().replace(/\/+$/, '') || '';
  const refererHeader = request.headers.get('Referer')?.trim() || '';
  let reqOrigin = originHeader;
  if (!reqOrigin && refererHeader) {
    try {
      reqOrigin = new URL(refererHeader).origin;
    } catch {
      reqOrigin = '';
    }
  }
  if (!reqOrigin) return { allowed: false, allowOrigin: '' };
  if (reqOrigin === workerOrigin || configured.includes(reqOrigin)) {
    return { allowed: true, allowOrigin: reqOrigin };
  }
  return { allowed: false, allowOrigin: '' };
}

// ============================================================================
// Worker Fetch Entrypoint
// ============================================================================
export default {
  async fetch(request: Request, env: Env & DiscordEnv & { PROXY_ALLOWED_ORIGINS?: string }): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/discord/')) return handleDiscordRequest(request, env);

    // 1. Proxied Login Session Control (/api/login-session/*)
    if (url.pathname.startsWith('/api/login-session')) {
      const subPath = url.pathname.slice('/api/login-session'.length).replace(/^\/+/, '');
      try {
        if (request.method === 'POST' && subPath === 'create') {
          const body = (await request.json()) as {
            url: string;
            cookieUrl?: string;
            cookieField?: string;
            requiredCookies?: string[];
            allowedHosts?: string[];
          };
          const sessionId = crypto.randomUUID();
          const stub = env.LOGIN_SESSIONS.get(env.LOGIN_SESSIONS.idFromName(sessionId));
          const created = await stub.initSession({ ...body, sessionId });
          return Response.json(created);
        }

        const cookiesMatch = /^([^/]+)\/cookies$/.exec(subPath);
        if (request.method === 'POST' && cookiesMatch) {
          const body = (await request.json()) as { raw?: string; pageUrl?: string };
          const stub = env.LOGIN_SESSIONS.get(env.LOGIN_SESSIONS.idFromName(cookiesMatch[1]));
          if (typeof body.raw === 'string' && body.raw.trim()) {
            await stub.mergeClientCookie(body.raw, body.pageUrl);
          }
          return new Response('OK', { status: 200 });
        }

        const statusMatch = /^([^/]+)\/status$/.exec(subPath);
        if (request.method === 'GET' && statusMatch) {
          const stub = env.LOGIN_SESSIONS.get(env.LOGIN_SESSIONS.idFromName(statusMatch[1]));
          const status = await stub.getStatus();
          if (!status.found) return Response.json({ error: 'Session not found' }, { status: 404 });
          return Response.json(status);
        }

        if (request.method === 'DELETE' && subPath) {
          const sessionId = subPath.split('/')[0];
          const stub = env.LOGIN_SESSIONS.get(env.LOGIN_SESSIONS.idFromName(sessionId));
          await stub.destroy();
          return new Response('OK', { status: 200 });
        }

        return new Response('Not Found', { status: 404 });
      } catch (err) {
        console.error(JSON.stringify({ event: 'login_session_error', error: err instanceof Error ? err.message : String(err) }));
        return Response.json({ error: err instanceof Error ? err.message : 'Login session error' }, { status: 400 });
      }
    }

    // 2. Proxied Login Frame Reverse Proxy (/api/login-proxy/:sessionId?url=...)
    if (url.pathname.startsWith('/api/login-proxy/')) {
      const sessionId = url.pathname.slice('/api/login-proxy/'.length).split('/')[0];
      if (!sessionId) return new Response('Missing session ID', { status: 400 });
      const stub = env.LOGIN_SESSIONS.get(env.LOGIN_SESSIONS.idFromName(sessionId));
      return stub.fetch(request);
    }

    // 3. Plugin host.http & RANGE_HTTP Stream Proxy (/api/proxy)
    if (url.pathname === '/api/proxy') {
      const originCheck = checkProxyOrigin(request, url.origin, env.PROXY_ALLOWED_ORIGINS);
      if (!originCheck.allowed) {
        return new Response('Forbidden origin', { status: 403 });
      }
      if (request.method === 'OPTIONS') {
        return new Response(null, {
          headers: {
            'Access-Control-Allow-Origin': originCheck.allowOrigin,
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type, Range',
            ...(originCheck.allowOrigin !== '*' ? { Vary: 'Origin' } : {}),
          },
        });
      }

      // Direct GET/HEAD streaming proxy (RANGE_HTTP audio/video streams & Marketplace .mfp downloads)
      if (request.method === 'GET' || request.method === 'HEAD') {
        const target = isAllowedTarget(url.searchParams.get('url') || '');
        if (!target) return new Response('Invalid or disallowed target URL', { status: 400 });

        const rawRange = request.headers.get('Range');
        const range = normalizeStreamRange(target, rawRange);
        const isGoogleVideo = target.hostname.toLowerCase().endsWith('.googlevideo.com');

        // If this googlevideo.com URL was minted in a specific regional DO, stream via that same region
        if (isGoogleVideo) {
          const urlIp = target.searchParams.get('ip');
          const mappedRegion = urlIp ? egressIpToRegion.get(urlIp) : undefined;
          if (mappedRegion) {
            try {
              const stub = env.LOGIN_SESSIONS.get(env.LOGIN_SESSIONS.idFromName(`yt-egress-${mappedRegion}`), {
                locationHint: mappedRegion,
              });
              const r = await stub.proxyStreamRange(target.toString(), range, request.method);
              if (r.status === 200 || r.status === 206) return r;
            } catch {
              // Fall through to local stream
            }
          }
        }

        const headers = new Headers();
        if (range) headers.set('Range', range);
        headers.set('User-Agent', streamUserAgentForTarget(target));

        // Prefer raw TLS connect() for googlevideo.com so egress IP & headers match player resolution (no CF-* headers)
        if (isGoogleVideo) {
          const cleanHeaders: Record<string, string> = {
            'User-Agent': streamUserAgentForTarget(target),
          };
          if (range) cleanHeaders['Range'] = range;
          try {
            const cleanRes = await rawTlsStreamRequest({
              url: target.toString(),
              method: request.method,
              headers: cleanHeaders,
            });
            if (cleanRes.status === 200 || cleanRes.status === 206) return cleanRes;
          } catch {
            // Fall through to fetch
          }
        }

        let upstream = await fetch(target.toString(), {
          method: request.method,
          headers,
          redirect: 'follow',
        });

        // If a large range got 403 on a picky edge/client, retry locally with a 256 KiB chunk before hopping regions
        if (isGoogleVideo && upstream.status === 403) {
          const smallRange = normalizeStreamRange(target, rawRange, 256 * 1024);
          if (smallRange && smallRange !== range) {
            const retryHeaders = new Headers(headers);
            retryHeaders.set('Range', smallRange);
            const smaller = await fetch(target.toString(), {
              method: request.method,
              headers: retryHeaders,
              redirect: 'follow',
            });
            if (smaller.status === 200 || smaller.status === 206) {
              upstream = smaller;
            }
          }
        }

        // If local egress IP got 403 on an IP-bound googlevideo URL, retry via regional DOs
        if (isGoogleVideo && upstream.status === 403) {
          for (const region of EGRESS_REGIONS) {
            try {
              const stub = env.LOGIN_SESSIONS.get(env.LOGIN_SESSIONS.idFromName(`yt-egress-${region}`), {
                locationHint: region,
              });
              const r = await stub.proxyStreamRange(target.toString(), range, request.method);
              if (r.status === 200 || r.status === 206) {
                const urlIp = target.searchParams.get('ip');
                if (urlIp) egressIpToRegion.set(urlIp, region);
                return r;
              }
            } catch {
              // Try next region
            }
          }
        }

        const outHeaders = new Headers();
        for (const key of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'cache-control']) {
          const val = upstream.headers.get(key);
          if (val) outHeaders.set(key, val);
        }
        if (!outHeaders.has('accept-ranges') && (upstream.status === 200 || upstream.status === 206)) {
          outHeaders.set('accept-ranges', 'bytes');
        }
        if (isGoogleVideo && (upstream.status === 200 || upstream.status === 206)) {
          outHeaders.set('cache-control', 'private, max-age=300');
        }
        outHeaders.set('Access-Control-Allow-Origin', '*');
        outHeaders.set('Access-Control-Expose-Headers', 'content-length, content-range, accept-ranges, content-type');
        return new Response(request.method === 'HEAD' ? null : upstream.body, {
          status: upstream.status,
          headers: outHeaders,
        });
      }

      // Structured JSON proxy for MetroFuse host.http
      if (request.method === 'POST') {
        try {
          const payload = (await request.json()) as {
            url: string;
            method?: string;
            headers?: Record<string, string>;
            body?: string;
            bodyEncoding?: 'utf-8' | 'base64';
            responseType?: 'text' | 'utf-8' | 'base64';
            followRedirects?: boolean;
            maxBytes?: number;
          };
          const target = isAllowedTarget(payload.url);
          if (!target) return Response.json({ error: 'Invalid or disallowed target URL' }, { status: 400 });

          const method = (payload.method || 'GET').toUpperCase();
          if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
            return Response.json({ error: 'Unsupported HTTP method' }, { status: 405 });
          }

          const upstreamHeaders = new Headers();
          for (const [k, v] of Object.entries(payload.headers || {})) {
            if (typeof v === 'string') upstreamHeaders.set(k, v);
          }
          if (!upstreamHeaders.has('User-Agent')) {
            upstreamHeaders.set(
              'User-Agent',
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            );
          }

          const maxBytes = Math.min(Number(payload.maxBytes) || 2 * 1024 * 1024, 8 * 1024 * 1024);
          const wantBase64 = payload.responseType === 'base64';
          const isYoutubeApi =
            !wantBase64 &&
            payload.bodyEncoding !== 'base64' &&
            target.protocol === 'https:' &&
            ((/youtube\.com$|googleapis\.com$/i.test(target.hostname) &&
              (/\/youtubei\/v1\//.test(target.pathname) || /\/api\/jnn\/v1\//.test(target.pathname))) ||
              /^jnn-pa\.googleapis\.com$/i.test(target.hostname));

          let responseBodyText = '';
          let responseStatus = 502;
          let finalUrl = target.toString();
          let setCookies: string[] = [];
          const headersObj: Record<string, string> = {};

          if (isYoutubeApi) {
            const rawHeaderMap: Record<string, string> = {};
            upstreamHeaders.forEach((v, k) => {
              rawHeaderMap[k] = v;
            });
            const cleanRes = await fetchTextClean({
              url: target.toString(),
              method,
              headers: rawHeaderMap,
              body: method === 'GET' || method === 'HEAD' ? undefined : payload.body,
              maxBytes,
            });
            responseStatus = cleanRes.status;
            responseBodyText = cleanRes.body;
            setCookies = cleanRes.setCookies;
            Object.assign(headersObj, cleanRes.headers);
            headersObj['x-proxy-transport'] = cleanRes.transport;
          } else {
            const reqBody =
              method === 'GET' || method === 'HEAD' || payload.body === undefined
                ? undefined
                : payload.bodyEncoding === 'base64'
                  ? base64ToBytes(payload.body)
                  : payload.body;
            const upstream = await fetch(target.toString(), {
              method,
              headers: upstreamHeaders,
              body: reqBody,
              redirect: payload.followRedirects === false ? 'manual' : 'follow',
            });
            const buf = new Uint8Array(await upstream.arrayBuffer());
            const sliced = buf.byteLength > maxBytes ? buf.slice(0, maxBytes) : buf;
            responseBodyText = wantBase64 ? bytesToBase64(sliced) : new TextDecoder().decode(sliced);
            upstream.headers.forEach((v, k) => {
              headersObj[k] = v;
            });
            setCookies =
              typeof upstream.headers.getSetCookie === 'function'
                ? upstream.headers.getSetCookie()
                : upstream.headers.get('set-cookie')
                  ? [upstream.headers.get('set-cookie')!]
                  : [];
            finalUrl = upstream.url || target.toString();
            responseStatus = upstream.status;
          }

          // Auto-recover YouTube Music /youtubei/v1/search 403 datacenter rate-limit via SSR initialData
          if (
            method === 'POST' &&
            /\/youtubei\/v1\/search\b/.test(target.pathname) &&
            /youtube\.com$|googleapis\.com$/i.test(target.hostname) &&
            payload.body &&
            (responseStatus !== 200 || !responseBodyText.trim().startsWith('{'))
          ) {
            try {
              const reqJson = JSON.parse(payload.body) as { query?: string; context?: { client?: { hl?: string } } };
              if (typeof reqJson.query === 'string' && reqJson.query.trim()) {
                const recovered = await resolveYtmSearchHtmlFallback(
                  reqJson.query.trim(),
                  upstreamHeaders.get('Cookie'),
                  reqJson.context?.client?.hl || null,
                );
                if (recovered) {
                  responseBodyText = recovered;
                  responseStatus = 200;
                  headersObj['content-type'] = 'application/json; charset=utf-8';
                }
              }
            } catch {
              // Keep original response
            }
          }

          // Auto-recover guest YouTube Music /youtubei/v1/player LOGIN_REQUIRED / UNPLAYABLE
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
              if (!hasUsableDirectAudio(parsedRes)) {
                const reqJson = JSON.parse(payload.body) as {
                  videoId?: string;
                  context?: { client?: { hl?: string; gl?: string } };
                  serviceIntegrityDimensions?: { poToken?: string };
                };
                if (reqJson.videoId) {
                  const recovered = await resolveYtmAcrossRegions(
                    env,
                    reqJson.videoId,
                    reqJson.context?.client?.hl || 'en',
                    reqJson.context?.client?.gl || 'US',
                    reqJson.serviceIntegrityDimensions?.poToken,
                  );
                  if (recovered) {
                    responseBodyText = recovered;
                    responseStatus = 200;
                  }
                }
              }
            } catch {
              // Keep original response
            }
          }

          return Response.json({
            status: responseStatus,
            headers: headersObj,
            setCookies,
            finalUrl,
            bodyEncoding: wantBase64 ? 'base64' : 'utf-8',
            body: responseBodyText,
          });
        } catch (err) {
          console.error(JSON.stringify({ event: 'proxy_post_error', error: err instanceof Error ? err.message : String(err) }));
          return Response.json({ error: err instanceof Error ? err.message : 'Proxy request failed' }, { status: 502 });
        }
      }

      return new Response('Method Not Allowed', { status: 405 });
    }

    // 4. Static PWA Assets
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
