import type { AudioFormatInfo, InstalledPluginRecord, LyricsDocument, Playlist, Track } from '../types/models';

const DB_NAME = 'metrofuse-web-db';
const DB_VERSION = 2;
const MAX_CACHED_AUDIO_BYTES = 200 * 1024 * 1024; // 200 MiB LRU cap for streamed audio

export interface CachedAudioEntry {
  trackId: string;
  blob: Blob;
  mimeType: string;
  sizeBytes: number;
  savedAt: number;
  lastPlayedAt: number;
  format?: AudioFormatInfo;
}

type StoreName =
  | 'tracks'
  | 'audioBlobs'
  | 'playlists'
  | 'lyrics'
  | 'plugins'
  | 'pluginStorage'
  | 'pluginSettings'
  | 'cachedAudio';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      const stores: StoreName[] = [
        'tracks',
        'audioBlobs',
        'playlists',
        'lyrics',
        'plugins',
        'pluginStorage',
        'pluginSettings',
        'cachedAudio',
      ];
      for (const name of stores) {
        if (!db.objectStoreNames.contains(name)) {
          db.createObjectStore(name);
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function idbGet<T>(store: StoreName, key: string): Promise<T | undefined> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readonly');
    const req = tx.objectStore(store).get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

async function idbPut<T>(store: StoreName, key: string, value: T): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbDelete(store: StoreName, key: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbGetAll<T>(store: StoreName): Promise<T[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readonly');
    const req = tx.objectStore(store).getAll();
    req.onsuccess = () => resolve((req.result as T[]) ?? []);
    req.onerror = () => reject(req.error);
  });
}

export const storageDb = {
  // Tracks & local audio binaries
  async getAllTracks(): Promise<Track[]> {
    const tracks = await idbGetAll<Track>('tracks');
    return tracks.sort((a, b) => b.addedAt - a.addedAt);
  },
  async saveTrack(track: Track, audioBlob?: Blob): Promise<void> {
    await idbPut('tracks', track.id, track);
    if (audioBlob) {
      await idbPut('audioBlobs', track.id, audioBlob);
    }
  },
  async getAudioBlob(trackId: string): Promise<Blob | undefined> {
    return idbGet<Blob>('audioBlobs', trackId);
  },
  async deleteTrack(trackId: string): Promise<void> {
    await idbDelete('tracks', trackId);
    await idbDelete('audioBlobs', trackId);
  },

  // Playlists
  async getAllPlaylists(): Promise<Playlist[]> {
    const playlists = await idbGetAll<Playlist>('playlists');
    return playlists.sort((a, b) => b.updatedAt - a.updatedAt);
  },
  async savePlaylist(playlist: Playlist): Promise<void> {
    await idbPut('playlists', playlist.id, playlist);
  },
  async deletePlaylist(playlistId: string): Promise<void> {
    await idbDelete('playlists', playlistId);
  },

  // Lyrics cache
  async getLyrics(trackId: string): Promise<LyricsDocument | undefined> {
    return idbGet<LyricsDocument>('lyrics', trackId);
  },
  async saveLyrics(trackId: string, doc: LyricsDocument): Promise<void> {
    await idbPut('lyrics', trackId, doc);
  },
  async deleteLyrics(trackId: string): Promise<void> {
    await idbDelete('lyrics', trackId);
  },

  // Installed plugins
  async getAllPlugins(): Promise<InstalledPluginRecord[]> {
    const list = await idbGetAll<InstalledPluginRecord>('plugins');
    return list.sort((a, b) => a.manifest.name.localeCompare(b.manifest.name));
  },
  async savePlugin(record: InstalledPluginRecord): Promise<void> {
    await idbPut('plugins', record.id, record);
  },
  async deletePlugin(pluginId: string): Promise<void> {
    await idbDelete('plugins', pluginId);
  },

  // Isolated per-plugin storage (max 1024 keys, 1 MiB enforced by host)
  async getPluginStorage(pluginId: string): Promise<Record<string, unknown>> {
    return (await idbGet<Record<string, unknown>>('pluginStorage', pluginId)) ?? {};
  },
  async savePluginStorage(pluginId: string, data: Record<string, unknown>): Promise<void> {
    await idbPut('pluginStorage', pluginId, data);
  },

  // Per-plugin settings
  async getPluginSettings(pluginId: string): Promise<Record<string, unknown>> {
    return (await idbGet<Record<string, unknown>>('pluginSettings', pluginId)) ?? {};
  },
  async savePluginSettings(pluginId: string, data: Record<string, unknown>): Promise<void> {
    await idbPut('pluginSettings', pluginId, data);
  },

  // Bounded LRU cache for streamed remote audio (cuts Worker requests to 0 on repeat plays!)
  async getCachedAudio(trackId: string): Promise<CachedAudioEntry | undefined> {
    const entry = await idbGet<CachedAudioEntry>('cachedAudio', trackId);
    if (!entry) return undefined;
    void idbPut('cachedAudio', trackId, { ...entry, lastPlayedAt: Date.now() }).catch(() => {});
    return entry;
  },
  async saveCachedAudio(trackId: string, blob: Blob, mimeType?: string, format?: AudioFormatInfo): Promise<void> {
    if (!blob || blob.size === 0 || blob.size > 64 * 1024 * 1024) return;
    const now = Date.now();
    await idbPut('cachedAudio', trackId, {
      trackId,
      blob,
      mimeType: mimeType || blob.type || 'audio/mpeg',
      sizeBytes: blob.size,
      savedAt: now,
      lastPlayedAt: now,
      ...(format ? { format } : {}),
    } satisfies CachedAudioEntry);
    // Evict least-recently-played entries if over 200 MiB
    const all = await idbGetAll<CachedAudioEntry>('cachedAudio');
    let total = all.reduce((sum, e) => sum + (e.sizeBytes || 0), 0);
    if (total > MAX_CACHED_AUDIO_BYTES) {
      all.sort((a, b) => (a.lastPlayedAt || 0) - (b.lastPlayedAt || 0));
      for (const old of all) {
        if (total <= MAX_CACHED_AUDIO_BYTES) break;
        if (old.trackId === trackId) continue;
        await idbDelete('cachedAudio', old.trackId);
        total -= old.sizeBytes || 0;
      }
    }
  },
  async updateCachedAudioFormat(trackId: string, format: AudioFormatInfo): Promise<void> {
    const existing = await idbGet<CachedAudioEntry>('cachedAudio', trackId);
    if (!existing) return;
    await idbPut('cachedAudio', trackId, { ...existing, format });
  },
  async getCacheStats(): Promise<{ tracks: number; sizeBytes: number; lyrics: number }> {
    const [audio, lyrics] = await Promise.all([
      idbGetAll<CachedAudioEntry>('cachedAudio'),
      idbGetAll<LyricsDocument>('lyrics'),
    ]);
    return {
      tracks: audio.length,
      sizeBytes: audio.reduce((sum, e) => sum + (e.sizeBytes || 0), 0),
      lyrics: lyrics.length,
    };
  },
  async clearStreamCache(): Promise<void> {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['cachedAudio', 'lyrics'], 'readwrite');
      tx.objectStore('cachedAudio').clear();
      tx.objectStore('lyrics').clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },
};
