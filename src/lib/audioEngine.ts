import Hls from 'hls.js';
import type { EqPreset, Track } from '../types/models';

export const EQ_FREQUENCIES = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;

export const EQ_PRESETS: EqPreset[] = [
  { id: 'flat', name: 'Flat (Reference)', gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { id: 'audiophile', name: 'Audiophile Warmth', gains: [2.5, 2, 1, 0, -0.5, 0, 1, 2, 2.5, 2] },
  { id: 'bass', name: 'Deep Bass', gains: [6, 5, 3.5, 1.5, 0, -0.5, 0, 1, 1.5, 1] },
  { id: 'vocal', name: 'Vocal Clarity', gains: [-2, -1, 0, 1.5, 3, 4, 3.5, 1.5, 0, -1] },
  { id: 'electronic', name: 'Electronic', gains: [5, 4, 1.5, 0, -1.5, 1, 2.5, 3.5, 4.5, 4] },
  { id: 'acoustic', name: 'Acoustic Studio', gains: [1.5, 1, 0.5, 1, 1.5, 1, 1.5, 2, 2.5, 1.5] },
  { id: 'late-night', name: 'Late Night', gains: [3, 2, 0.5, -1, -1.5, 0, 1, 1.5, 1, -1] },
];

export interface AudioEngineSnapshot {
  isPlaying: boolean;
  currentTimeMs: number;
  durationMs: number;
  volume: number;
  muted: boolean;
  playbackRate: number;
  loading: boolean;
  error: string | null;
}

type Listener = (snapshot: AudioEngineSnapshot) => void;

export class MetroFuseAudioEngine {
  private audio: HTMLAudioElement;
  private ctx: AudioContext | null = null;
  private sourceNode: MediaElementAudioSourceNode | null = null;
  private filters: BiquadFilterNode[] = [];
  private gainNode: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private hls: Hls | null = null;
  private eqEnabled = true;
  private eqGains: number[] = EQ_PRESETS[0].gains.slice();
  private listeners = new Set<Listener>();
  private onEndedCallback: (() => void) | null = null;
  private currentBlobUrl: string | null = null;

  private snapshot: AudioEngineSnapshot = {
    isPlaying: false,
    currentTimeMs: 0,
    durationMs: 0,
    volume: 0.85,
    muted: false,
    playbackRate: 1,
    loading: false,
    error: null,
  };

  constructor() {
    this.audio = new Audio();
    this.audio.crossOrigin = 'anonymous';
    this.audio.preload = 'auto';
    this.audio.volume = this.snapshot.volume;

    this.audio.addEventListener('play', () => this.patch({ isPlaying: true, loading: false, error: null }));
    this.audio.addEventListener('pause', () => this.patch({ isPlaying: false }));
    this.audio.addEventListener('waiting', () => this.patch({ loading: true }));
    this.audio.addEventListener('canplay', () => this.patch({ loading: false }));
    this.audio.addEventListener('timeupdate', () => {
      this.patch({
        currentTimeMs: Math.round((this.audio.currentTime || 0) * 1000),
        durationMs: Number.isFinite(this.audio.duration) ? Math.round(this.audio.duration * 1000) : this.snapshot.durationMs,
      });
    });
    this.audio.addEventListener('loadedmetadata', () => {
      if (Number.isFinite(this.audio.duration)) {
        this.patch({ durationMs: Math.round(this.audio.duration * 1000) });
      }
    });
    this.audio.addEventListener('ended', () => {
      this.patch({ isPlaying: false });
      this.onEndedCallback?.();
    });
    this.audio.addEventListener('error', () => {
      this.patch({
        isPlaying: false,
        loading: false,
        error: 'Audio playback failed. The stream format or remote host may be unavailable.',
      });
    });
  }

  private ensureGraph() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    this.ctx = new AudioCtx();
    this.sourceNode = this.ctx.createMediaElementSource(this.audio);

    this.filters = EQ_FREQUENCIES.map((freq, idx) => {
      const filter = this.ctx!.createBiquadFilter();
      filter.type = idx === 0 ? 'lowshelf' : idx === EQ_FREQUENCIES.length - 1 ? 'highshelf' : 'peaking';
      filter.frequency.value = freq;
      filter.Q.value = 1.4;
      filter.gain.value = this.eqEnabled ? this.eqGains[idx] : 0;
      return filter;
    });

    this.gainNode = this.ctx.createGain();
    this.gainNode.gain.value = 1;

    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 256;
    this.analyser.smoothingTimeConstant = 0.82;

    let node: AudioNode = this.sourceNode;
    for (const filter of this.filters) {
      node.connect(filter);
      node = filter;
    }
    node.connect(this.gainNode);
    this.gainNode.connect(this.analyser);
    this.analyser.connect(this.ctx.destination);
  }

  private patch(next: Partial<AudioEngineSnapshot>) {
    this.snapshot = { ...this.snapshot, ...next };
    for (const listener of this.listeners) {
      listener(this.snapshot);
    }
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => this.listeners.delete(listener);
  }

  getSnapshot(): AudioEngineSnapshot {
    return this.snapshot;
  }

  setOnEnded(cb: () => void) {
    this.onEndedCallback = cb;
  }

  getAnalyser(): AnalyserNode | null {
    return this.analyser;
  }

  getContextSampleRate(): number | null {
    return this.ctx?.sampleRate ?? null;
  }

  setEqEnabled(enabled: boolean) {
    this.eqEnabled = enabled;
    this.filters.forEach((f, i) => {
      f.gain.value = enabled ? this.eqGains[i] : 0;
    });
  }

  setEqGains(gains: number[]) {
    this.eqGains = gains.slice(0, EQ_FREQUENCIES.length);
    this.filters.forEach((f, i) => {
      f.gain.value = this.eqEnabled ? (this.eqGains[i] ?? 0) : 0;
    });
  }

  async loadAndPlay(
    url: string,
    options?: {
      isHls?: boolean;
      revokePreviousBlob?: boolean;
      isBlobUrl?: boolean;
      durationHintMs?: number;
      useProxyForRemote?: boolean;
    },
  ) {
    this.ensureGraph();
    if (this.hls) {
      this.hls.destroy();
      this.hls = null;
    }
    if (this.currentBlobUrl && options?.revokePreviousBlob !== false) {
      URL.revokeObjectURL(this.currentBlobUrl);
      this.currentBlobUrl = null;
    }
    if (options?.isBlobUrl) {
      this.currentBlobUrl = url;
    }

    this.patch({
      loading: true,
      error: null,
      currentTimeMs: 0,
      durationMs: options?.durationHintMs ?? 0,
    });

    const isRemoteHttp = /^https?:\/\//i.test(url);
    const effectiveUrl =
      isRemoteHttp && options?.useProxyForRemote
        ? `/api/proxy?url=${encodeURIComponent(url)}`
        : url;

    const isHls = Boolean(options?.isHls || /\.m3u8(\?|$)/i.test(url));
    if (isHls && Hls.isSupported()) {
      this.hls = new Hls({ enableWorker: true });
      this.hls.loadSource(effectiveUrl);
      this.hls.attachMedia(this.audio);
      await new Promise<void>((resolve, reject) => {
        this.hls?.once(Hls.Events.MANIFEST_PARSED, () => resolve());
        this.hls?.once(Hls.Events.ERROR, (_ev, data) => {
          if (data.fatal) reject(new Error(data.details || 'HLS fatal error'));
        });
      });
    } else {
      this.audio.src = effectiveUrl;
      this.audio.load();
    }

    try {
      this.audio.playbackRate = this.snapshot.playbackRate;
      await this.audio.play();
      return true;
    } catch (err) {
      this.patch({
        loading: false,
        isPlaying: false,
        error: err instanceof Error ? err.message : 'Unable to start audio playback',
      });
      return false;
    }
  }

  /**
   * Seamlessly swaps the playing audio source to a higher-quality URL at the current timestamp.
   * Preloads metadata in the active element only after verifying a clean load, rolling back on failure.
   */
  async seamlessSwap(
    url: string,
    options?: { isHls?: boolean; durationHintMs?: number; useProxyForRemote?: boolean },
  ): Promise<boolean> {
    const prevSrc = this.audio.currentSrc || this.audio.src;
    if (!prevSrc) return false;
    const isHls = Boolean(options?.isHls || /\.m3u8(\?|$)/i.test(url));
    if (isHls) return false;

    const resumeSec = this.getPreciseTimeSec();
    const wasPlaying = !this.audio.paused;
    const prevRate = this.snapshot.playbackRate;
    const isRemoteHttp = /^https?:\/\//i.test(url);
    const effectiveUrl =
      isRemoteHttp && options?.useProxyForRemote
        ? `/api/proxy?url=${encodeURIComponent(url)}`
        : url;

    // Pre-probe the upgraded stream's first bytes via HEAD/Range or temp audio before interrupting current playback.
    const probe = new Audio();
    probe.crossOrigin = 'anonymous';
    probe.preload = 'auto';
    probe.src = effectiveUrl;
    const ready = await new Promise<boolean>((resolve) => {
      const done = (ok: boolean) => {
        clearTimeout(timer);
        probe.onloadeddata = null;
        probe.oncanplay = null;
        probe.onerror = null;
        probe.src = '';
        probe.load();
        resolve(ok);
      };
      const timer = window.setTimeout(() => done(false), 18000);
      probe.onloadeddata = () => done(true);
      probe.oncanplay = () => done(true);
      probe.onerror = () => done(false);
    });
    if (!ready) return false;

    const targetSec = Math.max(0, this.getPreciseTimeSec() || resumeSec);
    this.audio.src = effectiveUrl;
    this.audio.playbackRate = prevRate;
    const rollback = async () => {
      this.audio.src = prevSrc;
      this.audio.load();
      await new Promise<void>((res) => {
        const t = window.setTimeout(res, 4000);
        const done = () => {
          clearTimeout(t);
          this.audio.removeEventListener('loadedmetadata', done);
          this.audio.removeEventListener('error', done);
          res();
        };
        this.audio.addEventListener('loadedmetadata', done, { once: true });
        this.audio.addEventListener('error', done, { once: true });
      });
      if (Number.isFinite(this.audio.duration)) {
        this.audio.currentTime = Math.min(Math.max(0, this.getPreciseTimeSec() || targetSec), Math.max(0, this.audio.duration - 0.5));
      } else {
        this.audio.currentTime = Math.max(0, targetSec);
      }
      if (wasPlaying) await this.audio.play().catch(() => {});
    };

    try {
      await new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(() => reject(new Error('swap timeout')), 12000);
        let seeked = false;
        const cleanup = () => {
          clearTimeout(timer);
          this.audio.removeEventListener('loadedmetadata', onMeta);
          this.audio.removeEventListener('canplay', onCanPlay);
          this.audio.removeEventListener('error', onErr);
        };
        const onMeta = () => {
          if (seeked) return;
          seeked = true;
          if (Number.isFinite(this.audio.duration)) {
            this.audio.currentTime = Math.min(targetSec, Math.max(0, this.audio.duration - 0.5));
          } else {
            this.audio.currentTime = targetSec;
          }
        };
        const onCanPlay = () => {
          cleanup();
          resolve();
        };
        const onErr = () => {
          cleanup();
          reject(new Error('swap failed'));
        };
        this.audio.addEventListener('loadedmetadata', onMeta, { once: true });
        this.audio.addEventListener('canplay', onCanPlay, { once: true });
        this.audio.addEventListener('error', onErr, { once: true });
        this.audio.load();
      });
      if (wasPlaying) {
        await this.audio.play();
        // Watchdog: if the new FLAC stream freezes without advancing, roll back to the previous fast stream.
        const startPos = this.audio.currentTime;
        const alive = await new Promise<boolean>((resolve) => {
          const onTime = () => {
            if (this.audio.currentTime > startPos + 0.05) {
              cleanup();
              resolve(true);
            }
          };
          const cleanup = () => {
            clearTimeout(timer);
            this.audio.removeEventListener('timeupdate', onTime);
          };
          const timer = window.setTimeout(() => {
            cleanup();
            resolve(this.audio.paused || this.audio.currentTime > startPos + 0.05);
          }, 5000);
          this.audio.addEventListener('timeupdate', onTime);
        });
        if (!alive) {
          await rollback();
          return false;
        }
      }
      return true;
    } catch {
      // Roll back cleanly to the previous fast stream so playback never freezes.
      await rollback();
      return false;
    }
  }

  async play() {
    this.ensureGraph();
    if (!this.audio.src) return;
    await this.audio.play();
  }

  pause() {
    this.audio.pause();
  }

  stop() {
    this.audio.pause();
    this.audio.currentTime = 0;
    this.patch({ isPlaying: false, currentTimeMs: 0 });
  }

  seek(timeMs: number) {
    const sec = Math.max(0, timeMs / 1000);
    if (Number.isFinite(this.audio.duration)) {
      this.audio.currentTime = Math.min(sec, this.audio.duration);
    } else {
      this.audio.currentTime = sec;
    }
    this.patch({ currentTimeMs: Math.round(this.audio.currentTime * 1000) });
  }

  setVolume(volume: number) {
    const clamped = Math.min(1, Math.max(0, volume));
    this.audio.volume = clamped;
    this.audio.muted = clamped === 0;
    this.patch({ volume: clamped, muted: this.audio.muted });
  }

  getPreciseTimeSec(): number {
    return Number.isFinite(this.audio.currentTime) ? this.audio.currentTime : 0;
  }

  setPlaybackRate(rate: number) {
    const clamped = Math.min(2, Math.max(0.5, Number(rate) || 1));
    this.audio.playbackRate = clamped;
    this.patch({ playbackRate: clamped });
  }

  toggleMute() {
    this.audio.muted = !this.audio.muted;
    this.patch({ muted: this.audio.muted });
  }

  updateMediaSession(
    track: Track | null,
    handlers: {
      play: () => void;
      pause: () => void;
      next: () => void;
      prev: () => void;
      seek: (ms: number) => void;
    },
  ) {
    if (!('mediaSession' in navigator) || !track) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artist,
        album: track.album,
        artwork: track.artworkUrl
          ? [{ src: track.artworkUrl, sizes: '512x512', type: 'image/png' }]
          : [{ src: '/logo.svg', sizes: '512x512', type: 'image/svg+xml' }],
      });
      navigator.mediaSession.setActionHandler('play', handlers.play);
      navigator.mediaSession.setActionHandler('pause', handlers.pause);
      navigator.mediaSession.setActionHandler('nexttrack', handlers.next);
      navigator.mediaSession.setActionHandler('previoustrack', handlers.prev);
      navigator.mediaSession.setActionHandler('seekto', (details) => {
        if (typeof details.seekTime === 'number') handlers.seek(details.seekTime * 1000);
      });
    } catch {
      // Ignore unsupported Media Session action handlers
    }
  }
}

export const audioEngine = new MetroFuseAudioEngine();
