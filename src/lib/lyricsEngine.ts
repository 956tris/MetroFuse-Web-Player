import type { LyricsDocument, LyricsLine, LyricsWord, Track } from '../types/models';
import { getProxyEndpoint } from './corsProxy';

const SECTION_HEADER = /^\[([a-zA-Z_]+)\]$/;
const SECTION_NAMES = new Set([
  'meta',
  'song',
  'agents',
  'agentcolors',
  'lyrics',
  'romanlyrics',
  'roman_lyrics',
  'translatedlyrics',
  'translated_lyrics',
  'colors',
  'songparts',
  'song_parts',
]);

const LINE_HEADER = /\[(\d+:\d{2}(?:[.:]\d{1,3})?)(?:~(\d+:\d{2}(?:[.:]\d{1,3})?))?(?:\|([^\]|]+))?\]/g;
const WORD_TS = /<(\d+):(\d{2})(?:[.:](\d{1,3}))?>/g;
const PACKED_WORD_TS = /<([^:|<>]+):([0-9.]+):([0-9.]+)>/g;
const PART_TAG = /^\[(?:part|songpart):?(?:(\d+:\d{2}[.:]\d{2,3})(?:~(\d+:\d{2}[.:]\d{2,3}))?)?\]\s*(.*)$/i;
const INLINE_BG = /\s*\[bg:(.*)\]$/;
const LRC_META = /^\[(ar|al|ti|au|by|re|ve|length|offset):(.*)\]$/i;
const YOUTUBE_VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

export function parseTimestampToMs(raw: string): number {
  const s = raw.trim();
  const colonMatch = /^(?:(\d+):)?(\d+):(\d{2})(?:[.:](\d{1,3}))?$/.exec(s);
  if (colonMatch) {
    const hours = colonMatch[1] ? Number(colonMatch[1]) : 0;
    const minutes = Number(colonMatch[2]);
    const seconds = Number(colonMatch[3]);
    const frac = colonMatch[4] || '';
    let ms = 0;
    if (frac.length === 1) ms = Number(frac) * 100;
    else if (frac.length === 2) ms = Number(frac) * 10;
    else if (frac.length === 3) ms = Number(frac);
    return hours * 3_600_000 + minutes * 60_000 + seconds * 1000 + ms;
  }
  const secMatch = /^(\d+(?:\.\d+)?)s?$/i.exec(s);
  if (secMatch) {
    const val = Number(secMatch[1]);
    if (Number.isFinite(val)) return Math.round(val * 1000);
  }
  return 0;
}

export function formatMsToTimestamp(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const minutes = Math.floor(clamped / 60_000);
  const seconds = Math.floor((clamped % 60_000) / 1000);
  const millis = clamped % 1000;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

function buildWordsLineText(words: LyricsWord[]): string {
  let out = '';
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    out += w.text;
    const trailing = w.hasTrailingSpace !== undefined ? w.hasTrailingSpace : true;
    if (trailing && !w.text.endsWith('-') && !/\s$/.test(w.text) && i < words.length - 1) {
      out += ' ';
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

function parseWordTimedText(body: string, lineStartMs: number, lineEndMs?: number): { text: string; words?: LyricsWord[] } {
  const matches = Array.from(body.matchAll(WORD_TS));
  if (matches.length > 0) {
    const words: LyricsWord[] = [];
    for (let i = 0; i < matches.length; i++) {
      const m = matches[i];
      const startMs = parseTimestampToMs(`${m[1]}:${m[2]}${m[3] ? `.${m[3]}` : ''}`);
      const contentStart = (m.index ?? 0) + m[0].length;
      const contentEnd = i + 1 < matches.length ? (matches[i + 1].index ?? body.length) : body.length;
      const rawWord = body.slice(contentStart, contentEnd);
      if (!rawWord.trim()) continue;

      const hasTrailingSpace = /\s$/.test(rawWord);
      const wordText = rawWord.trim();
      const nextStart =
        i + 1 < matches.length
          ? parseTimestampToMs(
              `${matches[i + 1][1]}:${matches[i + 1][2]}${matches[i + 1][3] ? `.${matches[i + 1][3]}` : ''}`,
            )
          : lineEndMs ?? startMs + 600;

      words.push({
        text: wordText,
        startMs: startMs || lineStartMs,
        endMs: Math.max((startMs || lineStartMs) + 80, nextStart),
        hasTrailingSpace,
      });
    }
    return {
      text: buildWordsLineText(words),
      words: words.length > 0 ? words : undefined,
    };
  }

  const packed = Array.from(body.matchAll(PACKED_WORD_TS));
  if (packed.length > 0) {
    const words: LyricsWord[] = [];
    for (const m of packed) {
      const raw = m[1];
      const startMs = Math.round(Number(m[2]) * 1000);
      const endMs = Math.round(Number(m[3]) * 1000);
      if (!raw.trim() || !Number.isFinite(startMs) || !Number.isFinite(endMs)) continue;
      words.push({
        text: raw.trim(),
        startMs,
        endMs: Math.max(startMs + 80, endMs),
        hasTrailingSpace: /\s$/.test(raw),
      });
    }
    if (words.length > 0) {
      return { text: buildWordsLineText(words), words };
    }
  }

  return { text: body.trim() };
}

function finalizeLinesTiming(lines: LyricsLine[]): LyricsLine[] {
  lines.sort((a, b) => a.timeMs - b.timeMs);
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].endTimeMs && i + 1 < lines.length) {
      lines[i].endTimeMs = Math.max(lines[i].timeMs + 500, lines[i + 1].timeMs);
    }
  }
  // Mark opposite-aligned duet lines when multiple distinct non-background vocal agents exist
  const agents = new Set(lines.map((l) => l.agent).filter((a): a is string => Boolean(a)));
  if (agents.size > 1) {
    const firstAgent = lines.find((l) => l.agent)?.agent;
    for (const line of lines) {
      if (line.agent && line.agent !== firstAgent) {
        line.oppositeAligned = true;
      }
    }
  }
  return lines;
}

