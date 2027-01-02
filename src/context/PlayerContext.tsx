import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { audioEngine, EQ_PRESETS, hostNeedsProxy, markHostNeedsProxy, type AudioEngineSnapshot } from '../lib/audioEngine';
import { buildProxyUrl } from '../lib/corsProxy';
import {
  analyzeAudioBlobForAutomix,
  analyzeStreamUrlForAutomix,
  computeAutomixTransition,
  computeFallbackAutomixTransition,
  getAllCachedMixAnalyses,
  getCachedMixAnalysis,
  sortTracksHarmonically,
  type AutomixStyle,
  type AutomixTransitionPlan,
  type TrackMixAnalysis,
} from '../lib/automixEngine';
import { detectExactCodec, formatBadgeLabel, inspectAudioFile } from '../lib/audioInspector';
import { applyTheme } from '../lib/colorTheme';
import { generateDemoTracks } from '../lib/demoTracks';
import { fetchAllMetroFuseLyrics, parseLyrics } from '../lib/lyricsEngine';
import { freshRadioTracks, pluginRuntime } from '../lib/pluginRuntime';
import { getEffectiveQuality, isSlowOrConstrainedNetwork } from '../lib/networkQuality';
import { resolveAppleCover, type AppleAlbumArtwork } from '../lib/appleArtwork';
import { hostDiscordCover } from '../lib/discordArtwork';
import { useDiscordPresence } from '../lib/discordPresence';
import { storageDb } from '../lib/storageDb';
import type {
  AudioFormatInfo,
  AudioQualityPreset,
  CatalogAlbum,
  CatalogArtist,
  CatalogPlaylist,
  HomeShelf,
  HomeShelfItem,
  InstalledPluginRecord,
  LyricsDocument,
  Playlist,
  PluginFrontendInfo,
  PluginLogEntry,
  PluginPlaybackVideoResult,
  PluginVideoCanvasResult,
  RecommendationCursor,
  RepeatMode,
  ThemeMode,
  Track,
} from '../types/models';

export type NavTab = 'home' | 'new' | 'radio' | 'library' | 'history' | 'stats' | 'plugins' | 'search' | 'collection';
export type DrawerTab = 'lyrics' | 'queue' | 'eq' | 'inspector' | null;
export type PlayerBackgroundStyle = 'gradient' | 'blurred' | 'liquid' | 'solid';

export interface CollectionViewState {
  pluginId: string;
  kind: 'album' | 'artist' | 'playlist';
  id: string;
  title: string;
  subtitle?: string;
  artwork?: string;
  tracks: Track[];
  albums?: CatalogAlbum[];
  biography?: string;
  monthlyListeners?: string;
  relatedArtists?: CatalogArtist[];
  playlists?: CatalogPlaylist[];
}

export interface HistoryEntry {
  track: Track;
  playedAt: number;
}

interface PlayerContextValue {
  // Navigation & overlays
  activeTab: NavTab;
  setActiveTab: (tab: NavTab) => void;
  drawerTab: DrawerTab;
  setDrawerTab: (tab: DrawerTab) => void;
  nowPlayingOpen: boolean;
  nowPlayingOriginRect: DOMRect | null;
  setNowPlayingOpen: (open: boolean) => void;
  openNowPlayingFromRect: (rect: DOMRect | null) => void;
  settingsOpen: boolean;
  setSettingsOpen: (open: boolean) => void;
  loginPluginId: string | null;
  openPluginLogin: (pluginId: string) => void;
  closePluginLogin: () => void;
  collectionView: CollectionViewState | null;
  collectionLoading: boolean;
  collectionError: string | null;
  openCollection: (
    pluginId: string,
    kind: 'album' | 'artist' | 'playlist',
    id: string,
    preview?: { title?: string; subtitle?: string; artwork?: string },
  ) => Promise<void>;
  closeCollection: () => void;
  globalSearchQuery: string;
  setGlobalSearchQuery: (q: string) => void;

  // Library & History
  tracks: Track[];
  playlists: Playlist[];
  history: HistoryEntry[];
  importLocalFiles: (files: FileList | File[]) => Promise<number>;
  loadDemoShowcase: () => Promise<void>;
  deleteTrack: (trackId: string) => Promise<void>;
  toggleLike: (trackId: string) => Promise<void>;
  toggleDislike: (trackId: string) => Promise<void>;
  canVoteTrack: (track: Track | null) => boolean;
  createPlaylist: (name: string, description?: string) => Promise<Playlist>;
  addTrackToPlaylist: (playlistId: string, trackId: string) => Promise<void>;
  removeTrackFromPlaylist: (playlistId: string, trackId: string) => Promise<void>;
  deletePlaylist: (playlistId: string) => Promise<void>;

  // Playback
  queue: Track[];
  queueIndex: number;
  currentTrack: Track | null;
  engineState: AudioEngineSnapshot;
  shuffle: boolean;
  repeat: RepeatMode;
  audioQuality: AudioQualityPreset;
  proxyRemoteAudio: boolean;
  setAudioQuality: (preset: AudioQualityPreset) => void;
  setProxyRemoteAudio: (v: boolean) => void;
  playTrack: (track: Track, newQueue?: Track[]) => Promise<void>;
  playQueue: (tracks: Track[], startIndex?: number) => Promise<void>;
  downloadTrack: (track: Track) => Promise<void>;
  addToQueue: (tracks: Track[]) => void;
  removeFromQueue: (index: number) => void;
  clearQueue: () => void;
  togglePlay: () => Promise<void>;
  nextTrack: () => Promise<void>;
  prevTrack: () => Promise<void>;
  seek: (ms: number) => void;
  setVolume: (v: number) => void;
  toggleMute: () => void;
  toggleShuffle: () => void;
  cycleRepeat: () => void;

  // Generic Plugin-Driven Radio / Autoplay / Canvas / Video
  autoplay: boolean;
  setAutoplay: (v: boolean) => void;
  canStartRadio: (track: Track | null) => boolean;
  radioContinuation: RecommendationCursor | null;
  radioLoading: boolean;
  startRadio: (track: Track) => Promise<void>;
  loadMoreRadio: () => Promise<void>;
  hasVideoCanvasService: boolean;
  videoCanvas: PluginVideoCanvasResult | null;
  canvasEnabled: boolean;
  appleCovers: boolean;
  setAppleCovers: (enabled: boolean) => void;
  appleCoverUrl: string | null;
  appleCoverImage?: string;
  discordAvailable: boolean;
  discordConnected: boolean;
  disconnectDiscord: () => Promise<void>;
  discordStatus: string;
  discordAnimatedCovers: boolean;
  setDiscordAnimatedCovers: (enabled: boolean) => void;
  setCanvasEnabled: (v: boolean) => void;
  hasVideoService: boolean;
  videoMode: boolean;
  setVideoMode: (v: boolean) => void;
  playbackVideo: PluginPlaybackVideoResult | null;
  playbackVideoLoading: boolean;
  videoMaxHeight: number;
  setVideoMaxHeight: (h: number) => void;
  retryPlaybackVideo: () => void;
  setPlaybackRate: (rate: number) => void;

  // Equalizer
  eqEnabled: boolean;
  eqPresetId: string;
  eqGains: number[];
  setEqEnabled: (enabled: boolean) => void;
  applyEqPreset: (presetId: string) => void;
  setEqBandGain: (bandIndex: number, db: number) => void;

  // Automix (DJ Transitions)
  automixEnabled: boolean;
  setAutomixEnabled: (enabled: boolean) => void;
  automixStyle: AutomixStyle;
  setAutomixStyle: (style: AutomixStyle) => void;
  trackMixAnalyses: Record<string, TrackMixAnalysis>;
  activeTransitionPlan: AutomixTransitionPlan | null;
  sortQueueHarmonically: () => void;

  // Lyrics
  lyrics: LyricsDocument | null;
  lyricsCandidates: LyricsDocument[];
  lyricsLoading: boolean;
  selectLyricsSource: (doc: LyricsDocument) => Promise<void>;
  refreshLyrics: (forceOnline?: boolean) => Promise<void>;
  saveCustomLyrics: (rawText: string) => Promise<void>;
  importLyricsFile: (file: File) => Promise<void>;

  // Appearance (Desktop Theme parity)
  theme: ThemeMode;
  setTheme: (mode: ThemeMode) => void;
  pureBlack: boolean;
  setPureBlack: (enabled: boolean) => void;
  playerBgStyle: PlayerBackgroundStyle;
  setPlayerBgStyle: (style: PlayerBackgroundStyle) => void;

  // Plugins & Music Frontends
  plugins: InstalledPluginRecord[];
  pluginLogs: PluginLogEntry[];
  homeFrontends: PluginFrontendInfo[];
  homeSelection: string; // 'offline' | pluginId
  selectHomeFrontend: (selection: string) => Promise<void>;
  homeShelves: HomeShelf[];
  homeContinuation: string | null;
  homeLoading: boolean;
  homeError: string | null;
  refreshHomeShelves: () => Promise<void>;
  loadMoreHomeShelves: () => Promise<void>;
  pluginLibraryItems: HomeShelfItem[];
  pluginLibraryContinuation: string | null;
  pluginLibraryLoading: boolean;
  pluginLibraryError: string | null;
  refreshPluginLibrary: (likedSongsOnly?: boolean) => Promise<void>;
  loadMorePluginLibrary: (likedSongsOnly?: boolean) => Promise<void>;
  installMfpBuffer: (buffer: ArrayBuffer, meta?: { sourceUrl?: string; expectedSha256?: string }) => Promise<InstalledPluginRecord>;
  togglePluginEnabled: (pluginId: string, enabled: boolean) => Promise<void>;
  uninstallPlugin: (pluginId: string) => Promise<void>;

  // Toast
  toast: string | null;
  showToast: (message: string) => void;
}

const PlayerContext = createContext<PlayerContextValue | null>(null);

const PREFS_KEY = 'metrofuse-web-prefs-v1';

interface SavedPrefs {
  theme?: ThemeMode;
  pureBlack?: boolean;
  playerBgStyle?: PlayerBackgroundStyle;
  audioQuality?: AudioQualityPreset;
  proxyRemoteAudio?: boolean;
  autoplay?: boolean;
  canvasEnabled?: boolean;
  appleCovers?: boolean;
  discordAnimatedCovers?: boolean;
  videoMaxHeight?: number;
  eqEnabled?: boolean;
  eqPresetId?: string;
  eqGains?: number[];
  automixEnabled?: boolean;
  automixStyle?: AutomixStyle;
  homeSelection?: string;
}

function readPrefs(): SavedPrefs {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') as SavedPrefs;
  } catch {
    return {};
  }
}

