import { afterEach, describe, expect, it, vi } from 'vitest';
import { DiscordPresenceSession, handleDiscordRequest, type DiscordEnv } from './discord';

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(readonly ctx: unknown, readonly env: unknown) {}
  },
}));

const origin = 'https://metrofuse.example';
const api = origin + '/api/discord/';

describe('Discord OAuth and headless presence', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([undefined, 'test-secret'])('handles OAuth and clears presence with optional client secret (%s)', async (secret) => {
    const env: DiscordEnv = {
      DISCORD_CLIENT_ID: '123456789012345678',
      DISCORD_CLIENT_SECRET: secret,
    };
    const data = new Map<string, unknown>();
    const store = {
      get: (key: string) => data.get(key),
      put: (key: string, value: unknown) => data.set(key, value),
      delete: (key: string) => data.delete(key),
      deleteAll: () => data.clear(),
      setAlarm: vi.fn(),
      deleteAlarm: vi.fn(),
    };
    const session = new DiscordPresenceSession({ storage: store } as never, env);
    env.DISCORD_SESSIONS = { get: () => session, idFromName: () => ({}) } as never;
    const discord = vi.fn(async (input: string, init: RequestInit) => {
      const path = new URL(input).pathname;
      if (path.endsWith('/oauth2/token')) {
        const form = new URLSearchParams(String(init.body));
        expect(form.get('code_verifier')).toMatch(/^[\w-]{43}$/);
        expect(form.get('client_id')).toBe(env.DISCORD_CLIENT_ID);
        expect(form.get('client_secret')).toBe(secret ?? null);
        return Response.json({ access_token: 'mock-bearer', refresh_token: 'mock-refresh', expires_in: 3600 });
      }
      expect(init.headers).toMatchObject({ Authorization: 'Bearer mock-bearer' });
      if (path.endsWith('/delete')) {
        expect(JSON.parse(String(init.body))).toEqual({ token: 'mock-headless-session' });
        return new Response(null, { status: 204 });
      }
      const payload = JSON.parse(String(init.body));
      expect(payload.activities[0]).toMatchObject({
        type: 2, application_id: env.DISCORD_CLIENT_ID, details: 'Fixture title',
        assets: { large_image: 'https://tmpfiles.org/dl/123/cover.gif' },
      });
      return Response.json({ token: 'mock-headless-session' });
    });
    vi.stubGlobal('fetch', discord);

    const connect = await handleDiscordRequest(new Request(api + 'connect', { method: 'POST', headers: { Origin: origin } }), env);
    expect(connect.status).toBe(303);
    const cookieHeader = connect.headers.get('Set-Cookie')!;
    expect(cookieHeader).toContain('Secure; HttpOnly; SameSite=Lax');
    const cookie = cookieHeader.split(';')[0];
    const authorization = new URL(connect.headers.get('Location')!);
    expect(authorization.searchParams.get('scope')).toBe('openid sdk.social_layer_presence');
    const request = (url: string, body?: unknown, source = origin) => new Request(url, body === undefined
      ? { headers: { Cookie: cookie } }
      : { method: 'POST', headers: { Cookie: cookie, Origin: source }, body: JSON.stringify(body) });
    const rejected = await handleDiscordRequest(request(api + 'callback?code=fake&state=wrong'), env);
    expect(rejected.headers.get('Location')).toBe('/?discord=failed');
    expect(discord).not.toHaveBeenCalled();

    const callback = await handleDiscordRequest(request(api + 'callback?code=fake&state=' + authorization.searchParams.get('state')), env);
    expect(callback.headers.get('Location')).toBe('/?discord=connected');
    expect(await (await handleDiscordRequest(request(api + 'status'), env)).json()).toEqual({ available: true, connected: true });

    const tab = '00000000-0000-4000-8000-000000000001';
    const message = { tab, activity: { title: 'Fixture title', image: 'https://tmpfiles.org/dl/123/cover.gif' } };
    expect((await handleDiscordRequest(request(api + 'presence', message, 'https://other.example'), env)).status).toBe(403);
    expect(await (await handleDiscordRequest(request(api + 'presence', message), env)).json()).toEqual({ published: true });
    expect((await handleDiscordRequest(request(api + 'presence', message), env)).status).toBe(429);
    await handleDiscordRequest(request(api + 'presence', { tab: '00000000-0000-4000-8000-000000000002', activity: null }), env);
    expect(discord).toHaveBeenCalledTimes(2);
    await handleDiscordRequest(request(api + 'presence', { tab, activity: null }), env);
    expect(discord).toHaveBeenCalledTimes(3);
    const disconnected = await handleDiscordRequest(request(api + 'disconnect', {}), env);
    expect(disconnected.headers.get('Set-Cookie')).toContain('Max-Age=0');
    expect(data.size).toBe(0);
  });
});
