import { buildProxyUrl, hostNeedsProxy, markHostNeedsProxy } from './corsProxy';
import type { Track } from '../types/models';

export type AutomixStyle = 'smooth' | 'club' | 'quick';

export interface TrackMixAnalysis {
  trackId: string;
  bpm: number;
  beatOffsetSec: number;
  camelotKey: string;
  keyName: string;
  energy: number;
  outroStartSec: number;
  introEndSec: number;
  durationSec: number;
  analyzedAt: number;
}

export interface AutomixTransitionPlan {
  fromTrackId: string;
  toTrackId: string;
  style: AutomixStyle;
  triggerAtSec: number;
  entryAtSec: number;
  fadeDurationSec: number;
  tempoRate: number;
  harmonicMatch: boolean;
  reason: string;
}

const PITCH_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'] as const;

// Krumhansl-Schmuckler tonal hierarchy profiles (normalized by correlation)
const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

// Camelot wheel number for pitch classes 0..11 (C..B)
const MAJOR_CAMELOT = [8, 3, 10, 5, 12, 7, 2, 9, 4, 11, 6, 1] as const;
const MINOR_CAMELOT = [5, 12, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10] as const;

const ANALYSIS_CACHE_KEY = 'metrofuse_automix_cache_v2';
const MAX_CACHE_ENTRIES = 120;

const memoryCache = new Map<string, TrackMixAnalysis>();
let cacheLoaded = false;

function loadCacheFromStorage() {
  if (cacheLoaded) return;
  cacheLoaded = true;
  try {
    if (typeof localStorage === 'undefined') return;
    const raw = localStorage.getItem(ANALYSIS_CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as TrackMixAnalysis[];
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (item && typeof item.trackId === 'string' && Number.isFinite(item.bpm)) {
          memoryCache.set(item.trackId, item);
        }
      }
    }
  } catch {
    // Ignore storage errors
  }
}

function persistCacheToStorage() {
  try {
    if (typeof localStorage === 'undefined') return;
    const sorted = Array.from(memoryCache.values())
      .sort((a, b) => b.analyzedAt - a.analyzedAt)
      .slice(0, MAX_CACHE_ENTRIES);
    localStorage.setItem(ANALYSIS_CACHE_KEY, JSON.stringify(sorted));
  } catch {
    // Ignore storage quota errors
  }
}

export function getCachedMixAnalysis(trackId: string): TrackMixAnalysis | null {
  loadCacheFromStorage();
  return memoryCache.get(trackId) ?? null;
}

export function getAllCachedMixAnalyses(): Record<string, TrackMixAnalysis> {
  loadCacheFromStorage();
  const out: Record<string, TrackMixAnalysis> = {};
  for (const [id, entry] of memoryCache.entries()) {
    out[id] = entry;
  }
  return out;
}

export function storeMixAnalysis(analysis: TrackMixAnalysis) {
  loadCacheFromStorage();
  memoryCache.set(analysis.trackId, analysis);
  if (memoryCache.size > MAX_CACHE_ENTRIES) {
    const oldest = Array.from(memoryCache.values()).sort((a, b) => a.analyzedAt - b.analyzedAt)[0];
    if (oldest) memoryCache.delete(oldest.trackId);
  }
  persistCacheToStorage();
}

function parseCamelot(key: string): { num: number; mode: 'A' | 'B' } | null {
  const m = /^\s*(\d{1,2})\s*([ABab])\s*$/.exec(key);
  if (!m) return null;
  const num = Number(m[1]);
  if (num < 1 || num > 12) return null;
  return { num, mode: m[2].toUpperCase() as 'A' | 'B' };
}

/** Returns Camelot harmonic wheel distance: 0 = identical, 1 = compatible (+/-1 or relative A<->B). */
export function camelotDistance(a: string, b: string): number {
  const pa = parseCamelot(a);
  const pb = parseCamelot(b);
  if (!pa || !pb) return 6;
  const diff = Math.abs(pa.num - pb.num);
  const ring = Math.min(diff, 12 - diff);
  if (pa.mode === pb.mode) return ring;
  return ring + 1;
}

export function isHarmonicallyCompatible(a: string, b: string): boolean {
  return camelotDistance(a, b) <= 1;
}

