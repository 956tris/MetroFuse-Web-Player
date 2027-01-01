import { BarChart3, Disc3, Music2 } from 'lucide-react';
import { usePlayer } from '../context/PlayerContext';
import { formatDuration } from '../lib/formatters';

export function StatsView() {
  const { tracks, history, playTrack } = usePlayer();

  const totalPlays = tracks.reduce((sum, t) => sum + (t.playCount ?? 0), 0);
  const losslessCount = tracks.filter((t) => t.format?.lossless).length;
  const totalListenMs = history.reduce((sum, h) => sum + (h.track.durationMs || 0), 0);

  const topTracks = [...tracks]
    .filter((t) => (t.playCount ?? 0) > 0)
    .sort((a, b) => (b.playCount ?? 0) - (a.playCount ?? 0))
    .slice(0, 10);

  const artistCounts = new Map<string, number>();
  for (const t of tracks) {
    const count = t.playCount ?? 0;
    if (count > 0) artistCounts.set(t.artist, (artistCounts.get(t.artist) ?? 0) + count);
  }
  const topArtists = Array.from(artistCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8);

  return (
    <div className="surface-stack">
      <div className="section-bar">
        <h1 className="section-heading" style={{ fontSize: '1.45rem' }}>
          Statistics
        </h1>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 12 }}>
        <div className="surface-card">
          <div className="inspector-label">Total Plays</div>
          <div style={{ fontSize: '1.6rem', fontWeight: 700, marginTop: 4 }}>{totalPlays}</div>
        </div>
        <div className="surface-card">
          <div className="inspector-label">Library Tracks</div>
          <div style={{ fontSize: '1.6rem', fontWeight: 700, marginTop: 4 }}>{tracks.length}</div>
        </div>
        <div className="surface-card">
          <div className="inspector-label">Lossless / Hi-Res</div>
          <div style={{ fontSize: '1.6rem', fontWeight: 700, marginTop: 4 }}>{losslessCount}</div>
        </div>
        <div className="surface-card">
          <div className="inspector-label">Session Duration</div>
          <div style={{ fontSize: '1.6rem', fontWeight: 700, marginTop: 4 }}>{formatDuration(totalListenMs)}</div>
        </div>
      </div>

      {topTracks.length === 0 ? (
        <div className="surface-card" style={{ textAlign: 'center', padding: 36 }}>
          <BarChart3 size={30} style={{ color: 'var(--md-primary)', marginBottom: 8 }} />
          <div style={{ fontWeight: 700, marginBottom: 4 }}>No playback statistics yet</div>
          <div style={{ fontSize: '0.84rem', color: 'var(--md-on-surface-variant)' }}>
            Play tracks from your library to track your top songs and artists locally.
          </div>
        </div>
      ) : (
        <>
          <div className="section-bar">
            <h2 className="section-heading">Most played songs</h2>
          </div>
          <div className="track-list">
            {topTracks.map((track, idx) => (
              <div key={track.id} className="track-row" onClick={() => void playTrack(track, topTracks)}>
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
                <span className="pill-badge mono">{track.playCount} plays</span>
                <span className="mono" style={{ fontSize: '0.78rem' }}>
                  {formatDuration(track.durationMs)}
                </span>
                <span />
              </div>
            ))}
          </div>

          {topArtists.length > 0 && (
            <>
              <div className="section-bar">
                <h2 className="section-heading">Top artists</h2>
              </div>
              <div className="chip-row">
                {topArtists.map(([artist, plays]) => (
                  <span key={artist} className="pill-badge" style={{ padding: '7px 14px', fontSize: '0.84rem' }}>
                    <Disc3 size={14} /> {artist} · <span className="mono">{plays}</span>
                  </span>
                ))}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
