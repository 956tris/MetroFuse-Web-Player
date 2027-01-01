import { useEffect, useState } from 'react';
import { Disc3, HardDrive, ListPlus, Music2, Puzzle, Radio, Search, User } from 'lucide-react';
import { usePlayer } from '../context/PlayerContext';
import { formatDuration } from '../lib/formatters';
import { pluginRuntime } from '../lib/pluginRuntime';
import type { CatalogAlbum, CatalogArtist, CatalogPlaylist, SearchResults } from '../types/models';
import { AudioQualityBadge } from './AudioQualityBadge';

/**
 * Mirrors MetroFuse Desktop `MetroFuseHost.search(...)`:
 * Exclusively scoped to the active Music Frontend (`homeSelection`):
 * - Offline -> searches Local Library only
 * - Plugin frontend (e.g. YouTube Music) -> searches ONLY that frontend, clears stale results on frontend swap,
 *   and re-runs active query automatically when switching frontends!
 */
export function SearchView() {
  const {
    tracks,
    homeFrontends,
    homeSelection,
    globalSearchQuery,
    setGlobalSearchQuery,
    playTrack,
    playSearchTrack,
    openCollection,
    addToQueue,
    canStartRadio,
    startRadio,
    setActiveTab,
  } = usePlayer();

  const [query, setQuery] = useState(globalSearchQuery);
  const [searching, setSearching] = useState(false);
  const [pluginResults, setPluginResults] = useState<SearchResults>({
    tracks: [],
    albums: [],
    artists: [],
    playlists: [],
  });

  const activeFrontend = homeFrontends.find((f) => f.pluginId === homeSelection) ?? null;

  useEffect(() => {
    setQuery(globalSearchQuery);
  }, [globalSearchQuery]);

  // Clear stale results & auto-rerun search for the new frontend whenever homeSelection or globalSearchQuery changes!
  useEffect(() => {
    let cancelled = false;

    if (homeSelection === 'offline') {
      setPluginResults({ tracks: [], albums: [], artists: [], playlists: [] });
      setSearching(false);
      return;
    }

    const trimmed = globalSearchQuery.trim();
    if (!trimmed) {
      setPluginResults({ tracks: [], albums: [], artists: [], playlists: [] });
      setSearching(false);
      return;
    }

    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const res = await pluginRuntime.searchForPlugin(homeSelection, trimmed, 25);
        if (!cancelled) setPluginResults(res);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 450);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [homeSelection, globalSearchQuery]);

  const localMatches =
    homeSelection === 'offline' && query.trim()
      ? tracks.filter((t) => {
          const q = query.trim().toLowerCase();
          return (
            t.title.toLowerCase().includes(q) ||
            t.artist.toLowerCase().includes(q) ||
            t.album.toLowerCase().includes(q)
          );
        })
      : [];

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setGlobalSearchQuery(query);
  };

  const openDetail = async (
    pluginId: string | undefined,
    kind: 'album' | 'artist' | 'playlist',
    item: CatalogAlbum | CatalogArtist | CatalogPlaylist,
  ) => {
    if (!pluginId) return;
    const title = 'title' in item ? item.title : item.name;
    const subtitle = 'artist' in item ? item.artist : 'author' in item ? item.author : 'Artist';
    await openCollection(pluginId, kind, item.id, { title, subtitle, artwork: item.artwork });
  };

  return (
    <div>
      <div className="section-bar" style={{ marginTop: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <h1 className="section-heading" style={{ fontSize: '1.45rem' }}>
            Search
          </h1>
          <span className="pill-badge primary">
            {homeSelection === 'offline' ? <HardDrive size={12} /> : <Puzzle size={12} />}
            {activeFrontend?.title ?? 'Offline Local Library'}
          </span>
        </div>
        {homeSelection === 'offline' && homeFrontends.length === 0 && (
          <button className="btn btn-tonal btn-sm" onClick={() => setActiveTab('plugins')}>
            Install streaming plugins
          </button>
        )}
      </div>

      <form onSubmit={handleSubmit} style={{ display: 'flex', gap: 10, marginBottom: 20 }}>
        <div
          style={{
            flex: 1,
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            background: 'var(--md-surface-container)',
            border: '1px solid var(--md-outline-variant)',
            borderRadius: 999,
            padding: '9px 16px',
          }}
        >
          <Search size={17} style={{ color: 'var(--md-on-surface-variant)' }} />
          <input
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setGlobalSearchQuery(e.target.value);
            }}
            placeholder={
              activeFrontend
                ? `Search ${activeFrontend.title} songs, albums, artists, playlists...`
                : 'Search local offline library...'
            }
            style={{ width: '100%', border: 'none', background: 'transparent', outline: 'none' }}
          />
        </div>
        <button type="submit" className="btn btn-primary btn-sm" disabled={searching}>
          {searching ? 'Searching...' : 'Search'}
        </button>
      </form>

      {homeSelection === 'offline' ? (
        localMatches.length > 0 ? (
          <section>
            <h2 className="section-heading" style={{ marginBottom: 10 }}>
              Local songs ({localMatches.length})
            </h2>
            <div className="track-list">
              {localMatches.map((track, idx) => (
                <div key={track.id} className="track-row" onClick={() => void playTrack(track, localMatches)}>
                  <span className="mono hide-mobile" style={{ textAlign: 'center', opacity: 0.7 }}>
                    {idx + 1}
                  </span>
                  <div className="track-thumb">
                    {track.artworkUrl ? <img src={track.artworkUrl} alt="" /> : <Music2 size={16} />}
                  </div>
                  <div className="track-title-col">
                    <div className="track-title">{track.title}</div>
                    <div className="track-artist">{track.artist}</div>
                  </div>
                  <div className="track-album hide-mobile">{track.album}</div>
                  <div className="hide-mobile">
                    <AudioQualityBadge format={track.format} />
                  </div>
                  <span className="mono" style={{ fontSize: '0.78rem' }}>
                    {formatDuration(track.durationMs)}
                  </span>
                  <button
                    className="icon-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      addToQueue([track]);
                    }}
                  >
                    <ListPlus size={15} />
                  </button>
                </div>
              ))}
            </div>
          </section>
        ) : query.trim() ? (
          <div className="surface-card" style={{ textAlign: 'center', padding: 36, color: 'var(--md-on-surface-variant)' }}>
            No local tracks match &ldquo;{query}&rdquo;.
          </div>
        ) : null
      ) : (
        <>
          {searching && pluginResults.tracks.length === 0 && (
            <div className="surface-card" style={{ textAlign: 'center', padding: 32, color: 'var(--md-on-surface-variant)' }}>
              Searching {activeFrontend?.title}...
            </div>
          )}

          {pluginResults.tracks.length > 0 && (
            <section style={{ marginBottom: 24 }}>
              <h2 className="section-heading" style={{ marginBottom: 10 }}>
                Songs ({pluginResults.tracks.length})
              </h2>
              <div className="track-list">
                {pluginResults.tracks.map((track, idx) => (
                  <div
                    key={`${track.id}-${idx}`}
                    className="track-row"
                    onClick={() => void playSearchTrack(track)}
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
                    <div
                      className="track-album hide-mobile"
                      style={track.extras?.albumId && track.pluginId ? { cursor: 'pointer' } : undefined}
                      onClick={(e) => {
                        if (track.extras?.albumId && track.pluginId) {
                          e.stopPropagation();
                          void openCollection(track.pluginId, 'album', track.extras.albumId, {
                            title: track.album,
                            subtitle: track.artist,
                            artwork: track.artworkUrl,
                          });
                        }
                      }}
                    >
                      {track.album}
                    </div>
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
                ))}
              </div>
            </section>
          )}

          {pluginResults.albums.length > 0 && (
            <section style={{ marginBottom: 24 }}>
              <h2 className="section-heading" style={{ marginBottom: 10 }}>
                Albums
              </h2>
              <div className="card-grid">
                {pluginResults.albums.map((album) => (
                  <div
                    key={`${album.pluginId}-${album.id}`}
                    className="media-card"
                    onClick={() => void openDetail(album.pluginId, 'album', album)}
                  >
                    <div className="card-art-wrap">
                      {album.artwork ? <img src={album.artwork} alt={album.title} /> : <Disc3 size={36} opacity={0.45} />}
                    </div>
                    <div className="card-title">{album.title}</div>
                    <div className="card-meta">{album.artist}</div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {pluginResults.artists.length > 0 && (
            <section style={{ marginBottom: 24 }}>
              <h2 className="section-heading" style={{ marginBottom: 10 }}>
                Artists
              </h2>
              <div className="card-grid">
                {pluginResults.artists.map((artist) => (
                  <div
                    key={`${artist.pluginId}-${artist.id}`}
                    className="media-card"
                    onClick={() => void openDetail(artist.pluginId, 'artist', artist)}
                  >
                    <div className="card-art-wrap" style={{ borderRadius: '50%' }}>
                      {artist.artwork ? <img src={artist.artwork} alt={artist.name} /> : <User size={36} opacity={0.45} />}
                    </div>
                    <div className="card-title" style={{ textAlign: 'center' }}>
                      {artist.name}
                    </div>
                    <div className="card-meta" style={{ textAlign: 'center' }}>
                      Artist
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {pluginResults.playlists.length > 0 && (
            <section>
              <h2 className="section-heading" style={{ marginBottom: 10 }}>
                Playlists
              </h2>
              <div className="card-grid">
                {pluginResults.playlists.map((pl) => (
                  <div
                    key={`${pl.pluginId}-${pl.id}`}
                    className="media-card"
                    onClick={() => void openDetail(pl.pluginId, 'playlist', pl)}
                  >
                    <div className="card-art-wrap">
                      {pl.artwork ? <img src={pl.artwork} alt={pl.title} /> : <Music2 size={36} opacity={0.45} />}
                    </div>
                    <div className="card-title">{pl.title}</div>
                    <div className="card-meta">{pl.author || 'Playlist'}</div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
