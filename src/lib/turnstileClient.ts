const STORAGE_PREFIX = 'metrofuse_flac_turnstile_v1:';
const TURNSTILE_SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
const TURNSTILE_ACTION = 'flac_session';

interface StoredSession {
  token: string;
  expiresAt: number;
}

export interface TurnstileChallengeState {
  relayOrigin: string;
  siteKey: string;
}

type ChallengeListener = (challenge: TurnstileChallengeState | null) => void;

const listeners = new Set<ChallengeListener>();
let activeChallenge: TurnstileChallengeState | null = null;
let pendingPromise: Promise<string | null> | null = null;
let pendingResolve: ((token: string | null) => void) | null = null;
let scriptLoadPromise: Promise<void> | null = null;

function notify() {
  for (const fn of listeners) fn(activeChallenge);
}

export function subscribeTurnstileChallenge(listener: ChallengeListener): () => void {
  listeners.add(listener);
  listener(activeChallenge);
  return () => listeners.delete(listener);
}

export function getTurnstileSessionToken(relayOrigin: string): string | null {
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + relayOrigin);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredSession;
    if (!parsed?.token || !Number.isFinite(parsed.expiresAt) || parsed.expiresAt <= Date.now() + 30_000) {
      localStorage.removeItem(STORAGE_PREFIX + relayOrigin);
      return null;
    }
    return parsed.token;
  } catch {
    return null;
  }
}

export function saveTurnstileSessionToken(relayOrigin: string, token: string, expiresAt: number) {
  try {
    localStorage.setItem(STORAGE_PREFIX + relayOrigin, JSON.stringify({ token, expiresAt }));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadTurnstileScript(): Promise<void> {
  if (typeof window === 'undefined') return Promise.reject(new Error('Browser required'));
  if ((window as unknown as { turnstile?: unknown }).turnstile) return Promise.resolve();
  if (scriptLoadPromise) return scriptLoadPromise;
  scriptLoadPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${TURNSTILE_SCRIPT_SRC}"]`);
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error('Could not load Turnstile script')), { once: true });
      return;
    }
    const script = document.createElement('script');
    script.src = TURNSTILE_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      scriptLoadPromise = null;
      reject(new Error('Could not load Cloudflare Turnstile'));
    };
    document.head.appendChild(script);
  });
  return scriptLoadPromise;
}

export function requestTurnstileSession(relayOrigin: string, siteKey: string): Promise<string | null> {
  const existing = getTurnstileSessionToken(relayOrigin);
  if (existing) return Promise.resolve(existing);
  if (pendingPromise) return pendingPromise;

  activeChallenge = { relayOrigin, siteKey };
  notify();

  pendingPromise = new Promise<string | null>((resolve) => {
    pendingResolve = resolve;
  }).finally(() => {
    activeChallenge = null;
    pendingPromise = null;
    pendingResolve = null;
    notify();
  });
  return pendingPromise;
}

export async function exchangeTurnstileToken(relayOrigin: string, turnstileToken: string): Promise<string> {
  const res = await fetch(`${relayOrigin}/v4/web/session`, {
    method: 'POST',
    mode: 'cors',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: turnstileToken, action: TURNSTILE_ACTION }),
  });
  if (!res.ok) {
    throw new Error(`Verification rejected (${res.status})`);
  }
  const data = (await res.json()) as { sessionToken?: string; expiresAt?: number };
  if (!data.sessionToken || !Number.isFinite(data.expiresAt)) {
    throw new Error('Invalid session response');
  }
  saveTurnstileSessionToken(relayOrigin, data.sessionToken, data.expiresAt!);
  return data.sessionToken;
}

export function resolveTurnstileChallenge(sessionToken: string | null) {
  pendingResolve?.(sessionToken);
}

let fetchWrapped = false;

export function installTurnstileGlobals() {
  const g = globalThis as unknown as Record<string, unknown>;
  g.__metrofuseGetFlacSession = (origin: string) => getTurnstileSessionToken(origin);
  g.__metrofuseRequestFlacSession = (origin: string, siteKey: string) => requestTurnstileSession(origin, siteKey);

  // Transparently attach/refresh Turnstile session tokens for any installed .mfp calling /v4/web/flac/resolve,
  // even if the user still has an older cached .mfp archive in IndexedDB.
  if (fetchWrapped || typeof window === 'undefined' || typeof window.fetch !== 'function') return;
  fetchWrapped = true;
  const origFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    let parsedUrl: URL | null = null;
    try {
      parsedUrl = new URL(rawUrl, window.location.origin);
    } catch {
      return origFetch(input, init);
    }
    if (parsedUrl.pathname !== '/v4/web/flac/resolve') {
      return origFetch(input, init);
    }

    const relayOrigin = parsedUrl.origin;
    const withToken = (token: string | null): RequestInit => {
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      if (token && !headers.has('Authorization')) {
        headers.set('Authorization', `Bearer ${token}`);
      }
      return { ...(init ?? {}), headers };
    };

    const cachedToken = getTurnstileSessionToken(relayOrigin);
    let response = await origFetch(input, withToken(cachedToken));
    if (response.status !== 401) return response;

    let siteKey = '';
    try {
      const cloneJson = (await response.clone().json()) as { error?: string; siteKey?: string };
      if (cloneJson?.error !== 'TURNSTILE_REQUIRED' || !cloneJson.siteKey) return response;
      siteKey = cloneJson.siteKey;
    } catch {
      return response;
    }

    // Clear stale cached token before prompting
    try {
      localStorage.removeItem(STORAGE_PREFIX + relayOrigin);
    } catch {
      // Ignore storage error
    }
    const freshToken = await requestTurnstileSession(relayOrigin, siteKey);
    if (!freshToken) return response;

    const retryHeaders = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    retryHeaders.set('Authorization', `Bearer ${freshToken}`);
    // Use a fresh timeout signal for the retry so time spent completing Turnstile doesn't cancel the resolve.
    const retrySignal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(20_000)
      : undefined;
    response = await origFetch(input, { ...(init ?? {}), headers: retryHeaders, signal: retrySignal });
    return response;
  };
}

export { TURNSTILE_ACTION };
