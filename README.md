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
| `PO_TOKEN`     | Proof of Origin token. Helps with "Sign in to confirm you're not a bot". |
| `VISITOR_DATA` | Reuse a visitor data string.                                            |
| `LANG`         | Language, default `en`.                                                 |
| `REGION`       | Region, default `US`.                                                   |

---

## How it works / limitations

- Cloudflare Workers **cannot run `eval` / `new Function`**, so youtubei.js
  cannot decipher YouTube's obfuscated player JavaScript there.
- Therefore the Worker asks for clients that return **plain signed URLs**
  (`IOS`, `ANDROID_VR`, `ANDROID`, ...) instead of `signatureCipher` formats.
  `IOS` is tried first because it provides both adaptive URLs and an HLS
  manifest.
- `ANDROID_VR` returns direct adaptive URLs, but YouTube currently rejects its
  muxed (audio+video) URLs with `403`, so the Worker does not recommend those.
- Cloudflare's IP ranges are datacenter IPs, so YouTube may occasionally show
  "Sign in to confirm you're not a bot" or return `UNPLAYABLE`. Supplying a
  `PO_TOKEN` usually fixes this.
- Signed URLs expire after roughly 6 hours. The JSON includes `expires_at`.
- Direct URLs are IP-bound; use `?proxy=1` if playback must work from any
  network, at the cost of Worker bandwidth for every segment.
- Some videos (age-restricted, members-only, rented, DRM-protected) will not
  return playable formats.
- This is an unofficial API. It is not affiliated with YouTube. Respect
  YouTube's Terms of Service and only use it for content you have the right to
  access.
