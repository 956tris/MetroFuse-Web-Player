import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  Home,
  LogIn,
  LogOut,
  Plus,
  Puzzle,
  RefreshCw,
  Settings,
  Store,
  Terminal,
  Trash2,
} from 'lucide-react';
import { usePlayer } from '../context/PlayerContext';
import {
  DEFAULT_MARKETPLACE_CHANNELS,
  downloadMarketplaceMfp,
  fetchMarketplaceRegistry,
} from '../lib/marketplace';
import { pluginRuntime } from '../lib/pluginRuntime';
import type { InstalledPluginRecord, MarketplacePlugin } from '../types/models';
import { AudioPriorityLadder } from './AudioPriorityLadder';
import { PluginUiRenderer } from './PluginUiRenderer';

type PluginsSubTab = 'installed' | 'marketplace' | 'logs';

function PluginSettingsDrawer({ record }: { record: InstalledPluginRecord }) {
  const [values, setValues] = useState<Record<string, unknown>>({});

  useEffect(() => {
    void pluginRuntime.getPluginSettings(record.id).then(setValues);
  }, [record.id]);

  const defs = record.manifest.settings ?? [];
  if (defs.length === 0) {
    return (
      <div style={{ fontSize: '0.82rem', color: 'var(--md-on-surface-variant)', paddingTop: 8 }}>
        This plugin exposes no configurable settings.
      </div>
    );
  }

  const updateKey = async (key: string, val: unknown) => {
    setValues((prev) => ({ ...prev, [key]: val }));
    await pluginRuntime.setPluginSetting(record.id, key, val);
  };

  return (
    <div
      style={{
        marginTop: 8,
        paddingTop: 12,
        borderTop: '1px solid var(--md-outline-variant)',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}
    >
      {defs.map((def) => {
        const current = values[def.key] ?? def.default;
        return (
          <div key={def.key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <div>
              <div style={{ fontSize: '0.86rem', fontWeight: 600 }}>{def.title}</div>
              {def.description && (
                <div style={{ fontSize: '0.76rem', color: 'var(--md-on-surface-variant)' }}>{def.description}</div>
              )}
            </div>
            {def.type === 'BOOLEAN' ? (
              <button
                role="switch"
                aria-checked={Boolean(current)}
                className={`m3-switch ${current ? 'checked' : ''}`}
                onClick={() => void updateKey(def.key, !current)}
              >
                <span className="m3-switch-thumb">{Boolean(current) && <Check size={13} strokeWidth={3} />}</span>
              </button>
            ) : def.type === 'ENUM' && def.options ? (
              <select
                value={String(current ?? def.options[0])}
                onChange={(e) => void updateKey(def.key, e.target.value)}
                style={{
                  background: 'var(--md-surface-container)',
                  border: '1px solid var(--md-outline-variant)',
                  borderRadius: 10,
                  padding: '6px 10px',
                }}
              >
                {def.options.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type={def.type === 'NUMBER' ? 'number' : 'text'}
                value={String(current ?? '')}
                onChange={(e) =>
                  void updateKey(def.key, def.type === 'NUMBER' ? Number(e.target.value) : e.target.value)
                }
                style={{
                  background: 'var(--md-surface-container)',
                  border: '1px solid var(--md-outline-variant)',
                  borderRadius: 10,
                  padding: '6px 10px',
                  width: 180,
                }}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Mirrors MetroFuse Desktop PluginManagerScreen (plugin-manager.jpg):
 * - "Add a plugin" rounded tonal lavender hero card with "+ Import or update plugin" pill
 * - "Your plugins" (X active · Y installed) with puzzle icon, M3 Checkmark Switch, and "Plugin settings v" pill
 * - Marketplace & Runtime Logs sub-tabs
 */
export function PluginsView() {
  const {
    plugins,
    pluginLogs,
    homeFrontends,
    homeSelection,
    selectHomeFrontend,
    openPluginLogin,
    setActiveTab,
    installMfpBuffer,
    togglePluginEnabled,
    uninstallPlugin,
    showToast,
  } = usePlayer();

  const [subTab, setSubTab] = useState<PluginsSubTab>('installed');
  const [expandedSettingsId, setExpandedSettingsId] = useState<string | null>(null);
  const [registryUrl, setRegistryUrl] = useState<string>(DEFAULT_MARKETPLACE_CHANNELS[0].url);
  const [marketPlugins, setMarketPlugins] = useState<MarketplacePlugin[]>([]);
  const [marketLoading, setMarketLoading] = useState(false);
  const [marketError, setMarketError] = useState<string | null>(null);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [onlyWebCompatible, setOnlyWebCompatible] = useState(true);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const loadMarketplace = async (url = registryUrl) => {
    setMarketLoading(true);
    setMarketError(null);
    try {
      const reg = await fetchMarketplaceRegistry(url);
      setMarketPlugins(reg.plugins);
    } catch (err) {
      setMarketError(err instanceof Error ? err.message : 'Failed to fetch marketplace registry');
    } finally {
      setMarketLoading(false);
    }
  };

  useEffect(() => {
    if (subTab === 'marketplace' && marketPlugins.length === 0 && !marketLoading) {
      void loadMarketplace();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subTab]);

  const handleImportMfp = async (file: File) => {
    try {
      const buf = await file.arrayBuffer();
      await installMfpBuffer(buf);
    } catch (err) {
      showToast(`Import failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleInstallFromMarket = async (item: MarketplacePlugin) => {
    setInstallingId(item.id);
    try {
      const buf = await downloadMarketplaceMfp(item);
      await installMfpBuffer(buf, {
        sourceUrl: item.downloads.universal?.url,
        expectedSha256: item.downloads.universal?.sha256,
      });
    } catch (err) {
      showToast(`Install failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setInstallingId(null);
    }
  };

  const activeCount = plugins.filter((p) => p.enabled).length;
  const installedIds = new Set(plugins.map((p) => p.id));
  const filteredMarket = onlyWebCompatible
    ? marketPlugins.filter((p) => Boolean(p.downloads.universal?.url))
    : marketPlugins;
  const uiContributions = pluginRuntime.getUiContributions();

  return (
    <div style={{ maxWidth: 920 }}>
      <div className="section-bar" style={{ marginTop: 0 }}>
        <h1 className="section-heading" style={{ fontSize: '1.45rem' }}>
          Plugins
        </h1>
        <div className="chip-row">
          <button className={`chip ${subTab === 'installed' ? 'active' : ''}`} onClick={() => setSubTab('installed')}>
            Installed ({plugins.length})
          </button>
          <button className={`chip ${subTab === 'marketplace' ? 'active' : ''}`} onClick={() => setSubTab('marketplace')}>
            <Store size={13} style={{ marginRight: 5, verticalAlign: -2 }} />
            Marketplace
          </button>
          <button className={`chip ${subTab === 'logs' ? 'active' : ''}`} onClick={() => setSubTab('logs')}>
            <Terminal size={13} style={{ marginRight: 5, verticalAlign: -2 }} />
            Logs ({pluginLogs.length})
          </button>
        </div>
      </div>

      <input
        ref={fileRef}
        type="file"
        accept=".mfp,.zip"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleImportMfp(f);
          e.target.value = '';
        }}
      />

      {subTab === 'installed' && (
        <div className="surface-stack" style={{ gap: 18 }}>
          {/* Exact replica of Desktop "Add a plugin" tonal card (plugin-manager.jpg) */}
          <div className="plugin-hero-card">
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <Puzzle size={22} style={{ color: 'var(--md-on-primary-container)' }} />
              <h2 style={{ margin: 0, fontSize: '1.35rem', fontWeight: 700, color: 'var(--md-on-primary-container)' }}>
                Add a plugin
              </h2>
            </div>
            <p style={{ margin: 0, color: 'var(--md-on-primary-container)', opacity: 0.88, fontSize: '0.92rem' }}>
              Import a new plugin or update one you already have. Universal .mfp files work on Android, desktop, and web.
            </p>
            <div style={{ display: 'flex', gap: 10, marginTop: 6, flexWrap: 'wrap' }}>
              <button className="btn btn-primary" onClick={() => fileRef.current?.click()}>
                <Plus size={16} /> Import or update plugin
              </button>
              <button className="btn btn-secondary" onClick={() => setSubTab('marketplace')}>
                <Store size={15} /> Browse Marketplace
              </button>
              <a
                href="/extensions/metrofuse-login-companion.zip"
                download="metrofuse-login-companion.zip"
                className="btn btn-tonal"
                style={{ textDecoration: 'none' }}
                title="Generic 1-click sign-in extension for Brave, Chrome, and Edge"
              >
                <Download size={15} /> Login Extension (.zip)
              </a>
            </div>
          </div>

          <AudioPriorityLadder />

          <div>
            <div style={{ fontWeight: 700, fontSize: '0.95rem' }}>Your plugins</div>
            <div style={{ fontSize: '0.82rem', color: 'var(--md-on-surface-variant)', marginBottom: 12 }}>
              {activeCount} active · {plugins.length} installed
            </div>

            {plugins.length === 0 ? (
              <div className="plugin-card" style={{ color: 'var(--md-on-surface-variant)', fontSize: '0.88rem' }}>
                No plugins installed. Import a universal <span className="mono">.mfp</span> archive or install one from Marketplace.
              </div>
            ) : (
              <div className="surface-stack">
                {plugins.map((record) => {
                  const err = pluginRuntime.getError(record.id);
                  const running = pluginRuntime.isRunning(record.id);
                  const settingsExpanded = expandedSettingsId === record.id;
                  const isHomeFrontend = homeFrontends.some((f) => f.pluginId === record.id);
                  const isSelectedHome = homeSelection === record.id;
                  const loginInfo = pluginRuntime.getPluginLoginInfo(record.id);
                  return (
                    <div key={record.id} className="plugin-card">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                        <div className="plugin-icon-box">
                          <Puzzle size={20} />
                        </div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontWeight: 700, fontSize: '1.02rem' }}>{record.manifest.name}</div>
                          <div style={{ fontSize: '0.82rem', color: 'var(--md-on-surface-variant)' }}>
                            {record.manifest.author || 'MetroFuse'} · {record.manifest.version}
                            {loginInfo.state.loggedIn && loginInfo.state.accountName
                              ? ` · Signed in as ${loginInfo.state.accountName}`
                              : ''}
                          </div>
                        </div>
                        <button
                          role="switch"
                          aria-checked={record.enabled}
                          aria-label={`Toggle ${record.manifest.name}`}
                          className={`m3-switch ${record.enabled ? 'checked' : ''}`}
                          onClick={() => void togglePluginEnabled(record.id, !record.enabled)}
                        >
                          <span className="m3-switch-thumb">
                            {record.enabled && <Check size={14} strokeWidth={3} />}
                          </span>
                        </button>
                        <button
                          className="icon-btn"
                          title="Uninstall plugin"
                          onClick={() => void uninstallPlugin(record.id)}
                        >
                          <Trash2 size={16} />
                        </button>
                      </div>

                      {record.manifest.description && (
                        <div style={{ fontSize: '0.88rem', color: 'var(--md-on-surface-variant)', lineHeight: 1.5 }}>
                          {record.manifest.description}
                        </div>
                      )}

                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                        <div>
                          <div style={{ fontWeight: 700, fontSize: '0.84rem' }}>
                            {running ? 'Active' : record.enabled ? 'Error' : 'Disabled'}
                          </div>
                          <div style={{ fontSize: '0.78rem', color: 'var(--md-on-surface-variant)' }}>
                            Universal JavaScript (.mfp) · API {record.manifest.api}
                          </div>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          {running && isHomeFrontend && (
                            <button
                              className={`btn btn-sm ${isSelectedHome ? 'btn-tonal' : 'btn-primary'}`}
                              onClick={async () => {
                                await selectHomeFrontend(record.id);
                                setActiveTab('home');
                              }}
                            >
                              <Home size={14} />
                              {isSelectedHome ? 'Active Home' : 'Open Home'}
                            </button>
                          )}

                          {running && loginInfo.supported && (
                            loginInfo.state.loggedIn ? (
                              <button
                                className="btn btn-secondary btn-sm"
                                onClick={async () => {
                                  await pluginRuntime.logoutPlugin(record.id);
                                  showToast(`Signed out of ${record.manifest.name}`);
                                }}
                              >
                                <LogOut size={14} /> Sign out
                              </button>
                            ) : (
                              <button
                                className="btn btn-secondary btn-sm"
                                onClick={() => openPluginLogin(record.id)}
                              >
                                <LogIn size={14} /> Sign in
                              </button>
                            )
                          )}

                          <button
                            className="btn btn-secondary btn-sm"
                            onClick={() => setExpandedSettingsId(settingsExpanded ? null : record.id)}
                          >
                            <Settings size={14} />
                            Plugin settings
                            {settingsExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                          </button>
                        </div>
                      </div>

                      {err && (
                        <div
                          style={{
                            padding: '8px 12px',
                            borderRadius: 10,
                            background: 'var(--danger-container)',
                            color: 'var(--danger)',
                            fontSize: '0.82rem',
                            display: 'flex',
                            alignItems: 'center',
                            gap: 8,
                          }}
                        >
                          <AlertCircle size={15} /> {err}
                        </div>
                      )}

                      {settingsExpanded && <PluginSettingsDrawer record={record} />}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {uiContributions.length > 0 && <PluginUiRenderer contributions={uiContributions} />}

          <div style={{ fontSize: '0.78rem', color: 'var(--md-outline)' }}>
            Plugins execute third-party code. Install plugins from authors you trust. Universal .mfp plugins run inside MetroFuse Web.
          </div>
        </div>
      )}

      {subTab === 'marketplace' && (
        <div className="surface-stack">
          <div className="surface-card">
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
              {DEFAULT_MARKETPLACE_CHANNELS.map((ch) => (
                <button
                  key={ch.id}
                  className={`chip ${registryUrl === ch.url ? 'active' : ''}`}
                  onClick={() => {
                    setRegistryUrl(ch.url);
                    void loadMarketplace(ch.url);
                  }}
                >
                  {ch.label}
                </button>
              ))}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void loadMarketplace(registryUrl);
              }}
              style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}
            >
              <input
                type="url"
                value={registryUrl}
                onChange={(e) => setRegistryUrl(e.target.value)}
                className="mono"
                style={{
                  flex: 1,
                  minWidth: 240,
                  padding: '8px 14px',
                  borderRadius: 999,
                  border: '1px solid var(--md-outline-variant)',
                  background: 'var(--md-surface-container)',
                  fontSize: '0.78rem',
                }}
              />
              <button type="submit" className="btn btn-tonal btn-sm" disabled={marketLoading}>
                <RefreshCw size={14} /> {marketLoading ? 'Fetching...' : 'Fetch'}
              </button>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.8rem', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={onlyWebCompatible}
                  onChange={(e) => setOnlyWebCompatible(e.target.checked)}
                />
                Universal .mfp only
              </label>
            </form>
          </div>

          {marketError && (
            <div className="surface-card" style={{ color: 'var(--danger)' }}>
              {marketError}
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))', gap: 12 }}>
            {filteredMarket.map((item) => {
              const hasUniversal = Boolean(item.downloads.universal?.url);
              const isInstalled = installedIds.has(item.id);
              return (
                <div key={item.id} className="plugin-card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: '1rem' }}>{item.name}</div>
                      <div style={{ fontSize: '0.76rem', color: 'var(--md-outline)' }}>{item.author}</div>
                    </div>
                    <span className="pill-badge mono">v{item.version}</span>
                  </div>

                  <div style={{ fontSize: '0.82rem', color: 'var(--md-on-surface-variant)', flex: 1 }}>
                    {item.description || 'MetroFuse marketplace plugin'}
                  </div>

                  <div className="chip-row">
                    <span className={`pill-badge mono ${hasUniversal ? 'lossless' : ''}`}>
                      {hasUniversal ? 'Universal .mfp' : 'Native APK/JAR'}
                    </span>
                    {(item.capabilities ?? []).slice(0, 3).map((c) => (
                      <span key={c} className="pill-badge mono">
                        {c}
                      </span>
                    ))}
                  </div>

                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      className={`btn btn-sm ${isInstalled ? 'btn-secondary' : 'btn-primary'}`}
                      style={{ flex: 1 }}
                      disabled={!hasUniversal || installingId === item.id}
                      onClick={() => void handleInstallFromMarket(item)}
                    >
                      <Download size={14} />
                      {installingId === item.id
                        ? 'Installing...'
                        : isInstalled
                          ? 'Update'
                          : hasUniversal
                            ? 'Install'
                            : 'Desktop/Android Only'}
                    </button>
                    {item.sourceRepository && (
                      <a
                        href={item.sourceRepository}
                        target="_blank"
                        rel="noreferrer"
                        className="btn btn-secondary btn-sm"
                        title="Repository"
                      >
                        <ExternalLink size={14} />
                      </a>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {subTab === 'logs' && (
        <div className="surface-card">
          {pluginLogs.length === 0 ? (
            <div style={{ color: 'var(--md-on-surface-variant)', fontSize: '0.85rem' }}>No plugin logs yet.</div>
          ) : (
            <div className="mono" style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: '0.76rem' }}>
              {pluginLogs.map((entry, idx) => (
                <div
                  key={idx}
                  style={{
                    padding: '6px 10px',
                    borderRadius: 8,
                    background: 'var(--md-surface-container)',
                    color:
                      entry.level === 'error'
                        ? 'var(--danger)'
                        : entry.level === 'warn'
                          ? 'var(--amber)'
                          : 'var(--md-on-surface-variant)',
                  }}
                >
                  [{new Date(entry.timestamp).toLocaleTimeString()}] [{entry.pluginId}] {entry.message}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
