// Generic MetroFuse Login Companion service worker.
// Handles any plugin's { url, cookieUrl, cookieField, requiredCookies } request
// without hardcoding any specific provider.

const activeSessions = new Map(); // requestId -> session
const tabToRequestId = new Map(); // tabId -> requestId
const TIMEOUT_MS = 10 * 60 * 1000;

function formatCookieResult(cookies, cookieField, requiredCookies) {
  if (!Array.isArray(cookies) || cookies.length === 0) return null;
  const dedup = new Map();
  const keyOrder = new Map();
  for (const c of cookies) {
    if (!c || !c.name || typeof c.value !== 'string' || !c.value) continue;
    const lk = c.name.toLowerCase();
    keyOrder.set(lk, c.name);
    dedup.set(lk, c.value);
  }
  if (dedup.size === 0) return null;

  const req = Array.isArray(requiredCookies) ? requiredCookies.filter(Boolean) : [];
  if (req.length > 0 && !req.some((name) => dedup.has(String(name).toLowerCase()))) {
    return null;
  }

  let cookieValue = null;
  if (String(cookieField || '').toLowerCase() === 'token') {
    const matchedKey = req.find((name) => dedup.has(String(name).toLowerCase()));
    cookieValue = matchedKey ? dedup.get(String(matchedKey).toLowerCase()) : null;
  } else {
    cookieValue = Array.from(dedup.entries())
      .map(([lk, v]) => `${keyOrder.get(lk) || lk}=${v}`)
      .join('; ');
  }

  if (!cookieValue) return null;
  return { cookieValue, cookieCount: dedup.size };
}

async function readMatchingCookies(session) {
  const cookies = await chrome.cookies.getAll({ url: session.cookieUrl });
  return formatCookieResult(cookies, session.cookieField, session.requiredCookies);
}

function finishSession(requestId, payload, closeTab = false) {
  const session = activeSessions.get(requestId);
  if (!session) return;
  activeSessions.delete(requestId);
  if (session.timer) clearTimeout(session.timer);
  if (session.pollTimer) clearInterval(session.pollTimer);
  if (typeof session.loginTabId === 'number') {
    tabToRequestId.delete(session.loginTabId);
    if (closeTab) {
      chrome.tabs.remove(session.loginTabId).catch(() => {});
    }
  }
  if (typeof session.originTabId === 'number') {
    chrome.tabs
      .sendMessage(session.originTabId, {
        type: 'login-result',
        requestId,
        ...payload,
      })
      .catch(() => {});
  }
}

async function checkSession(requestId) {
  const session = activeSessions.get(requestId);
  if (!session) return false;
  try {
    const match = await readMatchingCookies(session);
    if (match) {
      finishSession(
        requestId,
        {
          ok: true,
          cookieField: session.cookieField,
          cookieValue: match.cookieValue,
          cookieCount: match.cookieCount,
        },
        true,
      );
      return true;
    }
  } catch {
    // Retry on next event/poll
  }
  return false;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;

  if (msg.type === 'cancel-login' && typeof msg.requestId === 'string') {
    finishSession(msg.requestId, { ok: false, error: 'Cancelled.' }, true);
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type !== 'start-login' || typeof msg.requestId !== 'string') return false;

  const originTabId = sender?.tab?.id;
  let targetUrl;
  let cookieUrl;
  try {
    targetUrl = new URL(msg.url);
    cookieUrl = new URL(msg.cookieUrl || targetUrl.origin);
    if (targetUrl.protocol !== 'https:' || cookieUrl.protocol !== 'https:') {
      throw new Error('Only HTTPS login URLs are supported.');
    }
  } catch (err) {
    sendResponse({
      immediate: true,
      ok: false,
      error: err instanceof Error ? err.message : 'Invalid login URL.',
    });
    return false;
  }

  // Cancel any prior active session for this origin tab
  for (const [existingId, s] of activeSessions.entries()) {
    if (s.originTabId === originTabId) {
      finishSession(existingId, { ok: false, error: 'Replaced by a new sign-in attempt.' }, false);
    }
  }

  const session = {
    requestId: msg.requestId,
    originTabId,
    loginTabId: null,
    url: targetUrl.toString(),
    cookieUrl: cookieUrl.toString(),
    cookieField: msg.cookieField || 'cookie',
    requiredCookies: Array.isArray(msg.requiredCookies) ? msg.requiredCookies : [],
    timer: null,
    pollTimer: null,
  };

  (async () => {
    // Fast path: if the user is already signed in in this browser, hand back immediately without flashing a tab!
    if (!msg.forceInteractive) {
      try {
        const existing = await readMatchingCookies(session);
        if (existing) {
          sendResponse({
            immediate: true,
            ok: true,
            cookieField: session.cookieField,
            cookieValue: existing.cookieValue,
            cookieCount: existing.cookieCount,
          });
          return;
        }
      } catch {
        // Fall through to opening real login tab
      }
    }

    const tab = await chrome.tabs.create({ url: session.url, active: true });
    session.loginTabId = tab.id;
    activeSessions.set(session.requestId, session);
    if (typeof tab.id === 'number') {
      tabToRequestId.set(tab.id, session.requestId);
    }
    session.timer = setTimeout(() => {
      finishSession(session.requestId, { ok: false, error: 'Browser sign-in timed out.' }, false);
    }, TIMEOUT_MS);
    session.pollTimer = setInterval(() => {
      void checkSession(session.requestId);
    }, 1500);

    sendResponse({ immediate: false, ok: true, pending: true });
  })().catch((err) => {
    sendResponse({
      immediate: true,
      ok: false,
      error: err instanceof Error ? err.message : 'Could not open browser login tab.',
    });
  });

  return true;
});

chrome.cookies.onChanged.addListener(() => {
  for (const requestId of Array.from(activeSessions.keys())) {
    void checkSession(requestId);
  }
});

chrome.tabs.onUpdated.addListener((tabId) => {
  const requestId = tabToRequestId.get(tabId);
  if (requestId) void checkSession(requestId);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  const requestId = tabToRequestId.get(tabId);
  if (!requestId) return;
  tabToRequestId.delete(tabId);
  // Check once more before reporting cancellation in case cookies landed right as the tab closed
  void checkSession(requestId).then((matched) => {
    if (!matched) {
      finishSession(requestId, { ok: false, error: 'Sign-in tab was closed before completing login.' }, false);
    }
  });
});
