import { useEffect, useRef, useState } from 'react';
import {
  BarChart3,
  Clock,
  Home,
  Library,
  LogIn,
  LogOut,
  Maximize2,
  Menu,
  Moon,
  Music2,
  PanelLeftClose,
  Puzzle,
  RefreshCw,
  Search,
  Settings,
  Sliders,
  Upload,
  X,
} from 'lucide-react';
import { CollectionView } from './components/CollectionView';
import { EqualizerPanel } from './components/EqualizerPanel';
import { FormatInspector } from './components/FormatInspector';
import { HistoryView } from './components/HistoryView';
import { HomeView } from './components/HomeView';
import { LibraryView } from './components/LibraryView';
import { LyricsPanel } from './components/LyricsPanel';
import { MusicFrontendSelector } from './components/MusicFrontendSelector';
import { NowPlayingOverlay } from './components/NowPlayingOverlay';
import { PlayerBar } from './components/PlayerBar';
import { ReferenceNowPlaying } from './components/ReferenceNowPlaying';
import { ReferenceGlyph } from './components/ReferenceGlyph';
import { PluginsView } from './components/PluginsView';
import { ProxiedLoginModal } from './components/ProxiedLoginModal';
import { QueuePanel } from './components/QueuePanel';
import { SearchView } from './components/SearchView';
import { SettingsOverlay } from './components/SettingsView';
import { StatsView } from './components/StatsView';
import { TurnstileModal } from './components/TurnstileModal';
import { PlayerProvider, usePlayer, type NavTab } from './context/PlayerContext';
import { pluginRuntime } from './lib/pluginRuntime';
import { type AppInterface, type InterfacePalette, loadAppInterface, loadInterfacePalette, saveAppInterface, saveInterfacePalette } from './lib/appInterface';
import './App.css';
import './styles/appInterfaces.css';

