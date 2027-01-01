(function () {
  const EXT_VERSION = '1.0.0';
  const EXT_SOURCE = 'metrofuse-login-extension';
  const WEB_SOURCE = 'metrofuse-web';

  try {
    document.documentElement.dataset.metrofuseLoginExt = EXT_VERSION;
  } catch {
    // Ignore if documentElement is unavailable
  }

  function announceReady() {
    try {
      document.documentElement.dataset.metrofuseLoginExt = EXT_VERSION;
      window.postMessage({ source: EXT_SOURCE, type: 'ready', version: EXT_VERSION }, window.location.origin);
    } catch {
      // Ignore
    }
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.source !== WEB_SOURCE) return;

    if (data.type === 'ping') {
      announceReady();
      return;
    }

    if (data.type === 'start-login' && typeof data.requestId === 'string') {
      chrome.runtime.sendMessage(
        {
          type: 'start-login',
          requestId: data.requestId,
          url: data.url,
          cookieUrl: data.cookieUrl,
          cookieField: data.cookieField || 'cookie',
          requiredCookies: Array.isArray(data.requiredCookies) ? data.requiredCookies : [],
          forceInteractive: Boolean(data.forceInteractive),
        },
        (response) => {
          if (chrome.runtime.lastError) {
            window.postMessage(
              {
                source: EXT_SOURCE,
                type: 'login-result',
                requestId: data.requestId,
                ok: false,
                error: chrome.runtime.lastError.message || 'Extension communication failed.',
              },
              window.location.origin,
            );
            return;
          }
          if (response && response.immediate) {
            window.postMessage(
              { source: EXT_SOURCE, type: 'login-result', requestId: data.requestId, ...response },
              window.location.origin,
            );
          }
        },
      );
      return;
    }

    if (data.type === 'cancel-login' && typeof data.requestId === 'string') {
      chrome.runtime.sendMessage({ type: 'cancel-login', requestId: data.requestId });
    }
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || msg.type !== 'login-result') return;
    window.postMessage({ source: EXT_SOURCE, ...msg }, window.location.origin);
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', announceReady, { once: true });
  } else {
    announceReady();
  }
})();
