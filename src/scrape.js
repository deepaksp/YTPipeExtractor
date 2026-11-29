/**
 * Diagnostic: the "scrape the watch page" extractor (API key + VISITOR_DATA),
 * ported from Nuvio's InAppYouTubeExtractor.kt.
 *
 * It is the same technique a phone app uses to play trailers: fetch
 * https://www.youtube.com/watch?v=..., regex INNERTUBE_API_KEY / VISITOR_DATA
 * out of the HTML, then POST /youtubei/v1/player with the mobile client
 * headers. No PO token and no cookies.
 *
 * Exposed at GET /scrape?id=VIDEO_ID so you can see whether it behaves
 * differently from the youtubei.js path on Cloudflare's IPs.
 */

const FALLBACK_API_KEY = 'AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8';
const CONFIG_TTL_MS = 3 * 60 * 60 * 1000;

const UA_WEB =
  'Mozilla/5.0 (Linux; Android 12; Android TV) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36';

export const SCRAPE_CLIENTS = [
  {
    key: 'visionos',
    id: '101',
    version: '1.02',
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 ' +
      '(KHTML, like Gecko) Version/26.0 Safari/605.1.15',
    context: {
      clientName: 'VISIONOS',
      clientVersion: '1.02',
      deviceMake: 'Apple',
      deviceModel: 'RealityDevice17,1',
      osName: 'visionOS',
      osVersion: '26.5.23O471',
      hl: 'en',
      gl: 'US',
    },
  },
  {
    key: 'android',
    id: '3',
    version: '20.10.35',
    userAgent: 'com.google.android.youtube/20.10.35 (Linux; U; Android 14; en_US) gzip',
    context: {
      clientName: 'ANDROID',
      clientVersion: '20.10.35',
      osName: 'Android',
      osVersion: '14',
      platform: 'MOBILE',
      androidSdkVersion: 34,
      hl: 'en',
      gl: 'US',
    },
  },
  {
    key: 'ios',
    id: '5',
    version: '20.10.1',
    userAgent: 'com.google.ios.youtube/20.10.1 (iPhone16,2; U; CPU iOS 17_4 like Mac OS X)',
    context: {
      clientName: 'IOS',
      clientVersion: '20.10.1',
      deviceModel: 'iPhone16,2',
      osName: 'iPhone',
      osVersion: '17.4.0.21E219',
      platform: 'MOBILE',
      hl: 'en',
      gl: 'US',
    },
  },
];

let cachedConfig = null; // { apiKey, visitorData, status, botPage, bytes, fetchedAt }

export async function getWatchConfig(force = false) {
  if (!force && cachedConfig && Date.now() - cachedConfig.fetchedAt < CONFIG_TTL_MS) {
    return cachedConfig;
  }

  let config;
  try {
    const res = await fetch('https://www.youtube.com/watch?v=dQw4w9WgXcQ&hl=en', {
      headers: {
        'accept-language': 'en-US,en;q=0.9',
        'user-agent': UA_WEB,
      },
      redirect: 'follow',
    });
    const html = await res.text();

    const apiKey = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/)?.[1] ?? FALLBACK_API_KEY;
    const visitorData = html.match(/"VISITOR_DATA":"([^"]+)"/)?.[1] ?? null;

    config = {
      apiKey,
      visitorData,
      status: res.status,
      finalUrl: res.url,
      bytes: html.length,
      botPage: /google\.com\/sorry|confirm you.{0,3}re not a bot/i.test(html),
      hasPlayerResponse: /ytInitialPlayerResponse/.test(html),
      fetchedAt: Date.now(),
    };
  } catch (err) {
    config = {
      apiKey: FALLBACK_API_KEY,
      visitorData: null,
      status: 0,
      error: err?.message || String(err),
      fetchedAt: Date.now(),
    };
  }

  cachedConfig = config;
  return config;
}

export function resetWatchConfig() {
  cachedConfig = null;
}

async function playerRequest(client, videoId, config) {
  const headers = {
    'content-type': 'application/json',
    'accept-language': 'en-US,en;q=0.9',
    origin: 'https://www.youtube.com',
    'x-youtube-client-name': client.id,
    'x-youtube-client-version': client.version,
    'user-agent': client.userAgent,
  };
  if (config.visitorData) headers['x-goog-visitor-id'] = config.visitorData;

  const res = await fetch(
    `https://www.youtube.com/youtubei/v1/player?key=${encodeURIComponent(config.apiKey)}`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        videoId,
        contentCheckOk: true,
        racyCheckOk: true,
        context: { client: client.context },
        playbackContext: { contentPlaybackContext: { html5Preference: 'HTML5_PREF_WANTS' } },
      }),
    }
  );

  let data = null;
  try {
    data = await res.json();
  } catch {
    // Non-JSON body (usually a consent/bot HTML page).
  }

  const sd = data?.streamingData;
  const formats = sd?.formats ?? [];
  const adaptive = sd?.adaptiveFormats ?? [];

  return {
    client: client.key,
    http: res.status,
    status: data?.playabilityStatus?.status ?? null,
    reason: data?.playabilityStatus?.reason ?? null,
    formats: formats.length,
    adaptive: adaptive.length,
    plain_urls: [...formats, ...adaptive].filter((f) => f.url).length,
    hls: !!sd?.hlsManifestUrl,
    urlIsIpBound: [...formats, ...adaptive].some((f) => /[?&]ip=/.test(f.url ?? '')),
    hasN: [...formats, ...adaptive].some((f) => /[?&]n=/.test(f.url ?? '')),
  };
}

export async function scrapeProbe(videoId, { force = false } = {}) {
  const config = await getWatchConfig(force);

  const results = [];
  for (const client of SCRAPE_CLIENTS) {
    try {
      results.push(await playerRequest(client, videoId, config));
    } catch (err) {
      results.push({ client: client.key, error: err?.message || String(err) });
    }
  }

  return {
    ok: true,
    id: videoId,
    watch_page: {
      http: config.status,
      final_url: config.finalUrl ?? null,
      bytes: config.bytes ?? null,
      bot_page: config.botPage ?? null,
      has_player_response: config.hasPlayerResponse ?? null,
      api_key_from_page: config.apiKey !== FALLBACK_API_KEY,
      visitor_data: config.visitorData ? `${config.visitorData.length} chars` : null,
      error: config.error ?? null,
    },
    results,
  };
}
