// Session cache of remote hostnames that actually failed direct CORS/media fetch and need /api/proxy.
const corsProxyHosts = new Set<string>();

function isNeverProxyUrl(url: string): boolean {
  if (!url || /^blob:|^data:/i.test(url)) return true;
  try {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://localhost';
    const parsed = new URL(url, origin);
    if (typeof window !== 'undefined' && parsed.origin === window.location.origin) return true;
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
