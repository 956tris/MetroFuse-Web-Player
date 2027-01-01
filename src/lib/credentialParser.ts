/**
 * Detects whether a login start URL belongs to an upstream identity host known
 * to enforce domain-locked reCAPTCHA Enterprise or BotGuard checks that fail
 * inside reverse-proxied cross-origin iframes. Purely URL-based (no plugin IDs).
 */
export function isOriginLockedAuthUrl(rawUrl?: string | null): boolean {
  if (!rawUrl) return false;
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    if (host === 'accounts.spotify.com') return true;
    if (host === 'accounts.google.com' || /^accounts\.google\.[a-z]{2,3}(?:\.[a-z]{2})?$/.test(host)) return true;
    if (host === 'appleid.apple.com' || host === 'idmsa.apple.com') return true;
    return false;
  } catch {
    return false;
  }
}

function unescapeCmdCaret(raw: string): string {
  // Chrome "Copy as cURL (cmd)" escapes special cmd chars with `^`, `^\^"`, `^"^"`, and `%%`
  let out = '';
  const cleaned = raw.replace(/\^\r?\n/g, '');
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (ch === '^' && i + 1 < cleaned.length) {
      const next = cleaned[i + 1];
      if (next === '\\' && cleaned.slice(i, i + 4) === '^\\^"') {
        out += '"';
        i += 3;
        continue;
      }
      if (next === '"' && cleaned.slice(i, i + 4) === '^"^"') {
        out += '"';
        i += 3;
        continue;
      }
      if (next === '^' && cleaned[i + 2] === '!') {
        out += '!';
        i += 2;
        continue;
      }
      if ('^"&|<>%!\\'.includes(next)) {
        out += next;
        i += 1;
        continue;
      }
    }
    if (ch === '%' && cleaned[i + 1] === '%') {
      out += '%';
      i += 1;
      continue;
    }
    out += ch;
  }
  return out.trim();
}

function readCmdCaretQuoted(rest: string): string | null {
  // Starts with `^"` and ends with an unescaped `^"` (not `^\^"`, not `^"^"`, not preceded by `^^`)
  if (!rest.startsWith('^"')) return null;
  for (let i = 2; i < rest.length; i++) {
    if (rest[i] === '^') {
      const slice4 = rest.slice(i, i + 4);
      if (slice4 === '^\\^"' || slice4 === '^"^"') {
        i += 3;
        continue;
      }
      if (rest[i + 1] === '^') {
        i += 1;
        continue;
      }
      if (rest[i + 1] === '"') {
        return unescapeCmdCaret(rest.slice(2, i));
      }
    }
  }
  return null;
}

function readQuotedArg(rest: string): string | null {
  // 1. Windows CMD caret-quoted: ^"...^"
  if (rest.startsWith('^"')) {
    return readCmdCaretQuoted(rest);
  }

  // 2. Bash ANSI-C single-quoted: $'...'
  if (rest.startsWith("$'")) {
    let out = '';
    for (let i = 2; i < rest.length; i++) {
      if (rest[i] === '\\' && i + 1 < rest.length) {
        out += rest[++i];
      } else if (rest[i] === "'") {
        return out;
      } else {
        out += rest[i];
      }
    }
  }

  // 3. Single-quoted (bash/sh): '...' with '\'' escape; double-quotes inside are preserved verbatim!
  if (rest.startsWith("'")) {
    let out = '';
    for (let i = 1; i < rest.length; i++) {
      if (rest[i] === "'") {
        if (rest.slice(i, i + 4) === "'\\''") {
          out += "'";
          i += 3;
          continue;
        }
        return out;
      }
      out += rest[i];
    }
  }

  // 4. Double-quoted: "..." with \" escape
  if (rest.startsWith('"')) {
    let out = '';
    for (let i = 1; i < rest.length; i++) {
      if (rest[i] === '\\' && i + 1 < rest.length) {
        out += rest[++i];
      } else if (rest[i] === '"') {
        return out;
      } else {
        out += rest[i];
      }
    }
  }

  return null;
}

