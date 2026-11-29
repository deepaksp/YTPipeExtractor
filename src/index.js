/**
 * YouTube stream-link API for Cloudflare Workers.
 *
 * Uses youtubei.js (https://ytjs.dev) with its official Cloudflare Workers
 * build. The Worker build cannot execute YouTube's obfuscated player JS
 * (`new Function` is blocked on Workers), so this Worker only exposes formats
 * that YouTube returns as plain, already-signed URLs (ANDROID_VR, IOS, ...).
 *
 * Endpoints:
 *   GET /ip?id=VIDEO_ID     -> JSON with stream links
 *   GET /stream?id=&itag=   -> proxies the stream through the Worker
 *   GET /stream?u=<url>     -> proxies an allow-listed googlevideo URL
 */
import { Innertube, Log } from 'youtubei.js/cf-worker';
import { parseCookieInput, cookieNames } from './cookie.js';
import { scrapeProbe, resetWatchConfig } from './scrape.js';

Log.setLevel(Log.Level.ERROR);

const DEFAULT_CLIENT = 'IOS';
// Ordered by how likely a client is to return plain (non-cipher) URLs. When a
// client works, it is remembered for a while so later requests go straight to
// it instead of re-trying the whole list.
const FALLBACK_CLIENTS = [
  'IOS',
  'VISIONOS',
  'ANDROID_VR',
  'ANDROID',
  'TV',
  'WEB',
];
const CLIENT_CACHE_KEY = 'working-client';

const CACHE_NAME = 'yt-stream-formats';
const CACHE_ORIGIN = 'https://cache.yt-stream.internal';
const UPSTREAM_HOSTS = ['googlevideo.com', 'youtube.com', 'ytimg.com'];
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Range, Content-Type',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
};

const memoryCache = new Map();
let innertubePromise;

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

function nowSec() {
  return Math.floor(Date.now() / 1000);
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS },
  });
}

/**
 * Accepts a cookie in any of the usual shapes so it can be pasted as-is:
 *   - header string:  SID=...; HSID=...; SSID=...
 *   - browser JSON:   [{"name":"SID","value":"..."}, ...]  (any cookie export)
 *   - Netscape file:  .youtube.com  TRUE  /  TRUE  <exp>  SID  <value>
 */
function getInnertube(env) {
  if (!innertubePromise) {
    innertubePromise = Innertube.create({
      lang: env.LANG || 'en',
      location: env.REGION || 'US',
      // We only need the player response, not the JS player.
      retrieve_player: false,
      // Skip the extra homepage/config request on cold start.
      retrieve_innertube_config: false,
      generate_session_locally: true,
      enable_session_cache: true,
      po_token: env.PO_TOKEN || undefined,
      visitor_data: env.VISITOR_DATA || undefined,
      // A signed-in cookie (SID/HSID/SSID/APISID/SAPISID) makes YouTube skip
      // the "Sign in to confirm you're not a bot" check on datacenter IPs.
      cookie: parseCookieInput(env.COOKIE),
    }).catch((err) => {
      innertubePromise = undefined;
      throw err;
    });
  }
  return innertubePromise;
}

