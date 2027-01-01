import { AudioWaveform, Cpu, Disc3, ShieldCheck } from 'lucide-react';
import { usePlayer } from '../context/PlayerContext';
import { audioEngine } from '../lib/audioEngine';
import { formatBytes, formatDuration, formatSampleRate } from '../lib/formatters';

export function FormatInspector() {
  const { currentTrack, eqEnabled, eqPresetId, engineState } = usePlayer();
  const dacRate = audioEngine.getContextSampleRate();

  if (!currentTrack) {
    return (
      <div className="surface-card" style={{ textAlign: 'center', padding: 28 }}>
        <AudioWaveform size={26} style={{ color: 'var(--md-primary)', marginBottom: 8 }} />
        <div style={{ fontWeight: 700, marginBottom: 4 }}>Audiophile Signal Inspector</div>
        <div style={{ fontSize: '0.84rem', color: 'var(--md-on-surface-variant)' }}>
          Play a track to inspect codec, bit depth, sample rate, lossless chain, and Web Audio DAC output.
        </div>
      </div>
    );
  }

  const fmt = currentTrack.format;

  return (
    <div className="surface-stack">
      <div className="surface-card">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Disc3 size={18} style={{ color: 'var(--md-primary)' }} />
            <span style={{ fontWeight: 700 }}>Source Format</span>
          </div>
          <span
            className={`pill-badge mono ${
              fmt?.hiRes ? 'hires' : fmt?.lossless ? 'lossless' : 'primary'
            }`}
          >
            {fmt?.hiRes ? 'HI-RES' : fmt?.lossless ? 'LOSSLESS' : currentTrack.source.toUpperCase()}
          </span>
        </div>

        <div className="inspector-grid">
          <div className="inspector-metric">
            <div className="inspector-label">Codec / Container</div>
            <div className="inspector-value">{fmt ? `${fmt.codec} / ${fmt.container}` : 'Stream'}</div>
          </div>
          <div className="inspector-metric">
            <div className="inspector-label">Sample Rate</div>
            <div className="inspector-value">{formatSampleRate(fmt?.sampleRateHz)}</div>
          </div>
          <div className="inspector-metric">
            <div className="inspector-label">Bit Depth</div>
            <div className="inspector-value">{fmt?.bitDepth ? `${fmt.bitDepth}-bit` : 'Float32'}</div>
          </div>
          <div className="inspector-metric">
            <div className="inspector-label">Bitrate</div>
            <div className="inspector-value">{fmt?.bitrateKbps ? `${fmt.bitrateKbps} kbps` : 'Adaptive'}</div>
          </div>
          <div className="inspector-metric">
            <div className="inspector-label">Channels</div>
            <div className="inspector-value">
              {fmt?.channels === 1 ? '1.0 Mono' : fmt?.channels ? `${fmt.channels}.0 Stereo` : '2.0 Stereo'}
            </div>
          </div>
          <div className="inspector-metric">
            <div className="inspector-label">File Size</div>
            <div className="inspector-value">{formatBytes(fmt?.fileSizeBytes)}</div>
          </div>
        </div>
      </div>

      <div className="surface-card">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
          <Cpu size={18} style={{ color: 'var(--md-tertiary)' }} />
          <span style={{ fontWeight: 700 }}>Web Audio Signal Path</span>
        </div>
        <div className="surface-stack" style={{ gap: 8, fontSize: '0.84rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span style={{ color: 'var(--md-on-surface-variant)' }}>Input Origin</span>
            <span className="mono">
              {currentTrack.source === 'local'
                ? 'IndexedDB Local Blob'
                : currentTrack.source === 'demo'
                  ? '24-bit PCM Studio Synth'
                  : currentTrack.pluginId || 'Plugin Stream'}
            </span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span style={{ color: 'var(--md-on-surface-variant)' }}>DSP Equalizer</span>
            <span className="mono">{eqEnabled ? `10-Band Active (${eqPresetId})` : 'Bypassed (Bit-Direct)'}</span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span style={{ color: 'var(--md-on-surface-variant)' }}>AudioContext DAC</span>
            <span className="mono">{dacRate ? `${formatSampleRate(dacRate)} · 32-bit Float` : 'Standby'}</span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span style={{ color: 'var(--md-on-surface-variant)' }}>Duration</span>
            <span className="mono">{formatDuration(engineState.durationMs || currentTrack.durationMs)}</span>
          </div>
        </div>
      </div>

      <div className="surface-card" style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: '0.82rem' }}>
        <ShieldCheck size={18} style={{ color: 'var(--mint)', flexShrink: 0 }} />
        <span style={{ color: 'var(--md-on-surface-variant)' }}>
          Parsed locally in-browser from binary FLAC/WAV/ID3/OGG/MP4 headers with zero cloud uploads.
        </span>
      </div>
    </div>
  );
}