function MetroFuseDesktopShell() {
  const {
    activeTab,
    videoMode,
    setActiveTab,
    drawerTab,
    setDrawerTab,
    setSettingsOpen,
    openPluginLogin,
    tracks,
    playQueue,
    plugins,
    homeFrontends,
    homeSelection,
    pureBlack,
    setPureBlack,
    globalSearchQuery,
    setGlobalSearchQuery,
    importLocalFiles,
    importLyricsFile,
    installMfpBuffer,
    refreshHomeShelves,
    refreshPluginLibrary,
    showToast,
    toast,
  } = usePlayer();

  const activeFrontend = homeFrontends.find((f) => f.pluginId === homeSelection) ?? null;
  const activeLoginInfo = homeSelection !== 'offline' ? pluginRuntime.getPluginLoginInfo(homeSelection) : null;

  const [appInterface, setAppInterface] = useState(loadAppInterface);
  const [interfacePalette, setInterfacePalette] = useState(loadInterfacePalette);
  const choosePalette = (value: InterfacePalette) => {
    setInterfacePalette(value);
    saveInterfacePalette(value);
  };
  const [railPreference, setRailExpanded] = useState<boolean>();
  const railExpanded = railPreference ?? appInterface !== 'default';
  const chooseInterface = (value: AppInterface) => {
    setAppInterface(value);
    setRailExpanded(undefined);
    saveAppInterface(value);
    if (value !== 'roselight' && (activeTab === 'new' || activeTab === 'radio')) setActiveTab('home');
  };
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [sidePaneWidth, setSidePaneWidth] = useState(360);
  const quickImportRef = useRef<HTMLInputElement | null>(null);

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) void document.documentElement.requestFullscreen?.().catch(() => {});
    else void document.exitFullscreen?.().catch(() => {});
  };

  const startPaneResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = sidePaneWidth;
    const onMove = (ev: PointerEvent) => {
      const delta = startX - ev.clientX;
      setSidePaneWidth(Math.max(280, Math.min(540, startW + delta)));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Close Account popover on outside click
  useEffect(() => {
    if (!accountMenuOpen) return;
    const close = () => setAccountMenuOpen(false);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [accountMenuOpen]);

  // Global drag-and-drop for audio files, .lrc/.mlx lyrics, and .mfp plugins
  useEffect(() => {
    let dragCounter = 0;
    const onDragEnter = (e: DragEvent) => {
      e.preventDefault();
      dragCounter++;
      setDragging(true);
    };
    const onDragOver = (e: DragEvent) => e.preventDefault();
    const onDragLeave = (e: DragEvent) => {
      e.preventDefault();
      dragCounter = Math.max(0, dragCounter - 1);
      if (dragCounter === 0) setDragging(false);
    };
    const onDrop = async (e: DragEvent) => {
      e.preventDefault();
      dragCounter = 0;
      setDragging(false);
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length === 0) return;

      const audioFiles: File[] = [];
      for (const file of files) {
        if (/\.mfp$/i.test(file.name)) {
          try {
            await installMfpBuffer(await file.arrayBuffer());
          } catch (err) {
            showToast(`Plugin import failed: ${err instanceof Error ? err.message : String(err)}`);
          }
        } else if (/\.(lrc|mlx)$/i.test(file.name)) {
          await importLyricsFile(file);
        } else if (file.type.startsWith('audio/') || /\.(flac|mp3|wav|ogg|opus|m4a|aac|webm)$/i.test(file.name)) {
          audioFiles.push(file);
        }
      }
      if (audioFiles.length > 0) await importLocalFiles(audioFiles);
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [importLocalFiles, importLyricsFile, installMfpBuffer, showToast]);

  const railItems: Array<{ id: NavTab; label: string; icon: React.ReactNode; badge?: number }> = [
    { id: 'home', label: 'Home', icon: appInterface === 'default' ? <Home size={20} /> : <ReferenceGlyph appInterface={appInterface} name="home" /> },
    { id: 'library', label: 'Library', icon: appInterface === 'default' ? <Library size={20} /> : <ReferenceGlyph appInterface={appInterface} name="library" />, badge: tracks.length || undefined },
    { id: 'history', label: 'History', icon: <Clock size={20} /> },
    { id: 'stats', label: 'Statistics', icon: <BarChart3 size={20} /> },
    { id: 'plugins', label: 'Plugins', icon: <Puzzle size={20} />, badge: plugins.filter((p) => p.enabled).length || undefined },
  ];
  const desktopRailItems: typeof railItems = appInterface === 'roselight'
    ? [
        railItems[0],
        { id: 'new' as const, label: 'New', icon: <ReferenceGlyph appInterface="roselight" name="new" size={19} /> },
        { id: 'radio' as const, label: 'Radio', icon: <ReferenceGlyph appInterface="roselight" name="radio" size={19} /> },
        ...railItems.slice(1),
      ]
    : railItems;
  const searchRailItem = {
    id: 'search' as const, label: 'Search',
    icon: appInterface === 'default' ? <Search size={20} /> : <ReferenceGlyph appInterface={appInterface} name="search" />,
  };
  const mobileRailItems = appInterface === 'roselight'
    ? [...desktopRailItems.slice(0, 4), searchRailItem]
    : appInterface === 'metroflow'
      ? [railItems[0], searchRailItem, railItems[1]]
      : railItems;
  const changeSearch = (value: string) => {
    setGlobalSearchQuery(value);
    if (value.trim()) setActiveTab('search');
  };

  const drawerTitle =
    drawerTab === 'lyrics'
      ? 'Lyrics'
      : drawerTab === 'queue'
        ? 'Queue'
        : drawerTab === 'eq'
          ? 'Equalizer'
          : drawerTab === 'inspector'
            ? 'Media details'
            : '';

  return (
    <div className="desktop-window" data-interface={appInterface} data-interface-palette={interfacePalette}>
      {/* CustomTitleBar (TopBar.kt — 48dp height, surfaceContainer) */}
      <header className="desktop-titlebar">
        <div className="titlebar-left">
          <button
            className="account-avatar-btn"
            title="Account & Settings"
            aria-label="Account menu"
            onClick={(e) => {
              e.stopPropagation();
              setAccountMenuOpen((o) => !o);
            }}
          >
            <img src="/logo.svg" alt="MetroFuse" />
          </button>

          {(['home', 'new', 'radio', 'library', 'search'] as NavTab[]).includes(activeTab) && <MusicFrontendSelector />}

          <button
            className="icon-btn"
            title="Refresh"
            aria-label="Refresh"
            onClick={() => {
              if (activeTab === 'library') void refreshPluginLibrary(false);
              else void refreshHomeShelves();
            }}
          >
            <RefreshCw size={16} />
          </button>
        </div>

        <div className="titlebar-center">
          {appInterface === 'metroflow' && (
            <button className="interface-home icon-btn" aria-label="Home" onClick={() => setActiveTab('home')}>
              <ReferenceGlyph appInterface="metroflow" name="home" />
            </button>
          )}
          <form
            className="titlebar-search"
            onSubmit={(e) => {
              e.preventDefault();
              setActiveTab('search');
            }}
          >
            <Search size={15} style={{ color: 'var(--md-on-surface-variant)', flexShrink: 0 }} />
            <input
              type="text"
              aria-label="Search music"
              placeholder={activeFrontend ? `Search ${activeFrontend.title}...` : 'Search local music...'}
              value={globalSearchQuery}
              onChange={(event) => changeSearch(event.target.value)}
            />
            {globalSearchQuery && (
              <button
                type="button"
                className="icon-btn"
                style={{ width: 22, height: 22 }}
                onClick={() => setGlobalSearchQuery('')}
                aria-label="Clear search"
              >
                <X size={13} />
              </button>
            )}
          </form>
        </div>

        <div className="titlebar-right">
          <button
            className="icon-btn"
            title="Import local audio files"
            aria-label="Import local audio"
            onClick={() => quickImportRef.current?.click()}
          >
            <Upload size={16} />
          </button>
          <button
            className={`icon-btn ${drawerTab === 'eq' ? 'active' : ''}`}
            title="Equalizer"
            aria-label="Equalizer"
            onClick={() => setDrawerTab(drawerTab === 'eq' ? null : 'eq')}
          >
            <Sliders size={16} />
          </button>
          <button
            className="icon-btn"
            title="Settings"
            aria-label="Settings"
            onClick={() => setSettingsOpen(true)}
          >
            <Settings size={16} />
          </button>
          <button
            className="icon-btn"
            title="Toggle fullscreen"
            aria-label="Fullscreen"
            onClick={toggleFullscreen}
          >
            <Maximize2 size={15} />
          </button>
        </div>

        <input
          ref={quickImportRef}
          type="file"
          accept="audio/*,.flac,.mp3,.wav,.ogg,.opus,.m4a,.aac"
          multiple
          style={{ display: 'none' }}
          onChange={(e) => {
            if (e.target.files) void importLocalFiles(e.target.files);
            e.target.value = '';
          }}
        />
      </header>

      {/* Account Menu Dropdown (AccountMenu.kt + PluginAccountButton.kt) */}
      {accountMenuOpen && (
        <div className="account-popover" onClick={(e) => e.stopPropagation()}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '8px 10px 12px', borderBottom: '1px solid var(--md-outline-variant)' }}>
            <img src="/logo.svg" alt="" style={{ width: 34, height: 34, borderRadius: 10 }} />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: '0.92rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {activeLoginInfo?.state.loggedIn && activeLoginInfo.state.accountName
                  ? activeLoginInfo.state.accountName
                  : activeFrontend
                    ? activeFrontend.title
                    : 'MetroFuse Web'}
              </div>
              <div style={{ fontSize: '0.75rem', color: 'var(--md-on-surface-variant)' }}>
                {activeFrontend
                  ? activeLoginInfo?.state.loggedIn
                    ? `${activeFrontend.title} · Signed in`
                    : `${activeFrontend.title} · Guest mode`
                  : 'Offline-first mode'}
              </div>
            </div>
          </div>

          {activeFrontend && activeLoginInfo?.supported && (
            activeLoginInfo.state.loggedIn ? (
              <button
                className="account-menu-row"
                onClick={async () => {
                  setAccountMenuOpen(false);
                  await pluginRuntime.logoutPlugin(activeFrontend.pluginId);
                  showToast(`Signed out of ${activeFrontend.title}`);
                  void refreshHomeShelves();
                  void refreshPluginLibrary(false);
                }}
              >
                <LogOut size={17} /> Sign out of {activeFrontend.title}
              </button>
            ) : (
              <button
                className="account-menu-row"
                style={{ color: 'var(--md-primary)' }}
                onClick={() => {
                  setAccountMenuOpen(false);
                  openPluginLogin(activeFrontend.pluginId);
                }}
              >
                <LogIn size={17} /> Sign in to {activeFrontend.title}
              </button>
            )
          )}

          <button
            className="account-menu-row"
            onClick={() => {
              setAccountMenuOpen(false);
              setSettingsOpen(true);
            }}
          >
            <Settings size={17} /> Settings
          </button>
          <button
            className="account-menu-row"
            onClick={() => {
              setAccountMenuOpen(false);
              setActiveTab('plugins');
            }}
          >
            <Puzzle size={17} /> Plugins
          </button>
          <button
            className="account-menu-row"
            onClick={() => {
              setPureBlack(!pureBlack);
            }}
          >
            <Moon size={17} /> Pure black: {pureBlack ? 'On' : 'Off'}
          </button>
          {appInterface !== 'default' && (
            <div className="interface-mobile-actions">
              <button className="account-menu-row" onClick={() => {
                setAccountMenuOpen(false);
                quickImportRef.current?.click();
              }}>
                <Upload size={17} /> Import local audio
              </button>
              <button className="account-menu-row" onClick={() => {
                setAccountMenuOpen(false);
                toggleFullscreen();
              }}>
                <Maximize2 size={17} /> Toggle fullscreen
              </button>
              <button className="account-menu-row" onClick={() => {
                setAccountMenuOpen(false);
                if (activeTab === 'library') void refreshPluginLibrary(false);
                else void refreshHomeShelves();
              }}>
                <RefreshCw size={17} /> Refresh
              </button>
            </div>
          )}
        </div>
      )}

      {/* Body: Collapsible WideNavigationRail + Rounded Content & Supporting Panes */}
      <div className="desktop-body">
        <nav className={`desktop-rail ${railExpanded ? 'expanded' : ''}`} aria-label="Navigation rail">
          <div className="rail-header">
            {railExpanded && appInterface !== 'default' && (
              <span className="interface-rail-title">
                {appInterface === 'roselight' && <Music2 size={19} aria-hidden="true" />}
                {appInterface === 'roselight' ? 'Roselight' : 'Your library'}
              </span>
            )}
            <button
              className="icon-btn"
              onClick={() => setRailExpanded(!railExpanded)}
              title={railExpanded ? 'Collapse navigation' : 'Expand navigation'}
              aria-label="Toggle navigation rail"
            >
              {railExpanded ? <PanelLeftClose size={20} /> : <Menu size={20} />}
            </button>
          </div>

          {appInterface === 'roselight' && railExpanded && (
            <label className="reference-sidebar-search">
              <ReferenceGlyph appInterface="roselight" name="search" size={14} />
              <input type="search" aria-label="Search music" placeholder="Search" value={globalSearchQuery}
                onFocus={() => setActiveTab('search')} onChange={(event) => changeSearch(event.currentTarget.value)} />
            </label>
          )}
          {desktopRailItems.map((item) => {
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                className={`rail-item ${isActive ? 'active' : ''}`}
                aria-current={isActive ? 'page' : undefined}
                onClick={() => setActiveTab(item.id)}
              >
                <span className="rail-pill">{item.icon}</span>
                <span className="rail-label">{item.label}</span>
                {railExpanded && item.badge ? <span className="rail-count">{item.badge}</span> : null}
              </button>
            );
          })}
          {railExpanded && appInterface === 'metroflow' && tracks.length > 0 && (
            <ul className="interface-library" aria-label="Local tracks">
              {tracks.slice(0, 12).map((track, index) => (
                <li key={track.id}>
                  <button type="button" onClick={() => void playQueue(tracks, index)}>
                    {track.artworkUrl ? <img src={track.artworkUrl} alt="" loading="lazy" /> : <Music2 size={18} aria-hidden="true" />}
                    <span><strong>{track.title}</strong><small>{track.artist}</small></span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </nav>

        <div className="desktop-panes-row">
          {/* StandardContentSurface (16dp rounded colorScheme.surface) */}
          <main className="desktop-content-surface" data-page={activeTab}>
            <div key={activeTab} className="screen-transition">
              {appInterface === 'roselight' && (activeTab === 'home' || activeTab === 'new' || activeTab === 'radio') && (
                <h1 className="interface-page-title">{desktopRailItems.find(item => item.id === activeTab)?.label}</h1>
              )}
              {(activeTab === 'home' || activeTab === 'new' || activeTab === 'radio') && <HomeView page={activeTab} appInterface={appInterface} />}
              {activeTab === 'library' && <LibraryView />}
              {activeTab === 'history' && <HistoryView />}
              {activeTab === 'stats' && <StatsView />}
              {activeTab === 'plugins' && <PluginsView />}
              {activeTab === 'search' && <SearchView />}
              {activeTab === 'collection' && <CollectionView />}
            </div>
          </main>

          {/* Supporting Side Pane with Desktop PaneResizeHandle (AppLayouts.kt) */}
          <div
            className={`desktop-side-pane-wrap ${drawerTab ? 'open' : 'closed'}`}
            style={{ width: drawerTab ? sidePaneWidth + 12 : 0 }}
          >
            {drawerTab && (
              <>
                <div
                  className="pane-resize-handle"
                  role="separator"
                  aria-orientation="vertical"
                  title="Drag to resize · Double-click to reset"
                  onPointerDown={startPaneResize}
                  onDoubleClick={() => setSidePaneWidth(360)}
                >
                  <span className="vertical-drag-pill" />
                </div>
                <aside className="desktop-side-pane" style={{ width: sidePaneWidth }} aria-label={drawerTitle}>
                  <div className="side-pane-header">
                    <span className="side-pane-title">{drawerTitle}</span>
                    <button
                      className="icon-btn"
                      style={{ width: 30, height: 30 }}
                      onClick={() => setDrawerTab(null)}
                      aria-label="Close panel"
                    >
                      <X size={16} />
                    </button>
                  </div>
                  <div className="side-pane-body">
                    {drawerTab === 'lyrics' && <LyricsPanel compact />}
                    {drawerTab === 'queue' && <QueuePanel />}
                    {drawerTab === 'eq' && <EqualizerPanel />}
                    {drawerTab === 'inspector' && <FormatInspector />}
                  </div>
                </aside>
              </>
            )}
          </div>
        </div>
      </div>

      {/* StandardBottomPlayer */}
      <PlayerBar appInterface={appInterface} />

      {/* Mobile Navigation Bar */}
      <nav className="mobile-nav" aria-label="Mobile Navigation">
        {mobileRailItems.map((item) => (
          <button
            key={item.id}
            className={`mobile-nav-btn ${activeTab === item.id ? 'active' : ''}`}
            onClick={() => setActiveTab(item.id)}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        ))}
      </nav>

      {/* Overlays matching Desktop FullscreenPlayerView, SettingsOverlay & ProxiedLoginModal */}
      {appInterface === 'default' || videoMode
        ? <NowPlayingOverlay />
        : <ReferenceNowPlaying appInterface={appInterface} />}
      <SettingsOverlay
        appInterface={appInterface}
        onInterfaceChange={chooseInterface}
        interfacePalette={interfacePalette}
        onPaletteChange={choosePalette}
      />
      <ProxiedLoginModal />
      <TurnstileModal />

      {dragging && (
        <div className="drop-overlay">
          <div className="drop-card">
            <Upload size={40} style={{ color: 'var(--md-primary)', marginBottom: 10 }} />
            <div style={{ fontSize: '1.2rem', fontWeight: 700 }}>Drop files to import</div>
            <div style={{ color: 'var(--md-on-surface-variant)', marginTop: 4, fontSize: '0.86rem' }}>
              FLAC, WAV, OPUS, M4A, MP3 · Lyrics (.lrc, .mlx) · Plugins (.mfp)
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className="toast-banner" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </div>
  );
}

export function App() {
  return (
    <PlayerProvider>
      <MetroFuseDesktopShell />
    </PlayerProvider>
  );
}

export default App;