function parseLyricsLines(
  rawLines: string[],
  songPartsOut?: Array<{ name: string; startMs: number; endMs?: number }>,
): LyricsLine[] {
  const out: LyricsLine[] = [];
  let currentPart: string | undefined;

  for (const raw of rawLines) {
    const line = raw.trim();
    if (!line) continue;
    if (LRC_META.test(line)) continue;

    const partMatch = PART_TAG.exec(line);
    if (partMatch) {
      const partName = partMatch[3].trim();
      if (partName) {
        currentPart = partName;
        songPartsOut?.push({
          name: partName,
          startMs: partMatch[1] ? parseTimestampToMs(partMatch[1]) : 0,
          endMs: partMatch[2] ? parseTimestampToMs(partMatch[2]) : undefined,
        });
      }
      continue;
    }

    // Standalone `[bg: ...]` line immediately following a timed line (Paxsenix ELRC multi-person format)
    const standaloneBg = /^\[bg:\s*(.*)\]$/i.exec(line);
    if (standaloneBg && out.length > 0) {
      const parent = out[out.length - 1];
      const bgParsed = parseWordTimedText(standaloneBg[1].trim(), parent.timeMs, parent.endTimeMs);
      if (bgParsed.text) {
        parent.backgroundText = bgParsed.text;
        if (bgParsed.words?.length) parent.backgroundWords = bgParsed.words;
      }
      continue;
    }

    const headers = Array.from(line.matchAll(LINE_HEADER));
    if (headers.length === 0) continue;

    const lastHeader = headers[headers.length - 1];
    let body = line.slice((lastHeader.index ?? 0) + lastHeader[0].length).trim();

    // Support `v1: ...` / `v2: ...` agent prefixes in ELRC
    let inlineAgent: string | undefined;
    const agentPrefix = /^(v\d+):\s*/i.exec(body);
    if (agentPrefix) {
      inlineAgent = agentPrefix[1].toLowerCase();
      body = body.slice(agentPrefix[0].length).trim();
    }

    let bgBody: string | null = null;
    const bgMatch = INLINE_BG.exec(body);
    if (bgMatch) {
      bgBody = bgMatch[1].trim();
      body = body.slice(0, bgMatch.index).trim();
    }

    for (const h of headers) {
      const timeMs = parseTimestampToMs(h[1]);
      const endTimeMs = h[2] ? parseTimestampToMs(h[2]) : undefined;
      const agent = h[3]?.trim() || inlineAgent;
      const parsed = parseWordTimedText(body, timeMs, endTimeMs);
      const bgParsed = bgBody ? parseWordTimedText(bgBody, timeMs, endTimeMs) : null;
      if (parsed.text || bgParsed?.text) {
        out.push({
          timeMs,
          endTimeMs,
          text: parsed.text || bgParsed?.text || '',
          words: parsed.words,
          agent,
          songPart: currentPart,
          ...(bgParsed?.text && parsed.text
            ? { backgroundText: bgParsed.text, backgroundWords: bgParsed.words }
            : !parsed.text && bgParsed?.text
              ? { isBackground: true, words: bgParsed.words }
              : {}),
        });
      }
    }
  }

  return finalizeLinesTiming(out);
}

/**
 * Parses Apple Music / BetterLyrics / lrc.red / Paxsenix TTML XML into a word-synced LyricsDocument.
 * Ported directly from MetroFuse KMP `BetterLyricsProvider.kt` (`parseTtmlToMlx`).
 */
export function parseTtmlLyrics(ttml: string, source = 'TTML'): LyricsDocument | null {
  const trimmed = ttml.trim();
  if (!trimmed || trimmed.length > 1024 * 1024 || !trimmed.includes('<')) return null;

  if (typeof DOMParser !== 'undefined') {
    const parser = new DOMParser();
    const doc = parser.parseFromString(trimmed, 'application/xml');
    if (!doc.querySelector('parsererror')) {
      return parseTtmlDom(doc, trimmed, source);
    }
  }
  return parseTtmlRegexFallback(trimmed, source);
}

function getXmlAttr(el: Element, localName: string): string {
  for (const attr of Array.from(el.attributes)) {
    const name = attr.localName || attr.name.split(':').pop() || attr.name;
    if (name.toLowerCase() === localName.toLowerCase()) return attr.value.trim();
  }
  return '';
}

function parseTtmlWordSpan(span: Element, offsetMs: number, out: LyricsWord[]): void {
  const begin = getXmlAttr(span, 'begin');
  const end = getXmlAttr(span, 'end');
  if (!begin || !end) return;
  const text = (span.textContent || '').replace(/\s+/g, ' ');
  const next = span.nextSibling;
  const nextText = next && next.nodeType === 3 ? next.nodeValue || '' : '';
  const extraWhitespace =
    nextText.startsWith('\n') || nextText.startsWith('\r')
      ? nextText.trim().length === 0
        ? ''
        : ' '
      : /^[ \t]+/.exec(nextText)?.[0] || '';
  const full = text + extraWhitespace;
  const hasTrailingSpace = full.length > 0 && /\s$/.test(full);
  const cleanWord = full.trim();
  if (!cleanWord) return;
  const startMs = Math.max(0, parseTimestampToMs(begin) + offsetMs);
  const endMs = Math.max(startMs + 60, parseTimestampToMs(end) + offsetMs);
  out.push({ text: cleanWord, startMs, endMs, hasTrailingSpace });
}

