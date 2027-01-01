import { describe, expect, it } from 'vitest';
import { inspectCredentialPreview, isOriginLockedAuthUrl, normalizeCredentialValue } from '../credentialParser';

describe('credentialParser', () => {
  it('parses Windows Chrome Copy as cURL (cmd) with caret-quoted -b', () => {
    const cmdCurl = [
      'curl ^"https://music.youtube.com/youtubei/v1/browse?prettyPrint=false^" ^',
      '  -H ^"accept: */*^" ^',
      '  -b ^"VISITOR_INFO1_LIVE=abc; SAPISID=12345/AbCdEf; __Secure-3PAPISID=999/XyZ^" ^',
      '  -H ^"origin: https://music.youtube.com^"',
    ].join('\r\n');
    expect(normalizeCredentialValue(cmdCurl, 'cookie')).toBe(
      'VISITOR_INFO1_LIVE=abc; SAPISID=12345/AbCdEf; __Secure-3PAPISID=999/XyZ',
    );
  });

  it('parses Windows Chrome Copy as cURL (cmd) even when cookies contain escaped quotes ^\\^" or ^"^"', () => {
    const cmdCurl = [
      'curl ^"https://music.youtube.com/youtubei/v1/browse^" ^',
      '  -b ^"PREF=tz=Europe.London^&f6=40000000; QUOTED=^\\^"abc^\\^"; SAPISID=123/real_val; __Secure-3PAPISID=123/real_val^" ^',
      '  -H ^"user-agent: Mozilla/5.0^"',
    ].join('\r\n');
    expect(normalizeCredentialValue(cmdCurl, 'cookie')).toBe(
      'PREF=tz=Europe.London&f6=40000000; QUOTED="abc"; SAPISID=123/real_val; __Secure-3PAPISID=123/real_val',
    );
  });

  it('parses Copy as cURL (bash) even when cookie values contain double quotes', () => {
    const bashCurl = [
      "curl 'https://open.spotify.com/api/token' \\",
      "  -b 'sp_landing=2026-01-01; quoted=\"foo\"; sp_dc=METROFUSE_TEST_COOKIE_01; sp_t=device999' \\",
      "  -H 'accept: application/json'",
    ].join('\n');
    expect(normalizeCredentialValue(bashCurl, 'cookie')).toBe(
      'sp_landing=2026-01-01; quoted="foo"; sp_dc=METROFUSE_TEST_COOKIE_01; sp_t=device999',
    );
  });

  it('parses Chrome DevTools Application -> Cookies table rows without confusing them with Netscape format', () => {
    const devtoolsRow = 'sp_dc\tMETROFUSE_TEST_COOKIE_02\t.spotify.com\t/\t2027-12-31T00:00:00.000Z\t180\t✓\t✓\tLax\tMedium';
    expect(normalizeCredentialValue(devtoolsRow, 'cookie')).toBe('sp_dc=METROFUSE_TEST_COOKIE_02');
  });

  it('parses Netscape cookies.txt strictly', () => {
    const netscape = '# Netscape HTTP Cookie File\n.spotify.com\tTRUE\t/\tTRUE\t1893456000\tsp_dc\tMETROFUSE_TEST_COOKIE_03';
    expect(normalizeCredentialValue(netscape, 'cookie')).toBe('sp_dc=METROFUSE_TEST_COOKIE_03');
  });

  it('parses Copy as cURL with -H cookie header in bash or cmd', () => {
    const cmdHeader = 'curl ^"https://open.spotify.com/^" ^\r\n  -H ^"Cookie: sp_dc=AQD_xyz; sp_t=123^"';
    expect(normalizeCredentialValue(cmdHeader, 'cookie')).toBe('sp_dc=AQD_xyz; sp_t=123');
  });

  it('extracts SoundCloud Authorization: OAuth token from Copy as cURL when fieldId is token', () => {
    const scCurl = [
      "curl 'https://api-v2.soundcloud.com/me' \\",
      "  -H 'accept: application/json' \\",
      "  -H 'authorization: OAuth 2-299999-123456789-abcdef1234567890'",
    ].join('\n');
    expect(normalizeCredentialValue(scCurl, 'token')).toBe('2-299999-123456789-abcdef1234567890');
  });

  it('parses Chrome Copy as fetch headers object', () => {
    const fetchSnippet = `fetch("https://music.youtube.com/youtubei/v1/browse", {
      "headers": {
        "accept": "*/*",
        "cookie": "SAPISID=abc/123; __Secure-3PAPISID=abc/123"
      },
      "method": "POST"
    });`;
    expect(normalizeCredentialValue(fetchSnippet, 'cookie')).toBe('SAPISID=abc/123; __Secure-3PAPISID=abc/123');
  });

  it('parses Copy as PowerShell cookie container lines', () => {
    const ps = `$session = New-Object Microsoft.PowerShell.Commands.WebRequestSession
$session.Cookies.Add((New-Object System.Net.Cookie("sp_dc", "AQD_ps_token", "/", ".spotify.com")))
$session.Cookies.Add((New-Object System.Net.Cookie("sp_t", "dev_123", "/", ".spotify.com")))`;
    expect(normalizeCredentialValue(ps, 'cookie')).toBe('sp_dc=AQD_ps_token; sp_t=dev_123');
  });

  it('parses Cookie-Editor JSON array', () => {
    const json = JSON.stringify([
      { name: 'sp_dc', value: 'AQD_json_token' },
      { name: 'sp_t', value: 'dev_json' },
    ]);
    expect(normalizeCredentialValue(json, 'cookie')).toBe('sp_dc=AQD_json_token; sp_t=dev_json');
  });

  it('warns when a pasted cURL has no Cookie header (e.g. api-partner.spotify.com Bearer XHR)', () => {
    const noCookieCurl = `curl 'https://api-partner.spotify.com/pathfinder/v2/query' -H 'authorization: Bearer BQD123'`;
    const preview = inspectCredentialPreview(noCookieCurl, 'cookie', ['sp_dc']);
    expect(preview.kind).toBe('unrecognized-curl');
    expect(preview.warning).toContain('no Cookie header');
  });

  it('identifies origin-locked auth hosts generically by URL', () => {
    expect(isOriginLockedAuthUrl('https://accounts.spotify.com/login')).toBe(true);
    expect(isOriginLockedAuthUrl('https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fmusic.youtube.com')).toBe(true);
    expect(isOriginLockedAuthUrl('https://accounts.google.co.uk/ServiceLogin')).toBe(true);
    expect(isOriginLockedAuthUrl('https://www.deezer.com/login')).toBe(false);
    expect(isOriginLockedAuthUrl('https://soundcloud.com/signin')).toBe(false);
  });

  it('strips Set-Cookie prefix and preserves unbalanced trailing quote inside cookie values', () => {
    expect(normalizeCredentialValue('Set-Cookie: sp_dc=AQD_abc; sp_landing="https://open.spotify.com/"', 'cookie')).toBe(
      'sp_dc=AQD_abc; sp_landing="https://open.spotify.com/"',
    );
  });

  it('deduplicates Cookie-Editor JSON arrays keeping the last entry', () => {
    const json = JSON.stringify([
      { name: 'SAPISID', value: 'old_val' },
      { name: 'SID', value: 'sid_val' },
      { name: 'SAPISID', value: 'new_val' },
    ]);
    expect(normalizeCredentialValue(json, 'cookie')).toBe('SAPISID=new_val; SID=sid_val');
  });

  it('handles arl field names like cookie fields', () => {
    expect(normalizeCredentialValue('Cookie: arl=abc123; sid=xyz', 'arl')).toBe('arl=abc123; sid=xyz');
  });
});
