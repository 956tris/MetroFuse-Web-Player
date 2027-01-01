import { RotateCcw, Sliders } from 'lucide-react';
import { usePlayer } from '../context/PlayerContext';
import { EQ_FREQUENCIES, EQ_PRESETS } from '../lib/audioEngine';

function formatFreq(hz: number): string {
  return hz >= 1000 ? `${hz / 1000}k` : `${hz}`;
}

export function EqualizerPanel() {
  const { eqEnabled, eqPresetId, eqGains, setEqEnabled, applyEqPreset, setEqBandGain } = usePlayer();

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
    </div>
  );
}
