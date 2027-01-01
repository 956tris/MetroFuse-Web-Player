import type { Track } from '../types/models';

interface AppleSong {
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
  const artist = track.artist.replace(/\s+-\s+Topic$/i, '').trim();
  const title = track.title.replace(/\s*(?:\(|\[)(?:official (?:music )?video|official audio|lyrics?)(?:\)|\])$/i, '').trim();
  const explicit = track.extras?.explicit;
  if (!normalize(artist) || !normalize(title)) return null;
  const locale = new Intl.Locale(navigator.language).maximize();
  const country = locale.region?.toLowerCase();
  const key = JSON.stringify([country, album, title, artist, explicit]);
  const albumKey = album ? JSON.stringify([country, album, artist, explicit]) : key;
  const saved = cache.get(albumKey) ?? cache.get(key);
  if (saved && Date.now() < saved.expires) return saved.artwork;

  const candidates = new Map<string, string | undefined>();
  const terms = album && normalize(album) !== normalize(title) ? [album, title] : [title];
  for (const term of terms) {
    const params = new URLSearchParams({ term: term + ' ' + artist, entity: 'song', limit: '40' });
    if (country) params.set('country', country);
    const search = await readPublicText(new URL('https://itunes.apple.com/search?' + params), signal);
    const { results = [] } = JSON.parse(search) as { results?: AppleSong[] };
    for (const song of results) {
      if (normalize(song.artistName) !== normalize(artist)) continue;
      if (album ? normalize(song.collectionName) !== normalize(album) : normalize(song.trackName) !== normalize(title)) continue;
      if (explicit != null && song.collectionExplicitness &&
          (song.collectionExplicitness === 'explicit') !== (explicit === 'true')) continue;
      if (!song.collectionViewUrl) continue;
      const url = new URL(song.collectionViewUrl);
      const match = /^\/([a-z]{2})\/album\/(?:[^/]+\/)?(\d+)$/i.exec(url.pathname);
      if (url.origin !== 'https://music.apple.com' || !match) continue;
      const image = song.artworkUrl100 && /^https:\/\/is\d+-ssl\.mzstatic\.com\//.test(song.artworkUrl100)
        ? song.artworkUrl100.replace(/\/\d+x\d+bb\./i, '/600x600bb.')
        : undefined;
      candidates.set(url.origin + '/' + match[1] + '/album/' + match[2], image);
      if (candidates.size === 3) break;
    }
    if (candidates.size) break;
  }
  let artwork: AppleAlbumArtwork | null = null;
  for (const [candidate, imageUrl] of candidates) {
    const motionUrl = readAppleCover(await readPublicText(new URL(candidate), signal));
    if (!artwork || motionUrl) artwork = { motionUrl, imageUrl };
    if (motionUrl) break;
  }
  if (cache.size >= 100) cache.delete(cache.keys().next().value!);
  cache.set(artwork?.motionUrl ? albumKey : key, { artwork, expires: Date.now() + (artwork?.motionUrl ? 3_600_000 : 120_000) });
  return artwork;
}
