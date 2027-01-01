import type { AudioFormatInfo } from '../types/models';

export interface ParsedAudioMetadata {
  title: string;
  artist: string;
  album: string;
  durationMs: number;
  artworkDataUrl?: string;
  embeddedLyrics?: string;
  format: AudioFormatInfo;
}

function readUint16BE(view: DataView, offset: number): number {
  return offset + 2 <= view.byteLength ? view.getUint16(offset, false) : 0;
}

function readUint24BE(view: DataView, offset: number): number {
  if (offset + 3 > view.byteLength) return 0;
  return (view.getUint8(offset) << 16) | (view.getUint8(offset + 1) << 8) | view.getUint8(offset + 2);
}

function readUint32BE(view: DataView, offset: number): number {
  return offset + 4 <= view.byteLength ? view.getUint32(offset, false) : 0;
}

function readUint32LE(view: DataView, offset: number): number {
  return offset + 4 <= view.byteLength ? view.getUint32(offset, true) : 0;
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  const slice = bytes.subarray(offset, Math.min(bytes.length, offset + length));
  let out = '';
  for (let i = 0; i < slice.length; i++) out += String.fromCharCode(slice[i]);
  return out;
}

function bytesToBase64DataUrl(bytes: Uint8Array, mime: string): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return `data:${mime || 'image/jpeg'};base64,${btoa(binary)}`;
}

function decodeId3Text(bytes: Uint8Array, encoding: number): string {
  if (bytes.length === 0) return '';
  try {
    if (encoding === 0) {
      return new TextDecoder('iso-8859-1').decode(bytes).replace(/\0+$/, '').trim();
    }
    if (encoding === 1) {
      const hasBomLE = bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe;
      const hasBomBE = bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff;
      const label = hasBomBE ? 'utf-16be' : 'utf-16le';
      const start = hasBomLE || hasBomBE ? 2 : 0;
      return new TextDecoder(label).decode(bytes.subarray(start)).replace(/\0+$/, '').trim();
    }
    if (encoding === 2) {
      return new TextDecoder('utf-16be').decode(bytes).replace(/\0+$/, '').trim();
    }
    return new TextDecoder('utf-8').decode(bytes).replace(/\0+$/, '').trim();
  } catch {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes).replace(/\0+$/, '').trim();
  }
}

/**
 * Normalizes codec/MIME/FourCC strings across all MetroFuse plugins & local files
 * into exact human-readable codec names (e.g. mp4a.40.29 -> HE-AACv2, ec-3 -> E-AC-3).
 */
export function detectExactCodec(codecRaw?: string | null, mimeType?: string | null, locator?: string | null): string {
  const combined = [codecRaw, mimeType].filter(Boolean).join(' ').toLowerCase();
  if (/flac/.test(combined)) return 'FLAC';
  if (/alac/.test(combined)) return 'ALAC';
  if (/ec-?3|eac3/.test(combined)) return 'E-AC-3';
  if (/(?:^|[^a-z-])ac-?3\b/.test(combined)) return 'AC-3';
  if (/opus/.test(combined)) return 'OPUS';
  if (/vorbis/.test(combined)) return 'VORBIS';
  if (/mp4a\.40\.29|he-?aac\s*v?2|aac-?hev2/.test(combined)) return 'HE-AACv2';
  if (/mp4a\.40\.5|he-?aac|aac-?he|sbr/.test(combined)) return 'HE-AAC';
  if (/mp4a\.40\.2\b|aac-?lc/.test(combined)) return 'AAC-LC';
  if (/mp4a\.40\.\d+|aac|audio\/mp4|audio\/x-m4a/.test(combined)) return 'AAC';
  if (/mp4a\.6[9b]|audio\/mpeg|\bmp3\b/.test(combined)) return 'MP3';
  if (/audio\/ogg|\bogg\b/.test(combined)) return 'OGG';
  if (/\bpcm\b|lpcm|audio\/(?:x-)?wav|\bwav\b/.test(combined)) return 'PCM';
  if (/\bwma\b/.test(combined)) return 'WMA';
  if (locator) {
    const clean = locator.split('?')[0].toLowerCase();
    if (clean.endsWith('.flac')) return 'FLAC';
    if (clean.endsWith('.opus')) return 'OPUS';
    if (clean.endsWith('.mp3')) return 'MP3';
    if (clean.endsWith('.ogg') || clean.endsWith('.oga')) return 'VORBIS';
    if (clean.endsWith('.m4a')) return 'AAC';
    if (clean.endsWith('.wav')) return 'PCM';
  }
  const fallback = String(codecRaw || mimeType?.split('/')[1]?.split(';')[0] || 'AUDIO')
    .trim()
    .toUpperCase();
  return fallback || 'AUDIO';
}