function parseTtmlDom(doc: Document, rawTtml: string, source: string): LyricsDocument | null {
  let offsetMs = 0;
  const audioEl = doc.getElementsByTagNameNS('*', 'audio')[0] || doc.getElementsByTagName('audio')[0];
  if (audioEl) {
    const offSec = Number(getXmlAttr(audioEl, 'lyricOffset'));
    if (Number.isFinite(offSec)) offsetMs = Math.round(offSec * 1000);
  }

  // Extract romanized transliterations keyed by itunes:key / for / timestamp
  const romanByKey = new Map<string, string>();
  const romanByTime: Array<{ timeMs: number; text: string }> = [];
  const transNodes = Array.from(doc.getElementsByTagName('*')).filter((el) =>
    /^(transliteration|text)$/i.test(el.localName),
  );
  for (const node of transNodes) {
    if (node.localName.toLowerCase() === 'text') {
      const parentName = node.parentElement?.localName?.toLowerCase() || '';
      if (!parentName.includes('transliteration')) continue;
      const key = getXmlAttr(node, 'for') || getXmlAttr(node, 'key');
      const txt = (node.textContent || '').replace(/\s+/g, ' ').trim();
      if (key && txt) romanByKey.set(key, txt);
      const b = getXmlAttr(node, 'begin');
      if (b && txt) romanByTime.push({ timeMs: parseTimestampToMs(b) + offsetMs, text: txt });
    }
  }

  const body = doc.getElementsByTagNameNS('*', 'body')[0] || doc.getElementsByTagName('body')[0];
  if (!body) return null;

  const lines: LyricsLine[] = [];
  const songParts: Array<{ name: string; startMs: number; endMs?: number }> = [];
  let lastPart = '';

  const walk = (el: Element, inheritedAgent?: string, inheritedPart?: string) => {
    const tag = el.localName.toLowerCase();
    let curAgent = inheritedAgent;
    let curPart = inheritedPart;

    if (tag === 'div') {
      const divAgent = getXmlAttr(el, 'agent');
      if (divAgent) curAgent = divAgent;
      const partName = getXmlAttr(el, 'songPart');
      if (partName) {
        curPart = partName;
        if (partName !== lastPart) {
          const b = getXmlAttr(el, 'begin');
          const e = getXmlAttr(el, 'end');
          songParts.push({
            name: partName,
            startMs: b ? Math.max(0, parseTimestampToMs(b) + offsetMs) : 0,
            endMs: e ? Math.max(0, parseTimestampToMs(e) + offsetMs) : undefined,
          });
          lastPart = partName;
        }
      }
    } else if (tag === 'p') {
      const pBeginAttr = getXmlAttr(el, 'begin');
      const pEndAttr = getXmlAttr(el, 'end');
      const pAgent = getXmlAttr(el, 'agent') || curAgent;
      const pRole = getXmlAttr(el, 'role');
      const isPBackground = pRole === 'x-bg';
      const pKey = getXmlAttr(el, 'key') || getXmlAttr(el, 'for') || getXmlAttr(el, 'id');
      const pPart = getXmlAttr(el, 'songPart') || curPart;

      const words: LyricsWord[] = [];
      const bgWords: LyricsWord[] = [];
      let bgPlain = '';
      let inlineRoman = '';
      let inlineTranslation = '';

      for (const child of Array.from(el.children)) {
        if (child.localName.toLowerCase() !== 'span') continue;
        const role = getXmlAttr(child, 'role');
        if (role === 'x-roman') {
          inlineRoman = (child.textContent || '').replace(/\s+/g, ' ').trim();
          continue;
        }
        if (role === 'x-translation') {
          inlineTranslation = (child.textContent || '').replace(/\s+/g, ' ').trim();
          continue;
        }
        if (role === 'x-bg') {
          if (isPBackground) {
            parseTtmlWordSpan(child, offsetMs, words);
          } else {
            const subSpans = Array.from(child.children).filter((c) => c.localName.toLowerCase() === 'span');
            if (subSpans.length > 0) {
              for (const sub of subSpans) {
                const subRole = getXmlAttr(sub, 'role');
                if (subRole !== 'x-roman' && subRole !== 'x-translation') {
                  parseTtmlWordSpan(sub, offsetMs, bgWords);
                }
              }
            } else {
              bgPlain = (child.textContent || '').replace(/\s+/g, ' ').trim();
            }
          }
          continue;
        }
        parseTtmlWordSpan(child, offsetMs, words);
      }

      const firstWordMs = words[0]?.startMs ?? bgWords[0]?.startMs;
      const startMs = pBeginAttr ? Math.max(0, parseTimestampToMs(pBeginAttr) + offsetMs) : firstWordMs;
      const endMs = pEndAttr
        ? Math.max(0, parseTimestampToMs(pEndAttr) + offsetMs)
        : words.length > 0
          ? words[words.length - 1].endMs
          : undefined;

      // Direct text fallback if no word spans
      let text = '';
      if (words.length > 0) {
        text = buildWordsLineText(words);
      } else {
        const directParts: string[] = [];
        for (const node of Array.from(el.childNodes)) {
          if (node.nodeType === 3) {
            directParts.push(node.nodeValue || '');
          } else if (node.nodeType === 1) {
            const childEl = node as Element;
            const r = getXmlAttr(childEl, 'role');
            if (r !== 'x-bg' && r !== 'x-roman' && r !== 'x-translation') {
              directParts.push(childEl.textContent || '');
            }
          }
        }
        text = directParts.join('').replace(/\s+/g, ' ').trim();
      }

      const bgText = bgWords.length > 0 ? buildWordsLineText(bgWords) : bgPlain;
      const roman =
        inlineRoman ||
        (pKey ? romanByKey.get(pKey) : undefined) ||
        (startMs !== undefined
          ? romanByTime.find((r) => Math.abs(r.timeMs - startMs) <= 250)?.text
          : undefined);

      if (startMs !== undefined && (text || bgText)) {
        lines.push({
          timeMs: startMs,
          endTimeMs: endMs,
          text: text || bgText,
          words: words.length > 0 ? words : undefined,
          agent: pAgent || undefined,
          songPart: pPart || undefined,
          isBackground: isPBackground || (!text && Boolean(bgText)),
          ...(text && bgText ? { backgroundText: bgText, backgroundWords: bgWords.length > 0 ? bgWords : undefined } : {}),
          ...(roman ? { romanizedText: roman } : {}),
          ...(inlineTranslation ? { translatedText: inlineTranslation } : {}),
        });
      }
      return;
    }

    for (const child of Array.from(el.children)) {
      walk(child, curAgent, curPart);
    }
  };

  walk(body);

  if (lines.length === 0) {
    // Plain unsynced <p> fallback
    const plain = Array.from(body.getElementsByTagName('*'))
      .filter((el) => el.localName.toLowerCase() === 'p')
      .map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .map((text, idx) => ({ timeMs: idx * 1000, text }));
    if (plain.length === 0) return null;
    return { lines: plain, source, synced: false, wordSynced: false, rawText: rawTtml };
  }

  const finalized = finalizeLinesTiming(lines);
  const wordSynced = finalized.some((l) => Boolean(l.words && l.words.length > 0));
  return {
    lines: finalized,
    source,
    synced: true,
    wordSynced,
    rawText: rawTtml,
    songParts: songParts.length > 0 ? songParts : undefined,
  };
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;|&#x27;/g, "'");
}

