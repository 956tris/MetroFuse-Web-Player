import { useRef } from 'react';
import {
  Heart, ListMusic, Maximize2, Mic2, Music2, Pause, Play, Repeat, Repeat1,
  Shuffle, SkipBack, SkipForward, Volume2, VolumeX,
} from 'lucide-react';
import { usePlayer } from '../context/PlayerContext';
import type { AppInterface } from '../lib/appInterface';
import { formatDuration } from '../lib/formatters';

type PlayerPanel = 'lyrics' | 'queue';

export function ReferencePlayerBar({ appInterface, expanded = false, panel }: {
  appInterface: Exclude<AppInterface, 'default'>;
  expanded?: boolean;
  panel?: { current: PlayerPanel | null; set: (panel: PlayerPanel | null) => void };
}) {
  const player = usePlayer();
  const { currentTrack: track, engineState: audio, repeat, shuffle, drawerTab } = player;
  const cover = useRef<HTMLButtonElement>(null);
  const appleLayout = appInterface === 'roselight';
  const duration = audio.durationMs || track?.durationMs || 0;
  const visiblePanel = panel ? panel.current : drawerTab;
  const togglePanel = (tab: PlayerPanel) => {
    const next = visiblePanel === tab ? null : tab;
    if (panel) panel.set(next);
    else player.setDrawerTab(next);
  };
  const expand = () => player.openNowPlayingFromRect(cover.current?.getBoundingClientRect() ?? null);

  return (
    <footer className="desktop-bottom-player reference-player" aria-label="Playback">
      <div className="reference-track">
        {track && (
          <>
            {expanded ? (
              <div className="reference-track-label"><strong>{track.title}</strong><span>{track.artist}</span></div>
            ) : (
              <>
                <button type="button" ref={cover} className="reference-cover" onClick={expand} aria-label="Expand player">
                  {track.artworkUrl ? <img src={track.artworkUrl} alt="" /> : <Music2 size={20} aria-hidden="true" />}
                </button>
                <button type="button" className="reference-track-label" onClick={expand}>
                  <strong>{track.title}</strong>
                  <span>{track.artist}</span>
                </button>
              </>
            )}
            {!appleLayout && (
              <button type="button" className="reference-icon reference-like" aria-label="Like track"
                aria-pressed={Boolean(track.liked)} onClick={() => void player.toggleLike(track.id)}>
                <Heart fill={track.liked ? 'currentColor' : 'none'} />
              </button>
            )}
          </>
        )}
      </div>
      <div className="reference-transport" role="group" aria-label="Transport">
        <button type="button" className="reference-icon reference-secondary" aria-label="Shuffle"
          aria-pressed={shuffle} disabled={!track} onClick={player.toggleShuffle}><Shuffle /></button>
        <button type="button" className="reference-icon" aria-label="Previous"
          disabled={!track} onClick={() => void player.prevTrack()}><SkipBack fill="currentColor" /></button>
        <button type="button" className="reference-icon reference-play" aria-label={audio.isPlaying ? 'Pause' : 'Play'}
          disabled={!track} onClick={() => void player.togglePlay()}>
          {audio.isPlaying ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
        </button>
        <button type="button" className="reference-icon" aria-label="Next"
          disabled={!track} onClick={() => void player.nextTrack()}><SkipForward fill="currentColor" /></button>
        <button type="button" className="reference-icon reference-secondary" aria-label={repeat === 'one' ? 'Repeat one' : 'Repeat'}
          aria-pressed={repeat !== 'off'} disabled={!track} onClick={player.cycleRepeat}>
          {repeat === 'one' ? <Repeat1 /> : <Repeat />}
        </button>
      </div>
      {track && (
        <div className="reference-timeline">
          <span>{formatDuration(audio.currentTimeMs)}</span>
          <input type="range" aria-label="Playback position" aria-valuetext={formatDuration(audio.currentTimeMs)}
            min={0} max={Math.max(1, duration)} step={Math.max(1, Math.min(1000, Math.round(duration / 100)))}
            value={Math.min(duration, audio.currentTimeMs)} disabled={duration <= 0}
            onChange={(event) => player.seek(event.currentTarget.valueAsNumber)} />
          <span>{formatDuration(duration)}</span>
        </div>
      )}
      <div className="reference-player-actions">
        <button type="button" className="reference-icon reference-secondary" aria-label="Lyrics"
          disabled={!track} aria-pressed={visiblePanel === 'lyrics'} onClick={() => togglePanel('lyrics')}><Mic2 /></button>
        <button type="button" className="reference-icon" aria-label="Queue"
          disabled={!track} aria-pressed={visiblePanel === 'queue'} onClick={() => togglePanel('queue')}><ListMusic /></button>
        <button type="button" className="reference-icon" aria-label={audio.muted ? 'Unmute' : 'Mute'}
          onClick={player.toggleMute}>{audio.muted ? <VolumeX /> : <Volume2 />}</button>
        <input className="reference-volume" type="range" aria-label="Volume" min={0} max={1} step={0.01}
          value={audio.muted ? 0 : audio.volume} onChange={(event) => player.setVolume(event.currentTarget.valueAsNumber)} />
        {!appleLayout && !expanded && (
          <button type="button" className="reference-icon reference-secondary" aria-label="Now Playing"
            disabled={!track} onClick={expand}><Maximize2 /></button>
        )}
      </div>
    </footer>
  );
}
