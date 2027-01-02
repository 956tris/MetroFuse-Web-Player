import type { Track } from '../types/models';

const CANVAS_RELAY_ORIGIN = 'https://canvas-relay.geekedapi.workers.dev';
const STORAGE_KEY = 'metrofuse-canvas-v1';
const HIT_TTL_MS = 50 * 60 * 1000;
const MISS_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 100;
const MAX_BLOB_BYTES = 12 * 1024 * 1024;
const MAX_LRU_BYTES = 6 * 1024 * 1024;

export interface ResolvedCanvasMedia {
  videoUrl: string;
  type: string;
  spotifyId?: string;
  source: 'spotify-relay' | 'plugin';
}

interface CacheRecord {
  value: ResolvedCanvasMedia | null;
  exp: number;
}

const lookupCache = new Map<string, CacheRecord>();
const inflightLookups = new Map<string, Promise<ResolvedCanvasMedia | null>>();
const blobCache = new Map<string, Blob>();
const inflightBlobs = new Map<string, { controller: AbortController; promise: Promise<Blob> }>();

export function clearCanvasBlobCache() {
  blobCache.clear();
  for (const entry of inflightBlobs.values()) {
    entry.controller.abort();
  }
  inflightBlobs.clear();
}

try {
  const raw = sessionStorage.getItem(STORAGE_KEY);
  if (raw) {
    for (const [k, entry] of JSON.parse(raw) as Array<[string, CacheRecord]>) {
      if (entry && entry.exp > Date.now()) lookupCache.set(k, entry);
    }
  }
} catch {
  // Ignore sessionStorage errors
}

function persistLookup(key: string, value: ResolvedCanvasMedia | null, ttlMs: number) {
  lookupCache.set(key, { value, exp: Date.now() + ttlMs });
  if (lookupCache.size > MAX_CACHE_ENTRIES) {
    const oldest = lookupCache.keys().next().value;
    if (oldest) lookupCache.delete(oldest);
  }
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify([...lookupCache]));
  } catch {
    // Ignore quota error
  }
}

function cleanText(raw?: string | null): string {
  return (raw || '')
    .toLowerCase()
    .replace(/\s*(?:\(|\[)(?:feat|ft|with|prod|remaster|official|video|audio|lyrics?|visualizer).*?(?:\)|\])/gi, ' ')
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function scoreCandidate(
  track: Track,
  cand: { title?: string; artists?: string[]; album?: string; duration?: number; explicit?: boolean },
): number {
  const tTitle = cleanText(track.title);
  const cTitle = cleanText(cand.title);
  const tArtist = cleanText(track.artist === 'Unknown Artist' ? '' : track.artist);
  const cArtist = cleanText((cand.artists || []).join(' '));
  const tAlbum = cleanText(track.album === 'Local Library' ? '' : track.album);
  const cAlbum = cleanText(cand.album);

  if (!tTitle || !cTitle) return -1;
  let score = 0;

  if (cTitle === tTitle) score += 60;
  else if (cTitle.includes(tTitle) || tTitle.includes(cTitle)) score += 35;
  else return -1;

  if (tArtist && cArtist) {
    const firstArtist = tArtist.split(' ')[0];
    if (cArtist === tArtist) score += 45;
    else if (cArtist.includes(tArtist) || tArtist.includes(cArtist)) score += 30;
    else if (firstArtist && cArtist.includes(firstArtist)) score += 15;
    else score -= 35;
  }

  if (tAlbum && cAlbum && (cAlbum === tAlbum || cAlbum.includes(tAlbum) || tAlbum.includes(cAlbum))) {
    score += 12;
  }

  const targetSec = track.durationMs > 0 ? Math.round(track.durationMs / 1000) : 0;
  if (targetSec > 0 && typeof cand.duration === 'number' && cand.duration > 0) {
    const diff = Math.abs(cand.duration - targetSec);
    if (diff <= 3) score += 20;
    else if (diff <= 8) score += 8;
    else if (diff > 20) score -= 25;
  }

  const trackExplicit = track.extras?.explicit === 'true';
  if (cand.explicit !== undefined && track.extras?.explicit !== undefined && trackExplicit === cand.explicit) {
    score += 4;
  }

  return score;
}

async function fetchRelayJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`${CANVAS_RELAY_ORIGIN}${path}`, {
    signal: signal ?? AbortSignal.timeout(9000),
  });
  if (!res.ok) throw new Error(`Canvas lookup HTTP ${res.status}`);
  return (await res.json()) as T;
}

/**
 * Exact Indiachrome V2 Spotify Canvas API client (`canvas-relay.geekedapi.workers.dev`).
 * Resolves a Spotify track ID (from extras/ISRC/search) and fetches the looping vertical Canvas video.
 */