function pearsonCorrelation(x: number[], y: number[]): number {
  const n = x.length;
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += x[i];
    sumY += y[i];
  }
  const meanX = sumX / n;
  const meanY = sumY / n;
  let num = 0;
  let denX = 0;
  let denY = 0;
  for (let i = 0; i < n; i++) {
    const dx = x[i] - meanX;
    const dy = y[i] - meanY;
    num += dx * dy;
    denX += dx * dx;
    denY += dy * dy;
  }
  const den = Math.sqrt(denX * denY);
  return den > 1e-12 ? num / den : 0;
}

function goertzelPower(samples: Float32Array, start: number, len: number, freq: number, sampleRate: number): number {
  const k = Math.round((len * freq) / sampleRate);
  const omega = (2 * Math.PI * k) / len;
  const coeff = 2 * Math.cos(omega);
  let q0 = 0;
  let q1 = 0;
  let q2 = 0;
  const end = Math.min(samples.length, start + len);
  for (let i = start; i < end; i++) {
    const n = i - start;
    // Hann window reduces spectral leakage across adjacent semitones
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * n) / (len - 1)));
    q0 = coeff * q1 - q2 + samples[i] * w;
    q2 = q1;
    q1 = q0;
  }
  return q1 * q1 + q2 * q2 - q1 * q2 * coeff;
}

export function detectKeyFromPcm(
  samples: Float32Array,
  sampleRate: number,
): { camelotKey: string; keyName: string } {
  const chroma = new Array<number>(12).fill(0);
  const winLen = Math.min(4096, Math.max(1024, Math.round(sampleRate * 0.09)));
  if (samples.length < winLen) {
    return { camelotKey: '8A', keyName: 'A minor' };
  }

  const maxWindows = 24;
  const usable = Math.max(1, samples.length - winLen);
  const windowCount = Math.min(maxWindows, Math.max(1, Math.floor(samples.length / winLen)));
  const stride = windowCount > 1 ? Math.floor(usable / (windowCount - 1)) : 0;

  for (let w = 0; w < windowCount; w++) {
    const start = w * stride;
    // MIDI 48 (C3) .. 83 (B5) covers 3 octaves cleanly for bass + harmony
    for (let midi = 48; midi <= 83; midi++) {
      const freq = 440 * Math.pow(2, (midi - 69) / 12);
      if (freq >= sampleRate * 0.45) continue;
      const p = goertzelPower(samples, start, winLen, freq, sampleRate);
      chroma[midi % 12] += p;
    }
  }

  // Soft-normalize energy across pitch classes
  const maxVal = Math.max(...chroma);
  if (maxVal <= 1e-12) {
    return { camelotKey: '8A', keyName: 'A minor' };
  }
  for (let i = 0; i < 12; i++) chroma[i] = chroma[i] / maxVal;

  let bestScore = -Infinity;
  let bestPc = 9;
  let bestMinor = true;

  for (let shift = 0; shift < 12; shift++) {
    const rotated = new Array<number>(12);
    for (let i = 0; i < 12; i++) {
      rotated[i] = chroma[(i + shift) % 12];
    }
    const maj = pearsonCorrelation(rotated, MAJOR_PROFILE);
    if (maj > bestScore) {
      bestScore = maj;
      bestPc = shift;
      bestMinor = false;
    }
    const min = pearsonCorrelation(rotated, MINOR_PROFILE);
    if (min > bestScore) {
      bestScore = min;
      bestPc = shift;
      bestMinor = true;
    }
  }

  const camelotNum = bestMinor ? MINOR_CAMELOT[bestPc] : MAJOR_CAMELOT[bestPc];
  const camelotKey = `${camelotNum}${bestMinor ? 'A' : 'B'}`;
  const keyName = `${PITCH_NAMES[bestPc]} ${bestMinor ? 'minor' : 'major'}`;
  return { camelotKey, keyName };
}