function parseTtmlRegexFallback(ttml: string, source: string): LyricsDocument | null {
  const lines: LyricsLine[] = [];
  const pRegex = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
  let pm: RegExpExecArray | null;
  while ((pm = pRegex.exec(ttml)) !== null) {
    const attrs = pm[1];
    const inner = pm[2];
    const begin = /\bbegin=["']([^"']+)["']/i.exec(attrs)?.[1];
    const end = /\bend=["']([^"']+)["']/i.exec(attrs)?.[1];
    const agent = /\b(?:ttm:)?agent=["']([^"']+)["']/i.exec(attrs)?.[1];
    const isBg = /\b(?:ttm:)?role=["']x-bg["']/i.test(attrs);
    const words: LyricsWord[] = [];

    const spanRe = /<span\b([^>]*)>([\s\S]*?)<\/span>([ \t]*)/gi;
    let sm: RegExpExecArray | null;
    while ((sm = spanRe.exec(inner)) !== null) {
      const sAttrs = sm[1];
      if (/\b(?:ttm:)?role=["'](?:x-roman|x-translation|x-bg)["']/i.test(sAttrs)) continue;
      const sb = /\bbegin=["']([^"']+)["']/i.exec(sAttrs)?.[1];
      const se = /\bend=["']([^"']+)["']/i.exec(sAttrs)?.[1];
      const txt = decodeXmlEntities(sm[2].replace(/<[^>]+>/g, ''));
      if (!sb || !se || !txt.trim()) continue;
      const hasSpace = /\s$/.test(txt) || sm[3].length > 0;
      const startMs = parseTimestampToMs(sb);
      const endMs = Math.max(startMs + 60, parseTimestampToMs(se));
      words.push({ text: txt.trim(), startMs, endMs, hasTrailingSpace: hasSpace });
    }

    const startMs = begin ? parseTimestampToMs(begin) : words[0]?.startMs;
    if (startMs === undefined) continue;
    const endTimeMs = end ? parseTimestampToMs(end) : words[words.length - 1]?.endMs;
    const text =
      words.length > 0
        ? buildWordsLineText(words)
        : decodeXmlEntities(inner.replace(/<[^>]+>/g, ' '))
            .replace(/\s+/g, ' ')
            .trim();
    if (!text) continue;
    lines.push({
      timeMs: startMs,
      endTimeMs,
      text,
      words: words.length > 0 ? words : undefined,
      agent,
      isBackground: isBg,
    });
  }
  if (lines.length === 0) return null;
  const finalized = finalizeLinesTiming(lines);
  return {
    lines: finalized,
    source,
    synced: true,
    wordSynced: finalized.some((l) => Boolean(l.words && l.words.length > 0)),
    rawText: ttml,
  };
}

export function parseLyrics(rawText: string, source = 'Local'): LyricsDocument {
  const cleaned = rawText.replace(/&#x27;/g, "'").trim();
  if (!cleaned) {
    return { lines: [], source, synced: false, wordSynced: false, rawText: '' };
  }

  // Auto-detect TTML XML documents
  if (cleaned.startsWith('<') && /<tt\b/i.test(cleaned.slice(0, 400))) {
    const ttmlDoc = parseTtmlLyrics(cleaned, source);
    if (ttmlDoc && ttmlDoc.lines.length > 0) return ttmlDoc;
  }

  const sections: Record<string, string[]> = { lyrics: [] };
  let currentSection = 'lyrics';
  let offsetMs = 0;
  const meta: Record<string, string> = {};

  for (const rawLine of cleaned.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    const metaMatch = LRC_META.exec(trimmed);
    if (metaMatch) {
      const k = metaMatch[1].toLowerCase();
      const v = metaMatch[2].trim();
      meta[k] = v;
      if (k === 'offset') {
        const n = Number(v);
        if (Number.isFinite(n)) offsetMs = n;
      }
      continue;
    }

    const secMatch = SECTION_HEADER.exec(trimmed);
    if (secMatch && SECTION_NAMES.has(secMatch[1].toLowerCase())) {
      currentSection = secMatch[1].toLowerCase();
      if (!sections[currentSection]) sections[currentSection] = [];
    } else {
      sections[currentSection].push(rawLine);
    }
  }

  if (sections.meta) {
    for (const kv of sections.meta) {
      const eq = kv.indexOf('=');
      if (eq > 0) meta[kv.slice(0, eq).trim()] = kv.slice(eq + 1).trim();
    }
  }

  const songParts: Array<{ name: string; startMs: number; endMs?: number }> = [];
  const mainLines = parseLyricsLines(sections.lyrics, songParts);

  // Merge romanized and translated MLX sections
  const romanRaw = sections.romanlyrics || sections.roman_lyrics;
  if (romanRaw?.length && mainLines.length) {
    const romanLines = parseLyricsLines(romanRaw);
    const byTime = new Map(romanLines.map((l) => [l.timeMs, l]));
    mainLines.forEach((line, idx) => {
      const match = byTime.get(line.timeMs) || romanLines[idx];
      if (match?.text) line.romanizedText = match.text;
    });
  }

  const transRaw = sections.translatedlyrics || sections.translated_lyrics;
  if (transRaw?.length && mainLines.length) {
    const transLines = parseLyricsLines(transRaw);
    const byTime = new Map(transLines.map((l) => [l.timeMs, l]));
    mainLines.forEach((line, idx) => {
      const match = byTime.get(line.timeMs) || transLines[idx];
      if (match?.text) line.translatedText = match.text;
    });
  }

  if (mainLines.length > 0) {
    if (offsetMs !== 0) {
      for (const line of mainLines) {
        line.timeMs = Math.max(0, line.timeMs - offsetMs);
        if (line.endTimeMs !== undefined) line.endTimeMs = Math.max(0, line.endTimeMs - offsetMs);
        if (line.words) {
          for (const w of line.words) {
            w.startMs = Math.max(0, w.startMs - offsetMs);
            if (w.endMs !== undefined) w.endMs = Math.max(0, w.endMs - offsetMs);
          }
        }
      }
    }

    const wordSynced = mainLines.some((l) => l.words && l.words.length > 0);
    return {
      lines: mainLines,
      source: meta.provider || meta.lyric_source || source,
      synced: true,
      wordSynced,
      rawText: cleaned,
      songParts: songParts.length > 0 ? songParts : undefined,
      meta,
    };
  }

  // Fallback: plain unsynced lyrics
  const plainLines: LyricsLine[] = cleaned
    .split(/\r?\n/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0 && !LRC_META.test(t) && !SECTION_HEADER.test(t))
    .map((text, idx) => ({ timeMs: idx * 1000, text }));

  return {
    lines: plainLines,
    source,
    synced: false,
    wordSynced: false,
    rawText: cleaned,
    meta,
  };
}

export function findActiveLineIndex(doc: LyricsDocument | null, positionMs: number): number {
  if (!doc || !doc.synced || doc.lines.length === 0) return -1;
  let active = -1;
  for (let i = 0; i < doc.lines.length; i++) {
    if (doc.lines[i].timeMs <= positionMs + 80) {
      active = i;
    } else {
      break;
    }
  }
  return active;
}

// ============================================================================
// MetroFuse Multi-Provider Lyrics Fetchers (Ported from MetroFuse KMP)
// ============================================================================

async function proxyHttpGet(
  url: string,
  headers: Record<string, string> = {},
  timeoutMs = 9000,
  maxBytes = 1024 * 1024,
): Promise<{ status: number; body: string } | null> {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    // Try direct browser fetch first for CORS-enabled public lyric APIs (saves Cloudflare Worker request quota!)
    const hasCustomHeaders = Object.keys(headers).some((k) => !['accept'].includes(k.toLowerCase()));
    if (!hasCustomHeaders) {
      try {
        const direct = await fetch(url, { headers: { Accept: 'application/json' }, signal: controller.signal });
        if (direct.status > 0) {
          const body = await direct.text();
          return { status: direct.status, body: body.slice(0, maxBytes) };
        }
      } catch {
        // Fall through to Worker proxy if CORS blocks direct fetch
      }
    }
    const res = await fetch(getProxyEndpoint(), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        url,
        method: 'GET',
        headers: { Accept: 'application/json', ...headers },
        maxBytes,
      }),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const envelope = (await res.json()) as { status?: number; body?: string };
    if (typeof envelope.status !== 'number' || typeof envelope.body !== 'string') return null;
    return { status: envelope.status, body: envelope.body };
  } catch {
    return null;
  } finally {
    globalThis.clearTimeout(timer);
  }
}

function cleanTrackTitle(title: string): string {
  return title
    .replace(/\s*\([^)]*(?:official|video|audio|lyrics?|visualizer|hd|hq|4k|remaster|live|acoustic|version|edit|extended|radio|clean|explicit)[^)]*\)/gi, '')
    .replace(/\s*\[[^\]]*(?:official|video|audio|lyrics?|visualizer|hd|hq|4k|remaster|live|acoustic|version|edit|extended|radio|clean|explicit)[^\]]*\]/gi, '')
    .replace(/\s*\((?:feat|ft)\.[^)]*\)/gi, '')
    .replace(/\s*(?:feat|ft)\..*$/gi, '')
    .trim();
}

