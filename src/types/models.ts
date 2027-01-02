export type ThemeMode = 'lavender' | 'rose' | 'crimson' | 'dynamic';
export type RepeatMode = 'off' | 'all' | 'one';
export type AudioQualityPreset = 'AUTO' | 'LOW' | 'HIGH' | 'MP4';
export type TrackVote = 'LIKE' | 'DISLIKE' | 'INDIFFERENT';

export interface AudioFormatInfo {
  container: string;
  codec: string;
  sampleRateHz?: number;
  bitDepth?: number;
  channels?: number;
  bitrateKbps?: number;
  lossless: boolean;
  hiRes: boolean;
  fileSizeBytes?: number;
  sourceLabel?: string;
  sourcePluginId?: string;
  badgeLabel: string;
}

export interface Track {
  id: string;
  title: string;
  artist: string;
  album: string;
  durationMs: number;
  artworkUrl?: string;
  source: 'local' | 'plugin' | 'demo';
  pluginId?: string;
  providerTrackId?: string;
  streamUrl?: string;
  transport?: 'DIRECT' | 'RANGE_HTTP' | 'HLS' | 'BYTE_STREAM';
  extras?: Record<string, string>;
  fileName?: string;
  mimeType?: string;
  format?: AudioFormatInfo;
  embeddedLyrics?: string;
  addedAt: number;
  playCount?: number;
  lastPlayedAt?: number;
  liked?: boolean;
  disliked?: boolean;
}

export interface Playlist {
  id: string;
  name: string;
  description?: string;
  trackIds: string[];
  createdAt: number;
  updatedAt: number;
  artworkUrl?: string;
}

export interface LyricsWord {
  text: string;
  startMs: number;
  endMs?: number;
  hasTrailingSpace?: boolean;
  isBackground?: boolean;
}

export interface LyricsLine {
  timeMs: number;
  endTimeMs?: number;
  text: string;
  words?: LyricsWord[];
  romanizedText?: string;
  translatedText?: string;
  agent?: string;
  oppositeAligned?: boolean;
  songPart?: string;
  isBackground?: boolean;
  backgroundText?: string;
  backgroundWords?: LyricsWord[];
}

export interface LyricsDocument {
  lines: LyricsLine[];
  source: string;
  synced: boolean;
  wordSynced: boolean;
  rawText?: string;
  songParts?: Array<{ name: string; startMs: number; endMs?: number }>;
  meta?: Record<string, string>;
}

export interface EqPreset {
  id: string;
  name: string;
  gains: number[]; // 10 bands: 32, 64, 125, 250, 500, 1k, 2k, 4k, 8k, 16k Hz
}

export interface PluginSettingDefinition {
  key: string;
  title: string;
  description?: string;
  type: 'BOOLEAN' | 'STRING' | 'NUMBER' | 'ENUM' | 'OBJECT';
  default?: unknown;
  options?: string[];
  min?: number;
  max?: number;
}

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  author?: string;
  description?: string;
  api: string;
  runtime: 'javascript' | string;
  platforms?: string[];
  script: string;
  capabilities?: string[];
  home?: { title?: string };
  settings?: PluginSettingDefinition[];
}

export interface InstalledPluginRecord {
  id: string;
  manifest: PluginManifest;
  enabled: boolean;
  installedAt: number;
  sourceUrl?: string;
  sha256?: string;
  files: Record<string, string>; // relative path -> UTF-8 source text
  binaryFiles?: Record<string, string>; // relative path -> base64 binary payload (e.g. .wasm)
}

export interface PluginLogEntry {
  timestamp: number;
  pluginId: string;
  level: 'info' | 'warn' | 'error';
  message: string;
}

export interface PluginUiNode {
  id: string;
  type: string;
  props?: Record<string, unknown>;
  children?: PluginUiNode[];
}

export interface PluginUiContribution {
  pluginId: string;
  point: string;
  layer: 'REPLACE' | 'BEFORE' | 'AFTER';
  tree: PluginUiNode;
}