function parseVideoId(input) {
  if (!input) return null;
  const value = String(input).trim();
  const ID = /^[A-Za-z0-9_-]{11}$/;

  if (ID.test(value)) return value;

  // Accept URLs with or without a scheme, e.g.:
  //   https://www.youtube.com/watch?v=ID
  //   yt.com//watch?v=ID
  //   youtu.be/ID
  //   m.youtube.com/shorts/ID
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(value)
    ? value
    : `https://${value}`;

  try {
    const url = new URL(withScheme);
    const host = url.hostname.replace(/^www\./, '').replace(/^m\./, '');

    if (
      host === 'youtu.be' ||
      host === 'yt.com' ||
      host === 'youtube.com' ||
      host === 'youtube-nocookie.com' ||
      host === 'music.youtube.com'
    ) {
      const v = url.searchParams.get('v');
      if (ID.test(v || '')) return v;

      const parts = url.pathname.split('/').filter(Boolean);
      for (let i = 0; i < parts.length; i++) {
        if (['shorts', 'live', 'embed', 'v', 'e'].includes(parts[i]) && ID.test(parts[i + 1] || '')) {
          return parts[i + 1];
        }
      }
      if (host === 'youtu.be' && ID.test(parts[0] || '')) return parts[0];
    }
  } catch {
    // Not a URL, fall through to the loose match below.
  }

  // Last resort: pull an ID out of the raw string. This also covers the case
  // where an unencoded `?url=https://.../watch?v=ID` was split by the outer
  // query parser (in that case `v` is handled earlier by the caller).
  const patterns = [
    /[?&]v=([A-Za-z0-9_-]{11})/,
    /youtu\.be\/([A-Za-z0-9_-]{11})/,
    /\/(?:shorts|live|embed|v|e)\/([A-Za-z0-9_-]{11})/,
    /\b([A-Za-z0-9_-]{11})\b/,
  ];

  for (const pattern of patterns) {
    const match = value.match(pattern);
    if (match) return match[1];
  }

  return null;
}

function expiryOf(url) {
  try {
    const expire = Number(new URL(url).searchParams.get('expire'));
    return Number.isFinite(expire) && expire > 0 ? expire : null;
  } catch {
    return null;
  }
}

function isAllowedHost(url) {
  try {
    const host = new URL(url).hostname;
    return UPSTREAM_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
  } catch {
    return false;
  }
}

/* -------------------------------------------------------------------------- */
/* youtubei.js                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Fetch video info, trying multiple InnerTube clients until one returns
 * formats with plain URLs (cipher-only formats need a JS interpreter, which
 * Cloudflare Workers do not provide).
 */
async function fetchInfo(env, id, preferredClient) {
  const yt = await getInnertube(env);
  const remembered = preferredClient ? null : (await cacheGet(CLIENT_CACHE_KEY))?.client;
  const order = [preferredClient, remembered, DEFAULT_CLIENT, ...FALLBACK_CLIENTS].filter(Boolean);
  const tried = new Set();
  const attempts = [];
  let best = null;
  let direct = null;

  for (const client of order) {
    if (tried.has(client)) continue;
    tried.add(client);

    try {
      const info = await yt.getBasicInfo(id, {
        client,
        po_token: env.PO_TOKEN || undefined,
      });

      const status = info.playability_status?.status;
      if (status !== 'OK') {
        const reason = info.playability_status?.reason;
        attempts.push(`${client}: ${status}${reason ? ` (${reason})` : ''}`);
        continue;
      }

      const sd = info.streaming_data;
      if (!sd) {
        attempts.push(`${client}: no streaming_data`);
        continue;
      }

      const formats = sd.formats || [];
      const adaptiveFormats = sd.adaptive_formats || [];
      const hasDirect = [...formats, ...adaptiveFormats].some((f) => f.url);
      const hlsManifestUrl = sd.hls_manifest_url || null;
      const isLive = !!info.basic_info?.is_live;

      if (!hasDirect && !hlsManifestUrl) {
        attempts.push(`${client}: cipher-only formats (no plain URLs)`);
        continue;
      }

      // Keep the first client that gives us playable progressive/adaptive URLs.
      if (hasDirect && !direct) direct = { formats, adaptiveFormats };

      // Prefer HLS (one URL, audio+video, works for live) and plain URLs.
      const score = (hlsManifestUrl ? 4 : 0) + (hasDirect ? 2 : 0) + (isLive ? 1 : 0);
      if (!best || score > best.score) {
        best = { info, client, score, hasDirect, hlsManifestUrl };
      }

      // Stop as soon as a client gives both HLS and plain URLs. A client that
      // only returns muxed URLs (e.g. ANDROID) is usable but does not give the
      // best single link, so keep looking for one that also exposes HLS.
      if (hlsManifestUrl && hasDirect) break;
    } catch (err) {
      attempts.push(`${client}: ${err?.message || String(err)}`);
    }
  }

  if (!best) {
    const blocked = attempts.some((a) => /LOGIN_REQUIRED|UNPLAYABLE|bot/i.test(a));
    const error = new Error(
      blocked
        ? 'YouTube is blocking this Worker\'s IP ("Sign in to confirm you\'re not a bot"). ' +
          'Set the COOKIE secret (a signed-in YouTube cookie) or a PO_TOKEN, then retry. ' +
          'Diagnose which clients are allowed at /probe?id=' + id
        : 'No playable stream found for this video'
    );
    error.attempts = attempts;
    throw error;
  }

  if (!preferredClient) {
    await cachePut(CLIENT_CACHE_KEY, { client: best.client }, 900);
  }

  // Live streams often only expose HLS on one client and adaptive URLs on
  // another (e.g. ANDROID gives HLS, IOS gives direct URLs). Merge them.
  const formats = best.hasDirect
    ? best.info.streaming_data.formats || []
    : direct?.formats || [];
  const adaptiveFormats = best.hasDirect
    ? best.info.streaming_data.adaptive_formats || []
    : direct?.adaptiveFormats || [];

  return {
    info: best.info,
    client: best.client,
    formats,
    adaptiveFormats,
    hlsManifestUrl: best.hlsManifestUrl,
  };
}

