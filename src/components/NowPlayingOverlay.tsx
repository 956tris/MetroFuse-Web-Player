import Hls from 'hls.js';
import { AnimatedAlbumCover } from './AnimatedAlbumCover';
import { buildProxyUrl } from '../lib/corsProxy';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Heart,
  MicVocal,
  Music2,
  Radio,
  Share2,
  ThumbsDown,
  Tv,
  X,
} from 'lucide-react';
import { usePlayer } from '../context/PlayerContext';
import { formatDuration } from '../lib/formatters';
import { clearCanvasBlobCache, downloadCanvasBlob, fetchSpotifyRelayCanvas } from '../lib/spotifyCanvas';
import { AppleMusicLyrics } from './AppleMusicLyrics';
import { AudioQualityBadge } from './AudioQualityBadge';
import { EqualizerPanel } from './EqualizerPanel';
import { FormatInspector } from './FormatInspector';
import { PlayerConnectedControls } from './PlayerConnectedControls';
import { PlayerPrimaryControls } from './PlayerPrimaryControls';
import { QueuePanel } from './QueuePanel';
import { VideoPlayerStage } from './VideoPlayerStage';
import { WavySlider } from './WavySlider';

type FullscreenRightPanel = 'lyrics' | 'queue' | 'eq' | 'inspector' | null;

interface SpringState {
  value: number;
  velocity: number;
}

/** Exact Indiachrome V2 critically damped spring (omega = 2*pi*2.5) */
function stepSpring(state: SpringState, target: number, dt: number): boolean {
  const omega = 2 * Math.PI * 2.5;
  const x = state.value - target;
  const c = state.velocity + omega * x;
  const decay = Math.exp(-omega * dt);
  state.value = target + (x + c * dt) * decay;
  state.velocity = (state.velocity - omega * c * dt) * decay;
  if (Math.abs(state.value - target) < 1e-4 && Math.abs(state.velocity) < 1e-4) {
    state.value = target;
    state.velocity = 0;
  }
  return state.value !== target || state.velocity !== 0;
}

interface KawarpInstance {
  loadImageElement(img: ImageBitmap | HTMLImageElement): void;
  resize(): void;
  start(): void;
  stop(): void;
  dispose(): void;
  transitionDuration: number;
}

const SPICY_CANVAS_ENABLED_KEY = 'spicy-fullscreen-enabled';
const SPICY_SIDE_KEY = 'spicy-fullscreen-side';

