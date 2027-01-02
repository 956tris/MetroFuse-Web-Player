import { unzipSync, strFromU8 } from 'fflate';
import { mintBotGuardAttestation, type BotGuardAttestationRequest } from './botguardMinter';
import { getProxyEndpoint } from './corsProxy';
import { storageDb } from './storageDb';
import type {
  AudioQualityPreset,
  AudioResolveResult,
  CatalogAlbum,
  CatalogArtist,
  CatalogPlaylist,
  HomePageResult,
  HomeShelf,
  HomeShelfItem,
  InstalledPluginRecord,
  LibraryPageResult,
  LyricsDocument,
  PluginFrontendInfo,
  PluginLogEntry,
  PluginManifest,
  PluginPlaybackVideoResult,
  PluginUiContribution,
  PluginUiNode,
  PluginVideoCanvasResult,
  RecommendationCursor,
  RecommendationsPageResult,
  SearchResults,
  Track,
  TrackVote,
  WebLoginConfig,
} from '../types/models';

export interface PlayerBridge {
  getState: () => {
    currentTrack: Track | null;
    isPlaying: boolean;
    positionMs: number;
    durationMs: number;
    queue: Track[];
  };
  command: (cmd: string, value?: unknown) => Promise<void>;
  playTracks: (tracks: Track[], startIndex?: number) => Promise<void>;
  addToQueue: (tracks: Track[]) => Promise<void>;
  lookupTrack: (canonicalId: string) => Track | null;
}

interface RawPluginTrack {
  id?: string;
  title?: string;
  artist?: string;
  album?: string;
  duration?: number;
  durationMillis?: number;
  durationMs?: number;
  artwork?: string;
  extras?: Record<string, string>;
}

export interface PluginLoginField {
  id: string;
  label: string;
  secret?: boolean;
}

export interface PluginLoginState {
  loggedIn: boolean;
  accountName?: string;
}

export interface AudioSourcePriorityItem {
  pluginId: string;
  pluginName: string;
  version: string;
  providerIds: string[];
  lossless: boolean;
  codecs: string[];
  avgResolveMs?: number;
  enabled: boolean;
  running: boolean;
  isCustomOrdered: boolean;
}

const AUDIO_PRIORITY_STORAGE_KEY = 'metrofuse_audio_priority_v1';
const AUDIO_SPEED_STORAGE_KEY = 'metrofuse_audio_speed_v1';

function loadSavedAudioSpeeds(): Record<string, number> {
  try {
    const raw = localStorage.getItem(AUDIO_SPEED_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed || {})) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 60_000) out[k] = Math.round(v);
    }
    return out;
  } catch {
    return {};
  }
}

function saveAudioSpeeds(speeds: Record<string, number>) {
  try {
    localStorage.setItem(AUDIO_SPEED_STORAGE_KEY, JSON.stringify(speeds));
  } catch {
    // Ignore quota errors
  }
}

function loadSavedAudioPriority(): string[] {
  try {
    const raw = localStorage.getItem(AUDIO_PRIORITY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0) : [];
  } catch {
    return [];
  }
}

function saveAudioPriority(order: string[]) {
  try {
    if (order.length === 0) localStorage.removeItem(AUDIO_PRIORITY_STORAGE_KEY);
    else localStorage.setItem(AUDIO_PRIORITY_STORAGE_KEY, JSON.stringify(order));
  } catch {
    // Ignore quota/storage errors
  }
}

interface ActivePluginState {
  record: InstalledPluginRecord;
  blobUrls: string[];
  streamBlobUrls: string[];
  wasmInstances: Map<string, WebAssembly.Instance>;
  byteStreams: Map<
    string,
    {
      size: number | null;
      mimeType?: string;
      read: (offset: number, length: number) => Promise<Uint8Array | string | null> | Uint8Array | string | null;
      close?: () => Promise<void> | void;
    }
  >;
  dispose?: () => void | Promise<void>;
  audioSources: Map<string, { resolve: (req: unknown) => Promise<AudioResolveResult>; lossless: boolean; codecs: string[] }>;
  metadataSources: Map<string, (req: unknown) => Promise<unknown>>;
  lyricsProviders: Map<string, (req: unknown) => Promise<unknown>>;
  searchProviders: Map<string, (req: unknown) => Promise<unknown>>;
  catalogProviders: Map<
    string,
    {
      album?: (id: string) => Promise<unknown>;
      artist?: (id: string) => Promise<unknown>;
      playlist?: (id: string) => Promise<unknown>;
      library?: (req: unknown) => Promise<unknown>;
      recommendations?: (req: unknown) => Promise<unknown>;
      supportsLikedSongs?: boolean;
      supportsSongVotes?: boolean;
      setSongVote?: (req: { trackId: string; vote: TrackVote }) => Promise<boolean>;
    }
  >;
  homeProviders: Array<(req: { language?: string; country?: string; continuation?: string | null }) => Promise<unknown>>;
  actions: Map<string, (value?: unknown) => Promise<unknown> | unknown>;
  services: Map<string, (req: unknown) => Promise<unknown>>;
  uiContributions: Map<string, PluginUiContribution>;
  unsubscribers: Array<() => void>;
  loginState: PluginLoginState;
  loginConfig?: {
    request?: () => Promise<{ fields?: PluginLoginField[]; instructions?: string }>;
    web?: () => Promise<WebLoginConfig>;
    ui?: () => Promise<{ request?: WebLoginConfig; labels?: WebLoginConfig['labels'] }>;
    login?: (creds: { values: Record<string, string> } & Record<string, unknown>) => Promise<PluginLoginState | unknown>;
    logout?: () => Promise<unknown>;
  };
}

function normalizePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+/g, '/');
}

function resolveRelativePath(fromFile: string, specifier: string): string {
  const baseParts = fromFile.split('/').slice(0, -1);
  for (const part of specifier.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') baseParts.pop();
    else baseParts.push(part);
  }
  return baseParts.join('/');
}

async function computeSha256Hex(buffer: ArrayBuffer): Promise<string | undefined> {
  try {
    if (!globalThis.crypto?.subtle) return undefined;
    const hash = await crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(hash))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return undefined;
  }
}

