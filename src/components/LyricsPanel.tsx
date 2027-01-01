import { useRef, useState } from 'react';
import { Edit3, Sparkles, Upload } from 'lucide-react';
import { usePlayer } from '../context/PlayerContext';
import { findActiveLineIndex } from '../lib/lyricsEngine';
import { AppleMusicLyrics } from './AppleMusicLyrics';

interface LyricsPanelProps {
  compact?: boolean;
  fullscreen?: boolean;
}

/**
 * Sidebar & Fullscreen Lyrics panel powered by Binimum's `@uimaxbai/am-lyrics@1.8.8`
 * (exact Indiachrome V2 Apple Music word-by-word animation & config), with optional local LRC/MLX editor.
 */
export function LyricsPanel({ compact = false, fullscreen = false }: LyricsPanelProps) {
  const { currentTrack, lyrics, seek, saveCustomLyrics, importLyricsFile } = usePlayer();

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const openEditor = () => {
    setDraft(
      lyrics?.rawText ||
        lyrics?.lines.map((l) => l.text).join('\n') ||
        '[00:00.00] Paste LRC, ELRC (<mm:ss.xx> word), TTML, or MLX lyrics here',
    );
    setEditing(true);
  };

  if (!currentTrack) {
    return (
      <div className="surface-card" style={{ textAlign: 'center', padding: 28 }}>
        <Sparkles size={24} style={{ color: 'var(--md-primary)', marginBottom: 8 }} />
        <div style={{ fontWeight: 700, marginBottom: 4 }}>Lyrics</div>
        <div style={{ fontSize: '0.84rem', color: 'var(--md-on-surface-variant)' }}>
          Play a track for Apple Music word-by-word lyrics.
        </div>
      </div>
    );
  }

  if (fullscreen) {
    return <AppleMusicLyrics track={currentTrack} fullscreen onSeek={seek} />;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, height: '100%', minHeight: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <span className="pill-badge primary">
          <Sparkles size={12} /> Apple Music Lyrics
        </span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
          <button className="icon-btn" title="Import .lrc, .ttml, or .mlx" onClick={() => fileInputRef.current?.click()}>
            <Upload size={15} />
          </button>
          <button className="icon-btn" title="Edit local lyrics" onClick={openEditor}>
            <Edit3 size={15} />
          </button>
        </div>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept=".lrc,.mlx,.ttml,.xml,.txt"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void importLyricsFile(f);
          e.target.value = '';
        }}
      />

      {editing ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={compact ? 12 : 16}
            className="mono"
            style={{
              width: '100%',
              background: 'var(--md-surface-container)',
              border: '1px solid var(--md-outline-variant)',
              borderRadius: 12,
              padding: 12,
              fontSize: '0.8rem',
              resize: 'vertical',
            }}
          />
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button className="btn btn-ghost btn-sm" onClick={() => setEditing(false)}>
              Cancel
            </button>
            <button
              className="btn btn-primary btn-sm"
              onClick={async () => {
                await saveCustomLyrics(draft);
                setEditing(false);
              }}
            >
              Save
            </button>
          </div>
        </div>
      ) : (
        <div style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
          <AppleMusicLyrics track={currentTrack} onSeek={seek} />
        </div>
      )}
    </div>
  );
}

/**
 * Floating translucent pill showing the current lyric line when cached locally.
 */
export function ActiveLyricsPill() {
  const { lyrics, engineState } = usePlayer();
  const activeIdx = findActiveLineIndex(lyrics, engineState.currentTimeMs);
  const line = activeIdx >= 0 ? lyrics?.lines[activeIdx] : null;
  if (!line || !lyrics?.synced) return null;

  return (
    <div className="active-lyrics-pill" key={`${line.timeMs}-${activeIdx}`}>
      {line.text}
    </div>
  );
}