export function formatBadgeLabel(info: Omit<AudioFormatInfo, 'badgeLabel'>): string {
  const parts: string[] = [info.codec.toUpperCase()];
  if (info.bitDepth && info.bitDepth > 0) {
    parts.push(`${info.bitDepth}-bit`);
  }
  if (info.sampleRateHz && info.sampleRateHz > 0) {
    const khz = info.sampleRateHz / 1000;
    parts.push(`${Number.isInteger(khz) ? khz : khz.toFixed(1)} kHz`);
  } else if (info.bitrateKbps && info.bitrateKbps > 0) {
    parts.push(`${Math.round(info.bitrateKbps)} kbps`);
  }
  return parts.join(' · ');
}

export function inferFromFilename(fileName: string): { title: string; artist: string; ext: string } {
  const lastDot = fileName.lastIndexOf('.');
  const ext = lastDot > 0 ? fileName.slice(lastDot + 1).toLowerCase() : '';
  const stem = (lastDot > 0 ? fileName.slice(0, lastDot) : fileName)
    .replace(/^\d{1,3}\s*[-._)]\s*/, '')
    .trim();
  const dashIdx = stem.indexOf(' - ');
  if (dashIdx > 0 && dashIdx < stem.length - 3) {
    return {
      artist: stem.slice(0, dashIdx).trim(),
      title: stem.slice(dashIdx + 3).trim(),
      ext,
    };
  }
  return { artist: 'Unknown Artist', title: stem || fileName, ext };
}

function parseFlac(bytes: Uint8Array, view: DataView, fileSize: number) {
  let offset = 4;
  let sampleRateHz: number | undefined;
  let channels: number | undefined;
  let bitDepth: number | undefined;
  let durationMs = 0;
  let title = '';
  let artist = '';
  let album = '';
  let embeddedLyrics: string | undefined;
  let artworkDataUrl: string | undefined;

  while (offset + 4 <= bytes.length) {
    const header = bytes[offset];
    const isLast = (header & 0x80) !== 0;
    const blockType = header & 0x7f;
    const length = readUint24BE(view, offset + 1);
    const bodyStart = offset + 4;
    const bodyEnd = bodyStart + length;
    if (bodyEnd > bytes.length) break;

    if (blockType === 0 && length >= 18) {
      // STREAMINFO
      const b10 = bytes[bodyStart + 10];
      const b11 = bytes[bodyStart + 11];
      const b12 = bytes[bodyStart + 12];
      const b13 = bytes[bodyStart + 13];
      sampleRateHz = (b10 << 12) | (b11 << 4) | (b12 >> 4);
      channels = ((b12 >> 1) & 0x07) + 1;
      bitDepth = (((b12 & 0x01) << 4) | (b13 >> 4)) + 1;
      const totalSamplesHigh = b13 & 0x0f;
      const totalSamplesLow = readUint32BE(view, bodyStart + 14);
      const totalSamples = totalSamplesHigh * 0x100000000 + totalSamplesLow;
      if (sampleRateHz > 0 && totalSamples > 0) {
        durationMs = Math.round((totalSamples / sampleRateHz) * 1000);
      }
    } else if (blockType === 4 && length >= 8) {
      // VORBIS_COMMENT
      let pos = bodyStart;
      const vendorLen = readUint32LE(view, pos);
      pos += 4 + vendorLen;
      if (pos + 4 <= bodyEnd) {
        const count = readUint32LE(view, pos);
        pos += 4;
        const decoder = new TextDecoder('utf-8');
        for (let i = 0; i < count && pos + 4 <= bodyEnd; i++) {
          const len = readUint32LE(view, pos);
          pos += 4;
          if (pos + len > bodyEnd) break;
          const comment = decoder.decode(bytes.subarray(pos, pos + len));
          pos += len;
          const eq = comment.indexOf('=');
          if (eq <= 0) continue;
          const key = comment.slice(0, eq).toUpperCase();
          const val = comment.slice(eq + 1).trim();
          if (key === 'TITLE' && !title) title = val;
          else if ((key === 'ARTIST' || key === 'ALBUMARTIST') && !artist) artist = val;
          else if (key === 'ALBUM' && !album) album = val;
          else if ((key === 'LYRICS' || key === 'UNSYNCEDLYRICS') && !embeddedLyrics) embeddedLyrics = val;
        }
      }
    } else if (blockType === 6 && !artworkDataUrl && length > 32) {
      // PICTURE
      let pos = bodyStart + 4;
      const mimeLen = readUint32BE(view, pos);
      pos += 4;
      const mime = readAscii(bytes, pos, mimeLen);
      pos += mimeLen;
      const descLen = readUint32BE(view, pos);
      pos += 4 + descLen + 16; // width, height, depth, colors
      const picLen = readUint32BE(view, pos);
      pos += 4;
      if (picLen > 0 && picLen < 4 * 1024 * 1024 && pos + picLen <= bodyEnd) {
        artworkDataUrl = bytesToBase64DataUrl(bytes.subarray(pos, pos + picLen), mime);
      }
    }

    offset = bodyEnd;
    if (isLast) break;
  }

  const bitrateKbps = durationMs > 0 ? Math.round((fileSize * 8) / durationMs) : undefined;
  const hiRes = Boolean((bitDepth && bitDepth >= 24) || (sampleRateHz && sampleRateHz > 48000));
  const base = {
    container: 'FLAC',
    codec: 'FLAC',
    sampleRateHz,
    bitDepth,
    channels,
    bitrateKbps,
    lossless: true,
    hiRes,
    fileSizeBytes: fileSize,
  };
  return {
    title,
    artist,
    album,
    durationMs,
    artworkDataUrl,
    embeddedLyrics,
    format: { ...base, badgeLabel: formatBadgeLabel(base) },
  };
}

