import { DurableObject } from 'cloudflare:workers';

const BASE_PATH = '/api/discord/';
const TOKEN_URL = 'https://discord.com/api/oauth2/token';
const PRESENCE_URL = 'https://discord.com/api/v10/users/@me/headless-sessions';
const COOKIE = '__Secure-metrofuse-discord';
const LOGIN_TTL = 10 * 60_000;
const SESSION_TTL = 7 * 24 * 60 * 60_000;
const PRESENCE_TTL = 100_000;

export type DiscordEnv = {
  DISCORD_SESSIONS?: DurableObjectNamespace<DiscordPresenceSession>;
  DISCORD_CLIENT_ID?: string;
  DISCORD_CLIENT_SECRET?: string;
};

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
}

function redirect(url: string) {
  return new Response(null, {
    status: 303,
    headers: { Location: url, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
  });
}

function sessionCookie(value: string, maxAge: number) {
  return COOKIE + '=' + value + '; Path=' + BASE_PATH + '; Secure; HttpOnly; SameSite=Lax; Max-Age=' + maxAge;
}

function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomCode() {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

export async function handleDiscordRequest(request: Request, env: DiscordEnv) {
  const url = new URL(request.url);
  const action = url.pathname.slice(BASE_PATH.length);
  const method = action === 'status' || action === 'callback' ? 'GET' : 'POST';
  if (request.method !== method) return json({ error: 'Method not allowed' }, 405);
  if (method === 'POST' && request.headers.get('Origin') !== url.origin) return json({ error: 'Invalid origin' }, 403);
  if (!env.DISCORD_SESSIONS || !/^\d{17,20}$/.test(env.DISCORD_CLIENT_ID ?? '')) {
    return action === 'status' ? json({ available: false, connected: false }) : json({ error: 'Discord is not configured' }, 503);
  }

  const stored = new RegExp('(?:^|;\\s*)' + COOKIE + '=([\\w-]{43})(?:;|$)').exec(request.headers.get('Cookie') ?? '')?.[1];
  if (!stored && action !== 'connect') {
    if (action === 'status') return json({ available: true, connected: false });
    if (action === 'callback') return redirect('/?discord=failed');
    return json({ error: 'Connect Discord first' }, 401);
  }

  const id = stored ?? randomCode();
  const namespace = env.DISCORD_SESSIONS;
  const response = await namespace.get(namespace.idFromName(id)).fetch(request);
  if (action === 'connect' && response.status === 303) {
    const headers = new Headers(response.headers);
    headers.append('Set-Cookie', sessionCookie(id, SESSION_TTL / 1000));
    return new Response(null, { status: 303, headers });
  }
  if (action === 'disconnect' && response.ok) {
    const headers = new Headers(response.headers);
    headers.append('Set-Cookie', sessionCookie('', 0));
    return new Response(response.body, { status: response.status, headers });
  }
  return response;
}

interface Login {
  state: string;
  verifier: string;
  callback: string;
  expires: number;
}

interface Access {
  token: string;
  refresh: string;
  expires: number;
  discardAt: number;
}

interface Presence {
  token: string;
  tab: string;
  expires: number;
}

function activity(value: unknown, applicationId: string) {
  if (!value || typeof value !== 'object') return null;
  const data = value as Record<string, unknown>;
  const text = (value: unknown) => typeof value === 'string' ? [...value.trim()].slice(0, 128).join('') : undefined;
  const details = text(data.title);
  if (!details) return null;
  let artwork: string | undefined;
  if (typeof data.image === 'string' && data.image.length < 2048) {
    try {
      const url = new URL(data.image);
      if (url.protocol === 'https:' && !url.port && !url.username && !url.password) artwork = url.href;
    } catch {
      // Local files and unknown images have no public cover.
    }
  }
  const { start, end } = data;
  const timestamps = typeof start === 'number' && Number.isSafeInteger(start) && Math.abs(Date.now() - start) < 86_400_000
    ? { start, end: typeof end === 'number' && Number.isSafeInteger(end) && end > start && end - start < 86_400_000 ? end : undefined }
    : undefined;
  return {
    application_id: applicationId,
    name: 'MetroFuse',
    platform: 'desktop',
    type: 2,
    details,
    state: text(data.artist),
    assets: artwork ? { large_image: artwork, large_text: text(data.album) } : undefined,
    timestamps,
  };
}

export class DiscordPresenceSession extends DurableObject<DiscordEnv> {
  private operations: Promise<unknown> = Promise.resolve();

  private serialized<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.operations.then(operation);
    this.operations = result.catch(() => {});
    return result;
  }

  private async accessToken(params: Record<string, string>, discardAt: number): Promise<Access | null> {
    const response = await fetch(TOKEN_URL, {
      method: 'POST',
      body: new URLSearchParams({
        client_id: this.env.DISCORD_CLIENT_ID!,
        ...(this.env.DISCORD_CLIENT_SECRET ? { client_secret: this.env.DISCORD_CLIENT_SECRET } : {}),
        ...params,
      }),
      signal: AbortSignal.timeout(7000),
    });
    if (response.status === 400 || response.status === 401) return null;
    if (!response.ok) throw new Error('Discord OAuth temporarily unavailable');
    const raw = await response.json() as { access_token?: string; refresh_token?: string; expires_in?: number };
    if (!raw.access_token || !raw.refresh_token || !raw.expires_in) return null;
    const access = { token: raw.access_token, refresh: raw.refresh_token, expires: Date.now() + raw.expires_in * 1000, discardAt };
    await this.ctx.storage.put('access', access);
    return access;
  }

  private async authorize() {
    const access = await this.ctx.storage.get<Access>('access');
    if (!access || access.discardAt <= Date.now()) return null;
    if (access.expires > Date.now() + 30_000) return access;
    const refreshed = await this.accessToken({ grant_type: 'refresh_token', refresh_token: access.refresh }, access.discardAt);
    if (!refreshed) await this.ctx.storage.delete('access');
    return refreshed;
  }

  private async sendPresence(url: string, access: Access, payload: unknown) {
    return fetch(url, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + access.token, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(7000),
    });
  }

  private async clearPresence(presence?: Presence) {
    if (!presence) return true;
    const access = await this.authorize();
    if (!access) {
      await this.ctx.storage.delete('presence');
      return true;
    }
    const result = await this.sendPresence(PRESENCE_URL + '/delete', access, { token: presence.token });
    if (!result.ok && result.status !== 404) return false;
    await this.ctx.storage.delete('presence');
    return true;
  }

  fetch(request: Request): Promise<Response> {
    return this.serialized(async () => {
      try {
        return await this.route(request);
      } catch {
        return json({ error: 'Discord is temporarily unavailable' }, 502);
      }
    });
  }

  private async route(request: Request) {
    const url = new URL(request.url);
    const route = url.pathname.slice(BASE_PATH.length);
    const store = this.ctx.storage;
    if (route === 'status') {
      const access = await store.get<Access>('access');
      return json({ available: true, connected: Boolean(access && access.discardAt > Date.now()) });
    }
    if (route === 'connect') {
      const access = await store.get<Access>('access');
      if (access && access.discardAt > Date.now()) return redirect('/');
      const login: Login = {
        state: randomCode(), verifier: randomCode(), expires: Date.now() + LOGIN_TTL,
        callback: new URL(BASE_PATH + 'callback', url).href,
      };
      const challenge = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(login.verifier));
      await store.put('login', login);
      await store.setAlarm(login.expires);
      const authorization = new URL('https://discord.com/oauth2/authorize');
      authorization.search = new URLSearchParams({
        client_id: this.env.DISCORD_CLIENT_ID!, response_type: 'code', scope: 'openid sdk.social_layer_presence',
        redirect_uri: login.callback, state: login.state,
        code_challenge_method: 'S256', code_challenge: base64url(new Uint8Array(challenge)),
      }).toString();
      return redirect(authorization.href);
    }
    if (route === 'callback') {
      const login = await store.get<Login>('login');
      const code = url.searchParams.get('code');
      if (!login || login.expires <= Date.now() || login.state !== url.searchParams.get('state')) return redirect('/?discord=failed');
      await store.delete('login');
      if (!code) return redirect('/?discord=failed');
      const expires = Date.now() + SESSION_TTL;
      const access = await this.accessToken({
        grant_type: 'authorization_code', code, code_verifier: login.verifier, redirect_uri: login.callback,
      }, expires);
      if (!access) return redirect('/?discord=failed');
      await store.setAlarm(expires);
      return redirect('/?discord=connected');
    }
    const presence = await store.get<Presence>('presence');
    if (route === 'disconnect') {
      if (!await this.clearPresence(presence)) return json({ error: 'Could not clear the Discord activity yet' }, 502);
      await store.deleteAll();
      await store.deleteAlarm();
      return json({ connected: false });
    }
    if (route !== 'presence') return json({ error: 'Not found' }, 404);
    const reader = request.body?.getReader();
    if (!reader) return json({ error: 'Missing Discord update' }, 400);
    const decoder = new TextDecoder();
    let text = '';
    let length = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > 4096) return json({ error: 'Invalid Discord update' }, 413);
        text += decoder.decode(value, { stream: true });
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    let data: { tab?: string; activity?: unknown };
    try {
      data = JSON.parse(text + decoder.decode());
    } catch {
      return json({ error: 'Invalid Discord update' }, 400);
    }
    if (!data || typeof data.tab !== 'string' || !/^[\w-]{36}$/.test(data.tab)) return json({ error: 'Invalid Discord tab' }, 400);
    if (data.activity === null) {
      if (presence?.tab === data.tab && !await this.clearPresence(presence)) return json({ error: 'Clearing presence failed' }, 502);
      return json({ published: false });
    }
    const nextActivity = activity(data.activity, this.env.DISCORD_CLIENT_ID!);
    if (!nextActivity) return json({ error: 'Invalid Discord activity' }, 400);
    const access = await this.authorize();
    if (!access) return json({ error: 'Reconnect your Discord account' }, 401);
    const lastUpdate = await store.get<number>('lastUpdate');
    if (lastUpdate && Date.now() - lastUpdate < 5000) return json({ retryAfter: 5 }, 429);
    await store.put('lastUpdate', Date.now());
    const result = await this.sendPresence(PRESENCE_URL, access, { token: presence?.token, activities: [nextActivity] });
    if (result.status === 401) {
      await store.delete('access');
      return json({ error: 'Reconnect your Discord account' }, 401);
    }
    if (result.status === 202 || result.status === 429) {
      const body = await result.json().catch(() => ({})) as { retry_after?: number };
      const seconds = Number(result.headers.get('Retry-After')) ||
        (result.status === 202 ? (body.retry_after ?? 0) / 1000 : body.retry_after ?? 0);
      return json({ retryAfter: Math.max(5, seconds) }, 429);
    }
    if (result.status === 404 && presence) {
      await store.delete('presence');
      return json({ retryAfter: 5 }, 429);
    }
    if (!result.ok) return json({ error: 'Discord rejected this activity' }, 502);
    const body = await result.json() as { token?: string };
    if (!body.token) return json({ error: 'Discord did not return a presence session' }, 502);
    const expires = Date.now() + PRESENCE_TTL;
    await store.put('presence', { token: body.token, tab: data.tab, expires });
    await store.setAlarm(expires);
    return json({ published: true });
  }

  alarm() {
    return this.serialized(async () => {
      const store = this.ctx.storage;
      const presence = await store.get<Presence>('presence');
      if (presence && presence.expires > Date.now()) {
        await store.setAlarm(presence.expires);
        return;
      }
      if (!await this.clearPresence(presence)) throw new Error('Discord presence cleanup failed');
      const access = await store.get<Access>('access');
      if (access && access.discardAt > Date.now()) await store.setAlarm(access.discardAt);
      else await store.deleteAll();
    });
  }
}
