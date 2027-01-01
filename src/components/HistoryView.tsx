import { Clock, Music2 } from 'lucide-react';
import { usePlayer } from '../context/PlayerContext';
import { formatDuration } from '../lib/formatters';
import { AudioQualityBadge } from './AudioQualityBadge';

export function HistoryView() {
  const { history, currentTrack, playTrack } = usePlayer();

  return (
    <div>
      <div className="section-bar">
        <h1 className="section-heading" style={{ fontSize: '1.45rem' }}>
          History
        </h1>
        <span className="pill-badge mono">{history.length} played</span>
      </div>

      {history.length === 0 ? (
        <div className="surface-card" style={{ textAlign: 'center', padding: 40 }}>
          <Clock size={30} style={{ color: 'var(--md-primary)', marginBottom: 8 }} />
          <div style={{ fontWeight: 700, marginBottom: 4 }}>No listening history yet</div>
          <div style={{ fontSize: '0.84rem', color: 'var(--md-on-surface-variant)' }}>
            Tracks you play will appear here chronologically.
          </div>
        </div>
      ) : (
        <div className="track-list">
          {history.map((entry, idx) => (
            <div
              key={`${entry.track.id}-${entry.playedAt}-${idx}`}
              className={`track-row ${currentTrack?.id === entry.track.id ? 'playing' : ''}`}
              onClick={() => void playTrack(entry.track)}
            >
              <span className="mono hide-mobile" style={{ textAlign: 'center', fontSize: '0.75rem', opacity: 0.65 }}>
                {idx + 1}
              </span>
              <div className="track-thumb">
                {entry.track.artworkUrl ? <img src={entry.track.artworkUrl} alt="" /> : <Music2 size={16} opacity={0.5} />}
              </div>
              <div className="track-title-col">
                <div className="track-title">{entry.track.title}</div>
                <div className="track-artist">{entry.track.artist}</div>
              </div>
              <div className="track-album hide-mobile">{entry.track.album}</div>
              <div className="hide-mobile">
                <AudioQualityBadge format={entry.track.format} />
              </div>
              <span className="mono" style={{ fontSize: '0.75rem', opacity: 0.72 }}>
                {formatDuration(entry.track.durationMs)}
              </span>
              <span className="mono hide-mobile" style={{ fontSize: '0.72rem', opacity: 0.6 }}>
                {new Date(entry.playedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
