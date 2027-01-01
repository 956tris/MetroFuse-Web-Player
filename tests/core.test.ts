import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { inspectAudioBuffer } from '../src/lib/audioInspector';
import { compareLyricsQuality, findActiveLineIndex, parseLyrics, parsePaxsenixResponse, parseTtmlLyrics } from '../src/lib/lyricsEngine';
import { matchCatalogCandidates, normalizeHomeResponse, unpackMfpArchive } from '../src/lib/pluginRuntime';

describe('MLX / ELRC / LRC Lyrics Engine', () => {
  it('parses word-synced MLX with song parts, romanization, and translations', () => {
    const sample = `[meta]
mlx_version=1.0
provider=MetroFuse Studio

[lyrics]
[part:00:00.000~00:10.000] Chorus
[00:01.000~00:04.500|v1] <00:01.000>Hello <00:02.000>world [bg:echo]
[00:05.000] Second line

[romanLyrics]
[00:01.000] Haro warudo

[translatedLyrics]
[00:01.000] Greetings earth`;

    const doc = parseLyrics(sample, 'Test');
    expect(doc.synced).toBe(true);
    expect(doc.wordSynced).toBe(true);
    expect(doc.source).toBe('MetroFuse Studio');
    expect(doc.lines.length).toBe(2);
    expect(doc.lines[0].songPart).toBe('Chorus');
    expect(doc.lines[0].words?.length).toBe(2);
    expect(doc.lines[0].romanizedText).toBe('Haro warudo');
    expect(doc.lines[0].translatedText).toBe('Greetings earth');
    expect(doc.lines[0].backgroundText).toBe('echo');
    expect(findActiveLineIndex(doc, 5200)).toBe(1);
  });

  it('parses Apple Music / BetterLyrics / lrc.red TTML word-synced lyrics', () => {
    const ttml = `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata">
      <body><div>
        <p begin="00:01.000" end="00:03.200" ttm:agent="v1">
          <span begin="00:01.000" end="00:01.500">Blind</span><span begin="00:01.500" end="00:02.100">ing</span> <span begin="00:02.100" end="00:03.200">lights</span>
        </p>
        <p begin="00:04.000" end="00:06.000" ttm:agent="v2">
          <span begin="00:04.000" end="00:06.000">Yeah</span>
        </p>
      </div></body>
    </tt>`;
    const doc = parseTtmlLyrics(ttml, 'BetterLyrics');
    expect(doc).not.toBeNull();
    expect(doc!.wordSynced).toBe(true);
    expect(doc!.lines.length).toBe(2);
    expect(doc!.lines[0].words?.length).toBe(3);
    expect(doc!.lines[0].words?.[0].hasTrailingSpace).toBe(false);
    expect(doc!.lines[0].words?.[1].hasTrailingSpace).toBe(true);
    expect(doc!.lines[0].text).toBe('Blinding lights');
    expect(doc!.lines[1].oppositeAligned).toBe(true);
  });

  it('parses Paxsenix structured word-synced JSON and ranks word-synced above plain', () => {
    const json = JSON.stringify({
      type: 'Syllable',
      content: [
        {
          timestamp: 1000,
          endtime: 3000,
          text: [
            { text: 'Hello ', timestamp: 1000, endtime: 1800 },
            { text: 'world', timestamp: 1900, endtime: 3000 },
          ],
          backgroundText: [{ text: 'ooh', timestamp: 2100, endtime: 2900 }],
        },
      ],
    });
    const wordDoc = parsePaxsenixResponse(json)!;
    const plainDoc = parseLyrics('Hello world', 'LRCLIB');
    expect(wordDoc.wordSynced).toBe(true);
    expect(wordDoc.lines[0].backgroundText).toBe('ooh');
    expect(compareLyricsQuality(wordDoc, plainDoc)).toBeLessThan(0);
  });

  it('respects LRC [offset:] metadata', () => {
    const lrc = `[offset:500]
[00:02.00] Shifted line`;
    const doc = parseLyrics(lrc, 'LRC');
    expect(doc.lines[0].timeMs).toBe(1500);
  });
});

