import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Music2, Tv } from 'lucide-react';
import { usePlayer } from '../context/PlayerContext';
import type { AppInterface } from '../lib/appInterface';
import { AnimatedAlbumCover } from './AnimatedAlbumCover';
import { LyricsPanel } from './LyricsPanel';
import { QueuePanel } from './QueuePanel';
import { ReferencePlayerBar } from './ReferencePlayerBar';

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
  const artwork = (player.appleCovers ? player.appleCoverImage : undefined) || currentTrack.artworkUrl;

  return (
    <dialog
      ref={dialog}
      className="reference-focus"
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
            <ChevronDown />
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
          <figure className="reference-focus-cover">
            {artwork ? <img src={artwork} alt={currentTrack.title + ' artwork'} /> : <Music2 size={58} aria-hidden="true" />}
            {player.appleCovers && player.appleCoverUrl && (
              <AnimatedAlbumCover key={player.appleCoverUrl} url={player.appleCoverUrl} playing={player.engineState.isPlaying} />
            )}
          </figure>
          {panel && (
            <aside className="reference-focus-panel" aria-label={panel === 'lyrics' ? 'Lyrics' : 'Queue'}>
              <button type="button" className="reference-icon" aria-label="Close panel" onClick={() => setPanel(null)}>
                <ChevronDown />
              </button>
              {panel === 'lyrics' ? <LyricsPanel /> : <QueuePanel />}
            </aside>
          )}
        </div>
        <ReferencePlayerBar appInterface={appInterface} expanded panel={{ current: panel, set: setPanel }} />
      </div>
    </dialog>
  );
}