function estimateTempoAndPhase(
  flux: Float32Array,
  frameRate: number,
): { bpm: number; beatOffsetSec: number } {
  const n = flux.length;
  if (n < frameRate * 3) {
    return { bpm: 120, beatOffsetSec: 0 };
  }

  // Use middle portion (up to 90s) for cleaner tempo estimation
  const maxFrames = Math.min(n, Math.round(frameRate * 90));
  const start = n > maxFrames ? Math.floor((n - maxFrames) / 2) : 0;
  const len = maxFrames;

  const minBpm = 70;
  const maxBpm = 180;
  const minLag = Math.max(1, Math.floor((60 / maxBpm) * frameRate));
  const maxLag = Math.min(len - 1, Math.ceil((60 / minBpm) * frameRate));

  let bestLag = Math.round((60 / 120) * frameRate);
  let bestScore = -1;

  for (let lag = minLag; lag <= maxLag; lag++) {
    let sum = 0;
    const count = len - lag;
    for (let i = 0; i < count; i++) {
      sum += flux[start + i] * flux[start + i + lag];
    }
    let score = sum / Math.max(1, count);

    // Light perceptual weighting centered near 120 BPM reduces half/double-time errors
    const candidateBpm = (60 * frameRate) / lag;
    const dist = Math.log2(candidateBpm / 120);
    const weight = Math.exp(-0.5 * (dist / 0.55) * (dist / 0.55));
    score *= weight;

    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }

  // Refine lag peak with parabolic interpolation
  let refinedLag = bestLag;
  if (bestLag > minLag && bestLag < maxLag) {
    const corrAt = (lag: number) => {
      let s = 0;
      const c = len - lag;
      for (let i = 0; i < c; i++) s += flux[start + i] * flux[start + i + lag];
      return s / Math.max(1, c);
    };
    const l = corrAt(bestLag - 1);
    const c = corrAt(bestLag);
    const r = corrAt(bestLag + 1);
    const denom = l - 2 * c + r;
    if (Math.abs(denom) > 1e-9) {
      const delta = 0.5 * (l - r) / denom;
      refinedLag = bestLag + Math.max(-0.5, Math.min(0.5, delta));
    }
  }

  const bpm = Math.round(Math.max(minBpm, Math.min(maxBpm, (60 * frameRate) / refinedLag)) * 10) / 10;

  // Comb-filter phase alignment over one beat period
  const periodFrames = Math.max(2, Math.round(refinedLag));
  let bestPhase = 0;
  let bestPhaseEnergy = -1;
  const phaseEnd = Math.min(n, start + Math.min(len, periodFrames * 32));
  for (let phase = 0; phase < periodFrames; phase++) {
    let sum = 0;
    for (let i = start + phase; i < phaseEnd; i += periodFrames) {
      sum += flux[i];
    }
    if (sum > bestPhaseEnergy) {
      bestPhaseEnergy = sum;
      bestPhase = phase;
    }
  }

  const beatOffsetSec = Math.round(((bestPhase / frameRate) % (60 / bpm)) * 1000) / 1000;
  return { bpm, beatOffsetSec };
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/** Pure DSP analyzer for mono Float32Array PCM samples. */
export function analyzePcmForAutomix(
  trackId: string,
  samples: Float32Array,
  sampleRate: number,
  durationSecOverride?: number,
): TrackMixAnalysis {
  const durationSec = durationSecOverride ?? samples.length / Math.max(1, sampleRate);
  const targetFrameRate = 100;
  const hop = Math.max(1, Math.round(sampleRate / targetFrameRate));
  const frameRate = sampleRate / hop;
  const numFrames = Math.floor(samples.length / hop);

  const energy = new Float32Array(numFrames);
  const flux = new Float32Array(numFrames);
  const energyList: number[] = [];

  for (let f = 0; f < numFrames; f++) {
    const base = f * hop;
    let sq = 0;
    for (let i = 0; i < hop; i++) {
      const s = samples[base + i];
      sq += s * s;
    }
    const rms = Math.sqrt(sq / hop);
    energy[f] = rms;
    if (f > 0) {
      flux[f] = Math.max(0, rms - energy[f - 1]);
    }
    if (f % 4 === 0 && rms > 0.001) {
      energyList.push(rms);
    }
  }

  const medEnergy = median(energyList) || 0.05;
  const meanEnergy =
    energyList.length > 0 ? energyList.reduce((a, b) => a + b, 0) / energyList.length : 0.05;
  const normalizedEnergy = Math.max(0, Math.min(1, meanEnergy / 0.25));

  const { bpm, beatOffsetSec } = estimateTempoAndPhase(flux, frameRate);
  const { camelotKey, keyName } = detectKeyFromPcm(samples, sampleRate);

  // Intro cue: first frame exceeding 35% of median energy (within opening 25s / 20%)
  const introLimit = Math.min(Math.floor(frameRate * 25), Math.floor(numFrames * 0.2));
  let introEndSec = 0;
  for (let f = 0; f < introLimit; f++) {
    if (energy[f] >= medEnergy * 0.35) {
      introEndSec = f / frameRate;
      break;
    }
  }

  // Outro cue: only scan backwards when we actually decoded the end of the track.
  // For head-only Range slices (analyzedDurSec < durationSec - 8), never use the slice end as outroStartSec!
  const analyzedDurSec = samples.length / Math.max(1, sampleRate);
  let outroStartSec = Math.max(0, durationSec - 8);
  if (analyzedDurSec >= durationSec - 8) {
    const outroMinFrame = Math.max(Math.floor(numFrames * 0.7), Math.floor(numFrames - frameRate * 45));
    const smoothWin = Math.max(1, Math.round(frameRate * 0.5));
    for (let f = numFrames - 1; f >= outroMinFrame; f--) {
      let sum = 0;
      let cnt = 0;
      for (let k = Math.max(0, f - smoothWin); k <= f; k++) {
        sum += energy[k];
        cnt++;
      }
      if (sum / cnt >= medEnergy * 0.65) {
        outroStartSec = Math.min(durationSec - 3, f / frameRate);
        break;
      }
    }
  }

  const result: TrackMixAnalysis = {
    trackId,
    bpm,
    beatOffsetSec,
    camelotKey,
    keyName,
    energy: Math.round(normalizedEnergy * 100) / 100,
    outroStartSec: Math.round(Math.max(0, outroStartSec) * 100) / 100,
    introEndSec: Math.round(Math.max(0, introEndSec) * 100) / 100,
    durationSec: Math.round(durationSec * 100) / 100,
    analyzedAt: Date.now(),
  };
  return result;
}

const MAX_DECODE_BYTES = 24 * 1024 * 1024;
const MAX_ANALYSIS_SEC = 60;
const TARGET_ANALYSIS_RATE = 11025;

function decimateToMonoCompact(buffer: AudioBuffer): { samples: Float32Array; sampleRate: number } {
  const srcRate = buffer.sampleRate;
  const maxSrcSamples = Math.min(buffer.length, Math.round(srcRate * MAX_ANALYSIS_SEC));
  const step = Math.max(1, Math.floor(srcRate / TARGET_ANALYSIS_RATE));
  const outLen = Math.floor(maxSrcSamples / step);
  const out = new Float32Array(outLen);
  const ch = buffer.numberOfChannels;
  const invCh = 1 / Math.max(1, ch);
  for (let c = 0; c < ch; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < outLen; i++) {
      out[i] += data[i * step] * invCh;
    }
  }
  return { samples: out, sampleRate: srcRate / step };
}