function extractAllFlagValues(input: string, flagRe: RegExp): string[] {
  const results: string[] = [];
  const re = new RegExp(flagRe.source, flagRe.flags.includes('g') ? flagRe.flags : flagRe.flags + 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(input)) !== null) {
    const start = m.index + m[0].length;
    const val = readQuotedArg(input.slice(start));
    if (val) results.push(val);
  }
  return results;
}

function extractHeaderFromCurl(input: string, headerName: string): string | null {
  const values = extractAllFlagValues(input, /(?:^|\s)(?:-H|--header)\s+/i);
  const prefixRe = new RegExp(`^${headerName}\\s*:\\s*(.+)$`, 'i');
  for (const val of values) {
    const hm = prefixRe.exec(val.trim());
    if (hm?.[1]) return hm[1].replace(/[\r\n]+/g, ' ').trim();
  }
  return null;
}

function stripWrappingQuotes(value: string): string {
  const s = value.trim();
  if (s.length >= 2 && ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))) {
    return s.slice(1, -1);
  }
  return s;
}

function dedupeCookiePairs(rawPairs: string[]): string {
  const deduped = new Map<string, string>();
  const keyOrder = new Map<string, string>();
  for (const part of rawPairs) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (!k) continue;
    const lk = k.toLowerCase();
    keyOrder.set(lk, k);
    deduped.set(lk, v);
  }
  return Array.from(deduped.entries())
    .map(([lk, v]) => `${keyOrder.get(lk) || lk}=${v}`)
    .join('; ');
}

/**
 * Normalizes pasted credentials generically when a plugin expects a cookie header or token:
 * Supports raw cookie strings, `Cookie: ...`, `Set-Cookie: ...`, full DevTools request headers,
 * DevTools Application -> Cookies table rows, `Copy as cURL (bash)` and Windows `Copy as cURL (cmd)`,
 * `Copy as fetch`, `Copy as PowerShell`, Cookie-Editor JSON arrays,
 * Netscape `cookies.txt` exports, and `Authorization: OAuth/Bearer ...` headers for token fields.
 */