function parseWav(bytes: Uint8Array, view: DataView, fileSize: number) {
  let offset = 12;
  let channels: number | undefined;
  let sampleRateHz: number | undefined;
  let bitDepth: number | undefined;
  let byteRate = 0;
  let dataSize = 0;

  while (offset + 8 <= bytes.length) {
    const id = readAscii(bytes, offset, 4);
    const size = readUint32LE(view, offset + 4);
    const body = offset + 8;
    if (id === 'fmt ' && size >= 16 && body + 16 <= bytes.length) {
      channels = view.getUint16(body + 2, true);
      sampleRateHz = view.getUint32(body + 4, true);
      byteRate = view.getUint32(body + 8, true);
      bitDepth = view.getUint16(body + 14, true);
    } else if (id === 'data') {
      dataSize = size;
    }
    offset = body + size + (size % 2);
    if (offset <= body) break;
  }

  const durationMs = byteRate > 0 && dataSize > 0 ? Math.round((dataSize / byteRate) * 1000) : 0;
  const bitrateKbps = byteRate > 0 ? Math.round((byteRate * 8) / 1000) : undefined;
  const hiRes = Boolean((bitDepth && bitDepth >= 24) || (sampleRateHz && sampleRateHz > 48000));
  const base = {
    container: 'WAV',
    codec: 'PCM',
    sampleRateHz,
    bitDepth,
    channels,
    bitrateKbps,
    lossless: true,
    hiRes,
    fileSizeBytes: fileSize,
  };
  return {
    title: '',
    artist: '',
    album: '',
    durationMs,
    format: { ...base, badgeLabel: formatBadgeLabel(base) },
  };
}

