/**
 * Builds data/live-tv.json (and live-tv.m3u via scripts/render-m3u.mjs) from a
 * curated list of broadcaster channels, by asking YouTube which of them are
 * live right now.
 *
 * Run:  npm run live-tv
 *
 * Strategy: youtubei.js' browse endpoint (Channel#getLiveStreams) is currently
 * broken, but search with `is_live: true` works, so each channel is looked up
 * with "<name> live" and matched by author name.
 *
 * Uses the locally installed youtubei.js (Node has eval, so it works here even
 * though the Worker cannot run the JS player).
 */
import { Innertube, Log } from 'youtubei.js';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

Log.setLevel(Log.Level.NONE);

const CHANNELS = {
  IN: [
    ['DD News', 'DD News'],
    ['DD India', 'DD India'],
    ['Doordarshan National', 'Doordarshan National'],
    ['Aaj Tak', 'Aaj Tak'],
    ['NDTV 24x7', 'NDTV'],
    ['NDTV India', 'NDTV India'],
    ['India Today', 'India Today'],
    ['Republic Bharat', 'Republic Bharat'],
    ['Republic TV', 'Republic World'],
    ['ABP News', 'ABP NEWS'],
    ['Zee News', 'Zee News'],
    ['Times Now', 'TIMES NOW'],
    ['CNN-News18', 'CNN-News18'],
    ['News18 India', 'News18 India'],
    ['WION', 'WION'],
    ['Firstpost', 'Firstpost'],
    ['India TV', 'India TV'],
    ['Sansad TV', 'Sansad TV'],
    ['DD Sports', 'DD Sports'],
    ['Zee Business', 'Zee Business'],
  ],
  US: [
    ['ABC News Live', 'ABC News'],
    ['NBC News NOW', 'NBC News'],
    ['CBS News 24/7', 'CBS News'],
    ['LiveNOW from FOX', 'LiveNOW from FOX'],
    ['Scripps News', 'Scripps News'],
    ['NewsNation', 'NewsNation'],
    ['Bloomberg Television', 'Bloomberg Television'],
    ['CNBC Television', 'CNBC Television'],
    ['CNBC Marathon', 'CNBC'],
    ['NASA TV', 'NASA'],
    ['Al Jazeera English', 'Al Jazeera English'],
    ['C-SPAN', 'C-SPAN'],
    ['PBS NewsHour', 'PBS NewsHour'],
    ['Fox Weather', 'FOX Weather'],
    ['The Weather Channel', 'The Weather Channel'],
  ],
  UK: [
    ['Sky News', 'Sky News'],
    ['BBC News', 'BBC News'],
    ['GB News', 'GB News'],
    ['ITV News', 'ITV News'],
    ['Channel 4 News', 'Channel 4 News'],
    ['LBC', 'LBC'],
    ['TalkTV', 'TalkTV'],
    ['Al Jazeera English', 'Al Jazeera English'],
    ['Sky Sports News', 'Sky Sports News'],
    ['BBC World Service', 'BBC News'],
  ],
};

const COUNTRY_NAMES = { IN: 'India', US: 'USA', UK: 'United Kingdom' };

function text(value) {
  try {
    return value?.toString?.() ?? (value == null ? null : String(value));
  } catch {
    return null;
  }
}

