// Session cache of remote hostnames that actually failed direct CORS/media fetch and need /api/proxy.
const corsProxyHosts = new Set<string>();
const CUSTOM_PROXY_STORAGE_KEY = 'metrofuse_custom_proxy_url';

function normalizeProxyBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocal)) {
      return '';
    }
    let cleaned = `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
    cleaned = cleaned.replace(/\/api\/proxy$/i, '').replace(/\/+$/, '');
    return cleaned;
  } catch {
    return '';
  }
}

export function getCustomProxyBaseUrl(): string {
  try {
    if (typeof localStorage === 'undefined') return '';
    return normalizeProxyBaseUrl(localStorage.getItem(CUSTOM_PROXY_STORAGE_KEY) || '');
  } catch {
    return '';
  }
}

export function setCustomProxyBaseUrl(rawUrl: string): string {
  const normalized = normalizeProxyBaseUrl(rawUrl);
  try {
    if (typeof localStorage !== 'undefined') {
      if (normalized) {
        localStorage.setItem(CUSTOM_PROXY_STORAGE_KEY, normalized);
      } else {
        localStorage.removeItem(CUSTOM_PROXY_STORAGE_KEY);
      }
    }
  } catch {
    // Ignore storage errors (private mode / quota).
  }
  return normalized;
}

export function getProxyEndpoint(): string {
  const base = getCustomProxyBaseUrl();
  return base ? `${base}/api/proxy` : '/api/proxy';
}

export function buildProxyUrl(targetUrl: string): string {
  return `${getProxyEndpoint()}?url=${encodeURIComponent(targetUrl)}`;
}

function isNeverProxyUrl(url: string): boolean {
  if (!url || /^blob:|^data:/i.test(url)) return true;
  try {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://localhost';
    const parsed = new URL(url, origin);
    if (typeof window !== 'undefined' && parsed.origin === window.location.origin) return true;
    const customBase = getCustomProxyBaseUrl();
    if (customBase && parsed.origin === new URL(customBase).origin) return true;
    const host = parsed.hostname.toLowerCase();
    return host.endsWith('.workers.dev') || host.endsWith('.pages.dev');
  } catch {
    return true;
  }
}

export function hostNeedsProxy(url: string): boolean {
  if (isNeverProxyUrl(url)) return false;
  try {
    return corsProxyHosts.has(new URL(url).hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function markHostNeedsProxy(url: string): boolean {
  if (isNeverProxyUrl(url)) return false;
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (!host || corsProxyHosts.has(host)) return false;
    corsProxyHosts.add(host);
    return true;
  } catch {
    return false;
  }
}