function cleanTrackArtist(artist: string): string {
  if (!artist || artist === 'Unknown Artist') return '';
  return artist.split(/\s*(?:,|&|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\bwith\b|\bx\b)\s*/i)[0].trim();
}

function extractTrackVideoId(track: Track): string | null {
  const candidates = [
    track.extras?.videoId,
    track.extras?.youtubeId,
    track.providerTrackId,
    track.id,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && YOUTUBE_VIDEO_ID.test(c.trim())) return c.trim();
  }
  return null;
}

function normalizeMatch(s?: string | null): string {
  return (s || '')
    .toLowerCase()
    .replace(/\(.*?\)|\[.*?\]|【.*?】/g, ' ')
    .replace(/\b(?:feat|ft)\.?.*$/i, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const [longer, shorter] = a.length >= b.length ? [a, b] : [b, a];
  let prev = Array.from({ length: shorter.length + 1 }, (_, i) => i);
  let curr = new Array<number>(shorter.length + 1);
  for (let i = 0; i < longer.length; i++) {
    curr[0] = i + 1;
    for (let j = 0; j < shorter.length; j++) {
      curr[j + 1] =
        longer[i] === shorter[j] ? prev[j] : 1 + Math.min(prev[j], prev[j + 1], curr[j]);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[shorter.length];
}

function textSimilarity(a: string, b: string): number {
  if (!a && !b) return 1;
  if (!a || !b) return 0;
  if (a === b) return 1;
  return 1 - levenshtein(a, b) / Math.max(a.length, b.length);
}

/** 1. MetroFuse Lyrics Worker (word / line / plain) */
export async function fetchMetroFuseWorkerLyrics(track: Track): Promise<LyricsDocument | null> {
  if (!track.title?.trim()) return null;
  const params = new URLSearchParams({ title: track.title.trim() });
  const artist = track.artist && track.artist !== 'Unknown Artist' ? track.artist.trim() : '';
  if (artist) params.set('artist', artist);
  if (track.durationMs > 0) params.set('duration', String(Math.round(track.durationMs / 1000)));

  const res = await proxyHttpGet(
    `https://metrofuse-lyrics-worker.amax69420lol.workers.dev/lyrics?${params.toString()}`,
  );
  if (!res || res.status !== 200) return null;

  try {
    const parsed = JSON.parse(res.body) as {
      success?: boolean;
      data?: {
        source?: string;
        syncType?: string;
        lines?: Array<{
          startTimeMs: number;
          endTimeMs: number;
          text: string;
          words?: Array<{ text: string; startTimeMs: number; endTimeMs: number }>;
        }>;
      };
    };
    const data = parsed.success ? parsed.data : null;
    if (!data?.lines?.length) return null;

    const sourceLabel = data.source ? `MetroFuse (${data.source})` : 'MetroFuse';
    const rawLines = data.lines.filter((l) => l && typeof l.text === 'string' && l.text.trim().length > 0);
    if (!rawLines.length) return null;

    if (data.syncType === 'plain') {
      return {
        lines: rawLines.map((l, idx) => ({ timeMs: idx * 1000, text: l.text.trim() })),
        source: sourceLabel,
        synced: false,
        wordSynced: false,
      };
    }

    const lines: LyricsLine[] = rawLines
      .filter((l) => Number.isFinite(l.startTimeMs) && l.startTimeMs >= 0)
      .map((l) => {
        const endTimeMs = l.endTimeMs > l.startTimeMs ? l.endTimeMs : l.startTimeMs + 2500;
        let words: LyricsWord[] | undefined;
        if (data.syncType === 'word' && Array.isArray(l.words) && l.words.length > 0) {
          const valid = l.words.filter(
            (w) =>
              typeof w.text === 'string' &&
              w.text.length > 0 &&
              Number.isFinite(w.startTimeMs) &&
              w.endTimeMs > w.startTimeMs,
          );
          if (valid.length > 0) {
            words = valid.map((w, idx) => {
              const hasSpace = /\s$/.test(w.text) || idx < valid.length - 1;
              return {
                text: w.text.trim(),
                startMs: w.startTimeMs,
                endMs: w.endTimeMs,
                hasTrailingSpace: hasSpace,
              };
            });
          }
        }
        return {
          timeMs: l.startTimeMs,
          endTimeMs,
          text: l.text.trim(),
          words,
        };
      });

    if (!lines.length) return null;
    const finalized = finalizeLinesTiming(lines);
    return {
      lines: finalized,
      source: sourceLabel,
      synced: true,
      wordSynced: finalized.some((l) => Boolean(l.words && l.words.length > 0)),
    };
  } catch {
    return null;
  }
}

/** 2. BetterLyrics (Apple Music word-synced TTML) */
export async function fetchBetterLyrics(track: Track): Promise<LyricsDocument | null> {
  const title = track.title?.trim();
  const artist = track.artist && track.artist !== 'Unknown Artist' ? track.artist.trim() : '';
  if (!title) return null;

  const query = async (album?: string): Promise<LyricsDocument | null> => {
    const params = new URLSearchParams({ s: title, a: artist });
    if (track.durationMs > 0) params.set('d', String(Math.round(track.durationMs / 1000)));
    if (album) params.set('al', album);
    const res = await proxyHttpGet(`https://lyrics-api.boidu.dev/getLyrics?${params.toString()}`);
    if (!res || res.status !== 200) return null;
    try {
      const json = JSON.parse(res.body) as { ttml?: string };
      if (!json.ttml?.trim()) return null;
      return parseTtmlLyrics(json.ttml, 'BetterLyrics');
    } catch {
      return null;
    }
  };

  const album = track.album && track.album !== 'Local Library' ? track.album.trim() : '';
  if (album) {
    const withAlbum = await query(album);
    if (withAlbum && withAlbum.lines.length > 0) return withAlbum;
  }
  return query();
}

/** 3. lrc.red (ISRC + scored TTML word-synced) */
export async function fetchLrcredLyrics(track: Track): Promise<LyricsDocument | null> {
  const title = track.title?.trim();
  const artist = track.artist && track.artist !== 'Unknown Artist' ? track.artist.trim() : '';
  if (!title) return null;

  const queryApi = async (t: string, durationSec: number): Promise<LyricsDocument | null> => {
    const q = `${t} ${artist}`.trim();
    const res = await proxyHttpGet(`https://lrc.red/api/v1?q=${encodeURIComponent(q)}`);
    if (!res || res.status !== 200) return null;
    try {
      const data = JSON.parse(res.body) as {
        results?: Array<{
          isrc?: string;
          track_name?: string;
          artist_name?: string;
          album_name?: string;
          duration?: number;
          lyricsUrl?: string;
        }>;
      };
      const results = data.results || [];
      if (!results.length) return null;

      const targetIsrc = track.extras?.isrc?.trim().toUpperCase();
      let best = targetIsrc ? results.find((r) => r.isrc?.trim().toUpperCase() === targetIsrc) : undefined;

      if (!best) {
        const normTitle = normalizeMatch(t);
        const normArtist = normalizeMatch(artist);
        let bestScore = -Infinity;
        for (const item of results) {
          if (durationSec > 0 && item.duration && Math.abs(item.duration - durationSec) > 3) continue;
          let score = 0;
          const itTitle = normalizeMatch(item.track_name);
          const itArtist = normalizeMatch(item.artist_name);
          if (itTitle === normTitle) score += 50;
          else if (itTitle.includes(normTitle) || normTitle.includes(itTitle)) score += 25;
          else score += textSimilarity(normTitle, itTitle) * 30 - 20;

          if (normArtist && itArtist) {
            if (itArtist === normArtist) score += 35;
            else if (itArtist.includes(normArtist) || normArtist.includes(itArtist)) score += 20;
            else score -= 35;
          }
          if (durationSec > 0 && item.duration) {
            score += Math.max(0, 15 - Math.abs(item.duration - durationSec) * 5);
          }
          if (score > bestScore) {
            bestScore = score;
            best = item;
          }
        }
        if (bestScore < 20) best = undefined;
      }

      if (!best?.lyricsUrl) return null;
      const fullUrl = best.lyricsUrl.startsWith('/') ? `https://lrc.red${best.lyricsUrl}` : best.lyricsUrl;
      const ttmlRes = await proxyHttpGet(fullUrl, { Accept: 'application/xml,text/xml,*/*' });
      if (!ttmlRes || ttmlRes.status !== 200 || !ttmlRes.body.trim()) return null;
      return parseTtmlLyrics(ttmlRes.body, 'lrc.red');
    } catch {
      return null;
    }
  };

  const durationSec = track.durationMs > 0 ? Math.round(track.durationMs / 1000) : 0;
  const primary = await queryApi(title, durationSec);
  if (primary && primary.lines.length > 0) return primary;

  const cleaned = cleanTrackTitle(title);
  if (cleaned && (cleaned !== title || durationSec > 0)) {
    return queryApi(cleaned, 0);
  }
  return null;
}

/** 4. Paxsenix (Apple Music search + TTML / ELRC / structured word content) */
let cachedAppleMusicToken: string | null = null;
let appleTokenPromise: Promise<string | null> | null = null;

async function getAppleMusicWebToken(forceRefresh = false): Promise<string | null> {
  if (!forceRefresh && cachedAppleMusicToken) return cachedAppleMusicToken;
  if (!forceRefresh && appleTokenPromise) return appleTokenPromise;

  appleTokenPromise = (async () => {
    try {
      const page = await proxyHttpGet('https://beta.music.apple.com', { Accept: 'text/html' }, 8000);
      if (!page || page.status !== 200) return null;
      const jsPath = /\/assets\/index~[^/"']+\.js/.exec(page.body)?.[0];
      if (!jsPath) return null;
      const jsRes = await proxyHttpGet(
        `https://beta.music.apple.com${jsPath}`,
        { Accept: '*/*' },
        12000,
        4 * 1024 * 1024,
      );
      if (!jsRes || jsRes.status !== 200) return null;
      const token = /eyJ[A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]+/.exec(jsRes.body)?.[0];
      if (token) cachedAppleMusicToken = token;
      return token ?? null;
    } catch {
      return null;
    } finally {
      appleTokenPromise = null;
    }
  })();

  return appleTokenPromise;
}

interface PaxsenixWordItem {
  text?: string;
  timestamp?: number;
  endtime?: number;
  duration?: number;
  part?: boolean;
}

interface PaxsenixContentLine {
  timestamp?: number;
  endtime?: number;
  duration?: number;
  structure?: string;
  text?: PaxsenixWordItem[];
  background?: boolean;
  backgroundText?: PaxsenixWordItem[];
  oppositeTurn?: boolean;
}

export function parsePaxsenixResponse(jsonText: string): LyricsDocument | null {
  try {
    const res = JSON.parse(jsonText) as {
      type?: string;
      ttmlContent?: string;
      elrcMultiPerson?: string;
      elrc?: string;
      plain?: string;
      content?: PaxsenixContentLine[];
    };

    if (res.ttmlContent?.trim()) {
      const doc = parseTtmlLyrics(res.ttmlContent, 'Paxsenix');
      if (doc && doc.lines.length > 0) return doc;
    }
    if (res.elrcMultiPerson?.trim()) {
      const doc = parseLyrics(res.elrcMultiPerson, 'Paxsenix');
      if (doc.lines.length > 0) return doc;
    }
    if (res.content && Array.isArray(res.content) && res.content.length > 0) {
      const toWords = (arr?: PaxsenixWordItem[]): LyricsWord[] =>
        (arr || [])
          .filter((w) => typeof w.text === 'string' && w.text.trim().length > 0 && typeof w.timestamp === 'number')
          .map((w) => {
            const raw = w.text!;
            const startMs = Math.max(0, w.timestamp!);
            const endMs = Math.max(startMs + 60, w.endtime || startMs + (w.duration || 400));
            return {
              text: raw.trim(),
              startMs,
              endMs,
              hasTrailingSpace: /\s$/.test(raw) || !w.part,
            };
          });

      const lines: LyricsLine[] = [];
      for (const item of res.content) {
        const words = toWords(item.text);
        const bgWords = toWords(item.backgroundText);
        const startMs = Math.max(0, item.timestamp || words[0]?.startMs || 0);
        const endTimeMs = Math.max(startMs + 200, item.endtime || startMs + (item.duration || 0), words[words.length - 1]?.endMs || 0);
        const text = buildWordsLineText(words);
        const bgText = buildWordsLineText(bgWords);
        if (!text && !bgText) continue;
        lines.push({
          timeMs: startMs,
          endTimeMs,
          text: text || bgText,
          words: words.length > 0 ? words : undefined,
          agent: item.oppositeTurn ? 'v2' : 'v1',
          oppositeAligned: Boolean(item.oppositeTurn),
          isBackground: Boolean(item.background) || (!text && Boolean(bgText)),
          songPart: item.structure || undefined,
          ...(text && bgText ? { backgroundText: bgText, backgroundWords: bgWords } : {}),
        });
      }
      if (lines.length > 0) {
        const finalized = finalizeLinesTiming(lines);
        return {
          lines: finalized,
          source: 'Paxsenix',
          synced: true,
          wordSynced: finalized.some((l) => Boolean(l.words && l.words.length > 0)),
        };
      }
    }
    if (res.elrc?.trim()) {
      const doc = parseLyrics(res.elrc, 'Paxsenix');
      if (doc.lines.length > 0) return doc;
    }
    if (res.plain?.trim()) {
      const doc = parseLyrics(res.plain, 'Paxsenix');
      if (doc.lines.length > 0) return doc;
    }
    return null;
  } catch {
    return null;
  }
}

export async function fetchPaxsenixLyrics(track: Track): Promise<LyricsDocument | null> {
  const title = cleanTrackTitle(track.title || '');
  const artist = cleanTrackArtist(track.artist || '');
  if (!title) return null;

  let token = await getAppleMusicWebToken(false);
  if (!token) return null;

  const term = `${title} ${artist}`.trim();
  const searchApple = async (bearer: string) => {
    const params = new URLSearchParams({
      term,
      types: 'songs',
      limit: '10',
      platform: 'web',
      'format[resources]': 'map',
    });
    return proxyHttpGet(
      `https://amp-api.music.apple.com/v1/catalog/us/search?${params.toString()}`,
      {
        Authorization: `Bearer ${bearer}`,
        Origin: 'https://music.apple.com',
        Referer: 'https://music.apple.com/',
        'x-apple-renewal': 'true',
      },
      8000,
    );
  };

  let searchRes = await searchApple(token);
  if (searchRes?.status === 401) {
    token = await getAppleMusicWebToken(true);
    if (!token) return null;
    searchRes = await searchApple(token);
  }
  if (!searchRes || searchRes.status !== 200) return null;

  try {
    const body = JSON.parse(searchRes.body) as {
      results?: { songs?: { data?: Array<{ id: string }> } };
      resources?: {
        songs?: Record<
          string,
          { attributes?: { name?: string; artistName?: string; albumName?: string; durationInMillis?: number } }
        >;
      };
    };
    const ids = body.results?.songs?.data?.map((s) => s.id) || [];
    const map = body.resources?.songs || {};
    const targetTitle = normalizeMatch(title);
    const targetArtist = normalizeMatch(artist);

    const scored = ids
      .map((id) => {
        const attr = map[id]?.attributes;
        if (!attr?.name) return null;
        let score = 0;
        const rTitle = normalizeMatch(attr.name);
        const rArtist = normalizeMatch(attr.artistName);
        if (rTitle === targetTitle) score += 90;
        else if (rTitle.includes(targetTitle) || targetTitle.includes(rTitle)) score += 65;
        else score += textSimilarity(targetTitle, rTitle) * 60;

        if (targetArtist && rArtist) {
          if (rArtist === targetArtist || rArtist.includes(targetArtist) || targetArtist.includes(rArtist)) score += 55;
          else score += textSimilarity(targetArtist, rArtist) * 40 - 25;
        }
        if (track.durationMs > 0 && attr.durationInMillis) {
          const delta = Math.abs(attr.durationInMillis - track.durationMs);
          if (delta <= 2000) score += 30;
          else if (delta <= 5000) score += 20;
          else if (delta <= 10000) score += 5;
          else score -= 30;
        }
        return { id, score };
      })
      .filter((x): x is { id: string; score: number } => Boolean(x && x.score >= 45))
      .sort((a, b) => b.score - a.score);

    for (const candidate of scored.slice(0, 3)) {
      const lyrRes = await proxyHttpGet(
        `https://lyrics.paxsenix.org/apple-music/lyrics?id=${encodeURIComponent(candidate.id)}`,
        { 'User-Agent': 'Metrolist' },
        8000,
      );
      if (!lyrRes || lyrRes.status !== 200) continue;
      const doc = parsePaxsenixResponse(lyrRes.body);
      if (doc && doc.lines.length > 0) return doc;
    }
    return null;
  } catch {
    return null;
  }
}

/** 5. SimpMusic (RichSync word-synced + synced by YouTube videoId) */
export async function fetchSimpMusicLyrics(track: Track): Promise<LyricsDocument | null> {
  const videoId = extractTrackVideoId(track);
  if (!videoId) return null;

  const res = await proxyHttpGet(
    `https://api-lyrics.simpmusic.org/v1/${encodeURIComponent(videoId)}`,
    { 'User-Agent': 'SimpMusicLyrics/1.0' },
  );
  if (!res || res.status !== 200) return null;

  try {
    const root = JSON.parse(res.body) as {
      type?: string;
      data?: Array<{
        durationSeconds?: number;
        richSyncLyrics?: string | null;
        syncedLyrics?: string | null;
      }>;
    };
    if (root.type !== 'success' || !Array.isArray(root.data) || root.data.length === 0) return null;

    const targetSec = track.durationMs > 0 ? Math.round(track.durationMs / 1000) : 0;
    let best = root.data[0];
    if (targetSec > 0) {
      best = root.data.reduce((a, b) =>
        Math.abs((a.durationSeconds ?? 0) - targetSec) <= Math.abs((b.durationSeconds ?? 0) - targetSec) ? a : b,
      );
    }
    const raw = (best.richSyncLyrics?.trim() || best.syncedLyrics?.trim() || '')
      .split(/\r?\n/)
      .filter((line) => line.trim().replace(/^(?:\[\d{1,2}:\d{2}\.\d{2,3}\])+/, '').trim().toLowerCase() !== 'synced by noob.exe')
      .join('\n')
      .trim();
    if (!raw) return null;
    const doc = parseLyrics(raw, 'SimpMusic');
    return doc.lines.length > 0 ? doc : null;
  } catch {
    return null;
  }
}

/** 6. LRCLIB (direct CORS + proxy fallback) */
export async function fetchLrclibLyrics(track: Track): Promise<LyricsDocument | null> {
  const params = new URLSearchParams({
    track_name: track.title,
    artist_name: track.artist === 'Unknown Artist' ? '' : track.artist,
  });
  if (track.album && track.album !== 'Local Library') {
    params.set('album_name', track.album);
  }
  if (track.durationMs > 0) {
    params.set('duration', String(Math.round(track.durationMs / 1000)));
  }

  try {
    const res = await fetch(`https://lrclib.net/api/get?${params.toString()}`);
    if (res.ok) {
      const data = (await res.json()) as { syncedLyrics?: string; plainLyrics?: string };
      if (data.syncedLyrics) return parseLyrics(data.syncedLyrics, 'LRCLIB');
      if (data.plainLyrics) return parseLyrics(data.plainLyrics, 'LRCLIB');
    }

    const q = `${track.title} ${track.artist !== 'Unknown Artist' ? track.artist : ''}`.trim();
    const searchRes = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(q)}`);
    if (!searchRes.ok) return null;
    const list = (await searchRes.json()) as Array<{ syncedLyrics?: string; plainLyrics?: string }>;
    const best = list.find((item) => item.syncedLyrics) || list.find((item) => item.plainLyrics);
    if (!best) return null;
    return parseLyrics(best.syncedLyrics || best.plainLyrics || '', 'LRCLIB');
  } catch {
    return null;
  }
}

/** 7. KuGou (Synced LRC, great for Asian & international tracks) */
export async function fetchKuGouLyrics(track: Track): Promise<LyricsDocument | null> {
  const title = (track.title || '')
    .replace(/\(.*?\)|（.*?）|「.*?」|『.*?』|《.*?》|<.*?>/g, '')
    .trim();
  const artist =
    track.artist && track.artist !== 'Unknown Artist'
      ? track.artist.replace(/,\s*|\s*&\s*/g, '、').replace(/\(.*?\)|（.*?）/g, '').trim()
      : '';
  const keyword = artist ? `${title} - ${artist}` : title;
  if (!keyword) return null;

  const durationSec = track.durationMs > 0 ? Math.round(track.durationMs / 1000) : 0;
  const searchParams = new URLSearchParams({ ver: '1', man: 'yes', client: 'pc', keyword });
  if (durationSec > 0) searchParams.set('duration', String(durationSec * 1000));

  const searchRes = await proxyHttpGet(`https://lyrics.kugou.com/search?${searchParams.toString()}`);
  if (!searchRes || searchRes.status !== 200) return null;

  try {
    const root = JSON.parse(searchRes.body) as {
      candidates?: Array<{ id?: number; accesskey?: string; duration?: number }>;
    };
    const candidates = (root.candidates || []).filter(
      (c): c is { id: number; accesskey: string; duration: number } =>
        typeof c.id === 'number' && typeof c.accesskey === 'string' && typeof c.duration === 'number',
    );
    if (!candidates.length) return null;

    const diffSec = (candDur: number, targetSec: number) =>
      Math.min(Math.abs(candDur - targetSec), Math.abs(candDur - targetSec * 1000) / 1000);
    const best =
      durationSec > 0
        ? candidates.reduce((a, b) => (diffSec(a.duration, durationSec) <= diffSec(b.duration, durationSec) ? a : b))
        : candidates[0];
    if (durationSec > 0 && diffSec(best.duration, durationSec) > 8) return null;

    const dlParams = new URLSearchParams({
      fmt: 'lrc',
      charset: 'utf8',
      client: 'pc',
      ver: '1',
      id: String(best.id),
      accesskey: best.accesskey,
    });
    const dlRes = await proxyHttpGet(`https://lyrics.kugou.com/download?${dlParams.toString()}`);
    if (!dlRes || dlRes.status !== 200) return null;
    const dlJson = JSON.parse(dlRes.body) as { content?: string };
    if (!dlJson.content) return null;

    const binary = atob(dlJson.content);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const lrc = new TextDecoder('utf-8')
      .decode(bytes)
      .split(/\r?\n/)
      .filter((line) => /\[\d{1,3}:\d{2}/.test(line))
      .filter(
        (line) =>
          !/^(?:作词|作曲|词|曲|编曲|制作人|词曲|填词|混音|录音|监制|Lyrics|Composer|Composed by|Written by|Arranger|Producer)\s*[:：]/i.test(
            line.replace(/\[\d{1,3}:\d{2}(?:\.\d{1,3})?\]/g, '').trim(),
          ),
      )
      .join('\n');
    const doc = parseLyrics(lrc, 'KuGou');
    return doc.lines.length > 0 ? doc : null;
  } catch {
    return null;
  }
}

const PROVIDER_RANK: Record<string, number> = {
  BetterLyrics: 1,
  Paxsenix: 2,
  MetroFuse: 3,
  'lrc.red': 4,
  SimpMusic: 5,
  LRCLIB: 6,
  KuGou: 7,
};

function providerRank(source: string): number {
  if (source.startsWith('MetroFuse')) return PROVIDER_RANK.MetroFuse;
  return PROVIDER_RANK[source] ?? 5.5; // Active plugin lyrics sit right alongside SimpMusic / above LRCLIB
}

export function compareLyricsQuality(a: LyricsDocument, b: LyricsDocument): number {
  const tier = (d: LyricsDocument) => (d.wordSynced ? 3 : d.synced ? 2 : 1);
  const dt = tier(b) - tier(a);
  if (dt !== 0) return dt;
  return providerRank(a.source) - providerRank(b.source);
}

/**
 * Fetches lyrics across all main MetroFuse providers (BetterLyrics, Paxsenix, MetroFuse Worker,
 * lrc.red, SimpMusic, LRCLIB, KuGou) plus any active plugin lyrics, ranking word-synced first.
 */
export async function fetchAllMetroFuseLyrics(
  track: Track,
  pluginDoc?: LyricsDocument | null,
): Promise<{ best: LyricsDocument | null; candidates: LyricsDocument[] }> {
  const settled = await Promise.allSettled([
    fetchBetterLyrics(track),
    fetchMetroFuseWorkerLyrics(track),
    fetchLrcredLyrics(track),
    fetchSimpMusicLyrics(track),
    fetchPaxsenixLyrics(track),
    fetchLrclibLyrics(track),
    fetchKuGouLyrics(track),
  ]);

  const bySource = new Map<string, LyricsDocument>();
  const add = (doc: LyricsDocument | null | undefined) => {
    if (!doc || !doc.lines.length) return;
    const key = doc.source;
    const prev = bySource.get(key);
    if (!prev || compareLyricsQuality(doc, prev) < 0) {
      bySource.set(key, doc);
    }
  };

  for (const r of settled) {
    if (r.status === 'fulfilled') add(r.value);
  }
  add(pluginDoc);

  const candidates = Array.from(bySource.values()).sort(compareLyricsQuality);
  return { best: candidates[0] ?? null, candidates };
}
