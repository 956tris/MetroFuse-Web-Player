import { useEffect, useRef, useState } from 'react';
import { Music2, Tv } from 'lucide-react';
import { usePlayer } from '../context/PlayerContext';
import type { AppInterface } from '../lib/appInterface';
import { AnimatedAlbumCover } from './AnimatedAlbumCover';
import { LyricsPanel } from './LyricsPanel';
import { QueuePanel } from './QueuePanel';
import { ReferencePlayerBar } from './ReferencePlayerBar';
import { ReferenceGlyph } from './ReferenceGlyph';

export function ReferenceNowPlaying({ appInterface }: { appInterface: Exclude<AppInterface, 'default'> }) {
  const player = usePlayer();
  const { currentTrack, nowPlayingOpen } = player;
  const [panel, setPanel] = useState<'lyrics' | 'queue' | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const open = nowPlayingOpen && Boolean(currentTrack);

  useEffect(() => {
    const element = dialog.current;
    if (open && element && !element.open) element.showModal();
    if (!open) setPanel(null);
  }, [open]);

  if (!nowPlayingOpen || !currentTrack) return null;

  const close = () => player.setNowPlayingOpen(false);
  const roselight = appInterface === 'roselight';
  const artwork = (player.appleCovers ? player.appleCoverImage : undefined) || currentTrack.artworkUrl;
  const playback = <ReferencePlayerBar appInterface={appInterface} expanded panel={{ current: panel, set: setPanel }} close={close} />;

  return (
    <dialog
      ref={dialog}
      className="reference-focus"
      data-layout={appInterface}
      aria-label="Expanded Player"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      {artwork && <img className="reference-focus-background" src={artwork} alt="" aria-hidden="true" />}
      <div className="reference-focus-veil" aria-hidden="true" />
      <div className="reference-focus-shell">
        <header className="reference-focus-header">
          <button type="button" className="reference-icon" onClick={close} aria-label="Close expanded player" autoFocus>
            <ReferenceGlyph appInterface={appInterface} name={roselight ? 'close' : 'down'} />
          </button>
          {appInterface === 'metroflow' && (
            <div className="reference-focus-context">
              <span>Playing from</span>
              <strong>{currentTrack.album || 'Now Playing'}</strong>
            </div>
          )}
          {player.hasVideoService && (
            <button type="button" className="reference-icon" aria-label="Switch to video"
              onClick={() => player.setVideoMode(true)}><Tv /></button>
          )}
        </header>

        <div className={'reference-focus-stage' + (panel ? ' with-panel' : '')}>
          <div className="reference-focus-feature">
            <figure className="reference-focus-cover">
              {artwork ? <img src={artwork} alt={currentTrack.title + ' artwork'} /> : <Music2 size={58} aria-hidden="true" />}
              {player.appleCovers && player.appleCoverUrl && (
                <AnimatedAlbumCover key={player.appleCoverUrl} url={player.appleCoverUrl} playing={player.engineState.isPlaying} />
              )}
            </figure>
            {roselight ? playback : (
              <div className="reference-focus-caption">
                <strong>{currentTrack.title}</strong>
                <span>{currentTrack.artist}</span>
              </div>
            )}
          </div>
          {panel && (
            <aside className="reference-focus-panel" aria-label={panel === 'lyrics' ? 'Lyrics' : 'Queue'}>
              <button type="button" className="reference-icon" aria-label="Close panel" onClick={() => setPanel(null)}>
                <ReferenceGlyph appInterface={appInterface} name={roselight ? 'close' : 'down'} />
              </button>
              {panel === 'lyrics' ? <LyricsPanel /> : <QueuePanel />}
            </aside>
          )}
        </div>
        {!roselight && playback}
      </div>
    </dialog>
  );
}
