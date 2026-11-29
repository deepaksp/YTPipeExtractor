/**
 * Extract the Cookie header from a "Copy as cURL" paste.
 *
 * YouTube's SID/HSID/SSID/APISID/SAPISID cookies are HttpOnly, so
 * document.cookie will not show them. The reliable way is:
 *
 *   1. Open https://www.youtube.com (signed in) and open DevTools -> Network.
 *   2. Filter for "youtubei/v1/player" and reload the page.
 *   3. Right-click the request -> Copy -> Copy as cURL (bash).
 *   4. Save it to curl.txt and run this script.
 *   5. Paste the output into:  npx wrangler secret put COOKIE
 *
 * Usage:
 *   node scripts/cookie-from-curl.mjs curl.txt
 *   pbpaste | node scripts/cookie-from-curl.mjs      (macOS)
 */
import { readFile } from 'node:fs/promises';

async function readInput() {
  const file = process.argv[2];
  if (file) return readFile(file, 'utf8');

  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

const text = await readInput();

if (!text.trim()) {
  console.error('No input. Pass a file: node scripts/cookie-from-curl.mjs curl.txt');
  process.exit(1);
}

// `-H 'cookie: ...'`, `-H "cookie: ..."`, `--cookie '...'`, `-b '...'`
const patterns = [
  /-H\s+['"]cookie:\s*([^'"]+)['"]/i,
  /--header\s+['"]cookie:\s*([^'"]+)['"]/i,
  /--cookie\s+['"]([^'"]+)['"]/i,
  /-b\s+['"]([^'"]+)['"]/i,
];

let cookie = null;
for (const re of patterns) {
  const match = text.match(re);
  if (match) {
    cookie = match[1];
    break;
  }
}

if (!cookie) {
  console.error('No cookie header found. Copy the request as cURL (bash) and try again.');
  process.exit(1);
}

// Strip a leading "cookie:" and collapse whitespace.
cookie = cookie.replace(/^\s*cookie:\s*/i, '').replace(/\s+/g, ' ').trim();

const names = cookie
  .split(';')
  .map((p) => p.split('=')[0].trim())
  .filter(Boolean);

const want = ['SID', 'HSID', 'SSID', 'APISID', 'SAPISID', '__Secure-1PSID', '__Secure-3PSID'];
const found = want.filter((n) => names.includes(n));

console.log(`Cookies found: ${names.length}`);
console.log(`YouTube auth cookies: ${found.length ? found.join(', ') : 'none'}`);

if (!found.includes('SID') && !found.includes('__Secure-1PSID')) {
  console.error('\nNo SID / __Secure-1PSID cookie - this request was not signed in.');
  console.error('Sign in to YouTube first, then copy a fresh youtubei/v1/player request.');
  process.exit(1);
}

console.log('\n---- paste this into "npx wrangler secret put COOKIE" ----');
console.log(cookie);
