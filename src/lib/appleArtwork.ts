import type { Track } from '../types/models';

interface AppleCatalogEntry {
  artistId?: number;
  trackTimeMillis?: number;
  trackName?: string;
  artistName?: string;
  collectionName?: string;
  collectionViewUrl?: string;
  collectionExplicitness?: string;
  artworkUrl100?: string;
}

export interface AppleAlbumArtwork {
  motionUrl: string | null;
  imageUrl?: string;
}

const cache = new Map<string, { artwork: AppleAlbumArtwork | null; expires: number }>();

function normalize(value = '') {
  return value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function splitArtistCredits(value: string) {
  return value.replace(/\s+-\s+Topic$/i, '')
    .split(/\s*(?:,|\s&\s|\s+feat(?:uring)?\.?\s+|\s+ft\.?\s+)\s*/i)
    .map((credit) => credit.replace(/[()[\]]/g, '').trim())
    .filter(Boolean);
}

function sameCredits(target: string[], artistName = '') {
  const actual = splitArtistCredits(artistName).map(normalize);
  return target.length === actual.length && target.every((credit) => actual.includes(credit));
}

async function readCatalog(endpoint: 'search' | 'lookup', params: Record<string, string>, country: string | undefined, signal: AbortSignal) {
  const query = new URLSearchParams(params);
  if (country) query.set('country', country);
  const response = await readPublicText(new URL('https://itunes.apple.com/' + endpoint + '?' + query), signal);
  const data = JSON.parse(response) as { results?: AppleCatalogEntry[] };
  return data.results ?? [];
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
  // The album page exposes square and tall artwork. Use the square album rendition.
  const value = /"motionDetailSquare"\s*:\s*\{.{0,5000}?"video"\s*:\s*("(?:\\.|[^"\\])*")/s.exec(html)?.[1]
    ?? /<amp-ambient-video\b[^>]*class="[^"]*\beditorial-video--cover\b[^"]*"[^>]*\bsrc="([^"]+)"/i.exec(html)?.[1];
  if (!value) return null;
  try {
    const url = appleArtworkUrl(value.startsWith('"') ? JSON.parse(value) : value.replace(/&amp;/g, '&'));
    return url.pathname.endsWith('.m3u8') ? url.href : null;
  } catch {
    return null;
  }
}

async function readPublicText(url: URL, signal: AbortSignal): Promise<string> {
  const response = await fetch('/api/proxy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: url.href, followRedirects: true, maxBytes: 4 * 1024 * 1024 }),
    signal,
  });
  if (!response.ok) throw new Error('Apple Music artwork lookup failed');
  const result = await response.json();
  if (result.status !== 200 || typeof result.body !== 'string') throw new Error('Apple Music artwork lookup failed');
  return result.body;
}

export async function resolveAppleCover(track: Track, signal: AbortSignal): Promise<AppleAlbumArtwork | null> {
  const album = (track.album === 'Local Library' ? '' : track.album)
    .replace(/\s*(?:[-–—]|\(|\[)\s*(?:explicit|clean(?:ed)?)\s*[)\]]?$/i, '').trim();
  const artists = splitArtistCredits(track.artist);
  const credits = artists.map(normalize);
  const leadArtist = artists[0];
  const title = track.title.replace(/\s*(?:\(|\[)(?:official (?:music )?video|official audio|lyrics?)(?:\)|\])$/i, '').trim();
  const explicit = track.extras?.explicit;
  if (!leadArtist || !credits.length || !normalize(title)) return null;
  const locale = new Intl.Locale(navigator.language).maximize();
  const country = locale.region?.toLowerCase();
  const key = JSON.stringify([country, album, title, credits, explicit]);
  const albumKey = album ? JSON.stringify([country, album, credits, explicit]) : key;
  const saved = cache.get(albumKey) ?? cache.get(key);
  if (saved && Date.now() < saved.expires) return saved.artwork;

  const candidates = new Map<string, { imageUrl?: string; score: number }>();
  const targetTitle = normalize(title);
  const targetAlbum = normalize(album);
  const albumMatches = (song: AppleCatalogEntry) => Boolean(targetAlbum) && normalize(song.collectionName) === targetAlbum;
  function collect(entries: AppleCatalogEntry[]) {
    for (const song of entries) {
      const matchingTrack = normalize(song.trackName) === targetTitle;
      const matchingAlbum = albumMatches(song);
      const durationMatches = !track.durationMs || !song.trackTimeMillis ||
        Math.abs(track.durationMs - song.trackTimeMillis) < 8000;
      if (!sameCredits(credits, song.artistName) || (!matchingAlbum && !(matchingTrack && durationMatches))) continue;
      if (explicit != null && song.collectionExplicitness &&
          (song.collectionExplicitness === 'explicit') !== (explicit === 'true')) continue;
      if (!song.collectionViewUrl) continue;
      const url = new URL(song.collectionViewUrl);
      const match = /^\/([a-z]{2})\/album\/(?:[^/]+\/)?(\d+)$/i.exec(url.pathname);
      if (url.origin !== 'https://music.apple.com' || !match) continue;
      const imageUrl = song.artworkUrl100 && /^https:\/\/is\d+-ssl\.mzstatic\.com\//.test(song.artworkUrl100)
        ? song.artworkUrl100.replace(/\/\d+x\d+bb\./i, '/600x600bb.')
        : undefined;
      const candidate = url.origin + '/' + match[1] + '/album/' + match[2];
      const score = Number(matchingAlbum) * 2 + Number(matchingTrack);
      if ((candidates.get(candidate)?.score ?? 0) < score) candidates.set(candidate, { imageUrl, score });
    }
  }

  const terms = album && targetAlbum !== targetTitle ? [album, title] : [title];
  for (const term of terms) {
    collect(await readCatalog('search', { term: term + ' ' + leadArtist, entity: 'song', limit: '40' }, country, signal));
    if (candidates.size) break;
  }
  if (!candidates.size) {
    // Apple's search index can miss tracks that are already in the artist's catalog.
    const catalogArtists = await readCatalog('search', { term: leadArtist, entity: 'musicArtist', limit: '12' }, country, signal);
    const ids = [...new Set(catalogArtists.filter((artist) => normalize(artist.artistName) === credits[0])
      .map((artist) => artist.artistId).filter((id) => Number.isSafeInteger(id)))].slice(0, 3);
    for (const id of ids) {
      collect(await readCatalog('lookup', { id: String(id), entity: 'song', limit: '200' }, country, signal));
      if (candidates.size) break;
    }
  }
  let artwork: AppleAlbumArtwork | null = null;
  let matchedAlbum = false;
  const ranked = [...candidates].sort(([, a], [, b]) => b.score - a.score).slice(0, 3);
  for (const [candidate, { imageUrl, score }] of ranked) {
    const motionUrl = readAppleCover(await readPublicText(new URL(candidate), signal));
    if (!artwork || motionUrl) artwork = { motionUrl, imageUrl };
    if (motionUrl) {
      matchedAlbum = score >= 2;
      break;
    }
  }
  if (cache.size >= 100) cache.delete(cache.keys().next().value!);
  cache.set(matchedAlbum ? albumKey : key, { artwork, expires: Date.now() + (artwork?.motionUrl ? 3_600_000 : 120_000) });
  return artwork;
}
