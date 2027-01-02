import { appleArtworkUrl } from './appleArtwork';
import { getProxyEndpoint } from './corsProxy';

const MAX_INPUT = 6 * 1024 * 1024;
const CORE = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm';
const hosts = new Map<string, { page: URL; expires: number }>();

async function fetchArtwork(url: URL, signal: AbortSignal, range?: string) {
  const response = await fetch(url, { signal, redirect: 'error', headers: range ? { Range: range } : undefined });
  if (!response.ok || (range && response.status !== 206)) throw new Error('Apple Music rendition unavailable');
  return response;
}

export function pickArtworkRendition(master: string, url: URL): URL {
  const lines = master.split(/\r?\n/).map((line) => line.trim());
  const variants = lines.flatMap((line, index) => {
    const resolution = /(?:[:,])RESOLUTION=(\d+)x(\d+)/.exec(line);
    const codecs = /CODECS="([^"]+)"/.exec(line)?.[1];
    const uri = lines[index + 1];
    return line.startsWith('#EXT-X-STREAM-INF:') && resolution && codecs?.startsWith('avc1.') &&
      !codecs.includes(',') && !/(?:[:,])AUDIO=/.test(line) && uri && !uri.startsWith('#')
      ? [{ uri, size: Math.max(Number(resolution[1]), Number(resolution[2])) }]
      : [];
  });
  variants.sort((a, b) => a.size - b.size);
  const best = variants.find((variant) => variant.size >= 320) ?? variants.at(-1);
  if (!best) throw new Error('No silent Apple Music artwork rendition');
  return appleArtworkUrl(best.uri, url.href);
}

interface ArtworkPart { url: URL; range?: string; size?: number }

export function readArtworkParts(playlist: string, url: URL): ArtworkPart[] {
  if (/#EXT-X-KEY:|#EXT-X-DISCONTINUITY/.test(playlist)) throw new Error('Unsupported artwork playlist');
  const map = /^#EXT-X-MAP:.*URI="([^"]+)"(.*)$/m.exec(playlist);
  if (!map) throw new Error('Invalid artwork playlist');
  const parts: ArtworkPart[] = [];
  let offset = 0;
  let lastUrl = '';
  function addPart(uri: string, range?: string) {
    const source = appleArtworkUrl(uri, url.href);
    const match = range && /^(\d+)(?:@(\d+))?$/.exec(range);
    if (range && !match) throw new Error('Invalid artwork byte range');
    let part: ArtworkPart = { url: source };
    if (match) {
      const size = Number(match[1]);
      const start = match[2] == null && lastUrl === source.href ? offset : Number(match[2] ?? 0);
      if (!Number.isSafeInteger(start + size) || size <= 0 || size > MAX_INPUT) throw new Error('Invalid artwork byte range');
      offset = start + size;
      part = { url: source, size, range: 'bytes=' + start + '-' + (offset - 1) };
    }
    lastUrl = source.href;
    parts.push(part);
  }
  addPart(map[1], /BYTERANGE="([^"]+)"/.exec(map[2])?.[1]);
  let seconds = 0;
  let segmentDuration = 0;
  let range: string | undefined;
  for (const raw of playlist.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('#EXTINF:')) segmentDuration = Number.parseFloat(line.slice(8));
    if (line.startsWith('#EXT-X-BYTERANGE:')) range = line.slice(17);
    if (!line || line.startsWith('#') || !segmentDuration) continue;
    addPart(line, range);
    seconds += segmentDuration;
    range = undefined;
    segmentDuration = 0;
    if (seconds >= 6 || parts.length === 5) break;
  }
  if (parts.length < 2) throw new Error('No artwork segments');
  return parts;
}