describe('Binary Audio Format Inspector', () => {
  it('parses 24-bit 48kHz stereo WAV PCM headers', async () => {
    const buf = new ArrayBuffer(44 + 48000 * 6);
    const view = new DataView(buf);
    const writeStr = (o: number, s: string) => {
      for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i));
    };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + 48000 * 6, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 2, true);
    view.setUint32(24, 48000, true);
    view.setUint32(28, 48000 * 6, true);
    view.setUint16(32, 6, true);
    view.setUint16(34, 24, true);
    writeStr(36, 'data');
    view.setUint32(40, 48000 * 6, true);

    const parsed = await inspectAudioBuffer(buf, 'Artist Name - Studio Track.wav', 'audio/wav');
    expect(parsed.artist).toBe('Artist Name');
    expect(parsed.title).toBe('Studio Track');
    expect(parsed.format.codec).toBe('PCM');
    expect(parsed.format.bitDepth).toBe(24);
    expect(parsed.format.sampleRateHz).toBe(48000);
    expect(parsed.format.lossless).toBe(true);
    expect(parsed.format.hiRes).toBe(true);
    expect(parsed.durationMs).toBe(1000);
  });
});

describe('Universal .mfp Plugin Archive Unpacker & Matcher', () => {
  it('unpacks valid universal JavaScript .mfp archive', async () => {
    const archive = zipSync({
      'manifest.json': strToU8(
        JSON.stringify({
          id: 'example.test',
          name: 'Example Plugin',
          version: '1.0.0',
          api: '1.1.0',
          runtime: 'javascript',
          script: 'index.js',
          capabilities: ['lyrics'],
        }),
      ),
      'index.js': strToU8('globalThis.plugin = { init() {} };'),
    });

    const record = await unpackMfpArchive(archive.buffer as ArrayBuffer);
    expect(record.id).toBe('example.test');
    expect(record.manifest.name).toBe('Example Plugin');
    expect(record.files['index.js']).toContain('globalThis.plugin');
  });

  it('rejects native binary payloads inside .mfp archive', async () => {
    const archive = zipSync({
      'manifest.json': strToU8(
        JSON.stringify({
          id: 'bad.native',
          name: 'Bad Native',
          version: '1.0.0',
          api: '1.1.0',
          runtime: 'javascript',
          script: 'index.js',
        }),
      ),
      'index.js': strToU8(''),
      'payload.jar': strToU8('binary'),
    });

    await expect(unpackMfpArchive(archive.buffer as ArrayBuffer)).rejects.toThrow(/native binary/i);
  });

  it('ranks best candidate in catalog.match/v1', () => {
    const res = matchCatalogCandidates({
      track: { title: 'Midnight Pulse', artist: 'MetroFuse Studio', durationMillis: 28000 },
      candidates: [
        { id: 'wrong', title: 'Other Song', artist: 'Someone', durationMillis: 210000 },
        { id: 'exact', title: 'Midnight Pulse', artist: 'MetroFuse Studio', durationMillis: 28200 },
      ],
    });
    expect(res.candidates[0].id).toBe('exact');
  });

  it('normalizes YouTube Music { shelves, continuation } home responses', () => {
    const page = normalizeHomeResponse(
      {
        shelves: [
          {
            title: 'Quick picks',
            layout: 'ROWS_GRID',
            items: [{ track: { id: 'dQw4w9WgXcQ', title: 'Track 1', artist: 'Artist 1', duration: 213000 } }],
          },
        ],
        continuation: '4qmFsgI_token',
      },
      'metrofuse.youtube-music',
      'YouTube Music (JavaScript)',
      'YouTube Music',
    );
    expect(page.shelves.length).toBe(1);
    expect(page.shelves[0].layout).toBe('ROWS_GRID');
    expect(page.shelves[0].items[0].track?.providerTrackId).toBe('dQw4w9WgXcQ');
    expect(page.continuation).toBe('4qmFsgI_token');
  });

  it('unpacks the real workspace YouTube Music universal .mfp package with all v1.2.0 capabilities', async () => {
    const ytmMfpPath = resolve(__dirname, '../../MetroFuse-YouTube-Music/artifacts/youtube-music.mfp');
    if (!existsSync(ytmMfpPath)) return;
    const raw = readFileSync(ytmMfpPath);
    const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    const record = await unpackMfpArchive(ab);
    expect(record.id).toBe('metrofuse.youtube-music');
    expect(record.manifest.version).toBe('1.2.0');
    expect(record.manifest.home?.title).toBe('YouTube Music');
    expect(record.manifest.capabilities).toContain('lyrics');
    expect(record.manifest.settings?.map((s) => s.key)).toEqual(
      expect.arrayContaining(['audioEnabled', 'canvasEnabled', 'videoEnabled', 'video4k']),
    );
    expect(record.files['index.js']).toContain('host.home');
    expect(record.files['index.js']).toContain('artwork.video-canvas/v1');
    expect(record.files['index.js']).toContain('playback.video/v1');
    expect(record.files['index.js']).toContain('catalog.artist-metadata/v1');
    expect(record.files['index.js']).toContain('host.lyrics');
    expect(record.files['modules/catalog.js']).toContain('FEmusic_library');
  });
});
