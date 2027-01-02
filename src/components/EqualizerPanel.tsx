import { useEffect, useState } from 'react';
import { HardDrive, RotateCcw, Sliders, Trash2, Volume2, Waves } from 'lucide-react';
import { usePlayer } from '../context/PlayerContext';
import { audioEngine, EQ_FREQUENCIES, EQ_PRESETS } from '../lib/audioEngine';
import { storageDb } from '../lib/storageDb';

const PLAYBACK_PREFS_KEY = 'metrofuse_playback_prefs_v1';

interface PlaybackPrefs {
  crossfadeSec: number;
  gapless: boolean;
  normalization: boolean;
}

function loadPrefs(): PlaybackPrefs {
  try {
    const raw = localStorage.getItem(PLAYBACK_PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PlaybackPrefs>;
      return {
        crossfadeSec: Math.max(0, Math.min(12, Number(parsed.crossfadeSec) || 0)),
        gapless: parsed.gapless !== false,
        normalization: Boolean(parsed.normalization),
      };
    }
  } catch {}
  return { crossfadeSec: 0, gapless: true, normalization: false };
}

function formatFreq(hz: number): string {
  return hz >= 1000 ? `${hz / 1000}k` : `${hz}`;
}

function formatMb(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function EqualizerPanel() {
  const {
    eqEnabled,
    eqPresetId,
    eqGains,
    setEqEnabled,
    applyEqPreset,
    setEqBandGain,
    showToast,
    automixEnabled,
    setAutomixEnabled,
    automixStyle,
    setAutomixStyle,
    activeTransitionPlan,
  } = usePlayer();
  const [prefs, setPrefs] = useState<PlaybackPrefs>(() => loadPrefs());
  const [cacheStats, setCacheStats] = useState<{ tracks: number; sizeBytes: number; lyrics: number }>({
    tracks: 0,
    sizeBytes: 0,
    lyrics: 0,
  });

  useEffect(() => {
    audioEngine.setCrossfadeSeconds(prefs.crossfadeSec);
    audioEngine.setGaplessEnabled(prefs.gapless);
    audioEngine.setNormalizationEnabled(prefs.normalization);
    try {
      localStorage.setItem(PLAYBACK_PREFS_KEY, JSON.stringify(prefs));
    } catch {}
  }, [prefs]);

  useEffect(() => {
    void storageDb.getCacheStats().then(setCacheStats).catch(() => {});
  }, []);

  const clearCache = async () => {
    await storageDb.clearStreamCache();
    setCacheStats({ tracks: 0, sizeBytes: 0, lyrics: 0 });
    showToast('Cleared cached audio & lyrics');
  };

  return (
    <div className="surface-stack">
      <div className="surface-card">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Sliders size={18} style={{ color: 'var(--md-primary)' }} />
            <span style={{ fontWeight: 700 }}>10-Band Web Audio EQ</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button className="btn btn-ghost btn-sm" onClick={() => applyEqPreset('flat')} title="Reset flat">
              <RotateCcw size={13} /> Flat
            </button>
            <button
              className={`btn btn-sm ${eqEnabled ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setEqEnabled(!eqEnabled)}
            >
              {eqEnabled ? 'On' : 'Bypassed'}
            </button>
          </div>
        </div>

        <div className="chip-row">
          {EQ_PRESETS.map((preset) => (
            <button
              key={preset.id}
              className={`chip ${eqPresetId === preset.id ? 'active' : ''}`}
              onClick={() => applyEqPreset(preset.id)}
            >
              {preset.name}
            </button>
          ))}
        </div>

        <div className="eq-sliders-grid" style={{ opacity: eqEnabled ? 1 : 0.45 }}>
          {EQ_FREQUENCIES.map((freq, idx) => {
            const val = eqGains[idx] ?? 0;
            return (
              <div key={freq} className="eq-band-card">
                <span className="mono" style={{ fontSize: '0.7rem', color: 'var(--md-primary)' }}>
                  {val > 0 ? `+${val.toFixed(1)}` : val.toFixed(1)}
                </span>
                <div className="eq-vertical-wrap">
                  <input
                    type="range"
                    min={-12}
                    max={12}
                    step={0.5}
                    value={val}
                    disabled={!eqEnabled}
                    onChange={(e) => setEqBandGain(idx, Number(e.target.value))}
                    className="eq-vertical-slider"
                    aria-label={`${formatFreq(freq)} Hz equalizer gain`}
                  />
                </div>
                <span className="mono" style={{ fontSize: '0.7rem', color: 'var(--md-on-surface-variant)' }}>
                  {formatFreq(freq)}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Gapless, Crossfade & Loudness Normalization */}
      <div className="surface-card">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 14 }}>
          <Waves size={18} style={{ color: 'var(--md-primary)' }} />
          <span style={{ fontWeight: 700 }}>Playback Engine</span>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <div>
              <div style={{ fontWeight: 600, fontSize: '0.9rem' }}>Gapless Playback</div>
              <div style={{ fontSize: '0.78rem', color: 'var(--md-on-surface-variant)' }}>
                Preload the next track on the standby deck for zero-gap transitions.
              </div>
            </div>
            <button
              className={`btn btn-sm ${prefs.gapless ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setPrefs((p) => ({ ...p, gapless: !p.gapless }))}
            >
              {prefs.gapless ? 'On' : 'Off'}
            </button>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontWeight: 600, fontSize: '0.9rem' }}>Crossfade</span>
              <span className="mono" style={{ fontSize: '0.8rem', color: 'var(--md-primary)' }}>
                {prefs.crossfadeSec === 0 ? 'Off' : `${prefs.crossfadeSec}s`}
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={12}
              step={1}
              value={prefs.crossfadeSec}
              onChange={(e) => setPrefs((p) => ({ ...p, crossfadeSec: Number(e.target.value) }))}
              aria-label="Crossfade duration in seconds"
            />
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <div>
              <div style={{ fontWeight: 600, fontSize: '0.9rem', display: 'flex', alignItems: 'center', gap: 6 }}>
                <Volume2 size={14} /> Loudness Normalization
              </div>
              <div style={{ fontSize: '0.78rem', color: 'var(--md-on-surface-variant)' }}>
                Smoothly balance volume across FLAC, YouTube Music, and SoundCloud streams.
              </div>
            </div>
            <button
              className={`btn btn-sm ${prefs.normalization ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setPrefs((p) => ({ ...p, normalization: !p.normalization }))}
            >
              {prefs.normalization ? 'On' : 'Off'}
            </button>
          </div>

          <div
            style={{
              borderTop: '1px solid var(--md-outline-variant)',
              paddingTop: 12,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <div>
                <div style={{ fontWeight: 600, fontSize: '0.9rem' }}>Automix (DJ Transitions)</div>
                <div style={{ fontSize: '0.78rem', color: 'var(--md-on-surface-variant)' }}>
                  Beat-aligned transitions with Camelot key detection &amp; tempo glide.
                </div>
              </div>
              <button
                className={`btn btn-sm ${automixEnabled ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setAutomixEnabled(!automixEnabled)}
              >
                {automixEnabled ? 'On' : 'Off'}
              </button>
            </div>

            {automixEnabled && (
              <>
                <div className="chip-row">
                  {(
                    [
                      { id: 'smooth', label: 'Smooth' },
                      { id: 'club', label: 'Club Bass-Swap' },
                      { id: 'quick', label: 'Quick Beat' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      className={`chip ${automixStyle === opt.id ? 'active' : ''}`}
                      onClick={() => setAutomixStyle(opt.id)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                {activeTransitionPlan && (
                  <div
                    className="mono"
                    style={{
                      fontSize: '0.72rem',
                      color: 'var(--md-primary)',
                      background: 'var(--md-primary-container)',
                      padding: '6px 10px',
                      borderRadius: 10,
                    }}
                  >
                    Next mix: {activeTransitionPlan.reason} ({activeTransitionPlan.fadeDurationSec}s)
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      {/* Stream & Lyrics IndexedDB Cache */}
      <div className="surface-card">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
              <HardDrive size={16} style={{ color: 'var(--md-primary)' }} />
              <span>Local Stream Cache</span>
            </div>
            <div style={{ fontSize: '0.78rem', color: 'var(--md-on-surface-variant)', marginTop: 4 }}>
              {cacheStats.tracks} cached tracks ({formatMb(cacheStats.sizeBytes)}) · {cacheStats.lyrics} cached lyrics (200 MB LRU cap)
            </div>
          </div>
          <button
            className="btn btn-secondary btn-sm"
            disabled={cacheStats.tracks === 0 && cacheStats.lyrics === 0}
            onClick={() => void clearCache()}
          >
            <Trash2 size={13} /> Clear
          </button>
        </div>
      </div>
    </div>
  );
}
