import { useEffect, useRef, useState } from 'react';
import { audioEngine } from '../lib/audioEngine';
import type { Track } from '../types/models';

let amLyricsLoadPromise: Promise<void> | null = null;

function ensureAmLyricsLoaded(): Promise<void> {
  if (!amLyricsLoadPromise) {
    amLyricsLoadPromise = import('@uimaxbai/am-lyrics/am-lyrics.js')
      .then(() =>
        typeof customElements !== 'undefined' ? customElements.whenDefined('am-lyrics').then(() => undefined) : undefined,
      )
      .catch((err) => {
        console.error('Failed to load @uimaxbai/am-lyrics:', err);
        amLyricsLoadPromise = null;
      });
  }
  return amLyricsLoadPromise;
}

function containsJapaneseKana(text: string): boolean {
  return /[\u3040-\u309F\u30A0-\u30FF]/.test(text);
}

interface AmLyricsElement extends HTMLElement {
  currentTime: number;
}

interface AppleMusicLyricsProps {
  track: Track | null;
  fullscreen?: boolean;
  timingOffsetMs?: number;
  onSeek?: (ms: number) => void;
}

/**
 * Exact Indiachrome V2 integration of Binimum's `@uimaxbai/am-lyrics@1.8.8` Apple Music lyrics component:
 * - Same exact attributes (`autoscroll`, `interpolate`, `highlight-color`, `hover-background-color`, `music-id`, `query`, `isrc`)
 * - Same 60fps requestAnimationFrame interpolated clock synced directly to `audioEngine`
 * - Built-in Apple Music word-by-word spring rise, 3 bouncing interlude dots, progressive blur,
 *   romanization/translation buttons, provider selector (`Auto v` -> BiniLyrics, Unison, LyricsPlus, lrc.red, LRCLIB), and LRC/TTML download.
 */
export function AppleMusicLyrics({
  track,
  fullscreen = false,
  timingOffsetMs = 0,
  onSeek,
}: AppleMusicLyricsProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const offsetRef = useRef(timingOffsetMs);
  const onSeekRef = useRef(onSeek);
  const [ready, setReady] = useState(false);

  offsetRef.current = timingOffsetMs;
  onSeekRef.current = onSeek;

  useEffect(() => {
    let active = true;
    void ensureAmLyricsLoaded().then(() => {
      if (active) setReady(true);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const container = hostRef.current;
    if (!container || !ready || !track) {
      if (container) container.innerHTML = '';
      return;
    }

    const title = track.title || '';
    const artist = track.artist && track.artist !== 'Unknown Artist' ? track.artist : '';
    const album = track.album && track.album !== 'Local Library' ? track.album : '';
    const durationMs = track.durationMs > 0 ? Math.round(track.durationMs) : 0;
    const isrc = (track.extras?.isrc || '').trim();
    const musicId = track.providerTrackId || track.id;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

    const el = document.createElement('am-lyrics') as AmLyricsElement;
    el.setAttribute('music-id', musicId);
    el.setAttribute('song-title', title);
    if (artist) el.setAttribute('song-artist', artist);
    if (album) el.setAttribute('song-album', album);
    if (durationMs > 0) el.setAttribute('song-duration', String(durationMs));
    el.setAttribute('query', `${title} ${artist}`.trim());
    if (isrc) el.setAttribute('isrc', isrc);
    el.setAttribute('highlight-color', fullscreen ? '#fff' : '#f6f4ef');
    el.setAttribute('hover-background-color', 'color-mix(in srgb, var(--md-primary) 16%, transparent)');
    el.setAttribute('autoscroll', '');
    if (!reducedMotion.matches) {
      el.setAttribute('interpolate', '');
    }
    if (containsJapaneseKana(title) || containsJapaneseKana(artist)) {
      el.setAttribute('lang', 'ja');
    }
    el.style.height = '100%';
    el.style.width = '100%';

    container.innerHTML = '';
    container.appendChild(el);

    // Handle clicking any lyric line to seek seamlessly
    const onLineClick = (ev: Event) => {
      const detail = (ev as CustomEvent<{ timestamp?: number }>).detail;
      if (typeof detail?.timestamp === 'number' && Number.isFinite(detail.timestamp)) {
        const targetMs = Math.max(0, detail.timestamp + offsetRef.current);
        if (onSeekRef.current) {
          onSeekRef.current(targetMs);
        } else {
          audioEngine.seek(targetMs);
        }
        if (!audioEngine.getSnapshot().isPlaying) {
          void audioEngine.play().catch(() => {});
        }
      }
    };
    el.addEventListener('line-click', onLineClick);

    // 60fps smooth clock interpolation (exact Indiachrome V2 sync loop)
    let anchorAudioMs = audioEngine.getPreciseTimeSec() * 1000;
    let anchorWallMs = performance.now();
    let rafId: number | null = null;
    let disposed = false;

    const pushTime = () => {
      const snap = audioEngine.getSnapshot();
      anchorAudioMs = audioEngine.getPreciseTimeSec() * 1000;
      anchorWallMs = performance.now();
      if (!disposed && document.visibilityState !== 'hidden') {
        el.currentTime = Math.max(0, anchorAudioMs - offsetRef.current);
      }
      if (!disposed && snap.isPlaying && !reducedMotion.matches && document.visibilityState !== 'hidden') {
        startLoop();
      } else {
        stopLoop();
      }
    };

    const tick = () => {
      rafId = null;
      if (disposed || document.visibilityState === 'hidden') return;
      const snap = audioEngine.getSnapshot();
      if (!snap.isPlaying || reducedMotion.matches) return;
      const now = performance.now();
      const interpolated = anchorAudioMs + (now - anchorWallMs) * (snap.playbackRate || 1);
      el.currentTime = Math.max(0, interpolated - offsetRef.current);
      rafId = requestAnimationFrame(tick);
    };

    const startLoop = () => {
      if (rafId === null) rafId = requestAnimationFrame(tick);
    };

    const stopLoop = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const unsubAudio = audioEngine.subscribe((snap) => {
      // Never let a source upgrade / micro-crossfade snap lyrics backward to 0:00
      if (snap.swapping) return;
      anchorAudioMs = audioEngine.getPreciseTimeSec() * 1000;
      anchorWallMs = performance.now();
      if (!disposed && document.visibilityState !== 'hidden') {
        el.currentTime = Math.max(0, anchorAudioMs - offsetRef.current);
      }
      if (snap.isPlaying && !reducedMotion.matches && document.visibilityState !== 'hidden') {
        startLoop();
      } else {
        stopLoop();
      }
    });

    const onVisibility = () => pushTime();
    const onMotionChange = () => {
      el.toggleAttribute('interpolate', !reducedMotion.matches);
      pushTime();
    };

    document.addEventListener('visibilitychange', onVisibility);
    reducedMotion.addEventListener('change', onMotionChange);
    pushTime();

    return () => {
      disposed = true;
      stopLoop();
      unsubAudio();
      el.removeEventListener('line-click', onLineClick);
      document.removeEventListener('visibilitychange', onVisibility);
      reducedMotion.removeEventListener('change', onMotionChange);
      if (container.contains(el)) container.removeChild(el);
    };
  }, [
    ready,
    track?.id,
    track?.providerTrackId,
    track?.title,
    track?.artist,
    track?.album,
    track?.extras?.isrc,
    fullscreen,
  ]);

  if (!track) return null;

  return (
    <div
      ref={hostRef}
      className={`am-lyrics-host ${fullscreen ? 'am-lyrics-fullscreen' : 'am-lyrics-sidebar'}`}
    />
  );
}