export function matchCatalogCandidates(request: {
  track?: { title?: string; artist?: string; durationMillis?: number };
  candidates?: Array<{ id?: string; title?: string; artist?: string; durationMillis?: number; duration?: number }>;
  maximumCandidates?: number;
}) {
  const targetTitle = String(request.track?.title ?? '').toLowerCase().replace(/[^a-z0-9\s]/g, '').trim();
  const targetArtist = String(request.track?.artist ?? '').toLowerCase().replace(/[^a-z0-9\s]/g, '').trim();
  const targetDur = Number(request.track?.durationMillis ?? 0);

  const scored = (request.candidates ?? []).map((cand) => {
    const cTitle = String(cand.title ?? '').toLowerCase().replace(/[^a-z0-9\s]/g, '').trim();
    const cArtist = String(cand.artist ?? '').toLowerCase().replace(/[^a-z0-9\s]/g, '').trim();
    let score = 0;
    if (targetTitle && cTitle === targetTitle) score += 0.55;
    else if (targetTitle && (cTitle.includes(targetTitle) || targetTitle.includes(cTitle))) score += 0.35;
    if (targetArtist && cArtist === targetArtist) score += 0.3;
    else if (targetArtist && (cArtist.includes(targetArtist) || targetArtist.includes(cArtist))) score += 0.18;
    const cDur = Number(cand.durationMillis ?? cand.duration ?? 0);
    if (targetDur > 0 && cDur > 0) {
      const diff = Math.abs(targetDur - cDur);
      if (diff <= 2500) score += 0.15;
      else if (diff <= 8000) score += 0.08;
    }
    return { ...cand, score };
  });

  scored.sort((a, b) => b.score - a.score);
  const max = Math.max(1, Number(request.maximumCandidates ?? 5));
  return { candidates: scored.slice(0, max) };
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
  if (!b64) return new Uint8Array(0);
  const clean = String(b64).replace(/\s+/g, '');
  if (!clean) return new Uint8Array(0);
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

const BINARY_EXT_RE = /\.(wasm|bin|png|jpe?g|webp|ico|ogg|wav|flac|mp3|m4a)$/i;

export async function unpackMfpArchive(
  buffer: ArrayBuffer,
  meta?: { sourceUrl?: string; expectedSha256?: string },
): Promise<InstalledPluginRecord> {
  const sha256 = await computeSha256Hex(buffer);
  if (meta?.expectedSha256 && sha256 && meta.expectedSha256.toLowerCase() !== sha256.toLowerCase()) {
    throw new Error(`Checksum mismatch: expected ${meta.expectedSha256.slice(0, 12)}, got ${sha256.slice(0, 12)}`);
  }

  const entries = unzipSync(new Uint8Array(buffer));
  const keys = Object.keys(entries);
  if (keys.length === 0 || keys.length > 500) {
    throw new Error('Invalid .mfp archive: empty or too many entries');
  }

  const files: Record<string, string> = {};
  const binaryFiles: Record<string, string> = {};
  for (const rawKey of keys) {
    const clean = normalizePath(rawKey);
    if (!clean || clean.endsWith('/')) continue;
    if (clean.split('/').includes('..')) {
      throw new Error(`Unsafe archive path detected: ${rawKey}`);
    }
    if (/\.(jar|apk|dex|so|dll|exe)$/i.test(clean)) {
      throw new Error(`JavaScript .mfp package cannot contain native binary: ${clean}`);
    }
    const bytes = entries[rawKey];
    const limit = /\.wasm$/i.test(clean) ? 8 * 1024 * 1024 : 2 * 1024 * 1024;
    if (bytes.byteLength > limit) {
      throw new Error(`File ${clean} exceeds ${Math.round(limit / (1024 * 1024))} MiB size limit`);
    }
    if (BINARY_EXT_RE.test(clean)) {
      binaryFiles[clean] = uint8ToBase64(bytes);
    } else {
      files[clean] = strFromU8(bytes);
    }
  }

  let manifestPath = 'manifest.json';
  if (!files[manifestPath]) {
    const found = Object.keys(files).find((k) => k === 'manifest.json' || k.endsWith('/manifest.json'));
    if (!found) throw new Error('Archive is missing manifest.json');
    const prefix = found.slice(0, -'manifest.json'.length);
    const rebased: Record<string, string> = {};
    const rebasedBin: Record<string, string> = {};
    for (const [k, v] of Object.entries(files)) {
      if (k.startsWith(prefix)) rebased[k.slice(prefix.length)] = v;
    }
    for (const [k, v] of Object.entries(binaryFiles)) {
      if (k.startsWith(prefix)) rebasedBin[k.slice(prefix.length)] = v;
    }
    Object.keys(files).forEach((k) => delete files[k]);
    Object.assign(files, rebased);
    Object.keys(binaryFiles).forEach((k) => delete binaryFiles[k]);
    Object.assign(binaryFiles, rebasedBin);
  }

  const manifest = JSON.parse(files['manifest.json']) as PluginManifest;
  if (!manifest.id || !manifest.name || !manifest.version || !manifest.script) {
    throw new Error('manifest.json must specify id, name, version, and script');
  }
  if (manifest.runtime !== 'javascript') {
    throw new Error(`Unsupported plugin runtime "${manifest.runtime}". MetroFuse Web supports universal JavaScript (.mfp) plugins.`);
  }
  const scriptPath = normalizePath(manifest.script);
  if (!files[scriptPath]) {
    throw new Error(`Entrypoint script "${scriptPath}" not found in archive`);
  }

  return {
    id: manifest.id,
    manifest: { ...manifest, script: scriptPath },
    enabled: true,
    installedAt: Date.now(),
    sourceUrl: meta?.sourceUrl,
    sha256,
    files,
    ...(Object.keys(binaryFiles).length > 0 ? { binaryFiles } : {}),
  };
}

function radioRecordingKey(track: Track): string {
  const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return JSON.stringify([normalize(track.title), normalize(track.artist)]);
}

export function freshRadioTracks(candidates: Track[], existing: Track[]): Track[] {
  const seenIds = new Set<string>();
  const seenIsrcs = new Set<string>();
  const durations = new Map<string, number[]>();
  function remember(track: Track, key: string, isrc?: string) {
    seenIds.add(track.id);
    if (isrc) seenIsrcs.add(isrc);
    const existingDurations = durations.get(key) ?? [];
    existingDurations.push(track.durationMs);
    durations.set(key, existingDurations);
  }
  for (const track of existing) remember(track, radioRecordingKey(track), track.extras?.isrc?.toUpperCase());
  return candidates.filter((track) => {
    const key = radioRecordingKey(track);
    const isrc = track.extras?.isrc?.toUpperCase();
    if (seenIds.has(track.id) || (isrc && seenIsrcs.has(isrc)) || durations.get(key)?.some((duration) =>
      duration <= 0 || track.durationMs <= 0 || Math.abs(duration - track.durationMs) < 2500)) return false;
    remember(track, key, isrc);
    return true;
  });
}

function providerTrackId(id: string, pluginId: string): string {
  for (const prefix of [`plugin:${pluginId}:`, `metrofuse:${pluginId}:`]) {
    if (id.startsWith(prefix)) return id.slice(prefix.length);
  }
  return id;
}

function mapRawTrack(raw: RawPluginTrack, pluginId: string): Track | null {
  if (!raw || !raw.title) return null;
  const rawId = providerTrackId(String(raw.id || `${raw.title}-${raw.artist || ''}`), pluginId);
  const durationMs = Number(raw.durationMillis ?? raw.durationMs ?? raw.duration ?? 0);
  const extras = raw.extras && typeof raw.extras === 'object' ? { ...raw.extras } : undefined;
  const likeStatus = extras?.likeStatus;
  return {
    id: `plugin:${pluginId}:${rawId}`,
    providerTrackId: rawId,
    pluginId,
    source: 'plugin',
    title: String(raw.title),
    artist: String(raw.artist || 'Unknown Artist'),
    album: String(raw.album || ''),
    durationMs: Number.isFinite(durationMs) && durationMs > 0 ? Math.round(durationMs) : 0,
    artworkUrl: raw.artwork ? String(raw.artwork) : undefined,
    extras,
    liked: likeStatus === 'LIKE' ? true : undefined,
    disliked: likeStatus === 'DISLIKE' ? true : undefined,
    addedAt: Date.now(),
  };
}

function mapRawAlbum(raw: Record<string, unknown>, pluginId: string): CatalogAlbum | null {
  const id = String(raw.id ?? '');
  const title = String(raw.title ?? raw.name ?? '');
  if (!id || !title) return null;
  const albumArtist = raw.artist ? String(raw.artist) : undefined;
  const albumArtwork = raw.artwork ? String(raw.artwork) : undefined;
  const tracks = Array.isArray(raw.tracks)
    ? (raw.tracks as RawPluginTrack[])
        .map((t) =>
          mapRawTrack(
            {
              ...t,
              artist: t?.artist && String(t.artist).trim() ? t.artist : albumArtist,
              album: t?.album && String(t.album).trim() ? t.album : title,
              artwork: t?.artwork && String(t.artwork).trim() ? t.artwork : albumArtwork,
            },
            pluginId,
          ),
        )
        .filter((t): t is Track => Boolean(t))
    : [];
  return {
    id,
    title,
    artist: albumArtist,
    artwork: albumArtwork,
    tracks,
    pluginId,
  };
}

function mapRawArtist(raw: Record<string, unknown>, pluginId: string): CatalogArtist | null {
  const id = String(raw.id ?? '');
  const name = String(raw.name ?? raw.title ?? '');
  if (!id || !name) return null;
  const tracks = Array.isArray(raw.tracks)
    ? (raw.tracks as RawPluginTrack[]).map((t) => mapRawTrack(t, pluginId)).filter((t): t is Track => Boolean(t))
    : [];
  const albums = Array.isArray(raw.albums)
    ? (raw.albums as Record<string, unknown>[]).map((a) => mapRawAlbum(a, pluginId)).filter((a): a is CatalogAlbum => Boolean(a))
    : [];
  return {
    id,
    name,
    artwork: raw.artwork ? String(raw.artwork) : undefined,
    tracks,
    albums,
    pluginId,
  };
}

function mapRawPlaylist(raw: Record<string, unknown>, pluginId: string): CatalogPlaylist | null {
  const id = String(raw.id ?? '');
  const title = String(raw.title ?? raw.name ?? '');
  if (!id || !title) return null;
  const tracks = Array.isArray(raw.tracks)
    ? (raw.tracks as RawPluginTrack[]).map((t) => mapRawTrack(t, pluginId)).filter((t): t is Track => Boolean(t))
    : [];
  return {
    id,
    title,
    author: raw.author ? String(raw.author) : undefined,
    artwork: raw.artwork ? String(raw.artwork) : undefined,
    tracks,
    pluginId,
  };
}

export function normalizeHomeResponse(
  rawResponse: unknown,
  pluginId: string,
  pluginName: string,
  fallbackTitle?: string,
): HomePageResult {
  let rawShelves: unknown[] = [];
  let continuation: string | null = null;

  if (Array.isArray(rawResponse)) {
    rawShelves = rawResponse;
  } else if (rawResponse && typeof rawResponse === 'object') {
    const obj = rawResponse as Record<string, unknown>;
    if (Array.isArray(obj.shelves)) rawShelves = obj.shelves;
    if (typeof obj.continuation === 'string' && obj.continuation.trim()) {
      continuation = obj.continuation;
    }
  }

  const shelves: HomeShelf[] = [];
  for (const rawShelf of rawShelves as Array<Record<string, unknown>>) {
    if (!rawShelf || typeof rawShelf !== 'object') continue;
    const title = String(rawShelf.title ?? fallbackTitle ?? pluginName);
    const rawItems = Array.isArray(rawShelf.items) ? (rawShelf.items as Array<Record<string, unknown>>) : [];
    const items: HomeShelfItem[] = [];
    for (const item of rawItems) {
      if (!item || typeof item !== 'object') continue;
      if (item.track) {
        const track = mapRawTrack(item.track as RawPluginTrack, pluginId);
        if (track) items.push({ track });
      } else if (item.album) {
        const album = mapRawAlbum(item.album as Record<string, unknown>, pluginId);
        if (album) items.push({ album });
      } else if (item.artist) {
        const artist = mapRawArtist(item.artist as Record<string, unknown>, pluginId);
        if (artist) items.push({ artist });
      } else if (item.playlist) {
        const playlist = mapRawPlaylist(item.playlist as Record<string, unknown>, pluginId);
        if (playlist) items.push({ playlist });
      }
    }
    if (items.length > 0) {
      shelves.push({
        title,
        pluginId,
        pluginName,
        layout: rawShelf.layout === 'ROWS_GRID' ? 'ROWS_GRID' : 'CARDS',
        items,
      });
    }
  }

  return { shelves, continuation };
}

function patchUiNode(node: PluginUiNode, id: string, props: Record<string, unknown>): PluginUiNode {
  if (node.id === id) {
    return { ...node, props: { ...(node.props ?? {}), ...props } };
  }
  if (!node.children) return node;
  return {
    ...node,
    children: node.children.map((child) => patchUiNode(child, id, props)),
  };
}

function redactUrls(text: string): string {
  return text.replace(/(https?:\/\/[^\s?]+)\?[^\s]+/g, '$1?[redacted]');
}

interface HostHttpEnvelope {
  status: number;
  headers: Record<string, string>;
  setCookies?: string[];
  finalUrl?: string;
  bodyEncoding?: string;
  body: string;
}

export class MetroFusePluginRuntime {
  private installed = new Map<string, InstalledPluginRecord>();
  private active = new Map<string, ActivePluginState>();
  private errors = new Map<string, string>();
  private logs: PluginLogEntry[] = [];
  private eventListeners = new Map<string, Set<(payload: unknown) => void>>();
  private changeListeners = new Set<() => void>();
  private bridge: PlayerBridge | null = null;
  private audioPriority: string[] = loadSavedAudioPriority();
  private audioSpeeds: Record<string, number> = loadSavedAudioSpeeds();
  private httpInflight = new Map<string, Promise<HostHttpEnvelope>>();
  private httpGetCache = new Map<string, { exp: number; value: HostHttpEnvelope }>();
  private streamSeq = 0;
  private wasmSeq = 0;

  getAudioPriorityOrder(): string[] {
    return this.audioPriority.slice();
  }

  hasCustomAudioPriority(): boolean {
    return this.audioPriority.length > 0;
  }

  setAudioPriorityOrder(order: string[]) {
    const deduped: string[] = [];
    for (const id of order) {
      if (typeof id === 'string' && id.trim() && !deduped.includes(id)) deduped.push(id);
    }
    this.audioPriority = deduped;
    saveAudioPriority(deduped);
    this.notify();
  }

  resetAudioPriorityOrder() {
    this.audioPriority = [];
    saveAudioPriority([]);
    this.notify();
  }

  private recordAudioResolveSpeed(pluginId: string, elapsedMs: number) {
    if (!Number.isFinite(elapsedMs) || elapsedMs <= 0 || elapsedMs > 60_000) return;
    const prev = this.audioSpeeds[pluginId];
    const next = prev ? Math.round(prev * 0.4 + elapsedMs * 0.6) : Math.round(elapsedMs);
    this.audioSpeeds[pluginId] = next;
    saveAudioSpeeds(this.audioSpeeds);
  }

  getAudioSpeedMs(pluginId: string): number | undefined {
    const val = this.audioSpeeds[pluginId];
    return typeof val === 'number' && val > 0 ? val : undefined;
  }

  /**
   * Computes a sequential (non-racing) fast-start + deferred lossless upgrade plan.
   * Activates whenever any active lossless source coexists with any non-lossless source
   * (even when the lossless source is not #1 in priority order), so slow FLAC lookups
   * never block playback start after a miss or timeout on a higher-priority source.
   */
  getFastStartPlan(
    track: Track,
    preset: AudioQualityPreset = 'HIGH',
  ): { fastPluginIds: string[]; orderedPluginIds: string[]; losslessPluginIds: string[] } | null {
    if (preset === 'MP4') return null;
    const providers = this.getAudioSourceProviders().filter((p) => p.enabled && p.running);
    if (providers.length < 2) return null;

    const losslessProviders = providers.filter((p) => p.lossless);
    const nonLosslessProviders = providers.filter((p) => !p.lossless);
    if (losslessProviders.length === 0 || nonLosslessProviders.length === 0) return null;

    const hasSlowLossless =
      preset === 'LOW' ||
      losslessProviders.some((p) => {
        const speed = this.getAudioSpeedMs(p.pluginId);
        return speed == null || speed > 900;
      });
    if (!hasSlowLossless) return null;

    const estimateSpeed = (item: AudioSourcePriorityItem) => {
      const measured = this.getAudioSpeedMs(item.pluginId);
      if (measured != null) return measured;
      if (item.lossless) return 2800;
      if (track.pluginId && item.pluginId === track.pluginId) return 600;
      return 1200;
    };

    const fastOrdered =
      this.audioPriority.length > 0
        ? nonLosslessProviders
        : [...nonLosslessProviders].sort((a, b) => estimateSpeed(a) - estimateSpeed(b));

    return {
      fastPluginIds: fastOrdered.map((p) => p.pluginId),
      orderedPluginIds: providers.map((p) => p.pluginId),
      losslessPluginIds: losslessProviders.map((p) => p.pluginId),
    };
  }

  getAudioSourceProviders(): AudioSourcePriorityItem[] {
    const items: AudioSourcePriorityItem[] = [];
    for (const record of this.installed.values()) {
      const state = this.active.get(record.id);
      const caps = Array.isArray(record.manifest.capabilities) ? record.manifest.capabilities.map((c) => String(c).toLowerCase()) : [];
      const activeAudio = state ? Array.from(state.audioSources.entries()) : [];
      if (activeAudio.length === 0 && !caps.includes('audio')) continue;
      const lossless = activeAudio.some(([, entry]) => entry.lossless);
      const codecSet = new Set<string>();
      for (const [, entry] of activeAudio) {
        for (const c of entry.codecs) codecSet.add(c.toUpperCase());
      }
      items.push({
        pluginId: record.id,
        pluginName: record.manifest.name,
        version: record.manifest.version,
        providerIds: activeAudio.map(([pid]) => pid),
        lossless,
        codecs: Array.from(codecSet),
        avgResolveMs: this.getAudioSpeedMs(record.id),
        enabled: record.enabled,
        running: Boolean(state),
        isCustomOrdered: this.audioPriority.includes(record.id),
      });
    }

    const customRank = (id: string) => {
      const idx = this.audioPriority.indexOf(id);
      return idx >= 0 ? idx : Number.MAX_SAFE_INTEGER;
    };
    items.sort((a, b) => {
      const ra = customRank(a.pluginId);
      const rb = customRank(b.pluginId);
      if (ra !== rb) return ra - rb;
      if (a.lossless !== b.lossless) return a.lossless ? -1 : 1;
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      return a.pluginName.localeCompare(b.pluginName);
    });
    return items;
  }

  setPlayerBridge(bridge: PlayerBridge) {
    this.bridge = bridge;
  }

  subscribe(listener: () => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  private notify() {
    for (const cb of this.changeListeners) cb();
  }

  private log(pluginId: string, level: 'info' | 'warn' | 'error', message: string) {
    this.logs.unshift({
      timestamp: Date.now(),
      pluginId,
      level,
      message: redactUrls(String(message)).slice(0, 500),
    });
    if (this.logs.length > 200) this.logs.length = 200;
    this.notify();
  }

  getLogs(): PluginLogEntry[] {
    return this.logs.slice();
  }

  getInstalled(): InstalledPluginRecord[] {
    return Array.from(this.installed.values()).sort((a, b) => a.manifest.name.localeCompare(b.manifest.name));
  }

  getHomeFrontends(): PluginFrontendInfo[] {
    const out: PluginFrontendInfo[] = [];
    for (const [pluginId, state] of this.active.entries()) {
      if (state.homeProviders.length > 0) {
        out.push({
          pluginId,
          title: state.record.manifest.home?.title || state.record.manifest.name,
          name: state.record.manifest.name,
          loggedIn: state.loginState.loggedIn,
          accountName: state.loginState.accountName,
          supportsLogin: Boolean(state.loginConfig),
        });
      }
    }
    return out.sort((a, b) => a.title.localeCompare(b.title));
  }

  getPluginLoginInfo(pluginId: string): { supported: boolean; state: PluginLoginState } {
    const st = this.active.get(pluginId);
    return {
      supported: Boolean(st?.loginConfig),
      state: st?.loginState ?? { loggedIn: false },
    };
  }

  async getPluginLoginPrompt(pluginId: string): Promise<{
    fields: PluginLoginField[];
    instructions?: string;
    web?: WebLoginConfig;
  } | null> {
    const st = this.active.get(pluginId);
    if (!st?.loginConfig) return null;
    let req: { fields?: PluginLoginField[]; instructions?: string } | null = null;
    try {
      req = st.loginConfig.request ? await st.loginConfig.request() : null;
    } catch (err) {
      this.log(pluginId, 'warn', `Login request prompt failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    let web: WebLoginConfig | undefined;
    try {
      if (st.loginConfig.web) {
        web = await st.loginConfig.web();
      } else if (st.loginConfig.ui) {
        const ui = await st.loginConfig.ui();
        if (ui?.request?.url) {
          web = {
            ...ui.request,
            title: ui.labels?.title,
            hint: ui.labels?.hint,
            labels: ui.labels,
          };
        }
      }
    } catch (err) {
      this.log(pluginId, 'warn', `Login UI metadata failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    return {
      fields: req?.fields ?? [{ id: web?.cookieField || 'cookie', label: 'Session credential', secret: true }],
      instructions: req?.instructions ?? web?.hint,
      web,
    };
  }

  hasPluginLibrary(pluginId: string): boolean {
    const st = this.active.get(pluginId);
    if (!st) return false;
    for (const handlers of st.catalogProviders.values()) {
      if (typeof handlers.library === 'function') return true;
    }
    return false;
  }

  supportsLikedSongs(pluginId: string): boolean {
    const st = this.active.get(pluginId);
    if (!st) return false;
    for (const handlers of st.catalogProviders.values()) {
      if (typeof handlers.library === 'function' && handlers.supportsLikedSongs === true) return true;
    }
    return false;
  }

  supportsSongVotes(pluginId?: string | null): boolean {
    if (!pluginId) return false;
    const st = this.active.get(pluginId);
    if (!st) return false;
    if (st.loginConfig && !st.loginState.loggedIn) return false;
    for (const handlers of st.catalogProviders.values()) {
      if (typeof handlers.setSongVote === 'function') return true;
    }
    return false;
  }

  async setSongVote(track: Track, vote: TrackVote): Promise<boolean> {
    if (!track.pluginId) return false;
    const st = this.active.get(track.pluginId);
    if (!st) return false;
    const trackId = track.providerTrackId || track.id.replace(`plugin:${track.pluginId}:`, '');
    for (const handlers of st.catalogProviders.values()) {
      if (typeof handlers.setSongVote !== 'function') continue;
      try {
        return Boolean(await handlers.setSongVote({ trackId, vote }));
      } catch (err) {
        this.log(track.pluginId, 'warn', `Song vote failed: ${err instanceof Error ? err.message : String(err)}`);
        return false;
      }
    }
    return false;
  }

  supportsRecommendations(pluginId?: string | null): boolean {
    if (pluginId) {
      const st = this.active.get(pluginId);
      if (st) {
        for (const handlers of st.catalogProviders.values()) {
          if (typeof handlers.recommendations === 'function') return true;
        }
      }
      return false;
    }
    for (const st of this.active.values()) {
      for (const handlers of st.catalogProviders.values()) {
        if (typeof handlers.recommendations === 'function') return true;
      }
    }
    return false;
  }

  async fetchRecommendations(
    track: Track,
    options?: { continuation?: RecommendationCursor | null; limit?: number },
  ): Promise<RecommendationsPageResult> {
    const cursor = options?.continuation;
    const owner = track.pluginId;
    const entries = [...this.active.entries()];
    if (owner) entries.sort(([left], [right]) => Number(right === owner) - Number(left === owner));

    const trackPayload = this.toPluginTrackPayload(track);
    const identity = {
      canonicalId: trackPayload.id,
      ...(track.extras?.isrc ? { isrc: track.extras.isrc } : {}),
      identifiers: trackPayload.extras,
    };

    for (const [pluginId, st] of entries) {
      if (cursor && pluginId !== cursor.pluginId) continue;
      for (const [catalogId, handlers] of st.catalogProviders) {
        if (cursor && catalogId !== cursor.catalogId) continue;
        if (typeof handlers.recommendations !== 'function') continue;
        try {
          const raw = (await handlers.recommendations({
            identity,
            track: trackPayload,
            continuation: cursor?.token ?? null,
            limit: Math.min(100, Math.max(1, options?.limit ?? 25)),
          })) as { tracks?: RawPluginTrack[]; continuation?: string | null } | null;
          if (this.active.get(pluginId) !== st) break;
          const candidates = (Array.isArray(raw?.tracks) ? raw.tracks : [])
            .map((candidate) => mapRawTrack(candidate, pluginId))
            .filter((candidate): candidate is Track => Boolean(candidate));
          const seedId = owner ? 'plugin:' + owner + ':' + trackPayload.id : track.id;
          const tracks = freshRadioTracks(candidates, [{ ...track, id: seedId }]);
          const token = raw?.continuation;
          const continuation = typeof token === 'string' && token.trim() && token.length <= 16384 && token !== cursor?.token
            ? { pluginId, catalogId, token }
            : null;
          if (tracks.length || continuation) return { tracks, continuation };
        } catch (err) {
          this.log(pluginId, 'warn', `Recommendations failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }

    return { tracks: [], continuation: null };
  }

  hasService(name: string, preferredPluginId?: string | null): boolean {
    if (preferredPluginId) {
      const st = this.active.get(preferredPluginId);
      if (st?.services.has(name)) return true;
    }
    for (const st of this.active.values()) {
      if (st.services.has(name)) return true;
    }
    return false;
  }

  async callPluginService<T = Record<string, unknown>>(
    name: string,
    request: unknown,
    preferredPluginId?: string | null,
  ): Promise<T | null> {
    const ordered: Array<[string, ActivePluginState]> = [];
    if (preferredPluginId && this.active.has(preferredPluginId)) {
      ordered.push([preferredPluginId, this.active.get(preferredPluginId)!]);
    }
    for (const entry of this.active.entries()) {
      if (entry[0] !== preferredPluginId) ordered.push(entry);
    }

    for (const [pluginId, st] of ordered) {
      const svc = st.services.get(name);
      if (!svc) continue;
      try {
        const res = (await svc(request)) as T | null | undefined;
        if (res && typeof res === 'object' && Object.keys(res as Record<string, unknown>).length > 0) {
          return res;
        }
      } catch (err) {
        this.log(pluginId, 'warn', `Service "${name}" failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return null;
  }

  private toPluginTrackPayload(track: Track) {
    const storedId = track.providerTrackId || track.id;
    const id = track.pluginId ? providerTrackId(storedId, track.pluginId) : storedId;
    return {
      id,
      providerTrackId: id,
      title: track.title,
      artist: track.artist,
      album: track.album,
      duration: track.durationMs,
      durationMs: track.durationMs,
      durationMillis: track.durationMs,
      artwork: track.artworkUrl || '',
      extras: {
        ...(track.extras ?? {}),
        ...(track.pluginId ? { pluginOwner: track.pluginId } : {}),
        ...(track.pluginId ? { providerTrackId: id } : {}),
      },
    };
  }

  async resolveVideoCanvas(track: Track, maxHeight = 720): Promise<PluginVideoCanvasResult | null> {
    const payload = { track: this.toPluginTrackPayload(track), maxHeight, allowSabr: false };
    const videoCanvas = await this.callPluginService<PluginVideoCanvasResult>(
      'artwork.video-canvas/v1',
      payload,
      track.pluginId,
    );
    if (videoCanvas?.url && /^https:\/\//i.test(videoCanvas.url)) return videoCanvas;

    const genericCanvas = await this.callPluginService<PluginVideoCanvasResult>(
      'artwork.canvas/v1',
      payload,
      track.pluginId,
    );
    if (genericCanvas?.url && /^https:\/\//i.test(genericCanvas.url)) return genericCanvas;
    return null;
  }

  async resolvePlaybackVideo(track: Track, maxHeight?: number): Promise<PluginPlaybackVideoResult | null> {
    const preferredCodecs: string[] = [];
    if (typeof document !== 'undefined') {
      try {
        const probe = document.createElement('video');
        if (probe.canPlayType('video/mp4; codecs="avc1.640028"')) preferredCodecs.push('avc1');
        if (probe.canPlayType('video/webm; codecs="vp9"')) preferredCodecs.push('vp9', 'vp09');
        if (probe.canPlayType('video/mp4; codecs="av01.0.08M.08"')) preferredCodecs.push('av01');
      } catch {
        // Ignore probe error
      }
    }
    const payload = {
      track: this.toPluginTrackPayload(track),
      ...(maxHeight ? { maxHeight } : {}),
      ...(preferredCodecs.length > 0 ? { preferredCodecs } : {}),
      allowSabr: false,
      allowHls: true,
    };
    const res = await this.callPluginService<PluginPlaybackVideoResult>('playback.video/v1', payload, track.pluginId);
    if (res?.url && /^https:\/\//i.test(res.url)) return res;
    return null;
  }

  async resolvePluginMetadata(track: Track): Promise<Partial<Track> | null> {
    const ordered: Array<[string, ActivePluginState]> = [];
    if (track.pluginId && this.active.has(track.pluginId)) {
      ordered.push([track.pluginId, this.active.get(track.pluginId)!]);
    }
    for (const entry of this.active.entries()) {
      if (entry[0] !== track.pluginId) ordered.push(entry);
    }

    const request = {
      identity: {
        canonicalId: track.providerTrackId || track.id,
        identifiers: {
          ...(track.extras ?? {}),
          ...(track.pluginId ? { pluginOwner: track.pluginId } : {}),
        },
      },
    };

    for (const [pluginId, st] of ordered) {
      for (const [providerId, fn] of st.metadataSources.entries()) {
        try {
          const res = (await fn(request)) as {
            fields?: { title?: string; artist?: string; album?: string; duration?: number; artwork?: string };
          } | null;
          if (!res?.fields) continue;
          const patch: Partial<Track> = {};
          if (!track.title && typeof res.fields.title === 'string' && res.fields.title.trim()) patch.title = res.fields.title.trim();
          if ((!track.artist || track.artist === 'Unknown Artist') && typeof res.fields.artist === 'string' && res.fields.artist.trim()) {
            patch.artist = res.fields.artist.trim();
          }
          if (!track.album && typeof res.fields.album === 'string' && res.fields.album.trim()) patch.album = res.fields.album.trim();
          if ((!track.durationMs || track.durationMs <= 0) && typeof res.fields.duration === 'number' && res.fields.duration > 0) {
            patch.durationMs = Math.round(res.fields.duration);
          }
          if (!track.artworkUrl && typeof res.fields.artwork === 'string' && res.fields.artwork.trim()) {
            patch.artworkUrl = res.fields.artwork.trim();
          }
          if (Object.keys(patch).length > 0) return patch;
        } catch (err) {
          this.log(pluginId, 'warn', `Metadata (${providerId}) failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
    return null;
  }

  async fetchLibraryForPlugin(
    pluginId: string,
    options?: { continuation?: string | null; likedSongsOnly?: boolean },
  ): Promise<LibraryPageResult> {
    const st = this.active.get(pluginId);
    if (!st) return { items: [], continuation: null, complete: true };
    const language = navigator.language || 'en-US';
    const country = language.split('-')[1] || 'US';

    for (const handlers of st.catalogProviders.values()) {
      if (typeof handlers.library !== 'function') continue;
      const raw = (await handlers.library({
        language,
        country,
        continuation: options?.continuation ?? null,
        likedSongsOnly: Boolean(options?.likedSongsOnly),
      })) as { items?: Array<Record<string, unknown>>; continuation?: string | null; complete?: boolean } | null;

      const items: HomeShelfItem[] = [];
      for (const item of raw?.items ?? []) {
        if (!item || typeof item !== 'object') continue;
        if (item.track) {
          const track = mapRawTrack(item.track as RawPluginTrack, pluginId);
          if (track) items.push({ track });
        } else if (item.album) {
          const album = mapRawAlbum(item.album as Record<string, unknown>, pluginId);
          if (album) items.push({ album });
        } else if (item.artist) {
          const artist = mapRawArtist(item.artist as Record<string, unknown>, pluginId);
          if (artist) items.push({ artist });
        } else if (item.playlist) {
          const playlist = mapRawPlaylist(item.playlist as Record<string, unknown>, pluginId);
          if (playlist) items.push({ playlist });
        }
      }
      return {
        items,
        continuation: typeof raw?.continuation === 'string' ? raw.continuation : null,
        complete: Boolean(raw?.complete ?? !raw?.continuation),
      };
    }

    return { items: [], continuation: null, complete: true };
  }

  async loginPlugin(pluginId: string, values: Record<string, string>): Promise<PluginLoginState> {
    const st = this.active.get(pluginId);
    if (!st?.loginConfig?.login) throw new Error('Plugin does not support login');
    this.httpGetCache.clear();
    let result: (PluginLoginState & { error?: string; message?: string }) | undefined;
    try {
      result = (await st.loginConfig.login({ values, ...values })) as
        | (PluginLoginState & { error?: string; message?: string })
        | undefined;
    } catch (err) {
      this.notify();
      throw err;
    }
    if (result && typeof result === 'object' && 'loggedIn' in result) {
      st.loginState = { loggedIn: Boolean(result.loggedIn), accountName: result.accountName };
    }
    if (!st.loginState.loggedIn) {
      this.notify();
      const detail =
        (result && typeof result.error === 'string' && result.error.trim()) ||
        (result && typeof result.message === 'string' && result.message.trim()) ||
        '';
      throw new Error(detail || 'Could not verify credentials. Please check your session and try again.');
    }
    // Persist local session values in isolated plugin storage for auto-restore
    const stored = await storageDb.getPluginStorage(pluginId);
    stored.__metrofuse_web_session = values;
    await storageDb.savePluginStorage(pluginId, stored);
    this.notify();
    return st.loginState;
  }

  async logoutPlugin(pluginId: string): Promise<void> {
    this.httpGetCache.clear();
    const st = this.active.get(pluginId);
    if (st?.loginConfig?.logout) await st.loginConfig.logout();
    if (st) st.loginState = { loggedIn: false };
    const stored = await storageDb.getPluginStorage(pluginId);
    delete stored.__metrofuse_web_session;
    await storageDb.savePluginStorage(pluginId, stored);
    this.notify();
  }

  getError(pluginId: string): string | undefined {
    return this.errors.get(pluginId);
  }

  isRunning(pluginId: string): boolean {
    return this.active.has(pluginId);
  }

  getUiContributions(point?: string): PluginUiContribution[] {
    const out: PluginUiContribution[] = [];
    for (const state of this.active.values()) {
      for (const contrib of state.uiContributions.values()) {
        if (!point || contrib.point === point) out.push(contrib);
      }
    }
    return out;
  }

  async invokeAction(pluginId: string, actionId: string, value?: unknown) {
    const state = this.active.get(pluginId);
    const fn = state?.actions.get(actionId);
    if (!fn) return;
    try {
      await fn(value);
      this.notify();
    } catch (err) {
      this.log(pluginId, 'error', `Action "${actionId}" failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  emitEvent(event: string, payload: unknown) {
    const listeners = this.eventListeners.get(event);
    if (!listeners) return;
    for (const fn of listeners) {
      try {
        fn(payload);
      } catch {
        // Isolate plugin event errors
      }
    }
  }

  async hydrateFromStorage() {
    const records = await storageDb.getAllPlugins();
    for (const record of records) {
      this.installed.set(record.id, record);
      if (record.enabled) {
        await this.activate(record.id);
      }
    }
    this.notify();
  }

  async installFromBuffer(
    buffer: ArrayBuffer,
    meta?: { sourceUrl?: string; expectedSha256?: string },
  ): Promise<InstalledPluginRecord> {
    const record = await unpackMfpArchive(buffer, meta);
    if (this.active.has(record.id)) {
      await this.deactivate(record.id);
    }
    this.installed.set(record.id, record);
    await storageDb.savePlugin(record);
    if (record.enabled) {
      await this.activate(record.id);
    }
    this.notify();
    return record;
  }

  async setEnabled(pluginId: string, enabled: boolean) {
    const record = this.installed.get(pluginId);
    if (!record) return;
    const updated = { ...record, enabled };
    this.installed.set(pluginId, updated);
    await storageDb.savePlugin(updated);
    if (enabled) {
      await this.activate(pluginId);
      this.emitEvent('plugin_enabled', { pluginId });
    } else {
      await this.deactivate(pluginId);
      this.emitEvent('plugin_disabled', { pluginId });
    }
    this.notify();
  }

  async uninstall(pluginId: string) {
    await this.deactivate(pluginId);
    this.installed.delete(pluginId);
    this.errors.delete(pluginId);
    await storageDb.deletePlugin(pluginId);
    this.notify();
  }

  async getPluginSettings(pluginId: string): Promise<Record<string, unknown>> {
    const record = this.installed.get(pluginId);
    const saved = await storageDb.getPluginSettings(pluginId);
    const merged: Record<string, unknown> = {};
    for (const def of record?.manifest.settings ?? []) {
      merged[def.key] = def.key in saved ? saved[def.key] : def.default;
    }
    return { ...merged, ...saved };
  }

  async setPluginSetting(pluginId: string, key: string, value: unknown) {
    const current = await this.getPluginSettings(pluginId);
    current[key] = value;
    await storageDb.savePluginSettings(pluginId, current);
    this.notify();
  }

  private buildModuleUrls(files: Record<string, string>, entryPath: string): { entryUrl: string; blobUrls: string[] } {
    const cache = new Map<string, string>();
    const blobUrls: string[] = [];

    const compileFile = (filePath: string, stack = new Set<string>()): string => {
      const normalized = normalizePath(filePath);
      const cached = cache.get(normalized);
      if (cached) return cached;
      if (stack.has(normalized)) {
        throw new Error(`Circular ES module import detected: ${normalized}`);
      }
      const source = files[normalized];
      if (source === undefined) {
        throw new Error(`Missing plugin module "${normalized}"`);
      }
      stack.add(normalized);

      const rewritten = source.replace(
        /(\b(?:import|export)\s+(?:[^'"]*?\s+from\s+)?)(['"])(\.[^'"]+)\2/g,
        (full, prefix: string, quote: string, spec: string) => {
          let resolved = resolveRelativePath(normalized, spec);
          if (!files[resolved] && files[`${resolved}.js`]) resolved = `${resolved}.js`;
          if (!files[resolved] && files[`${resolved}/index.js`]) resolved = `${resolved}/index.js`;
          if (!files[resolved]) return full;
          const depUrl = compileFile(resolved, stack);
          return `${prefix}${quote}${depUrl}${quote}`;
        },
      );

      stack.delete(normalized);
      const url = URL.createObjectURL(new Blob([rewritten], { type: 'text/javascript' }));
      cache.set(normalized, url);
      blobUrls.push(url);
      return url;
    };

    const entryUrl = compileFile(entryPath);
    return { entryUrl, blobUrls };
  }

  private createHostContext(record: InstalledPluginRecord, state: ActivePluginState) {
    const pluginId = record.id;

    return {
      audioSource: (id: string, capabilities: unknown, resolve: (req: unknown) => Promise<AudioResolveResult>) => {
        if (typeof resolve === 'function') {
          const caps = capabilities && typeof capabilities === 'object' ? (capabilities as Record<string, unknown>) : {};
          const codecs = Array.isArray(caps.codecs) ? caps.codecs.map(String) : [];
          const formats = Array.isArray(caps.formats) ? caps.formats.map(String) : [];
          const lossless =
            caps.lossless === true ||
            codecs.some((c) => /flac|alac|wav|pcm/i.test(c)) ||
            formats.some((f) => /flac|alac|wav|pcm/i.test(f));
          // Seed initial speed estimate if a plugin declares avgResolveMs / estimatedLatencyMs and none measured yet.
          const declaredMs = Number(caps.avgResolveMs ?? caps.estimatedLatencyMs);
          if (Number.isFinite(declaredMs) && declaredMs > 0 && declaredMs < 60_000 && !this.audioSpeeds[pluginId]) {
            this.audioSpeeds[pluginId] = Math.round(declaredMs);
          }
          state.audioSources.set(id, { resolve, lossless, codecs });
        }
      },
      audio: (id: string, resolve: (req: unknown) => Promise<AudioResolveResult>) => {
        if (typeof resolve === 'function') state.audioSources.set(id, { resolve, lossless: false, codecs: [] });
      },
      metadataSource: (id: string, resolve: (req: unknown) => Promise<unknown>) => {
        if (typeof resolve === 'function') state.metadataSources.set(id, resolve);
      },
      metadata: (resolve: (req: unknown) => Promise<unknown>) => {
        if (typeof resolve === 'function') state.metadataSources.set(`${pluginId}.metadata`, resolve);
      },
      lyrics: (id: string, resolve: (req: unknown) => Promise<unknown>) => {
        if (typeof resolve === 'function') state.lyricsProviders.set(id, resolve);
      },
      search: (id: string, searchFn: (req: unknown) => Promise<unknown>) => {
        if (typeof searchFn === 'function') state.searchProviders.set(id, searchFn);
      },
      catalog: (
        id: string,
        handlers: {
          album?: (id: string) => Promise<unknown>;
          artist?: (id: string) => Promise<unknown>;
          playlist?: (id: string) => Promise<unknown>;
          library?: (req: unknown) => Promise<unknown>;
          recommendations?: (req: unknown) => Promise<unknown>;
          supportsLikedSongs?: boolean;
          supportsSongVotes?: boolean;
          setSongVote?: (req: { trackId: string; vote: TrackVote }) => Promise<boolean>;
        },
      ) => {
        state.catalogProviders.set(id, handlers);
      },
      home: (discoverFn: (req: { language?: string; country?: string; continuation?: string | null }) => Promise<unknown>) => {
        if (typeof discoverFn === 'function') state.homeProviders.push(discoverFn);
      },
      login: (config: ActivePluginState['loginConfig']) => {
        state.loginConfig = config;
      },
      loginState: (nextState: PluginLoginState) => {
        state.loginState = {
          loggedIn: Boolean(nextState?.loggedIn),
          accountName: nextState?.accountName,
        };
        this.notify();
      },
      service: (name: string, callback: (req: unknown) => Promise<unknown>) => {
        if (typeof callback === 'function') state.services.set(name, callback);
      },
      call: async (name: string, request: unknown) => {
        if (name === 'catalog.match/v1') {
          return matchCatalogCandidates(request as Parameters<typeof matchCatalogCandidates>[0]);
        }
        if (name === 'attestation.botguard/v1') {
          return mintBotGuardAttestation(request as BotGuardAttestationRequest);
        }
        for (const activeState of this.active.values()) {
          const svc = activeState.services.get(name);
          if (svc) return svc(request);
        }
        throw new Error(`Service "${name}" is not available`);
      },
      action: (id: string, callback: (value?: unknown) => Promise<unknown> | unknown) => {
        if (typeof callback === 'function') state.actions.set(id, callback);
      },
      ui: (point: string, tree: PluginUiNode, layer: 'REPLACE' | 'BEFORE' | 'AFTER' = 'AFTER') => {
        state.uiContributions.set(point, { pluginId, point, layer, tree });
        this.notify();
      },
      patch: (id: string, props: Record<string, unknown>) => {
        for (const [pt, contrib] of state.uiContributions.entries()) {
          state.uiContributions.set(pt, { ...contrib, tree: patchUiNode(contrib.tree, id, props) });
        }
        this.notify();
      },
      on: (event: string, callback: (payload: unknown) => void) => {
        if (!this.eventListeners.has(event)) this.eventListeners.set(event, new Set());
        this.eventListeners.get(event)!.add(callback);
        const unsub = () => this.eventListeners.get(event)?.delete(callback);
        state.unsubscribers.push(unsub);
        return unsub;
      },
      emit: async (event: string, payload: unknown) => {
        this.emitEvent(event, payload);
      },
      log: (message: unknown) => {
        this.log(pluginId, 'info', typeof message === 'string' ? message : JSON.stringify(message));
      },
      locale: () => {
        const rawLang = (typeof navigator !== 'undefined' && navigator.language) || 'en-US';
        let language = 'en';
        let country = 'US';
        try {
          const parsed = new Intl.Locale(rawLang);
          if (parsed.language) language = parsed.language.toLowerCase();
          if (parsed.region) country = parsed.region.toUpperCase();
        } catch {
          const parts = rawLang.split('-');
          if (parts[0]) language = parts[0].toLowerCase();
          const region = parts.slice(1).find((p) => /^[A-Za-z]{2}$/.test(p));
          if (region) country = region.toUpperCase();
        }
        let timeZone = 'UTC';
        try {
          timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
        } catch {
          // Ignore Intl error
        }
        return { language, country, timeZone };
      },
      http: async (req: {
        url: string;
        method?: string;
        headers?: Record<string, string>;
        body?: string;
        bodyEncoding?: 'utf-8' | 'base64';
        responseType?: 'text' | 'utf-8' | 'base64';
        followRedirects?: boolean;
        maxBytes?: number;
        timeoutMs?: number;
      }): Promise<HostHttpEnvelope> => {
        const method = (req.method || 'GET').toUpperCase();
        const hdrEntries = Object.entries(req.headers || {})
          .map(([k, v]) => [k.toLowerCase(), v] as const)
          .sort(([a], [b]) => a.localeCompare(b));
        const hasAuth = hdrEntries.some(([k]) => k === 'cookie' || k === 'authorization');
        const followRedirects = req.followRedirects === true;
        const isTimeEndpoint = /\/api\/server-time\b/i.test(req.url);
        const canCacheGet = method === 'GET' && !hasAuth && !isTimeEndpoint;
        const cacheKey = `${method}|${req.url}|${req.body || ''}|${req.responseType || 'text'}|${followRedirects ? '1' : '0'}|${JSON.stringify(hdrEntries)}`;

        // Short TTL client cache for public GET bootstrap requests (sw.js_data, player.js, etc.)
        if (canCacheGet) {
          const hit = this.httpGetCache.get(cacheKey);
          if (hit && hit.exp > Date.now()) return hit.value;
          const existing = this.httpInflight.get(cacheKey);
          if (existing) return existing;
        }

        const reqPromise = (async () => {
          const res = await fetch(getProxyEndpoint(), {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              url: req.url,
              method,
              headers: req.headers || {},
              body: req.body,
              bodyEncoding: req.bodyEncoding,
              responseType: req.responseType,
              followRedirects,
              maxBytes: req.maxBytes ?? 2 * 1024 * 1024,
              timeoutMs: req.timeoutMs ?? 12000,
            }),
          });
          if (!res.ok) {
            const text = await res.text();
            throw new Error(`Proxy HTTP ${res.status}: ${text}`);
          }
          const envelope = (await res.json()) as HostHttpEnvelope;
          const bodySize = typeof envelope.body === 'string' ? envelope.body.length : 0;
          if (canCacheGet && envelope.status === 200 && bodySize <= 512 * 1024) {
            const now = Date.now();
            for (const [k, v] of this.httpGetCache) {
              if (v.exp <= now) this.httpGetCache.delete(k);
            }
            this.httpGetCache.set(cacheKey, { exp: now + 90_000, value: envelope });
            while (this.httpGetCache.size > 60) {
              const oldest = this.httpGetCache.keys().next().value;
              if (!oldest) break;
              this.httpGetCache.delete(oldest);
            }
          }
          return envelope;
        })().finally(() => {
          if (canCacheGet) this.httpInflight.delete(cacheKey);
        });

        if (canCacheGet) this.httpInflight.set(cacheKey, reqPromise);
        return reqPromise;
      },
      text: async (
        url: string,
        options?: { headers?: Record<string, string>; maxBytes?: number; timeoutMs?: number },
      ): Promise<string> => {
        const res = await fetch(getProxyEndpoint(), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            url,
            method: 'GET',
            headers: options?.headers || {},
            followRedirects: true,
            maxBytes: options?.maxBytes ?? 2 * 1024 * 1024,
            timeoutMs: options?.timeoutMs ?? 12000,
          }),
        });
        if (!res.ok) throw new Error(`Proxy HTTP ${res.status}`);
        const envelope = (await res.json()) as HostHttpEnvelope;
        if (envelope.status < 200 || envelope.status >= 300) {
          const err = new Error(`HTTP ${envelope.status}`) as Error & { status?: number };
          err.status = envelope.status;
          throw err;
        }
        return envelope.body;
      },
      json: async (
        url: string,
        options?: { headers?: Record<string, string>; maxBytes?: number; timeoutMs?: number },
      ): Promise<unknown> => {
        const res = await fetch(getProxyEndpoint(), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            url,
            method: 'GET',
            headers: options?.headers || {},
            followRedirects: true,
            maxBytes: options?.maxBytes ?? 2 * 1024 * 1024,
            timeoutMs: options?.timeoutMs ?? 12000,
          }),
        });
        if (!res.ok) throw new Error(`Proxy HTTP ${res.status}`);
        const envelope = (await res.json()) as HostHttpEnvelope;
        if (envelope.status < 200 || envelope.status >= 300) {
          const err = new Error(`HTTP ${envelope.status}`) as Error & { status?: number };
          err.status = envelope.status;
          throw err;
        }
        return envelope.body ? JSON.parse(envelope.body) : {};
      },
      bytes: async (
        url: string,
        options?: { method?: string; headers?: Record<string, string>; body?: string; bodyEncoding?: 'utf-8' | 'base64'; maxBytes?: number; timeoutMs?: number; allowError?: boolean },
      ): Promise<Uint8Array> => {
        const res = await fetch(getProxyEndpoint(), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            url,
            method: (options?.method || 'GET').toUpperCase(),
            headers: options?.headers || {},
            body: options?.body,
            bodyEncoding: options?.bodyEncoding,
            responseType: 'base64',
            followRedirects: true,
            maxBytes: options?.maxBytes ?? 8 * 1024 * 1024,
            timeoutMs: options?.timeoutMs ?? 15000,
          }),
        });
        if (!res.ok) throw new Error(`Proxy HTTP ${res.status}`);
        const envelope = (await res.json()) as HostHttpEnvelope;
        if ((envelope.status < 200 || envelope.status >= 300) && !options?.allowError) {
          const err = new Error(`HTTP ${envelope.status}`) as Error & { status?: number };
          err.status = envelope.status;
          throw err;
        }
        return base64ToUint8(envelope.body);
      },
      readAssetBytes: async (path: string): Promise<Uint8Array> => {
        const clean = normalizePath(path);
        const bin = record.binaryFiles?.[clean];
        if (bin != null) return base64ToUint8(bin);
        const text = record.files[clean];
        if (text != null) return new TextEncoder().encode(text);
        throw new Error(`Asset not found: ${clean}`);
      },
      wasm: Object.freeze({
        load: async (path: string) => {
          const clean = normalizePath(path);
          const bin = record.binaryFiles?.[clean];
          if (bin == null) throw new Error(`WASM module not found: ${clean}`);
          if (state.wasmInstances.size >= 8) throw new Error('WASM instance limit (8) exceeded');
          const bytes = base64ToUint8(bin);
          const bufferCopy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
          const compiled = await WebAssembly.compile(bufferCopy);
          const instance = await WebAssembly.instantiate(compiled, {});
          const handle = `wasm-${++this.wasmSeq}`;
          state.wasmInstances.set(handle, instance);
          const getMem = () => {
            const mem = instance.exports.memory;
            if (!(mem instanceof WebAssembly.Memory)) throw new Error('WASM module has no exported memory');
            return mem;
          };
          return Object.freeze({
            exports: () =>
              Object.entries(instance.exports)
                .filter(([, value]) => typeof value === 'function')
                .map(([name]) => name),
            call: (fnName: string, ...args: number[]) => {
              const fn = instance.exports[fnName];
              if (typeof fn !== 'function') throw new Error(`Missing WASM export: ${fnName}`);
              const out = (fn as (...a: number[]) => unknown)(...args);
              return out === undefined ? null : out;
            },
            memorySize: () => {
              const mem = instance.exports.memory;
              return mem instanceof WebAssembly.Memory ? mem.buffer.byteLength : 0;
            },
            readMemory: (offset: number, length: number) => {
              const mem = getMem();
              return uint8ToBase64(new Uint8Array(mem.buffer, offset, length));
            },
            readBytes: (offset: number, length: number) => {
              const mem = getMem();
              return new Uint8Array(mem.buffer.slice(offset, offset + length));
            },
            writeMemory: (offset: number, data: Uint8Array | string) => {
              const mem = getMem();
              const raw = typeof data === 'string' ? base64ToUint8(data) : data;
              new Uint8Array(mem.buffer).set(raw, offset);
            },
            dispose: () => {
              state.wasmInstances.delete(handle);
            },
          });
        },
      }),
      openByteStream: (spec: {
        size?: number | null;
        mimeType?: string;
        read: (offset: number, length: number) => Promise<Uint8Array | string | null> | Uint8Array | string | null;
        close?: () => Promise<void> | void;
      }) => {
        if (!spec || typeof spec.read !== 'function') {
          throw new Error('openByteStream requires a read(offset, length) function');
        }
        const locator = `metrofuse-stream://${pluginId}/${++this.streamSeq}`;
        state.byteStreams.set(locator, {
          size: typeof spec.size === 'number' && Number.isFinite(spec.size) && spec.size >= 0 ? spec.size : null,
          mimeType: spec.mimeType,
          read: spec.read,
          close: spec.close,
        });
        return locator;
      },
      closeByteStream: (locator: string) => {
        const entry = state.byteStreams.get(locator);
        state.byteStreams.delete(locator);
        if (entry?.close) Promise.resolve(entry.close()).catch(() => {});
      },
      storage: {
        get: async (key: string) => {
          const data = await storageDb.getPluginStorage(pluginId);
          return data[key] ?? null;
        },
        set: async (key: string, value: unknown) => {
          const data = await storageDb.getPluginStorage(pluginId);
          if (!(key in data) && Object.keys(data).length >= 1024) {
            throw new Error('Plugin storage limit (1024 keys) exceeded');
          }
          data[key] = value;
          if (JSON.stringify(data).length > 1024 * 1024) {
            throw new Error('Plugin storage size limit (1 MiB) exceeded');
          }
          await storageDb.savePluginStorage(pluginId, data);
        },
        remove: async (key: string) => {
          const data = await storageDb.getPluginStorage(pluginId);
          delete data[key];
          await storageDb.savePluginStorage(pluginId, data);
        },
      },
      settings: {
        all: async () => this.getPluginSettings(pluginId),
        get: async (key: string) => {
          const all = await this.getPluginSettings(pluginId);
          return all[key];
        },
        set: async (key: string, value: unknown) => {
          await this.setPluginSetting(pluginId, key, value);
        },
      },
      playerState: () => {
        const s = this.bridge?.getState();
        return {
          currentTrack: s?.currentTrack ?? null,
          playing: s?.isPlaying ?? false,
          positionMs: s?.positionMs ?? 0,
          durationMs: s?.durationMs ?? 0,
          queue: s?.queue ?? [],
        };
      },
      playerCapabilities: () => ['play', 'pause', 'toggle', 'next', 'previous', 'stop', 'seek', 'volume'],
      player: async (command: string, value?: unknown) => {
        await this.bridge?.command(command, value);
      },
      playTracks: async (tracks: RawPluginTrack[], startIndex = 0) => {
        const mapped = tracks.map((t) => mapRawTrack(t, pluginId)).filter((t): t is Track => Boolean(t));
        if (mapped.length > 0) await this.bridge?.playTracks(mapped, startIndex);
      },
      addToQueue: async (tracks: RawPluginTrack[]) => {
        const mapped = tracks.map((t) => mapRawTrack(t, pluginId)).filter((t): t is Track => Boolean(t));
        if (mapped.length > 0) await this.bridge?.addToQueue(mapped);
      },
      track: (identity: { canonicalId?: string }) => {
        return identity?.canonicalId ? this.bridge?.lookupTrack(identity.canonicalId) ?? null : null;
      },
    };
  }

  private async activate(pluginId: string) {
    const record = this.installed.get(pluginId);
    if (!record) return;
    this.errors.delete(pluginId);

    const state: ActivePluginState = {
      record,
      blobUrls: [],
      streamBlobUrls: [],
      wasmInstances: new Map(),
      byteStreams: new Map(),
      audioSources: new Map(),
      metadataSources: new Map(),
      lyricsProviders: new Map(),
      searchProviders: new Map(),
      catalogProviders: new Map(),
      homeProviders: [],
      actions: new Map(),
      services: new Map(),
      uiContributions: new Map(),
      unsubscribers: [],
      loginState: { loggedIn: false },
    };

    try {
      const { entryUrl, blobUrls } = this.buildModuleUrls(record.files, record.manifest.script);
      state.blobUrls = blobUrls;

      const host = this.createHostContext(record, state);
      const g = globalThis as unknown as Record<string, unknown>;
      const prevPlugin = g.plugin;
      const prevDefinePlugin = g.definePlugin;

      let definedSpec: Record<string, unknown> | null = null;
      g.plugin = undefined;
      g.definePlugin = (spec: Record<string, unknown>) => {
        definedSpec = spec;
      };

      try {
        await import(/* @vite-ignore */ entryUrl);
        const exported = g.plugin as { init?: (h: unknown) => Promise<void> | void; dispose?: () => void } | undefined;

        if (definedSpec) {
          const spec = definedSpec as {
            setup?: (h: unknown) => Promise<void> | void;
            dispose?: () => void;
            search?: Record<string, (req: unknown) => Promise<unknown>>;
            audioSources?: Record<string, { capabilities?: unknown; resolve: (req: unknown) => Promise<AudioResolveResult> }>;
            catalog?: Record<string, ActivePluginState['catalogProviders'] extends Map<string, infer V> ? V : never>;
            lyrics?: Record<string, (req: unknown) => Promise<unknown>>;
            metadataSources?: Record<string, (req: unknown) => Promise<unknown>>;
            home?: (req: { language?: string; country?: string; continuation?: string | null }) => Promise<unknown>;
          };
          if (spec.setup) await spec.setup(host);
          if (spec.search) Object.entries(spec.search).forEach(([k, fn]) => host.search(k, fn));
          if (spec.audioSources) {
            Object.entries(spec.audioSources).forEach(([k, def]) => host.audioSource(k, def.capabilities, def.resolve));
          }
          if (spec.catalog) Object.entries(spec.catalog).forEach(([k, def]) => host.catalog(k, def));
          if (spec.lyrics) Object.entries(spec.lyrics).forEach(([k, fn]) => host.lyrics(k, fn));
          if (spec.metadataSources) Object.entries(spec.metadataSources).forEach(([k, fn]) => host.metadataSource(k, fn));
          if (spec.home) host.home(spec.home);
          state.dispose = spec.dispose;
        } else if (exported && typeof exported.init === 'function') {
          await exported.init(host);
          state.dispose = exported.dispose ? () => exported.dispose!() : undefined;
        } else {
          throw new Error('Plugin entrypoint did not register globalThis.plugin.init(host) or definePlugin(...)');
        }
      } finally {
        g.plugin = prevPlugin;
        g.definePlugin = prevDefinePlugin;
      }

      this.active.set(pluginId, state);
      this.log(pluginId, 'info', `Activated ${record.manifest.name} v${record.manifest.version}`);

      // Restore saved login session if present
      if (state.loginConfig?.login) {
        try {
          const stored = await storageDb.getPluginStorage(pluginId);
          const savedSession = stored.__metrofuse_web_session as Record<string, string> | undefined;
          if (savedSession && Object.keys(savedSession).length > 0) {
            const res = (await state.loginConfig.login({ values: savedSession, ...savedSession })) as PluginLoginState | undefined;
            if (res && typeof res === 'object' && 'loggedIn' in res) {
              state.loginState = { loggedIn: Boolean(res.loggedIn), accountName: res.accountName };
              this.notify();
            }
          }
        } catch (err) {
          this.log(pluginId, 'warn', `Session restore failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    } catch (err) {
      for (const entry of state.byteStreams.values()) {
      try {
        await entry.close?.();
      } catch {
        // Ignore stream cleanup errors
      }
    }
    state.byteStreams.clear();
    state.wasmInstances.clear();
    for (const u of state.streamBlobUrls) URL.revokeObjectURL(u);
    for (const u of state.blobUrls) URL.revokeObjectURL(u);
      const msg = err instanceof Error ? err.message : String(err);
      this.errors.set(pluginId, msg);
      this.log(pluginId, 'error', `Activation failed: ${msg}`);
    }
  }

  private async deactivate(pluginId: string) {
    const state = this.active.get(pluginId);
    if (!state) return;
    this.active.delete(pluginId);
    this.httpGetCache.clear();
    for (const unsub of state.unsubscribers) unsub();
    try {
      await state.dispose?.();
    } catch {
      // Ignore cleanup errors
    }
    for (const entry of state.byteStreams.values()) {
      try {
        await entry.close?.();
      } catch {
        // Ignore stream cleanup errors
      }
    }
    state.byteStreams.clear();
    state.wasmInstances.clear();
    for (const u of state.streamBlobUrls) URL.revokeObjectURL(u);
    for (const u of state.blobUrls) URL.revokeObjectURL(u);
    this.log(pluginId, 'info', `Deactivated ${state.record.manifest.name}`);
  }

  async searchForPlugin(pluginId: string, query: string, limit = 25): Promise<SearchResults> {
    const aggregated: SearchResults = { tracks: [], albums: [], artists: [], playlists: [] };
    const state = this.active.get(pluginId);
    if (!state) return aggregated;

    const tasks: Array<Promise<void>> = [];
    for (const [providerId, fn] of state.searchProviders.entries()) {
      tasks.push(
        fn({ query, limit })
          .then((res) => {
            const obj = (res ?? {}) as Record<string, unknown>;
            if (Array.isArray(obj.tracks)) {
              for (const t of obj.tracks as RawPluginTrack[]) {
                const mapped = mapRawTrack(t, pluginId);
                if (mapped) aggregated.tracks.push(mapped);
              }
            }
            if (Array.isArray(obj.albums)) {
              for (const a of obj.albums as Record<string, unknown>[]) {
                const mapped = mapRawAlbum(a, pluginId);
                if (mapped) aggregated.albums.push(mapped);
              }
            }
            if (Array.isArray(obj.artists)) {
              for (const ar of obj.artists as Record<string, unknown>[]) {
                const mapped = mapRawArtist(ar, pluginId);
                if (mapped) aggregated.artists.push(mapped);
              }
            }
            if (Array.isArray(obj.playlists)) {
              for (const pl of obj.playlists as Record<string, unknown>[]) {
                const mapped = mapRawPlaylist(pl, pluginId);
                if (mapped) aggregated.playlists.push(mapped);
              }
            }
          })
          .catch((err) => {
            this.log(pluginId, 'warn', `Search (${providerId}) failed: ${err instanceof Error ? err.message : String(err)}`);
          }),
      );
    }
    await Promise.allSettled(tasks);
    return aggregated;
  }

  async searchAll(query: string, limit = 20, preferredPluginId?: string | null): Promise<SearchResults> {
    const aggregated: SearchResults = { tracks: [], albums: [], artists: [], playlists: [] };
    const entries = Array.from(this.active.entries());
    if (preferredPluginId) {
      entries.sort(([a], [b]) => (a === preferredPluginId ? -1 : b === preferredPluginId ? 1 : 0));
    }

    const tasks: Array<Promise<void>> = [];
    for (const [pluginId, state] of entries) {
      for (const [providerId, fn] of state.searchProviders.entries()) {
        tasks.push(
          fn({ query, limit })
            .then((res) => {
              const obj = (res ?? {}) as Record<string, unknown>;
              if (Array.isArray(obj.tracks)) {
                for (const t of obj.tracks as RawPluginTrack[]) {
                  const mapped = mapRawTrack(t, pluginId);
                  if (mapped) aggregated.tracks.push(mapped);
                }
              }
              if (Array.isArray(obj.albums)) {
                for (const a of obj.albums as Record<string, unknown>[]) {
                  const mapped = mapRawAlbum(a, pluginId);
                  if (mapped) aggregated.albums.push(mapped);
                }
              }
              if (Array.isArray(obj.artists)) {
                for (const ar of obj.artists as Record<string, unknown>[]) {
                  const mapped = mapRawArtist(ar, pluginId);
                  if (mapped) aggregated.artists.push(mapped);
                }
              }
              if (Array.isArray(obj.playlists)) {
                for (const pl of obj.playlists as Record<string, unknown>[]) {
                  const mapped = mapRawPlaylist(pl, pluginId);
                  if (mapped) aggregated.playlists.push(mapped);
                }
              }
            })
            .catch((err) => {
              this.log(pluginId, 'warn', `Search (${providerId}) failed: ${err instanceof Error ? err.message : String(err)}`);
            }),
        );
      }
    }

    await Promise.allSettled(tasks);
    return aggregated;
  }

  async fetchHomeForPlugin(pluginId: string, continuation?: string | null): Promise<HomePageResult> {
    const state = this.active.get(pluginId);
    if (!state || state.homeProviders.length === 0) {
      throw new Error('Selected music frontend plugin is not active.');
    }
    const language = navigator.language || 'en-US';
    const country = language.split('-')[1] || 'US';

    const allShelves: HomeShelf[] = [];
    let nextContinuation: string | null = null;
    let lastError: unknown = null;

    for (const discover of state.homeProviders) {
      try {
        const raw = await discover({ language, country, continuation: continuation ?? undefined });
        const page = normalizeHomeResponse(raw, pluginId, state.record.manifest.name, state.record.manifest.home?.title);
        allShelves.push(...page.shelves);
        if (page.continuation && !nextContinuation) nextContinuation = page.continuation;
      } catch (err) {
        lastError = err;
        this.log(pluginId, 'warn', `Home discovery failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (allShelves.length === 0 && lastError) {
      throw lastError;
    }

    return { shelves: allShelves, continuation: nextContinuation };
  }

  async fetchHomeShelves(): Promise<HomeShelf[]> {
    const shelves: HomeShelf[] = [];
    for (const frontend of this.getHomeFrontends()) {
      try {
        const page = await this.fetchHomeForPlugin(frontend.pluginId);
        shelves.push(...page.shelves);
      } catch {
        // Already logged
      }
    }
    return shelves;
  }

  async resolveAudioStream(
    track: Track,
    preset: AudioQualityPreset = 'HIGH',
    excludePluginIds?: string[],
    onlyPluginIds?: string[],
  ): Promise<AudioResolveResult & { pluginId?: string }> {
    const excluded = new Set(excludePluginIds ?? []);
    const allowed = onlyPluginIds ? new Set(onlyPluginIds) : null;
    const query = {
      identity: {
        canonicalId: track.providerTrackId || track.id,
        identifiers: {
          ...(track.extras ?? {}),
          ...(track.pluginId ? { pluginOwner: track.pluginId } : {}),
        },
      },
      quality: { preset, lossless: false },
      configuration: {
        track: {
          title: track.title,
          artist: track.artist,
          album: track.album,
          durationMillis: track.durationMs,
        },
      },
    };

    const preferLossless = preset !== 'LOW' && preset !== 'MP4';
    const customRank = (id: string) => {
      const idx = this.audioPriority.indexOf(id);
      return idx >= 0 ? idx : Number.MAX_SAFE_INTEGER;
    };
    const providers: Array<{ state: ActivePluginState; providerId: string; resolve: (req: unknown) => Promise<AudioResolveResult>; lossless: boolean; ownerRank: number; priorityRank: number }> = [];
    for (const [id, st] of this.active.entries()) {
      if (excluded.has(id)) continue;
      if (allowed && !allowed.has(id)) continue;
      const ownerRank = id === track.pluginId ? 0 : 1;
      const priorityRank = customRank(id);
      for (const [providerId, entry] of st.audioSources.entries()) {
        providers.push({ state: st, providerId, resolve: entry.resolve, lossless: entry.lossless, ownerRank, priorityRank });
      }
    }
    if (allowed && onlyPluginIds && onlyPluginIds.length > 0) {
      providers.sort((a, b) => {
        const ai = onlyPluginIds.indexOf(a.state.record.id);
        const bi = onlyPluginIds.indexOf(b.state.record.id);
        return (ai >= 0 ? ai : Number.MAX_SAFE_INTEGER) - (bi >= 0 ? bi : Number.MAX_SAFE_INTEGER);
      });
    } else {
      providers.sort((a, b) => {
        if (!allowed && !preferLossless && a.lossless !== b.lossless) return a.lossless ? 1 : -1;
        if (a.priorityRank !== b.priorityRank) return a.priorityRank - b.priorityRank;
        if (preferLossless && a.lossless !== b.lossless) return a.lossless ? -1 : 1;
        return a.ownerRank - b.ownerRank;
      });
    }

    let lastError: AudioResolveResult['error'];
    const nonRetryableCodes = new Set([
      'AUDIO_DISABLED',
      'LOSSLESS_UNAVAILABLE',
      'IDENTITY_REQUIRED',
      'FORMAT_UNAVAILABLE',
      'QUALITY_UNAVAILABLE',
      'ACCESS_NOT_VERIFIED',
      'TRACK_METADATA_REQUIRED',
      'RATE_LIMITED',
    ]);
    for (const { state, providerId, resolve } of providers) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const t0 = performance.now();
          const result = await resolve(query);
          if (result?.stream?.locator) {
            let resolvedStream = result.stream;
            if (resolvedStream.transport === 'BYTE_STREAM' && resolvedStream.locator.startsWith('metrofuse-stream://')) {
              const streamEntry = state.byteStreams.get(resolvedStream.locator);
              if (!streamEntry) {
                lastError = { code: 'STREAM_UNAVAILABLE', message: 'Plugin byte stream is closed.' };
                break;
              }
              const chunks: BlobPart[] = [];
              let offset = 0;
              const chunkSize = 64 * 1024;
              const maxBytes = 64 * 1024 * 1024;
              while (offset < maxBytes) {
                const want = streamEntry.size != null ? Math.min(chunkSize, streamEntry.size - offset) : chunkSize;
                if (want <= 0) break;
                const raw = await streamEntry.read(offset, want);
                if (!raw) break;
                const bytes = typeof raw === 'string' ? base64ToUint8(raw) : raw;
                if (bytes.byteLength === 0) break;
                chunks.push(bytes.slice().buffer as ArrayBuffer);
                offset += bytes.byteLength;
                if (streamEntry.size != null && offset >= streamEntry.size) break;
              }
              state.byteStreams.delete(resolvedStream.locator);
              await Promise.resolve(streamEntry.close?.()).catch(() => {});
              const blob = new Blob(chunks, { type: resolvedStream.mimeType || streamEntry.mimeType || 'application/octet-stream' });
              const blobUrl = URL.createObjectURL(blob);
              state.streamBlobUrls.push(blobUrl);
              resolvedStream = {
                ...resolvedStream,
                transport: 'DIRECT',
                locator: blobUrl,
                contentLength: blob.size,
                attributes: {
                  ...(resolvedStream.attributes ?? {}),
                  originalTransport: 'BYTE_STREAM',
                  directNoProxy: '1',
                },
              };
            }
            this.recordAudioResolveSpeed(state.record.id, performance.now() - t0);
            this.notify();
            this.emitEvent('source_resolved', { pluginId: state.record.id, providerId, trackId: track.id });
            return { ...result, stream: resolvedStream, pluginId: state.record.id };
          }
          if (result?.error) {
            lastError = result.error;
            if (nonRetryableCodes.has(result.error.code)) break;
          } else {
            break;
          }
        } catch (err) {
          this.log(
            state.record.id,
            'warn',
            `Audio resolution (${providerId}) failed: ${err instanceof Error ? err.message : String(err)}`,
          );
          lastError = { code: 'PROVIDER_EXCEPTION', message: err instanceof Error ? err.message : String(err) };
        }
      }
    }

    return {
      error: lastError ?? { code: 'NO_AUDIO_PROVIDER', message: 'No active plugin resolved an audio stream for this track.' },
    };
  }

  async resolvePluginLyrics(track: Track): Promise<LyricsDocument | null> {
    const request = {
      identity: { canonicalId: track.providerTrackId || track.id, identifiers: track.extras ?? {} },
      track: {
        title: track.title,
        artist: track.artist,
        album: track.album,
        durationMillis: track.durationMs,
      },
    };

    for (const [pluginId, state] of this.active.entries()) {
      for (const [providerId, fn] of state.lyricsProviders.entries()) {
        try {
          const res = (await fn(request)) as {
            source?: string;
            lines?: Array<{ text: string; timeMs?: number; endTimeMs?: number; words?: Array<{ text: string; startMs: number; endMs?: number }> }>;
          } | null;
          if (res?.lines && res.lines.length > 0) {
            const lines = res.lines.map((l, idx) => ({
              text: l.text,
              timeMs: typeof l.timeMs === 'number' ? l.timeMs : idx * 3000,
              endTimeMs: l.endTimeMs,
              words: l.words,
            }));
            const synced = res.lines.some((l) => typeof l.timeMs === 'number');
            const wordSynced = res.lines.some((l) => Array.isArray(l.words) && l.words.length > 0);
            return {
              lines,
              source: res.source || `${state.record.manifest.name} (${providerId})`,
              synced,
              wordSynced,
            };
          }
        } catch (err) {
          this.log(pluginId, 'warn', `Lyrics (${providerId}) failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
    return null;
  }

  async fetchCatalogDetail(
    pluginId: string,
    kind: 'album' | 'artist' | 'playlist',
    id: string,
  ): Promise<CatalogAlbum | CatalogArtist | CatalogPlaylist | null> {
    const state = this.active.get(pluginId);
    if (!state) return null;
    for (const handlers of state.catalogProviders.values()) {
      const fn = handlers[kind];
      if (!fn) continue;
      try {
        const raw = (await fn(id)) as Record<string, unknown> | null;
        if (!raw) continue;
        if (kind === 'album') return mapRawAlbum(raw, pluginId);
        if (kind === 'playlist') return mapRawPlaylist(raw, pluginId);
        if (kind === 'artist') {
          const artist = mapRawArtist(raw, pluginId);
          if (!artist) continue;
          // Generically query catalog.artist-metadata/v1 if the owning plugin provides it
          if (state.services.has('catalog.artist-metadata/v1')) {
            const extra = await this.callPluginService<Record<string, unknown>>(
              'catalog.artist-metadata/v1',
              { id },
              pluginId,
            );
            if (extra) {
              const meta = (extra.metadata as Record<string, unknown> | undefined) ?? extra;
              if (typeof meta.biography === 'string' && meta.biography.trim()) artist.biography = meta.biography.trim();
              if (typeof meta.monthlyListeners === 'string' && meta.monthlyListeners.trim()) {
                artist.monthlyListeners = meta.monthlyListeners.trim();
              }
              if (Array.isArray(meta.relatedArtists)) {
                artist.relatedArtists = (meta.relatedArtists as Record<string, unknown>[])
                  .map((a) => mapRawArtist(a, pluginId))
                  .filter((a): a is CatalogArtist => Boolean(a));
              }
              if (Array.isArray(meta.playlists)) {
                artist.playlists = (meta.playlists as Record<string, unknown>[])
                  .map((p) => mapRawPlaylist(p, pluginId))
                  .filter((p): p is CatalogPlaylist => Boolean(p));
              }
            }
          }
          return artist;
        }
      } catch (err) {
        this.log(pluginId, 'warn', `Catalog ${kind} lookup failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return null;
  }
}

export const pluginRuntime = new MetroFusePluginRuntime();
