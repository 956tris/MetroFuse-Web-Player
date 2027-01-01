import { useState } from 'react';
import { Pause, Play, SkipBack, SkipForward } from 'lucide-react';
import { useSpringValue } from '../lib/springMotion';

interface PlayerPrimaryControlsProps {
  isPlaying: boolean;
  onSkipPrevious: () => void;
  onTogglePlay: () => void;
  onSkipNext: () => void;
  size?: 'compact' | 'large';
}

/**
 * 1:1 Port of MetroFuse Desktop `PlayerPrimaryControls` (PlayerControls.kt):
 * - Exact spring(dampingRatio = 0.6f, stiffness = 500f) flex-weight redistribution on press:
 *   - Idle: prev 0.6, play 1.9, next 0.6
 *   - Play pressed: prev 0.4, play 2.2, next 0.4
 *   - Prev pressed: prev 0.9, play 1.3, next 0.5
 *   - Next pressed: prev 0.5, play 1.3, next 0.9
 * - Smooth border-radius morph: playing -> rounded rect (20px/14px), paused -> full pill (48px/28px)
 */
export function PlayerPrimaryControls({
  isPlaying,
  onSkipPrevious,
  onTogglePlay,
  onSkipNext,
  size = 'compact',
}: PlayerPrimaryControlsProps) {
  const [pressed, setPressed] = useState<'prev' | 'play' | 'next' | null>(null);

  const isLarge = size === 'large';
  const height = isLarge ? 56 : 44;
  const totalWidth = isLarge ? 290 : 216;
  const iconSize = isLarge ? 22 : 18;

  const targetPlay = pressed === 'play' ? 2.2 : pressed === 'prev' || pressed === 'next' ? 1.3 : 1.9;
  const targetPrev = pressed === 'prev' ? 0.9 : pressed === 'play' ? 0.4 : pressed === 'next' ? 0.5 : 0.6;
  const targetNext = pressed === 'next' ? 0.9 : pressed === 'play' ? 0.4 : pressed === 'prev' ? 0.5 : 0.6;

  const playWeight = useSpringValue(targetPlay, { dampingRatio: 0.6, stiffness: 500 });
  const prevWeight = useSpringValue(targetPrev, { dampingRatio: 0.6, stiffness: 500 });
  const nextWeight = useSpringValue(targetNext, { dampingRatio: 0.6, stiffness: 500 });

  const playRadiusTarget = isLarge ? (isPlaying ? 20 : 28) : isPlaying ? 14 : 22;
  const playRadius = useSpringValue(playRadiusTarget, { dampingRatio: 0.68, stiffness: 420, precision: 0.1 });

  return (
    <div
      className="m3e-primary-controls"
      style={{
        width: totalWidth,
        height,
        display: 'flex',
        alignItems: 'center',
        gap: isLarge ? 10 : 8,
      }}
    >
      <button
        type="button"
        className="m3e-side-transport-btn"
        style={{
          flexGrow: prevWeight,
          flexBasis: 0,
          height,
          borderRadius: pressed === 'prev' ? 14 : height / 2,
        }}
        onPointerDown={() => setPressed('prev')}
        onPointerUp={() => setPressed(null)}
        onPointerLeave={() => setPressed(null)}
        onPointerCancel={() => setPressed(null)}
        onClick={onSkipPrevious}
        title="Previous"
        aria-label="Previous"
      >
        <SkipBack size={iconSize} fill="currentColor" />
      </button>

      <button
        type="button"
        className="m3e-center-transport-btn"
        style={{
          flexGrow: playWeight,
          flexBasis: 0,
          height,
          borderRadius: `${playRadius}px`,
        }}
        onPointerDown={() => setPressed('play')}
        onPointerUp={() => setPressed(null)}
        onPointerLeave={() => setPressed(null)}
        onPointerCancel={() => setPressed(null)}
        onClick={onTogglePlay}
        title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
        aria-label={isPlaying ? 'Pause' : 'Play'}
      >
        {isPlaying ? (
          <>
            <Pause size={iconSize} fill="currentColor" />
            <span>Pause</span>
          </>
        ) : (
          <>
            <Play size={iconSize} fill="currentColor" />
            <span>Play</span>
          </>
        )}
      </button>

      <button
        type="button"
        className="m3e-side-transport-btn"
        style={{
          flexGrow: nextWeight,
          flexBasis: 0,
          height,
          borderRadius: pressed === 'next' ? 14 : height / 2,
        }}
        onPointerDown={() => setPressed('next')}
        onPointerUp={() => setPressed(null)}
        onPointerLeave={() => setPressed(null)}
        onPointerCancel={() => setPressed(null)}
        onClick={onSkipNext}
        title="Next"
        aria-label="Next"
      >
        <SkipForward size={iconSize} fill="currentColor" />
      </button>
    </div>
  );
}