/** Analyze an AudioBuffer or encoded ArrayBuffer, caching the result by trackId. */
export async function analyzeAudioBlobForAutomix(
  trackId: string,
  input: AudioBuffer | ArrayBuffer,
  durationSecHint?: number,
): Promise<TrackMixAnalysis | null> {
  const cached = getCachedMixAnalysis(trackId);
  if (cached) return cached;

  let buffer: AudioBuffer;
  if (typeof AudioBuffer !== 'undefined' && input instanceof AudioBuffer) {
    buffer = input;
  } else if (input instanceof ArrayBuffer) {
    // Skip decoding very large lossless blobs (>24MB) to avoid 100MB+ PCM RAM spikes
    if (input.byteLength > MAX_DECODE_BYTES) return null;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) throw new Error('AudioContext unavailable for automix analysis');
    const ctx = new AudioCtx();
    try {
      buffer = await ctx.decodeAudioData(input);
    } finally {
      void ctx.close().catch(() => {});
    }
  } else {
    buffer = input as AudioBuffer;
  }

  const { samples, sampleRate } = decimateToMonoCompact(buffer);
  const analysis = analyzePcmForAutomix(
    trackId,
    samples,
    sampleRate,
    durationSecHint ?? buffer.duration,
  );
  storeMixAnalysis(analysis);
  return analysis;
}

const STREAM_SLICE_BYTES = 1_572_864; // 1.5 MiB head slice (~20-60s Opus/MP3/AAC)
const MAX_STREAM_RESPONSE_BYTES = 6 * 1024 * 1024;

/**
 * Lightweight Range-fetch analyzer for live streams (first play before IndexedDB caching).
 * Fetches at most 1.5 MiB (or skips HLS playlists / oversized responses) and fails silently
 * returning null if partial bytes are not decodable (e.g. MP4 with moov atom at EOF).
 */
