import { ArrowUpDown, Infinity as InfinityIcon, ListMusic, Music2, Radio, Trash2, X } from 'lucide-react';
import { usePlayer } from '../context/PlayerContext';
import { formatDuration } from '../lib/formatters';

export function QueuePanel() {
  const {
    queue,
    queueIndex,
    currentTrack,
    playQueue,
    removeFromQueue,
    clearQueue,
    autoplay,
    setAutoplay,
    canStartRadio,
    radioContinuation,
    radioLoading,
    startRadio,
    loadMoreRadio,
    automixEnabled,
    trackMixAnalyses,
    sortQueueHarmonically,
  } = usePlayer();

  const supportsRadio = canStartRadio(currentTrack);

  if (queue.length === 0) {
    return (
      <div className="surface-card" style={{ textAlign: 'center', padding: 28 }}>
        <ListMusic size={26} style={{ color: 'var(--md-primary)', marginBottom: 8 }} />
        <div style={{ fontWeight: 700, marginBottom: 4 }}>Queue is empty</div>
        <div style={{ fontSize: '0.84rem', color: 'var(--md-on-surface-variant)' }}>
          Start playing tracks from your Library, Home, or Search to populate Up Next.
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
        <span style={{ fontWeight: 700, fontSize: '0.9rem' }}>
          Up Next <span className="mono" style={{ color: 'var(--md-outline)' }}>({queue.length})</span>
        </span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {queue.length > 2 && Object.keys(trackMixAnalyses).length > 0 && (
            <button
              className="btn btn-ghost btn-sm"
              title="Sort upcoming tracks by Camelot key and BPM"
              onClick={sortQueueHarmonically}
            >
              <ArrowUpDown size={13} /> Harmonic
            </button>
          )}
          {supportsRadio && (
            <>
              <button
                className={`btn btn-sm ${autoplay ? 'btn-tonal' : 'btn-ghost'}`}
                title="Autoplay similar tracks when queue ends"
                onClick={() => setAutoplay(!autoplay)}
              >
                <InfinityIcon size={13} /> Autoplay
              </button>
              {currentTrack && (
                <button
                  className="btn btn-ghost btn-sm"
                  disabled={radioLoading}
                  onClick={() => void startRadio(currentTrack)}
                >
                  <Radio size={13} /> {radioLoading ? '...' : 'Radio'}
                </button>
              )}
            </>
          )}
          <button className="btn btn-ghost btn-sm" onClick={clearQueue}>
            <Trash2 size={13} /> Clear
          </button>
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {queue.map((track, idx) => {
          const isCurrent = idx === queueIndex;
          return (
            <div
              key={`${track.id}-${idx}`}
              onClick={() => void playQueue(queue, idx)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                padding: '8px 10px',
                borderRadius: 12,
                cursor: 'pointer',
                background: isCurrent ? 'var(--md-primary-container)' : 'transparent',
                color: isCurrent ? 'var(--md-on-primary-container)' : 'inherit',
              }}
            >
              <div className="track-thumb" style={{ width: 38, height: 38 }}>
                {track.artworkUrl ? <img src={track.artworkUrl} alt="" /> : <Music2 size={16} />}
              </div>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="track-title" style={{ fontSize: '0.86rem' }}>
                  {track.title}
                </div>
                <div
                  className="track-artist"
                  style={{ fontSize: '0.76rem', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}
                >
                  <span>
                    {track.artist} · {formatDuration(track.durationMs)}
                  </span>
                  {automixEnabled && trackMixAnalyses[track.id] && (
                    <span
                      className="mono"
                      style={{
                        fontSize: '0.66rem',
                        padding: '1px 6px',
                        borderRadius: 999,
                        background: isCurrent
                          ? 'rgba(255,255,255,0.18)'
                          : 'var(--md-surface-container-highest)',
                        color: isCurrent ? 'inherit' : 'var(--md-primary)',
                      }}
                    >
                      {Math.round(trackMixAnalyses[track.id].bpm)} BPM · {trackMixAnalyses[track.id].camelotKey}
                    </span>
                  )}
                </div>
              </div>
              <button
                className="icon-btn"
                style={{ width: 28, height: 28 }}
                title="Remove from queue"
                onClick={(e) => {
                  e.stopPropagation();
                  removeFromQueue(idx);
                }}
              >
                <X size={14} />
              </button>
            </div>
          );
        })}
      </div>

      {supportsRadio && radioContinuation && (
        <button
          className="btn btn-tonal btn-sm"
          style={{ alignSelf: 'center', marginTop: 4 }}
          disabled={radioLoading}
          onClick={() => void loadMoreRadio()}
        >
          <Radio size={13} /> {radioLoading ? 'Loading...' : 'Load more similar tracks'}
        </button>
      )}
    </div>
  );
}