function savePrefs(patch: Partial<SavedPrefs>) {
  try {
    const next = { ...readPrefs(), ...patch };
    localStorage.setItem(PREFS_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors
  }
}

function shouldBypassProxy(url: string, attrs?: Record<string, string>): boolean {
  if (attrs?.directCors === 'true' || attrs?.proxyBypass === 'true') return true;
  if (/^blob:|^data:/i.test(url)) return true;
  try {
    const parsed = new URL(url, window.location.origin);
    if (parsed.origin === window.location.origin) return true;
    const host = parsed.hostname.toLowerCase();
    // Never double-proxy our own CORS-enabled Cloudflare Worker / Pages origins (e.g. FLAC extension).
    if (host.endsWith('.workers.dev') || host.endsWith('.pages.dev')) return true;
  } catch {
    // Fallback to caller's proxy setting if URL cannot be parsed
  }
  return false;
}

export function PlayerProvider({ children }: { children: React.ReactNode }) {
  const initialPrefs = useMemo(() => readPrefs(), []);

  const [activeTab, setActiveTab] = useState<NavTab>('home');
  const [drawerTab, setDrawerTab] = useState<DrawerTab>(null);
  const [nowPlayingOpen, setNowPlayingOpen] = useState(false);
  const [nowPlayingOriginRect, setNowPlayingOriginRect] = useState<DOMRect | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [loginPluginId, setLoginPluginId] = useState<string | null>(null);
  const [collectionView, setCollectionView] = useState<CollectionViewState | null>(null);
  const [collectionLoading, setCollectionLoading] = useState(false);
  const [collectionError, setCollectionError] = useState<string | null>(null);
  const returnTabRef = useRef<NavTab>('home');

  const openNowPlayingFromRect = useCallback((rect: DOMRect | null) => {
    setNowPlayingOriginRect(rect);
    setNowPlayingOpen(true);
  }, []);
  const openPluginLogin = useCallback((pluginId: string) => setLoginPluginId(pluginId), []);
  const closePluginLogin = useCallback(() => setLoginPluginId(null), []);

  const openCollection = useCallback(
    async (
      pluginId: string,
      kind: 'album' | 'artist' | 'playlist',
      id: string,
      preview?: { title?: string; subtitle?: string; artwork?: string },
    ) => {
      if (activeTab !== 'collection') {
        returnTabRef.current = activeTab;
      }
      setActiveTab('collection');
      setCollectionLoading(true);
      setCollectionError(null);
      setCollectionView({
        pluginId,
        kind,
        id,
        title: preview?.title || (kind === 'playlist' ? 'Playlist' : kind === 'album' ? 'Album' : 'Artist'),
        subtitle: preview?.subtitle,
        artwork: preview?.artwork,
        tracks: [],
      });
      try {
        const detail = await pluginRuntime.fetchCatalogDetail(pluginId, kind, id);
        if (!detail) {
          setCollectionError(`Could not load ${kind} details.`);
          return;
        }
        const resolvedTitle = 'title' in detail ? detail.title : detail.name;
        const resolvedSub =
          'artist' in detail ? detail.artist : 'author' in detail ? detail.author : 'Artist';
        setCollectionView({
          pluginId,
          kind,
          id: detail.id,
          title: resolvedTitle || preview?.title || kind,
          subtitle: resolvedSub || preview?.subtitle,
          artwork: detail.artwork || preview?.artwork,
          tracks: detail.tracks ?? [],
          albums: 'albums' in detail ? detail.albums : undefined,
          biography: 'biography' in detail ? detail.biography : undefined,
          monthlyListeners: 'monthlyListeners' in detail ? detail.monthlyListeners : undefined,
          relatedArtists: 'relatedArtists' in detail ? detail.relatedArtists : undefined,
          playlists: 'playlists' in detail ? detail.playlists : undefined,
        });
      } catch (err) {
        setCollectionError(err instanceof Error ? err.message : String(err));
      } finally {
        setCollectionLoading(false);
      }
    },
    [activeTab],
  );

  const closeCollection = useCallback(() => {
    setActiveTab(returnTabRef.current === 'collection' ? 'home' : returnTabRef.current);
  }, []);
  const [globalSearchQuery, setGlobalSearchQuery] = useState('');

  const [tracks, setTracks] = useState<Track[]>([]);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [queue, setQueue] = useState<Track[]>([]);
  const [queueIndex, setQueueIndex] = useState(-1);
  const [engineState, setEngineState] = useState<AudioEngineSnapshot>(() => audioEngine.getSnapshot());
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState<RepeatMode>('off');
  const [audioQuality, setAudioQualityState] = useState<AudioQualityPreset>(initialPrefs.audioQuality ?? 'AUTO');
  const [proxyRemoteAudio, setProxyRemoteAudioState] = useState<boolean>(initialPrefs.proxyRemoteAudio ?? true);
  const [autoplay, setAutoplayState] = useState<boolean>(initialPrefs.autoplay ?? true);
  const [startedTrackId, setStartedTrackId] = useState<string | null>(null);
  const [radioContinuation, setRadioContinuation] = useState<RecommendationCursor | null>(null);
  const [radioSeedTrack, setRadioSeedTrack] = useState<Track | null>(null);
  const [radioLoading, setRadioLoading] = useState(false);

  const [canvasEnabled, setCanvasEnabledState] = useState<boolean>(initialPrefs.canvasEnabled ?? true);
  const [appleCoversOverride, setAppleCoversState] = useState(initialPrefs.appleCovers);
  const [discordAnimatedCovers, setDiscordAnimatedCoversState] = useState(initialPrefs.discordAnimatedCovers ?? false);
  const appleCovers = appleCoversOverride ?? discordAnimatedCovers;
  const [cover, setCover] = useState<{ trackId: string; artwork: AppleAlbumArtwork } | null>(null);
  const [discordImage, setDiscordImage] = useState<{ coverUrl: string; url: string } | null>(null);
  const [videoCanvas, setVideoCanvas] = useState<PluginVideoCanvasResult | null>(null);
  const [videoMode, setVideoModeState] = useState(false);
  const [playbackVideo, setPlaybackVideo] = useState<PluginPlaybackVideoResult | null>(null);
  const [playbackVideoLoading, setPlaybackVideoLoading] = useState(false);
  const [videoRetryNonce, setVideoRetryNonce] = useState(0);
  const [videoMaxHeight, setVideoMaxHeightState] = useState<number>(initialPrefs.videoMaxHeight ?? 1080);

  const [eqEnabled, setEqEnabledState] = useState<boolean>(initialPrefs.eqEnabled ?? true);
  const [automixEnabled, setAutomixEnabledState] = useState<boolean>(initialPrefs.automixEnabled ?? false);
  const [automixStyle, setAutomixStyleState] = useState<AutomixStyle>(initialPrefs.automixStyle ?? 'smooth');
  const [trackMixAnalyses, setTrackMixAnalyses] = useState<Record<string, TrackMixAnalysis>>(() =>
    getAllCachedMixAnalyses(),
  );
  const [activeTransitionPlan, setActiveTransitionPlan] = useState<AutomixTransitionPlan | null>(null);
  const [resolvedStreamVersion, setResolvedStreamVersion] = useState(0);
  const analyzingTrackIdsRef = useRef<Set<string>>(new Set());
  const preloadedNextFormatRef = useRef<{ trackId: string; format?: AudioFormatInfo } | null>(null);
  const resolvedStreamUrlsRef = useRef<Map<string, { url: string; useProxy: boolean }>>(new Map());
  const resolvedFormatsRef = useRef<Map<string, AudioFormatInfo>>(new Map());

  const rememberTrackFormat = useCallback((trackId: string, format: AudioFormatInfo, durationMs?: number) => {
    if (!trackId || !format) return;
    resolvedFormatsRef.current.set(trackId, format);
    if (resolvedFormatsRef.current.size > 150) {
      const oldest = resolvedFormatsRef.current.keys().next().value;
      if (oldest) resolvedFormatsRef.current.delete(oldest);
    }
    setQueue((prev) =>
      prev.map((t) =>
        t.id === trackId ? { ...t, format, durationMs: durationMs || t.durationMs } : t,
      ),
    );
  }, []);

  const buildStreamFormat = useCallback(
    (
      track: Track,
      stream: NonNullable<Awaited<ReturnType<typeof pluginRuntime.resolveAudioStream>>['stream']>,
      resolvedPluginId?: string,
    ): AudioFormatInfo => {
      const exactCodec = detectExactCodec(stream.codec, stream.mimeType, stream.locator);
      const durationSec =
        (stream.durationSeconds && stream.durationSeconds > 0 ? stream.durationSeconds : 0) ||
        (track.durationMs && track.durationMs > 0 ? track.durationMs / 1000 : 0);
      const computedBitrateKbps =
        stream.contentLength && stream.contentLength > 0 && durationSec > 0
          ? Math.round((stream.contentLength * 8) / durationSec / 1000)
          : undefined;
      const bitrateKbps = stream.bitrate
        ? stream.bitrate > 10_000
          ? Math.round(stream.bitrate / 1000)
          : Math.round(stream.bitrate)
        : computedBitrateKbps;
      const bitDepthVal =
        stream.bitDepth ?? (stream.attributes?.bitDepth ? Number(stream.attributes.bitDepth) || undefined : undefined);
      const sourcePluginName = resolvedPluginId
        ? pluginRuntime.getInstalled().find((p) => p.id === resolvedPluginId)?.manifest.name || resolvedPluginId
        : undefined;
      const baseFmt = {
        container: stream.mimeType?.split('/')[1]?.split(';')[0]?.toUpperCase() || exactCodec,
        codec: exactCodec,
        sampleRateHz: stream.sampleRate || undefined,
        bitDepth: bitDepthVal,
        bitrateKbps,
        lossless: /^(FLAC|ALAC|PCM)$/i.test(exactCodec) || stream.attributes?.lossless === 'true',
        hiRes: Boolean((stream.sampleRate && stream.sampleRate > 48000) || (bitDepthVal && bitDepthVal > 16)),
        fileSizeBytes: stream.contentLength || undefined,
        sourceLabel: sourcePluginName,
        sourcePluginId: resolvedPluginId,
      };
      return { ...baseFmt, badgeLabel: formatBadgeLabel(baseFmt) };
    },
    [],
  );

  const rememberResolvedStreamUrl = useCallback((trackId: string, url: string, useProxy: boolean) => {
    if (!url || /^blob:/i.test(url) || /\.m3u8(\?|$)/i.test(url)) return;
    const map = resolvedStreamUrlsRef.current;
    map.set(trackId, { url, useProxy });
    while (map.size > 20) {
      const oldest = map.keys().next().value;
      if (!oldest) break;
      map.delete(oldest);
    }
    setResolvedStreamVersion((v) => v + 1);
  }, []);
  const [eqPresetId, setEqPresetId] = useState<string>(initialPrefs.eqPresetId ?? 'flat');
  const [eqGains, setEqGains] = useState<number[]>(initialPrefs.eqGains ?? EQ_PRESETS[0].gains.slice());

  const [lyrics, setLyrics] = useState<LyricsDocument | null>(null);
  const [lyricsCandidates, setLyricsCandidates] = useState<LyricsDocument[]>([]);
  const [lyricsLoading, setLyricsLoading] = useState(false);
  const lyricsReqIdRef = useRef(0);

  const [theme, setThemeState] = useState<ThemeMode>(initialPrefs.theme ?? 'lavender');
  const [pureBlack, setPureBlackState] = useState<boolean>(initialPrefs.pureBlack ?? false);
  const [playerBgStyle, setPlayerBgStyleState] = useState<PlayerBackgroundStyle>(initialPrefs.playerBgStyle ?? 'gradient');

  const [plugins, setPlugins] = useState<InstalledPluginRecord[]>([]);
  const [pluginLogs, setPluginLogs] = useState<PluginLogEntry[]>([]);
  const [homeFrontends, setHomeFrontends] = useState<PluginFrontendInfo[]>([]);
  const [homeSelection, setHomeSelectionState] = useState<string>(initialPrefs.homeSelection ?? 'offline');
  const [homeShelves, setHomeShelves] = useState<HomeShelf[]>([]);
  const [homeContinuation, setHomeContinuation] = useState<string | null>(null);
  const [homeLoading, setHomeLoading] = useState(false);
  const [homeError, setHomeError] = useState<string | null>(null);
  const [pluginLibraryItems, setPluginLibraryItems] = useState<HomeShelfItem[]>([]);
  const [pluginLibraryContinuation, setPluginLibraryContinuation] = useState<string | null>(null);
  const [pluginLibraryLoading, setPluginLibraryLoading] = useState(false);
  const [pluginLibraryError, setPluginLibraryError] = useState<string | null>(null);
  const homeSelectionRef = useRef(homeSelection);
  homeSelectionRef.current = homeSelection;

  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const currentTrack = queueIndex >= 0 && queueIndex < queue.length ? queue[queueIndex] : null;
  const currentCover = cover?.trackId === currentTrack?.id ? cover?.artwork : undefined;
  const appleCoverUrl = currentCover?.motionUrl ?? null;
  const appleCoverImage = currentCover?.imageUrl;
  const presenceImage = discordAnimatedCovers && discordImage?.coverUrl === appleCoverUrl ? discordImage?.url : undefined;
  const {
    status: discordStatus, connected: discordConnected, available: discordAvailable, disconnect: disconnectDiscord,
  } = useDiscordPresence(currentTrack, engineState, presenceImage, settingsOpen);
  const lookupTrack = currentTrack && (appleCovers || (discordAnimatedCovers && discordConnected))
    ? currentTrack
    : null;

  useEffect(() => {
    if (!lookupTrack) return;
    const controller = new AbortController();
    void resolveAppleCover(lookupTrack, AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]))
      .then((artwork) => {
        if (!controller.signal.aborted) setCover(artwork ? { trackId: lookupTrack.id, artwork } : null);
      }).catch(() => {});
    return () => controller.abort();
  }, [lookupTrack]);

  const convertDiscordCover = Boolean(discordAnimatedCovers && discordConnected && engineState.isPlaying && appleCoverUrl);
  useEffect(() => {
    if (!convertDiscordCover || !appleCoverUrl) return;
    const controller = new AbortController();
    const upload = () => {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(45_000)]);
      void hostDiscordCover(appleCoverUrl, signal).then((url) => {
        if (!signal.aborted) setDiscordImage({ coverUrl: appleCoverUrl, url });
      }).catch(() => {
        if (!controller.signal.aborted) setDiscordImage(null);
      });
    };
    const delay = window.setTimeout(upload, 2500);
    const refresh = window.setInterval(upload, 4 * 60_000);
    return () => {
      window.clearTimeout(delay);
      window.clearInterval(refresh);
      controller.abort();
    };
  }, [convertDiscordCover, appleCoverUrl]);

  const queueRef = useRef(queue);
  const queueIndexRef = useRef(queueIndex);
  const tracksRef = useRef(tracks);
  const shuffleRef = useRef(shuffle);
  const repeatRef = useRef(repeat);
  const qualityRef = useRef(audioQuality);
  const proxyRef = useRef(proxyRemoteAudio);
  const autoplayRef = useRef(autoplay);
  const radioRequestRef = useRef<symbol | null>(null);
  const autoplaySeedRef = useRef<{ trackId: string } | null>(null);
  const radioContRef = useRef(radioContinuation);
  const radioSeedRef = useRef(radioSeedTrack);
  const playbackGenRef = useRef(0);
  const upgradeTimerRef = useRef<number | null>(null);

  queueRef.current = queue;
  queueIndexRef.current = queueIndex;
  tracksRef.current = tracks;
  shuffleRef.current = shuffle;
  repeatRef.current = repeat;
  qualityRef.current = audioQuality;
  proxyRef.current = proxyRemoteAudio;
  autoplayRef.current = autoplay;
  radioContRef.current = radioContinuation;
  radioSeedRef.current = radioSeedTrack;

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  const setTheme = useCallback((mode: ThemeMode) => {
    setThemeState(mode);
    savePrefs({ theme: mode });
  }, []);

  const setPureBlack = useCallback((enabled: boolean) => {
    setPureBlackState(enabled);
    savePrefs({ pureBlack: enabled });
  }, []);

  const setPlayerBgStyle = useCallback((style: PlayerBackgroundStyle) => {
    setPlayerBgStyleState(style);
    savePrefs({ playerBgStyle: style });
  }, []);

  const setAudioQuality = useCallback((preset: AudioQualityPreset) => {
    setAudioQualityState(preset);
    savePrefs({ audioQuality: preset });
  }, []);

  const setProxyRemoteAudio = useCallback((v: boolean) => {
    setProxyRemoteAudioState(v);
    savePrefs({ proxyRemoteAudio: v });
  }, []);

  const setAutoplay = useCallback((v: boolean) => {
    setAutoplayState(v);
    savePrefs({ autoplay: v });
  }, []);

  const setAppleCovers = useCallback((enabled: boolean) => {
    setAppleCoversState(enabled);
    savePrefs({ appleCovers: enabled });
  }, []);

  const setDiscordAnimatedCovers = useCallback((enabled: boolean) => {
    setDiscordAnimatedCoversState(enabled);
    savePrefs({ discordAnimatedCovers: enabled });
  }, []);

  const setCanvasEnabled = useCallback((v: boolean) => {
    setCanvasEnabledState(v);
    savePrefs({ canvasEnabled: v });
  }, []);

  const setVideoMaxHeight = useCallback((h: number) => {
    setVideoMaxHeightState(h);
    savePrefs({ videoMaxHeight: h });
    setPlaybackVideo((prev) => {
      if (!prev?.variants?.length) return prev;
      if (prev.expiresAtMillis && prev.expiresAtMillis <= Date.now() + 30_000) return prev;
      const match =
        prev.variants.find((v) => v.height === h) ??
        prev.variants.find((v) => (v.height ?? 0) <= h) ??
        prev.variants[prev.variants.length - 1];
      if (!match || match.url === prev.url) return prev;
      return {
        ...prev,
        url: match.url,
        mimeType: match.mimeType ?? prev.mimeType,
        codecs: match.codecs ?? prev.codecs,
        width: match.width ?? prev.width,
        height: match.height ?? prev.height,
        fps: match.fps ?? prev.fps,
        bitrate: match.bitrate ?? prev.bitrate,
        itag: match.itag ?? prev.itag,
        contentLengthBytes: match.contentLengthBytes ?? prev.contentLengthBytes,
      };
    });
  }, []);

  const retryPlaybackVideo = useCallback(() => {
    setPlaybackVideo(null);
    setVideoRetryNonce((n) => n + 1);
  }, []);

  const setPlaybackRate = useCallback((rate: number) => {
    audioEngine.setPlaybackRate(rate);
  }, []);

  const setVideoMode = useCallback((v: boolean) => {
    setVideoModeState(v);
  }, []);

  const canVoteTrack = useCallback(
    (track: Track | null) => {
      if (!track || track.source !== 'plugin') return false;
      return pluginRuntime.supportsSongVotes(track.pluginId);
    },
    // Re-evaluate when plugins / login state changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [plugins, homeFrontends],
  );

  const canStartRadio = useCallback(
    (track: Track | null) => {
      if (!track) return false;
      return pluginRuntime.supportsRecommendations();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [plugins],
  );

  const hasVideoCanvasService = useMemo(
    () =>
      pluginRuntime.hasService('artwork.video-canvas/v1', currentTrack?.pluginId) ||
      pluginRuntime.hasService('artwork.canvas/v1', currentTrack?.pluginId),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [plugins, currentTrack?.pluginId],
  );

  const hasVideoService = useMemo(
    () => pluginRuntime.hasService('playback.video/v1', currentTrack?.pluginId),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [plugins, currentTrack?.pluginId],
  );

  // Fullscreen Canvas is loaded directly in NowPlayingOverlay via IndiaChrome's canvas-relay worker (0 Worker quota cost).
  // Keep videoCanvas null on track change so background browsing/listening never burns Cloudflare Worker requests.
  useEffect(() => {
    setVideoCanvas(null);
  }, [currentTrack?.id, canvasEnabled]);

  // Resolve plugin Music Video (playback.video/v1) when user enables Video mode or switches track/resolution
  const playbackVideoTrackIdRef = useRef<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (!videoMode || !currentTrack || !hasVideoService) {
      playbackVideoTrackIdRef.current = null;
      setPlaybackVideo(null);
      setPlaybackVideoLoading(false);
      return;
    }
    const sameTrack = playbackVideoTrackIdRef.current === currentTrack.id;
    // If we already resolved variants for this exact track & non-expired URL matching the requested height, skip extra network call
    if (
      sameTrack &&
      videoRetryNonce === 0 &&
      playbackVideo?.variants?.length &&
      (!playbackVideo.expiresAtMillis || playbackVideo.expiresAtMillis > Date.now() + 30_000) &&
      playbackVideo.height &&
      playbackVideo.height <= videoMaxHeight &&
      (playbackVideo.height === videoMaxHeight ||
        !playbackVideo.availableHeights?.some((h) => h <= videoMaxHeight && h > playbackVideo.height!))
    ) {
      return;
    }
    if (!sameTrack) {
      setPlaybackVideo(null);
    }
    setPlaybackVideoLoading(true);
    void (async () => {
      try {
        const res = await pluginRuntime.resolvePlaybackVideo(currentTrack, videoMaxHeight);
        if (!cancelled) {
          playbackVideoTrackIdRef.current = currentTrack.id;
          setPlaybackVideo(res);
          if (!res) showToast('No video stream available for this track');
        }
      } finally {
        if (!cancelled) setPlaybackVideoLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoMode, currentTrack?.id, videoMaxHeight, videoRetryNonce, hasVideoService, showToast]);

  useEffect(() => {
    void applyTheme(theme, currentTrack?.artworkUrl);
  }, [theme, currentTrack?.artworkUrl]);

  useEffect(() => {
    document.documentElement.dataset.pureBlack = pureBlack ? 'true' : 'false';
  }, [pureBlack]);

  useEffect(() => {
    audioEngine.setEqEnabled(eqEnabled);
    audioEngine.setEqGains(eqGains);
  }, [eqEnabled, eqGains]);

  const setEqEnabled = useCallback((enabled: boolean) => {
    setEqEnabledState(enabled);
    savePrefs({ eqEnabled: enabled });
  }, []);

  const applyEqPreset = useCallback((presetId: string) => {
    const found = EQ_PRESETS.find((p) => p.id === presetId);
    if (!found) return;
    setEqPresetId(found.id);
    setEqGains(found.gains.slice());
    savePrefs({ eqPresetId: found.id, eqGains: found.gains.slice() });
  }, []);

  const setEqBandGain = useCallback((bandIndex: number, db: number) => {
    setEqPresetId('custom');
    setEqGains((prev) => {
      const next = prev.slice();
      next[bandIndex] = db;
      savePrefs({ eqPresetId: 'custom', eqGains: next });
      return next;
    });
  }, []);

  useEffect(() => {
    audioEngine.setAutomixEnabled(automixEnabled);
    audioEngine.setAutomixStyle(automixStyle);
    if (!automixEnabled) {
      setActiveTransitionPlan(null);
      audioEngine.setNextTransitionPlan(null);
    }
  }, [automixEnabled, automixStyle]);

  const setAutomixEnabled = useCallback((enabled: boolean) => {
    setAutomixEnabledState(enabled);
    savePrefs({ automixEnabled: enabled });
  }, []);

  const setAutomixStyle = useCallback((style: AutomixStyle) => {
    setAutomixStyleState(style);
    savePrefs({ automixStyle: style });
  }, []);

  const analyzeTrackForAutomix = useCallback(async (track: Track): Promise<TrackMixAnalysis | null> => {
    const existing = getCachedMixAnalysis(track.id);
    if (existing) {
      setTrackMixAnalyses((prev) => (prev[track.id] ? prev : { ...prev, [track.id]: existing }));
      return existing;
    }
    if (analyzingTrackIdsRef.current.has(track.id)) return null;
    analyzingTrackIdsRef.current.add(track.id);
    try {
      let blob: Blob | undefined = await storageDb.getAudioBlob(track.id);
      if (!blob) {
        const cached = await storageDb.getCachedAudio(track.id);
        blob = cached?.blob;
      }
      if (blob) {
        const buf = await blob.arrayBuffer();
        const analysis = await analyzeAudioBlobForAutomix(
          track.id,
          buf,
          track.durationMs > 0 ? track.durationMs / 1000 : undefined,
        );
        if (!analysis) return null;
        setTrackMixAnalyses((prev) => ({ ...prev, [track.id]: analysis }));
        return analysis;
      }
      // Fallback for live streams on first play: bounded 1.5 MiB Range-slice analysis
      // Skip on constrained/slow networks when quality is AUTO to preserve bandwidth and avoid stalls
      if (qualityRef.current === 'AUTO' && isSlowOrConstrainedNetwork()) return null;
      const streamInfo =
        resolvedStreamUrlsRef.current.get(track.id) ??
        (track.streamUrl ? { url: track.streamUrl, useProxy: proxyRef.current } : undefined);
      if (!streamInfo) return null;
      const analysis = await analyzeStreamUrlForAutomix(track.id, streamInfo.url, {
        useProxy: streamInfo.useProxy,
        durationSecHint: track.durationMs > 0 ? track.durationMs / 1000 : undefined,
      });
      if (!analysis) return null;
      setTrackMixAnalyses((prev) => ({ ...prev, [track.id]: analysis }));
      return analysis;
    } catch {
      return null;
    } finally {
      analyzingTrackIdsRef.current.delete(track.id);
    }
  }, []);

  useEffect(() => {
    if (!automixEnabled || !currentTrack) {
      setActiveTransitionPlan(null);
      audioEngine.setNextTransitionPlan(null);
      return;
    }
    const nextItem = queue[queueIndex + 1] ?? null;
    let cancelled = false;
    void (async () => {
      const fromAnalysis = await analyzeTrackForAutomix(currentTrack);
      const toAnalysis = nextItem ? await analyzeTrackForAutomix(nextItem) : null;
      if (cancelled) return;
      if (fromAnalysis && toAnalysis) {
        const plan = computeAutomixTransition(fromAnalysis, toAnalysis, automixStyle);
        setActiveTransitionPlan(plan);
        audioEngine.setNextTransitionPlan(plan);
      } else if (nextItem && currentTrack.durationMs > 15_000) {
        const plan = computeFallbackAutomixTransition(
          currentTrack.id,
          currentTrack.durationMs / 1000,
          nextItem.id,
          nextItem.durationMs > 0 ? nextItem.durationMs / 1000 : 180,
          automixStyle,
        );
        setActiveTransitionPlan(plan);
        audioEngine.setNextTransitionPlan(plan);
      } else {
        setActiveTransitionPlan(null);
        audioEngine.setNextTransitionPlan(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [automixEnabled, automixStyle, currentTrack, queue, queueIndex, resolvedStreamVersion, analyzeTrackForAutomix]);

  const sortQueueHarmonically = useCallback(() => {
    const q = queueRef.current;
    const idx = queueIndexRef.current;
    if (q.length <= 2 || idx < 0) return;
    const sorted = sortTracksHarmonically(q, trackMixAnalyses, idx);
    setQueue(sorted);
    showToast('Queue sorted harmonically by Camelot key & BPM');
  }, [trackMixAnalyses, showToast]);

  // Write-through IndexedDB stream cache: after 5s of uninterrupted playback on a non-constrained
  // network, cache the active remote audio blob (<=32 MiB) so replays & signal drops start in 0 ms.
  useEffect(() => {
    if (!currentTrack || startedTrackId !== currentTrack.id || !engineState.isPlaying) return;
    if (currentTrack.source !== 'plugin' || currentTrack.transport === 'HLS') return;
    if (isSlowOrConstrainedNetwork()) return;
    if (currentTrack.format?.fileSizeBytes && currentTrack.format.fileSizeBytes > 32 * 1024 * 1024) return;

    const trackId = currentTrack.id;
    const abortCtrl = new AbortController();
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const existing = await storageDb.getCachedAudio(trackId).catch(() => undefined);
          if (existing?.blob && existing.blob.size > 0) return;
          const info = resolvedStreamUrlsRef.current.get(trackId);
          if (!info || !/^https?:\/\//i.test(info.url) || /\.m3u8(\?|$)/i.test(info.url)) return;
          const isKnownProxy = info.useProxy && hostNeedsProxy(info.url);
          const effectiveUrl = isKnownProxy ? buildProxyUrl(info.url) : info.url;
          const timeoutSig = AbortSignal.timeout(25_000);
          const signal = AbortSignal.any ? AbortSignal.any([abortCtrl.signal, timeoutSig]) : abortCtrl.signal;
          let res: Response;
          try {
            res = await fetch(effectiveUrl, { mode: 'cors', signal });
          } catch (directErr) {
            if (info.useProxy && !isKnownProxy && markHostNeedsProxy(info.url)) {
              res = await fetch(buildProxyUrl(info.url), { mode: 'cors', signal });
            } else {
              throw directErr;
            }
          }
          if (!res.ok || abortCtrl.signal.aborted) return;
          const cl = Number(res.headers.get('content-length') || 0);
          if (cl > 32 * 1024 * 1024) return;
          const blob = await res.blob();
          if (abortCtrl.signal.aborted || blob.size === 0 || blob.size > 32 * 1024 * 1024) return;
          const fmtToSave = resolvedFormatsRef.current.get(trackId) ?? currentTrack.format;
          await storageDb.saveCachedAudio(
            trackId,
            blob,
            blob.type || res.headers.get('content-type') || 'audio/mpeg',
            fmtToSave,
          );
        } catch {
          // Non-fatal background optimization; ignore network/CORS/abort failures.
        }
      })();
    }, 5_000);

    return () => {
      window.clearTimeout(timer);
      abortCtrl.abort();
    };
  }, [currentTrack?.id, startedTrackId, engineState.isPlaying, currentTrack?.source, currentTrack?.transport, currentTrack?.format?.fileSizeBytes]);

  // Background standby-deck preload: resolves the NEXT track directly with the preferred/FLAC source
  // and caches its AudioFormatInfo so Automix/crossfade/gapless transitions transfer source & badge cleanly.
  useEffect(() => {
    if (!currentTrack || !engineState.isPlaying) return;
    const nextItem = queue[queueIndex + 1] ?? null;
    if (!nextItem) {
      preloadedNextFormatRef.current = null;
      audioEngine.clearPreload();
      return;
    }
    if (preloadedNextFormatRef.current?.trackId === nextItem.id) return;

    let cancelled = false;
    void (async () => {
      try {
        // 1. Local library blob
        const localBlob = await storageDb.getAudioBlob(nextItem.id).catch(() => undefined);
        if (cancelled) return;
        if (localBlob && localBlob.size > 0) {
          const blobUrl = URL.createObjectURL(localBlob);
          const ok = await audioEngine.preloadNext(nextItem.id, blobUrl, {
            isBlobUrl: true,
            useProxyForRemote: false,
          });
          if (ok && !cancelled) {
            preloadedNextFormatRef.current = { trackId: nextItem.id, format: nextItem.format };
          } else {
            URL.revokeObjectURL(blobUrl);
          }
          return;
        }

        // 2. Cached stream blob (0 Worker requests)
        const cached = await storageDb.getCachedAudio(nextItem.id).catch(() => undefined);
        if (cancelled) return;
        if (cached?.blob && cached.blob.size > 0) {
          const blobUrl = URL.createObjectURL(cached.blob);
          const ok = await audioEngine.preloadNext(nextItem.id, blobUrl, {
            isBlobUrl: true,
            useProxyForRemote: false,
          });
          if (ok && !cancelled) {
            preloadedNextFormatRef.current = { trackId: nextItem.id, format: nextItem.format };
          } else {
            URL.revokeObjectURL(blobUrl);
          }
          return;
        }

        // 3. Direct streamUrl
        if (nextItem.streamUrl) {
          const ok = await audioEngine.preloadNext(nextItem.id, nextItem.streamUrl, {
            isHls: nextItem.transport === 'HLS',
            useProxyForRemote: proxyRef.current,
          });
          if (ok && !cancelled) {
            preloadedNextFormatRef.current = { trackId: nextItem.id, format: nextItem.format };
          }
          return;
        }

        // 4. Resolve preferred/lossless source directly in background for the upcoming track
        const resolved = await pluginRuntime.resolveAudioStream(nextItem, getEffectiveQuality(qualityRef.current));
        if (cancelled || !resolved.stream?.locator) return;
        const stream = resolved.stream;
        const exactCodec = detectExactCodec(stream.codec, stream.mimeType, stream.locator);
        const durationSec =
          (stream.durationSeconds && stream.durationSeconds > 0 ? stream.durationSeconds : 0) ||
          (nextItem.durationMs && nextItem.durationMs > 0 ? nextItem.durationMs / 1000 : 0);
        const computedBitrateKbps =
          stream.contentLength && stream.contentLength > 0 && durationSec > 0
            ? Math.round((stream.contentLength * 8) / durationSec / 1000)
            : undefined;
        const bitrateKbps = stream.bitrate
          ? stream.bitrate > 10_000
            ? Math.round(stream.bitrate / 1000)
            : Math.round(stream.bitrate)
          : computedBitrateKbps;
        const bitDepthVal =
          stream.bitDepth ?? (stream.attributes?.bitDepth ? Number(stream.attributes.bitDepth) || undefined : undefined);
        const sourcePluginName = resolved.pluginId
          ? pluginRuntime.getInstalled().find((p) => p.id === resolved.pluginId)?.manifest.name || resolved.pluginId
          : undefined;
        const baseFmt = {
          container: stream.mimeType?.split('/')[1]?.split(';')[0]?.toUpperCase() || exactCodec,
          codec: exactCodec,
          sampleRateHz: stream.sampleRate || undefined,
          bitDepth: bitDepthVal,
          bitrateKbps,
          lossless: /^(FLAC|ALAC|PCM)$/i.test(exactCodec) || stream.attributes?.lossless === 'true',
          hiRes: Boolean((stream.sampleRate && stream.sampleRate > 48000) || (bitDepthVal && bitDepthVal > 16)),
          fileSizeBytes: stream.contentLength || undefined,
          sourceLabel: sourcePluginName,
          sourcePluginId: resolved.pluginId,
        };
        const format: AudioFormatInfo = { ...baseFmt, badgeLabel: formatBadgeLabel(baseFmt) };
        const bypassProxy = shouldBypassProxy(stream.locator, stream.attributes);
        const ok = await audioEngine.preloadNext(nextItem.id, stream.locator, {
          isHls: stream.transport === 'HLS',
          useProxyForRemote: !bypassProxy && proxyRef.current,
        });
        if (ok && !cancelled) {
          preloadedNextFormatRef.current = { trackId: nextItem.id, format };
          rememberResolvedStreamUrl(nextItem.id, stream.locator, !bypassProxy && proxyRef.current);
        }
      } catch {
        // Non-fatal: normal playTrack fallback will resolve when advancing
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [currentTrack?.id, engineState.isPlaying, queue, queueIndex]);

  const loadHomeForSelection = useCallback(async (selection: string, continuation: string | null = null) => {
    if (selection === 'offline') {
      setHomeShelves([]);
      setHomeContinuation(null);
      setHomeError(null);
      setHomeLoading(false);
      return;
    }
    setHomeLoading(true);
    setHomeError(null);
    try {
      const page = await pluginRuntime.fetchHomeForPlugin(selection, continuation);
      setHomeShelves((prev) => (continuation ? [...prev, ...page.shelves] : page.shelves));
      setHomeContinuation(page.continuation);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setHomeError(msg);
      if (!continuation) setHomeShelves([]);
    } finally {
      setHomeLoading(false);
    }
  }, []);

  const loadLibraryForSelection = useCallback(
    async (selection: string, continuation: string | null = null, likedSongsOnly = false) => {
      if (selection === 'offline' || !pluginRuntime.hasPluginLibrary(selection)) {
        setPluginLibraryItems([]);
        setPluginLibraryContinuation(null);
        setPluginLibraryError(null);
        setPluginLibraryLoading(false);
        return;
      }
      setPluginLibraryLoading(true);
      setPluginLibraryError(null);
      try {
        const page = await pluginRuntime.fetchLibraryForPlugin(selection, { continuation, likedSongsOnly });
        if (homeSelectionRef.current !== selection) return;
        setPluginLibraryItems((prev) => (continuation ? [...prev, ...page.items] : page.items));
        setPluginLibraryContinuation(page.continuation);
      } catch (err) {
        if (homeSelectionRef.current !== selection) return;
        setPluginLibraryError(err instanceof Error ? err.message : String(err));
        if (!continuation) setPluginLibraryItems([]);
      } finally {
        setPluginLibraryLoading(false);
      }
    },
    [],
  );

  const selectHomeFrontend = useCallback(
    async (selection: string) => {
      setHomeSelectionState(selection);
      homeSelectionRef.current = selection;
      savePrefs({ homeSelection: selection });
      await Promise.all([
        loadHomeForSelection(selection, null),
        loadLibraryForSelection(selection, null, false),
      ]);
    },
    [loadHomeForSelection, loadLibraryForSelection],
  );

  const refreshHomeShelves = useCallback(async () => {
    const sel = homeSelectionRef.current;
    if (sel === 'offline') {
      setHomeShelves([]);
      setHomeContinuation(null);
      setHomeError(null);
      return;
    }
    await loadHomeForSelection(sel, null);
  }, [loadHomeForSelection]);

  const loadMoreHomeShelves = useCallback(async () => {
    const sel = homeSelectionRef.current;
    if (sel === 'offline' || !homeContinuation || homeLoading) return;
    await loadHomeForSelection(sel, homeContinuation);
  }, [homeContinuation, homeLoading, loadHomeForSelection]);

  const refreshPluginLibrary = useCallback(
    async (likedSongsOnly = false) => {
      await loadLibraryForSelection(homeSelectionRef.current, null, likedSongsOnly);
    },
    [loadLibraryForSelection],
  );

  const loadMorePluginLibrary = useCallback(
    async (likedSongsOnly = false) => {
      if (!pluginLibraryContinuation || pluginLibraryLoading) return;
      await loadLibraryForSelection(homeSelectionRef.current, pluginLibraryContinuation, likedSongsOnly);
    },
    [loadLibraryForSelection, pluginLibraryContinuation, pluginLibraryLoading],
  );

  const loadLyricsForTrack = useCallback(async (track: Track | null, forceOnline = false) => {
    const reqId = ++lyricsReqIdRef.current;
    if (!track) {
      setLyrics(null);
      setLyricsCandidates([]);
      return;
    }
    setLyricsLoading(true);
    setLyricsCandidates([]);
    try {
      if (!forceOnline) {
        const cached = await storageDb.getLyrics(track.id);
        if (reqId !== lyricsReqIdRef.current) return;
        if (cached && cached.lines.length > 0) {
          setLyrics(cached);
          setLyricsCandidates([cached]);
          return;
        }
        if (track.embeddedLyrics) {
          const parsed = parseLyrics(track.embeddedLyrics, track.source === 'demo' ? 'MetroFuse MLX' : 'Embedded Tag');
          if (parsed.lines.length > 0) {
            setLyrics(parsed);
            setLyricsCandidates([parsed]);
            return;
          }
        }
        // Live Apple Music / Bini word-synced lyrics are fetched directly by @uimaxbai/am-lyrics (0 Worker requests).
        setLyrics(null);
        return;
      }

      const [pluginDoc] = await Promise.all([
        pluginRuntime.resolvePluginLyrics(track).catch(() => null),
      ]);
      const { best, candidates } = await fetchAllMetroFuseLyrics(track, pluginDoc);
      if (reqId !== lyricsReqIdRef.current) return;

      setLyricsCandidates(candidates);

      if (best && best.lines.length > 0) {
        setLyrics(best);
        await storageDb.saveLyrics(track.id, best);
        return;
      }

      setLyrics(null);
    } finally {
      if (reqId === lyricsReqIdRef.current) {
        setLyricsLoading(false);
      }
    }
  }, []);

  const selectLyricsSource = useCallback(
    async (doc: LyricsDocument) => {
      setLyrics(doc);
      if (currentTrack) {
        await storageDb.saveLyrics(currentTrack.id, doc);
      }
    },
    [currentTrack],
  );

  const startTrackPlayback = useCallback(
    async (track: Track) => {
      const myGen = ++playbackGenRef.current;
      setStartedTrackId(null);
      if (upgradeTimerRef.current) {
        window.clearTimeout(upgradeTimerRef.current);
        upgradeTimerRef.current = null;
      }
      pluginRuntime.emitEvent('track_changed', {
        id: track.id,
        title: track.title,
        artist: track.artist,
        album: track.album,
      });
      setHistory((prev) => [{ track, playedAt: Date.now() }, ...prev].slice(0, 150));
      void loadLyricsForTrack(track, false);
      // Generically enrich track metadata via plugin metadataSources if any fields are missing
      if (track.source === 'plugin' && (!track.artist || track.artist === 'Unknown Artist' || !track.durationMs)) {
        void pluginRuntime.resolvePluginMetadata(track).then((patch) => {
          if (!patch) return;
          setQueue((prev) => prev.map((t) => (t.id === track.id ? { ...t, ...patch } : t)));
        });
      }

      if (track.source !== 'plugin') {
        const updated: Track = {
          ...track,
          playCount: (track.playCount ?? 0) + 1,
          lastPlayedAt: Date.now(),
        };
        setTracks((prev) => prev.map((t) => (t.id === track.id ? updated : t)));
        void storageDb.saveTrack(updated);
      }

      if (track.source === 'local' || track.source === 'demo') {
        const blob = await storageDb.getAudioBlob(track.id);
        if (myGen !== playbackGenRef.current) return;
        if (!blob) {
          showToast(`Audio file missing from storage for "${track.title}"`);
          return;
        }
        const blobUrl = URL.createObjectURL(blob);
        setStartedTrackId(track.id);
        await audioEngine.loadAndPlay(blobUrl, { isBlobUrl: true, durationHintMs: track.durationMs });
        return;
      }

      // Check local IndexedDB stream cache first (0ms start, 0 Cloudflare Worker requests!)
      const cachedAudio = await storageDb.getCachedAudio(track.id).catch(() => undefined);
      if (myGen !== playbackGenRef.current) return;
      if (cachedAudio?.blob && cachedAudio.blob.size > 0) {
        const restoredFmt =
          cachedAudio.format ?? resolvedFormatsRef.current.get(track.id) ?? track.format;
        if (restoredFmt) {
          rememberTrackFormat(track.id, restoredFmt);
        } else {
          // Backfill badge for older cache entries saved before format persistence existed.
          void inspectAudioFile(new File([cachedAudio.blob], track.title || 'audio', { type: cachedAudio.mimeType || cachedAudio.blob.type }))
            .then((parsed) => {
              if (!parsed?.format || myGen !== playbackGenRef.current) return;
              rememberTrackFormat(track.id, parsed.format);
              void storageDb.updateCachedAudioFormat(track.id, parsed.format).catch(() => {});
            })
            .catch(() => {});
        }
        const blobUrl = URL.createObjectURL(cachedAudio.blob);
        setStartedTrackId(track.id);
        const ok = await audioEngine.loadAndPlay(blobUrl, {
          isBlobUrl: true,
          durationHintMs: track.durationMs,
        });
        if (ok) return;
        URL.revokeObjectURL(blobUrl);
      }

      if (track.streamUrl) {
        const played = await audioEngine.loadAndPlay(track.streamUrl, {
          isHls: track.transport === 'HLS',
          durationHintMs: track.durationMs,
          useProxyForRemote: proxyRef.current,
        });
        if (played && myGen === playbackGenRef.current) setStartedTrackId(track.id);
        return;
      }

      const toAudioFormat = (
        stream: NonNullable<Awaited<ReturnType<typeof pluginRuntime.resolveAudioStream>>['stream']>,
        resolvedPluginId?: string,
      ): AudioFormatInfo => {
        const exactCodec = detectExactCodec(stream.codec, stream.mimeType, stream.locator);
        const durationSec =
          (stream.durationSeconds && stream.durationSeconds > 0 ? stream.durationSeconds : 0) ||
          (track.durationMs && track.durationMs > 0 ? track.durationMs / 1000 : 0);
        const computedBitrateKbps =
          stream.contentLength && stream.contentLength > 0 && durationSec > 0
            ? Math.round((stream.contentLength * 8) / durationSec / 1000)
            : undefined;
        const bitrateKbps = stream.bitrate
          ? stream.bitrate > 10_000
            ? Math.round(stream.bitrate / 1000)
            : Math.round(stream.bitrate)
          : computedBitrateKbps;
        const bitDepthVal =
          stream.bitDepth ?? (stream.attributes?.bitDepth ? Number(stream.attributes.bitDepth) || undefined : undefined);
        const sourcePluginName = resolvedPluginId
          ? pluginRuntime.getInstalled().find((p) => p.id === resolvedPluginId)?.manifest.name || resolvedPluginId
          : undefined;
        const baseFmt = {
          container: stream.mimeType?.split('/')[1]?.split(';')[0]?.toUpperCase() || exactCodec,
          codec: exactCodec,
          sampleRateHz: stream.sampleRate || undefined,
          bitDepth: bitDepthVal,
          bitrateKbps,
          lossless: /^(FLAC|ALAC|PCM)$/i.test(exactCodec) || stream.attributes?.lossless === 'true',
          hiRes: Boolean((stream.sampleRate && stream.sampleRate > 48000) || (bitDepthVal && bitDepthVal > 16)),
          fileSizeBytes: stream.contentLength || undefined,
          sourceLabel: sourcePluginName,
          sourcePluginId: resolvedPluginId,
        };
        return { ...baseFmt, badgeLabel: formatBadgeLabel(baseFmt) };
      };

      const probeFlacStreamInfo = (
        url: string,
        currentFormat: AudioFormatInfo,
        durationHintMs: number | undefined,
        bypassProxy: boolean,
      ) => {
        if (currentFormat.codec !== 'FLAC') return;
        if (currentFormat.sampleRateHz && currentFormat.bitDepth && currentFormat.bitrateKbps) return;
        const canProxy = /^https?:\/\//i.test(url) && !bypassProxy && proxyRef.current;
        const useKnownProxy = canProxy && hostNeedsProxy(url);
        const effectiveUrl = useKnownProxy ? buildProxyUrl(url) : url;
        void (async () => {
          try {
            let res: Response;
            try {
              res = await fetch(effectiveUrl, {
                headers: { Range: 'bytes=0-63' },
                mode: 'cors',
                signal: AbortSignal.timeout(6000),
              });
            } catch (directErr) {
              if (canProxy && !useKnownProxy && markHostNeedsProxy(url)) {
                res = await fetch(buildProxyUrl(url), {
                  headers: { Range: 'bytes=0-63' },
                  mode: 'cors',
                  signal: AbortSignal.timeout(6000),
                });
              } else {
                throw directErr;
              }
            }
            if (!res.ok || myGen !== playbackGenRef.current) return;
            const buf = new Uint8Array(await res.arrayBuffer());
            if (buf.byteLength < 26) return;
            // Magic "fLaC"
            if (buf[0] !== 0x66 || buf[1] !== 0x4c || buf[2] !== 0x61 || buf[3] !== 0x43) return;
            const b10 = buf[18];
            const b11 = buf[19];
            const b12 = buf[20];
            const b13 = buf[21];
            const sampleRateHz = (b10 << 12) | (b11 << 4) | (b12 >> 4);
            const bitDepth = (((b12 & 0x01) << 4) | (b13 >> 4)) + 1;
            const totalSamples =
              (b13 & 0x0f) * 2 ** 32 +
              ((buf[22] << 24) >>> 0) +
              (buf[23] << 16) +
              (buf[24] << 8) +
              buf[25];
            const durSec =
              sampleRateHz > 0 && totalSamples > 0
                ? totalSamples / sampleRateHz
                : durationHintMs && durationHintMs > 0
                  ? durationHintMs / 1000
                  : 0;
            const cr = res.headers.get('content-range') || '';
            const totalBytes = Number(/\/(\d+)$/.exec(cr)?.[1] || currentFormat.fileSizeBytes || 0);
            const bitrateKbps =
              totalBytes > 0 && durSec > 0
                ? Math.round((totalBytes * 8) / durSec / 1000)
                : currentFormat.bitrateKbps;
            const nextFmt: AudioFormatInfo = {
              ...currentFormat,
              sampleRateHz: sampleRateHz > 0 ? sampleRateHz : currentFormat.sampleRateHz,
              bitDepth: bitDepth >= 8 && bitDepth <= 32 ? bitDepth : currentFormat.bitDepth,
              bitrateKbps,
              fileSizeBytes: totalBytes > 0 ? totalBytes : currentFormat.fileSizeBytes,
              hiRes: Boolean((sampleRateHz > 48000) || (bitDepth >= 24)),
            };
            nextFmt.badgeLabel = formatBadgeLabel(nextFmt);
            if (myGen !== playbackGenRef.current) return;
            rememberTrackFormat(track.id, nextFmt);
            void storageDb.updateCachedAudioFormat(track.id, nextFmt).catch(() => {});
          } catch {
            // Non-blocking enrichment; leave existing badge untouched on error.
          }
        })();
      };

      // Sequential fast-start plan: start on the fastest non-lossless source immediately, then silently upgrade
      // to the #1 higher-quality/lossless source once playback is running (zero parallel resolve racing!).
      const effectiveQuality = getEffectiveQuality(qualityRef.current);
      const skipUpgradeForNetwork = qualityRef.current === 'AUTO' && isSlowOrConstrainedNetwork();
      const fastPlan = pluginRuntime.getFastStartPlan(track, effectiveQuality);
      const failedPlugins: string[] = [];
      let played = false;
      let playedPluginId: string | undefined;
      let lastError: { code?: string; message?: string } | undefined;

      const maxAttempts = Math.max(4, (fastPlan?.orderedPluginIds.length ?? 3) + 1);
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        if (myGen !== playbackGenRef.current) return;
        const remainingFast = fastPlan ? fastPlan.fastPluginIds.filter((id) => !failedPlugins.includes(id)) : [];
        const resolved = await pluginRuntime.resolveAudioStream(
          track,
          effectiveQuality,
          failedPlugins,
          remainingFast.length > 0 ? remainingFast : undefined,
        );
        if (myGen !== playbackGenRef.current) return;
        if (!resolved.stream?.locator) {
          if (remainingFast.length > 0) {
            failedPlugins.push(...remainingFast);
            continue;
          }
          lastError = resolved.error;
          break;
        }
        const stream = resolved.stream;
        const resolvedFormat = buildStreamFormat(track, stream, resolved.pluginId);
        const resolvedDurationMs = stream.durationSeconds ? Math.round(stream.durationSeconds * 1000) : track.durationMs;
        rememberTrackFormat(track.id, resolvedFormat, resolvedDurationMs);

        const isHls = stream.transport === 'HLS' || /\.m3u8(\?|$)/i.test(stream.locator);
        const bypassProxy = shouldBypassProxy(stream.locator, stream.attributes);
        const ok = await audioEngine.loadAndPlay(stream.locator, {
          isHls,
          durationHintMs: resolvedDurationMs,
          useProxyForRemote: bypassProxy ? false : proxyRef.current,
        });
        if (myGen !== playbackGenRef.current) return;
        if (ok) {
          played = true;
          setStartedTrackId(track.id);
          playedPluginId = resolved.pluginId;
          if (!isHls) {
            rememberResolvedStreamUrl(track.id, stream.locator, bypassProxy ? false : proxyRef.current);
          }
          probeFlacStreamInfo(stream.locator, resolvedFormat, resolvedDurationMs, bypassProxy);
          break;
        }
        if (resolved.pluginId) {
          failedPlugins.push(resolved.pluginId);
          showToast(`${resolvedFormat.badgeLabel || 'Stream'} failed — trying fallback source...`);
        } else {
          break;
        }
      }

      if (!played && lastError) {
        showToast(lastError.message || `Could not resolve stream (${lastError.code || 'UNAVAILABLE'})`);
        return;
      }

      // Deferred sequential lossless upgrade: start on the fastest non-lossless source, then silently
      // upgrade to an active lossless source whenever playback did not already start lossless
      // (unless on LOW quality or constrained network).
      const startedLossless = Boolean(playedPluginId && fastPlan?.losslessPluginIds.includes(playedPluginId));
      const upgradePluginIds =
        effectiveQuality === 'LOW' || skipUpgradeForNetwork || !fastPlan || !playedPluginId || startedLossless
          ? []
          : fastPlan.losslessPluginIds.filter((id) => !failedPlugins.includes(id));
      if (played && upgradePluginIds.length > 0) {
        upgradeTimerRef.current = window.setTimeout(() => {
          upgradeTimerRef.current = null;
          if (myGen !== playbackGenRef.current) return;
          void (async () => {
            const upgraded = await pluginRuntime.resolveAudioStream(
              track,
              effectiveQuality,
              failedPlugins,
              upgradePluginIds,
            );
            if (myGen !== playbackGenRef.current || !upgraded.stream?.locator) return;
            const upStream = upgraded.stream;
            const upFormat = toAudioFormat(upStream, upgraded.pluginId);
            const upDurationMs = upStream.durationSeconds ? Math.round(upStream.durationSeconds * 1000) : track.durationMs;
            const upHls = upStream.transport === 'HLS' || /\.m3u8(\?|$)/i.test(upStream.locator);
            const upBypass = shouldBypassProxy(upStream.locator, upStream.attributes);
            const swapped = await audioEngine.seamlessSwap(upStream.locator, {
              isHls: upHls,
              durationHintMs: upDurationMs,
              useProxyForRemote: upBypass ? false : proxyRef.current,
            });
            if (!swapped || myGen !== playbackGenRef.current) return;
            rememberTrackFormat(track.id, upFormat, upDurationMs);
            void storageDb.updateCachedAudioFormat(track.id, upFormat).catch(() => {});
            probeFlacStreamInfo(upStream.locator, upFormat, upDurationMs, upBypass);
            showToast(`Upgraded to ${upFormat.badgeLabel || 'FLAC'}`);
          })();
        }, 900);
      }
    },
    [loadLyricsForTrack, showToast],
  );

  const playQueue = useCallback(
    async (newTracks: Track[], startIndex = 0) => {
      if (newTracks.length === 0) return;
      const idx = Math.max(0, Math.min(startIndex, newTracks.length - 1));
      if (newTracks !== queueRef.current) {
        radioRequestRef.current = null;
        autoplaySeedRef.current = null;
        setRadioLoading(false);
        setRadioSeedTrack(null);
        setRadioContinuation(null);
      }
      const hydratedTracks = newTracks.map((t) => {
        if (t.format) return t;
        const known = resolvedFormatsRef.current.get(t.id);
        return known ? { ...t, format: known } : t;
      });
      setQueue(hydratedTracks);
      setQueueIndex(idx);
      pluginRuntime.emitEvent('queue_changed', { length: hydratedTracks.length, index: idx });
      await startTrackPlayback(hydratedTracks[idx]);
    },
    [startTrackPlayback],
  );

  const playTrack = useCallback(
    async (track: Track, newQueue?: Track[]) => {
      if (newQueue && newQueue.length > 0) {
        const idx = Math.max(0, newQueue.findIndex((t) => t.id === track.id));
        await playQueue(newQueue, idx);
        return;
      }
      const existingIdx = queueRef.current.findIndex((t) => t.id === track.id);
      if (existingIdx >= 0) {
        setQueueIndex(existingIdx);
        await startTrackPlayback(queueRef.current[existingIdx]);
      } else {
        await playQueue([track], 0);
      }
    },
    [playQueue, startTrackPlayback],
  );

  const addToQueue = useCallback(
    (incoming: Track[]) => {
      if (incoming.length === 0) return;
      setQueue((prev) => [...prev, ...incoming]);
      showToast(`Added ${incoming.length === 1 ? `"${incoming[0].title}"` : `${incoming.length} songs`} to queue`);
    },
    [showToast],
  );

  const removeFromQueue = useCallback((index: number) => {
    setQueue((prev) => prev.filter((_, i) => i !== index));
    setQueueIndex((prev) => {
      if (index < prev) return prev - 1;
      if (index === prev) return Math.min(prev, queueRef.current.length - 2);
      return prev;
    });
  }, []);

  const clearQueue = useCallback(() => {
    playbackGenRef.current++;
    setStartedTrackId(null);
    radioRequestRef.current = null;
    autoplaySeedRef.current = null;
    setRadioLoading(false);
    setRadioSeedTrack(null);
    setRadioContinuation(null);
    audioEngine.stop();
    setQueue([]);
    setQueueIndex(-1);
    setLyrics(null);
  }, []);

  const requestRadio = useCallback(async (seed: Track, continuation: RecommendationCursor | null, limit: number) => {
    if (radioRequestRef.current) return null;
    const request = Symbol();
    radioRequestRef.current = request;
    setRadioLoading(true);
    try {
      const page = await pluginRuntime.fetchRecommendations(seed, { continuation, limit });
      return radioRequestRef.current === request ? page : null;
    } finally {
      if (radioRequestRef.current === request) {
        radioRequestRef.current = null;
        setRadioLoading(false);
      }
    }
  }, []);

  const startRadio = useCallback(async (seed: Track) => {
    autoplaySeedRef.current = { trackId: seed.id };
    const page = await requestRadio(seed, null, 25);
    if (!page) return;
    if (page.tracks.length === 0) {
      showToast('No similar tracks found');
      return;
    }
    const idx = queueIndexRef.current;
    const current = queueRef.current[idx];
    if (current?.id === seed.id) {
      setQueue([...queueRef.current.slice(0, idx + 1), ...page.tracks]);
      showToast(`Queued ${page.tracks.length} radio tracks`);
    } else {
      void playQueue([seed, ...page.tracks], 0);
    }
    setRadioSeedTrack(seed);
    setRadioContinuation(page.continuation);
  }, [playQueue, requestRadio, showToast]);

  useEffect(() => {
    const seed = queue[0];
    if (!autoplay || !engineState.isPlaying || queue.length !== 1 || seed.id !== startedTrackId ||
        radioRequestRef.current || autoplaySeedRef.current?.trackId === seed.id || !canStartRadio(seed)) return;

    const attempt = { trackId: seed.id };
    autoplaySeedRef.current = attempt;
    const generation = playbackGenRef.current;
    const canFill = () => {
      const latest = queueRef.current;
      return autoplayRef.current && autoplaySeedRef.current === attempt && playbackGenRef.current === generation &&
        latest.length === 1 && latest[0].id === seed.id;
    };
    async function fill(retry = true) {
      const page = await requestRadio(seed, null, 25);
      if (!canFill()) return;
      if (!page?.tracks.length) {
        if (retry) window.setTimeout(() => {
          if (canFill() && audioEngine.getSnapshot().isPlaying && !radioRequestRef.current) void fill(false);
        }, 3000);
        return;
      }
      setQueue((previous) => previous.length === 1 && previous[0].id === seed.id ? [...previous, ...page.tracks] : previous);
      setRadioSeedTrack(seed);
      setRadioContinuation(page.continuation);
    }
    void fill();
  }, [autoplay, canStartRadio, engineState.isPlaying, queue, radioLoading, requestRadio, startedTrackId]);

  const loadMoreRadio = useCallback(async () => {
    const seed = radioSeedRef.current;
    const cursor = radioContRef.current;
    if (!seed || !cursor) return;
    const page = await requestRadio(seed, cursor, 25);
    if (!page) return;
    const fresh = freshRadioTracks(page.tracks, queueRef.current);
    setRadioContinuation(page.continuation);
    setQueue((previous) => [...previous, ...fresh]);
    showToast(fresh.length ? `Added ${fresh.length} similar tracks` : 'No more similar tracks found on this page');
  }, [requestRadio, showToast]);

  const nextTrack = useCallback(async () => {
    const q = queueRef.current;
    const idx = queueIndexRef.current;
    if (q.length === 0) return;
    if (repeatRef.current === 'one' && idx >= 0) {
      audioEngine.seek(0);
      await audioEngine.play();
      return;
    }
    let nextIdx = idx + 1;
    if (shuffleRef.current && q.length > 1) {
      do {
        nextIdx = Math.floor(Math.random() * q.length);
      } while (nextIdx === idx);
    } else if (nextIdx >= q.length) {
      if (repeatRef.current === 'all') {
        nextIdx = 0;
      } else if (autoplayRef.current && idx >= 0 && pluginRuntime.supportsRecommendations()) {
        const playback = playbackGenRef.current;
        const seed = radioContRef.current && radioSeedRef.current ? radioSeedRef.current : q[idx];
        const page = await requestRadio(seed, radioContRef.current, 25);
        if (!page || playbackGenRef.current !== playback) return;
        const latestQueue = queueRef.current;
        const fresh = freshRadioTracks(page.tracks, latestQueue);
        setRadioSeedTrack(seed);
        setRadioContinuation(page.continuation);
        if (fresh.length) setQueue([...latestQueue, ...fresh]);
        const next = latestQueue[idx + 1] ?? fresh[0];
        if (!next) return;
        setQueueIndex(idx + 1);
        await startTrackPlayback(next);
        return;
      } else {
        return;
      }
    }
    setQueueIndex(nextIdx);
    await startTrackPlayback(q[nextIdx]);
  }, [requestRadio, startTrackPlayback]);

  const prevTrack = useCallback(async () => {
    const q = queueRef.current;
    const idx = queueIndexRef.current;
    if (q.length === 0) return;
    if (audioEngine.getSnapshot().currentTimeMs > 3000) {
      audioEngine.seek(0);
      return;
    }
    const prevIdx = idx > 0 ? idx - 1 : repeatRef.current === 'all' ? q.length - 1 : 0;
    setQueueIndex(prevIdx);
    await startTrackPlayback(q[prevIdx]);
  }, [startTrackPlayback]);

  const togglePlay = useCallback(async () => {
    if (audioEngine.getSnapshot().isPlaying) {
      audioEngine.pause();
    } else if (currentTrack) {
      await audioEngine.play();
    } else if (tracksRef.current.length > 0) {
      await playQueue(tracksRef.current, 0);
    }
  }, [currentTrack, playQueue]);

  const seek = useCallback((ms: number) => audioEngine.seek(ms), []);
  const setVolume = useCallback((v: number) => audioEngine.setVolume(v), []);
  const toggleMute = useCallback(() => audioEngine.toggleMute(), []);
  const toggleShuffle = useCallback(() => setShuffle((s) => !s), []);
  const cycleRepeat = useCallback(
    () => setRepeat((r) => (r === 'off' ? 'all' : r === 'all' ? 'one' : 'off')),
    [],
  );

  const importLocalFiles = useCallback(
    async (fileList: FileList | File[]): Promise<number> => {
      const files = Array.from(fileList).filter(
        (f) => f.type.startsWith('audio/') || /\.(flac|mp3|wav|ogg|opus|m4a|aac|webm)$/i.test(f.name),
      );
      if (files.length === 0) return 0;

      const imported: Track[] = [];
      for (const file of files) {
        const meta = await inspectAudioFile(file);
        let durationMs = meta.durationMs;
        if (!durationMs) {
          durationMs = await new Promise<number>((resolve) => {
            const probe = new Audio();
            const url = URL.createObjectURL(file);
            probe.onloadedmetadata = () => {
              const d = Number.isFinite(probe.duration) ? Math.round(probe.duration * 1000) : 0;
              URL.revokeObjectURL(url);
              resolve(d);
            };
            probe.onerror = () => {
              URL.revokeObjectURL(url);
              resolve(0);
            };
            probe.src = url;
          });
        }
        const id = `local:${crypto.randomUUID()}`;
        const track: Track = {
          id,
          title: meta.title,
          artist: meta.artist,
          album: meta.album,
          durationMs,
          artworkUrl: meta.artworkDataUrl,
          embeddedLyrics: meta.embeddedLyrics,
          source: 'local',
          fileName: file.name,
          mimeType: file.type || 'audio/mpeg',
          format: meta.format,
          addedAt: Date.now(),
          playCount: 0,
          liked: false,
        };
        await storageDb.saveTrack(track, file);
        imported.push(track);
      }

      setTracks((prev) => [...imported, ...prev]);
      showToast(`Imported ${imported.length} local ${imported.length === 1 ? 'track' : 'tracks'}`);
      return imported.length;
    },
    [showToast],
  );

  const loadDemoShowcase = useCallback(async () => {
    const generated = generateDemoTracks();
    for (const { track, blob } of generated) {
      await storageDb.saveTrack(track, blob);
    }
    const all = await storageDb.getAllTracks();
    setTracks(all);
    showToast('Loaded 3 studio 24-bit 48 kHz demo tracks');
  }, [showToast]);

  const deleteTrack = useCallback(
    async (trackId: string) => {
      await storageDb.deleteTrack(trackId);
      setTracks((prev) => prev.filter((t) => t.id !== trackId));
      setPlaylists((prev) =>
        prev.map((pl) => {
          if (!pl.trackIds.includes(trackId)) return pl;
          const updated = { ...pl, trackIds: pl.trackIds.filter((id) => id !== trackId), updatedAt: Date.now() };
          void storageDb.savePlaylist(updated);
          return updated;
        }),
      );
      showToast('Removed track from library');
    },
    [showToast],
  );

  const toggleLike = useCallback(
    async (trackId: string) => {
      const target =
        queueRef.current.find((t) => t.id === trackId) ?? tracksRef.current.find((t) => t.id === trackId);
      const nextLiked = !target?.liked;
      setTracks((prev) =>
        prev.map((t) => {
          if (t.id !== trackId) return t;
          const updated = { ...t, liked: nextLiked, disliked: nextLiked ? false : t.disliked };
          void storageDb.saveTrack(updated);
          return updated;
        }),
      );
      setQueue((prev) =>
        prev.map((t) => (t.id === trackId ? { ...t, liked: nextLiked, disliked: nextLiked ? false : t.disliked } : t)),
      );
      if (target?.source === 'plugin' && pluginRuntime.supportsSongVotes(target.pluginId)) {
        const ok = await pluginRuntime.setSongVote(target, nextLiked ? 'LIKE' : 'INDIFFERENT');
        if (ok) showToast(nextLiked ? 'Added to Liked songs' : 'Removed from Liked songs');
        else showToast('Could not sync like with provider');
      }
    },
    [showToast],
  );

  const toggleDislike = useCallback(
    async (trackId: string) => {
      const target =
        queueRef.current.find((t) => t.id === trackId) ?? tracksRef.current.find((t) => t.id === trackId);
      if (!target) return;
      const nextDisliked = !target.disliked;
      setQueue((prev) =>
        prev.map((t) =>
          t.id === trackId ? { ...t, disliked: nextDisliked, liked: nextDisliked ? false : t.liked } : t,
        ),
      );
      if (target.source === 'plugin' && pluginRuntime.supportsSongVotes(target.pluginId)) {
        const ok = await pluginRuntime.setSongVote(target, nextDisliked ? 'DISLIKE' : 'INDIFFERENT');
        if (ok) showToast(nextDisliked ? 'Disliked song' : 'Cleared dislike');
        else showToast('Could not sync vote with provider');
      }
    },
    [showToast],
  );

  const createPlaylist = useCallback(
    async (name: string, description = ''): Promise<Playlist> => {
      const playlist: Playlist = {
        id: `pl:${crypto.randomUUID()}`,
        name: name.trim() || 'Untitled Playlist',
        description: description.trim() || undefined,
        trackIds: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      await storageDb.savePlaylist(playlist);
      setPlaylists((prev) => [playlist, ...prev]);
      showToast(`Created playlist "${playlist.name}"`);
      return playlist;
    },
    [showToast],
  );

  const addTrackToPlaylist = useCallback(
    async (playlistId: string, trackId: string) => {
      setPlaylists((prev) =>
        prev.map((pl) => {
          if (pl.id !== playlistId || pl.trackIds.includes(trackId)) return pl;
          const updated = { ...pl, trackIds: [...pl.trackIds, trackId], updatedAt: Date.now() };
          void storageDb.savePlaylist(updated);
          return updated;
        }),
      );
      showToast('Added track to playlist');
    },
    [showToast],
  );

  const removeTrackFromPlaylist = useCallback(async (playlistId: string, trackId: string) => {
    setPlaylists((prev) =>
      prev.map((pl) => {
        if (pl.id !== playlistId) return pl;
        const updated = { ...pl, trackIds: pl.trackIds.filter((id) => id !== trackId), updatedAt: Date.now() };
        void storageDb.savePlaylist(updated);
        return updated;
      }),
    );
  }, []);

  const deletePlaylist = useCallback(
    async (playlistId: string) => {
      await storageDb.deletePlaylist(playlistId);
      setPlaylists((prev) => prev.filter((p) => p.id !== playlistId));
      showToast('Deleted playlist');
    },
    [showToast],
  );

  const saveCustomLyrics = useCallback(
    async (rawText: string) => {
      if (!currentTrack) return;
      const doc = parseLyrics(rawText, 'Custom Editor');
      setLyrics(doc);
      await storageDb.saveLyrics(currentTrack.id, doc);
      showToast('Saved lyrics');
    },
    [currentTrack, showToast],
  );

  const importLyricsFile = useCallback(
    async (file: File) => {
      if (!currentTrack) {
        showToast('Play a track first to attach lyrics');
        return;
      }
      const text = await file.text();
      const doc = parseLyrics(text, file.name);
      setLyrics(doc);
      await storageDb.saveLyrics(currentTrack.id, doc);
      showToast(`Imported lyrics from ${file.name}`);
    },
    [currentTrack, showToast],
  );

  const refreshLyrics = useCallback(
    async (forceOnline = true) => {
      await loadLyricsForTrack(currentTrack, forceOnline);
    },
    [currentTrack, loadLyricsForTrack],
  );

  const installMfpBuffer = useCallback(
    async (buffer: ArrayBuffer, meta?: { sourceUrl?: string; expectedSha256?: string }) => {
      const record = await pluginRuntime.installFromBuffer(buffer, meta);
      const frontends = pluginRuntime.getHomeFrontends();
      setHomeFrontends(frontends);
      showToast(`Installed ${record.manifest.name} v${record.manifest.version}`);
      if (frontends.some((f) => f.pluginId === record.id)) {
        await selectHomeFrontend(record.id);
      }
      return record;
    },
    [selectHomeFrontend, showToast],
  );

  const togglePluginEnabled = useCallback(
    async (pluginId: string, enabled: boolean) => {
      await pluginRuntime.setEnabled(pluginId, enabled);
      const frontends = pluginRuntime.getHomeFrontends();
      setHomeFrontends(frontends);
      if (!enabled && homeSelectionRef.current === pluginId) {
        await selectHomeFrontend('offline');
      } else if (enabled && homeSelectionRef.current === pluginId) {
        await refreshHomeShelves();
      }
    },
    [refreshHomeShelves, selectHomeFrontend],
  );

  const uninstallPlugin = useCallback(
    async (pluginId: string) => {
      await pluginRuntime.uninstall(pluginId);
      setHomeFrontends(pluginRuntime.getHomeFrontends());
      showToast('Removed plugin');
      if (homeSelectionRef.current === pluginId) {
        await selectHomeFrontend('offline');
      }
    },
    [selectHomeFrontend, showToast],
  );

  useEffect(() => {
    const unsubAudio = audioEngine.subscribe((snap) => setEngineState(snap));
    audioEngine.setOnEnded(() => {
      void nextTrack();
    });
    audioEngine.setStreamRecoverCallback(async (resumeAtSec) => {
      const q = queueRef.current;
      const idx = queueIndexRef.current;
      const track = q[idx];
      if (!track) return false;
      const myGen = playbackGenRef.current;
      const effectiveQuality = getEffectiveQuality(qualityRef.current);
      const exclude: string[] = [];
      for (let attempt = 0; attempt < 3; attempt++) {
        if (myGen !== playbackGenRef.current) return false;
        const resolved = await pluginRuntime.resolveAudioStream(track, effectiveQuality, exclude);
        if (myGen !== playbackGenRef.current) return false;
        if (!resolved.stream?.locator) break;
        const stream = resolved.stream;
        const isHls = stream.transport === 'HLS' || /\.m3u8(\?|$)/i.test(stream.locator);
        const bypassProxy = shouldBypassProxy(stream.locator, stream.attributes);
        const ok = await audioEngine.loadAndPlay(stream.locator, {
          isHls,
          durationHintMs: stream.durationSeconds ? Math.round(stream.durationSeconds * 1000) : track.durationMs,
          useProxyForRemote: bypassProxy ? false : proxyRef.current,
        });
        if (ok) {
          const recoveredFmt = buildStreamFormat(track, stream, resolved.pluginId);
          rememberTrackFormat(track.id, recoveredFmt);
          if (resumeAtSec > 0.5) {
            audioEngine.seek(Math.round(resumeAtSec * 1000));
          }
          showToast('Stream reconnected');
          return true;
        }
        if (resolved.pluginId) exclude.push(resolved.pluginId);
        else break;
      }
      return false;
    });
    audioEngine.setOnCrossfadeAdvance(() => {
      const q = queueRef.current;
      const idx = queueIndexRef.current;
      const nextIdx = idx + 1;
      if (nextIdx >= q.length) return false;
      const nextItem = q[nextIdx];
      const preloadedMeta = preloadedNextFormatRef.current;
      preloadedNextFormatRef.current = null;
      const knownFmt = preloadedMeta?.trackId === nextItem.id && preloadedMeta.format
        ? preloadedMeta.format
        : nextItem.format ?? resolvedFormatsRef.current.get(nextItem.id);
      const promotedItem =
        knownFmt && knownFmt !== nextItem.format
          ? { ...nextItem, format: knownFmt }
          : nextItem;
      if (promotedItem !== nextItem) {
        setQueue((prev) => prev.map((t, i) => (i === nextIdx && t.id === nextItem.id ? promotedItem : t)));
      }
      setQueueIndex(nextIdx);
      setHistory((prev) => [{ track: promotedItem, playedAt: Date.now() }, ...prev].slice(0, 150));
      void loadLyricsForTrack(promotedItem, false);
      return true;
    });

    const unsubPlugins = pluginRuntime.subscribe(() => {
      setPlugins(pluginRuntime.getInstalled());
      setPluginLogs(pluginRuntime.getLogs());
      setHomeFrontends(pluginRuntime.getHomeFrontends());
    });

    pluginRuntime.setPlayerBridge({
      getState: () => ({
        currentTrack: queueRef.current[queueIndexRef.current] ?? null,
        isPlaying: audioEngine.getSnapshot().isPlaying,
        positionMs: audioEngine.getSnapshot().currentTimeMs,
        durationMs: audioEngine.getSnapshot().durationMs,
        queue: queueRef.current,
      }),
      command: async (cmd, value) => {
        if (cmd === 'play') await audioEngine.play();
        else if (cmd === 'pause') audioEngine.pause();
        else if (cmd === 'toggle') await togglePlay();
        else if (cmd === 'next') await nextTrack();
        else if (cmd === 'previous') await prevTrack();
        else if (cmd === 'stop') audioEngine.stop();
        else if (cmd === 'seek' && typeof value === 'number') audioEngine.seek(value);
        else if (cmd === 'volume' && typeof value === 'number') audioEngine.setVolume(value);
      },
      playTracks: async (list, startIndex = 0) => {
        await playQueue(list, startIndex);
      },
      addToQueue: async (list) => {
        addToQueue(list);
      },
      lookupTrack: (id) => tracksRef.current.find((t) => t.id === id || t.providerTrackId === id) ?? null,
    });

    void (async () => {
      const [storedTracks, storedPlaylists] = await Promise.all([
        storageDb.getAllTracks(),
        storageDb.getAllPlaylists(),
      ]);
      setTracks(storedTracks);
      setPlaylists(storedPlaylists);
      const played = storedTracks
        .filter((t) => t.lastPlayedAt)
        .sort((a, b) => (b.lastPlayedAt ?? 0) - (a.lastPlayedAt ?? 0))
        .map((t) => ({ track: t, playedAt: t.lastPlayedAt! }));
      setHistory(played);
      await pluginRuntime.hydrateFromStorage();
      setPlugins(pluginRuntime.getInstalled());
      setPluginLogs(pluginRuntime.getLogs());
      const frontends = pluginRuntime.getHomeFrontends();
      setHomeFrontends(frontends);
      const savedSel = homeSelectionRef.current;
      if (savedSel !== 'offline' && frontends.some((f) => f.pluginId === savedSel)) {
        void loadHomeForSelection(savedSel, null);
        void loadLibraryForSelection(savedSel, null, false);
      } else if (savedSel !== 'offline') {
        setHomeSelectionState('offline');
        homeSelectionRef.current = 'offline';
      }
    })();

    return () => {
      unsubAudio();
      unsubPlugins();
    };
  }, [addToQueue, nextTrack, playQueue, prevTrack, refreshHomeShelves, togglePlay]);

  useEffect(() => {
    audioEngine.updateMediaSession(currentTrack, {
      play: () => void audioEngine.play(),
      pause: () => audioEngine.pause(),
      next: () => void nextTrack(),
      prev: () => void prevTrack(),
      seek: (ms) => audioEngine.seek(ms),
    });
  }, [currentTrack, nextTrack, prevTrack]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'Escape') {
        if (loginPluginId) setLoginPluginId(null);
        else if (settingsOpen) setSettingsOpen(false);
        else if (nowPlayingOpen) setNowPlayingOpen(false);
      } else if (e.code === 'Space') {
        e.preventDefault();
        void togglePlay();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        audioEngine.seek(audioEngine.getSnapshot().currentTimeMs + 5000);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        audioEngine.seek(Math.max(0, audioEngine.getSnapshot().currentTimeMs - 5000));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        audioEngine.setVolume(audioEngine.getSnapshot().volume + 0.08);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        audioEngine.setVolume(audioEngine.getSnapshot().volume - 0.08);
      } else if (e.key.toLowerCase() === 'm') {
        audioEngine.toggleMute();
      } else if (e.key.toLowerCase() === 's') {
        setShuffle((s) => !s);
      } else if (e.key.toLowerCase() === 'r') {
        setRepeat((r) => (r === 'off' ? 'all' : r === 'all' ? 'one' : 'off'));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [loginPluginId, nowPlayingOpen, settingsOpen, togglePlay]);

  const downloadTrack = useCallback(
    async (track: Track) => {
      try {
        showToast(`Preparing download: ${track.title}...`);
        const resolved = await pluginRuntime.resolveAudioStream(track, 'HIGH');
        const stream = resolved.stream;
        if (!stream?.locator) {
          showToast(resolved.error?.message || 'Could not resolve a downloadable stream.');
          return;
        }
        const url = stream.locator;
        const isHls = stream.transport === 'HLS' || /\.m3u8(\?|$)/i.test(url);
        if (isHls) {
          showToast('HLS streams cannot be downloaded directly yet.');
          return;
        }
        const bypassProxy = shouldBypassProxy(url, stream.attributes);
        const canProxy = /^https?:\/\//i.test(url) && !bypassProxy && proxyRef.current;
        const useKnownProxy = canProxy && hostNeedsProxy(url);
        const effectiveUrl = useKnownProxy ? buildProxyUrl(url) : url;

        let res: Response;
        try {
          res = await fetch(effectiveUrl, { mode: 'cors' });
        } catch (err) {
          if (canProxy && !useKnownProxy && markHostNeedsProxy(url)) {
            res = await fetch(buildProxyUrl(url), { mode: 'cors' });
          } else {
            throw err;
          }
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        const rawFmt = (stream.codec || stream.mimeType || url).toLowerCase();
        const ext = rawFmt.includes('flac')
          ? 'flac'
          : rawFmt.includes('opus') || rawFmt.includes('webm')
            ? 'opus'
            : rawFmt.includes('mp3') || rawFmt.includes('mpeg')
              ? 'mp3'
              : 'm4a';
        const safeName = `${track.artist || 'Unknown'} - ${track.title || 'Track'}`
          .replace(/[<>:"/\\|?*]+/g, '_')
          .trim()
          .slice(0, 120);
        const blobUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = `${safeName}.${ext}`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
        showToast(`Downloaded ${safeName}.${ext}`);
      } catch (err) {
        showToast(`Download failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [showToast],
  );

  const value: PlayerContextValue = {
    activeTab,
    setActiveTab,
    drawerTab,
    setDrawerTab,
    nowPlayingOpen,
    nowPlayingOriginRect,
    setNowPlayingOpen,
    openNowPlayingFromRect,
    settingsOpen,
    setSettingsOpen,
    loginPluginId,
    openPluginLogin,
    closePluginLogin,
    collectionView,
    collectionLoading,
    collectionError,
    openCollection,
    closeCollection,
    globalSearchQuery,
    setGlobalSearchQuery,
    tracks,
    playlists,
    history,
    importLocalFiles,
    loadDemoShowcase,
    deleteTrack,
    toggleLike,
    toggleDislike,
    canVoteTrack,
    createPlaylist,
    addTrackToPlaylist,
    removeTrackFromPlaylist,
    deletePlaylist,
    queue,
    queueIndex,
    currentTrack,
    engineState,
    shuffle,
    repeat,
    audioQuality,
    proxyRemoteAudio,
    setAudioQuality,
    setProxyRemoteAudio,
    playTrack,
    playQueue,
    downloadTrack,
    addToQueue,
    removeFromQueue,
    clearQueue,
    togglePlay,
    nextTrack,
    prevTrack,
    seek,
    setVolume,
    toggleMute,
    toggleShuffle,
    cycleRepeat,
    autoplay,
    setAutoplay,
    canStartRadio,
    radioContinuation,
    radioLoading,
    startRadio,
    loadMoreRadio,
    hasVideoCanvasService,
    videoCanvas,
    canvasEnabled,
    setCanvasEnabled,
    appleCovers,
    setAppleCovers,
    appleCoverUrl,
    appleCoverImage,
    discordAvailable,
    discordConnected,
    disconnectDiscord,
    discordStatus,
    discordAnimatedCovers,
    setDiscordAnimatedCovers,
    hasVideoService,
    videoMode,
    setVideoMode,
    playbackVideo,
    playbackVideoLoading,
    videoMaxHeight,
    setVideoMaxHeight,
    retryPlaybackVideo,
    setPlaybackRate,
    eqEnabled,
    eqPresetId,
    eqGains,
    setEqEnabled,
    applyEqPreset,
    setEqBandGain,
    automixEnabled,
    setAutomixEnabled,
    automixStyle,
    setAutomixStyle,
    trackMixAnalyses,
    activeTransitionPlan,
    sortQueueHarmonically,
    lyrics,
    lyricsCandidates,
    lyricsLoading,
    selectLyricsSource,
    refreshLyrics,
    saveCustomLyrics,
    importLyricsFile,
    theme,
    setTheme,
    pureBlack,
    setPureBlack,
    playerBgStyle,
    setPlayerBgStyle,
    plugins,
    pluginLogs,
    homeFrontends,
    homeSelection,
    selectHomeFrontend,
    homeShelves,
    homeContinuation,
    homeLoading,
    homeError,
    refreshHomeShelves,
    loadMoreHomeShelves,
    pluginLibraryItems,
    pluginLibraryContinuation,
    pluginLibraryLoading,
    pluginLibraryError,
    refreshPluginLibrary,
    loadMorePluginLibrary,
    installMfpBuffer,
    togglePluginEnabled,
    uninstallPlugin,
    toast,
    showToast,
  };

  return <PlayerContext.Provider value={value}>{children}</PlayerContext.Provider>;
}

export function usePlayer() {
  const ctx = useContext(PlayerContext);
  if (!ctx) throw new Error('usePlayer must be used within PlayerProvider');
  return ctx;
}