export async function analyzeStreamUrlForAutomix(
  trackId: string,
  url: string,
  options?: { useProxy?: boolean; durationSecHint?: number; signal?: AbortSignal },
): Promise<TrackMixAnalysis | null> {
  const cached = getCachedMixAnalysis(trackId);
  if (cached) return cached;
  if (!url || /\.m3u8(\?|$)/i.test(url)) return null;

  const isRemote = /^https?:\/\//i.test(url);
  const useKnownProxy = isRemote && Boolean(options?.useProxy) && hostNeedsProxy(url);
  const effectiveUrl = useKnownProxy ? buildProxyUrl(url) : url;

  const timeoutSignal =
    typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(8000)
      : undefined;
  const signal = options?.signal ?? timeoutSignal;

  const fetchSlice = (targetUrl: string) =>
    fetch(targetUrl, {
      headers: { Range: `bytes=0-${STREAM_SLICE_BYTES - 1}` },
      mode: 'cors',
      signal,
    });

  try {
    let res: Response;
    try {
      res = await fetchSlice(effectiveUrl);
    } catch (directErr) {
      if (isRemote && options?.useProxy && !useKnownProxy && markHostNeedsProxy(url)) {
        res = await fetchSlice(buildProxyUrl(url));
      } else {
        throw directErr;
      }
    }
    if (!res.ok) return null;
    const ct = res.headers.get('content-type') || '';
    if (/mpegurl|vnd\.apple\.mpegurl|json|text\/html/i.test(ct)) return null;
    const cl = Number(res.headers.get('content-length') || 0);
    if (cl > MAX_STREAM_RESPONSE_BYTES) return null;

    const buf = await res.arrayBuffer();
    if (buf.byteLength === 0 || buf.byteLength > MAX_STREAM_RESPONSE_BYTES) return null;
    return await analyzeAudioBlobForAutomix(trackId, buf, options?.durationSecHint);
  } catch {
    return null;
  }
}

function alignToBeat(timeSec: number, bpm: number, beatOffsetSec: number): number {
  const period = 60 / Math.max(40, bpm);
  const idx = Math.round((timeSec - beatOffsetSec) / period);
  return Math.max(0, beatOffsetSec + idx * period);
}

/** Compute beat-aligned transition parameters between two analyzed tracks. */
export function computeAutomixTransition(
  from: TrackMixAnalysis,
  to: TrackMixAnalysis,
  style: AutomixStyle = 'smooth',
): AutomixTransitionPlan {
  const baseFade = style === 'smooth' ? 8 : style === 'club' ? 6 : 3.5;
  const maxAllowedFade = Math.max(1.5, Math.min(from.durationSec * 0.35, to.durationSec * 0.35));
  const fadeDurationSec = Math.round(Math.min(baseFade, maxAllowedFade) * 100) / 100;

  // Tempo ratio with half-time / double-time awareness
  const candidates = [
    from.bpm / Math.max(1, to.bpm),
    from.bpm / Math.max(1, to.bpm * 2),
    (from.bpm * 2) / Math.max(1, to.bpm),
  ];
  let bestRatio = candidates[0];
  let bestDist = Math.abs(bestRatio - 1);
  for (const r of candidates) {
    const d = Math.abs(r - 1);
    if (d < bestDist) {
      bestDist = d;
      bestRatio = r;
    }
  }
  const tempoRate =
    bestDist <= 0.15
      ? Math.round(Math.max(0.94, Math.min(1.06, bestRatio)) * 1000) / 1000
      : 1.0;

  // Choose outro trigger near the earlier of outroStartSec or duration - fadeDurationSec,
  // and NEVER trigger earlier than the tail window so songs are never cut early.
  const targetTrigger = Math.min(
    from.outroStartSec > 0 ? from.outroStartSec : from.durationSec - fadeDurationSec,
    from.durationSec - fadeDurationSec,
  );
  const alignedTrigger = alignToBeat(targetTrigger, from.bpm, from.beatOffsetSec);
  const earliestTrigger = Math.max(from.durationSec - Math.max(fadeDurationSec + 4, 14), from.durationSec * 0.85);
  const triggerAtSec =
    Math.round(
      Math.max(earliestTrigger, Math.min(from.durationSec - 1.5, alignedTrigger)) * 100,
    ) / 100;

  // Beat-aligned entry point on incoming track, capped so long intros aren't skipped aggressively
  const maxEntry = Math.min(8, Math.max(0, to.durationSec * 0.15));
  const targetEntry = style === 'smooth' && to.introEndSec < 3 ? 0 : Math.min(maxEntry, to.introEndSec);
  const alignedEntry = alignToBeat(targetEntry, to.bpm, to.beatOffsetSec);
  const entryAtSec =
    Math.round(Math.max(0, Math.min(maxEntry, Math.min(Math.max(0, to.durationSec - fadeDurationSec - 2), alignedEntry))) * 100) /
    100;

  const harmonicMatch = isHarmonicallyCompatible(from.camelotKey, to.camelotKey);
  const bpmNote =
    tempoRate === 1
      ? `${Math.round(from.bpm)}→${Math.round(to.bpm)} BPM`
      : `${Math.round(from.bpm)}→${Math.round(to.bpm)} BPM (${tempoRate.toFixed(2)}×)`;
  const keyNote = harmonicMatch
    ? `${from.camelotKey}→${to.camelotKey} harmonic`
    : `${from.camelotKey}→${to.camelotKey}`;
  const reason = `${style} · ${bpmNote} · ${keyNote}`;

  return {
    fromTrackId: from.trackId,
    toTrackId: to.trackId,
    style,
    triggerAtSec,
    entryAtSec,
    fadeDurationSec,
    tempoRate,
    harmonicMatch,
    reason,
  };
}

