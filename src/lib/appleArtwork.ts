import type { Track } from '../types/models';
import { getProxyEndpoint } from './corsProxy';

interface AppleCatalogEntry {
  artistId?: number;
  trackTimeMillis?: number;
  trackName?: string;
  artistName?: string;
  collectionName?: string;
  collectionViewUrl?: string;
  artworkUrl100?: string;
}

export interface AppleAlbumArtwork {
  motionUrl: string | null;
  imageUrl?: string;
}

const cache = new Map<string, { artwork: AppleAlbumArtwork | null; expires: number }>();
const catalogRequests = new Map<string, { result: Promise<AppleCatalogEntry[]>; expires: number }>();
const albumRequests = new Map<string, { result: Promise<string | null>; expires: number }>();
let catalogRetryAt = 0;

function normalize(value = '') {
  return value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function splitArtistCredits(value: string) {
  return value.replace(/\s+-\s+Topic$/i, '')
    .split(/\s*(?:,|\s&\s|\s+feat(?:uring)?\.?\s+|\s+ft\.?\s+)\s*/i)
    .map((credit) => credit.replace(/[()[\]]/g, '').trim())
    .filter(Boolean);
}

function sameCredits(target: string[], actual: string[]) {
  return target.length === actual.length && target.every((credit) => actual.includes(credit));
}

function cachedRequest<T>(
  requests: Map<string, { result: Promise<T>; expires: number }>,
  url: string,
  ttl: number,
  fetchResult: () => Promise<T>,
) {
  const saved = requests.get(url);
  if (saved && saved.expires > Date.now()) return saved.result;
  if (requests.size >= 64) requests.delete(requests.keys().next().value!);
  const result = fetchResult().catch((error) => {
    if (requests.get(url)?.result === result) requests.delete(url);
    throw error;
  });
  requests.set(url, { result, expires: Date.now() + ttl });
  return result;
}

async function readCatalog(endpoint: 'search' | 'lookup', params: Record<string, string>, country: string | undefined, signal: AbortSignal) {
  signal.throwIfAborted();
  const query = new URLSearchParams(params);
  if (country) query.set('country', country);
  const url = 'https://itunes.apple.com/' + endpoint + '?' + query;
  const entries = await cachedRequest(catalogRequests, url, 10 * 60_000, async () => {
    if (catalogRetryAt > Date.now()) throw new Error('Apple catalog is rate limited');
    const response = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(6500) });
    if (response.status === 429) {
      const retryAfter = response.headers.get('Retry-After');
      const seconds = Number(retryAfter);
      const delay = seconds > 0 ? seconds * 1000 : Date.parse(retryAfter ?? '') - Date.now();
      catalogRetryAt = Date.now() + (delay > 0 ? delay : 60_000);
    }
    if (!response.ok) throw new Error('Apple catalog lookup failed');
    const data = await response.json() as { results?: AppleCatalogEntry[] };
    return data.results ?? [];
  });
  signal.throwIfAborted();
  return entries;
}

function splitTitleCredits(value = '') {
  const featured = /\s*[([]\s*(?:feat(?:uring)?|ft)\.?\s+([^)[\]]+)[)\]]\s*$/i.exec(value);
  return {
    title: (featured ? value.slice(0, featured.index) : value).trim(),
    credits: featured ? splitArtistCredits(featured[1]).map(normalize) : [],
  };
}

export function appleArtworkUrl(value: string, base?: string): URL {
  const url = new URL(value, base);
  if (url.protocol !== 'https:' || url.port || url.username || url.password ||
      !/^(?:mvod|s[0-9]+-vod|vod|play)\.itunes\.apple\.com$/.test(url.hostname)) {
    throw new Error('Invalid Apple Music artwork URL');
  }
  return url;
}

export function readAppleCover(html: string): string | null {
  const square = /"motionDetailSquare"\s*:\s*\{.{0,5000}?"video"\s*:\s*("(?:\\.|[^"\\])*")/s.exec(html)?.[1];
  const cover = /<amp-ambient-video\b[^>]*class="[^"]*\beditorial-video--cover\b[^"]*"[^>]*\bsrc="([^"]+)"/i.exec(html)?.[1];
  const tall = /"motionDetailTall"\s*:\s*\{.{0,5000}?"video"\s*:\s*("(?:\\.|[^"\\])*")/s.exec(html)?.[1];
  for (const value of [square, cover, tall]) {
    if (!value) continue;
    try {
      const url = appleArtworkUrl(value.startsWith('"') ? JSON.parse(value) : value.replace(/&amp;/g, '&'));
      if (url.pathname.endsWith('.m3u8')) return url.href;
    } catch {
      continue;
    }
  }
  return null;
}

async function readAlbumMotion(url: string): Promise<string | null> {
  const response = await fetch(getProxyEndpoint(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url, followRedirects: true, maxBytes: 4 * 1024 * 1024 }),
    signal: AbortSignal.timeout(6500),
  });
  if (!response.ok) throw new Error('Apple Music artwork lookup failed');
  const result = await response.json();
  if (result.status === 404) return null;
  if (result.status !== 200 || typeof result.body !== 'string') throw new Error('Apple Music artwork lookup failed');
  return readAppleCover(result.body);
}

