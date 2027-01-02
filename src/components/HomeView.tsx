import { useRef } from 'react';
import {
  AlertCircle,
  Disc3,
  FolderOpen,
  Music2,
  Play,
  Puzzle,
  RefreshCw,
  Shuffle,
  Sparkles,
  Upload,
} from 'lucide-react';
import { usePlayer } from '../context/PlayerContext';
import { pluginRuntime } from '../lib/pluginRuntime';
import type { AppInterface } from '../lib/appInterface';
import type { HomeShelfItem } from '../types/models';
import { ReferenceShelf } from './ReferenceShelf';

/**
 * Mirrors MetroFuse Desktop `HomeScreen.kt`:
 * - When active Music Frontend is 'offline': renders Local Music (LocalMusicLibraryActions when empty, or Quick Picks + Liked)
 * - When active Music Frontend is a plugin (e.g. YouTube Music, JioSaavn, SoundCloud):
 *   renders that frontend's Home shelves (ROWS_GRID + CARDS) with loading placeholder, RetryableError, and pagination!
 */
export function HomeView({ page = 'home', appInterface = 'default' }: {
  page?: 'home' | 'new' | 'radio';
  appInterface?: AppInterface;
}) {
  const {
    tracks,
    homeFrontends,
    homeSelection,
    homeShelves,
    homeContinuation,
    homeLoading,
    homeError,
    playTrack,
    playQueue,
    openCollection,
    importLocalFiles,
    loadDemoShowcase,
    refreshHomeShelves,
    loadMoreHomeShelves,
    setActiveTab,
    showToast,
  } = usePlayer();

  const fileRef = useRef<HTMLInputElement | null>(null);
  const folderRef = useRef<HTMLInputElement | null>(null);

  const activeFrontend = homeFrontends.find((f) => f.pluginId === homeSelection) ?? null;
  const likedTracks = tracks.filter((t) => t.liked);
  const visibleShelves = homeShelves.filter((shelf) => {
    if (page === 'radio') return /radio|station/i.test(shelf.title);
    if (page === 'new') return /new|recent|release|latest|fresh/i.test(shelf.title);
    return true;
  });

  const handleShelfItemClick = async (item: HomeShelfItem, shelfTracks?: HomeShelfItem[]) => {
    if (item.track) {
      const queue = (shelfTracks ?? [])
        .map((i) => i.track)
        .filter((t): t is NonNullable<typeof t> => Boolean(t));
      await playTrack(item.track, queue.length > 0 ? queue : undefined);
      return;
    }
    if (item.album?.pluginId) {
      await openCollection(item.album.pluginId, 'album', item.album.id, {
        title: item.album.title,
        subtitle: item.album.artist,
        artwork: item.album.artwork,
      });
      return;
    }
    if (item.playlist?.pluginId) {
      await openCollection(item.playlist.pluginId, 'playlist', item.playlist.id, {
        title: item.playlist.title,
        subtitle: item.playlist.author,
        artwork: item.playlist.artwork,
      });
      return;
    }
    if (item.artist?.pluginId) {
      await openCollection(item.artist.pluginId, 'artist', item.artist.id, {
        title: item.artist.name,
        subtitle: 'Artist',
        artwork: item.artist.artwork,
      });
    }
  };

  if (homeSelection === 'offline' && page !== 'home') {
    return <p className="reference-empty">Choose a music source to browse {page === 'radio' ? 'stations' : 'new releases'}.</p>;
  }

  const handleShelfQuickPlay = async (item: HomeShelfItem, shelfTracks?: HomeShelfItem[]) => {
    if (item.track) {
      await handleShelfItemClick(item, shelfTracks);
      return;
    }
    const pluginId = item.album?.pluginId || item.playlist?.pluginId || item.artist?.pluginId;
    const kind = item.album ? 'album' : item.playlist ? 'playlist' : 'artist';
    const id = item.album?.id || item.playlist?.id || item.artist?.id;
    if (!pluginId || !id) return;
    const detail = await pluginRuntime.fetchCatalogDetail(pluginId, kind, id);
    if (detail && 'tracks' in detail && detail.tracks.length > 0) {
      await playQueue(detail.tracks, 0);
    } else {
      showToast(`No playable tracks found`);
    }
  };

  // --- PLUGIN FRONTEND MODE (e.g., YouTube Music, JioSaavn, SoundCloud) ---
  if (homeSelection !== 'offline') {
    if (homeLoading && homeShelves.length === 0) {
      return (
        <div className="surface-stack" style={{ gap: 24 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Puzzle size={18} style={{ color: 'var(--md-primary)' }} />
            <span style={{ fontWeight: 700, fontSize: '1.1rem' }}>
              Loading {activeFrontend?.title ?? 'plugin'} Home...
            </span>
          </div>
          <div className="card-grid">
            {Array.from({ length: 12 }).map((_, i) => (
              <div key={i} className="home-skeleton-card" />
            ))}
          </div>
        </div>
      );
    }

    if (homeError && homeShelves.length === 0) {
      return (
        <div
          style={{
            minHeight: '100%',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 12,
            textAlign: 'center',
            padding: 24,
          }}
        >
          <AlertCircle size={32} style={{ color: 'var(--danger)' }} />
          <div style={{ fontWeight: 700, fontSize: '1.05rem' }}>
            Could not load {activeFrontend?.title ?? 'plugin'} Home
          </div>
          <div style={{ fontSize: '0.84rem', color: 'var(--md-on-surface-variant)', maxWidth: 460 }}>
            {homeError}
          </div>
          <div style={{ display: 'flex', gap: 10, marginTop: 4 }}>
            <button className="btn btn-primary btn-sm" onClick={() => void refreshHomeShelves()}>
              <RefreshCw size={14} /> Try again
            </button>
            <button className="btn btn-secondary btn-sm" onClick={() => setActiveTab('plugins')}>
              Plugins
            </button>
          </div>
        </div>
      );
    }

    if (homeShelves.length === 0) {
      return (
        <div
          style={{
            minHeight: '100%',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 10,
          }}
        >
          <div style={{ color: 'var(--md-on-surface-variant)' }}>
            {activeFrontend?.title ?? 'This provider'} returned no Home shelves.
          </div>
          <button className="btn btn-ghost btn-sm" onClick={() => void refreshHomeShelves()}>
            <RefreshCw size={14} /> Refresh
          </button>
        </div>
      );
    }

    return (
      <div>
        {visibleShelves.length === 0 && <p className="reference-empty">This source has no {page === 'radio' ? 'featured stations' : 'new releases'}.</p>}
        {visibleShelves.map((shelf, idx) => {
          const isRowsGrid = shelf.layout === 'ROWS_GRID' && shelf.items.every((i) => i.track);
          const isEditorial = appInterface === 'roselight' && idx === 0 && !isRowsGrid && page !== 'radio'
            && (page === 'new' || shelf.items.some((item) => item.album || item.playlist));
          const shelfTracks = shelf.items
            .map((i) => i.track)
            .filter((t): t is NonNullable<typeof t> => Boolean(t));

          return (
            <section className={isEditorial ? 'catalog-shelf is-editorial' : 'catalog-shelf'}
              data-testid={appInterface === 'metroflow' ? 'component-shelf' : undefined}
              key={`${shelf.pluginId}-${shelf.title}-${idx}`} style={{ marginBottom: 26 }}>
              <div className="section-bar">
                <h2 className="section-heading">{shelf.title}</h2>
                {shelfTracks.length > 0 && (
                  <button className="btn btn-ghost btn-sm" onClick={() => void playQueue(shelfTracks, 0)}>
                    <Play size={14} /> Play all
                  </button>
                )}
              </div>

              {isRowsGrid ? (
                <div className="rows-grid-shelf">
                  {shelf.items.slice(0, 16).map((item, i) => {
                    const track = item.track!;
                    return (
                      <div
                        key={`${track.id}-${i}`}
                        className="rows-grid-item"
                        role="button"
                        tabIndex={0}
                        onClick={() => void handleShelfItemClick(item, shelf.items)}
                        onKeyDown={(e) => e.key === 'Enter' && void handleShelfItemClick(item, shelf.items)}
                      >
                        <div className="track-thumb" style={{ width: 48, height: 48 }}>
                          {track.artworkUrl ? <img src={track.artworkUrl} alt="" /> : <Music2 size={18} opacity={0.5} />}
                        </div>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div className="track-title">{track.title}</div>
                          <div className="track-artist">
                            {track.artist}
                            {track.album ? ` · ${track.album}` : ''}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <ReferenceShelf appInterface={appInterface}>
                  {shelf.items.slice(0, 16).map((item, i) => {
                    const title =
                      item.track?.title || item.album?.title || item.artist?.name || item.playlist?.title || 'Item';
                    const subtitle =
                      item.track?.artist ||
                      item.album?.artist ||
                      item.playlist?.author ||
                      (item.artist ? 'Artist' : '');
                    const art =
                      item.track?.artworkUrl || item.album?.artwork || item.artist?.artwork || item.playlist?.artwork;
                    const isArtist = Boolean(item.artist && !item.track && !item.album && !item.playlist);
                    return (
                      <div
                        key={i}
                        className={isEditorial ? 'media-card editorial-card svelte-wpuam2' : 'media-card'}
                        role="button"
                        tabIndex={0}
                        onClick={() => void handleShelfItemClick(item, shelf.items)}
                        onKeyDown={(e) => e.key === 'Enter' && void handleShelfItemClick(item, shelf.items)}
                      >
                        <div className={isEditorial ? 'card-art-wrap editorial-card__artwork svelte-wpuam2' : 'card-art-wrap'}
                          style={isArtist ? { borderRadius: '50%' } : undefined}>
                          {art ? <img src={art} alt={title} /> : <Music2 size={36} opacity={0.4} />}
                          <button
                            className="card-play-fab"
                            aria-label={`Play ${title}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleShelfQuickPlay(item, shelf.items);
                            }}
                          >
                            <Play size={17} fill="currentColor" />
                          </button>
                        </div>
                        <div className={isEditorial ? 'editorial-card__description svelte-wpuam2' : undefined}
                          style={isArtist ? { textAlign: 'center' } : undefined}>
                          {isEditorial ? <h3 className="editorial-card__title svelte-wpuam2">{title}</h3>
                            : <div className="card-title">{title}</div>}
                          <div className="card-meta">{subtitle}</div>
                        </div>
                      </div>
                    );
                  })}
                </ReferenceShelf>
              )}
            </section>
          );
        })}

        {homeContinuation && (
          <div style={{ display: 'flex', justifyContent: 'center', marginTop: 12 }}>
            <button className="btn btn-tonal" onClick={() => void loadMoreHomeShelves()} disabled={homeLoading}>
              {homeLoading ? 'Loading more...' : 'Load more'}
            </button>
          </div>
        )}
      </div>
    );
  }

  // --- OFFLINE / LOCAL MUSIC FRONTEND MODE ---
  const fileInputs = (
    <>
      <input
        ref={fileRef}
        type="file"
        accept="audio/*,.flac,.mp3,.wav,.ogg,.opus,.m4a,.aac"
        multiple
        style={{ display: 'none' }}
        onChange={(e) => {
          if (e.target.files) void importLocalFiles(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={folderRef}
        type="file"
        multiple
        // @ts-expect-error webkitdirectory supported in major browsers
        webkitdirectory=""
        style={{ display: 'none' }}
        onChange={(e) => {
          if (e.target.files) void importLocalFiles(e.target.files);
          e.target.value = '';
        }}
      />
    </>
  );

  if (tracks.length === 0) {
    return (
      <div
        style={{
          minHeight: '100%',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 16,
          padding: 24,
        }}
      >
        {fileInputs}
        <div className="local-music-bar">
          <Music2 size={22} style={{ color: 'var(--md-primary)', flexShrink: 0 }} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 700, fontSize: '0.94rem' }}>Local music</div>
            <div style={{ fontSize: '0.8rem', color: 'var(--md-on-surface-variant)' }}>
              Add audio files or a music folder, or switch to a plugin frontend from Home ⌄ above.
            </div>
          </div>
          <button className="btn btn-ghost btn-sm" onClick={() => folderRef.current?.click()}>
            <FolderOpen size={14} /> Add folder
          </button>
          <button className="btn btn-ghost btn-sm" onClick={() => fileRef.current?.click()}>
            <Upload size={14} /> Add files
          </button>
        </div>

        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button className="btn btn-tonal btn-sm" onClick={() => void loadDemoShowcase()}>
            <Sparkles size={14} /> Load 24-bit Demo Tracks
          </button>
          <button className="btn btn-ghost btn-sm" onClick={() => setActiveTab('plugins')}>
            Plugins
          </button>
        </div>
      </div>
    );
  }

  return (
    <div>
      {fileInputs}
      {appInterface === 'metroflow' && (
        <section className="reference-quick-grid" aria-label="Quick access">
          {tracks.slice(0, 8).map((track) => (
            <button type="button" key={track.id} onClick={() => void playTrack(track, tracks)}>
              {track.artworkUrl ? <img src={track.artworkUrl} alt="" /> : <Music2 size={20} aria-hidden="true" />}
              <span>{track.title}</span>
            </button>
          ))}
        </section>
      )}

      <section data-testid={appInterface === 'metroflow' ? 'component-shelf' : undefined}>
        <div className="section-bar">
          <h2 className="section-heading">{appInterface === 'default' ? 'Quick picks' : 'Recently Added'}</h2>
          <div style={{ display: 'flex', gap: 6 }}>
            <button className="btn btn-secondary btn-sm" onClick={() => fileRef.current?.click()}>
              <Upload size={14} /> Add files
            </button>
            <button
              className="btn btn-tonal btn-sm"
              onClick={() => {
                const shuffled = [...tracks].sort(() => Math.random() - 0.5);
                void playQueue(shuffled, 0);
              }}
            >
              <Shuffle size={14} /> Shuffle all
            </button>
          </div>
        </div>

        <ReferenceShelf appInterface={appInterface}>
          {tracks.slice(0, 12).map((track) => (
            <div
              key={track.id}
              className="media-card"
              role="button"
              tabIndex={0}
              onClick={() => void playTrack(track, tracks)}
              onKeyDown={(e) => e.key === 'Enter' && void playTrack(track, tracks)}
            >
              <div className="card-art-wrap">
                {track.artworkUrl ? <img src={track.artworkUrl} alt={track.title} /> : <Disc3 size={38} opacity={0.4} />}
                <button
                  className="card-play-fab"
                  aria-label={`Play ${track.title}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    void playTrack(track, tracks);
                  }}
                >
                  <Play size={17} fill="currentColor" />
                </button>
              </div>
              <div className="card-title">{track.title}</div>
              <div className="card-meta">{track.artist}</div>
            </div>
          ))}
        </ReferenceShelf>
      </section>

      {likedTracks.length > 0 && (
        <section>
          <div className="section-bar">
            <h2 className="section-heading">Liked songs</h2>
            <button className="btn btn-ghost btn-sm" onClick={() => void playQueue(likedTracks, 0)}>
              Play all
            </button>
          </div>
          <ReferenceShelf appInterface={appInterface}>
            {likedTracks.slice(0, 8).map((track) => (
              <div
                key={track.id}
                className="media-card"
                role="button"
                tabIndex={0}
                onClick={() => void playTrack(track, likedTracks)}
                onKeyDown={(e) => e.key === 'Enter' && void playTrack(track, likedTracks)}
              >
                <div className="card-art-wrap">
                  {track.artworkUrl ? <img src={track.artworkUrl} alt={track.title} /> : <Music2 size={36} opacity={0.4} />}
                  <button className="card-play-fab" aria-label={`Play ${track.title}`}>
                    <Play size={17} fill="currentColor" />
                  </button>
                </div>
                <div className="card-title">{track.title}</div>
                <div className="card-meta">{track.artist}</div>
              </div>
            ))}
          </ReferenceShelf>
        </section>
      )}
    </div>
  );
}
