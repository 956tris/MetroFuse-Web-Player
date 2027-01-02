import type { MarketplacePlugin, MarketplaceRegistry } from '../types/models';
import { buildProxyUrl, getProxyEndpoint } from './corsProxy';

export const DEFAULT_MARKETPLACE_CHANNELS = [
  {
    id: 'javascript',
    label: 'JavaScript (.mfp) Preferred',
    url: 'https://raw.githubusercontent.com/956tris/MetroFuse-Marketplace/main/javascript.json',
  },
  {
    id: 'stable',
    label: 'Stable Releases',
    url: 'https://raw.githubusercontent.com/956tris/MetroFuse-Marketplace/main/stable.json',
  },
  {
    id: 'all',
    label: 'All Releases',
    url: 'https://raw.githubusercontent.com/956tris/MetroFuse-Marketplace/main/registry.json',
  },
] as const;

export async function fetchMarketplaceRegistry(url: string): Promise<MarketplaceRegistry> {
  // Try direct fetch first (raw.githubusercontent.com supports CORS), then fall back to /api/proxy
  try {
    const res = await fetch(url, { cache: 'no-store' });
    if (res.ok) {
      const data = (await res.json()) as MarketplaceRegistry;
      if (Array.isArray(data?.plugins)) return data;
    }
  } catch {
    // Fall through to proxy
  }

  const proxyRes = await fetch(getProxyEndpoint(), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url, method: 'GET', timeoutMs: 12000 }),
  });
  if (!proxyRes.ok) {
    throw new Error(`Marketplace fetch failed (${proxyRes.status})`);
  }
  const envelope = (await proxyRes.json()) as { status: number; body: string };
  if (envelope.status < 200 || envelope.status >= 300) {
    throw new Error(`Registry HTTP ${envelope.status}`);
  }
  const parsed = JSON.parse(envelope.body) as MarketplaceRegistry;
  if (!Array.isArray(parsed?.plugins)) {
    throw new Error('Invalid MetroFuse Marketplace registry format');
  }
  return parsed;
}

export async function downloadMarketplaceMfp(plugin: MarketplacePlugin): Promise<ArrayBuffer> {
  const universal = plugin.downloads.universal;
  if (!universal?.url) {
    throw new Error(`${plugin.name} only publishes native Android/Desktop packages (.apk/.jar) and has no universal .mfp build.`);
  }
  // GitHub release downloads redirect to AWS S3 without CORS headers, so use /api/proxy?url=...
  const res = await fetch(buildProxyUrl(universal.url));
  if (!res.ok) {
    throw new Error(`Failed to download ${universal.fileName || plugin.name} (${res.status})`);
  }
  return res.arrayBuffer();
}
