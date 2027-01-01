import { useCallback, useEffect, useRef, useState } from 'react';
import type { Track } from '../types/models';
import type { AudioEngineSnapshot } from './audioEngine';

const BASE = '/api/discord/';
const STORAGE_KEY = 'metrofuse-discord-connected';
const HEARTBEAT_MS = 35_000;
const CONNECTED = 'Discord connected';

function rememberConnection(connected: boolean) {
  try {
    if (connected) localStorage.setItem(STORAGE_KEY, 'true');
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // The cookie still supports the current session when local storage is unavailable.
  }
}

interface Activity {
  title: string;
  artist: string;
  album: string;
  image?: string;
  start: number;
  end?: number;
}

export function useDiscordPresence(track: Track | null, playback: AudioEngineSnapshot, image: string | undefined, settingsOpen: boolean) {
  const [available, setAvailable] = useState(false);
  const [connected, setConnected] = useState(false);
  const [status, setStatus] = useState('');
  const tab = useRef('');
  const latest = useRef({ track, playback, image });
  latest.current = { track, playback, image };

  useEffect(() => {
    const url = new URL(window.location.href);
    const result = url.searchParams.get('discord');
    if (result) {
      url.searchParams.delete('discord');
      window.history.replaceState(window.history.state, '', url);
      if (result === 'failed') setStatus('Discord authorization did not complete.');
    }
    let remembered = false;
    try { remembered = localStorage.getItem(STORAGE_KEY) === 'true'; } catch { /* Optional storage. */ }
    if (!settingsOpen && !remembered && result !== 'connected') return;
    const controller = new AbortController();
    void fetch(BASE + 'status', { signal: controller.signal, cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error('Discord status unavailable');
        const state = await response.json() as { available: boolean; connected: boolean };
        setAvailable(state.available);
        setConnected(state.connected);
        rememberConnection(state.connected);
        if (state.connected) setStatus(CONNECTED);
        else if (!state.available) setStatus('Discord Rich Presence is unavailable on this server.');
      })
      .catch(() => {
        if (!controller.signal.aborted) setStatus('Discord Rich Presence is unavailable on this server.');
      });
    return () => controller.abort();
  }, [settingsOpen]);

  const disconnect = useCallback(async () => {
    try {
      const response = await fetch(BASE + 'disconnect', { method: 'POST' });
      if (!response.ok) throw new Error('Failed to disconnect Discord');
      rememberConnection(false);
      setConnected(false);
      setStatus('Discord disconnected.');
    } catch {
      setStatus('Could not disconnect Discord. Try again.');
    }
  }, []);

  useEffect(() => {
    if (!connected) return;
    tab.current ||= crypto.randomUUID();
    const tabId = tab.current;
    const controller = new AbortController();
    let last: { at: number; key: string; start: number } | null = null;
    let pending = false;
    let allowedAfter = 0;
    const clear = () => {
      if (!last && !pending) return;
      void fetch(BASE + 'presence', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: true,
        body: JSON.stringify({ tab: tabId, activity: null }),
      }).catch(() => {});
    };

    async function sync() {
      if (pending || Date.now() < allowedAfter) return;
      const { track: currentTrack, playback: player, image: artwork } = latest.current;
      let activity: Activity | null = null;
      let key = '';
      const now = Date.now();
      if (currentTrack && player.isPlaying) {
        const largeImage = artwork || currentTrack.artworkUrl;
        const start = Math.round(now - player.currentTimeMs / player.playbackRate);
        activity = {
          title: currentTrack.title.slice(0, 128),
          artist: currentTrack.artist.slice(0, 128),
          album: currentTrack.album.slice(0, 128),
          image: largeImage?.startsWith('https://') && largeImage.length < 2048 ? largeImage : undefined,
          start,
          end: player.durationMs > 0 ? start + Math.round(player.durationMs / player.playbackRate) : undefined,
        };
        key = JSON.stringify([currentTrack.id, activity.title, activity.artist, activity.album, activity.image,
          player.durationMs, player.playbackRate]);
        if (last?.key === key && Math.abs(last.start - start) < 2500 && now - last.at < HEARTBEAT_MS) return;
      } else if (!last) return;
      pending = true;
      try {
        const response = await fetch(BASE + 'presence', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
          body: JSON.stringify({ tab: tabId, activity }),
        });
        if (response.status === 401) {
          rememberConnection(false);
          setConnected(false);
          setStatus('Reconnect your Discord account.');
        } else if (response.status === 429) {
          const result = await response.json();
          allowedAfter = Date.now() + Math.max(5, Math.min(60, Number(result.retryAfter) || 5)) * 1000;
        } else if (response.ok) {
          last = activity ? { at: now, key, start: activity.start } : null;
          setStatus(CONNECTED);
        } else throw new Error('Discord presence request failed');
      } catch {
        if (!controller.signal.aborted) {
          allowedAfter = Date.now() + 10_000;
          setStatus('Discord could not update your activity. Retrying…');
        }
      } finally {
        pending = false;
      }
    }
    void sync();
    const ticker = window.setInterval(() => void sync(), 1000);
    window.addEventListener('pagehide', clear);
    return () => {
      window.removeEventListener('pagehide', clear);
      window.clearInterval(ticker);
      controller.abort();
      clear();
    };
  }, [connected]);

  return { available, connected, status, disconnect };
}