function normalizeFormat(format, ctx, withProxy = false) {
  const url = format.url || null;
  const expires = url ? expiryOf(url) : null;

  const result = {
    itag: format.itag,
    mime_type: format.mime_type,
    quality: format.quality ?? null,
    quality_label: format.quality_label ?? null,
    width: format.width ?? null,
    height: format.height ?? null,
    fps: format.fps ?? null,
    bitrate: format.bitrate ?? null,
    content_length: format.content_length ?? null,
    audio_quality: format.audio_quality ?? null,
    audio_sample_rate: format.audio_sample_rate ?? null,
    audio_channels: format.audio_channels ?? null,
    language: format.language ?? null,
    has_audio: !!format.has_audio,
    has_video: !!format.has_video,
    drm: !!format.drm_families?.length,
    url,
    expires_at: expires ? new Date(expires * 1000).toISOString() : null,
  };

  if (withProxy && url) {
    result.proxy_url =
      `${ctx.origin}/stream?id=${encodeURIComponent(ctx.id)}` +
      `&itag=${format.itag}&client=${encodeURIComponent(ctx.client)}`;
  }

  return result;
}

function sortByQuality(a, b) {
  return (
    (b.height ?? 0) - (a.height ?? 0) ||
    (b.fps ?? 0) - (a.fps ?? 0) ||
    (b.bitrate ?? 0) - (a.bitrate ?? 0)
  );
}

function pickBest(formats, adaptive, client) {
  const usable = (f) => f.url && !f.drm;
  // YouTube currently rejects ANDROID_VR's muxed (audio+video) URLs with 403,
  // while its adaptive URLs work fine. Don't recommend the muxed ones.
  const muxedFormats = client === 'ANDROID_VR' ? [] : formats;
  const muxed = muxedFormats.filter((f) => usable(f) && f.has_video && f.has_audio).sort(sortByQuality);
  const video = adaptive.filter((f) => usable(f) && f.has_video && !f.has_audio).sort(sortByQuality);
  const audio = adaptive
    .filter((f) => usable(f) && f.has_audio && !f.has_video)
    .sort((a, b) => (b.bitrate ?? 0) - (a.bitrate ?? 0));

  return {
    muxed: muxed[0] ?? null,
    video: video[0] ?? null,
    audio: audio[0] ?? null,
  };
}