function norm(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** 3 = exact author, 2 = author + harmless suffix ("live", "tv", "hd"), else 0. */
const SUFFIX_WORDS = new Set(['live', 'tv', 'hd', 'news', 'official', 'channel', '24', '7', '24x7']);

function authorScore(author, target) {
  const a = norm(author);
  const t = norm(target);
  if (!a || !t) return 0;
  if (a === t) return 3;
  if (a.startsWith(t + ' ')) {
    const rest = a.slice(t.length + 1).split(' ').filter(Boolean);
    if (rest.length && rest.every((word) => SUFFIX_WORDS.has(word))) return 2;
  }
  return 0;
}

const yt = await Innertube.create({
  retrieve_player: false,
  retrieve_innertube_config: false,
  generate_session_locally: true,
});

console.log('Innertube ready');

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timeout after ${ms}ms (${label})`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function searchLive(query, isLiveOnly) {
  const options = { type: 'video' };
  if (isLiveOnly) options.is_live = true;

  const res = await withTimeout(yt.search(query, options), 20000, `search ${query}`);
  return res?.videos ?? [];
}

/**
 * Returns up to `limit` plausible live videos for a channel, best first.
 * Searches "name live" then "name", dedupes, and ranks by author match.
 */
async function findCandidates(name, authorHint, limit = 5) {
  const seen = new Set();
  const ranked = [];

  for (const [query, liveOnly] of [
    [`${name} live`, true],
    [`${name} 24/7`, true],
    [name, true],
    [`${name} live`, false],
  ]) {
    let rows;
    try {
      rows = await searchLive(query, liveOnly);
    } catch (err) {
      continue;
    }

    for (const v of rows) {
      if (!v?.video_id || seen.has(v.video_id)) continue;
      seen.add(v.video_id);
      const score = authorScore(v?.author?.name, authorHint ?? name);
      if (score === 0) continue;
      ranked.push({ v, score });
    }

    if (ranked.filter((r) => r.score >= 2).length >= limit) break;
  }

  return ranked
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((r) => r.v);
}

const out = { updated_at: new Date().toISOString(), countries: {} };
const usedIds = new Set();

for (const [code, channels] of Object.entries(CHANNELS)) {
  out.countries[code] = { name: COUNTRY_NAMES[code], channels: [] };
  console.log(`\n=== ${COUNTRY_NAMES[code]} (${channels.length} candidates)`);

  for (const [name, authorHint] of channels) {
    try {
      const candidates = await findCandidates(name, authorHint);

      if (!candidates.length) {
        console.log(`  -  ${name}  (no live stream found)`);
        continue;
      }

      let accepted = null;
      let lastStatus = null;

      for (const candidate of candidates) {
        if (usedIds.has(candidate.video_id)) continue;

        let info;
        try {
          info = await withTimeout(
            yt.getBasicInfo(candidate.video_id, { client: 'IOS' }),
            20000,
            `getBasicInfo ${candidate.video_id}`
          );
        } catch {
          continue;
        }

        lastStatus = info.playability_status?.status ?? null;

        if (!info.basic_info?.is_live) continue;

        accepted = { candidate, info };
        break;
      }

      if (!accepted) {
        console.log(`  -  ${name}  (no live stream; last status: ${lastStatus})`);
        continue;
      }

      const { candidate, info } = accepted;
      usedIds.add(candidate.video_id);

      const entry = {
        name,
        country: code,
        author: text(candidate.author?.name),
        channel_id: candidate.author?.id ?? null,
        video_id: candidate.video_id,
        title: info.basic_info?.title ?? text(candidate.title),
        thumbnail: info.basic_info?.thumbnail?.[0]?.url ?? candidate.thumbnails?.[0]?.url ?? null,
        watch_url: `https://www.youtube.com/watch?v=${candidate.video_id}`,
        viewers: info.basic_info?.view_count ?? null,
        started: info.basic_info?.start_timestamp ?? null,
      };

      out.countries[code].channels.push(entry);
      console.log(`  OK ${name}  ${candidate.video_id}  ${entry.title}`);
    } catch (err) {
      console.log(`  !  ${name}  ${String(err?.message || err).slice(0, 140)}`);
    }
  }
}

const root = path.resolve(import.meta.dirname, '..');
await mkdir(path.join(root, 'data'), { recursive: true });
await writeFile(
  path.join(root, 'data', 'live-tv.json'),
  JSON.stringify(out, null, 2) + '\n',
  'utf8'
);

const total = Object.values(out.countries).reduce((n, c) => n + c.channels.length, 0);
console.log(`\nWrote data/live-tv.json (${total} live channels)`);
for (const [code, country] of Object.entries(out.countries)) {
  console.log(`  ${code}: ${country.channels.length}`);
}

// Render the playlist from the JSON so the format lives in one place.
await import('./render-m3u.mjs');
