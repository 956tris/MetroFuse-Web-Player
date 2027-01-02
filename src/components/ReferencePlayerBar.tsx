import { useRef } from 'react';
import { Heart, Music2, Repeat1 } from 'lucide-react';
import { usePlayer } from '../context/PlayerContext';
import type { AppInterface } from '../lib/appInterface';
import { formatDuration } from '../lib/formatters';
import { ReferenceGlyph } from './ReferenceGlyph';

type PlayerPanel = 'lyrics' | 'queue';

export function ReferencePlayerBar({ appInterface, expanded = false, panel, close }: {
  appInterface: Exclude<AppInterface, 'default'>;
  expanded?: boolean;
  panel?: { current: PlayerPanel | null; set: (panel: PlayerPanel | null) => void };
  close?: () => void;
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
  const PlayerElement = expanded ? 'footer' : appleLayout ? 'div' : 'aside';
  const sourceClass = expanded ? '' : appleLayout
    ? ' chrome-player svelte-3m7vi0'
    : ' dhrE1Mg11rVzWEJ5Xy84';

  return (
    <PlayerElement className={'desktop-bottom-player reference-player' + sourceClass} role="contentinfo" aria-label="Playback">
      <div className={'reference-track' + (appleLayout ? ' chrome-player__lcd' : ' GT3btISbKLXrhHILRLON')}>
        {track && (
          <>
            {expanded ? (
              <div className="reference-track-label">
                <strong>{track.title}</strong>
                <span>{appleLayout && track.album && track.album !== track.title ? track.artist + ' — ' + track.album : track.artist}</span>
              </div>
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
            {(!appleLayout || expanded) && (
              <button type="button" className="reference-icon reference-like" aria-label="Like track"
                aria-pressed={Boolean(track.liked)} onClick={() => void player.toggleLike(track.id)}>
                {appleLayout
                  ? <ReferenceGlyph appInterface={appInterface} name={track.liked ? 'favorite-active' : 'favorite'} />
                  : <Heart fill={track.liked ? 'currentColor' : 'none'} />}
              </button>
            )}
          </>
        )}
      </div>
      <div className={'reference-transport' + (appleLayout ? ' chrome-player__playback-controls' : ' Fv_NJY1uLWlqyJ8IKpAP')}
        role="group" aria-label="Transport">
        <button type="button" className="reference-icon reference-secondary" aria-label="Shuffle"
          aria-pressed={shuffle} disabled={!track} onClick={player.toggleShuffle}>
          <ReferenceGlyph appInterface={appInterface} name="shuffle" />
        </button>
        <button type="button" className="reference-icon" aria-label="Previous"
          disabled={!track} onClick={() => void player.prevTrack()}>
          <ReferenceGlyph appInterface={appInterface} name="previous" />
        </button>
        <button type="button" className="reference-icon reference-play" aria-label={audio.isPlaying ? 'Pause' : 'Play'}
          disabled={!track} onClick={() => void player.togglePlay()}>
          <ReferenceGlyph appInterface={appInterface} name={audio.isPlaying ? 'pause' : 'play'} />
        </button>
        <button type="button" className="reference-icon" aria-label="Next"
          disabled={!track} onClick={() => void player.nextTrack()}>
          <ReferenceGlyph appInterface={appInterface} name="next" />
        </button>
        <button type="button" className="reference-icon reference-secondary" aria-label={repeat === 'one' ? 'Repeat one' : 'Repeat'}
          aria-pressed={repeat !== 'off'} disabled={!track} onClick={player.cycleRepeat}>
          {appleLayout && repeat === 'one' ? <Repeat1 /> : (
            <ReferenceGlyph appInterface={appInterface} name={repeat === 'one' ? 'repeat-one' : 'repeat'} />
          )}
        </button>
      </div>
      {track && (
        <div className="reference-timeline">
          <span>{formatDuration(audio.currentTimeMs)}</span>
          <input type="range" aria-label="Playback position" aria-valuetext={formatDuration(audio.currentTimeMs)}
            min={0} max={Math.max(1, duration)} step={Math.max(1, Math.min(1000, Math.round(duration / 100)))}
            value={Math.min(duration, audio.currentTimeMs)} disabled={duration <= 0}
            onChange={(event) => player.seek(event.currentTarget.valueAsNumber)} />
          <span>{expanded && appleLayout ? '−' + formatDuration(Math.max(0, duration - audio.currentTimeMs)) : formatDuration(duration)}</span>
        </div>
      )}
      <div className={'reference-player-actions' + (appleLayout ? '' : ' _rXd41iaM5t1x5IDLxCJ')}>
        <button type="button" className="reference-icon reference-secondary" aria-label="Lyrics"
          disabled={!track} aria-pressed={visiblePanel === 'lyrics'} onClick={() => togglePanel('lyrics')}>
          <ReferenceGlyph appInterface={appInterface} name={visiblePanel === 'lyrics' ? 'lyrics-active' : 'lyrics'} />
        </button>
        <button type="button" className="reference-icon" aria-label="Queue"
          disabled={!track} aria-pressed={visiblePanel === 'queue'} onClick={() => togglePanel('queue')}>
          <ReferenceGlyph appInterface={appInterface} name={appleLayout && visiblePanel === 'queue' ? 'queue-active' : 'queue'} />
        </button>
        <button type="button" className="reference-icon" aria-label={audio.muted ? 'Unmute' : 'Mute'}
          onClick={player.toggleMute}>
          <ReferenceGlyph appInterface={appInterface} name={audio.muted ? 'mute' : 'volume'} />
        </button>
        <input className="reference-volume" type="range" aria-label="Volume" min={0} max={1} step={0.01}
          value={audio.muted ? 0 : audio.volume} onChange={(event) => player.setVolume(event.currentTarget.valueAsNumber)} />
        {!appleLayout && !expanded && (
          <button type="button" className="reference-icon reference-secondary" aria-label="Now Playing"
            disabled={!track} onClick={expand}><ReferenceGlyph appInterface={appInterface} name="expand" /></button>
        )}
        {!appleLayout && close && (
          <button type="button" className="reference-icon reference-exit" aria-label="Exit fullscreen" onClick={close}>
            <ReferenceGlyph appInterface={appInterface} name="minimize" />
          </button>
        )}
      </div>
    </PlayerElement>
  );
}