/* -------------------------------------------------------------------------- */
/* Cache (Cache API + in-memory fallback)                                     */
/* -------------------------------------------------------------------------- */

function cacheKey(id, itag, client) {
  return `${client}:${id}:${itag}`;
}

function cacheUrl(key) {
  return `${CACHE_ORIGIN}/${encodeURIComponent(key)}`;
}

async function cacheGet(key) {
  try {
    const cache = await caches.open(CACHE_NAME);
    const hit = await cache.match(cacheUrl(key));
    if (hit) return await hit.json();
  } catch {
    // Cache API unavailable (e.g. some local setups) - use memory.
  }

  const hit = memoryCache.get(key);
  if (hit && hit.expires > nowSec()) return hit.value;
  return null;
}

async function cachePut(key, value, ttl) {
  memoryCache.set(key, { value, expires: nowSec() + ttl });
  try {
    const cache = await caches.open(CACHE_NAME);
    await cache.put(
      cacheUrl(key),
      new Response(JSON.stringify(value), {
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': `max-age=${ttl}`,
        },
      })
    );
  } catch {
    // Ignore cache write failures.
  }
}

async function cacheDelete(key) {
  memoryCache.delete(key);
  try {
    const cache = await caches.open(CACHE_NAME);
    await cache.delete(cacheUrl(key));
  } catch {
    // Ignore.
  }
}

/* -------------------------------------------------------------------------- */
/* Stream proxy                                                               */
/* -------------------------------------------------------------------------- */

async function resolveStreamUrl(env, id, itag, client, force = false) {
  const key = cacheKey(id, itag, client);

  if (!force) {
    const cached = await cacheGet(key);
    if (cached?.url && (!cached.expires || cached.expires > nowSec() + 30)) {
      return cached;
    }
  }

  const { formats, adaptiveFormats, client: usedClient } = await fetchInfo(env, id, client);
  const all = [...formats, ...adaptiveFormats];
  const format = all.find((f) => f.itag === itag && f.url);

  if (!format) {
    throw new Error(`itag ${itag} is not available for this video (client: ${usedClient})`);
  }

  const expires = expiryOf(format.url);
  const value = { url: format.url, client: usedClient, expires };
  const ttl = Math.max(60, Math.min((expires ?? nowSec() + 3600) - nowSec() - 60, 6 * 3600));

  await cachePut(key, value, ttl);
  return value;
}

function upstreamRequest(request, url, { range = true } = {}) {
  const headers = new Headers();
  if (range) {
    const value = request.headers.get('Range');
    if (value) headers.set('Range', value);
  }
  headers.set('User-Agent', USER_AGENT);
  headers.set('Accept', '*/*');

  return fetch(url, {
    method: request.method === 'HEAD' ? 'HEAD' : 'GET',
    headers,
    redirect: 'follow',
  });
}

function streamResponse(upstream, cacheControl = 'private, max-age=3600') {
  const headers = new Headers(CORS);
  for (const name of [
    'content-type',
    'content-length',
    'content-range',
    'accept-ranges',
    'last-modified',
    'etag',
  ]) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  headers.set('Cache-Control', cacheControl);

  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers,
  });
}

function isExpiredStatus(status) {
  return status === 401 || status === 403 || status === 410;
}

