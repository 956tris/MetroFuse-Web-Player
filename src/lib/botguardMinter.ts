import { BotGuardClient, getChallenge } from 'bgutils-js/botguard';
import { createColdStartToken, WebPoMinter } from 'bgutils-js/webpo';
import { buildURL, getHeaders } from 'bgutils-js/utils';
import type { WebPoSignalOutput } from 'bgutils-js/shared-types';
import { getProxyEndpoint } from './corsProxy';

export interface BotGuardAttestationRequest {
  requestKey: string;
  contentBinding?: string;
  sessionBinding?: string;
  useYouTubeAPI?: boolean;
}

export interface BotGuardAttestationResult {
  poToken?: string;
  sessionPoToken?: string;
  coldStart?: boolean;
  expiresAtMillis?: number;
}

interface CachedMinter {
  minter: WebPoMinter;
  expiresAt: number;
}

const minterCache = new Map<string, CachedMinter>();
const inflightInit = new Map<string, Promise<CachedMinter | null>>();

/**
 * Proxies BotGuard WAA RPC calls (`Create`, `GenerateIT`, interpreter JS) through `/api/proxy`
 * so the browser avoids CORS blocks while keeping the same egress transport as InnerTube.
 */
const proxiedFetch: typeof fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const method = (init?.method || 'GET').toUpperCase();
  const headers: Record<string, string> = {};
  if (init?.headers) {
    const h = new Headers(init.headers);
    h.forEach((v, k) => {
      headers[k] = v;
    });
  }
  const body = typeof init?.body === 'string' ? init.body : undefined;

  const res = await fetch(getProxyEndpoint(), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url, method, headers, body, maxBytes: 2 * 1024 * 1024, timeoutMs: 15000 }),
  });
  if (!res.ok) {
    return new Response(await res.text(), { status: res.status });
  }
  const envelope = (await res.json()) as { status: number; headers?: Record<string, string>; body: string };
  return new Response(envelope.body, {
    status: envelope.status,
    headers: { 'content-type': envelope.headers?.['content-type'] || 'application/json' },
  });
};

async function loadInterpreterScript(jsCode: string): Promise<void> {
  if (typeof document !== 'undefined' && document.head) {
    const script = document.createElement('script');
    script.textContent = jsCode;
    document.head.appendChild(script);
    script.remove();
    return;
  }
  // Fallback for non-DOM environments
  new Function(jsCode)();
}

async function initMinter(requestKey: string, useYouTubeAPI: boolean): Promise<CachedMinter | null> {
  const cacheKey = `${requestKey}|${useYouTubeAPI ? 'yt' : 'goog'}`;
  const existing = minterCache.get(cacheKey);
  if (existing && existing.expiresAt > Date.now() + 60_000) {
    return existing;
  }

  let pending = inflightInit.get(cacheKey);
  if (!pending) {
    pending = (async () => {
      try {
        const challenge = await getChallenge({
          requestKey,
          fetchFunction: proxiedFetch,
          useYouTubeAPI,
        });

        let interpreterJs = challenge.interpreterJavascript?.privateDoNotAccessOrElseSafeScriptWrappedValue;
        if (!interpreterJs && challenge.interpreterUrl?.privateDoNotAccessOrElseTrustedResourceUrlWrappedValue) {
          let interpUrl = challenge.interpreterUrl.privateDoNotAccessOrElseTrustedResourceUrlWrappedValue;
          if (interpUrl.startsWith('//')) interpUrl = `https:${interpUrl}`;
          const interpRes = await proxiedFetch(interpUrl, { method: 'GET' });
          if (interpRes.ok) interpreterJs = await interpRes.text();
        }
        if (!interpreterJs || !challenge.globalName || !challenge.program) {
          return null;
        }

        await loadInterpreterScript(interpreterJs);

        const bgClient = await BotGuardClient.create({
          globalObject: globalThis,
          globalName: challenge.globalName,
          program: challenge.program,
        });

        const webPoSignalOutput: WebPoSignalOutput = [];
        const botguardResponse = await bgClient.snapshot({ webPoSignalOutput });

        const itRes = await proxiedFetch(buildURL('GenerateIT', useYouTubeAPI), {
          method: 'POST',
          headers: getHeaders(),
          body: JSON.stringify([requestKey, botguardResponse]),
        });
        if (!itRes.ok) return null;

        const itRaw = (await itRes.json()) as [string?, number?, number?, string?];
        const integrityToken = typeof itRaw?.[0] === 'string' ? itRaw[0] : undefined;
        const estimatedTtlSecs = typeof itRaw?.[1] === 'number' ? itRaw[1] : 3600;
        const mintRefreshThreshold = typeof itRaw?.[2] === 'number' ? itRaw[2] : 300;
        const websafeFallbackToken = typeof itRaw?.[3] === 'string' ? itRaw[3] : undefined;
        if (!integrityToken) return null;

        const minter = await WebPoMinter.create(
          { integrityToken, estimatedTtlSecs, mintRefreshThreshold, websafeFallbackToken },
          webPoSignalOutput,
        );

        const ttlMs = Math.max(120, estimatedTtlSecs - Math.min(mintRefreshThreshold, 300)) * 1000;
        const entry: CachedMinter = { minter, expiresAt: Date.now() + ttlMs };
        minterCache.set(cacheKey, entry);
        return entry;
      } catch {
        return null;
      } finally {
        inflightInit.delete(cacheKey);
      }
    })();
    inflightInit.set(cacheKey, pending);
  }
  return pending;
}

/**
 * Generic browser-side BotGuard Web PO Token attestation service (`attestation.botguard/v1`).
 * Runs inside the user's real browser DOM so plugins can mint cryptographic Proof-of-Origin tokens
 * without requiring server-side headless browsers.
 */
export async function mintBotGuardAttestation(
  req: BotGuardAttestationRequest,
): Promise<BotGuardAttestationResult> {
  const requestKey = typeof req?.requestKey === 'string' ? req.requestKey.trim() : '';
  if (!requestKey) return {};

  const contentBinding = typeof req.contentBinding === 'string' && req.contentBinding.trim() ? req.contentBinding.trim() : '';
  const sessionBinding = typeof req.sessionBinding === 'string' && req.sessionBinding.trim() ? req.sessionBinding.trim() : '';

  const entry = await initMinter(requestKey, Boolean(req.useYouTubeAPI));
  if (entry) {
    try {
      const [poToken, sessionPoToken] = await Promise.all([
        contentBinding ? entry.minter.mintAsWebsafeString(contentBinding) : Promise.resolve(undefined),
        sessionBinding ? entry.minter.mintAsWebsafeString(sessionBinding) : Promise.resolve(undefined),
      ]);
      if (poToken || sessionPoToken) {
        return {
          ...(poToken ? { poToken } : {}),
          ...(sessionPoToken ? { sessionPoToken } : {}),
          coldStart: false,
          expiresAtMillis: entry.expiresAt,
        };
      }
    } catch {
      minterCache.delete(`${requestKey}|${req.useYouTubeAPI ? 'yt' : 'goog'}`);
    }
  }

  // Fallback to cold-start token while BotGuard initializes or if blocked
  const fallbackContent = contentBinding ? createColdStartToken(contentBinding) : undefined;
  const fallbackSession = sessionBinding ? createColdStartToken(sessionBinding) : undefined;
  return {
    ...(fallbackContent ? { poToken: fallbackContent } : {}),
    ...(fallbackSession ? { sessionPoToken: fallbackSession } : {}),
    coldStart: true,
  };
}
