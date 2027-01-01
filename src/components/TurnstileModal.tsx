import { useEffect, useRef, useState } from 'react';
import { ShieldCheck, X } from 'lucide-react';
import {
  exchangeTurnstileToken,
  installTurnstileGlobals,
  loadTurnstileScript,
  resolveTurnstileChallenge,
  subscribeTurnstileChallenge,
  TURNSTILE_ACTION,
  type TurnstileChallengeState,
} from '../lib/turnstileClient';

interface TurnstileApi {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      action?: string;
      theme?: 'dark' | 'light' | 'auto';
      callback?: (token: string) => void;
      'error-callback'?: () => void;
      'expired-callback'?: () => void;
    },
  ) => string;
  remove?: (widgetId: string) => void;
}

export function TurnstileModal() {
  const [challenge, setChallenge] = useState<TurnstileChallengeState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    installTurnstileGlobals();
    return subscribeTurnstileChallenge((next) => {
      setChallenge(next);
      setError(null);
      setVerifying(false);
    });
  }, []);

  useEffect(() => {
    if (!challenge || !hostRef.current) return;
    let cancelled = false;
    let widgetId: string | null = null;
    const container = hostRef.current;
    container.innerHTML = '';

    void loadTurnstileScript()
      .then(() => {
        if (cancelled) return;
        const api = (window as unknown as { turnstile?: TurnstileApi }).turnstile;
        if (!api?.render) {
          setError('Turnstile failed to initialize.');
          return;
        }
        widgetId = api.render(container, {
          sitekey: challenge.siteKey,
          action: TURNSTILE_ACTION,
          theme: 'dark',
          callback: (token) => {
            if (cancelled) return;
            setVerifying(true);
            setError(null);
            void exchangeTurnstileToken(challenge.relayOrigin, token)
              .then((sessionToken) => {
                if (!cancelled) resolveTurnstileChallenge(sessionToken);
              })
              .catch((err) => {
                if (!cancelled) {
                  setVerifying(false);
                  setError(err instanceof Error ? err.message : 'Verification failed.');
                }
              });
          },
          'error-callback': () => {
            if (!cancelled) setError('Verification error. Please try again.');
          },
          'expired-callback': () => {
            if (!cancelled) setError('Verification expired. Please try again.');
          },
        });
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not load Turnstile.');
      });

    return () => {
      cancelled = true;
      const api = (window as unknown as { turnstile?: TurnstileApi }).turnstile;
      if (widgetId && api?.remove) {
        try { api.remove(widgetId); } catch {}
      }
    };
  }, [challenge]);

  if (!challenge) return null;

  return (
    <div
      className="settings-backdrop login-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Verify session for FLAC relay"
      onClick={(e) => {
        if (e.target === e.currentTarget) resolveTurnstileChallenge(null);
      }}
    >
      <div
        className="surface-card"
        style={{
          width: 'min(380px, 94vw)',
          padding: 20,
          borderRadius: 20,
          border: '1px solid var(--md-outline-variant)',
          background: 'var(--md-surface)',
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
          boxShadow: '0 24px 64px rgba(0, 0, 0, 0.72)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <ShieldCheck size={18} style={{ color: 'var(--md-primary)' }} />
            <strong style={{ fontSize: '0.96rem' }}>Verify FLAC session</strong>
          </div>
          <button
            type="button"
            className="icon-btn"
            style={{ width: 28, height: 28 }}
            aria-label="Cancel verification"
            onClick={() => resolveTurnstileChallenge(null)}
          >
            <X size={16} />
          </button>
        </div>

        <div style={{ fontSize: '0.8rem', color: 'var(--md-on-surface-variant)', lineHeight: 1.45 }}>
          Quick Cloudflare check to protect the free FLAC relay from bots. Lasts 4 hours — playback never gets interrupted.
        </div>

        <div ref={hostRef} style={{ minHeight: 66, display: 'flex', alignItems: 'center', justifyContent: 'center' }} />

        {verifying && (
          <div style={{ fontSize: '0.78rem', color: 'var(--mint)', textAlign: 'center' }}>
            Starting verified FLAC session...
          </div>
        )}
        {error && (
          <div style={{ fontSize: '0.78rem', color: 'var(--danger)', textAlign: 'center' }}>
            {error}
          </div>
        )}
      </div>
    </div>
  );
}
