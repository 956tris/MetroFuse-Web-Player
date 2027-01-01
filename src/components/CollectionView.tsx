import { ArrowLeft, Disc3, ListPlus, Music2, Play, Radio, Shuffle, User } from 'lucide-react';
import { usePlayer } from '../context/PlayerContext';
import { formatDuration } from '../lib/formatters';

/**
 * Mirrors MetroFuse Desktop `PlaylistScreen.kt`, `AlbumScreen.kt`, and `ArtistScreenHost.kt`:
 * Displays full header (artwork, title, subtitle, track count, total duration, Play/Shuffle/Queue buttons),
 * complete playable tracklist, and (for Artists) clickable Albums grid with back navigation.
 */
export function CollectionView() {
  const {
    collectionView,
    collectionLoading,
    collectionError,
    closeCollection,
    openCollection,
    currentTrack,
    playTrack,
    playQueue,
    addToQueue,
    canStartRadio,
    startRadio,
  } = usePlayer();

  if (!collectionView) return null;

  const { kind, title, subtitle, artwork, tracks, albums, biography, monthlyListeners, relatedArtists, playlists, pluginId } =
    collectionView;
  const isArtist = kind === 'artist';
  const totalDurationMs = tracks.reduce((sum, t) => sum + (t.durationMs || 0), 0);

  return (
    <div className="surface-stack" style={{ gap: 20 }}>
      <div>
        <button className="btn btn-ghost btn-sm" onClick={closeCollection}>
          <ArrowLeft size={15} /> Back
        </button>
      </div>

      <div className="collection-header">
        <div
          className="collection-artwork"
          style={isArtist ? { borderRadius: '50%' } : undefined}
        >
          {artwork ? (
            <img src={artwork} alt={title} />
          ) : isArtist ? (
            <User size={64} opacity={0.45} />
          ) : (
            <Disc3 size={64} opacity={0.45} />
          )}
        </div>

        <div style={{ flex: 1, minWidth: 220, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <span className="pill-badge primary" style={{ alignSelf: 'flex-start', textTransform: 'capitalize' }}>
            {kind}
          </span>
          <h1 style={{ margin: 0, fontSize: 'clamp(1.45rem, 2.5vw, 2.1rem)', fontWeight: 800, lineHeight: 1.15 }}>
            {title}
          </h1>
          {(subtitle || monthlyListeners) && (
            <div style={{ fontSize: '0.92rem', color: 'var(--md-on-surface-variant)' }}>
              {[subtitle, monthlyListeners].filter(Boolean).join(' · ')}
            </div>
          )}
          <div style={{ fontSize: '0.82rem', color: 'var(--md-outline)' }}>
            {tracks.length} {tracks.length === 1 ? 'song' : 'songs'}
            {totalDurationMs > 0 ? ` · ${formatDuration(totalDurationMs)}` : ''}
          </div>

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 6 }}>
            <button
              className="btn btn-primary"
              disabled={tracks.length === 0}
              onClick={() => void playQueue(tracks, 0)}
            >
              <Play size={16} fill="currentColor" /> Play
            </button>
            <button
              className="btn btn-tonal"
              disabled={tracks.length === 0}
              onClick={() => {
                const shuffled = [...tracks].sort(() => Math.random() - 0.5);
                void playQueue(shuffled, 0);
              }}
            >
              <Shuffle size={15} /> Shuffle
            </button>
            <button
              className="btn btn-secondary"
              disabled={tracks.length === 0}
              onClick={() => addToQueue(tracks)}
            >
              <ListPlus size={15} /> Add to queue
            </button>
          </div>
        </div>
      </div>

      {collectionError && (
        <div className="surface-card" style={{ color: 'var(--danger)' }}>
          {collectionError}
        </div>
      )}

      {collectionLoading ? (
        <div className="surface-stack" style={{ gap: 8 }}>
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="home-skeleton-card" style={{ aspectRatio: 'auto', height: 54 }} />
          ))}
        </div>
      ) : tracks.length === 0 ? (
        <div className="surface-card" style={{ textAlign: 'center', padding: 36, color: 'var(--md-on-surface-variant)' }}>
          No tracks found in this {kind}.
        </div>
      ) : (
        <section>
          {isArtist && (
            <h2 className="section-heading" style={{ marginBottom: 10 }}>
              Top songs
            </h2>
          )}
          <div className="track-list">
            {tracks.map((track, idx) => {
              const isPlaying = currentTrack?.id === track.id;
              return (
                <div
                  key={`${track.id}-${idx}`}
                  className={`track-row ${isPlaying ? 'playing' : ''}`}
                  onClick={() => void playTrack(track, tracks)}
                >
                  <span className="mono hide-mobile" style={{ textAlign: 'center', fontSize: '0.78rem', opacity: 0.7 }}>
                    {idx + 1}
                  </span>
                  <div className="track-thumb">
                    {track.artworkUrl ? <img src={track.artworkUrl} alt="" /> : <Music2 size={16} opacity={0.5} />}
                  </div>
                  <div className="track-title-col">
                    <div className="track-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{track.title}</span>
                      {track.extras?.explicit === 'true' && (
                        <span
                          className="pill-badge mono"
                          style={{ padding: '1px 5px', fontSize: '0.64rem', flexShrink: 0 }}
                          title="Explicit"
                        >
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
                  <span />
                  <span className="mono" style={{ fontSize: '0.78rem', opacity: 0.8 }}>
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
        </section>
      )}

      {albums && albums.length > 0 && (
        <section>
          <h2 className="section-heading" style={{ marginBottom: 12 }}>
            Albums
          </h2>
          <div className="card-grid">
            {albums.map((album) => (
              <div
                key={album.id}
                className="media-card"
                onClick={() =>
                  void openCollection(pluginId, 'album', album.id, {
                    title: album.title,
                    subtitle: album.artist,
                    artwork: album.artwork,
                  })
                }
              >
                <div className="card-art-wrap">
                  {album.artwork ? <img src={album.artwork} alt={album.title} /> : <Disc3 size={34} opacity={0.45} />}
                </div>
                <div className="card-title">{album.title}</div>
                <div className="card-meta">{album.artist}</div>
              </div>
            ))}
          </div>
        </section>
      )}

      {playlists && playlists.length > 0 && (
        <section>
          <h2 className="section-heading" style={{ marginBottom: 12 }}>
            Playlists
          </h2>
          <div className="card-grid">
            {playlists.map((pl) => (
              <div
                key={pl.id}
                className="media-card"
                onClick={() =>
                  void openCollection(pluginId, 'playlist', pl.id, {
                    title: pl.title,
                    subtitle: pl.author,
                    artwork: pl.artwork,
                  })
                }
              >
                <div className="card-art-wrap">
                  {pl.artwork ? <img src={pl.artwork} alt={pl.title} /> : <Music2 size={34} opacity={0.45} />}
                </div>
                <div className="card-title">{pl.title}</div>
                <div className="card-meta">{pl.author || 'Playlist'}</div>
              </div>
            ))}
          </div>
        </section>
      )}

      {relatedArtists && relatedArtists.length > 0 && (
        <section>
          <h2 className="section-heading" style={{ marginBottom: 12 }}>
            Fans also like
          </h2>
          <div className="card-grid">
            {relatedArtists.map((rel) => (
              <div
                key={rel.id}
                className="media-card"
                onClick={() =>
                  void openCollection(pluginId, 'artist', rel.id, {
                    title: rel.name,
                    subtitle: 'Artist',
                    artwork: rel.artwork,
                  })
                }
              >
                <div className="card-art-wrap" style={{ borderRadius: '50%' }}>
                  {rel.artwork ? <img src={rel.artwork} alt={rel.name} /> : <User size={34} opacity={0.45} />}
                </div>
                <div className="card-title" style={{ textAlign: 'center' }}>
                  {rel.name}
                </div>
                <div className="card-meta" style={{ textAlign: 'center' }}>
                  Artist
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {biography && (
        <section className="surface-card">
          <h2 className="section-heading" style={{ marginBottom: 8 }}>
            About
          </h2>
          <p style={{ margin: 0, fontSize: '0.88rem', color: 'var(--md-on-surface-variant)', lineHeight: 1.6, whiteSpace: 'pre-line' }}>
            {biography}
          </p>
        </section>
      )}
    </div>
  );
}