export async function fetchSpotifyRelayCanvas(
  track: Track,
  signal?: AbortSignal,
): Promise<ResolvedCanvasMedia | null> {
  const artist = track.artist === 'Unknown Artist' ? '' : track.artist || '';
  const album = track.album === 'Local Library' ? '' : track.album || '';
  const cacheKey = JSON.stringify([track.id, track.title, artist, album, Math.round((track.durationMs || 0) / 1000), track.extras?.explicit]);

  const cached = lookupCache.get(cacheKey);
  if (cached && cached.exp > Date.now()) return cached.value;

  const existing = inflightLookups.get(cacheKey);
  if (existing) return existing;

  const task = (async (): Promise<ResolvedCanvasMedia | null> => {
    let spotifyId = String(
      track.extras?.spotify || track.extras?.spotifyId || track.extras?.['spotify.uri'] || '',
    ).replace(/^spotify:track:/i, '');

    if (!/^[a-zA-Z0-9]{22}$/.test(spotifyId)) {
      const q = [artist, track.title].filter(Boolean).join(' ').trim();
      if (!q) return null;
      const searchRes = await fetchRelayJson<{
        data?: Array<{
          id: string;
          title?: string;
          artists?: string[];
          album?: string;
          duration?: number;
          isrc?: string;
          explicit?: boolean;
        }>;
      }>(`/search?${new URLSearchParams({ q, n: '15' }).toString()}`, signal);

      const list = searchRes.data || [];
      const targetIsrc = String(track.extras?.isrc || '').toUpperCase();
      const isrcHit = targetIsrc ? list.find((item) => String(item.isrc || '').toUpperCase() === targetIsrc) : undefined;
      const ranked = list
        .map((item) => ({ item, score: scoreCandidate(track, item) }))
        .filter((x) => x.score >= 0)
        .sort((a, b) => b.score - a.score);

      spotifyId = (isrcHit || ranked[0]?.item)?.id || '';
      if (!spotifyId) {
        persistLookup(cacheKey, null, MISS_TTL_MS);
        return null;
      }
    }

    const canvasRes = await fetchRelayJson<{
      hasCanvas?: boolean;
      canvases?: Array<{ url: string; type: string }>;
    }>(`/canvas?id=${encodeURIComponent(spotifyId)}`, signal);

    const videoCanvas = canvasRes.canvases?.find((c) => /^VIDEO/i.test(c.type || ''));
    let result: ResolvedCanvasMedia | null = null;
    if (canvasRes.hasCanvas && videoCanvas?.url) {
      const parsed = new URL(videoCanvas.url);
      if (parsed.origin !== CANVAS_RELAY_ORIGIN || parsed.pathname !== '/media') {
        throw new Error('Invalid Canvas media URL');
      }
      result = {
        videoUrl: parsed.href,
        type: videoCanvas.type,
        spotifyId,
        source: 'spotify-relay',
      };
    }

    persistLookup(cacheKey, result, result ? HIT_TTL_MS : MISS_TTL_MS);
    return result;
  })().finally(() => {
    inflightLookups.delete(cacheKey);
  });

  inflightLookups.set(cacheKey, task);
  return task;
}

/**
 * Downloads and LRU-caches a looping Canvas MP4 video blob so transitions and replays are instant.
 */
export async function downloadCanvasBlob(url: string, signal?: AbortSignal): Promise<Blob> {
  const cached = blobCache.get(url);
  if (cached) {
    blobCache.delete(url);
    blobCache.set(url, cached);
    return cached;
  }

  const inflight = inflightBlobs.get(url);
  if (inflight && !inflight.controller.signal.aborted) {
    return inflight.promise;
  }

  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();

  const timer = window.setTimeout(abort, 20_000);
  const entry = {
    controller,
    promise: (async () => {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok || !res.headers.get('content-type')?.startsWith('video/')) {
        throw new Error(`Canvas download failed (${res.status})`);
      }
      const len = Number(res.headers.get('content-length'));
      if (Number.isFinite(len) && len > MAX_BLOB_BYTES) {
        await res.body?.cancel();
        throw new Error('Canvas too large');
      }
      const blob = await res.blob();
      if (!blob.size || blob.size > MAX_BLOB_BYTES) {
        throw new Error('Invalid Canvas size');
      }
      if (blob.size <= MAX_LRU_BYTES) {
        blobCache.set(url, blob);
        let total = [...blobCache.values()].reduce((acc, b) => acc + b.size, 0);
        while (blobCache.size > 2 || total > MAX_LRU_BYTES) {
          const oldest = blobCache.keys().next().value;
          if (!oldest) break;
          total -= blobCache.get(oldest)?.size || 0;
          blobCache.delete(oldest);
        }
      }
      return blob;
    })().finally(() => {
      window.clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (inflightBlobs.get(url) === entry) inflightBlobs.delete(url);
    }),
  };

  inflightBlobs.set(url, entry);
  return entry.promise;
}