/** Smooth tail fallback transition for tracks whose streams cannot be PCM-decoded (FLAC, EOF-moov M4A, etc.). */
export function computeFallbackAutomixTransition(
  fromTrackId: string,
  fromDurationSec: number,
  toTrackId: string,
  toDurationSec: number,
  style: AutomixStyle = 'smooth',
): AutomixTransitionPlan {
  const baseFade = style === 'smooth' ? 7 : style === 'club' ? 5 : 3;
  const safeToDur = toDurationSec > 0 ? toDurationSec : 180;
  const maxAllowedFade = Math.max(1.5, Math.min(fromDurationSec * 0.2, safeToDur * 0.2));
  const fadeDurationSec = Math.round(Math.min(baseFade, maxAllowedFade) * 100) / 100;
  const triggerAtSec = Math.round(Math.max(fromDurationSec * 0.85, fromDurationSec - fadeDurationSec) * 100) / 100;
  return {
    fromTrackId,
    toTrackId,
    style,
    triggerAtSec,
    entryAtSec: 0,
    fadeDurationSec,
    tempoRate: 1.0,
    harmonicMatch: false,
    reason: `${style} · tail crossfade`,
  };
}

/**
 * Keeps tracks[0..anchorIndex] fixed and greedily orders upcoming tracks by
 * lowest Camelot harmonic distance and closest BPM.
 */
export function sortTracksHarmonically(
  tracks: Track[],
  analyses: Record<string, TrackMixAnalysis>,
  anchorIndex: number,
): Track[] {
  if (tracks.length <= 2 || anchorIndex < 0 || anchorIndex >= tracks.length - 1) {
    return tracks.slice();
  }

  const head = tracks.slice(0, anchorIndex + 1);
  const remaining = tracks.slice(anchorIndex + 1);
  const ordered: Track[] = [];
  let currentTrack = tracks[anchorIndex];

  while (remaining.length > 0) {
    const curAnalysis = analyses[currentTrack.id];
    let bestIdx = 0;
    let bestCost = Infinity;

    for (let i = 0; i < remaining.length; i++) {
      const candidate = remaining[i];
      const candAnalysis = analyses[candidate.id];
      let cost: number;
      if (curAnalysis && candAnalysis) {
        const keyCost = camelotDistance(curAnalysis.camelotKey, candAnalysis.camelotKey) * 10;
        const bpmDiff = Math.abs(curAnalysis.bpm - candAnalysis.bpm);
        const halfDiff = Math.abs(curAnalysis.bpm - candAnalysis.bpm * 2);
        const doubleDiff = Math.abs(curAnalysis.bpm * 2 - candAnalysis.bpm);
        const minBpmDiff = Math.min(bpmDiff, halfDiff, doubleDiff);
        cost = keyCost + minBpmDiff * 0.5;
      } else if (candAnalysis) {
        cost = 80;
      } else {
        cost = 100 + i * 0.01;
      }
      if (cost < bestCost) {
        bestCost = cost;
        bestIdx = i;
      }
    }

    const [picked] = remaining.splice(bestIdx, 1);
    ordered.push(picked);
    currentTrack = picked;
  }

  return [...head, ...ordered];
}
