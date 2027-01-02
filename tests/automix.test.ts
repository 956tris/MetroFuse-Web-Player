import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  analyzePcmForAutomix,
  analyzeStreamUrlForAutomix,
  camelotDistance,
  computeAutomixTransition,
  computeFallbackAutomixTransition,
  isHarmonicallyCompatible,
  sortTracksHarmonically,
  type TrackMixAnalysis,
} from '../src/lib/automixEngine';
import type { Track } from '../src/types/models';

function makeImpulseTrain(bpm: number, durationSec: number, sampleRate = 22050): Float32Array {
  const len = Math.round(durationSec * sampleRate);
  const samples = new Float32Array(len);
  const period = (60 / bpm) * sampleRate;
  const pulseLen = Math.round(0.03 * sampleRate);
  for (let beat = 0; beat * period < len; beat++) {
    const start = Math.round(beat * period);
    for (let i = 0; i < pulseLen && start + i < len; i++) {
      const env = Math.exp(-i / (sampleRate * 0.008));
      samples[start + i] = env * Math.sin((2 * Math.PI * 110 * i) / sampleRate);
    }
  }
  return samples;
}

function makeChord(freqs: number[], durationSec: number, sampleRate = 22050): Float32Array {
  const len = Math.round(durationSec * sampleRate);
  const samples = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    let val = 0;
    for (const f of freqs) {
      val += Math.sin((2 * Math.PI * f * i) / sampleRate);
    }
    samples[i] = (val / freqs.length) * 0.6;
  }
  return samples;
}

function makeTrack(id: string, title: string): Track {
  return {
    id,
    title,
    artist: 'Test Artist',
    album: 'Test Album',
    durationMs: 180_000,
    source: 'local',
    addedAt: Date.now(),
  };
}