async function getVideo(url: URL, signal: AbortSignal) {
  const master = await (await fetchArtwork(url, signal)).text();
  const rendition = pickArtworkRendition(master, url);
  const playlist = await (await fetchArtwork(rendition, signal)).text();
  const parts = readArtworkParts(playlist, rendition);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (const part of parts) {
    if (part.size && size + part.size > MAX_INPUT) throw new Error('Artwork exceeds conversion limit');
    const response = await fetchArtwork(part.url, signal, part.range);
    const reader = response.body?.getReader();
    if (!reader) throw new Error('Artwork segment missing');
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_INPUT) throw new Error('Artwork exceeds conversion limit');
        chunks.push(value);
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
  }
  const data = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return data;
}

export function getTmpfilesDownload(page: URL, html: string): string {
  const preview = /<img\s+id="img_preview"\s+src="([^"]+)"/i.exec(html)?.[1];
  if (!preview) throw new Error('Temporary artwork preview is unavailable');
  const url = new URL(preview, page);
  if (url.origin !== 'https://tmpfiles.org' || !url.pathname.startsWith('/dl/') ||
      !url.pathname.endsWith(page.pathname)) throw new Error('Invalid temporary artwork download link');
  return url.href;
}

async function resolveTmpfilesDownload(page: URL, signal: AbortSignal) {
  // The share page publishes the current signed download URL for its inline GIF preview.
  const response = await fetch(getProxyEndpoint(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: page.href, followRedirects: true, maxBytes: 64 * 1024 }),
    signal,
  });
  if (!response.ok) throw new Error('Temporary artwork link lookup failed');
  const result = await response.json();
  if (result.status !== 200 || typeof result.body !== 'string') throw new Error('Temporary artwork link lookup failed');
  return getTmpfilesDownload(page, result.body);
}

export async function hostDiscordCover(coverUrl: string, signal: AbortSignal): Promise<string> {
  const saved = hosts.get(coverUrl);
  if (saved && saved.expires > Date.now()) return resolveTmpfilesDownload(saved.page, signal);
  const input = await getVideo(appleArtworkUrl(coverUrl), signal);
  const { FFmpeg } = await import('@ffmpeg/ffmpeg');
  signal.throwIfAborted();
  const ffmpeg = new FFmpeg();
  const terminate = () => ffmpeg.terminate();
  signal.addEventListener('abort', terminate, { once: true });
  let gif: Blob;
  try {
    await ffmpeg.load({ coreURL: CORE + '/ffmpeg-core.js', wasmURL: CORE + '/ffmpeg-core.wasm' });
    await ffmpeg.writeFile('cover.mp4', input);
    const status = await ffmpeg.exec([
      '-i', 'cover.mp4', '-an', '-t', '6', '-vf',
      'fps=10,scale=240:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=64[p];[b][p]paletteuse=dither=bayer',
      '-loop', '0', 'cover.gif',
    ], 20_000);
    if (status !== 0) throw new Error('FFmpeg artwork conversion failed');
    const data = await ffmpeg.readFile('cover.gif');
    if (typeof data === 'string' || data.byteLength > 2 * 1024 * 1024) throw new Error('GIF exceeds artwork limit');
    gif = new Blob([new Uint8Array(data)], { type: 'image/gif' });
  } finally {
    signal.removeEventListener('abort', terminate);
    terminate();
  }
  const form = new FormData();
  form.append('file', gif, 'cover.gif');
  form.append('expire', '3600');
  const response = await fetch('https://tmpfiles.org/api/v1/upload', { method: 'POST', body: form, signal });
  if (!response.ok) throw new Error('Temporary artwork upload failed');
  const result = await response.json();
  const page = new URL(result.data?.url);
  if (result.status !== 'success' || page.hostname !== 'tmpfiles.org' || !/^\/[A-Za-z0-9_-]+\/cover\.gif$/.test(page.pathname)) {
    throw new Error('Invalid temporary artwork link');
  }
  page.protocol = 'https:';
  page.port = '';
  page.username = '';
  page.password = '';
  page.search = '';
  page.hash = '';
  if (hosts.size >= 40) hosts.delete(hosts.keys().next().value!);
  hosts.set(coverUrl, { page, expires: Date.now() + 55 * 60_000 });
  return resolveTmpfilesDownload(page, signal);
}
