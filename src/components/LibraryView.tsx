import { useMemo, useRef, useState } from 'react';
import {
  Disc3,
  FolderOpen,
  Heart,
  ListPlus,
  LogIn,
  Music2,
  Play,
  Plus,
  Puzzle,
  Radio,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
  User,
} from 'lucide-react';
import { usePlayer } from '../context/PlayerContext';
import { formatDuration } from '../lib/formatters';
import { pluginRuntime } from '../lib/pluginRuntime';
import type { HomeShelfItem } from '../types/models';
import { AudioQualityBadge } from './AudioQualityBadge';

type OfflineFilter = 'all' | 'lossless' | 'liked' | 'playlists';
type PluginLibFilter = 'all' | 'tracks' | 'albums' | 'artists' | 'playlists';

/**
 * Mirrors MetroFuse Desktop `LibraryScreen.kt` + `MetroFuseHost.library(...)`:
 * - When active Music Frontend is 'offline': renders Local Offline Library + Local Playlists
 * - When active Music Frontend is a plugin (e.g. YouTube Music, SoundCloud):
 *   switches the Library tab to that frontend's account library via catalog.library(...),
 *   with a direct Proxied Sign-In prompt if the user is not signed in yet!
 */
export function LibraryView() {
  const {
    tracks,
    playlists,
    currentTrack,
    homeFrontends,
    homeSelection,
    selectHomeFrontend,
    pluginLibraryItems,
    pluginLibraryContinuation,
    pluginLibraryLoading,
    pluginLibraryError,
    refreshPluginLibrary,
    loadMorePluginLibrary,
    openPluginLogin,
    openCollection,
    playTrack,
    playQueue,
    addToQueue,
    canStartRadio,
    startRadio,
    toggleLike,
    deleteTrack,
    importLocalFiles,
    loadDemoShowcase,
    createPlaylist,
    addTrackToPlaylist,
    removeTrackFromPlaylist,
    deletePlaylist,
    showToast,
  } = usePlayer();

  const [offlineFilter, setOfflineFilter] = useState<OfflineFilter>('all');
  const [pluginFilter, setPluginFilter] = useState<PluginLibFilter>('all');
  const [likedOnlyMode, setLikedOnlyMode] = useState(false);
  const [query, setQuery] = useState('');
  const [selectedPlaylistId, setSelectedPlaylistId] = useState<string | null>(null);
  const [newPlaylistName, setNewPlaylistName] = useState('');
  const fileRef = useRef<HTMLInputElement | null>(null);
  const folderRef = useRef<HTMLInputElement | null>(null);

  const activeFrontend = homeFrontends.find((f) => f.pluginId === homeSelection) ?? null;
  const selectedPlaylist = playlists.find((p) => p.id === selectedPlaylistId) ?? null;

  const visibleLocalTracks = useMemo(() => {
    let base = tracks;
    if (offlineFilter === 'lossless') base = base.filter((t) => t.format?.lossless);
    else if (offlineFilter === 'liked') base = base.filter((t) => t.liked);
    else if (offlineFilter === 'playlists' && selectedPlaylist) {
      const byId = new Map(tracks.map((t) => [t.id, t]));
      base = selectedPlaylist.trackIds
        .map((id) => byId.get(id))
        .filter((t): t is NonNullable<typeof t> => Boolean(t));
    }

    const q = query.trim().toLowerCase();
    if (!q) return base;
    return base.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.artist.toLowerCase().includes(q) ||
        t.album.toLowerCase().includes(q) ||
        (t.format?.codec ?? '').toLowerCase().includes(q),
    );
  }, [tracks, offlineFilter, selectedPlaylist, query]);

  // --- PLUGIN FRONTEND LIBRARY MODE (e.g. YouTube Music Library) ---
  if (homeSelection !== 'offline') {
    const loginInfo = pluginRuntime.getPluginLoginInfo(homeSelection);
    const supportsLibrary = pluginRuntime.hasPluginLibrary(homeSelection);
    const supportsLikedSongs = pluginRuntime.supportsLikedSongs(homeSelection);

    const handlePluginLibItemClick = async (item: HomeShelfItem) => {
      if (item.track) {
        const allTracks = pluginLibraryItems.map((i) => i.track).filter((t): t is NonNullable<typeof t> => Boolean(t));
        await playTrack(item.track, allTracks);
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

    const handlePluginLibQuickPlay = async (item: HomeShelfItem) => {
      if (item.track) {
        await handlePluginLibItemClick(item);
        return;
      }
      const pluginId = item.album?.pluginId || item.playlist?.pluginId || item.artist?.pluginId;
      const kind = item.album ? 'album' : item.playlist ? 'playlist' : 'artist';
      const id = item.album?.id || item.playlist?.id || item.artist?.id;
      if (!pluginId || !id) return;
      const detail = await pluginRuntime.fetchCatalogDetail(pluginId, kind, id);
      if (detail && 'tracks' in detail && detail.tracks.length > 0) await playQueue(detail.tracks, 0);
      else showToast('No playable tracks found');
    };

    const filteredPluginItems = pluginLibraryItems.filter((item) => {
      if (pluginFilter === 'tracks' && !item.track) return false;
      if (pluginFilter === 'albums' && !item.album) return false;
      if (pluginFilter === 'artists' && !item.artist) return false;
      if (pluginFilter === 'playlists' && !item.playlist) return false;
      const q = query.trim().toLowerCase();
      if (!q) return true;
      const title = (item.track?.title || item.album?.title || item.artist?.name || item.playlist?.title || '').toLowerCase();
      const sub = (item.track?.artist || item.album?.artist || item.playlist?.author || '').toLowerCase();
      return title.includes(q) || sub.includes(q);
    });

    const trackItems = filteredPluginItems.filter((i) => i.track);
    const cardItems = filteredPluginItems.filter((i) => !i.track);

    return (
      <div>
        <div className="section-bar" style={{ marginTop: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <h1 className="section-heading" style={{ fontSize: '1.45rem' }}>
              {activeFrontend?.title || 'Plugin'} Library
            </h1>
            {loginInfo.state.loggedIn && loginInfo.state.accountName && (
              <span className="pill-badge primary">{loginInfo.state.accountName}</span>
            )}
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {loginInfo.supported && !loginInfo.state.loggedIn && (
              <button className="btn btn-primary btn-sm" onClick={() => openPluginLogin(homeSelection)}>
                <LogIn size={14} /> Sign in
              </button>
            )}
            <button
              className="btn btn-secondary btn-sm"
              onClick={() => void refreshPluginLibrary(likedOnlyMode)}
              disabled={pluginLibraryLoading}
            >
              <RefreshCw size={14} /> Refresh
            </button>
            <button className="btn btn-ghost btn-sm" onClick={() => void selectHomeFrontend('offline')}>
              Local files
            </button>
          </div>
        </div>

        {!supportsLibrary ? (
          <div className="surface-card" style={{ textAlign: 'center', padding: 40 }}>
            <Puzzle size={32} style={{ color: 'var(--md-primary)', marginBottom: 10 }} />
            <div style={{ fontWeight: 700, marginBottom: 6 }}>
              {activeFrontend?.title || 'This frontend'} does not provide an account library
            </div>
            <div style={{ fontSize: '0.84rem', color: 'var(--md-on-surface-variant)', marginBottom: 16 }}>
              Switch to Offline in the top-left selector to manage your local files and playlists.
            </div>
            <button className="btn btn-tonal btn-sm" onClick={() => void selectHomeFrontend('offline')}>
              Switch to Offline Library
            </button>
          </div>
        ) : loginInfo.supported && !loginInfo.state.loggedIn ? (
          <div className="surface-card" style={{ textAlign: 'center', padding: 44 }}>
            <LogIn size={34} style={{ color: 'var(--md-primary)', marginBottom: 12 }} />
            <div style={{ fontWeight: 700, fontSize: '1.08rem', marginBottom: 6 }}>
              Sign in to {activeFrontend?.title || 'this provider'}
            </div>
            <div style={{ fontSize: '0.86rem', color: 'var(--md-on-surface-variant)', maxWidth: 440, margin: '0 auto 18px' }}>
              Sign in via MetroFuse Web&apos;s proxied login session to access your saved playlists, albums, artists, and liked songs.
            </div>
            <button className="btn btn-primary" onClick={() => openPluginLogin(homeSelection)}>
              <LogIn size={16} /> Sign in to {activeFrontend?.title}
            </button>
          </div>
        ) : (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 16 }}>
              <div className="chip-row">
                <button
                  className={`chip ${!likedOnlyMode && pluginFilter === 'all' ? 'active' : ''}`}
                  onClick={() => {
                    setPluginFilter('all');
                    if (likedOnlyMode) {
                      setLikedOnlyMode(false);
                      void refreshPluginLibrary(false);
                    }
                  }}
                >
                  All ({pluginLibraryItems.length})
                </button>
                {supportsLikedSongs && (
                  <button
                    className={`chip ${likedOnlyMode ? 'active' : ''}`}
                    onClick={() => {
                      setLikedOnlyMode(true);
                      setPluginFilter('all');
                      void refreshPluginLibrary(true);
                    }}
                  >
                    Liked songs
                  </button>
                )}
                <button
                  className={`chip ${!likedOnlyMode && pluginFilter === 'playlists' ? 'active' : ''}`}
                  onClick={() => {
                    setLikedOnlyMode(false);
                    setPluginFilter('playlists');
                  }}
                >
                  Playlists
                </button>
                <button
                  className={`chip ${!likedOnlyMode && pluginFilter === 'albums' ? 'active' : ''}`}
                  onClick={() => {
                    setLikedOnlyMode(false);
                    setPluginFilter('albums');
                  }}
                >
                  Albums
                </button>
                <button
                  className={`chip ${!likedOnlyMode && pluginFilter === 'artists' ? 'active' : ''}`}
                  onClick={() => {
                    setLikedOnlyMode(false);
                    setPluginFilter('artists');
                  }}
                >
                  Artists
                </button>
              </div>

              <input
                type="search"
                placeholder={`Filter ${activeFrontend?.title || ''} library...`}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                style={{
                  padding: '7px 14px',
                  borderRadius: 999,
                  border: '1px solid var(--md-outline-variant)',
                  background: 'var(--md-surface-container)',
                  minWidth: 210,
                  fontSize: '0.84rem',
                }}
              />
            </div>

            {pluginLibraryError && (
              <div className="surface-card" style={{ color: 'var(--danger)', marginBottom: 14 }}>
                {pluginLibraryError}
              </div>
            )}

            {pluginLibraryLoading && pluginLibraryItems.length === 0 ? (
              <div className="card-grid">
                {Array.from({ length: 8 }).map((_, i) => (
                  <div key={i} className="home-skeleton-card" />
                ))}
              </div>
            ) : filteredPluginItems.length === 0 ? (
              <div className="surface-card" style={{ textAlign: 'center', padding: 36, color: 'var(--md-on-surface-variant)' }}>
                No items in your {activeFrontend?.title} library match this filter.
              </div>
            ) : (
              <div className="surface-stack" style={{ gap: 22 }}>
                {cardItems.length > 0 && (
                  <div className="card-grid">
                    {cardItems.map((item, i) => {
                      const title = item.album?.title || item.artist?.name || item.playlist?.title || 'Item';
                      const sub = item.album?.artist || item.playlist?.author || (item.artist ? 'Artist' : '');
                      const art = item.album?.artwork || item.artist?.artwork || item.playlist?.artwork;
                      const isArtist = Boolean(item.artist);
                      return (
                        <div key={i} className="media-card" onClick={() => void handlePluginLibItemClick(item)}>
                          <div className="card-art-wrap" style={isArtist ? { borderRadius: '50%' } : undefined}>
                            {art ? <img src={art} alt={title} /> : isArtist ? <User size={34} opacity={0.45} /> : <Disc3 size={34} opacity={0.45} />}
                            <button
                              className="card-play-fab"
                              aria-label={`Play ${title}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                void handlePluginLibQuickPlay(item);
                              }}
                            >
                              <Play size={17} fill="currentColor" />
                            </button>
                          </div>
                          <div className="card-title">{title}</div>
                          <div className="card-meta">{sub}</div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {trackItems.length > 0 && (
                  <div className="track-list">
                    {trackItems.map((item, idx) => {
                      const track = item.track!;
                      return (
                        <div
                          key={`${track.id}-${idx}`}
                          className={`track-row ${currentTrack?.id === track.id ? 'playing' : ''}`}
                          onClick={() => void handlePluginLibItemClick(item)}
                        >
                          <span className="mono hide-mobile" style={{ textAlign: 'center', opacity: 0.7 }}>
                            {idx + 1}
                          </span>
                          <div className="track-thumb">
                            {track.artworkUrl ? <img src={track.artworkUrl} alt="" /> : <Music2 size={16} />}
                          </div>
                          <div className="track-title-col">
                            <div className="track-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{track.title}</span>
                              {track.extras?.explicit === 'true' && (
                                <span className="pill-badge mono" style={{ padding: '1px 5px', fontSize: '0.64rem', flexShrink: 0 }}>
                                  E
                                </span>
                              )}
                            </div>
                            <div className="track-artist">{track.artist}</div>
                          </div>
                          <div className="track-album hide-mobile">{track.album}</div>
                          <span className="pill-badge mono hide-mobile">{activeFrontend?.title}</span>
                          <span className="mono" style={{ fontSize: '0.78rem' }}>
                            {formatDuration(track.durationMs)}
                          </span>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 2 }} onClick={(e) => e.stopPropagation()}>
                            {canStartRadio(track) && (
                              <button
                                className="icon-btn"
                                style={{ width: 32, height: 32 }}
                                title="Start radio"
                                onClick={() => void startRadio(track)}
                              >
                                <Radio size={14} />
                              </button>
                            )}
                            <button
                              className="icon-btn"
                              style={{ width: 32, height: 32 }}
                              title="Add to queue"
                              onClick={() => addToQueue([track])}
                            >
                              <ListPlus size={15} />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {pluginLibraryContinuation && (
                  <div style={{ display: 'flex', justifyContent: 'center' }}>
                    <button
                      className="btn btn-tonal btn-sm"
                      onClick={() => void loadMorePluginLibrary(likedOnlyMode)}
                      disabled={pluginLibraryLoading}
                    >
                      {pluginLibraryLoading ? 'Loading...' : 'Load more'}
                    </button>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>
    );
  }

  // --- OFFLINE LOCAL LIBRARY MODE ---
  const handleCreatePlaylist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPlaylistName.trim()) return;
    const pl = await createPlaylist(newPlaylistName);
    setNewPlaylistName('');
    setSelectedPlaylistId(pl.id);
    setOfflineFilter('playlists');
  };

  return (
    <div>
      <div className="section-bar" style={{ marginTop: 0 }}>
        <div>
          <h1 className="section-heading" style={{ fontSize: '1.45rem' }}>
            Local Library
          </h1>
          <div style={{ fontSize: '0.82rem', color: 'var(--md-on-surface-variant)' }}>
            Stored offline in IndexedDB · Drag & drop FLAC, WAV, OPUS, M4A, or MP3 anywhere
          </div>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="btn btn-primary btn-sm" onClick={() => fileRef.current?.click()}>
            <Upload size={14} /> Add files
          </button>
          <button className="btn btn-secondary btn-sm" onClick={() => folderRef.current?.click()}>
            <FolderOpen size={14} /> Add folder
          </button>
          {tracks.length === 0 && (
            <button className="btn btn-tonal btn-sm" onClick={() => void loadDemoShowcase()}>
              <Sparkles size={14} /> Demo tracks
            </button>
          )}
        </div>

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
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 16 }}>
        <div className="chip-row">
          <button className={`chip ${offlineFilter === 'all' ? 'active' : ''}`} onClick={() => setOfflineFilter('all')}>
            Tracks ({tracks.length})
          </button>
          <button className={`chip ${offlineFilter === 'lossless' ? 'active' : ''}`} onClick={() => setOfflineFilter('lossless')}>
            Lossless / Hi-Res ({tracks.filter((t) => t.format?.lossless).length})
          </button>
          <button className={`chip ${offlineFilter === 'liked' ? 'active' : ''}`} onClick={() => setOfflineFilter('liked')}>
            Liked ({tracks.filter((t) => t.liked).length})
          </button>
          <button className={`chip ${offlineFilter === 'playlists' ? 'active' : ''}`} onClick={() => setOfflineFilter('playlists')}>
            Playlists ({playlists.length})
          </button>
        </div>

        <input
          type="search"
          placeholder="Filter local library..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          style={{
            padding: '7px 14px',
            borderRadius: 999,
            border: '1px solid var(--md-outline-variant)',
            background: 'var(--md-surface-container)',
            minWidth: 210,
            fontSize: '0.84rem',
          }}
        />
      </div>

      {offlineFilter === 'playlists' && (
        <div className="surface-card" style={{ marginBottom: 18 }}>
          <form onSubmit={handleCreatePlaylist} style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
            <input
              type="text"
              placeholder="New playlist name..."
              value={newPlaylistName}
              onChange={(e) => setNewPlaylistName(e.target.value)}
              style={{
                flex: 1,
                padding: '8px 14px',
                borderRadius: 999,
                border: '1px solid var(--md-outline-variant)',
                background: 'var(--md-surface-container)',
              }}
            />
            <button type="submit" className="btn btn-primary btn-sm">
              <Plus size={14} /> Create Playlist
            </button>
          </form>

          {playlists.length === 0 ? (
            <div style={{ fontSize: '0.84rem', color: 'var(--md-on-surface-variant)' }}>
              No local playlists yet. Create one above, then add any track from your library.
            </div>
          ) : (
            <div className="chip-row">
              {playlists.map((pl) => (
                <div key={pl.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <button
                    className={`chip ${selectedPlaylistId === pl.id ? 'active' : ''}`}
                    onClick={() => setSelectedPlaylistId(pl.id)}
                  >
                    {pl.name} ({pl.trackIds.length})
                  </button>
                  <button
                    className="icon-btn"
                    style={{ width: 26, height: 26 }}
                    title="Delete playlist"
                    onClick={() => {
                      if (selectedPlaylistId === pl.id) setSelectedPlaylistId(null);
                      void deletePlaylist(pl.id);
                    }}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {visibleLocalTracks.length === 0 ? (
        <div className="surface-card" style={{ textAlign: 'center', padding: 40 }}>
          <Music2 size={34} style={{ color: 'var(--md-primary)', marginBottom: 10 }} />
          <div style={{ fontWeight: 700, fontSize: '1.02rem', marginBottom: 6 }}>
            {offlineFilter === 'playlists' && !selectedPlaylist ? 'Select a playlist above' : 'No local tracks yet'}
          </div>
          <div style={{ color: 'var(--md-on-surface-variant)', fontSize: '0.86rem', marginBottom: 16 }}>
            Drop audio files anywhere in the window, scan a folder, or load the 24-bit studio demo tracks.
          </div>
          <div style={{ display: 'flex', justifyContent: 'center', gap: 10, flexWrap: 'wrap' }}>
            <button className="btn btn-primary btn-sm" onClick={() => fileRef.current?.click()}>
              <Upload size={14} /> Add files
            </button>
            <button className="btn btn-tonal btn-sm" onClick={() => void loadDemoShowcase()}>
              <Sparkles size={14} /> Load demo tracks
            </button>
          </div>
        </div>
      ) : (
        <div className="track-list">
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 8 }}>
            <button className="btn btn-tonal btn-sm" onClick={() => void playQueue(visibleLocalTracks, 0)}>
              <Play size={14} /> Play all ({visibleLocalTracks.length})
            </button>
          </div>
          {visibleLocalTracks.map((track, idx) => {
            const isPlaying = currentTrack?.id === track.id;
            return (
              <div
                key={track.id}
                className={`track-row ${isPlaying ? 'playing' : ''}`}
                onClick={() => void playTrack(track, visibleLocalTracks)}
              >
                <span className="mono hide-mobile" style={{ textAlign: 'center', fontSize: '0.78rem', opacity: 0.7 }}>
                  {idx + 1}
                </span>
                <div className="track-thumb">
                  {track.artworkUrl ? <img src={track.artworkUrl} alt="" /> : <Music2 size={18} opacity={0.5} />}
                </div>
                <div className="track-title-col">
                  <div className="track-title">{track.title}</div>
                  <div className="track-artist">{track.artist}</div>
                </div>
                <div className="track-album hide-mobile">{track.album}</div>
                <div className="hide-mobile">
                  <AudioQualityBadge format={track.format} />
                </div>
                <span className="mono" style={{ fontSize: '0.78rem', opacity: 0.8 }}>
                  {formatDuration(track.durationMs)}
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 2 }} onClick={(e) => e.stopPropagation()}>
                  <button
                    className="icon-btn"
                    style={{ width: 32, height: 32 }}
                    title={track.liked ? 'Unlike' : 'Like'}
                    onClick={() => void toggleLike(track.id)}
                  >
                    <Heart
                      size={15}
                      fill={track.liked ? 'var(--md-tertiary)' : 'none'}
                      color={track.liked ? 'var(--md-tertiary)' : 'currentColor'}
                    />
                  </button>
                  <button
                    className="icon-btn"
                    style={{ width: 32, height: 32 }}
                    title="Add to queue"
                    onClick={() => addToQueue([track])}
                  >
                    <ListPlus size={15} />
                  </button>
                  {playlists.length > 0 && offlineFilter !== 'playlists' && (
                    <select
                      aria-label="Add to playlist"
                      defaultValue=""
                      onChange={(e) => {
                        if (e.target.value) void addTrackToPlaylist(e.target.value, track.id);
                        e.target.value = '';
                      }}
                      style={{
                        background: 'var(--md-surface-container-high)',
                        border: '1px solid var(--md-outline-variant)',
                        borderRadius: 8,
                        fontSize: '0.72rem',
                        padding: '3px 4px',
                        maxWidth: 84,
                      }}
                    >
                      <option value="">+ List</option>
                      {playlists.map((pl) => (
                        <option key={pl.id} value={pl.id}>
                          {pl.name}
                        </option>
                      ))}
                    </select>
                  )}
                  <button
                    className="icon-btn"
                    style={{ width: 32, height: 32 }}
                    title={offlineFilter === 'playlists' && selectedPlaylist ? 'Remove from playlist' : 'Delete track'}
                    onClick={() => {
                      if (offlineFilter === 'playlists' && selectedPlaylist) {
                        void removeTrackFromPlaylist(selectedPlaylist.id, track.id);
                      } else {
                        void deleteTrack(track.id);
                      }
                    }}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
