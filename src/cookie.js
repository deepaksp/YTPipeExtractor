/**
 * Cookie parsing for the COOKIE secret.
 *
 * Accepts the shapes people actually paste:
 *   - header string:  SID=...; HSID=...; SSID=...
 *   - browser JSON:   [{"name":"SID","value":"..."}, ...]
 *   - Netscape file:  .youtube.com\tTRUE\t/\tTRUE\t<exp>\tSID\t<value>
 *   - a `cookie:` line copied from a cURL command
 */

export function parseCookieInput(value) {
  if (!value) return undefined;
  const raw = String(value).trim();
  if (!raw) return undefined;

  // JSON export (Cookie-Editor, EditThisCookie, Playwright, ...)
  if (raw.startsWith('[') || raw.startsWith('{')) {
    try {
      const data = JSON.parse(raw);
      const list = Array.isArray(data) ? data : data.cookies ?? [];
      const pairs = list
        .filter((c) => c && c.name && c.value != null)
        .map((c) => `${c.name}=${c.value}`);
      if (pairs.length) return pairs.join('; ');
    } catch {
      // Fall through and treat it as a plain header.
    }
  }

  // Netscape cookies.txt (tab separated). #HttpOnly_ lines carry SID.
  if (raw.includes('\t')) {
    const pairs = [];
    for (const rawLine of raw.split(/\r?\n/)) {
      const line = rawLine.replace(/^#HttpOnly_/, '');
      if (!line || line.startsWith('#')) continue;
      const parts = line.split('\t');
      if (parts.length >= 7 && parts[5]) pairs.push(`${parts[5]}=${parts[6] ?? ''}`);
    }
    if (pairs.length) return pairs.join('; ');
  }

  return raw
    .replace(/^\s*cookie:\s*/i, '')
    .replace(/[\r\n]+/g, '; ')
    .replace(/;\s*;/g, ';')
    .trim();
}

export function cookieNames(cookie) {
  if (!cookie) return [];
  return cookie
    .split(';')
    .map((part) => part.split('=')[0]?.trim())
    .filter(Boolean);
}