function highResArtworkUrl(raw?: string | null): string {
  if (!raw) return '';
  let url = raw.trim();
  if (/(?:googleusercontent\.com|ggpht\.com)\//i.test(url)) {
    url = url.replace(/=[whs]\d+[^/?#]*/i, '=w1200-h1200-l90-rj');
  } else if (/i\.scdn\.co\/image\/ab67616d0000(?:4851|1e02)/i.test(url)) {
    url = url.replace(/ab67616d0000(?:4851|1e02)/i, 'ab67616d0000b273');
  } else if (/mzstatic\.com\/image\/thumb\//i.test(url)) {
    url = url.replace(/\/\d+x\d+[^/]*\.(jpg|jpeg|png|webp)(\?.*)?$/i, '/1200x1200bb.$1$2');
  } else if (/\.sndcdn\.com\//i.test(url)) {
    url = url.replace(/-(?:large|small|tiny|badge|crop|t\d+x\d+)(?=\.[^./?]+(?:\?|$))/i, '-t500x500');
  } else if (/dzcdn\.net\/images\/cover\//i.test(url)) {
    url = url.replace(/\/\d+x\d+-/i, '/1000x1000-');
  }
  return url;
}

/**
 * Indiachrome V2 SpicyFullscreen + MetroFuse Material 3 Bottom-Left Player UI:
 * - Spotify Canvas fetched directly via IndiaChrome's canvas-relay worker (`canvas-relay.geekedapi.workers.dev`, 0 Worker quota cost)
 * - Living 30fps motion-blurred ambient Canvas backdrop (`spicy-ambient`) + `@kawarp/core` WebGL fluid moving blur (`spicy-cover-blur`)
 * - Feathered vertical Canvas stage (`spicy-stage` / `spicy-stage-frame`) with left/right side swap (`⇄`)
 * - Critically damped spring smooth-down auto-hide animation (`--spicy-controls-opacity`, `--spicy-dock-lift`, `--StageBrightness`)
 * - Bottom-left player controls rendered with MetroFuse Material 3 UI (`AudioQualityBadge`, `WavySlider`, `PlayerPrimaryControls`, `PlayerConnectedControls`)
 * - Right pane powered by Binimum's `@uimaxbai/am-lyrics@1.8.8` with exact Indiachrome V2 Apple Music config
 */
export function NowPlayingOverlay() {
  const {
    nowPlayingOpen,
    setNowPlayingOpen,
    currentTrack,
    appleCovers,
    appleCoverUrl,
    appleCoverImage,
    engineState,
    shuffle,
    repeat,
    togglePlay,
    nextTrack,
    prevTrack,
    seek,
    setVolume,
    toggleMute,
    toggleShuffle,
    cycleRepeat,
    toggleLike,
    toggleDislike,
    canVoteTrack,
    canStartRadio,
    startRadio,
    radioLoading,
    hasVideoService,
    videoMode,
    setVideoMode,
    playbackVideo,
    playbackVideoLoading,
    videoMaxHeight,
    setVideoMaxHeight,
    retryPlaybackVideo,
    setPlaybackRate,
    proxyRemoteAudio,
    showToast,
  } = usePlayer();

  const [rightPanel, setRightPanel] = useState<FullscreenRightPanel>('lyrics');
  const [closing, setClosing] = useState(false);
  const [entered, setEntered] = useState(false);
  const [canvasImmersive, setCanvasImmersive] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SPICY_CANVAS_ENABLED_KEY) !== 'false';
    } catch {
      return true;
    }
  });
  const [sideRight, setSideRight] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SPICY_SIDE_KEY) === 'right';
    } catch {
      return false;
    }
  });
  const [hasCanvasVideo, setHasCanvasVideo] = useState(false);

  const overlayRef = useRef<HTMLDivElement | null>(null);
  const ambientCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const kawarpCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const stageFrameRef = useRef<HTMLDivElement | null>(null);
  const mediaColRef = useRef<HTMLDivElement | null>(null);
  const trackTextRef = useRef<HTMLDivElement | null>(null);
  const progressRef = useRef<HTMLDivElement | null>(null);
  const dockControlsRef = useRef<HTMLDivElement | null>(null);

  const kawarpRef = useRef<KawarpInstance | null>(null);
  const coverSuspendedRef = useRef(false);
  const currentVideoElRef = useRef<HTMLVideoElement | null>(null);
  const layersRef = useRef<Array<{ el: HTMLDivElement; ownedUrl?: string; hls?: Hls }>>([]);
  const generationRef = useRef(0);
  const retryCountRef = useRef(0);
  const retryTimerRef = useRef<number | null>(null);
  const fadeTimerRef = useRef<number | null>(null);
  const isPlayingRef = useRef(engineState.isPlaying);
  isPlayingRef.current = engineState.isPlaying;

  // Critically damped spring motion state (exact Indiachrome V2 physics)
  const motionRef = useRef({
    controls: { value: 0.65, velocity: 0 } as SpringState,
    brightness: { value: 0.78, velocity: 0 } as SpringState,
    lift: { value: 1, velocity: 0 } as SpringState,
    mediaHover: false,
    pageHover: true,
    lastActivity: performance.now(),
    lastFrame: 0,
    lastDraw: 0,
    primed: false,
    lastVideoTime: -1,
  });

  useEffect(() => {
    if (!nowPlayingOpen) {
      setEntered(false);
      setClosing(false);
      return;
    }
    const raf = requestAnimationFrame(() => setEntered(true));
    return () => cancelAnimationFrame(raf);
  }, [nowPlayingOpen]);

  const handleClose = useCallback(() => {
    if (closing) return;
    setClosing(true);
    window.setTimeout(() => {
      setNowPlayingOpen(false);
      setClosing(false);
    }, 220);
  }, [closing, setNowPlayingOpen]);

  useEffect(() => {
    if (!nowPlayingOpen) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.fullscreenElement) handleClose();
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [nowPlayingOpen, handleClose]);

  const releaseLayer = useCallback((layer: { el: HTMLDivElement; ownedUrl?: string; hls?: Hls }) => {
    if (layer.hls) {
      try { layer.hls.destroy(); } catch {}
    }
    const vid = layer.el.querySelector('video');
    if (vid) {
      vid.pause();
      vid.removeAttribute('src');
      vid.load();
    }
    layer.el.remove();
    if (layer.ownedUrl) URL.revokeObjectURL(layer.ownedUrl);
    layersRef.current = layersRef.current.filter((l) => l !== layer);
  }, []);

  const clearAllCanvasVideos = useCallback(() => {
    if (fadeTimerRef.current) window.clearTimeout(fadeTimerRef.current);
    const wasCanvas = currentVideoElRef.current !== null || layersRef.current.length > 0;
    const animateEls = wasCanvas
      ? ([trackTextRef.current, progressRef.current, dockControlsRef.current].filter(Boolean) as HTMLElement[])
      : [];
    const beforeRects = animateEls.map((el) => el.getBoundingClientRect());

    for (const layer of [...layersRef.current]) releaseLayer(layer);
    currentVideoElRef.current = null;
    setHasCanvasVideo(false);
    coverSuspendedRef.current = false;
    // Reset spring state cleanly when leaving Canvas mode so controls immediately restore full opacity & position
    const overlay = overlayRef.current;
    if (overlay) {
      overlay.classList.remove('spicy-idle');
      overlay.style.setProperty('--spicy-controls-opacity', '1');
      overlay.style.setProperty('--spicy-dock-lift', '1');
    }
    motionRef.current.controls = { value: 1, velocity: 0 };
    motionRef.current.lift = { value: 1, velocity: 0 };
    motionRef.current.brightness = { value: 0.78, velocity: 0 };

    if (wasCanvas && animateEls.length > 0 && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      requestAnimationFrame(() => {
        animateEls.forEach((el, idx) => {
          const after = el.getBoundingClientRect();
          const before = beforeRects[idx];
          const dx = before.x - after.x;
          const dy = before.y - after.y;
          if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
            el.animate(
              [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0px, 0px)' }],
              { duration: 600, easing: 'cubic-bezier(.23,1,.32,1)' },
            );
          }
        });
      });
    }
  }, [releaseLayer]);

  const toggleCanvasImmersive = () => {
    const next = !canvasImmersive;
    if (!next) {
      // Immediately tear down Canvas video & Kawarp when toggled OFF (exact Indiachrome V2 hide() behavior)
      generationRef.current += 1;
      clearAllCanvasVideos();
      kawarpRef.current?.stop();
    }
    setCanvasImmersive(next);
    try {
      localStorage.setItem(SPICY_CANVAS_ENABLED_KEY, String(next));
    } catch {
      // Ignore storage error
    }
  };

  const swapSide = async () => {
    const overlay = overlayRef.current;
    const targets = [stageRef.current, mediaColRef.current].filter((el): el is HTMLDivElement => Boolean(el));
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const nextRight = !sideRight;
    const shift = 0.025 * (overlay?.clientWidth || window.innerWidth) * (nextRight ? 1 : -1);

    if (!reduced && targets.length > 0) {
      const outAnims = targets.map((el) =>
        el.animate(
          [
            { opacity: 1, translate: '0px 0px' },
            { opacity: 0, translate: `${shift}px 0px` },
          ],
          { duration: 160, fill: 'forwards', easing: 'ease-in' },
        ),
      );
      await Promise.all(outAnims.map((a) => a.finished.catch(() => {})));
      outAnims.forEach((a) => a.cancel());
    }

    setSideRight(nextRight);
    try {
      localStorage.setItem(SPICY_SIDE_KEY, nextRight ? 'right' : 'left');
    } catch {
      // Ignore
    }

    if (!reduced && targets.length > 0) {
      requestAnimationFrame(() => {
        targets.forEach((el) => {
          el.animate(
            [
              { opacity: 0, translate: `${-shift}px 0px` },
              { opacity: 1, translate: '0px 0px' },
            ],
            { duration: 420, easing: 'cubic-bezier(.23,1,.32,1)' },
          );
        });
      });
    }
  };

  // Measure MetroFuse dock height dynamically so smooth-down translate distance is always pixel-exact
  useEffect(() => {
    if (!nowPlayingOpen || videoMode) return;
    const overlay = overlayRef.current;
    const dock = dockControlsRef.current;
    if (!overlay || !dock) return;

    const measure = () => {
      const h = dock.getBoundingClientRect().height;
      if (h > 0) {
        overlay.style.setProperty('--spicy-controls-reserve', `${Math.round(h + 10)}px`);
      }
    };
    const ro = new ResizeObserver(measure);
    ro.observe(dock);
    if (mediaColRef.current) ro.observe(mediaColRef.current);
    measure();
    return () => ro.disconnect();
  }, [nowPlayingOpen, videoMode, hasCanvasVideo, currentTrack?.id]);

  // Main Indiachrome V2 Canvas Relay + Kawarp WebGL Moving Blur + 30fps Ambient Canvas + Critically Damped Spring loop
  useEffect(() => {
    const isVideoActive = videoMode && hasVideoService;
    if (!nowPlayingOpen || !currentTrack || isVideoActive || !canvasImmersive) {
      clearAllCanvasVideos();
      kawarpRef.current?.stop();
      return;
    }

    const overlay = overlayRef.current;
    const kawarpCanvas = kawarpCanvasRef.current;
    const ambientCanvas = ambientCanvasRef.current;
    const stage = stageRef.current;
    const stageFrame = stageFrameRef.current;
    if (!overlay || !kawarpCanvas || !ambientCanvas || !stage || !stageFrame) return;

    const gen = ++generationRef.current;
    const abortCtrl = new AbortController();
    retryCountRef.current = 0;
    coverSuspendedRef.current = false;
    motionRef.current.primed = false;
    motionRef.current.lastVideoTime = -1;
    motionRef.current.lastFrame = 0;
    motionRef.current.lastActivity = performance.now();

    // Kawarp owns the artwork's animation clock. Drawing it from the video/spring
    // loop as well would alternate between Kawarp's elapsed time and the page clock.
    const syncCoverAnimation = () => {
      if (coverSuspendedRef.current || document.hidden) {
        kawarpRef.current?.stop();
      } else {
        kawarpRef.current?.start();
      }
    };
    const showCoverFallback = () => {
      clearAllCanvasVideos();
      syncCoverAnimation();
    };

    document.addEventListener('visibilitychange', syncCoverAnimation);
    syncCoverAnimation();

    // 1. Load WebGL Kawarp fluid moving blur from cover art (tries direct CORS first -> 0 Worker requests!)
    const loadKawarpCover = async () => {
      const artUrl = currentTrack.artworkUrl;
      if (!artUrl) return;
      try {
        let blob: Blob | null = null;
        try {
          const sep = artUrl.includes('?') ? '&' : '?';
          const direct = await fetch(`${artUrl}${sep}not-from-cache-please`, {
            mode: 'cors',
            signal: abortCtrl.signal,
          });
          if (direct.ok) blob = await direct.blob();
        } catch {
          // Fall back to proxy only if image host lacks CORS
        }
        if (!blob && /^https?:\/\//i.test(artUrl)) {
          const proxied = await fetch(buildProxyUrl(artUrl), {
            signal: abortCtrl.signal,
          });
          if (proxied.ok) blob = await proxied.blob();
        }
        if (!blob || gen !== generationRef.current) return;

        const { Kawarp } = await import('@kawarp/core');
        if (gen !== generationRef.current) return;

        const w = Math.min(320, Math.max(160, Math.round(overlay.clientWidth * 0.25)));
        const h = Math.min(180, Math.max(160, Math.round(overlay.clientHeight * 0.25)));
        if (kawarpCanvas.width !== w || kawarpCanvas.height !== h) {
          kawarpCanvas.width = w;
          kawarpCanvas.height = h;
        }

        if (!kawarpRef.current) {
          kawarpRef.current = new Kawarp(kawarpCanvas, {
            warpIntensity: 1,
            blurPasses: 4,
            animationSpeed: 0.1,
            saturation: 1.5,
            dithering: 0.008,
            transitionDuration: 500,
            scale: 1,
          }) as unknown as KawarpInstance;
        }
        const bitmap = await createImageBitmap(blob, {
          resizeWidth: 256,
          resizeHeight: 256,
          resizeQuality: 'medium',
        });
        try {
          if (gen === generationRef.current && kawarpRef.current) {
            kawarpRef.current.loadImageElement(bitmap);
            kawarpRef.current.transitionDuration = 500;
            syncCoverAnimation();
          }
        } finally {
          bitmap.close();
        }
      } catch {
        // Ignore aborted/unavailable artwork blur
      }
    };

    void loadKawarpCover();

    // 2. Load Apple Animated Cover (HLS/MP4) OR Spotify Canvas into the exact same large feathered Spicy stage!
    const promoteStageLayer = async (
      layerEl: HTMLDivElement,
      vid: HTMLVideoElement,
      layerRec: { el: HTMLDivElement; ownedUrl?: string; hls?: Hls },
      randomStart: boolean,
    ) => {
      await new Promise<void>((resolve, reject) => {
        const timeout = window.setTimeout(() => done(new Error('Canvas frame timeout')), 12_000);
        const done = (err?: Error) => {
          window.clearTimeout(timeout);
          vid.removeEventListener('loadeddata', onLoad);
          vid.removeEventListener('error', onErr);
          if (err) reject(err);
          else resolve();
        };
        const onLoad = () => done();
        const onErr = () => done(new Error('Canvas media failed'));
        vid.addEventListener('loadeddata', onLoad);
        vid.addEventListener('error', onErr);
      });

      if (gen !== generationRef.current) {
        releaseLayer(layerRec);
        return;
      }

      if (randomStart && Number.isFinite(vid.duration) && vid.duration > 1) {
        await new Promise<void>((resolve) => {
          const t = window.setTimeout(resolve, 1200);
          const onSeeked = () => {
            window.clearTimeout(t);
            vid.removeEventListener('seeked', onSeeked);
            resolve();
          };
          vid.addEventListener('seeked', onSeeked);
          vid.currentTime = Math.random() * Math.max(0, vid.duration - 0.5);
        });
        if (gen !== generationRef.current) {
          releaseLayer(layerRec);
          return;
        }
      }

      for (const prev of layersRef.current) {
        if (prev !== layerRec) {
          prev.el.classList.remove('current');
          prev.el.classList.add('leaving');
          prev.el.querySelector('video')?.pause();
        }
      }

      const animateEls = [trackTextRef.current, progressRef.current].filter(Boolean) as HTMLElement[];
      const beforeRects = animateEls.map((el) => el.getBoundingClientRect());

      currentVideoElRef.current = vid;
      motionRef.current.primed = false;
      motionRef.current.lastVideoTime = -1;
      setHasCanvasVideo(true);

      if (isPlayingRef.current) {
        void vid.play().catch(() => {});
      }

      requestAnimationFrame(() => {
        if (gen !== generationRef.current) return;
        layerEl.classList.add('current');
        if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
          animateEls.forEach((el, idx) => {
            const after = el.getBoundingClientRect();
            const before = beforeRects[idx];
            const dx = before.x - after.x;
            const dy = before.y - after.y;
            if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
              el.animate(
                [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0px, 0px)' }],
                { duration: 600, easing: 'cubic-bezier(.23,1,.32,1)' },
              );
            }
          });
        }
      });

      if (fadeTimerRef.current) window.clearTimeout(fadeTimerRef.current);
      fadeTimerRef.current = window.setTimeout(() => {
        if (gen !== generationRef.current) return;
        for (const prev of [...layersRef.current]) {
          if (prev !== layerRec) releaseLayer(prev);
        }
        coverSuspendedRef.current = true;
        syncCoverAnimation();
      }, 900);
    };

    const loadAppleStageCanvas = async (coverUrl: string): Promise<boolean> => {
      const layerEl = document.createElement('div');
      layerEl.className = 'spicy-video-layer';
      const vid = document.createElement('video');
      vid.crossOrigin = 'anonymous';
      vid.muted = true;
      vid.loop = true;
      vid.playsInline = true;
      vid.preload = 'auto';
      vid.disablePictureInPicture = true;
      vid.tabIndex = -1;
      layerEl.appendChild(vid);
      stageFrame.appendChild(layerEl);

      const layerRec: { el: HTMLDivElement; ownedUrl?: string; hls?: Hls } = { el: layerEl };
      layersRef.current.push(layerRec);

      try {
        const isHls = /\.m3u8(\?|$)/i.test(coverUrl);
        if (isHls && Hls.isSupported()) {
          const hls = new Hls({
            enableWorker: true,
            backBufferLength: 4,
            maxBufferLength: 8,
            maxMaxBufferLength: 12,
            maxBufferSize: 8 * 1000 * 1000,
          });
          layerRec.hls = hls;
          hls.loadSource(coverUrl);
          hls.attachMedia(vid);
        } else {
          vid.src = coverUrl;
        }
        await promoteStageLayer(layerEl, vid, layerRec, false);
        return true;
      } catch {
        releaseLayer(layerRec);
        return false;
      }
    };

    const loadSpotifyCanvas = async () => {
      if (!canvasImmersive) {
        clearAllCanvasVideos();
        return;
      }
      if (appleCovers && appleCoverUrl) {
        const ok = await loadAppleStageCanvas(appleCoverUrl);
        if (ok || gen !== generationRef.current) return;
      }
      try {
        const resolved = await fetchSpotifyRelayCanvas(currentTrack, abortCtrl.signal);
        if (gen !== generationRef.current) return;
        if (!resolved?.videoUrl) {
          showCoverFallback();
          return;
        }

        const blob = await downloadCanvasBlob(resolved.videoUrl, abortCtrl.signal);
        if (gen !== generationRef.current) return;

        const layerEl = document.createElement('div');
        layerEl.className = 'spicy-video-layer';
        const vid = document.createElement('video');
        vid.crossOrigin = 'anonymous';
        vid.muted = true;
        vid.loop = true;
        vid.playsInline = true;
        vid.preload = 'auto';
        vid.disablePictureInPicture = true;
        vid.tabIndex = -1;
        const ownedUrl = URL.createObjectURL(blob);
        vid.src = ownedUrl;
        layerEl.appendChild(vid);
        stageFrame.appendChild(layerEl);

        const layerRec: { el: HTMLDivElement; ownedUrl?: string; hls?: Hls } = { el: layerEl, ownedUrl };
        layersRef.current.push(layerRec);

        await promoteStageLayer(layerEl, vid, layerRec, resolved.type === 'VIDEO_LOOPING_RANDOM');
      } catch {
        if (gen !== generationRef.current || abortCtrl.signal.aborted) return;
        showCoverFallback();
        // Indiachrome V2 retry backoff (3s, 10s, 30s) for transient relay errors
        const delays = [3000, 10_000, 30_000];
        const delay = delays[retryCountRef.current];
        if (delay !== undefined) {
          retryCountRef.current += 1;
          retryTimerRef.current = window.setTimeout(() => {
            if (gen === generationRef.current) void loadSpotifyCanvas();
          }, delay);
        }
      }
    };

    void loadSpotifyCanvas();

    // 3. Draw 30fps live moving blurred ambient background from Canvas video
    const drawAmbientFromVideo = () => {
      const vid = currentVideoElRef.current;
      if (!vid || vid.readyState < 2 || vid.currentTime === motionRef.current.lastVideoTime) return;
      const ah = Math.max(1, Math.round((80 * overlay.clientHeight) / Math.max(1, overlay.clientWidth)));
      if (ambientCanvas.width !== 80 || ambientCanvas.height !== ah) {
        ambientCanvas.width = 80;
        ambientCanvas.height = ah;
        motionRef.current.primed = false;
      }
      const ctx = ambientCanvas.getContext('2d', { alpha: false });
      if (!ctx) return;
      ambientCanvas.classList.toggle('spicy-filter-fallback', !('filter' in ctx));
      ctx.filter = 'blur(5px) saturate(2.5) brightness(0.65)';
      ctx.globalAlpha = motionRef.current.primed ? 0.3 : 1;
      const scale = 1.3 * Math.max(80 / Math.max(1, vid.videoWidth), ah / Math.max(1, vid.videoHeight));
      const dw = vid.videoWidth * scale;
      const dh = vid.videoHeight * scale;
      ctx.drawImage(vid, (80 - dw) / 2, (ah - dh) / 2, dw, dh);
      motionRef.current.primed = true;
      motionRef.current.lastVideoTime = vid.currentTime;
    };

    // 4. Pointer activity & idle smooth-down tracking
    let idleTimer: number | null = null;
    const onActivity = (ev: Event) => {
      const m = motionRef.current;
      m.pageHover = ev.type !== 'pointerleave';
      m.lastActivity = performance.now();
      const target = ev.target as HTMLElement | null;
      m.mediaHover = Boolean(target?.closest?.('.fullscreen-media-column'));
      if (idleTimer) window.clearTimeout(idleTimer);
      idleTimer = window.setTimeout(() => {
        motionRef.current.lastActivity = 0;
      }, 750);
    };

    const events = ['pointermove', 'pointerdown', 'pointerleave', 'keydown', 'focusin', 'focusout'] as const;
    events.forEach((ev) => overlay.addEventListener(ev, onActivity, { passive: true }));

    // 5. Continuous 60fps spring + 30fps video ambient blur
    let rafId = 0;
    const tick = (now: number) => {
      if (gen !== generationRef.current) return;
      const m = motionRef.current;
      const dt = Math.min(0.05, (now - (m.lastFrame || now - 16)) / 1000);
      m.lastFrame = now;

      const focusedMedia = Boolean(mediaColRef.current?.contains(document.activeElement));
      const mediaActive = m.mediaHover || focusedMedia;
      const pageRecent = m.pageHover && now - m.lastActivity < 750;
      const targetControls = mediaActive ? 0.985 : pageRecent ? 0.65 : 0;
      const targetBrightness = mediaActive ? 0.55 : pageRecent ? 0.78 : 1;

      stepSpring(m.controls, targetControls, dt);
      stepSpring(m.brightness, targetBrightness, dt);
      const targetLift = targetControls > 0 ? 1 : m.controls.value < 0.01 ? 0 : m.lift.value;
      stepSpring(m.lift, targetLift, dt);

      overlay.style.setProperty('--spicy-controls-opacity', m.controls.value.toFixed(4));
      overlay.style.setProperty('--spicy-dock-lift', m.lift.value.toFixed(4));
      stage.style.setProperty('--StageBrightness', m.brightness.value.toFixed(4));
      overlay.classList.toggle('spicy-idle', targetControls === 0);

      if (!document.hidden && (!m.lastDraw || now - m.lastDraw >= 1000 / 30)) {
        m.lastDraw = now;
        drawAmbientFromVideo();
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);

    return () => {
      abortCtrl.abort();
      cancelAnimationFrame(rafId);
      if (idleTimer) window.clearTimeout(idleTimer);
      if (retryTimerRef.current) window.clearTimeout(retryTimerRef.current);
      if (fadeTimerRef.current) window.clearTimeout(fadeTimerRef.current);
      events.forEach((ev) => overlay.removeEventListener(ev, onActivity));
      document.removeEventListener('visibilitychange', syncCoverAnimation);
      kawarpRef.current?.stop();
    };
  }, [nowPlayingOpen, currentTrack?.id, currentTrack?.artworkUrl, canvasImmersive, videoMode, hasVideoService, appleCovers, appleCoverUrl, clearAllCanvasVideos, releaseLayer]);

  // Pause/resume Canvas looping video cleanly with audio playback state
  useEffect(() => {
    const vid = currentVideoElRef.current;
    if (!vid) return;
    if (engineState.isPlaying && !document.hidden) {
      void vid.play().catch(() => {});
    } else {
      vid.pause();
    }
  }, [engineState.isPlaying, hasCanvasVideo]);

  // Dispose WebGL Kawarp context and release canvas/blob caches on overlay close/unmount
  useEffect(() => {
    const destroyResources = () => {
      clearAllCanvasVideos();
      clearCanvasBlobCache();
      try {
        kawarpRef.current?.stop();
        kawarpRef.current?.dispose();
      } catch {}
      kawarpRef.current = null;
      const kc = kawarpCanvasRef.current;
      if (kc) {
        try {
          const gl = kc.getContext('webgl2') || kc.getContext('webgl');
          gl?.getExtension('WEBGL_lose_context')?.loseContext();
        } catch {}
        kc.width = 0;
        kc.height = 0;
      }
      const ac = ambientCanvasRef.current;
      if (ac) {
        ac.width = 0;
        ac.height = 0;
      }
    };
    if (!nowPlayingOpen) {
      destroyResources();
      return;
    }
    return destroyResources;
  }, [nowPlayingOpen, clearAllCanvasVideos]);

  if (!nowPlayingOpen || !currentTrack) return null;

  const duration = engineState.durationMs || currentTrack.durationMs || 0;
  const isVideoActive = videoMode && hasVideoService;
  const canVote = canVoteTrack(currentTrack);
  const canRadio = canStartRadio(currentTrack);

  const toggleRight = (panel: Exclude<FullscreenRightPanel, null>) => {
    setRightPanel((prev) => (prev === panel ? null : panel));
  };

  const canvasActive = canvasImmersive && hasCanvasVideo && !isVideoActive;
  const preferredArtwork = (appleCovers ? appleCoverImage : undefined) || currentTrack.artworkUrl;

  return (
    <div
      ref={overlayRef}
      id="fullscreen-cover-overlay"
      className={`fullscreen-player ${entered && !closing ? 'visible' : ''} ${closing ? 'closing' : ''} ${
        canvasImmersive && !isVideoActive ? 'spicy-cover-fallback' : ''
      } ${canvasActive ? 'spicy-fullscreen spicy-has-canvas' : 'spicy-standard-layout'} ${
        sideRight ? 'spicy-side-right' : ''
      } ${rightPanel === null ? 'lyrics-hidden' : ''} ${!engineState.isPlaying ? 'spicy-paused' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-label="Expanded Player"
    >
      {/* Subtle static artwork wash when Canvas toggle is OFF */}
      {!canvasImmersive && !isVideoActive && currentTrack.artworkUrl && (
        <div
          className="spicy-static-backdrop"
          aria-hidden="true"
          style={{ backgroundImage: `url(${currentTrack.artworkUrl})` }}
        />
      )}
      {/* 1. Living 30fps motion-blurred Canvas ambient backdrop */}
      <canvas ref={ambientCanvasRef} className="spicy-ambient" aria-hidden="true" />

      {/* 2. WebGL Kawarp moving fluid blur fallback (from album artwork) */}
      <canvas ref={kawarpCanvasRef} className="spicy-cover-blur" aria-hidden="true" />

      {/* 3. Full-height feathered vertical Spotify Canvas stage */}
      <div ref={stageRef} className="spicy-stage" aria-hidden="true">
        <div ref={stageFrameRef} className="spicy-stage-frame" />
      </div>

      {/* Indiachrome V2 Top-Left Pill Bar + Song/Video Mode */}
      <div className="spicy-top-actions">
        <button className="spicy-top-btn" onClick={handleClose} title="Close (Esc)" aria-label="Close expanded player">
          <X size={17} />
        </button>

        <button
          className={`spicy-top-btn ${rightPanel === 'lyrics' ? 'active' : ''}`}
          onClick={() => toggleRight('lyrics')}
          title={rightPanel === 'lyrics' ? 'Hide Lyrics' : 'Show Lyrics'}
          aria-label="Toggle Lyrics"
        >
          <MicVocal size={16} />
        </button>

        {!isVideoActive && (
          <button
            type="button"
            className={`spicy-top-pill ${canvasImmersive ? 'active' : ''}`}
            aria-pressed={canvasImmersive}
            onClick={toggleCanvasImmersive}
            title="Toggle immersive Spotify Canvas fullscreen"
          >
            Canvas
          </button>
        )}

        {!isVideoActive && rightPanel !== null && (
          <button
            type="button"
            className="spicy-top-btn"
            onClick={() => void swapSide()}
            title="Swap artwork and lyrics sides"
            aria-label="Swap artwork and lyrics sides"
          >
            <ArrowLeftRight size={15} />
          </button>
        )}

        {hasVideoService && (
          <div className="m3-btn-group compact" style={{ marginLeft: 4 }}>
            <button
              type="button"
              className={`m3-seg-btn leading ${!videoMode ? 'checked' : ''}`}
              style={{ width: 'auto', padding: '0 11px', gap: 5, fontSize: '0.75rem', fontWeight: 600 }}
              onClick={() => setVideoMode(false)}
            >
              <Music2 size={13} /> Song
            </button>
            <button
              type="button"
              className={`m3-seg-btn trailing ${videoMode ? 'checked' : ''}`}
              style={{ width: 'auto', padding: '0 11px', gap: 5, fontSize: '0.75rem', fontWeight: 600 }}
              onClick={() => setVideoMode(true)}
            >
              <Tv size={13} /> Video
            </button>
          </div>
        )}
      </div>

      {/* Main Content: Either Full Video Player Stage OR Indiachrome Canvas + MetroFuse Dock + Bini Apple Music Lyrics */}
      {isVideoActive ? (
        <div className={`fullscreen-body ${rightPanel ? 'split' : 'centered'} video-layout`} style={{ zIndex: 4 }}>
          <div className="fullscreen-left-col video-left-col">
            <VideoPlayerStage
              track={currentTrack}
              video={playbackVideo}
              loading={playbackVideoLoading}
              proxyRemote={proxyRemoteAudio}
              isPlaying={engineState.isPlaying}
              currentTimeMs={engineState.currentTimeMs}
              durationMs={duration}
              volume={engineState.volume}
              muted={engineState.muted}
              playbackRate={engineState.playbackRate}
              videoMaxHeight={videoMaxHeight}
              theaterMode={rightPanel === null}
              onToggleTheater={() => setRightPanel((prev) => (prev === null ? 'lyrics' : null))}
              onTogglePlay={() => void togglePlay()}
              onPrev={() => void prevTrack()}
              onNext={() => void nextTrack()}
              onSeek={seek}
              onVolumeChange={setVolume}
              onToggleMute={toggleMute}
              onPlaybackRateChange={setPlaybackRate}
              onSelectHeight={setVideoMaxHeight}
              onRetry={retryPlaybackVideo}
            />
          </div>

          {rightPanel && (
            <div className="fullscreen-lyrics-col" style={{ zIndex: 4 }}>
              {rightPanel === 'lyrics' && <AppleMusicLyrics track={currentTrack} fullscreen onSeek={seek} />}
              {rightPanel === 'queue' && <QueuePanel />}
              {rightPanel === 'eq' && <EqualizerPanel />}
              {rightPanel === 'inspector' && <FormatInspector />}
            </div>
          )}
        </div>
      ) : (
        <div className="spicy-main-shell">
          {/* Bottom-Left Media Column: Album Artwork (when no Canvas) + MetroFuse Material 3 Player Controls with Smooth-Down Animation */}
          <div ref={mediaColRef} className="fullscreen-media-column">
            <div className="fullscreen-artwork-card">
              {preferredArtwork ? (
                <img
                  src={highResArtworkUrl(preferredArtwork)}
                  alt={currentTrack.title}
                  onError={(e) => {
                    const img = e.currentTarget;
                    const originalArtwork = currentTrack.artworkUrl;
                    if (originalArtwork && img.getAttribute('src') !== originalArtwork) img.src = originalArtwork;
                  }}
                />
              ) : (
                <div className="fullscreen-artwork-placeholder">
                  <Music2 size={72} opacity={0.4} />
                </div>
              )}
              {appleCovers && appleCoverUrl && !canvasActive && (
                <AnimatedAlbumCover key={appleCoverUrl} url={appleCoverUrl} playing={engineState.isPlaying} />
              )}
            </div>

            <div className="fullscreen-track-info">
              {/* Slides smoothly down on idle! */}
              <div ref={trackTextRef} className="fullscreen-track-text">
                <div className="spicy-meta-header">
                  <div className="spicy-meta-text">
                    <div className="spicy-track-title" title={currentTrack.title}>{currentTrack.title}</div>
                    <div className="spicy-track-artist">
                      {currentTrack.artist}
                      {currentTrack.album && currentTrack.album !== 'Local Library' ? ` · ${currentTrack.album}` : ''}
                    </div>
                  </div>

                  <div className="spicy-quick-actions">
                    {canRadio && (
                      <button
                        className="icon-btn tonal"
                        title="Start similar song radio"
                        disabled={radioLoading}
                        onClick={() => void startRadio(currentTrack)}
                      >
                        <Radio size={15} />
                      </button>
                    )}
                    <button
                      className="icon-btn tonal"
                      title="Share track"
                      onClick={() => {
                        void navigator.clipboard?.writeText(`${currentTrack.title} — ${currentTrack.artist}`);
                        showToast('Copied track info');
                      }}
                    >
                      <Share2 size={15} />
                    </button>
                    {canVote && (
                      <button
                        className={`icon-btn tonal ${currentTrack.disliked ? 'active' : ''}`}
                        title={currentTrack.disliked ? 'Clear dislike' : 'Dislike'}
                        onClick={() => void toggleDislike(currentTrack.id)}
                      >
                        <ThumbsDown size={15} fill={currentTrack.disliked ? 'currentColor' : 'none'} />
                      </button>
                    )}
                    <button
                      className={`icon-btn tonal ${currentTrack.liked ? 'active' : ''}`}
                      title={currentTrack.liked ? 'Remove like' : 'Like'}
                      onClick={() => void toggleLike(currentTrack.id)}
                    >
                      <Heart size={15} fill={currentTrack.liked ? 'currentColor' : 'none'} />
                    </button>
                  </div>
                </div>
                {currentTrack.format && (
                  <div className="spicy-quality-row">
                    <AudioQualityBadge format={currentTrack.format} />
                  </div>
                )}
              </div>

              {/* MetroFuse WavySlider progress bar (fixed 24px horizontal row!) — slides smoothly down on idle */}
              <div ref={progressRef} className="fullscreen-progress-container">
                <div className="spicy-wavy-row">
                  <WavySlider
                    value={engineState.currentTimeMs}
                    max={duration}
                    isPlaying={engineState.isPlaying}
                    onSeek={seek}
                    height={22}
                  />
                </div>
                <div className="spicy-time-row mono">
                  <span>{formatDuration(engineState.currentTimeMs)}</span>
                  <span>{formatDuration(duration)}</span>
                </div>
              </div>

              {/* MetroFuse Material 3 Transport + Connected Controls — smoothly fades out on idle & springs up on hover */}
              <div ref={dockControlsRef} className="spicy-metrofuse-dock">
                <PlayerPrimaryControls
                  isPlaying={engineState.isPlaying}
                  onSkipPrevious={() => void prevTrack()}
                  onTogglePlay={() => void togglePlay()}
                  onSkipNext={() => void nextTrack()}
                  size="large"
                />

                <PlayerConnectedControls
                  sectioned
                  isShuffled={shuffle}
                  repeatMode={repeat}
                  volume={engineState.volume}
                  muted={engineState.muted}
                  isLyricsActive={rightPanel === 'lyrics'}
                  isQueueActive={rightPanel === 'queue'}
                  isEqActive={rightPanel === 'eq'}
                  isInspectorActive={rightPanel === 'inspector'}
                  isFullscreen={Boolean(document.fullscreenElement)}
                  onShuffleClick={toggleShuffle}
                  onRepeatClick={cycleRepeat}
                  onVolumeChange={setVolume}
                  onMuteToggle={toggleMute}
                  onLyricsClick={() => toggleRight('lyrics')}
                  onQueueClick={() => toggleRight('queue')}
                  onEqClick={() => toggleRight('eq')}
                  onInspectorClick={() => toggleRight('inspector')}
                  onFullscreenClick={() => {
                    if (!document.fullscreenElement) void document.documentElement.requestFullscreen?.().catch(() => {});
                    else void document.exitFullscreen?.().catch(() => {});
                  }}
                />
              </div>
            </div>
          </div>

          {/* Right Pane: Exact Indiachrome V2 Bini Apple Music Lyrics (or Queue / EQ / Inspector) */}
          {rightPanel && (
            <div className="fullscreen-lyrics-pane">
              {rightPanel === 'lyrics' ? (
                <div className="fullscreen-lyrics-shell">
                  <div className="fullscreen-lyrics-content">
                    <AppleMusicLyrics track={currentTrack} fullscreen onSeek={seek} />
                  </div>
                </div>
              ) : (
                <div className="spicy-side-panel-card">
                  {rightPanel === 'queue' && <QueuePanel />}
                  {rightPanel === 'eq' && <EqualizerPanel />}
                  {rightPanel === 'inspector' && <FormatInspector />}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