export function normalizeCredentialValue(raw: string, fieldId: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const isCookieLikeField = /cookie|session|token|arl/i.test(fieldId);
  const isTokenField = /token/i.test(fieldId) && !/cookie/i.test(fieldId);
  if (!isCookieLikeField) {
    return trimmed.replace(/[\r\n]+/g, ' ').trim();
  }

  // 1. JSON array export (e.g. Cookie-Editor)
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as Array<{ name?: string; value?: string }>;
      if (Array.isArray(parsed)) {
        const pairs = parsed
          .filter((c) => c && typeof c.name === 'string' && typeof c.value === 'string' && c.name.trim())
          .map((c) => `${c.name!.trim()}=${c.value!.trim()}`);
        if (pairs.length > 0) return dedupeCookiePairs(pairs);
      }
    } catch {
      // Fall through
    }
  }

  // 2. Chrome/Firefox/Edge "Copy as cURL (bash)" or Windows "Copy as cURL (cmd)"
  if (/^\s*curl(?:\.exe)?\s+/i.test(trimmed) || /(?:^|\s)(?:-b|--cookie|-H|--header)\s+(?:\^"|['"$])/i.test(trimmed)) {
    const cookieFlags = extractAllFlagValues(trimmed, /(?:^|\s)(?:-b|--cookie)\s+/i);
    if (cookieFlags.length > 0) {
      return cookieFlags.map((v) => v.replace(/[\r\n]+/g, ' ').trim()).join('; ');
    }

    const cookieHdr = extractHeaderFromCurl(trimmed, 'cookie');
    if (cookieHdr) return cookieHdr;

    if (isTokenField) {
      const authHdr = extractHeaderFromCurl(trimmed, 'authorization');
      if (authHdr) return authHdr.replace(/^(?:OAuth|Bearer)\s+/i, '').trim();
    }
  }

  // 3. Chrome "Copy as PowerShell" ($session.Cookies.Add((New-Object System.Net.Cookie("name", "value", ...))))
  if (/System\.Net\.Cookie\s*\(/i.test(trimmed)) {
    const pairs: string[] = [];
    const psRe = /System\.Net\.Cookie\s*\(\s*["']([^"']+)["']\s*,\s*["']([^"']*)["']/gi;
    let m: RegExpExecArray | null;
    while ((m = psRe.exec(trimmed)) !== null) {
      if (m[1].trim()) pairs.push(`${m[1].trim()}=${m[2]}`);
    }
    if (pairs.length > 0) return pairs.join('; ');
  }

  // 4. Chrome "Copy as fetch" / "Copy as fetch (Node.js)" ("cookie": "...")
  const fetchCookie =
    /["']cookie["']\s*:\s*"((?:\\.|[^"\\])+)"/i.exec(trimmed) ??
    /["']cookie["']\s*:\s*'((?:\\.|[^'\\])+)'/i.exec(trimmed);
  if (fetchCookie?.[1]) {
    return fetchCookie[1].replace(/\\(["'\\])/g, '$1').replace(/[\r\n]+/g, ' ').trim();
  }
  if (isTokenField) {
    const fetchAuth =
      /["']authorization["']\s*:\s*"((?:\\.|[^"\\])+)"/i.exec(trimmed) ??
      /["']authorization["']\s*:\s*'((?:\\.|[^'\\])+)'/i.exec(trimmed);
    if (fetchAuth?.[1]) {
      return fetchAuth[1]
        .replace(/\\(["'\\])/g, '$1')
        .replace(/^(?:OAuth|Bearer)\s+/i, '')
        .trim();
    }
  }

  // 5. Raw multi-line DevTools Request Headers ("cookie: ..." / "set-cookie: ..." or "cookie\n...")
  const lines = trimmed.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const inlineMatch = /^(?:set-)?cookie\s*:\s*(.+)$/i.exec(line);
    if (inlineMatch?.[1]) return inlineMatch[1].trim();
    if (/^(?:set-)?cookie\s*:?$/i.test(line) && lines[i + 1]?.trim()) {
      return lines[i + 1].trim();
    }
  }
  if (isTokenField) {
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      const inlineAuth = /^authorization\s*:\s*(.+)$/i.exec(line);
      if (inlineAuth?.[1]) return inlineAuth[1].replace(/^(?:OAuth|Bearer)\s+/i, '').trim();
      if (/^authorization\s*:?$/i.test(line) && lines[i + 1]?.trim()) {
        return lines[i + 1].trim().replace(/^(?:OAuth|Bearer)\s+/i, '').trim();
      }
    }
  }

  // 6. Netscape cookies.txt (strict: col1=TRUE|FALSE, col2=/path, col3=TRUE|FALSE, col5=name, col6=value)
  const netscapePairs: string[] = [];
  for (const line of lines) {
    if (!line || line.startsWith('#')) continue;
    const cols = line.split('\t');
    if (
      cols.length >= 7 &&
      /^(?:TRUE|FALSE)$/i.test(cols[1].trim()) &&
      cols[2].trim().startsWith('/') &&
      /^(?:TRUE|FALSE)$/i.test(cols[3].trim()) &&
      cols[5].trim()
    ) {
      netscapePairs.push(`${cols[5].trim()}=${cols[6].trim()}`);
    }
  }
  if (netscapePairs.length > 0) return netscapePairs.join('; ');

  // 7. Chrome/Edge/Firefox DevTools Application -> Cookies table copy (Name \t Value \t Domain \t Path ...)
  const devtoolsTablePairs: string[] = [];
  for (const line of lines) {
    if (!line) continue;
    const cols = line.split('\t');
    if (
      cols.length >= 2 &&
      /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(cols[0].trim()) &&
      cols[1].trim() &&
      (cols.length === 2 || (cols.length >= 4 && cols[3].trim().startsWith('/')))
    ) {
      if (cols[0].trim().toLowerCase() === 'name' && cols[1].trim().toLowerCase() === 'value') continue;
      devtoolsTablePairs.push(`${cols[0].trim()}=${cols[1].trim()}`);
    }
  }
  if (devtoolsTablePairs.length > 0) return devtoolsTablePairs.join('; ');

  // 8. Plain token or cookie string
  const stripped = trimmed.replace(/^(?:set-)?cookie\s*:\s*/i, '').trim();
  if (!stripped.includes('=') && !stripped.includes('\n')) {
    return stripWrappingQuotes(stripped).replace(/^(?:OAuth|Bearer)\s+/i, '').trim();
  }
  return stripWrappingQuotes(stripped)
    .replace(/[\r\n]+/g, '; ')
    .replace(/;\s*;+/g, '; ')
    .trim();
}

export interface CredentialPreview {
  kind: 'empty' | 'cookies' | 'raw-token' | 'unrecognized-curl';
  cookieCount: number;
  foundRequired: string[];
  missingRequired: string[];
  warning?: string;
}

/**
 * Inspects a user's pasted credential before submission to give instant UI feedback.
 */
export function inspectCredentialPreview(
  raw: string,
  fieldId: string,
  requiredCookies: string[] = [],
): CredentialPreview {
  if (!raw.trim()) {
    return { kind: 'empty', cookieCount: 0, foundRequired: [], missingRequired: requiredCookies };
  }
  const normalized = normalizeCredentialValue(raw, fieldId);

  // Detect pasting a cURL/fetch that had NO cookie header at all (e.g. api-partner.spotify.com XHR!)
  if (/^\s*(?:curl(?:\.exe)?\s+|fetch\s*\()/i.test(normalized)) {
    return {
      kind: 'unrecognized-curl',
      cookieCount: 0,
      foundRequired: [],
      missingRequired: requiredCookies,
      warning:
        'That copied request has no Cookie header (many API calls only send Bearer tokens). Copy the main page ("Doc") request or copy the cookie directly from DevTools → Application → Cookies.',
    };
  }

  const parsedMap = new Map<string, string>();
  if (normalized.includes('=')) {
    for (const part of normalized.split(';')) {
      const eq = part.indexOf('=');
      if (eq <= 0) continue;
      const k = part.slice(0, eq).trim();
      const v = part.slice(eq + 1).trim();
      if (k && v) parsedMap.set(k.toLowerCase(), v);
    }
  }

  if (parsedMap.size === 0) {
    return {
      kind: 'raw-token',
      cookieCount: 0,
      foundRequired: [],
      missingRequired: [],
    };
  }

  const foundRequired: string[] = [];
  const missingRequired: string[] = [];
  for (const req of requiredCookies) {
    if (parsedMap.has(req.toLowerCase())) foundRequired.push(req);
    else missingRequired.push(req);
  }

  const hasAnyRequired = requiredCookies.length === 0 || foundRequired.length > 0;
  let warning: string | undefined;
  if (!hasAnyRequired) {
    warning = `Parsed ${parsedMap.size} cookies, but missing required cookie (${requiredCookies.join(' or ')}).`;
  } else if (
    parsedMap.size === 1 &&
    requiredCookies.some((r) => /SAPISID/i.test(r))
  ) {
    warning = 'Only 1 cookie detected — Google/YouTube Music needs the full cookie header (SID, HSID, SSID, SAPISID, etc.) from Copy as cURL or Cookie-Editor JSON.';
  }

  return {
    kind: 'cookies',
    cookieCount: parsedMap.size,
    foundRequired,
    missingRequired: hasAnyRequired ? [] : missingRequired,
    warning,
  };
}