function parseId3v2AndMp3(bytes: Uint8Array, view: DataView, fileSize: number) {
  let title = '';
  let artist = '';
  let album = '';
  let embeddedLyrics: string | undefined;
  let artworkDataUrl: string | undefined;
  let audioStart = 0;

  if (bytes.length >= 10 && readAscii(bytes, 0, 3) === 'ID3') {
    const version = bytes[3];
    const tagSize =
      ((bytes[6] & 0x7f) << 21) |
      ((bytes[7] & 0x7f) << 14) |
      ((bytes[8] & 0x7f) << 7) |
      (bytes[9] & 0x7f);
    audioStart = Math.min(bytes.length, 10 + tagSize);

    let pos = 10;
    const isSyncSafe = version >= 4;
    const limit = Math.min(bytes.length, audioStart);

    while (pos + 10 <= limit && version >= 3) {
      const frameId = readAscii(bytes, pos, 4);
      if (!/^[A-Z0-9]{4}$/.test(frameId)) break;
      const frameSize = isSyncSafe
        ? ((bytes[pos + 4] & 0x7f) << 21) |
          ((bytes[pos + 5] & 0x7f) << 14) |
          ((bytes[pos + 6] & 0x7f) << 7) |
          (bytes[pos + 7] & 0x7f)
        : readUint32BE(view, pos + 4);
      pos += 10;
      if (frameSize <= 0 || pos + frameSize > limit) break;
      const body = bytes.subarray(pos, pos + frameSize);
      pos += frameSize;

      if (frameId === 'TIT2' && !title) title = decodeId3Text(body.subarray(1), body[0]);
      else if ((frameId === 'TPE1' || frameId === 'TPE2') && !artist) artist = decodeId3Text(body.subarray(1), body[0]);
      else if (frameId === 'TALB' && !album) album = decodeId3Text(body.subarray(1), body[0]);
      else if (frameId === 'USLT' && !embeddedLyrics && body.length > 4) {
        const enc = body[0];
        let cursor = 4;
        if (enc === 1 || enc === 2) {
          while (cursor + 1 < body.length && !(body[cursor] === 0 && body[cursor + 1] === 0)) cursor += 2;
          cursor += 2;
        } else {
          while (cursor < body.length && body[cursor] !== 0) cursor++;
          cursor += 1;
        }
        if (cursor < body.length) embeddedLyrics = decodeId3Text(body.subarray(cursor), enc);
      } else if (frameId === 'APIC' && !artworkDataUrl && body.length > 10 && body.length < 4 * 1024 * 1024) {
        const enc = body[0];
        let cursor = 1;
        while (cursor < body.length && body[cursor] !== 0) cursor++;
        const mime = readAscii(body, 1, cursor - 1) || 'image/jpeg';
        cursor += 2; // null + picture type
        if (enc === 1 || enc === 2) {
          while (cursor + 1 < body.length && !(body[cursor] === 0 && body[cursor + 1] === 0)) cursor += 2;
          cursor += 2;
        } else {
          while (cursor < body.length && body[cursor] !== 0) cursor++;
          cursor += 1;
        }
        if (cursor < body.length) {
          artworkDataUrl = bytesToBase64DataUrl(body.subarray(cursor), mime);
        }
      }
    }
  }

  // Scan for first MPEG audio frame sync to read sample rate & bitrate
  let sampleRateHz: number | undefined;
  let bitrateKbps: number | undefined;
  let channels: number | undefined;
  const bitrateTable = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
  const sampleRates = [44100, 48000, 32000, 0];
  const scanEnd = Math.min(bytes.length - 4, audioStart + 8192);
  for (let i = audioStart; i < scanEnd; i++) {
    if (bytes[i] === 0xff && (bytes[i + 1] & 0xe0) === 0xe0) {
      const mpegVersion = (bytes[i + 1] >> 3) & 0x03;
      const layer = (bytes[i + 1] >> 1) & 0x03;
      if (mpegVersion === 3 && layer === 1) {
        // MPEG-1 Layer III
        const brIdx = (bytes[i + 2] >> 4) & 0x0f;
        const srIdx = (bytes[i + 2] >> 2) & 0x03;
        const mode = (bytes[i + 3] >> 6) & 0x03;
        if (bitrateTable[brIdx] > 0 && sampleRates[srIdx] > 0) {
          bitrateKbps = bitrateTable[brIdx];
          sampleRateHz = sampleRates[srIdx];
          channels = mode === 3 ? 1 : 2;
          break;
        }
      }
    }
  }

  const base = {
    container: 'MP3',
    codec: 'MP3',
    sampleRateHz,
    channels,
    bitrateKbps,
    lossless: false,
    hiRes: false,
    fileSizeBytes: fileSize,
  };
  return {
    title,
    artist,
    album,
    durationMs: 0,
    artworkDataUrl,
    embeddedLyrics,
    format: { ...base, badgeLabel: formatBadgeLabel(base) },
  };
}

