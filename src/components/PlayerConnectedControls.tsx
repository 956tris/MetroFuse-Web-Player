import { useEffect, useRef, useState } from 'react';
import {
  AudioWaveform,
  ListMusic,
  Maximize2,
  MessageSquareQuote,
  Minimize2,
  Repeat,
  Repeat1,
  Shuffle,
  Sliders,
  Volume1,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { RepeatMode } from '../types/models';

interface PlayerConnectedControlsProps {
  sectioned?: boolean;
  compact?: boolean;
  isQueueActive: boolean;
  isLyricsActive: boolean;
  isEqActive: boolean;
  isInspectorActive: boolean;
  isShuffled: boolean;
  repeatMode: RepeatMode;
  isFullscreen?: boolean;
  volume: number;
  muted: boolean;
  onQueueClick: () => void;
  onLyricsClick: () => void;
  onEqClick: () => void;
  onInspectorClick: () => void;
  onShuffleClick: () => void;
  onRepeatClick: () => void;
  onVolumeChange: (v: number) => void;
  onMuteToggle: () => void;
  onFullscreenClick: () => void;
}

/**
 * 1:1 Port of MetroFuse Desktop `PlayerConnectedButtonGroup` (desktopMain/PlayerConnectedButtonGroup.kt):
 * - Segmented M3 Expressive ToggleButton groups with 2px ConnectedSpaceBetween
 * - Outer buttons have pill ends, inner buttons have 8px corners; checked buttons highlight in primary
 * - Hovering Volume icon (200ms delay) opens animated vertical Volume slider popup; wheel adjusts +/-5%
 */
export function PlayerConnectedControls({
  sectioned = false,
  compact = false,
  isQueueActive,
  isLyricsActive,
  isEqActive,
  isInspectorActive,
  isShuffled,
  repeatMode,
  isFullscreen = false,
  volume,
  muted,
  onQueueClick,
  onLyricsClick,
  onEqClick,
  onInspectorClick,
  onShuffleClick,
  onRepeatClick,
  onVolumeChange,
  onMuteToggle,
  onFullscreenClick,
}: PlayerConnectedControlsProps) {
  const [volumeOpen, setVolumeOpen] = useState(false);
  const hoverTimerRef = useRef<number | null>(null);

  const scheduleVolume = (open: boolean) => {
    if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = window.setTimeout(() => setVolumeOpen(open), open ? 180 : 280);
  };

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
    };
  }, []);

  const iconSize = compact ? 16 : 18;
  const effectiveVol = muted ? 0 : volume;
  const VolIcon = effectiveVol === 0 ? VolumeX : effectiveVol < 0.5 ? Volume1 : Volume2;

  const leftSegment = (
    <div className={`m3-btn-group ${compact ? 'compact' : ''}`}>
      <button
        type="button"
        className={`m3-seg-btn leading ${isQueueActive ? 'checked' : ''}`}
        onClick={onQueueClick}
        title="Queue"
        aria-label="Queue"
      >
        <ListMusic size={iconSize} />
      </button>
      <button
        type="button"
        className={`m3-seg-btn middle ${isLyricsActive ? 'checked' : ''}`}
        onClick={onLyricsClick}
        title="Lyrics"
        aria-label="Lyrics"
      >
        <MessageSquareQuote size={iconSize} />
      </button>
      <button
        type="button"
        className={`m3-seg-btn middle ${isShuffled ? 'checked' : ''}`}
        onClick={onShuffleClick}
        title="Shuffle (S)"
        aria-label="Shuffle"
      >
        <Shuffle size={iconSize - 1} />
      </button>
      <button
        type="button"
        className={`m3-seg-btn trailing ${repeatMode !== 'off' ? 'checked' : ''}`}
        onClick={onRepeatClick}
        title={`Repeat: ${repeatMode} (R)`}
        aria-label="Repeat"
      >
        {repeatMode === 'one' ? <Repeat1 size={iconSize} /> : <Repeat size={iconSize} />}
      </button>
    </div>
  );

  const rightSegment = (
    <div className={`m3-btn-group ${compact ? 'compact' : ''}`}>
      <div
        className="volume-popover-anchor"
        onMouseEnter={() => scheduleVolume(true)}
        onMouseLeave={() => scheduleVolume(false)}
        onWheel={(e) => {
          e.preventDefault();
          const delta = e.deltaY > 0 ? -0.05 : 0.05;
          onVolumeChange(Math.max(0, Math.min(1, effectiveVol + delta)));
        }}
      >
        <button
          type="button"
          className={`m3-seg-btn leading ${muted ? 'checked' : ''}`}
          onClick={onMuteToggle}
          title={`Volume ${Math.round(effectiveVol * 100)}% (Scroll to adjust)`}
          aria-label="Volume"
        >
          <VolIcon size={iconSize} />
        </button>

        <div className={`volume-vertical-popup ${volumeOpen ? 'open' : ''}`}>
          <span className="mono" style={{ fontSize: '0.68rem', color: 'var(--md-on-surface-variant)' }}>
            {Math.round(effectiveVol * 100)}%
          </span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.02}
            value={effectiveVol}
            onChange={(e) => onVolumeChange(Number(e.target.value))}
            className="volume-vertical-slider"
            aria-label="Volume level"
          />
        </div>
      </div>

      <button
        type="button"
        className={`m3-seg-btn middle ${isEqActive ? 'checked' : ''}`}
        onClick={onEqClick}
        title="10-Band Equalizer"
        aria-label="Equalizer"
      >
        <Sliders size={iconSize - 1} />
      </button>
      <button
        type="button"
        className={`m3-seg-btn middle ${isInspectorActive ? 'checked' : ''}`}
        onClick={onInspectorClick}
        title="Audio Signal Inspector"
        aria-label="Audio Inspector"
      >
        <AudioWaveform size={iconSize - 1} />
      </button>
      <button
        type="button"
        className={`m3-seg-btn trailing ${isFullscreen ? 'checked' : ''}`}
        onClick={onFullscreenClick}
        title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
        aria-label="Fullscreen"
      >
        {isFullscreen ? <Minimize2 size={iconSize - 1} /> : <Maximize2 size={iconSize - 1} />}
      </button>
    </div>
  );

  if (sectioned) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', gap: 12 }}>
        {leftSegment}
        {rightSegment}
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 10 }}>
      {leftSegment}
      {rightSegment}
    </div>
  );
}