export interface StreamDescriptor {
  transport: 'DIRECT' | 'RANGE_HTTP' | 'HLS' | 'BYTE_STREAM' | string;
  locator: string;
  mimeType?: string;
  codec?: string;
  bitrate?: number;
  sampleRate?: number;
  bitDepth?: number;
  contentLength?: number;
  durationSeconds?: number;
  headers?: Record<string, string>;
  expiresAtMillis?: number;
  attributes?: Record<string, string>;
}

export interface PluginFrontendInfo {
  pluginId: string;
  title: string;
  name: string;
  loggedIn?: boolean;
  accountName?: string;
  supportsLogin?: boolean;
}

export interface HomePageResult {
  shelves: HomeShelf[];
  continuation: string | null;
}

export interface LibraryPageResult {
  items: HomeShelfItem[];
  continuation: string | null;
  complete: boolean;
}

export interface WebLoginConfig {
  url: string;
  cookieUrl?: string;
  cookieField?: string;
  requiredCookies?: string[];
  allowedHosts?: string[];
  title?: string;
  hint?: string;
  labels?: {
    title?: string;
    hint?: string;
    error?: string;
    retry?: string;
    cancel?: string;
    login?: string;
    logout?: string;
  };
}

export interface RecommendationCursor {
  pluginId: string;
  catalogId: string;
  token: string;
}

export interface RecommendationsPageResult {
  tracks: Track[];
  continuation: RecommendationCursor | null;
}

export interface PluginVideoCanvasResult {
  url: string;
  videoId?: string;
  source?: string;
  mimeType?: string;
  codecs?: string;
  width?: number;
  height?: number;
  expiresAtMillis?: number;
}

export interface PluginPlaybackVideoVariant {
  url: string;
  mimeType?: string;
  codecs?: string;
  width?: number;
  height?: number;
  fps?: number;
  bitrate?: number;
  itag?: number;
  contentLengthBytes?: number;
}

export interface PluginPlaybackVideoResult {
  url: string;
  videoId?: string;
  mimeType?: string;
  codecs?: string;
  width?: number;
  height?: number;
  fps?: number;
  bitrate?: number;
  itag?: number;
  contentLengthBytes?: number;
  durationSeconds?: number;
  expiresAtMillis?: number;
  availableHeights?: number[];
  variants?: PluginPlaybackVideoVariant[];
}

export interface AudioResolveResult {
  stream?: StreamDescriptor;
  error?: { code: string; message?: string };
}

export interface CatalogAlbum {
  id: string;
  title: string;
  artist?: string;
  artwork?: string;
  tracks: Track[];
  pluginId?: string;
}

export interface CatalogArtist {
  id: string;
  name: string;
  artwork?: string;
  tracks: Track[];
  albums: CatalogAlbum[];
  biography?: string;
  monthlyListeners?: string;
  relatedArtists?: CatalogArtist[];
  playlists?: CatalogPlaylist[];
  pluginId?: string;
}

export interface CatalogPlaylist {
  id: string;
  title: string;
  author?: string;
  artwork?: string;
  tracks: Track[];
  pluginId?: string;
}

export interface HomeShelfItem {
  track?: Track;
  album?: CatalogAlbum;
  artist?: CatalogArtist;
  playlist?: CatalogPlaylist;
}

export interface HomeShelf {
  title: string;
  pluginId: string;
  pluginName: string;
  layout?: 'ROWS_GRID' | 'CARDS';
  items: HomeShelfItem[];
}

export interface SearchResults {
  tracks: Track[];
  albums: CatalogAlbum[];
  artists: CatalogArtist[];
  playlists: CatalogPlaylist[];
}

export interface MarketplaceArtifact {
  url: string;
  sha256?: string;
  fileName?: string;
}

export interface MarketplacePlugin {
  id: string;
  name: string;
  author?: string;
  description?: string;
  version: string;
  pluginApiVersion?: string;
  capabilities?: string[];
  categories?: string[];
  sourceRepository?: string;
  releaseChannel?: string;
  downloads: {
    universal?: MarketplaceArtifact;
    android?: MarketplaceArtifact;
    desktop?: MarketplaceArtifact;
  };
}

export interface MarketplaceRegistry {
  schemaVersion?: number;
  plugins: MarketplacePlugin[];
}
