# YouTube Stream Worker

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/deepaksp/YTPipeExtractor)

**[Deploy to Cloudflare →](https://deploy.workers.cloudflare.com/?url=https://github.com/deepaksp/YTPipeExtractor)**

A tiny Cloudflare Worker that returns YouTube stream links as JSON, built with
[**youtubei.js**](https://ytjs.dev) (YouTube.js) and its official
`youtubei.js/cf-worker` build.

Works for **normal videos and live streams**, and returns **direct YouTube
URLs** — the stream does not run through Cloudflare by default.

```
GET https://your-worker.workers.dev/ip?id=VIDEO_ID
GET https://your-worker.workers.dev/ip?url=https://www.youtube.com/watch?v=VIDEO_ID
GET https://your-worker.workers.dev/ip?url=yt.com//watch?v=VIDEO_ID
GET https://your-worker.workers.dev/ip?id=VIDEO_ID&proxy=1   # optional Worker proxy
```

```json
{
  "ok": true,
  "id": "dQw4w9WgXcQ",
  "title": "Rick Astley - Never Gonna Give You Up (Official Video) (4K Remaster)",
  "author": "Rick Astley",
  "duration": 213,
  "is_live": false,
  "thumbnail": "https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg",
  "watch_url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  "client": "IOS",
  "proxy": false,
  "expires_at": "2026-11-29T18:00:00.000Z",
  "url": "https://manifest.googlevideo.com/api/manifest/hls_variant/...",
  "direct_url": "https://manifest.googlevideo.com/api/manifest/hls_variant/...",
  "live": {
    "is_live": false,
    "is_upcoming": false,
    "hls_manifest_url": "https://manifest.googlevideo.com/api/manifest/hls_variant/...",
    "dash_manifest_url": null
  },
  "best": {
    "muxed": null,
    "video": { "itag": 313, "quality_label": "2160p", "...": "..." },
    "audio": { "itag": 140, "audio_quality": "AUDIO_QUALITY_MEDIUM", "...": "..." }
  },
  "formats": [ "..." ],
  "adaptive_formats": [ "..." ]
}
```

`url` is the one-link answer, and it is a **direct YouTube URL** (nothing goes
through the Worker):

- **VOD** -> the direct HLS playlist (`manifest.googlevideo.com`, audio + video)
  or the best muxed/progressive URL.
- **Live** -> the direct HLS playlist (or the best direct URL if HLS is missing).

It works in a browser, `<video>`, VLC, mpv, ffmpeg, etc.

> **IP binding:** YouTube signs these URLs for the IP that requested them (the
> Worker's egress IP). Opening a direct URL from a different network can return
> `403`. If you need a link that plays from any IP, add `?proxy=1` to have the
> Worker proxy the stream instead.

---

## Live TV channels (`live-tv.m3u`)

`data/live-tv.json` + `live-tv.m3u` are a curated, verified list of 24/7 YouTube
live TV channels for **India, USA and UK** (news, business, sports, weather),
resolved from the broadcasters' own channels rather than copied from a stale
playlist.

```m3u
#EXTM3U
#EXTINF:-1 tvg-id="yt.sky-news" tvg-name="Sky News" group-title="News" external-source="YT",Sky News
https://www.youtube.com/watch?v=VIDEO_ID
```

- `tvg-id` is `yt.<slug>`, stable across rebuilds.
- `group-title` is the category (`News`, `Business`, `Sports`, ...).
- `external-source="YT"` marks the entry for Kodi / IPTV Simple's YouTube
  resolver.
- The URL is the plain YouTube watch URL; feed it to `/ip?id=<video_id>` (or
  `/hls?u=`) to get a playable stream.

Regenerate the list (channels change their live video IDs constantly):

```bash
npm run live-tv     # node scripts/build-live-tv.mjs  -> data + m3u
npm run live-tv:m3u # node scripts/render-m3u.mjs    -> m3u only, from the JSON
```

`build-live-tv.mjs` checks each candidate stream and confirms it is currently
live, so rerun it whenever channels rotate their stream IDs (most news channels
do this daily).

Notes:

- Live video IDs are temporary. A channel's 24/7 stream gets a new ID every
  time it restarts, so a generated playlist has a short shelf life by design.
- Some broadcasters (BBC News, ITV, Channel 4, LBC, GB News) geo-block their
  YouTube live streams. They only appear in the list if the machine running the
  script is in an allowed region.
- `tvg-id` is derived from the channel name (`yt.<slug>`); edit
  `scripts/render-m3u.mjs` if you need fixed IDs.

---

## Deploy

### Option A - one click (Deploy to Cloudflare button)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/deepaksp/YTPipeExtractor)

Click it, sign in to Cloudflare, and confirm. Cloudflare clones
`https://github.com/deepaksp/YTPipeExtractor`, installs dependencies, and
deploys the Worker.

Button markdown, if you want to reuse it:

```md
[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/deepaksp/YTPipeExtractor)
```

### Option B - Wrangler CLI

```bash
npm install
npx wrangler login
npm run deploy
```

### Option C - local development

```bash
npm install
npm run dev
# http://localhost:8787/ip?id=dQw4w9WgXcQ
```

---

## API

### `GET /ip?id=VIDEO_ID`

Returns the video info plus every format that has a plain (already signed)
direct URL. No proxying is applied unless you pass `proxy=1`.

| Query    | Default      | Description                                                          |
| -------- | ------------ | -------------------------------------------------------------------- |
| `id`     | -            | Video ID, `youtu.be/...`, or a full YouTube URL.                      |
| `url`    | -            | Full YouTube URL (same as `id`, for convenience).                     |
| `client` | `IOS`        | InnerTube client to try first: `IOS`, `ANDROID_VR`, `ANDROID`, ...    |
| `proxy`  | `0`          | `1` = also return Worker-proxied `url`/`proxy_url`/`hls_proxy_url`.   |

Accepted ID/URL forms:

```
/ip?id=dQw4w9WgXcQ
/ip?url=https://www.youtube.com/watch?v=dQw4w9WgXcQ
/ip?url=yt.com//watch?v=dQw4w9WgXcQ
/ip?url=https%3A%2F%2Fyoutu.be%2FdQw4w9WgXcQ
/ip?id=https://m.youtube.com/shorts/dQw4w9WgXcQ
/ip/dQw4w9WgXcQ
```

### `GET /stream?id=VIDEO_ID&itag=ITAG&client=CLIENT`

Proxies a progressive/adaptive stream through the Worker. Supports `Range`
requests (seeking), `HEAD`, and regenerates the signed URL automatically if it
expired or if Cloudflare's egress IP changed.

Use this with `best.video` / `best.audio` if you want separate tracks, or with
`formats[].itag` for muxed (audio+video) formats. These `proxy_url` fields are
only included in the JSON when you pass `?proxy=1`.

### `GET /hls?u=<manifest URL>`

Proxies and rewrites an HLS playlist. Nested playlists, keys, init segments and
media segments are rewritten to go back through the Worker, so playback works
from any IP. `hls_proxy_url` (only returned with `?proxy=1`) points at this.

### `GET /stream?u=<encoded googlevideo URL>`

Proxies an allow-listed `*.googlevideo.com` / `*.youtube.com` URL.

### `GET /health`

Health check.

### `GET /probe?id=VIDEO_ID`

Debug endpoint. Tries every InnerTube client and reports, per client, the
playability status and whether it returned plain URLs / HLS. Use it when `/ip`
returns `LOGIN_REQUIRED`:

```bash
curl "https://your-worker.workers.dev/probe?id=dQw4w9WgXcQ"
```

### `GET /whoami`

Shows whether the Worker is authenticated, without leaking secrets: whether
`COOKIE` / `PO_TOKEN` / `VISITOR_DATA` are set, the cookie names it parsed,
`logged_in`, and a canary `/player` check.

```json
{
  "has_cookie": true,
  "cookie_names": ["SID", "HSID", "SSID", "APISID", "SAPISID"],
  "logged_in": true,
  "canary": { "status": "OK", "adaptive": 24, "hls": true }
}
```

### `GET /scrape?id=VIDEO_ID`

Diagnostic only. Runs the "scrape the watch page" extractor (API key +
`VISITOR_DATA` + `VISIONOS`/`ANDROID`/`IOS` client requests) that phone apps
like Nuvio use for trailers. No PO token, no cookies.

```bash
curl "https://your-worker.workers.dev/scrape?id=dQw4w9WgXcQ&refresh=1"
```

It reports whether the watch page returned a bot/consent page and, per client,
the playability status plus how many plain URLs / HLS were returned. Use it to
tell "the technique is wrong" apart from "this IP is blocked".

---

## Troubleshooting: "Sign in to confirm you're not a bot"

Cloudflare Workers make all outbound requests from **Cloudflare's datacenter
IPs**, which YouTube treats as bot traffic on every client
(`IOS`, `ANDROID_VR`, `ANDROID`, `VISIONOS`, `TV`, `WEB` all return
`LOGIN_REQUIRED`). It is not a bug in the code — the same build works from a
residential IP, and fails from the edge.

Fix it by giving the Worker a session YouTube trusts:

### Option 1 - a signed-in cookie (works immediately)

`COOKIE` accepts any of these, so you can paste an export as-is:

| Shape | Example |
| --- | --- |
| header string | `SID=...; HSID=...; SSID=...` |
| browser JSON export | `[{"name":"SID","value":"..."}, ...]` |
| Netscape `cookies.txt` | `#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t...\tSID\t...` |

#### Easiest: copy the request as cURL

`SID` is `HttpOnly`, so `document.cookie` does not contain it. The reliable way:

1. Sign in to YouTube (prefer a **throwaway Google account**).
2. DevTools → **Network** → filter `youtubei/v1/player` → reload the page.
3. Right-click that request → **Copy → Copy as cURL (bash)**.
4. Save it to `curl.txt` and run:

   ```bash
   node scripts/cookie-from-curl.mjs curl.txt
   ```

   It prints the cookie string and warns you if the request was not signed in.

5. Store it:

   ```bash
   npx wrangler secret put COOKIE
   ```

   Or dashboard → Worker → **Settings → Variables and Secrets → Add → Secret**.

#### Or copy the five values by hand

DevTools → **Application → Cookies → `https://www.youtube.com`**, copy `SID`,
`HSID`, `SSID`, `APISID`, `SAPISID` and join them:

```
SID=...; HSID=...; SSID=...; APISID=...; SAPISID=...
```

#### Verify it worked

```bash
curl "https://your-worker.workers.dev/whoami"
```

Look for `"has_cookie": true`, `"logged_in": true`, and `"canary": {"status": "OK"}`.
Cookie names are listed; values are never returned.

> Caveat: automating a logged-in account can get that account flagged or
> banned, and may violate YouTube's Terms of Service. The account only needs to
> be able to watch the video — a fresh account works for public videos.

### Option 2 - a PO token

`PO_TOKEN` is forwarded as `serviceIntegrityDimensions.poToken` in the player
request. A token must be generated for the **same** `visitor_data` that the
Worker uses, and it expires after several hours, so this is only practical if
you can refresh it on a schedule:

```bash
npx wrangler secret put VISITOR_DATA
npx wrangler secret put PO_TOKEN
```

Generating one requires running BotGuard in a JS runtime (Node with
`bgutils-js`, a browser, etc.). Workers themselves cannot do it.

### Option 3 - diagnose first

Run `/probe?id=VIDEO_ID` and check whether any client is allowed from your
Worker's region. `VISIONOS` is tried second and is the most likely to pass.

### What does not help

- `?proxy=1` — it proxies the media bytes, but the InnerTube request still
  comes from Cloudflare's IP.
- Changing the Worker region or adding a custom domain.
- Restarting or redeploying.

---

## Direct URLs (default) vs. proxied (`?proxy=1`)

By default `/ip` returns **direct YouTube URLs**. Nothing is streamed through
Cloudflare; the Worker only resolves the video and hands you signed
`googlevideo.com` links.

YouTube signs those URLs **and binds them to the IP address that requested
them** — the Worker's egress IP. That is fine when the client fetches from a
similar network, but opening a direct URL from a very different IP can return
`403`.

If you need a link that plays from anywhere, use `?proxy=1`:

```
/ip?id=VIDEO_ID&proxy=1
```

That adds Worker-proxied alternatives (`url`, `best.*.proxy_url`,
`hls_proxy_url`) while `direct_url` / `formats[].url` stay direct. The `/stream`
and `/hls` endpoints fetch the bytes on the same side that generated the
signature, so they work from any IP. If Cloudflare rotates its egress IP,
`/stream` regenerates the URL and retries once.

---

## Normal video vs. live

| | Normal video | Live stream |
| --- | --- | --- |
| `url` | Direct HLS playlist (or muxed direct URL) | Direct HLS playlist |
| `best.video` / `best.audio` | Adaptive tracks (direct URLs) | Adaptive tracks (when the client exposes them) |
| `hls_manifest_url` | Usually present | Present for most live streams |
| Seeking | Works (`Range`) | Live edge; DVR window depends on the stream |
| `?proxy=1` | Adds `/stream` + `/hls` alternatives | Adds `/stream` + `/hls` alternatives |

If a particular live stream has no HLS manifest, `url` falls back to the best
direct video URL. Some clients (e.g. `ANDROID`) expose HLS for live while
another (e.g. `IOS`) exposes direct adaptive URLs; the Worker merges both.

---

## Configuration (optional)

Set these with `wrangler secret put NAME` or in `[vars]` in `wrangler.toml`:

| Variable       | Description                                                             |
| -------------- | ----------------------------------------------------------------------- |
| `COOKIE`       | Signed-in YouTube cookies. Fixes the datacenter-IP bot check (see below). |
| `PO_TOKEN`     | Session-bound Proof of Origin token. Must match `VISITOR_DATA`; expires. |
| `VISITOR_DATA` | Reuse a visitor data string.                                            |
| `LANG`         | Language, default `en`.                                                 |
| `REGION`       | Region, default `US`.                                                   |

---

## How it works / limitations

- Cloudflare Workers **cannot run `eval` / `new Function`**, so youtubei.js
  cannot decipher YouTube's obfuscated player JavaScript there.
- Therefore the Worker asks for clients that return **plain signed URLs**
  (`IOS`, `VISIONOS`, `ANDROID_VR`, `ANDROID`, `TV`, `WEB`) instead of
  `signatureCipher` formats. `IOS` is tried first because it provides both
  adaptive URLs and an HLS manifest; the first client that works is remembered
  for 15 minutes.
- `ANDROID_VR` returns direct adaptive URLs, but YouTube currently rejects its
  muxed (audio+v​ideo) URLs with `403`, so the Worker does not recommend those.
- Cloudflare's IP ranges are datacenter IPs, so YouTube shows
  "Sign in to confirm you're not a bot" on every client by default. Set the
  `COOKIE` secret (see the troubleshooting section) to fix it.
- Signed URLs expire after roughly 6 hours. The JSON includes `expires_at`.
- Direct URLs are IP-bound; use `?proxy=1` if playback must work from any
  network, at the cost of Worker bandwidth for every segment.
- Some videos (age-restricted, members-only, rented, DRM-protected) will not
  return playable formats.
- This is an unofficial API. It is not affiliated with YouTube. Respect
  YouTube's Terms of Service and only use it for content you have the right to
  access.
