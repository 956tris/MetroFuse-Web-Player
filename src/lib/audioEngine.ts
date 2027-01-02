import Hls from 'hls.js';
import type { EqPreset, Track } from '../types/models';
import type { AutomixStyle, AutomixTransitionPlan } from './automixEngine';
import { buildProxyUrl, hostNeedsProxy, markHostNeedsProxy } from './corsProxy';

export { hostNeedsProxy, markHostNeedsProxy };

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
  swapping: boolean;
  error: string | null;
}

interface Deck {
  id: 'A' | 'B';
  audio: HTMLAudioElement;
  sourceNode: MediaElementAudioSourceNode | null;
  djFilter: BiquadFilterNode | null;
  gainNode: GainNode | null;
  hls: Hls | null;
  blobUrl: string | null;
  preloadedKey: string | null;
  loadUrl: string | null;
  loadOptions: { isHls?: boolean; isBlobUrl?: boolean; useProxyForRemote?: boolean } | null;
}

type Listener = (snapshot: AudioEngineSnapshot) => void;

export class MetroFuseAudioEngine {
  private decks: [Deck, Deck];
  private activeIdx: 0 | 1 = 0;
  private ctx: AudioContext | null = null;
  private filters: BiquadFilterNode[] = [];
  private compressor: DynamicsCompressorNode | null = null;
  private masterGain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;

  private eqEnabled = true;
  private eqGains: number[] = EQ_PRESETS[0].gains.slice();
  private normalizationEnabled = false;
  private crossfadeSec = 0;
  private gaplessEnabled = true;
  private automixEnabled = false;
  private automixStyle: AutomixStyle = 'smooth';
  private nextTransitionPlan: AutomixTransitionPlan | null = null;
  private tempoGlideTimer: number | null = null;
  private crossfading = false;
  private swapping = false;
  private swapGeneration = 0;

  private lastHiddenPatchMs = 0;
  private lastKnownTimeSec = 0;
  private netRetryCount = 0;
  private netRetryTimer: number | null = null;
  private stallWatchdogTimer: number | null = null;
  private lastProgressSec = 0;
  private recoveringStream = false;
  private onStreamRecoverCallback: ((resumeAtSec: number) => Promise<boolean>) | null = null;
  private stoppedByNetworkError = false;
  private activeLoadUrl: string | null = null;
  private activeLoadOptions: {
    isHls?: boolean;
    isBlobUrl?: boolean;
    useProxyForRemote?: boolean;
  } | null = null;

  private listeners = new Set<Listener>();
  private onEndedCallback: (() => void) | null = null;
  private onCrossfadeAdvanceCallback: (() => boolean) | null = null;

  private snapshot: AudioEngineSnapshot = {
    isPlaying: false,
    currentTimeMs: 0,
    durationMs: 0,
    volume: 0.85,
    muted: false,
    playbackRate: 1,
    loading: false,
    swapping: false,
    error: null,
  };