export async function resolveAppleCover(track: Track, signal: AbortSignal): Promise<AppleAlbumArtwork | null> {
  const album = (track.album === 'Local Library' ? '' : track.album)
    .replace(/\s*(?:[-–—]|\(|\[)\s*(?:explicit|clean(?:ed)?)\s*[)\]]?$/i, '').trim();
  const artists = splitArtistCredits(track.artist);
  const credits = artists.map(normalize);
  const leadArtist = artists[0];
  const title = track.title.replace(/\s*(?:\(|\[)(?:official (?:music )?video|official audio|lyrics?)(?:\)|\])$/i, '').trim();
  if (!leadArtist || !credits.length || !normalize(title)) return null;
  const locale = new Intl.Locale(navigator.language).maximize();
  const country = locale.region?.toLowerCase();
  const target = splitTitleCredits(title);
  const trackCredits = [...new Set([...credits, ...target.credits])];
  const key = JSON.stringify([country, normalize(album), normalize(target.title), trackCredits]);
  const albumKey = album ? JSON.stringify([country, normalize(album), credits[0]]) : key;
  const saved = cache.get(albumKey) ?? cache.get(key);
  if (saved && Date.now() < saved.expires) return saved.artwork;

  const candidates = new Map<string, {
    imageUrl?: string;
    score: number;
    artistId?: number;
    albumName?: string;
  }>();
  const targetAlbum = normalize(album);
  function collect(entries: AppleCatalogEntry[], editionOf?: string) {
    for (const song of entries) {
      const trackName = splitTitleCredits(song.trackName);
      const artistName = song.artistName ?? '';
      const songCredits = [...new Set([...splitArtistCredits(artistName).map(normalize), ...trackName.credits])];
      const sameLead = songCredits[0] === credits[0];
      const matchingAlbum = Boolean(targetAlbum) && normalize(song.collectionName) === targetAlbum && sameLead;
      if (editionOf && (normalize(song.collectionName) !== editionOf || !sameLead)) continue;
      const durationMatches = !track.durationMs || !song.trackTimeMillis ||
        Math.abs(track.durationMs - song.trackTimeMillis) < 8000;
      // Some providers list featured artists only in the title or omit them on the lead artist's track.
      const matchingCredits = sameCredits(trackCredits, songCredits) ||
        (sameLead && (trackCredits.length === 1 || songCredits.length === 1));
      const matchingTrack = normalize(trackName.title) === normalize(target.title) && durationMatches && matchingCredits;
      if (!editionOf && !matchingAlbum && !matchingTrack) continue;
      if (!song.collectionViewUrl) continue;
      const url = new URL(song.collectionViewUrl);
      const match = /^\/([a-z]{2})\/album\/(?:[^/]+\/)?(\d+)$/i.exec(url.pathname);
      if (url.origin !== 'https://music.apple.com' || !match) continue;
      const imageUrl = song.artworkUrl100 && /^https:\/\/is\d+-ssl\.mzstatic\.com\//.test(song.artworkUrl100)
        ? song.artworkUrl100.replace(/\/\d+x\d+bb\./i, '/600x600bb.')
        : undefined;
      const candidate = url.origin + '/' + match[1] + '/album/' + match[2];
      const score = Number(matchingAlbum) * 2 + Number(matchingTrack);
      if ((candidates.get(candidate)?.score ?? -1) < score) {
        candidates.set(candidate, { imageUrl, score, artistId: song.artistId, albumName: song.collectionName });
      }
    }
  }

  if (targetAlbum) {
    collect(await readCatalog('search', { term: album + ' ' + leadArtist, entity: 'album', limit: '15' }, country, signal));
  }
  if (!candidates.size) {
    collect(await readCatalog('search', { term: target.title + ' ' + leadArtist, entity: 'song', limit: '25' }, country, signal));
  }
  if (!candidates.size) {
    // Apple's search index can miss tracks that are already in the artist's catalog.
    const artists = await readCatalog('search', { term: leadArtist, entity: 'musicArtist', limit: '12' }, country, signal);
    const artist = artists.find((entry) => normalize(entry.artistName) === credits[0] && Number.isSafeInteger(entry.artistId));
    if (artist) collect(await readCatalog('lookup', {
      id: String(artist.artistId), entity: targetAlbum ? 'album' : 'song', limit: targetAlbum ? '32' : '200',
    }, country, signal));
  }
  const resolved: { artwork: AppleAlbumArtwork | null; matchedAlbum: boolean } = { artwork: null, matchedAlbum: false };
  let ranked = [...candidates].sort(([, a], [, b]) => b.score - a.score);
  const checked = new Set<string>();

  async function findMotion() {
    for (const [candidate, { imageUrl, score }] of ranked) {
      if (checked.has(candidate)) continue;
      if (checked.size >= 3) return;
      signal.throwIfAborted();
      checked.add(candidate);
      const motionUrl = await cachedRequest(albumRequests, candidate, 30 * 60_000, () => readAlbumMotion(candidate));
      signal.throwIfAborted();
      if (!resolved.artwork || motionUrl) resolved.artwork = { motionUrl, imageUrl };
      if (motionUrl) {
        resolved.matchedAlbum = score >= 2;
        return;
      }
    }
  }

  await findMotion();
  const primary = ranked[0]?.[1];
  if (resolved.artwork && !resolved.artwork.motionUrl && checked.size < 3 && primary?.artistId && primary.albumName) {
    // Search may surface only the clean edition. Discover other editions from the matched artist's albums.
    const entries = await readCatalog('lookup', { id: String(primary.artistId), entity: 'album', limit: '32' }, country, signal);
    collect(entries, normalize(primary.albumName));
    ranked = [...candidates].sort(([, a], [, b]) => b.score - a.score);
    await findMotion();
  }
  if (cache.size >= 100) cache.delete(cache.keys().next().value!);
  const { artwork, matchedAlbum } = resolved;
  cache.set(matchedAlbum || (artwork && (primary?.score ?? 0) >= 2) ? albumKey : key,
    { artwork, expires: Date.now() + (artwork?.motionUrl ? 3_600_000 : 120_000) });
  return artwork;
}
