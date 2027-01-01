import type { InstalledPluginRecord, LyricsDocument, Playlist, Track } from '../types/models';

const DB_NAME = 'metrofuse-web-db';
const DB_VERSION = 1;

type StoreName =
  | 'tracks'
  | 'audioBlobs'
  | 'playlists'
  | 'lyrics'
  | 'plugins'
  | 'pluginStorage'
  | 'pluginSettings';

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
};