function parseOgg(bytes: Uint8Array, view: DataView, fileSize: number) {
  let codec = 'OGG';
  let sampleRateHz: number | undefined;
  let channels: number | undefined;
  const textHead = readAscii(bytes, 0, Math.min(bytes.length, 256));
  const opusIdx = textHead.indexOf('OpusHead');
  const vorbisIdx = textHead.indexOf('\x01vorbis');

  if (opusIdx >= 0 && opusIdx + 16 <= bytes.length) {
    codec = 'OPUS';
    channels = bytes[opusIdx + 9];
    sampleRateHz = 48000;
  } else if (vorbisIdx >= 0 && vorbisIdx + 16 <= bytes.length) {
    codec = 'VORBIS';
    channels = bytes[vorbisIdx + 11];
    sampleRateHz = readUint32LE(view, vorbisIdx + 12);
  }

  const base = {
    container: 'OGG',
    codec,
    sampleRateHz,
    channels,
    lossless: false,
    hiRes: false,
    fileSizeBytes: fileSize,
  };
  return {
    title: '',
    artist: '',
    album: '',
    durationMs: 0,
    format: { ...base, badgeLabel: formatBadgeLabel(base) },
  };
}

function parseMp4(bytes: Uint8Array, fileSize: number) {
  const sampleText = readAscii(bytes, 0, Math.min(bytes.length, 4096));
  const isAlac = sampleText.includes('alac');
  const codec = isAlac ? 'ALAC' : sampleText.includes('Opus') ? 'OPUS' : 'AAC';
  const base = {
    container: 'M4A',
    codec,
    sampleRateHz: 44100,
    channels: 2,
    lossless: isAlac,
    hiRes: false,
    fileSizeBytes: fileSize,
  };
  return {
    title: '',
    artist: '',
    album: '',
    durationMs: 0,
    format: { ...base, badgeLabel: formatBadgeLabel(base) },
  };
}

export async function inspectAudioBuffer(
  buffer: ArrayBuffer,
  fileName: string,
  mimeType = '',
  fullFileSize?: number,
): Promise<ParsedAudioMetadata> {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const fileSize = fullFileSize ?? buffer.byteLength;
  const fallback = inferFromFilename(fileName);
  const magic4 = readAscii(bytes, 0, 4);
  const magic8 = readAscii(bytes, 4, 4);

  let parsed: {
    title: string;
    artist: string;
    album: string;
    durationMs: number;
    artworkDataUrl?: string;
    embeddedLyrics?: string;
    format: AudioFormatInfo;
  };

  if (magic4 === 'fLaC') {
    parsed = parseFlac(bytes, view, fileSize);
  } else if (magic4 === 'RIFF' && readAscii(bytes, 8, 4) === 'WAVE') {
    parsed = parseWav(bytes, view, fileSize);
  } else if (magic4 === 'OggS') {
    parsed = parseOgg(bytes, view, fileSize);
  } else if (magic8 === 'ftyp') {
    parsed = parseMp4(bytes, fileSize);
  } else if (readAscii(bytes, 0, 3) === 'ID3' || fallback.ext === 'mp3' || mimeType.includes('mpeg')) {
    parsed = parseId3v2AndMp3(bytes, view, fileSize);
  } else {
    const codec = (fallback.ext || mimeType.split('/')[1] || 'AUDIO').toUpperCase();
    const base = {
      container: codec,
      codec,
      lossless: codec === 'FLAC' || codec === 'WAV' || codec === 'ALAC',
      hiRes: false,
      fileSizeBytes: fileSize,
    };
    parsed = {
      title: '',
      artist: '',
      album: '',
      durationMs: 0,
      format: { ...base, badgeLabel: formatBadgeLabel(base) },
    };
  }

  // Keep readUint16BE referenced if needed later
  void readUint16BE;

  return {
    title: parsed.title || fallback.title,
    artist: parsed.artist || fallback.artist,
    album: parsed.album || 'Local Library',
    durationMs: parsed.durationMs,
    artworkDataUrl: parsed.artworkDataUrl,
    embeddedLyrics: parsed.embeddedLyrics,
    format: parsed.format,
  };
}

export async function inspectAudioFile(file: File): Promise<ParsedAudioMetadata> {
  // Read up to 4 MiB for headers/tags/cover art without copying giant 200 MB FLACs into RAM
  const headSlice = file.slice(0, Math.min(file.size, 4 * 1024 * 1024));
  const buffer = await headSlice.arrayBuffer();
  return inspectAudioBuffer(buffer, file.name, file.type, file.size);
}