describe('automixEngine', () => {
  it('estimates 120 BPM and 128 BPM impulse trains within ±2 BPM', () => {
    const pcm120 = makeImpulseTrain(120, 16);
    const res120 = analyzePcmForAutomix('t120', pcm120, 22050);
    expect(Math.abs(res120.bpm - 120)).toBeLessThanOrEqual(2);

    const pcm128 = makeImpulseTrain(128, 16);
    const res128 = analyzePcmForAutomix('t128', pcm128, 22050);
    expect(Math.abs(res128.bpm - 128)).toBeLessThanOrEqual(2);
  });

  it('computes Camelot distances with 12<->1 wraparound and A<->B relative compatibility', () => {
    expect(camelotDistance('8A', '8A')).toBe(0);
    expect(camelotDistance('12A', '1A')).toBe(1);
    expect(camelotDistance('1B', '12B')).toBe(1);
    expect(camelotDistance('8A', '8B')).toBe(1);
    expect(camelotDistance('8A', '11A')).toBe(3);

    expect(isHarmonicallyCompatible('12A', '1A')).toBe(true);
    expect(isHarmonicallyCompatible('8A', '8B')).toBe(true);
    expect(isHarmonicallyCompatible('8A', '9A')).toBe(true);
    expect(isHarmonicallyCompatible('8A', '2A')).toBe(false);
  });

  it('detects harmonic key for A minor and C major chords', () => {
    const aMinor = makeChord([220, 261.63, 329.63, 440], 4);
    const resAm = analyzePcmForAutomix('am', aMinor, 22050);
    expect(['8A', '8B']).toContain(resAm.camelotKey);

    const cMajor = makeChord([261.63, 329.63, 392.0, 523.25], 4);
    const resC = analyzePcmForAutomix('c', cMajor, 22050);
    expect(['8B', '8A']).toContain(resC.camelotKey);
  });

  it('clamps transition tempoRate to ±6% and respects style fade durations', () => {
    const from: TrackMixAnalysis = {
      trackId: 'a',
      bpm: 120,
      beatOffsetSec: 0,
      camelotKey: '8A',
      keyName: 'A minor',
      energy: 0.7,
      outroStartSec: 170,
      introEndSec: 0,
      durationSec: 180,
      analyzedAt: 1,
    };
    const toClose: TrackMixAnalysis = {
      trackId: 'b',
      bpm: 132,
      beatOffsetSec: 0,
      camelotKey: '9A',
      keyName: 'E minor',
      energy: 0.8,
      outroStartSec: 172,
      introEndSec: 2,
      durationSec: 180,
      analyzedAt: 1,
    };

    const smooth = computeAutomixTransition(from, toClose, 'smooth');
    expect(smooth.fadeDurationSec).toBe(8);
    expect(smooth.tempoRate).toBe(0.94); // clamped from 120/132 ≈ 0.909
    expect(smooth.harmonicMatch).toBe(true);
    expect(smooth.triggerAtSec).toBeGreaterThanOrEqual(90);
    expect(smooth.triggerAtSec).toBeLessThan(180);

    const club = computeAutomixTransition(from, toClose, 'club');
    expect(club.fadeDurationSec).toBe(6);

    const quick = computeAutomixTransition(from, toClose, 'quick');
    expect(quick.fadeDurationSec).toBe(3.5);
  });

  it('sorts queue harmonically while keeping anchor track fixed', () => {
    const tracks = [
      makeTrack('anchor', 'Anchor'),
      makeTrack('far', 'Far'),
      makeTrack('compat1', 'Compat 1'),
      makeTrack('compat2', 'Compat 2'),
    ];
    const analyses: Record<string, TrackMixAnalysis> = {
      anchor: {
        trackId: 'anchor',
        bpm: 120,
        beatOffsetSec: 0,
        camelotKey: '8A',
        keyName: 'A minor',
        energy: 0.7,
        outroStartSec: 170,
        introEndSec: 0,
        durationSec: 180,
        analyzedAt: 1,
      },
      far: {
        trackId: 'far',
        bpm: 155,
        beatOffsetSec: 0,
        camelotKey: '2A',
        keyName: 'Eb minor',
        energy: 0.9,
        outroStartSec: 170,
        introEndSec: 0,
        durationSec: 180,
        analyzedAt: 1,
      },
      compat1: {
        trackId: 'compat1',
        bpm: 122,
        beatOffsetSec: 0,
        camelotKey: '9A',
        keyName: 'E minor',
        energy: 0.75,
        outroStartSec: 170,
        introEndSec: 0,
        durationSec: 180,
        analyzedAt: 1,
      },
      compat2: {
        trackId: 'compat2',
        bpm: 124,
        beatOffsetSec: 0,
        camelotKey: '10A',
        keyName: 'B minor',
        energy: 0.8,
        outroStartSec: 170,
        introEndSec: 0,
        durationSec: 180,
        analyzedAt: 1,
      },
    };

    const sorted = sortTracksHarmonically(tracks, analyses, 0);
    expect(sorted.map((t) => t.id)).toEqual(['anchor', 'compat1', 'compat2', 'far']);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('sends a bounded Range header and fails gracefully for non-decodable or HLS streams', async () => {
    expect(await analyzeStreamUrlForAutomix('hls-1', 'https://example.com/live.m3u8')).toBeNull();

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new TypeError('Failed to fetch (CORS)'))
      .mockResolvedValueOnce(
        new Response(new Uint8Array([0, 1, 2, 3]), {
          status: 206,
          headers: { 'content-type': 'audio/mpeg', 'content-length': '4' },
        }),
      );
    const res = await analyzeStreamUrlForAutomix('stream-1', 'https://cdn.example.com/song.mp3', {
      useProxy: true,
    });
    expect(res).toBeNull();
    // First attempt MUST be direct (no needless proxy quota), second falls back to /api/proxy on CORS failure
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(String(fetchSpy.mock.calls[0][0])).toBe('https://cdn.example.com/song.mp3');
    expect(String(fetchSpy.mock.calls[1][0])).toContain('/api/proxy?url=');
    expect((fetchSpy.mock.calls[1][1]?.headers as Record<string, string>)?.Range).toBe('bytes=0-1572863');
  });

  it('never cuts a 210s track early when only a 30s head slice is analyzed', () => {
    const headSlice = makeImpulseTrain(120, 30, 11025);
    const from = analyzePcmForAutomix('head-slice', headSlice, 11025, 210);
    expect(from.outroStartSec).toBeGreaterThanOrEqual(200);

    const to: TrackMixAnalysis = {
      trackId: 'next',
      bpm: 120,
      beatOffsetSec: 0,
      camelotKey: '8A',
      keyName: 'A minor',
      energy: 0.7,
      outroStartSec: 172,
      introEndSec: 15, // long intro should be capped so automix doesn't skip 15s
      durationSec: 180,
      analyzedAt: 1,
    };
    const plan = computeAutomixTransition(from, to, 'smooth');
    expect(plan.triggerAtSec).toBeGreaterThanOrEqual(190);
    expect(plan.entryAtSec).toBeLessThanOrEqual(8);
  });

  it('produces a safe tail crossfade fallback when streams cannot be decoded', () => {
    const fb = computeFallbackAutomixTransition('a', 200, 'b', 180, 'smooth');
    expect(fb.triggerAtSec).toBeGreaterThanOrEqual(185);
    expect(fb.triggerAtSec).toBeLessThan(200);
    expect(fb.entryAtSec).toBe(0);
    expect(fb.fadeDurationSec).toBe(7);
    expect(fb.tempoRate).toBe(1);
  });
});
