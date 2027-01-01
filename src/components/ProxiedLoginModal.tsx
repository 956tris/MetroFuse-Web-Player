import { useEffect, useRef, useState } from 'react';
import { Download, ExternalLink, Globe, KeyRound, Lock, RefreshCw, ShieldCheck, X } from 'lucide-react';
import { usePlayer } from '../context/PlayerContext';
import { inspectCredentialPreview, isOriginLockedAuthUrl, normalizeCredentialValue } from '../lib/credentialParser';
import { pluginRuntime, type PluginLoginField } from '../lib/pluginRuntime';
import type { WebLoginConfig } from '../types/models';

const EXTENSION_DOWNLOAD_URL = '/extensions/metrofuse-login-companion.zip';
const EXT_SOURCE = 'metrofuse-login-extension';
const WEB_SOURCE = 'metrofuse-web';

type LoginTab = 'proxied' | 'manual';

/**
 * Proxied Browser Login Modal for MetroFuse Web:
 * - Provides direct Cookie / Token import (DevTools Application -> Cookies, Copy as cURL bash/cmd,
 *   Copy as fetch, PowerShell, Cookie-Editor JSON, cookies.txt) with live validation feedback
 * - Launches a server-side reverse-proxy login session (/api/login-session/create + /api/login-proxy/:id)
 *   lazily when the Proxied Browser tab is active
 * - Defaults to Cookie / Token for identity hosts that enforce domain-locked reCAPTCHA Enterprise / BotGuard in iframes
 */