  constructor() {
    this.decks = [this.createDeck('A', 0), this.createDeck('B', 1)];
    this.decks[0].audio.volume = this.snapshot.volume;
    this.decks[1].audio.volume = this.snapshot.volume;

    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => {
        if (this.stoppedByNetworkError && this.activeLoadUrl && !this.swapping && !this.crossfading) {
          this.netRetryCount = 0;
          void this.retryActiveDeckFromLastPosition();
        }
      });
    }
  }

  private createDeck(id: 'A' | 'B', index: 0 | 1): Deck {
    const audio = new Audio();
    audio.crossOrigin = 'anonymous';
    audio.preload = 'metadata';
    audio.volume = this.snapshot.volume;

    const deck: Deck = {
      id,
      audio,
      sourceNode: null,
      djFilter: null,
      gainNode: null,
      hls: null,
      blobUrl: null,
      preloadedKey: null,
      loadUrl: null,
      loadOptions: null,
    };

    const isActive = () => this.activeIdx === index;

    audio.addEventListener('play', () => {
      if (!isActive() || this.swapping) return;
      this.patch({ isPlaying: true, loading: false, error: null });
    });
    audio.addEventListener('playing', () => {
      if (!isActive() || this.swapping) return;
      this.netRetryCount = 0;
      this.stoppedByNetworkError = false;
      this.clearNetRetryTimer();
      this.clearStallWatchdog();
      this.patch({ isPlaying: true, loading: false, error: null });
    });
    audio.addEventListener('pause', () => {
      if (!isActive() || this.swapping) return;
      this.clearStallWatchdog();
      this.patch({ isPlaying: false });
    });
    audio.addEventListener('waiting', () => {
      if (!isActive() || this.swapping) return;
      this.armStallWatchdog();
      this.patch({ loading: true });
    });
    audio.addEventListener('stalled', () => {
      if (!isActive() || this.swapping || audio.paused) return;
      this.armStallWatchdog();
    });
    audio.addEventListener('canplay', () => {
      if (!isActive() || this.swapping) return;
      this.netRetryCount = 0;
      this.stoppedByNetworkError = false;
      this.patch({ loading: false });
    });
    audio.addEventListener('timeupdate', () => {
      if (!isActive() || this.swapping) return;
      const curSec = audio.currentTime || 0;
      if (curSec > 0) {
        if (Math.abs(curSec - this.lastProgressSec) > 0.15) {
          this.lastProgressSec = curSec;
          this.clearStallWatchdog();
        }
        this.lastKnownTimeSec = curSec;
      }
      const curMs = Math.round(curSec * 1000);
      const durMs = Number.isFinite(audio.duration) ? Math.round(audio.duration * 1000) : this.snapshot.durationMs;

      if (typeof document !== 'undefined' && document.hidden) {
        const now = Date.now();
        if (now - this.lastHiddenPatchMs >= 1000) {
          this.lastHiddenPatchMs = now;
          this.patch({ currentTimeMs: curMs, durationMs: durMs });
        }
      } else {
        this.patch({ currentTimeMs: curMs, durationMs: durMs });
      }

      // Trigger automatic automix or fixed crossfade transition when approaching cue with a preloaded standby deck
      if (!this.crossfading && this.standby.preloadedKey) {
        if (this.automixEnabled && this.nextTransitionPlan) {
          if (curMs >= this.nextTransitionPlan.triggerAtSec * 1000 && durMs > 4000) {
            this.triggerCrossfadeToStandby();
          }
        } else if (
          this.crossfadeSec > 0 &&
          durMs > (this.crossfadeSec + 3) * 1000 &&
          durMs - curMs <= this.crossfadeSec * 1000
        ) {
          this.triggerCrossfadeToStandby();
        }
      }
    });
    audio.addEventListener('loadedmetadata', () => {
      if (!isActive() || this.swapping) return;
      if (Number.isFinite(audio.duration)) {
        this.patch({ durationMs: Math.round(audio.duration * 1000) });
      }
    });
    audio.addEventListener('ended', () => {
      if (!isActive() || this.swapping || this.crossfading) return;
      this.clearStallWatchdog();
      if (this.gaplessEnabled && this.standby.preloadedKey) {
        this.triggerGaplessAdvance();
        return;
      }
      this.patch({ isPlaying: false });
      this.onEndedCallback?.();
    });
    audio.addEventListener('error', () => {
      if (!isActive() || this.swapping || this.crossfading) return;
      const err = audio.error;
      const host = (() => { try { return this.activeLoadUrl ? new URL(this.activeLoadUrl).hostname : 'none'; } catch { return 'invalid'; } })();
      const bufEnd = audio.buffered.length > 0 ? audio.buffered.end(audio.buffered.length - 1) : 0;
      console.warn('[AudioEngine] media_error', {
        code: err?.code ?? null,
        msg: err?.message ?? '',
        readyState: audio.readyState,
        networkState: audio.networkState,
        currentTimeSec: Number((audio.currentTime || 0).toFixed(2)),
        bufferedEndSec: Number(bufEnd.toFixed(2)),
        urlHost: host,
      });
      this.clearStallWatchdog();
      this.handleNetworkFailure();
    });

    return deck;
  }

  private get active(): Deck {
    return this.decks[this.activeIdx];
  }

  private get standby(): Deck {
    return this.decks[this.activeIdx === 0 ? 1 : 0];
  }

  private get standbyIdx(): 0 | 1 {
    return this.activeIdx === 0 ? 1 : 0;
  }

  private ensureGraph() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }
    const AudioCtx =
      window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    this.ctx = new AudioCtx();

    this.filters = EQ_FREQUENCIES.map((freq, idx) => {
      const filter = this.ctx!.createBiquadFilter();
      filter.type = idx === 0 ? 'lowshelf' : idx === EQ_FREQUENCIES.length - 1 ? 'highshelf' : 'peaking';
      filter.frequency.value = freq;
      filter.Q.value = 1.4;
      filter.gain.value = this.eqEnabled ? this.eqGains[idx] : 0;
      return filter;
    });

    // Transparent loudness leveling (bypassed via neutral threshold/ratio when disabled)
    this.compressor = this.ctx.createDynamicsCompressor();
    this.applyNormalizationParams();

    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.normalizationEnabled ? 1.15 : 1.0;

    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 256;
    this.analyser.smoothingTimeConstant = 0.82;

    // Chain: deckA/B -> djFilterA/B -> deckGainA/B -> 10-band EQ -> compressor -> masterGain -> analyser -> destination
    const eqInput = this.filters[0];
    for (let i = 0; i < this.decks.length; i++) {
      const deck = this.decks[i];
      deck.sourceNode = this.ctx.createMediaElementSource(deck.audio);
      deck.djFilter = this.ctx.createBiquadFilter();
      deck.djFilter.type = 'allpass';
      deck.djFilter.frequency.value = 1000;
      deck.djFilter.Q.value = 0.707;
      deck.gainNode = this.ctx.createGain();
      deck.gainNode.gain.value = i === this.activeIdx ? 1 : 0;
      deck.sourceNode.connect(deck.djFilter);
      deck.djFilter.connect(deck.gainNode);
      deck.gainNode.connect(eqInput);
    }

    let node: AudioNode = eqInput;
    for (let i = 1; i < this.filters.length; i++) {
      node.connect(this.filters[i]);
      node = this.filters[i];
    }
    node.connect(this.compressor);
    this.compressor.connect(this.masterGain);
    this.masterGain.connect(this.analyser);
    this.analyser.connect(this.ctx.destination);
  }

  private applyNormalizationParams() {
    if (!this.compressor || !this.ctx) return;
    const now = this.ctx.currentTime;
    if (this.normalizationEnabled) {
      this.compressor.threshold.setValueAtTime(-18, now);
      this.compressor.knee.setValueAtTime(16, now);
      this.compressor.ratio.setValueAtTime(3.2, now);
      this.compressor.attack.setValueAtTime(0.015, now);
      this.compressor.release.setValueAtTime(0.22, now);
    } else {
      this.compressor.threshold.setValueAtTime(0, now);
      this.compressor.knee.setValueAtTime(0, now);
      this.compressor.ratio.setValueAtTime(1, now);
      this.compressor.attack.setValueAtTime(0.003, now);
      this.compressor.release.setValueAtTime(0.25, now);
    }
    if (this.masterGain) {
      this.masterGain.gain.setTargetAtTime(this.normalizationEnabled ? 1.15 : 1.0, now, 0.05);
    }
  }

  private patch(next: Partial<AudioEngineSnapshot>) {
    this.snapshot = { ...this.snapshot, ...next };
    for (const listener of this.listeners) {
      listener(this.snapshot);
    }
  }

  private resetDeckFilter(deck: Deck) {
    if (!deck.djFilter || !this.ctx) return;
    const now = this.ctx.currentTime;
    deck.djFilter.frequency.cancelScheduledValues(now);
    deck.djFilter.type = 'allpass';
    deck.djFilter.frequency.setValueAtTime(1000, now);
    deck.djFilter.Q.setValueAtTime(0.707, now);
  }

  private clearTempoGlide() {
    if (this.tempoGlideTimer !== null) {
      window.clearInterval(this.tempoGlideTimer);
      this.tempoGlideTimer = null;
    }
  }

  private clearNetRetryTimer() {
    if (this.netRetryTimer !== null) {
      window.clearTimeout(this.netRetryTimer);
      this.netRetryTimer = null;
    }
  }

  private clearStallWatchdog() {
    if (this.stallWatchdogTimer !== null) {
      window.clearTimeout(this.stallWatchdogTimer);
      this.stallWatchdogTimer = null;
    }
  }

  private armStallWatchdog() {
    const rawUrl = this.activeLoadUrl;
    const isRemoteHttp = Boolean(rawUrl && /^https?:\/\//i.test(rawUrl) && !this.activeLoadOptions?.isBlobUrl);
    if (!isRemoteHttp || this.swapping || this.crossfading || this.recoveringStream) return;
    if (this.stallWatchdogTimer !== null) return;
    this.stallWatchdogTimer = window.setTimeout(() => {
      this.stallWatchdogTimer = null;
      if (this.swapping || this.crossfading || this.recoveringStream) return;
      if (this.active.audio.paused) return;
      const a = this.active.audio;
      const host = (() => { try { return this.activeLoadUrl ? new URL(this.activeLoadUrl).hostname : 'none'; } catch { return 'invalid'; } })();
      const bufEnd = a.buffered.length > 0 ? a.buffered.end(a.buffered.length - 1) : 0;
      console.warn('[AudioEngine] stall_watchdog_fired', {
        readyState: a.readyState,
        networkState: a.networkState,
        currentTimeSec: Number((a.currentTime || 0).toFixed(2)),
        bufferedEndSec: Number(bufEnd.toFixed(2)),
        urlHost: host,
      });
      this.handleNetworkFailure();
    }, 5000);
  }

  private withWorkerRetryParam(rawUrl: string): string {
    try {
      const parsed = new URL(rawUrl);
      const isWorkerMedia = parsed.hostname.endsWith('.workers.dev') && parsed.pathname.includes('/media/');
      if (!isWorkerMedia) return rawUrl;
      parsed.searchParams.set('_retry', String(Date.now()));
      return parsed.toString();
    } catch {
      return rawUrl;
    }
  }

  private handleNetworkFailure() {
    const rawUrl = this.activeLoadUrl;
    const isRemoteHttp = Boolean(rawUrl && /^https?:\/\//i.test(rawUrl) && !this.activeLoadOptions?.isBlobUrl);
    if (isRemoteHttp && this.netRetryCount < 1) {
      this.netRetryCount += 1;
      this.stoppedByNetworkError = true;
      this.clearNetRetryTimer();
      this.patch({ loading: true, error: null });
      console.warn('[AudioEngine] retry_attempt_1_fresh_relay', {
        resumeAtSec: Number(Math.max(0, this.lastKnownTimeSec).toFixed(2)),
      });
      this.netRetryTimer = window.setTimeout(() => {
        this.netRetryTimer = null;
        void this.retryActiveDeckFromLastPosition(true);
      }, 150);
      return;
    }
    if (isRemoteHttp && this.netRetryCount < 2 && this.onStreamRecoverCallback) {
      this.netRetryCount += 1;
      this.stoppedByNetworkError = true;
      this.clearNetRetryTimer();
      this.patch({ loading: true, error: null });
      const resumeAtSec = Math.max(0, this.lastKnownTimeSec);
      console.warn('[AudioEngine] retry_attempt_2_reresolve', {
        resumeAtSec: Number(resumeAtSec.toFixed(2)),
      });
      this.netRetryTimer = window.setTimeout(() => {
        this.netRetryTimer = null;
        if (this.swapping || this.crossfading || this.recoveringStream) return;
        this.recoveringStream = true;
        void this.onStreamRecoverCallback?.(resumeAtSec)
          .then((ok) => {
            if (ok) {
              this.netRetryCount = 0;
              this.stoppedByNetworkError = false;
            } else {
              this.patch({
                isPlaying: false,
                loading: false,
                error: 'Audio playback failed. The stream format or remote host may be unavailable.',
              });
            }
          })
          .catch(() => {
            this.patch({
              isPlaying: false,
              loading: false,
              error: 'Audio playback failed. The stream format or remote host may be unavailable.',
            });
          })
          .finally(() => {
            this.recoveringStream = false;
          });
      }, 1200);
      return;
    }
    if (isRemoteHttp) {
      this.stoppedByNetworkError = true;
    }
    this.patch({
      isPlaying: false,
      loading: false,
      error: 'Audio playback failed. The stream format or remote host may be unavailable.',
    });
  }

  setStreamRecoverCallback(cb: ((resumeAtSec: number) => Promise<boolean>) | null) {
    this.onStreamRecoverCallback = cb;
  }

  private async retryActiveDeckFromLastPosition(forceFreshRelay = false) {
    const rawUrl = this.activeLoadUrl;
    if (!rawUrl || this.swapping || this.crossfading) return;
    const url = forceFreshRelay ? this.withWorkerRetryParam(rawUrl) : rawUrl;
    const resumeAtSec = Math.max(0, this.lastKnownTimeSec);
    const deck = this.active;
    const opts = this.activeLoadOptions ?? undefined;
    try {
      this.patch({ loading: true, error: null });
      await this.loadDeck(deck, url, { ...opts, revokePreviousBlob: false });
      deck.audio.volume = this.snapshot.volume;
      deck.audio.muted = this.snapshot.muted;
      deck.audio.playbackRate = this.snapshot.playbackRate;
      if (resumeAtSec > 0) {
        const applySeek = () => {
          if (Number.isFinite(deck.audio.duration)) {
            deck.audio.currentTime = Math.min(resumeAtSec, Math.max(0, deck.audio.duration - 0.5));
          } else {
            deck.audio.currentTime = resumeAtSec;
          }
        };
        if (deck.audio.readyState >= 1) {
          applySeek();
        } else {
          deck.audio.addEventListener('loadedmetadata', applySeek, { once: true });
        }
      }
      await deck.audio.play();
      this.stoppedByNetworkError = false;
    } catch {
      // Subsequent error event (if any) handles backoff or surfacing the final error.
    }
  }

  private clearDeckMedia(deck: Deck, revokeBlob = true) {
    if (deck.hls) {
      deck.hls.destroy();
      deck.hls = null;
    }
    deck.preloadedKey = null;
    if (deck.blobUrl && revokeBlob) {
      URL.revokeObjectURL(deck.blobUrl);
      deck.blobUrl = null;
    }
    this.resetDeckFilter(deck);
    deck.audio.pause();
    deck.audio.removeAttribute('src');
    deck.audio.load();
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

  /** Called right when a preloaded gapless/crossfade transition promotes standby -> active. */
  setOnCrossfadeAdvance(cb: () => boolean) {
    this.onCrossfadeAdvanceCallback = cb;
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

  setNormalizationEnabled(enabled: boolean) {
    this.normalizationEnabled = enabled;
    this.applyNormalizationParams();
  }

  setCrossfadeSeconds(seconds: number) {
    this.crossfadeSec = Math.max(0, Math.min(12, Math.round(seconds)));
  }

  setGaplessEnabled(enabled: boolean) {
    this.gaplessEnabled = enabled;
  }

  setAutomixEnabled(enabled: boolean) {
    this.automixEnabled = enabled;
    if (!enabled) {
      this.nextTransitionPlan = null;
      this.clearTempoGlide();
      this.resetDeckFilter(this.decks[0]);
      this.resetDeckFilter(this.decks[1]);
    }
  }

  setAutomixStyle(style: AutomixStyle) {
    this.automixStyle = style;
  }

  setNextTransitionPlan(plan: AutomixTransitionPlan | null) {
    this.nextTransitionPlan = plan;
  }

  getAutomixState(): {
    enabled: boolean;
    style: AutomixStyle;
    nextPlan: AutomixTransitionPlan | null;
  } {
    return {
      enabled: this.automixEnabled,
      style: this.automixStyle,
      nextPlan: this.nextTransitionPlan,
    };
  }

  private resolveEffectiveUrl(url: string, useProxyForRemote?: boolean): string {
    const isRemoteHttp = /^https?:\/\//i.test(url);
    return isRemoteHttp && useProxyForRemote && hostNeedsProxy(url)
      ? buildProxyUrl(url)
      : url;
  }

  private async loadDeck(
    deck: Deck,
    url: string,
    options?: {
      isHls?: boolean;
      revokePreviousBlob?: boolean;
      isBlobUrl?: boolean;
      useProxyForRemote?: boolean;
    },
  ): Promise<void> {
    if (deck.hls) {
      deck.hls.destroy();
      deck.hls = null;
    }
    if (deck.blobUrl && options?.revokePreviousBlob !== false) {
      URL.revokeObjectURL(deck.blobUrl);
      deck.blobUrl = null;
    }
    if (options?.isBlobUrl) {
      deck.blobUrl = url;
    }
    const effectiveUrl = this.resolveEffectiveUrl(url, options?.useProxyForRemote);
    const isHls = Boolean(options?.isHls || /\.m3u8(\?|$)/i.test(url));
    if (isHls && Hls.isSupported()) {
      deck.hls = new Hls({
        enableWorker: true,
        backBufferLength: 15,
        maxBufferLength: 20,
        maxMaxBufferLength: 40,
        maxBufferSize: 20 * 1000 * 1000,
      });
      deck.hls.loadSource(effectiveUrl);
      deck.hls.attachMedia(deck.audio);
      await new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(() => reject(new Error('HLS load timeout')), 12_000);
        deck.hls?.once(Hls.Events.MANIFEST_PARSED, () => {
          clearTimeout(timer);
          resolve();
        });
        deck.hls?.once(Hls.Events.ERROR, (_ev, data) => {
          if (data.fatal) {
            clearTimeout(timer);
            reject(new Error(data.details || 'HLS fatal error'));
          }
        });
      });
    } else {
      deck.audio.src = effectiveUrl;
      deck.audio.load();
    }
  }

  /** Preload the next queue track on the standby deck for instant gapless or crossfade transitions. */
  async preloadNext(
    key: string,
    url: string,
    options?: { isHls?: boolean; isBlobUrl?: boolean; useProxyForRemote?: boolean },
  ): Promise<boolean> {
    if (this.swapping || this.crossfading) return false;
    const deck = this.standby;
    if (deck.preloadedKey === key) return true;
    try {
      this.ensureGraph();
      deck.audio.preload = 'auto';
      await this.loadDeck(deck, url, { ...options, revokePreviousBlob: true });
      deck.loadUrl = url;
      deck.loadOptions = options ?? null;
      deck.audio.currentTime = 0;
      deck.audio.volume = this.snapshot.volume;
      deck.audio.muted = this.snapshot.muted;
      deck.audio.playbackRate = this.snapshot.playbackRate;
      if (deck.gainNode && this.ctx) {
        deck.gainNode.gain.setValueAtTime(0, this.ctx.currentTime);
      }
      deck.preloadedKey = key;
      return true;
    } catch {
      deck.preloadedKey = null;
      return false;
    }
  }

  clearPreload() {
    if (!this.crossfading && !this.swapping && this.standby.preloadedKey) {
      this.clearDeckMedia(this.standby, true);
    }
  }

  private triggerGaplessAdvance() {
    const incoming = this.standby;
    const outgoing = this.active;
    const incomingIdx = this.standbyIdx;
    if (!this.onCrossfadeAdvanceCallback?.()) {
      this.patch({ isPlaying: false });
      this.onEndedCallback?.();
      return;
    }
    if (this.ctx && incoming.gainNode && outgoing.gainNode) {
      const now = this.ctx.currentTime;
      incoming.gainNode.gain.setValueAtTime(1, now);
      outgoing.gainNode.gain.setValueAtTime(0, now);
    }
    incoming.audio.playbackRate = this.snapshot.playbackRate;
    incoming.preloadedKey = null;
    this.activeIdx = incomingIdx;
    this.clearNetRetryTimer();
    this.netRetryCount = 0;
    this.lastKnownTimeSec = 0;
    this.stoppedByNetworkError = false;
    this.activeLoadUrl = incoming.loadUrl;
    this.activeLoadOptions = incoming.loadOptions;
    void incoming.audio.play().catch(() => {});
    this.clearDeckMedia(outgoing, true);
    this.patch({ isPlaying: true, currentTimeMs: 0, loading: false, error: null });
  }

  private triggerCrossfadeToStandby() {
    if (this.crossfading || !this.standby.preloadedKey) return;
    const outgoing = this.active;
    const incoming = this.standby;
    const incomingIdx = this.standbyIdx;
    const plan = this.automixEnabled ? this.nextTransitionPlan : null;
    if (!this.onCrossfadeAdvanceCallback?.()) return;

    this.crossfading = true;
    this.nextTransitionPlan = null;
    this.clearTempoGlide();

    const style = plan?.style ?? this.automixStyle;
    const fadeSec = plan
      ? Math.max(1.5, plan.fadeDurationSec)
      : Math.max(0.5, this.crossfadeSec);
    const entrySec = plan ? Math.max(0, plan.entryAtSec) : 0;
    const baseRate = this.snapshot.playbackRate;
    const startRate = plan ? Math.max(0.5, Math.min(2, baseRate * plan.tempoRate)) : baseRate;

    if (this.ctx?.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    incoming.audio.volume = this.snapshot.volume;
    incoming.audio.muted = this.snapshot.muted;
    if (Number.isFinite(incoming.audio.duration)) {
      incoming.audio.currentTime = Math.min(entrySec, Math.max(0, incoming.audio.duration - 1));
    } else {
      incoming.audio.currentTime = entrySec;
    }
    incoming.audio.playbackRate = startRate;
    incoming.preloadedKey = null;

    if (this.ctx && outgoing.gainNode && incoming.gainNode) {
      const now = this.ctx.currentTime;
      // Equal-power cos/sin gain curves prevent the mid-fade volume dip
      const curveLen = 32;
      const outCurve = new Float32Array(curveLen);
      const inCurve = new Float32Array(curveLen);
      const startGain = Math.max(0, Math.min(1, outgoing.gainNode.gain.value || 1));
      for (let i = 0; i < curveLen; i++) {
        const t = i / (curveLen - 1);
        outCurve[i] = Math.cos(t * Math.PI * 0.5) * startGain;
        inCurve[i] = Math.sin(t * Math.PI * 0.5);
      }

      outgoing.gainNode.gain.cancelScheduledValues(now);
      incoming.gainNode.gain.cancelScheduledValues(now);
      outgoing.gainNode.gain.setValueCurveAtTime(outCurve, now, fadeSec);
      incoming.gainNode.gain.setValueCurveAtTime(inCurve, now, fadeSec);

      // Club style: DJ bass-swap filter sweep during the overlap
      if (this.automixEnabled && style === 'club' && outgoing.djFilter && incoming.djFilter) {
        outgoing.djFilter.frequency.cancelScheduledValues(now);
        outgoing.djFilter.type = 'highpass';
        outgoing.djFilter.Q.setValueAtTime(0.75, now);
        outgoing.djFilter.frequency.setValueAtTime(20, now);
        outgoing.djFilter.frequency.exponentialRampToValueAtTime(420, now + fadeSec * 0.85);

        incoming.djFilter.frequency.cancelScheduledValues(now);
        incoming.djFilter.type = 'lowpass';
        incoming.djFilter.Q.setValueAtTime(0.75, now);
        incoming.djFilter.frequency.setValueAtTime(300, now);
        incoming.djFilter.frequency.exponentialRampToValueAtTime(20000, now + fadeSec * 0.85);
      }
    }

    this.activeIdx = incomingIdx;
    this.clearNetRetryTimer();
    this.netRetryCount = 0;
    this.lastKnownTimeSec = entrySec;
    this.stoppedByNetworkError = false;
    this.activeLoadUrl = incoming.loadUrl;
    this.activeLoadOptions = incoming.loadOptions;
    void incoming.audio.play().catch(() => {});
    this.patch({ isPlaying: true, currentTimeMs: Math.round(entrySec * 1000), loading: false, error: null });

    // Smoothly glide incoming playbackRate back to target rate over second half of mix
    if (Math.abs(startRate - baseRate) > 0.002) {
      const delayMs = Math.round(fadeSec * 500);
      const glideMs = Math.max(800, Math.round(fadeSec * 500));
      const steps = 16;
      const stepMs = Math.max(40, Math.round(glideMs / steps));
      let step = 0;
      window.setTimeout(() => {
        if (this.active !== incoming) return;
        this.clearTempoGlide();
        this.tempoGlideTimer = window.setInterval(() => {
          step++;
          const t = Math.min(1, step / steps);
          incoming.audio.playbackRate = startRate + (this.snapshot.playbackRate - startRate) * t;
          if (t >= 1 || this.active !== incoming) {
            incoming.audio.playbackRate = this.snapshot.playbackRate;
            this.clearTempoGlide();
          }
        }, stepMs);
      }, delayMs);
    }

    window.setTimeout(() => {
      this.clearDeckMedia(outgoing, true);
      this.resetDeckFilter(incoming);
      this.crossfading = false;
    }, Math.round(fadeSec * 1000) + 120);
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
    this.swapGeneration++;
    this.swapping = false;
    this.crossfading = false;
    this.clearTempoGlide();
    this.clearNetRetryTimer();
    this.netRetryCount = 0;
    this.lastKnownTimeSec = 0;
    this.stoppedByNetworkError = false;
    this.activeLoadUrl = url;
    this.activeLoadOptions = {
      isHls: options?.isHls,
      isBlobUrl: options?.isBlobUrl,
      useProxyForRemote: options?.useProxyForRemote,
    };
    this.nextTransitionPlan = null;
    this.ensureGraph();
    this.resetDeckFilter(this.active);
    this.clearDeckMedia(this.standby, true);

    const deck = this.active;
    if (this.ctx && deck.gainNode && this.standby.gainNode) {
      const now = this.ctx.currentTime;
      deck.gainNode.gain.cancelScheduledValues(now);
      this.standby.gainNode.gain.cancelScheduledValues(now);
      deck.gainNode.gain.setValueAtTime(1, now);
      this.standby.gainNode.gain.setValueAtTime(0, now);
    }

    this.patch({
      loading: true,
      swapping: false,
      error: null,
      currentTimeMs: 0,
      durationMs: options?.durationHintMs ?? 0,
    });

    try {
      await this.loadDeck(deck, url, options);
      deck.audio.volume = this.snapshot.volume;
      deck.audio.muted = this.snapshot.muted;
      deck.audio.playbackRate = this.snapshot.playbackRate;
      await deck.audio.play();
      return true;
    } catch (err) {
      // Direct-first CORS auto-fallback: only proxy if direct playback failed and host isn't excluded.
      if (options?.useProxyForRemote && /^https?:\/\//i.test(url) && !hostNeedsProxy(url) && markHostNeedsProxy(url)) {
        try {
          await this.loadDeck(deck, url, options);
          deck.audio.volume = this.snapshot.volume;
          deck.audio.muted = this.snapshot.muted;
          deck.audio.playbackRate = this.snapshot.playbackRate;
          await deck.audio.play();
          return true;
        } catch (retryErr) {
          err = retryErr;
        }
      }
      this.patch({
        loading: false,
        isPlaying: false,
        error: err instanceof Error ? err.message : 'Unable to start audio playback',
      });
      return false;
    }
  }

  /**
   * True dual-deck seamless source upgrade:
   * - Loads the higher-quality URL directly into the muted standby deck while the active deck keeps playing untouched.
   * - Seeks standby to the active deck's live timestamp, waits for `canplay` + advancing frames,
   *   then smoothly crossfades Deck A <-> Deck B over 120ms with ZERO pause, ZERO time dip, and ZERO lyrics glitch!
   */
  async seamlessSwap(
    url: string,
    options?: { isHls?: boolean; durationHintMs?: number; useProxyForRemote?: boolean },
  ): Promise<boolean> {
    const outgoing = this.active;
    const incoming = this.standby;
    const incomingIdx = this.standbyIdx;
    if (!outgoing.audio.src && !outgoing.audio.currentSrc) return false;
    const isHls = Boolean(options?.isHls || /\.m3u8(\?|$)/i.test(url));
    if (isHls) return false;
    if (this.crossfading || this.swapping) return false;

    const mySwap = ++this.swapGeneration;
    const wasPlaying = !outgoing.audio.paused;
    const prevRate = this.snapshot.playbackRate;

    this.ensureGraph();
    this.swapping = true;
    this.patch({ swapping: true });

    const abortSwap = () => {
      if (this.swapGeneration === mySwap) {
        this.clearDeckMedia(incoming, true);
        if (this.ctx && outgoing.gainNode && incoming.gainNode) {
          const now = this.ctx.currentTime;
          outgoing.gainNode.gain.setValueAtTime(1, now);
          incoming.gainNode.gain.setValueAtTime(0, now);
        }
        this.swapping = false;
        this.patch({ swapping: false });
      }
      return false;
    };

    try {
      await this.loadDeck(incoming, url, { ...options, revokePreviousBlob: true });
      if (this.swapGeneration !== mySwap) return false;

      incoming.audio.volume = this.snapshot.volume;
      incoming.audio.muted = this.snapshot.muted;
      incoming.audio.playbackRate = prevRate;
      if (this.ctx && incoming.gainNode) {
        incoming.gainNode.gain.setValueAtTime(0, this.ctx.currentTime);
      }

      // Wait for metadata, seek to live position + small head start, then wait for `canplay`
      await new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(() => reject(new Error('swap prepare timeout')), 18_000);
        let seeked = false;
        const cleanup = () => {
          clearTimeout(timer);
          incoming.audio.removeEventListener('loadedmetadata', onMeta);
          incoming.audio.removeEventListener('canplay', onCanPlay);
          incoming.audio.removeEventListener('error', onErr);
        };
        const onMeta = () => {
          if (seeked) return;
          seeked = true;
          const liveSec = Math.max(0, outgoing.audio.currentTime || 0) + (wasPlaying ? 0.12 : 0);
          if (Number.isFinite(incoming.audio.duration)) {
            incoming.audio.currentTime = Math.min(liveSec, Math.max(0, incoming.audio.duration - 0.5));
          } else {
            incoming.audio.currentTime = liveSec;
          }
        };
        const onCanPlay = () => {
          cleanup();
          resolve();
        };
        const onErr = () => {
          cleanup();
          reject(new Error('swap load error'));
        };
        incoming.audio.addEventListener('loadedmetadata', onMeta, { once: true });
        incoming.audio.addEventListener('canplay', onCanPlay, { once: true });
        incoming.audio.addEventListener('error', onErr, { once: true });
      });

      if (this.swapGeneration !== mySwap) return false;

      if (wasPlaying) {
        // Align standby deck precisely to outgoing deck's live position before unmuting
        const targetNow = Math.max(0, outgoing.audio.currentTime || 0);
        if (Math.abs(incoming.audio.currentTime - targetNow) > 0.25) {
          incoming.audio.currentTime = Number.isFinite(incoming.audio.duration)
            ? Math.min(targetNow, Math.max(0, incoming.audio.duration - 0.5))
            : targetNow;
        }
        await incoming.audio.play();
        // Verify standby actually advances before fading over
        const startPos = incoming.audio.currentTime;
        const advancing = await new Promise<boolean>((resolve) => {
          const onTime = () => {
            if (incoming.audio.currentTime > startPos + 0.04) {
              cleanup();
              resolve(true);
            }
          };
          const cleanup = () => {
            clearTimeout(timer);
            incoming.audio.removeEventListener('timeupdate', onTime);
          };
          const timer = window.setTimeout(() => {
            cleanup();
            resolve(incoming.audio.currentTime > startPos + 0.04);
          }, 4000);
          incoming.audio.addEventListener('timeupdate', onTime);
        });
        if (!advancing || this.swapGeneration !== mySwap) return abortSwap();
      }

      // Micro-crossfade 120ms for completely click-free, zero-stutter handoff
      if (this.ctx && outgoing.gainNode && incoming.gainNode) {
        const now = this.ctx.currentTime;
        const fade = wasPlaying ? 0.12 : 0.01;
        outgoing.gainNode.gain.cancelScheduledValues(now);
        incoming.gainNode.gain.cancelScheduledValues(now);
        outgoing.gainNode.gain.setValueAtTime(1, now);
        outgoing.gainNode.gain.linearRampToValueAtTime(0, now + fade);
        incoming.gainNode.gain.setValueAtTime(0, now);
        incoming.gainNode.gain.linearRampToValueAtTime(1, now + fade);
        if (wasPlaying) {
          await new Promise<void>((r) => window.setTimeout(r, Math.round(fade * 1000) + 20));
        }
      }

      if (this.swapGeneration !== mySwap) return abortSwap();

      this.activeIdx = incomingIdx;
      this.clearDeckMedia(outgoing, true);
      this.clearNetRetryTimer();
      this.netRetryCount = 0;
      this.stoppedByNetworkError = false;
      this.activeLoadUrl = url;
      this.activeLoadOptions = {
        isHls: options?.isHls,
        isBlobUrl: false,
        useProxyForRemote: options?.useProxyForRemote,
      };
      this.lastKnownTimeSec = incoming.audio.currentTime || 0;
      this.swapping = false;
      this.patch({
        swapping: false,
        currentTimeMs: Math.round((incoming.audio.currentTime || 0) * 1000),
        durationMs: Number.isFinite(incoming.audio.duration)
          ? Math.round(incoming.audio.duration * 1000)
          : this.snapshot.durationMs,
        isPlaying: !incoming.audio.paused,
        loading: false,
      });
      return true;
    } catch {
      return abortSwap();
    }
  }

  async play() {
    this.ensureGraph();
    if (!this.active.audio.src) return;
    await this.active.audio.play();
  }

  pause() {
    this.active.audio.pause();
  }

  stop() {
    this.swapGeneration++;
    this.swapping = false;
    this.crossfading = false;
    this.clearTempoGlide();
    this.clearNetRetryTimer();
    this.netRetryCount = 0;
    this.lastKnownTimeSec = 0;
    this.stoppedByNetworkError = false;
    this.activeLoadUrl = null;
    this.activeLoadOptions = null;
    this.nextTransitionPlan = null;
    this.resetDeckFilter(this.active);
    this.active.audio.pause();
    this.active.audio.currentTime = 0;
    this.clearDeckMedia(this.standby, true);
    this.patch({ isPlaying: false, swapping: false, currentTimeMs: 0 });
  }

  seek(timeMs: number) {
    const sec = Math.max(0, timeMs / 1000);
    if (Number.isFinite(this.active.audio.duration)) {
      this.active.audio.currentTime = Math.min(sec, this.active.audio.duration);
    } else {
      this.active.audio.currentTime = sec;
    }
    this.patch({ currentTimeMs: Math.round(this.active.audio.currentTime * 1000) });
  }

  setVolume(volume: number) {
    const clamped = Math.min(1, Math.max(0, volume));
    this.decks[0].audio.volume = clamped;
    this.decks[1].audio.volume = clamped;
    this.decks[0].audio.muted = clamped === 0;
    this.decks[1].audio.muted = clamped === 0;
    this.patch({ volume: clamped, muted: clamped === 0 });
  }

  getPreciseTimeSec(): number {
    return Number.isFinite(this.active.audio.currentTime) ? this.active.audio.currentTime : 0;
  }

  setPlaybackRate(rate: number) {
    const clamped = Math.min(2, Math.max(0.5, Number(rate) || 1));
    this.decks[0].audio.playbackRate = clamped;
    this.decks[1].audio.playbackRate = clamped;
    this.patch({ playbackRate: clamped });
  }

  toggleMute() {
    const next = !this.snapshot.muted;
    this.decks[0].audio.muted = next;
    this.decks[1].audio.muted = next;
    this.patch({ muted: next });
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
