import { useCallback, useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import { buildProxyUrl } from '../lib/corsProxy';
import {
  Activity,
  Gauge,
  Loader2,
  Maximize,
  Minimize,
  Pause,
  PictureInPicture2,
  Play,
  RectangleHorizontal,
  RefreshCw,
  Settings,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { audioEngine } from '../lib/audioEngine';
import { formatDuration } from '../lib/formatters';
import type { PluginPlaybackVideoResult, Track } from '../types/models';

const PLAYBACK_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;

function qualityTag(height?: number): string | null {
  if (!height) return null;
  if (height >= 2160) return '4K';
  if (height >= 1440) return '2K';
  if (height >= 720) return 'HD';
  return null;
}

function qualityLabel(height: number): string {
  if (height >= 2160) return '2160p 4K';
  if (height >= 1440) return '1440p QHD';
  if (height >= 1080) return '1080p HD';
  if (height >= 720) return '720p HD';
  return `${height}p`;
}

function shortCodec(codecs?: string | null, mimeType?: string | null): string {
  const src = `${codecs || ''} ${mimeType || ''}`.toLowerCase();
  if (src.includes('av01')) return 'AV1';
  if (src.includes('vp09') || src.includes('vp9')) return 'VP9';
  if (src.includes('avc1') || src.includes('h264')) return 'H.264';
  if (src.includes('hvc1') || src.includes('hev1')) return 'HEVC';
  return codecs?.split('.')[0]?.toUpperCase() || 'VIDEO';
}

interface VideoPlayerStageProps {
  track: Track;
  video: PluginPlaybackVideoResult | null;
  loading: boolean;
  proxyRemote: boolean;
  isPlaying: boolean;
  currentTimeMs: number;
  durationMs: number;
  volume: number;
  muted: boolean;
  playbackRate: number;
  videoMaxHeight: number;
  theaterMode: boolean;
  onToggleTheater: () => void;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (ms: number) => void;
  onVolumeChange: (v: number) => void;
  onToggleMute: () => void;
  onPlaybackRateChange: (rate: number) => void;
  onSelectHeight: (height: number) => void;
  onRetry: () => void;
}

interface VideoStats {
  width: number;
  height: number;
  bufferedAheadSec: number;
  driftMs: number;
  droppedFrames: number;
  totalFrames: number;
}

/**
 * Full-featured Cinema Video Player for MetroFuse Web:
 * - Tight 60fps A/V sync against the primary audio clock (drift nudge + stall/buffer pause-resume)
 * - Seamless quality switching (4K 2160p / 1440p / 1080p / 720p / 480p / 360p) preserving exact timestamp
 * - HLS (.m3u8) + adaptive ranged HTTP (WebM VP9/AV1 & MP4 H.264) support
 * - YouTube-style auto-hiding controls, buffered progress bar, hover preview time, speed, PiP, Theater, Fullscreen, Stats HUD, keyboard shortcuts
 */
export function VideoPlayerStage({
  track,
  video,
  loading,
  proxyRemote,
  isPlaying,
  currentTimeMs,
  durationMs,
  volume,
  muted,
  playbackRate,
  videoMaxHeight,
  theaterMode,
  onToggleTheater,
  onTogglePlay,
  onPrev,
  onNext,
  onSeek,
  onVolumeChange,
  onToggleMute,
  onPlaybackRateChange,
  onSelectHeight,
  onRetry,
}: VideoPlayerStageProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const stallTimerRef = useRef<number | null>(null);
  const stalledAudioByVideoRef = useRef(false);
  const scrubbingRef = useRef(false);

  const [controlsVisible, setControlsVisible] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [videoError, setVideoError] = useState<string | null>(null);
  const [bufferedPct, setBufferedPct] = useState(0);
  const [hoverTimeMs, setHoverTimeMs] = useState<number | null>(null);
  const [hoverPct, setHoverPct] = useState(0);
  const [openMenu, setOpenMenu] = useState<'quality' | 'speed' | null>(null);
  const [showStats, setShowStats] = useState(false);
  const [centerPulse, setCenterPulse] = useState<'play' | 'pause' | null>(null);
  const [stats, setStats] = useState<VideoStats>({
    width: 0,
    height: 0,
    bufferedAheadSec: 0,
    driftMs: 0,
    droppedFrames: 0,
    totalFrames: 0,
  });

  const effectiveUrl = video?.url
    ? proxyRemote && /^https?:\/\//i.test(video.url)
      ? buildProxyUrl(video.url)
      : video.url
    : null;

  const scheduleHideControls = useCallback(() => {
    setControlsVisible(true);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    if (isPlaying && !openMenu && !buffering) {
      hideTimerRef.current = window.setTimeout(() => {
        setControlsVisible(false);
      }, 2400);
    }
  }, [isPlaying, openMenu, buffering]);

  useEffect(() => {
    if (!isPlaying || openMenu || buffering) {
      setControlsVisible(true);
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    } else {
      scheduleHideControls();
    }
    return () => {
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    };
  }, [isPlaying, openMenu, buffering, scheduleHideControls]);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement === stageRef.current));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Attach stream source (supports direct RANGE_HTTP WebM/MP4 and HLS .m3u8) & preserve exact playback position
  useEffect(() => {
    const el = videoRef.current;
    setVideoError(null);
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
    if (!el || !effectiveUrl) return;

    setBuffering(true);
    const isHls = /\.m3u8(\?|$)/i.test(video?.url || '') || (video?.mimeType || '').includes('mpegurl');

    const alignOnReady = () => {
      const targetSec = audioEngine.getPreciseTimeSec();
      if (Number.isFinite(el.duration) && el.duration > 0 && targetSec > 0) {
        try {
          el.currentTime = Math.min(targetSec, Math.max(0, el.duration - 0.1));
        } catch {
          // Ignore seek race
        }
      }
      el.playbackRate = playbackRate;
      if (audioEngine.getSnapshot().isPlaying) {
        void el.play().catch(() => {});
      }
    };

    if (isHls && Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        backBufferLength: 15,
        maxBufferLength: 20,
        maxMaxBufferLength: 35,
        maxBufferSize: 30 * 1000 * 1000,
      });
      hlsRef.current = hls;
      hls.loadSource(effectiveUrl);
      hls.attachMedia(el);
      hls.on(Hls.Events.MANIFEST_PARSED, alignOnReady);
      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (data.fatal) {
          setBuffering(false);
          setVideoError(`HLS playback error (${data.details})`);
        }
      });
    } else {
      el.src = effectiveUrl;
      el.load();
      el.addEventListener('loadedmetadata', alignOnReady, { once: true });
    }

    return () => {
      el.removeEventListener('loadedmetadata', alignOnReady);
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      if (stallTimerRef.current) window.clearTimeout(stallTimerRef.current);
      if (stalledAudioByVideoRef.current) {
        stalledAudioByVideoRef.current = false;
        void audioEngine.play().catch(() => {});
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveUrl]);

  // 60fps A/V sync loop + buffered range + Stats for Nerds telemetry
  useEffect(() => {
    const el = videoRef.current;
    if (!el || !effectiveUrl) return;

    let raf = 0;
    let lastTelemetry = 0;

    const tick = (now: number) => {
      const snap = audioEngine.getSnapshot();
      const audioSec = audioEngine.getPreciseTimeSec();
      const baseRate = snap.playbackRate || 1;

      if (el.readyState >= 2 && Number.isFinite(el.duration) && el.duration > 0) {
        const clampedTarget = Math.min(audioSec, Math.max(0, el.duration - 0.05));
        const drift = el.currentTime - clampedTarget;

        if (snap.isPlaying && !stalledAudioByVideoRef.current) {
          if (Math.abs(drift) > 0.32) {
            try {
              el.currentTime = clampedTarget;
            } catch {
              // Ignore
            }
            el.playbackRate = baseRate;
          } else if (Math.abs(drift) > 0.07) {
            // Subtle ±4% rate nudge for invisible, stutter-free lip sync
            el.playbackRate = baseRate * (drift > 0 ? 0.96 : 1.04);
          } else if (Math.abs(el.playbackRate - baseRate) > 0.005) {
            el.playbackRate = baseRate;
          }
          if (el.paused && el.readyState >= 3) {
            void el.play().catch(() => {});
          }
        } else {
          if (!el.paused) el.pause();
          if (Math.abs(drift) > 0.15) {
            try {
              el.currentTime = clampedTarget;
            } catch {
              // Ignore
            }
          }
        }

        if (now - lastTelemetry > 250) {
          lastTelemetry = now;
          let bufEnd = 0;
          for (let i = 0; i < el.buffered.length; i++) {
            const s = el.buffered.start(i);
            const e = el.buffered.end(i);
            if (el.currentTime >= s - 0.5 && el.currentTime <= e + 0.5) {
              bufEnd = Math.max(bufEnd, e);
            } else if (e > bufEnd) {
              bufEnd = e;
            }
          }
          setBufferedPct(el.duration > 0 ? Math.min(100, (bufEnd / el.duration) * 100) : 0);

          if (showStats) {
            const q = typeof el.getVideoPlaybackQuality === 'function' ? el.getVideoPlaybackQuality() : null;
            setStats({
              width: el.videoWidth || video?.width || 0,
              height: el.videoHeight || video?.height || 0,
              bufferedAheadSec: Math.max(0, bufEnd - el.currentTime),
              driftMs: Math.round(drift * 1000),
              droppedFrames: q?.droppedVideoFrames ?? 0,
              totalFrames: q?.totalVideoFrames ?? 0,
            });
          }
        }
      }
      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [effectiveUrl, showStats, video?.width, video?.height]);

  const handleVideoWaiting = () => {
    setBuffering(true);
    if (stallTimerRef.current) window.clearTimeout(stallTimerRef.current);
    // Pause audio if video stalls for >260ms so audio never drifts ahead during heavy 4K seeks/buffering
    stallTimerRef.current = window.setTimeout(() => {
      if (audioEngine.getSnapshot().isPlaying) {
        stalledAudioByVideoRef.current = true;
        audioEngine.pause();
      }
    }, 260);
  };

  const handleVideoReady = () => {
    if (stallTimerRef.current) {
      window.clearTimeout(stallTimerRef.current);
      stallTimerRef.current = null;
    }
    setBuffering(false);
    setVideoError(null);
    if (stalledAudioByVideoRef.current) {
      stalledAudioByVideoRef.current = false;
      void audioEngine.play().catch(() => {});
    }
  };

  const toggleFullscreen = useCallback(() => {
    const el = stageRef.current;
    if (!el) return;
    if (document.fullscreenElement === el) {
      void document.exitFullscreen?.().catch(() => {});
    } else {
      void el.requestFullscreen?.().catch(() => {});
    }
  }, []);

  const togglePiP = useCallback(() => {
    const vid = videoRef.current;
    if (!vid) return;
    if (document.pictureInPictureElement) {
      void document.exitPictureInPicture?.().catch(() => {});
    } else if (typeof vid.requestPictureInPicture === 'function') {
      void vid.requestPictureInPicture().catch(() => {});
    }
  }, []);

  const handleSurfaceClick = () => {
    if (openMenu) {
      setOpenMenu(null);
      return;
    }
    const nextState = isPlaying ? 'pause' : 'play';
    setCenterPulse(nextState);
    window.setTimeout(() => setCenterPulse((p) => (p === nextState ? null : p)), 480);
    onTogglePlay();
    scheduleHideControls();
  };

  // Keyboard shortcuts while watching video
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (/^(INPUT|TEXTAREA|SELECT)$/i.test(target.tagName) || target.isContentEditable)) return;
      const key = e.key.toLowerCase();
      if (key === ' ' || key === 'k') {
        e.preventDefault();
        onTogglePlay();
        scheduleHideControls();
      } else if (key === 'f') {
        e.preventDefault();
        toggleFullscreen();
      } else if (key === 't') {
        e.preventDefault();
        onToggleTheater();
      } else if (key === 'm') {
        e.preventDefault();
        onToggleMute();
      } else if (key === 'p') {
        e.preventDefault();
        togglePiP();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        onSeek(Math.min(durationMs, audioEngine.getPreciseTimeSec() * 1000 + 5000));
        scheduleHideControls();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        onSeek(Math.max(0, audioEngine.getPreciseTimeSec() * 1000 - 5000));
        scheduleHideControls();
      } else if (key === 'l') {
        e.preventDefault();
        onSeek(Math.min(durationMs, audioEngine.getPreciseTimeSec() * 1000 + 10000));
        scheduleHideControls();
      } else if (key === 'j') {
        e.preventDefault();
        onSeek(Math.max(0, audioEngine.getPreciseTimeSec() * 1000 - 10000));
        scheduleHideControls();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        onVolumeChange(Math.min(1, volume + 0.05));
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        onVolumeChange(Math.max(0, volume - 0.05));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    durationMs,
    onSeek,
    onToggleMute,
    onTogglePlay,
    onToggleTheater,
    onVolumeChange,
    scheduleHideControls,
    toggleFullscreen,
    togglePiP,
    volume,
  ]);

  const effectiveDur = durationMs || (video?.durationSeconds ? video.durationSeconds * 1000 : 0);
  const progressPct = effectiveDur > 0 ? Math.min(100, Math.max(0, (currentTimeMs / effectiveDur) * 100)) : 0;
  const activeHeight = video?.height || videoMaxHeight;
  const heights = video?.availableHeights?.length ? video.availableHeights : [2160, 1440, 1080, 720, 480, 360];
  const codecName = shortCodec(video?.codecs, video?.mimeType);
  const badgeTag = qualityTag(activeHeight);

  const seekFromPointer = (clientX: number, rect: DOMRect) => {
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / Math.max(1, rect.width)));
    onSeek(Math.round(ratio * effectiveDur));
  };

  return (
    <div
      ref={stageRef}
      className={`video-stage ${theaterMode ? 'theater' : ''} ${isFullscreen ? 'is-fullscreen' : ''} ${
        controlsVisible ? 'controls-shown' : 'controls-hidden'
      }`}
      onMouseMove={scheduleHideControls}
      onMouseLeave={() => {
        if (isPlaying && !openMenu) setControlsVisible(false);
      }}
    >
      <video
        ref={videoRef}
        className="video-stage-el"
        muted
        playsInline
        poster={track.artworkUrl}
        onClick={handleSurfaceClick}
        onDoubleClick={toggleFullscreen}
        onWaiting={handleVideoWaiting}
        onCanPlay={handleVideoReady}
        onPlaying={handleVideoReady}
        onError={() => {
          setBuffering(false);
          if (stalledAudioByVideoRef.current) {
            stalledAudioByVideoRef.current = false;
            void audioEngine.play().catch(() => {});
          }
          setVideoError('Video codec or stream failed to decode.');
        }}
      />

      {/* Top info gradient bar */}
      <div className="video-top-overlay">
        <div style={{ minWidth: 0 }}>
          <div className="video-top-title">{track.title}</div>
          <div className="video-top-sub">{track.artist}</div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          {video?.height && (
            <span className="video-spec-pill mono">
              {badgeTag ? <strong>{badgeTag}</strong> : null}
              {video.height}p{video.fps && video.fps >= 48 ? video.fps : ''} · {codecName}
              {video.bitrate ? ` · ${(video.bitrate / 1_000_000).toFixed(1)} Mbps` : ''}
            </span>
          )}
          <button
            type="button"
            className={`video-ctrl-btn ${showStats ? 'active' : ''}`}
            title="Stats for Nerds"
            onClick={(e) => {
              e.stopPropagation();
              setShowStats((s) => !s);
            }}
          >
            <Activity size={15} />
          </button>
        </div>
      </div>

      {/* Stats for Nerds HUD */}
      {showStats && (
        <div className="video-stats-hud mono" onClick={(e) => e.stopPropagation()}>
          <div>
            <strong>Resolution:</strong> {stats.width || video?.width || '?'}×{stats.height || video?.height || '?'}
            {video?.fps ? ` @ ${video.fps}fps` : ''}
          </div>
          <div>
            <strong>Codec / itag:</strong> {video?.codecs || codecName}
            {video?.itag ? ` (itag ${video.itag})` : ''}
          </div>
          <div>
            <strong>Bitrate / Size:</strong>{' '}
            {video?.bitrate ? `${(video.bitrate / 1_000_000).toFixed(2)} Mbps` : 'N/A'}
            {video?.contentLengthBytes ? ` · ${(video.contentLengthBytes / (1024 * 1024)).toFixed(1)} MB` : ''}
          </div>
          <div>
            <strong>Buffered ahead:</strong> {stats.bufferedAheadSec.toFixed(1)}s · <strong>A/V Drift:</strong>{' '}
            {stats.driftMs >= 0 ? `+${stats.driftMs}` : stats.driftMs} ms
          </div>
          <div>
            <strong>Dropped frames:</strong> {stats.droppedFrames} / {stats.totalFrames}
          </div>
        </div>
      )}

      {/* Loading / Buffering / Error Center Overlay */}
      {(loading || buffering) && !videoError && (
        <div className="video-center-state" aria-live="polite">
          <Loader2 size={36} className="spin" />
          <span>{loading ? `Loading ${qualityLabel(videoMaxHeight)}...` : 'Buffering video...'}</span>
        </div>
      )}

      {videoError && (
        <div className="video-center-state error" onClick={(e) => e.stopPropagation()}>
          <div style={{ fontWeight: 700, fontSize: '0.95rem' }}>{videoError}</div>
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <button type="button" className="btn btn-primary btn-sm" onClick={onRetry}>
              <RefreshCw size={13} /> Retry
            </button>
            {videoMaxHeight > 1080 && (
              <button
                type="button"
                className="btn btn-tonal btn-sm"
                onClick={() => {
                  setVideoError(null);
                  onSelectHeight(1080);
                }}
              >
                Switch to 1080p
              </button>
            )}
          </div>
        </div>
      )}

      {/* Click Play/Pause center pulse */}
      {centerPulse && !loading && !buffering && !videoError && (
        <div className="video-center-pulse" key={centerPulse}>
          {centerPulse === 'play' ? <Play size={34} fill="currentColor" /> : <Pause size={34} fill="currentColor" />}
        </div>
      )}

      {/* Bottom YouTube-Style Controls Bar */}
      <div className="video-controls-bar" onClick={(e) => e.stopPropagation()}>
        {/* Interactive Scrubber with Buffered Progress & Hover Timestamp */}
        <div
          className="video-scrubber"
          role="slider"
          aria-label="Video timeline"
          aria-valuemin={0}
          aria-valuemax={effectiveDur}
          aria-valuenow={currentTimeMs}
          onMouseMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width)));
            setHoverPct(ratio * 100);
            setHoverTimeMs(Math.round(ratio * effectiveDur));
          }}
          onMouseLeave={() => setHoverTimeMs(null)}
          onPointerDown={(e) => {
            scrubbingRef.current = true;
            e.currentTarget.setPointerCapture(e.pointerId);
            seekFromPointer(e.clientX, e.currentTarget.getBoundingClientRect());
          }}
          onPointerMove={(e) => {
            if (!scrubbingRef.current) return;
            seekFromPointer(e.clientX, e.currentTarget.getBoundingClientRect());
          }}
          onPointerUp={() => {
            scrubbingRef.current = false;
          }}
        >
          {hoverTimeMs !== null && (
            <div className="video-scrub-tooltip mono" style={{ left: `${hoverPct}%` }}>
              {formatDuration(hoverTimeMs)}
            </div>
          )}
          <div className="video-scrub-track">
            <div className="video-scrub-buffered" style={{ width: `${bufferedPct}%` }} />
            <div className="video-scrub-played" style={{ width: `${progressPct}%` }} />
            <div className="video-scrub-thumb" style={{ left: `${progressPct}%` }} />
          </div>
        </div>

        {/* Transport & Utility Row */}
        <div className="video-controls-row">
          <div className="video-controls-group">
            <button type="button" className="video-ctrl-btn" title="Previous track" onClick={onPrev}>
              <SkipBack size={17} />
            </button>
            <button
              type="button"
              className="video-ctrl-btn primary"
              title={isPlaying ? 'Pause (Space / K)' : 'Play (Space / K)'}
              onClick={onTogglePlay}
            >
              {isPlaying ? <Pause size={19} fill="currentColor" /> : <Play size={19} fill="currentColor" />}
            </button>
            <button type="button" className="video-ctrl-btn" title="Next track" onClick={onNext}>
              <SkipForward size={17} />
            </button>

            <div className="video-volume-wrap">
              <button type="button" className="video-ctrl-btn" title="Mute (M)" onClick={onToggleMute}>
                {muted || volume === 0 ? <VolumeX size={17} /> : <Volume2 size={17} />}
              </button>
              <input
                type="range"
                aria-label="Volume"
                min={0}
                max={1}
                step={0.02}
                value={muted ? 0 : volume}
                onChange={(e) => onVolumeChange(Number(e.target.value))}
                className="video-volume-slider"
              />
            </div>

            <span className="video-time-readout mono">
              {formatDuration(currentTimeMs)} / {formatDuration(effectiveDur)}
            </span>
          </div>

          <div className="video-controls-group">
            {/* Speed Selector */}
            <div style={{ position: 'relative' }}>
              <button
                type="button"
                className={`video-ctrl-btn ${openMenu === 'speed' ? 'active' : ''}`}
                title="Playback speed"
                onClick={() => setOpenMenu((m) => (m === 'speed' ? null : 'speed'))}
              >
                <Gauge size={16} />
                {playbackRate !== 1 && <span className="video-mini-badge">{playbackRate}x</span>}
              </button>
              {openMenu === 'speed' && (
                <div className="video-popover-menu">
                  <div className="video-popover-title">Playback speed</div>
                  {PLAYBACK_SPEEDS.map((spd) => (
                    <button
                      key={spd}
                      type="button"
                      className={`video-popover-item ${playbackRate === spd ? 'active' : ''}`}
                      onClick={() => {
                        onPlaybackRateChange(spd);
                        setOpenMenu(null);
                      }}
                    >
                      <span>{spd === 1 ? 'Normal (1x)' : `${spd}x`}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Quality Selector */}
            <div style={{ position: 'relative' }}>
              <button
                type="button"
                className={`video-ctrl-btn ${openMenu === 'quality' ? 'active' : ''}`}
                title="Video quality"
                onClick={() => setOpenMenu((m) => (m === 'quality' ? null : 'quality'))}
              >
                <Settings size={16} />
                {badgeTag && <span className="video-mini-badge">{badgeTag}</span>}
              </button>
              {openMenu === 'quality' && (
                <div className="video-popover-menu">
                  <div className="video-popover-title">Quality</div>
                  {heights.map((h) => {
                    const variant = video?.variants?.find((v) => v.height === h);
                    const tag = qualityTag(h);
                    const active = activeHeight === h;
                    return (
                      <button
                        key={h}
                        type="button"
                        className={`video-popover-item ${active ? 'active' : ''}`}
                        onClick={() => {
                          onSelectHeight(h);
                          setOpenMenu(null);
                        }}
                      >
                        <span>
                          {qualityLabel(h)}
                          {variant?.fps && variant.fps >= 48 ? ` ${variant.fps}fps` : ''}
                        </span>
                        <span className="video-popover-meta mono">
                          {variant ? shortCodec(variant.codecs, variant.mimeType) : tag || ''}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <button
              type="button"
              className={`video-ctrl-btn ${theaterMode ? 'active' : ''}`}
              title="Theater mode (T)"
              onClick={onToggleTheater}
            >
              <RectangleHorizontal size={17} />
            </button>

            <button type="button" className="video-ctrl-btn" title="Picture-in-Picture (P)" onClick={togglePiP}>
              <PictureInPicture2 size={16} />
            </button>

            <button type="button" className="video-ctrl-btn" title="Fullscreen (F)" onClick={toggleFullscreen}>
              {isFullscreen ? <Minimize size={17} /> : <Maximize size={17} />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