export function ProxiedLoginModal() {
  const {
    loginPluginId,
    closePluginLogin,
    plugins,
    homeSelection,
    refreshHomeShelves,
    refreshPluginLibrary,
    showToast,
  } = usePlayer();

  const [tab, setTab] = useState<LoginTab>('manual');
  const [loadingPrompt, setLoadingPrompt] = useState(false);
  const [startingProxy, setStartingProxy] = useState(false);
  const [fields, setFields] = useState<PluginLoginField[]>([]);
  const [instructions, setInstructions] = useState<string>('');
  const [webConfig, setWebConfig] = useState<WebLoginConfig | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [proxyUrl, setProxyUrl] = useState<string | null>(null);
  const [currentProxyUrl, setCurrentProxyUrl] = useState<string | null>(null);
  const [cookieCount, setCookieCount] = useState(0);
  const [manualValues, setManualValues] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [iframeKey, setIframeKey] = useState(0);
  const [extVersion, setExtVersion] = useState<string | null>(() =>
    typeof document !== 'undefined' ? document.documentElement.dataset.metrofuseLoginExt || null : null,
  );
  const [extPending, setExtPending] = useState(false);
  const completingRef = useRef(false);
  const activeSessionRef = useRef<string | null>(null);
  const proxyStartingRef = useRef(false);
  const lastAttemptedAutoCookieRef = useRef<string | null>(null);
  const extRequestIdRef = useRef<string | null>(null);
  const finishLoginRef = useRef<(values: Record<string, string>) => Promise<void>>(async () => {});

  const pluginRecord = plugins.find((p) => p.id === loginPluginId) ?? null;
  const originLocked = isOriginLockedAuthUrl(webConfig?.url);

  // Detect MetroFuse Login Companion extension & handle login-result responses
  useEffect(() => {
    const checkDataset = () => {
      const v = document.documentElement.dataset.metrofuseLoginExt;
      if (v) setExtVersion(v);
    };
    checkDataset();

    const onMessage = (event: MessageEvent) => {
      if (event.source !== window) return;
      const data = event.data as {
        source?: string;
        type?: string;
        version?: string;
        requestId?: string;
        ok?: boolean;
        cookieField?: string;
        cookieValue?: string;
        error?: string;
      } | null;
      if (!data || data.source !== EXT_SOURCE) return;

      if (data.type === 'ready') {
        setExtVersion(data.version || document.documentElement.dataset.metrofuseLoginExt || '1.0.0');
        return;
      }

      if (data.type === 'login-result' && data.requestId && data.requestId === extRequestIdRef.current) {
        extRequestIdRef.current = null;
        setExtPending(false);
        if (data.ok && data.cookieValue) {
          void finishLoginRef.current({ [data.cookieField || webConfig?.cookieField || 'cookie']: data.cookieValue });
        } else if (data.error && data.error !== 'Cancelled.') {
          setError(data.error);
        }
      }
    };

    window.addEventListener('message', onMessage);
    window.postMessage({ source: WEB_SOURCE, type: 'ping' }, window.location.origin);
    return () => {
      window.removeEventListener('message', onMessage);
    };
  }, [webConfig?.cookieField]);

  const startExtensionLogin = (forceInteractive = false) => {
    if (!webConfig?.url || extPending) return;
    setError(null);
    const requestId = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : String(Date.now());
    extRequestIdRef.current = requestId;
    setExtPending(true);
    window.postMessage(
      {
        source: WEB_SOURCE,
        type: 'start-login',
        requestId,
        url: webConfig.url,
        cookieUrl: webConfig.cookieUrl || webConfig.url,
        cookieField: webConfig.cookieField || fields[0]?.id || 'cookie',
        requiredCookies: webConfig.requiredCookies ?? [],
        forceInteractive,
      },
      window.location.origin,
    );
  };

  // Initialize plugin login prompt
  useEffect(() => {
    if (!loginPluginId) return;
    let cancelled = false;
    completingRef.current = false;
    activeSessionRef.current = null;
    proxyStartingRef.current = false;
    lastAttemptedAutoCookieRef.current = null;

    setLoadingPrompt(true);
    setStartingProxy(false);
    setError(null);
    setFields([]);
    setInstructions('');
    setWebConfig(null);
    setTab('manual');
    setSessionId(null);
    setProxyUrl(null);
    setCurrentProxyUrl(null);
    setCookieCount(0);
    setManualValues({});

    void (async () => {
      try {
        const prompt = await pluginRuntime.getPluginLoginPrompt(loginPluginId);
        if (cancelled) return;
        if (!prompt) {
          setError('This plugin does not expose a login handler.');
          setLoadingPrompt(false);
          return;
        }
        setFields(prompt.fields);
        setInstructions(prompt.instructions || '');
        setWebConfig(prompt.web ?? null);

        if (prompt.web?.url && !isOriginLockedAuthUrl(prompt.web.url)) {
          setTab('proxied');
        } else {
          setTab('manual');
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          setTab('manual');
        }
      } finally {
        if (!cancelled) setLoadingPrompt(false);
      }
    })();

    return () => {
      cancelled = true;
      if (extRequestIdRef.current) {
        window.postMessage({ source: WEB_SOURCE, type: 'cancel-login', requestId: extRequestIdRef.current }, window.location.origin);
        extRequestIdRef.current = null;
      }
      setExtPending(false);
      const sid = activeSessionRef.current;
      activeSessionRef.current = null;
      if (sid) {
        void fetch(`/api/login-session/${sid}`, { method: 'DELETE' }).catch(() => {});
      }
    };
  }, [loginPluginId]);

  // Lazily create the Durable Object proxied login session when Proxied Browser tab is active
  useEffect(() => {
    if (!loginPluginId || loadingPrompt || tab !== 'proxied' || !webConfig?.url || sessionId || proxyStartingRef.current) return;
    let cancelled = false;
    proxyStartingRef.current = true;
    setStartingProxy(true);
    setError(null);

    void (async () => {
      try {
        const res = await fetch('/api/login-session/create', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            url: webConfig.url,
            cookieUrl: webConfig.cookieUrl,
            cookieField: webConfig.cookieField || fields[0]?.id || 'cookie',
            requiredCookies: webConfig.requiredCookies ?? [],
            allowedHosts: webConfig.allowedHosts ?? [],
          }),
        });
        if (!res.ok) throw new Error(`Could not start proxied login (${res.status})`);
        const data = (await res.json()) as { sessionId: string; proxyStartUrl: string };
        if (cancelled) {
          void fetch(`/api/login-session/${data.sessionId}`, { method: 'DELETE' }).catch(() => {});
          return;
        }
        activeSessionRef.current = data.sessionId;
        setSessionId(data.sessionId);
        setProxyUrl(data.proxyStartUrl);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          setTab('manual');
        }
      } finally {
        proxyStartingRef.current = false;
        if (!cancelled) setStartingProxy(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [loginPluginId, loadingPrompt, tab, webConfig, fields, sessionId]);

  const finishLogin = async (values: Record<string, string>) => {
    if (!loginPluginId || completingRef.current) return;
    completingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const normalized: Record<string, string> = {};
      for (const [k, v] of Object.entries(values)) {
        normalized[k] = normalizeCredentialValue(v, k);
      }
      const state = await pluginRuntime.loginPlugin(loginPluginId, normalized);
      if (!state.loggedIn) {
        throw new Error(webConfig?.labels?.error || 'Could not verify this session. Please try again.');
      }
      showToast(`Signed in to ${pluginRecord?.manifest.name || loginPluginId}${state.accountName ? ` as ${state.accountName}` : ''}`);
      closePluginLogin();
      if (homeSelection === loginPluginId) {
        void refreshHomeShelves();
        void refreshPluginLibrary(false);
      }
    } catch (err) {
      completingRef.current = false;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  finishLoginRef.current = finishLogin;

  // Poll server-side cookie jar until requiredCookies are captured
  useEffect(() => {
    if (!sessionId || !loginPluginId || tab !== 'proxied') return;
    let active = true;
    let consecutiveFailures = 0;
    const timer = window.setInterval(async () => {
      if (!active || completingRef.current || document.hidden) return;
      try {
        const res = await fetch(`/api/login-session/${sessionId}/status`);
        if (!res.ok) {
          consecutiveFailures += 1;
          if (res.status === 404 || res.status === 410 || consecutiveFailures >= 3) {
            active = false;
            window.clearInterval(timer);
            setError(`Proxied login session expired or failed (${res.status}). Switch to Cookie / Token or reopen to retry.`);
            setSessionId(null);
            setProxyUrl(null);
          }
          return;
        }
        consecutiveFailures = 0;
        const data = (await res.json()) as {
          completed: boolean;
          cookieField: string;
          cookieValue: string | null;
          cookieCount: number;
          currentUrl?: string;
        };
        if (!active) return;
        setCookieCount(data.cookieCount || 0);
        if (data.currentUrl) setCurrentProxyUrl(data.currentUrl);
        if (data.completed && data.cookieValue && lastAttemptedAutoCookieRef.current !== data.cookieValue) {
          lastAttemptedAutoCookieRef.current = data.cookieValue;
          await finishLoginRef.current({ [data.cookieField || 'cookie']: data.cookieValue });
        }
      } catch {
        consecutiveFailures += 1;
        if (consecutiveFailures >= 5) {
          active = false;
          window.clearInterval(timer);
          setError('Lost connection to proxied login session. Switch to Cookie / Token or reopen to retry.');
        }
      }
    }, 2500);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [sessionId, loginPluginId, tab]);

  if (!loginPluginId) return null;

  const labels = webConfig?.labels;
  const rawTitle = labels?.title || webConfig?.title || pluginRecord?.manifest.name || loginPluginId;
  const heading = /^sign\s+in\b/i.test(rawTitle) ? rawTitle : `Sign in to ${rawTitle}`;
  const openUrl = webConfig?.cookieUrl || webConfig?.url || null;
  const requiredCookies = webConfig?.requiredCookies ?? [];
  const singleCookieOnly = requiredCookies.length === 1;
  let openHost = '';
  try {
    if (openUrl) openHost = new URL(openUrl).hostname;
  } catch {
    openHost = '';
  }

  return (
    <div
      className="settings-backdrop login-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={heading}
      onClick={(e) => {
        if (e.target === e.currentTarget) closePluginLogin();
      }}
    >
      <div className="login-modal-dialog">
        <div className="login-modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Lock size={18} style={{ color: 'var(--md-primary)' }} />
            <div>
              <div style={{ fontWeight: 700, fontSize: '1.02rem' }}>{heading}</div>
              <div style={{ fontSize: '0.76rem', color: 'var(--md-on-surface-variant)' }}>
                {tab === 'proxied'
                  ? `Proxied session · ${cookieCount} cookies captured · Auto-completes when authenticated`
                  : 'Paste cookie value/row, Copy as cURL (cmd/bash), Copy as fetch, or Cookie-Editor JSON'}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {webConfig && (
              <div className="chip-row">
                <button
                  type="button"
                  className={`chip ${tab === 'manual' ? 'active' : ''}`}
                  onClick={() => setTab('manual')}
                >
                  <KeyRound size={13} style={{ marginRight: 5, verticalAlign: -2 }} />
                  Cookie / Token
                </button>
                <button
                  type="button"
                  className={`chip ${tab === 'proxied' ? 'active' : ''}`}
                  onClick={() => setTab('proxied')}
                >
                  <Globe size={13} style={{ marginRight: 5, verticalAlign: -2 }} />
                  Proxied Browser
                </button>
              </div>
            )}
            <button className="icon-btn" onClick={closePluginLogin} aria-label="Close sign in">
              <X size={18} />
            </button>
          </div>
        </div>

        {error && (
          <div
            style={{
              margin: '10px 16px 0',
              padding: '8px 12px',
              borderRadius: 10,
              background: 'var(--danger-container)',
              color: 'var(--danger)',
              fontSize: '0.82rem',
            }}
          >
            {error}
          </div>
        )}

        {loadingPrompt || (tab === 'proxied' && startingProxy) ? (
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--md-on-surface-variant)' }}>
            {loadingPrompt ? 'Preparing sign-in...' : 'Starting proxied login session...'}
          </div>
        ) : tab === 'proxied' && proxyUrl ? (
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
            <div className="login-proxy-bar">
              <ShieldCheck size={14} style={{ color: 'var(--mint)', flexShrink: 0 }} />
              <span className="mono" style={{ flex: 1, fontSize: '0.74rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {currentProxyUrl || webConfig?.url}
              </span>
              <button
                type="button"
                className="icon-btn"
                style={{ width: 26, height: 26 }}
                title="Reload proxied frame"
                onClick={() => setIframeKey((k) => k + 1)}
              >
                <RefreshCw size={13} />
              </button>
            </div>
            <iframe
              key={iframeKey}
              src={proxyUrl}
              title={heading}
              className="login-proxy-iframe"
              sandbox="allow-forms allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-modals"
            />
            <div className="login-proxy-footer" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
              <span>
                Waiting for session cookies ({requiredCookies.join(', ') || 'session'}).
                {originLocked
                  ? ' This provider enforces domain-locked reCAPTCHA / BotGuard in iframes — use Cookie / Token if submission fails.'
                  : ' If this provider blocks embedded sign-in, use Cookie / Token.'}
              </span>
              <button type="button" className="btn btn-tonal btn-sm" onClick={() => setTab('manual')}>
                <KeyRound size={13} /> Use Cookie / cURL
              </button>
            </div>
          </div>
        ) : (
          <form
            style={{ padding: 22, display: 'flex', flexDirection: 'column', gap: 14, overflowY: 'auto' }}
            onSubmit={(e) => {
              e.preventDefault();
              void finishLogin(manualValues);
            }}
          >
            {webConfig && (
              <div
                className="surface-card"
                style={{
                  padding: '14px 16px',
                  border: extVersion ? '1px solid var(--mint)' : '1px solid var(--md-primary)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                {extVersion ? (
                  <>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                      <div>
                        <div style={{ fontWeight: 700, fontSize: '0.9rem', color: 'var(--md-on-surface)', display: 'flex', alignItems: 'center', gap: 6 }}>
                          <ShieldCheck size={16} style={{ color: 'var(--mint)' }} />
                          Browser Login Companion connected (v{extVersion})
                        </div>
                        <div style={{ fontSize: '0.78rem', color: 'var(--md-on-surface-variant)', marginTop: 2 }}>
                          Signs in directly on <strong>{openHost || 'the real site'}</strong> where CAPTCHAs, BotGuard, passkeys, and 2FA work natively.
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={extPending || submitting}
                          onClick={() => startExtensionLogin(false)}
                        >
                          <Globe size={14} /> {extPending ? 'Waiting for browser sign-in...' : 'Sign in with Browser'}
                        </button>
                      </div>
                    </div>
                    {extPending && (
                      <div style={{ fontSize: '0.76rem', color: 'var(--md-on-surface-variant)' }}>
                        Finish signing in inside the opened browser tab — this dialog will complete automatically.
                      </div>
                    )}
                  </>
                ) : (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                    <div style={{ flex: 1, minWidth: 220 }}>
                      <div style={{ fontWeight: 700, fontSize: '0.9rem', color: 'var(--md-on-surface)' }}>
                        1-Click Sign-In Extension (Brave / Chrome / Edge)
                      </div>
                      <div style={{ fontSize: '0.78rem', color: 'var(--md-on-surface-variant)', marginTop: 2, lineHeight: 1.45 }}>
                        Unzip → open <code>brave://extensions</code> (or <code>chrome://extensions</code>) → enable <strong>Developer mode</strong> → <strong>Load unpacked</strong>. Works generically for every plugin with zero cookie copying.
                      </div>
                    </div>
                    <a
                      href={EXTENSION_DOWNLOAD_URL}
                      download="metrofuse-login-companion.zip"
                      className="btn btn-primary btn-sm"
                      style={{ textDecoration: 'none', flexShrink: 0 }}
                    >
                      <Download size={14} /> Download Extension (.zip)
                    </a>
                  </div>
                )}
              </div>
            )}
            {originLocked && openHost && !extVersion && (
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 10,
                  background: 'var(--md-surface-container-high)',
                  fontSize: '0.8rem',
                  lineHeight: 1.45,
                  color: 'var(--md-on-surface-variant)',
                }}
              >
                <strong style={{ color: 'var(--md-on-surface)' }}>Why the extension or Cookie / Token?</strong>{' '}
                {openHost} enforces domain-locked reCAPTCHA / BotGuard against embedded login frames.
                The extension opens the real login tab so you never touch DevTools.
              </div>
            )}
            {instructions && !originLocked && (
              <div style={{ fontSize: '0.84rem', color: 'var(--md-on-surface-variant)', lineHeight: 1.5 }}>
                {instructions}
              </div>
            )}
            {openUrl && (
              <div
                className="surface-card"
                style={{ padding: '12px 14px', fontSize: '0.8rem', lineHeight: 1.55, color: 'var(--md-on-surface-variant)' }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6, gap: 8 }}>
                  <strong style={{ color: 'var(--md-on-surface)' }}>Fastest way to sign in</strong>
                  <a
                    href={openUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="btn btn-tonal btn-sm"
                    style={{ textDecoration: 'none' }}
                  >
                    Open {openHost || 'site'} <ExternalLink size={12} />
                  </a>
                </div>
                {singleCookieOnly ? (
                  <ol style={{ margin: 0, paddingLeft: 18 }}>
                    <li>
                      Open <strong>{openHost || openUrl}</strong> while signed in, press <code>F12</code> → <strong>Application</strong> → <strong>Cookies</strong> → <code>{openUrl}</code>.
                    </li>
                    <li>
                      Find <code>{requiredCookies[0]}</code>, copy its <strong>Value</strong> (or the whole row), and paste below.
                    </li>
                    <li>
                      <em>Or</em> in <strong>Network</strong> → filter <strong>Doc</strong> → reload → right-click the main page request → <strong>Copy as cURL</strong> (avoid API XHRs that omit cookies).
                    </li>
                  </ol>
                ) : (
                  <ol style={{ margin: 0, paddingLeft: 18 }}>
                    <li>
                      Open <strong>{openHost || openUrl}</strong> while signed in, press <code>F12</code> → <strong>Network</strong> → click <strong>Fetch/XHR</strong> (or <strong>Doc</strong>).
                    </li>
                    <li>
                      Click a request to <code>{openHost}</code> (e.g. <code>browse</code>) → right-click → <strong>Copy → Copy as cURL (cmd or bash)</strong> or export all cookies with <strong>Cookie-Editor (JSON)</strong>.
                    </li>
                    <li>Paste it straight into the box below — MetroFuse extracts all required cookies automatically.</li>
                  </ol>
                )}
              </div>
            )}
            {fields.map((field) => {
              const rawVal = manualValues[field.id] ?? '';
              const preview = inspectCredentialPreview(rawVal, field.id, requiredCookies);
              return (
                <label key={field.id} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <span style={{ fontSize: '0.84rem', fontWeight: 600 }}>{field.label}</span>
                  <textarea
                    rows={4}
                    required
                    placeholder={
                      singleCookieOnly
                        ? `Paste ${requiredCookies[0]} value, DevTools cookie row, Copy as cURL, or Cookie-Editor JSON...`
                        : 'Paste Copy as cURL (cmd or bash), Copy as fetch, PowerShell, Cookie-Editor JSON, or full cookie header...'
                    }
                    value={rawVal}
                    onChange={(e) => setManualValues((prev) => ({ ...prev, [field.id]: e.target.value }))}
                    className="mono"
                    style={{
                      padding: '10px 12px',
                      borderRadius: 12,
                      border: '1px solid var(--md-outline-variant)',
                      background: 'var(--md-surface-container)',
                      fontSize: '0.8rem',
                      resize: 'vertical',
                    }}
                  />
                  {preview.kind !== 'empty' && (
                    <div
                      style={{
                        fontSize: '0.76rem',
                        lineHeight: 1.4,
                        color: preview.warning ? 'var(--danger)' : 'var(--mint)',
                      }}
                    >
                      {preview.warning
                        ? `⚠ ${preview.warning}`
                        : preview.kind === 'cookies'
                          ? `✓ Detected ${preview.cookieCount} cookie${preview.cookieCount === 1 ? '' : 's'}${preview.foundRequired.length ? ` (found ${preview.foundRequired.join(', ')})` : ''} — ready to verify`
                          : '✓ Detected raw token — ready to verify'}
                    </div>
                  )}
                </label>
              );
            })}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn btn-ghost btn-sm" onClick={closePluginLogin}>
                {labels?.cancel || 'Cancel'}
              </button>
              <button type="submit" className="btn btn-primary btn-sm" disabled={submitting}>
                {submitting ? 'Verifying...' : labels?.login || 'Sign in'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