async function handleStream(request, env) {
  const url = new URL(request.url);
  const direct = url.searchParams.get('u');

  if (direct) {
    if (!isAllowedHost(direct)) {
      return json({ ok: false, error: 'Only googlevideo.com / youtube.com URLs are allowed' }, 400);
    }
    return streamResponse(await upstreamRequest(request, direct));
  }

  const id = parseVideoId(url.searchParams.get('id'));
  const itag = Number(url.searchParams.get('itag'));
  const explicitClient = url.searchParams.get('client');
  const client = explicitClient ? explicitClient.toUpperCase() : null;

  if (!id) return json({ ok: false, error: 'Missing or invalid id' }, 400);
  if (!Number.isFinite(itag) || itag <= 0) {
    return json({ ok: false, error: 'Missing or invalid itag' }, 400);
  }

  let resolved = await resolveStreamUrl(env, id, itag, client);
  let upstream = await upstreamRequest(request, resolved.url);

  // Signed URLs are bound to the IP that requested them. If Cloudflare's
  // egress IP changed, the old URL is rejected - regenerate and retry once.
  if (isExpiredStatus(upstream.status)) {
    await upstream.body?.cancel();
    await cacheDelete(cacheKey(id, itag, client));
    resolved = await resolveStreamUrl(env, id, itag, client, true);
    upstream = await upstreamRequest(request, resolved.url);
  }

  return streamResponse(upstream);
}

/* -------------------------------------------------------------------------- */
/* HLS proxy (used for live streams and as a single playable URL for VOD)      */
/* -------------------------------------------------------------------------- */

function rewriteManifest(text, manifestUrl, origin) {
  const base = new URL(manifestUrl);
  const proxied = (uri) => {
    try {
      const absolute = new URL(uri, base).toString();
      return `${origin}/hls?u=${encodeURIComponent(absolute)}`;
    } catch {
      return uri;
    }
  };

  return text
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        // #EXT-X-MEDIA, #EXT-X-KEY, #EXT-X-MAP, #EXT-X-I-FRAME-STREAM-INF, ...
        return line.replace(/URI="([^"]+)"/g, (_match, uri) => `URI="${proxied(uri)}"`);
      }
      return proxied(trimmed);
    })
    .join('\n');
}

async function handleHls(request, env) {
  const url = new URL(request.url);
  const target = url.searchParams.get('u');

  if (!target || !isAllowedHost(target)) {
    return json({ ok: false, error: 'Missing or disallowed manifest/segment URL' }, 400);
  }

  let path = '';
  try {
    path = new URL(target).pathname;
  } catch {
    // Ignore malformed URLs; they will just be proxied as bytes.
  }

  // Manifests must be fetched in full; a Range header would truncate them.
  const manifestTarget = path.endsWith('.m3u8');
  const upstream = await upstreamRequest(request, target, { range: !manifestTarget });
  const type = (upstream.headers.get('content-type') || '').toLowerCase();

  const looksLikeManifest =
    type.includes('mpegurl') ||
    type.includes('m3u8') ||
    type.startsWith('text/') ||
    manifestTarget;

  if (upstream.ok && looksLikeManifest) {
    const text = await upstream.text();
    const headers = new Headers(CORS);
    headers.set('Content-Type', 'application/vnd.apple.mpegurl');
    headers.set('Cache-Control', 'no-store');

    if (text.startsWith('#EXTM3U')) {
      return new Response(rewriteManifest(text, target, url.origin), {
        status: upstream.status,
        headers,
      });
    }

    return new Response(text, { status: upstream.status, headers });
  }

  return streamResponse(upstream, 'no-store');
}

/* -------------------------------------------------------------------------- */
/* /probe - debug: which clients YouTube will talk to from this egress IP      */
/* -------------------------------------------------------------------------- */

const PROBE_CLIENTS = [
  'IOS',
  'VISIONOS',
  'ANDROID_VR',
  'ANDROID',
  'TV',
  'TV_SIMPLY',
  'TV_EMBEDDED',
  'WEB_EMBEDDED',
  'MWEB',
  'WEB',
  'WEB_CREATOR',
  'YTSTUDIO_ANDROID',
  'YTMUSIC_ANDROID',
  'YTKIDS',
];

