import { useRef, useState } from 'react';
import {
  AudioWaveform,
  Check,
  FolderOpen,
  HardDrive,
  Info,
  Keyboard,
  Radio,
  Palette,
  Sliders,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { usePlayer, type PlayerBackgroundStyle } from '../context/PlayerContext';
import type { AudioQualityPreset, ThemeMode } from '../types/models';
import { AudioPriorityLadder } from './AudioPriorityLadder';
import { EqualizerPanel } from './EqualizerPanel';
import type { AppInterface, InterfacePalette } from '../lib/appInterface';
import { getCustomProxyBaseUrl, setCustomProxyBaseUrl } from '../lib/corsProxy';

type SettingsSection = 'appearance' | 'player' | 'discord' | 'local' | 'shortcuts' | 'about';

const THEME_SEEDS: Array<{ id: ThemeMode; label: string; desc: string; swatch: string }> = [
  { id: 'lavender', label: 'Lavender (Desktop Default)', desc: 'Signature MetroFuse Desktop seed', swatch: '#d0bcff' },
  { id: 'dynamic', label: 'Dynamic Song Artwork', desc: 'Adapts M3 scheme from album cover', swatch: 'linear-gradient(135deg,#d0bcff,#ffb1c8,#80e5b5)' },
  { id: 'rose', label: 'Rose', desc: 'Warm editorial rose palette', swatch: '#ffb1c8' },
  { id: 'crimson', label: 'Crimson', desc: 'MetroFuse logo crimson accent', swatch: '#ffb4ab' },
];

const BG_STYLES: Array<{ id: PlayerBackgroundStyle; label: string }> = [
  { id: 'gradient', label: 'Animated Gradient' },
  { id: 'blurred', label: 'Blurred Artwork' },
  { id: 'liquid', label: 'Liquid Artwork' },
  { id: 'solid', label: 'Solid Surface' },
];

const QUALITY_OPTIONS: AudioQualityPreset[] = ['AUTO', 'HIGH', 'MP4', 'LOW'];

/**
 * Mirrors MetroFuse Desktop SettingsOverlay.kt:
 * Centered 24dp rounded Material 3 Dialog with left category sidebar and scrollable settings pane.
 */
export function SettingsOverlay({ appInterface, onInterfaceChange, interfacePalette, onPaletteChange }: {
  appInterface: AppInterface;
  onInterfaceChange: (value: AppInterface) => void;
  interfacePalette: InterfacePalette;
  onPaletteChange: (value: InterfacePalette) => void;
}) {
  const {
    settingsOpen,
    setSettingsOpen,
    theme,
    setTheme,
    pureBlack,
    setPureBlack,
    playerBgStyle,
    setPlayerBgStyle,
    audioQuality,
    setAudioQuality,
    proxyRemoteAudio,
    setProxyRemoteAudio,
    appleCovers,
    setAppleCovers,
    discordAvailable,
    discordConnected,
    disconnectDiscord,
    discordStatus,
    discordAnimatedCovers,
    setDiscordAnimatedCovers,
    tracks,
    plugins,
    importLocalFiles,
    loadDemoShowcase,
  } = usePlayer();

  const [section, setSection] = useState<SettingsSection>('appearance');
  const fileRef = useRef<HTMLInputElement | null>(null);
  const folderRef = useRef<HTMLInputElement | null>(null);

  if (!settingsOpen) return null;

  return (
    <div
      className="settings-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Settings"
      onClick={(e) => {
        if (e.target === e.currentTarget) setSettingsOpen(false);
      }}
    >
      <div className="settings-dialog">
        <aside className="settings-nav">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '4px 10px 12px' }}>
            <span style={{ fontWeight: 700, fontSize: '1.05rem' }}>Settings</span>
            <button className="icon-btn" onClick={() => setSettingsOpen(false)} aria-label="Close settings">
              <X size={17} />
            </button>
          </div>

          <button className={`settings-nav-btn ${section === 'appearance' ? 'active' : ''}`} onClick={() => setSection('appearance')}>
            <Palette size={17} /> Appearance
          </button>
          <button className={`settings-nav-btn ${section === 'player' ? 'active' : ''}`} onClick={() => setSection('player')}>
            <Sliders size={17} /> Player & Audio
          </button>
          <button className={`settings-nav-btn ${section === 'discord' ? 'active' : ''}`} onClick={() => setSection('discord')}>
            <Radio size={17} /> Discord
          </button>
          <button className={`settings-nav-btn ${section === 'local' ? 'active' : ''}`} onClick={() => setSection('local')}>
            <HardDrive size={17} /> Local music & Storage
          </button>
          <button className={`settings-nav-btn ${section === 'shortcuts' ? 'active' : ''}`} onClick={() => setSection('shortcuts')}>
            <Keyboard size={17} /> Keyboard shortcuts
          </button>
          <button className={`settings-nav-btn ${section === 'about' ? 'active' : ''}`} onClick={() => setSection('about')}>
            <Info size={17} /> About
          </button>
        </aside>

        <div className="settings-content">
          {section === 'appearance' && (
            <>
              <h2 style={{ margin: 0, fontSize: '1.2rem' }}>Appearance</h2>
              <label className="surface-card interface-setting">
                <span>App interface</span>
                <select value={appInterface} onChange={(event) => onInterfaceChange(event.currentTarget.value as AppInterface)}>
                  <option value="default">MetroFuse</option>
                  <option value="roselight">Roselight</option>
                  <option value="metroflow">MetroFlow</option>
                </select>
              </label>
              {appInterface !== 'default' && (
                <label className="surface-card interface-setting">
                  <span>Interface palette</span>
                  <select value={interfacePalette} onChange={(event) => onPaletteChange(event.currentTarget.value as InterfacePalette)}>
                    <option value="reference">Reference</option>
                    <option value="custom">{appInterface === 'roselight' ? 'Indigo' : 'Seafoam'}</option>
                  </select>
                </label>
              )}
              <label className="surface-card">
                <input type="checkbox" checked={appleCovers} onChange={(event) => setAppleCovers(event.target.checked)} />
                {' '}Apple Music animated covers in the player
              </label>

              <div className="surface-card" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <div>
                  <div style={{ fontWeight: 600 }}>Pure black (OLED)</div>
                  <div style={{ fontSize: '0.8rem', color: 'var(--md-on-surface-variant)' }}>
                    Uses #000000 surface cards matching MetroFuse Desktop Pure Black mode.
                  </div>
                </div>
                <button
                  role="switch"
                  aria-checked={pureBlack}
                  className={`m3-switch ${pureBlack ? 'checked' : ''}`}
                  onClick={() => setPureBlack(!pureBlack)}
                >
                  <span className="m3-switch-thumb">{pureBlack && <Check size={14} strokeWidth={3} />}</span>
                </button>
              </div>

              <div className="surface-card">
                <div style={{ fontWeight: 600, marginBottom: 10 }}>Theme color</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(165px, 1fr))', gap: 8 }}>
                  {THEME_SEEDS.map((opt) => (
                    <button
                      key={opt.id}
                      onClick={() => setTheme(opt.id)}
                      style={{
                        textAlign: 'left',
                        padding: 12,
                        borderRadius: 14,
                        border: `1.5px solid ${theme === opt.id ? 'var(--md-primary)' : 'var(--md-outline-variant)'}`,
                        background: theme === opt.id ? 'var(--md-primary-container)' : 'var(--md-surface-container)',
                        color: theme === opt.id ? 'var(--md-on-primary-container)' : 'var(--md-on-surface)',
                      }}
                    >
                      <div style={{ width: 24, height: 24, borderRadius: 999, background: opt.swatch, marginBottom: 8 }} />
                      <div style={{ fontWeight: 700, fontSize: '0.84rem' }}>{opt.label}</div>
                      <div style={{ fontSize: '0.74rem', opacity: 0.8 }}>{opt.desc}</div>
                    </button>
                  ))}
                </div>
              </div>

              <div className="surface-card">
                <div style={{ fontWeight: 600, marginBottom: 10 }}>Expanded player background</div>
                <div className="chip-row">
                  {BG_STYLES.map((st) => (
                    <button
                      key={st.id}
                      className={`chip ${playerBgStyle === st.id ? 'active' : ''}`}
                      onClick={() => setPlayerBgStyle(st.id)}
                    >
                      {st.label}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}

          {section === 'player' && (
            <>
              <h2 style={{ margin: 0, fontSize: '1.2rem' }}>Player & Audio</h2>

              <div className="surface-card">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                  <AudioWaveform size={17} style={{ color: 'var(--md-primary)' }} />
                  <span style={{ fontWeight: 600 }}>Provider audio quality preset</span>
                </div>
                <div className="chip-row">
                  {QUALITY_OPTIONS.map((q) => (
                    <button
                      key={q}
                      className={`chip ${audioQuality === q ? 'active' : ''}`}
                      onClick={() => setAudioQuality(q)}
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>

              <div className="surface-card" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <div>
                  <div style={{ fontWeight: 600 }}>Proxy remote plugin audio</div>
                  <div style={{ fontSize: '0.8rem', color: 'var(--md-on-surface-variant)' }}>
                    Routes cross-origin plugin streams through /api/proxy so the 10-band Web Audio EQ works seamlessly.
                  </div>
                </div>
                <button
                  role="switch"
                  aria-checked={proxyRemoteAudio}
                  className={`m3-switch ${proxyRemoteAudio ? 'checked' : ''}`}
                  onClick={() => setProxyRemoteAudio(!proxyRemoteAudio)}
                >
                  <span className="m3-switch-thumb">{proxyRemoteAudio && <Check size={14} strokeWidth={3} />}</span>
                </button>
              </div>

              <CustomProxyCard />

              <AudioPriorityLadder compact />

              <EqualizerPanel />
            </>
          )}

          {section === 'discord' && (
            <>
              <h2 style={{ margin: 0, fontSize: '1.2rem' }}>Discord Rich Presence</h2>
              <div className="surface-card">
                <p>Share the track, artist, album art, and playback progress on your Discord profile.</p>
                {discordConnected ? (
                  <button className="btn btn-tonal" onClick={() => void disconnectDiscord()}>Disconnect Discord</button>
                ) : (
                  <form action="/api/discord/connect" method="post">
                    <button className="btn btn-tonal" type="submit" disabled={!discordAvailable}>Connect Discord</button>
                  </form>
                )}
                <p role="status">{discordStatus}</p>
              </div>
              <label className="surface-card">
                <input type="checkbox" checked={discordAnimatedCovers}
                  onChange={(event) => setDiscordAnimatedCovers(event.target.checked)} /> Animated covers on Discord
                <p>Converts Apple Music covers to GIF using FFmpeg in your browser. This may use more battery. GIFs are publicly hosted on tmpfiles.org for about an hour.</p>
              </label>
            </>
          )}

          {section === 'local' && (
            <>
              <h2 style={{ margin: 0, fontSize: '1.2rem' }}>Local music & Storage</h2>

              <div className="surface-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div>
                  <div style={{ fontWeight: 600 }}>Import local music</div>
                  <div style={{ fontSize: '0.82rem', color: 'var(--md-on-surface-variant)' }}>
                    {tracks.length} tracks and {plugins.length} plugins stored offline in browser IndexedDB.
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button className="btn btn-primary btn-sm" onClick={() => folderRef.current?.click()}>
                    <FolderOpen size={14} /> Add folder
                  </button>
                  <button className="btn btn-secondary btn-sm" onClick={() => fileRef.current?.click()}>
                    <Upload size={14} /> Add audio files
                  </button>
                  <button className="btn btn-tonal btn-sm" onClick={() => void loadDemoShowcase()}>
                    <Sparkles size={14} /> Load 24-bit Demo Tracks
                  </button>
                </div>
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
                // @ts-expect-error webkitdirectory supported in Chromium/Firefox/Safari
                webkitdirectory=""
                style={{ display: 'none' }}
                onChange={(e) => {
                  if (e.target.files) void importLocalFiles(e.target.files);
                  e.target.value = '';
                }}
              />
            </>
          )}

          {section === 'shortcuts' && (
            <>
              <h2 style={{ margin: 0, fontSize: '1.2rem' }}>Keyboard shortcuts</h2>
              <div className="inspector-grid">
                <div className="inspector-metric">
                  <div className="inspector-label">Play / Pause</div>
                  <div className="inspector-value">Space</div>
                </div>
                <div className="inspector-metric">
                  <div className="inspector-label">Seek ±5s</div>
                  <div className="inspector-value">← / →</div>
                </div>
                <div className="inspector-metric">
                  <div className="inspector-label">Volume Up / Down</div>
                  <div className="inspector-value">↑ / ↓</div>
                </div>
                <div className="inspector-metric">
                  <div className="inspector-label">Mute / Shuffle / Repeat</div>
                  <div className="inspector-value">M / S / R</div>
                </div>
                <div className="inspector-metric">
                  <div className="inspector-label">Close overlay</div>
                  <div className="inspector-value">Esc</div>
                </div>
              </div>
            </>
          )}

          {section === 'about' && (
            <>
              <h2 style={{ margin: 0, fontSize: '1.2rem' }}>About MetroFuse Web</h2>
              <div className="surface-card" style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                <img src="/logo.svg" alt="MetroFuse" style={{ width: 48, height: 48, borderRadius: 12 }} />
                <div>
                  <div style={{ fontWeight: 700, fontSize: '1.05rem' }}>MetroFuse Web</div>
                  <div style={{ fontSize: '0.82rem', color: 'var(--md-on-surface-variant)' }}>
                    Offline-first Material 3 Expressive music player PWA · Desktop UI parity · Universal .mfp JS Plugin Host
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function CustomProxyCard() {
  const [value, setValue] = useState(() => getCustomProxyBaseUrl());
  const [savedUrl, setSavedUrl] = useState(() => getCustomProxyBaseUrl());
  const [status, setStatus] = useState<string>('');
  const [testing, setTesting] = useState(false);

  const handleSave = () => {
    const trimmed = value.trim();
    if (!trimmed) {
      setCustomProxyBaseUrl('');
      setSavedUrl('');
      setValue('');
      setStatus('Using default built-in /api/proxy.');
      return;
    }
    const normalized = setCustomProxyBaseUrl(trimmed);
    if (!normalized) {
      setStatus('Enter a valid https:// URL (or http://localhost).');
      return;
    }
    setValue(normalized);
    setSavedUrl(normalized);
    setStatus(`Saved custom proxy: ${normalized}/api/proxy`);
  };

  const handleReset = () => {
    setCustomProxyBaseUrl('');
    setSavedUrl('');
    setValue('');
    setStatus('Reset to default built-in /api/proxy.');
  };

  const handleTest = async () => {
    const base = setCustomProxyBaseUrl(value.trim());
    const endpoint = base ? `${base}/api/proxy` : '/api/proxy';
    setTesting(true);
    setStatus(`Testing ${endpoint}...`);
    try {
      const res = await fetch(endpoint, { method: 'OPTIONS' });
      setStatus(res.ok ? `OK (${res.status}) — ${endpoint}` : `HTTP ${res.status} from ${endpoint}`);
    } catch (err) {
      setStatus(`Failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="surface-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontWeight: 600 }}>Self-Host / Custom Proxy Worker</div>
          <div style={{ fontSize: '0.8rem', color: 'var(--md-on-surface-variant)' }}>
            Point MetroFuse Web at your own Cloudflare Worker to avoid sharing the public proxy quota.
          </div>
        </div>
        <a
          href="https://deploy.workers.cloudflare.com/?url=https://github.com/956tris/MetroFuse-Web-Player"
          target="_blank"
          rel="noopener noreferrer"
          className="btn btn-tonal"
          style={{ textDecoration: 'none', whiteSpace: 'nowrap' }}
        >
          Deploy to Cloudflare
        </a>
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <input
          type="url"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="https://metrofuse-web-player.yourname.workers.dev"
          aria-label="Custom proxy Worker URL"
          style={{
            flex: '1 1 260px',
            padding: '8px 12px',
            borderRadius: 10,
            border: '1px solid var(--md-outline-variant)',
            background: 'var(--md-surface-container-low)',
            color: 'var(--md-on-surface)',
            fontSize: '0.85rem',
          }}
        />
        <button className="btn btn-filled" onClick={handleSave}>Save</button>
        <button className="btn btn-tonal" onClick={() => void handleTest()} disabled={testing}>
          {testing ? 'Testing...' : 'Test'}
        </button>
        <button className="btn btn-text" onClick={handleReset} disabled={!savedUrl && !value}>Reset</button>
      </div>

      <div style={{ fontSize: '0.78rem', color: 'var(--md-on-surface-variant)' }}>
        {status || (savedUrl ? `Active proxy: ${savedUrl}/api/proxy` : 'Active proxy: built-in /api/proxy')}
      </div>
    </div>
  );
}