async function handleProbe(request, env) {
  const url = new URL(request.url);
  const id =
    parseVideoId(url.searchParams.get('id') || url.searchParams.get('v') || url.searchParams.get('url')) ||
    'dQw4w9WgXcQ';

  const requested = url.searchParams.get('clients');
  const clients = requested
    ? requested.split(',').map((c) => c.trim().toUpperCase()).filter(Boolean)
    : PROBE_CLIENTS;

  const yt = await getInnertube(env);
  const results = [];

  for (const client of clients) {
    const started = Date.now();
    try {
      const info = await yt.getBasicInfo(id, { client });
      const sd = info.streaming_data;
      const formats = sd?.formats || [];
      const adaptive = sd?.adaptive_formats || [];
      const withUrl = [...formats, ...adaptive].filter((f) => f.url);

      results.push({
        client,
        ms: Date.now() - started,
        status: info.playability_status?.status ?? null,
        reason: info.playability_status?.reason || null,
        is_live: !!info.basic_info?.is_live,
        title: info.basic_info?.title ?? null,
        formats: formats.length,
        adaptive: adaptive.length,
        plain_urls: withUrl.length,
        muxed_plain: formats.filter((f) => f.url && f.has_audio && f.has_video).map((f) => f.itag),
        hls: !!sd?.hls_manifest_url,
        dash: !!sd?.dash_manifest_url,
      });
    } catch (err) {
      results.push({ client, ms: Date.now() - started, error: err?.message || String(err) });
    }
  }

  return json({ ok: true, id, runtime: 'cloudflare-workers', results });
}

/* -------------------------------------------------------------------------- */
/* /whoami - is the Worker authenticated? (no secret values are returned)      */
/* -------------------------------------------------------------------------- */

async function handleWhoami(request, env) {
  const cookie = parseCookieInput(env.COOKIE);
  const result = {
    ok: true,
    runtime: 'cloudflare-workers',
    has_cookie: !!cookie,
    cookie_names: cookieNames(cookie),
    has_po_token: !!env.PO_TOKEN,
    has_visitor_data: !!env.VISITOR_DATA,
    logged_in: false,
    canary: null,
  };

  try {
    const yt = await getInnertube(env);
    result.logged_in = !!yt.session?.logged_in;

    const info = await yt.getBasicInfo('dQw4w9WgXcQ', { client: 'IOS' });
    result.canary = {
      status: info.playability_status?.status ?? null,
      reason: info.playability_status?.reason || null,
      formats: (info.streaming_data?.formats ?? []).length,
      adaptive: (info.streaming_data?.adaptive_formats ?? []).length,
      hls: !!info.streaming_data?.hls_manifest_url,
    };
  } catch (err) {
    result.canary = { error: err?.message || String(err) };
  }

  return json(result);
}

/* -------------------------------------------------------------------------- */
/* /ip                                                                        */
/* -------------------------------------------------------------------------- */

async function handleInfo(request, env) {
  const url = new URL(request.url);
  const raw =
    url.searchParams.get('id') ||
    url.searchParams.get('v') ||
    url.searchParams.get('url') ||
    url.pathname.match(/^\/ip\/(.+)$/)?.[1];

  const id = parseVideoId(raw);
  if (!id) {
    return json(
      {
        ok: false,
        error: 'Missing or invalid video id',
        usage: '/ip?id=VIDEO_ID',
      },
      400
    );
  }

  const explicitClient = url.searchParams.get('client');
  const withProxy = url.searchParams.get('proxy') === '1';
  const {
    info,
    client,
    formats: rawFormats,
    adaptiveFormats: rawAdaptive,
    hlsManifestUrl,
  } = await fetchInfo(env, id, explicitClient ? explicitClient.toUpperCase() : null);

  const dashManifestUrl = info.streaming_data?.dash_manifest_url || null;
  const ctx = { origin: url.origin, id, client };

  const formats = rawFormats
    .map((f) => normalizeFormat(f, ctx, withProxy))
    .filter((f) => f.url)
    .sort(sortByQuality);

  const adaptive = rawAdaptive
    .map((f) => normalizeFormat(f, ctx, withProxy))
    .filter((f) => f.url)
    .sort(sortByQuality);

  const best = pickBest(formats, adaptive, client);
  const all = [...formats, ...adaptive];
  const expires = all
    .map((f) => (f.expires_at ? Date.parse(f.expires_at) / 1000 : null))
    .filter(Boolean);

  const hlsProxyUrl =
    withProxy && hlsManifestUrl
      ? `${url.origin}/hls?u=${encodeURIComponent(hlsManifestUrl)}`
      : null;

  // Direct YouTube URLs are the default. HLS is the single-link answer for
  // VOD and live; a muxed (audio+video) URL wins when a client provides one.
  const directUrl =
    best.muxed?.url || hlsManifestUrl || best.video?.url || best.audio?.url || null;
  const proxiedUrl =
    hlsProxyUrl ||
    best.muxed?.proxy_url ||
    best.video?.proxy_url ||
    best.audio?.proxy_url ||
    null;

  return json({
    ok: true,
    id,
    title: info.basic_info?.title ?? null,
    author: info.basic_info?.author ?? null,
    duration: info.basic_info?.duration ?? null,
    is_live: !!info.basic_info?.is_live,
    thumbnail: info.basic_info?.thumbnail?.[0]?.url ?? null,
    watch_url: `https://www.youtube.com/watch?v=${id}`,
    client,
    proxy: withProxy,
    expires_at: expires.length ? new Date(Math.min(...expires) * 1000).toISOString() : null,
    url: withProxy ? proxiedUrl : directUrl,
    direct_url: directUrl,
    live: {
      is_live: !!info.basic_info?.is_live,
      is_upcoming: !!info.basic_info?.is_upcoming,
      hls_manifest_url: hlsManifestUrl,
      ...(withProxy ? { hls_proxy_url: hlsProxyUrl } : {}),
      dash_manifest_url: dashManifestUrl,
    },
    best,
    hls_manifest_url: hlsManifestUrl,
    ...(withProxy ? { hls_proxy_url: hlsProxyUrl } : {}),
    dash_manifest_url: dashManifestUrl,
    formats,
    adaptive_formats: adaptive,
  });
}

/* -------------------------------------------------------------------------- */
/* Router                                                                     */
/* -------------------------------------------------------------------------- */

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS });
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return json({ ok: false, error: 'Method not allowed' }, 405);
    }

    try {
      if (url.pathname === '/stream' || url.pathname === '/proxy') {
        return await handleStream(request, env);
      }

      if (url.pathname === '/hls') {
        return await handleHls(request, env);
      }

      if (url.pathname === '/health') {
        return json({ ok: true, runtime: 'cloudflare-workers', now: new Date().toISOString() });
      }

      if (url.pathname === '/probe') {
        return await handleProbe(request, env);
      }

      if (url.pathname === '/whoami') {
        return await handleWhoami(request, env);
      }

      if (url.pathname === '/scrape') {
        const id =
          parseVideoId(url.searchParams.get('id') || url.searchParams.get('v') || url.searchParams.get('url')) ||
          'dQw4w9WgXcQ';
        const force = url.searchParams.get('refresh') === '1';
        if (force) resetWatchConfig();
        return json(await scrapeProbe(id, { force }));
      }

      if (
        url.pathname === '/' ||
        url.pathname === '/info' ||
        url.pathname === '/ip' ||
        url.pathname.startsWith('/ip/')
      ) {
        return await handleInfo(request, env);
      }

      return json(
        {
          ok: false,
          error: 'Not found',
          endpoints: {
            info: '/ip?id=VIDEO_ID',
            stream: '/stream?id=VIDEO_ID&itag=ITAG',
            hls: '/hls?u=MANIFEST_URL',
          },
        },
        404
      );
    } catch (err) {
      return json(
        {
          ok: false,
          error: err?.message || String(err),
          attempts: err?.attempts,
        },
        500
      );
    }
  },
};
