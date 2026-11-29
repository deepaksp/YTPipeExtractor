/**
 * Turn data/live-tv.json into an M3U playlist in this exact shape:
 *
 *   #EXTM3U
 *   #EXTINF:-1 tvg-id="yt.isl" tvg-name="ISL Live" group-title="Sports" external-source="YT",ISL Live
 *   https://www.youtube.com/watch?v=mqe2MK5Flw0
 *
 * Run:  node scripts/render-m3u.mjs
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const raw = await readFile(path.join(root, 'data', 'live-tv.json'), 'utf8');
const data = JSON.parse(raw.replace(/^\uFEFF/, ''));

// Category per channel. Anything not listed falls back to the country default.
const CATEGORY = {
  // India
  'DD News': 'News',
  'DD India': 'News',
  'Doordarshan National': 'Entertainment',
  'Aaj Tak': 'News',
  'NDTV 24x7': 'News',
  'NDTV India': 'News',
  'India Today': 'News',
  'Republic Bharat': 'News',
  'Republic TV': 'News',
  'ABP News': 'News',
  'Zee News': 'News',
  'Times Now': 'News',
  'CNN-News18': 'News',
  'News18 India': 'News',
  WION: 'News',
  Firstpost: 'News',
  'India TV': 'News',
  'Sansad TV': 'News',
  'DD Sports': 'Sports',
  'Zee Business': 'Business',
  // USA
  'ABC News Live': 'News',
  'NBC News NOW': 'News',
  'CBS News 24/7': 'News',
  'LiveNOW from FOX': 'News',
  'Scripps News': 'News',
  NewsNation: 'News',
  'Bloomberg Television': 'Business',
  CNBC: 'Business',
  'CNBC Television': 'Business',
  'CNBC Marathon': 'Business',
  'NASA TV': 'Science',
  'Al Jazeera English': 'News',
  'C-SPAN': 'News',
  'PBS NewsHour': 'News',
  'Fox Weather': 'Weather',
  'The Weather Channel': 'Weather',
  // UK
  'Sky News': 'News',
  'BBC News': 'News',
  'GB News': 'News',
  'ITV News': 'News',
  'Channel 4 News': 'News',
  LBC: 'News',
  TalkTV: 'News',
  'Sky Sports News': 'Sports',
  'BBC World Service': 'News',
  // Sports
  'ISL Live': 'Sports',
};

const COUNTRY_DEFAULT = { IN: 'News', US: 'News', UK: 'News' };
const GROUP_ORDER = ['News', 'Business', 'Sports', 'Weather', 'Science', 'Entertainment'];

function slug(name) {
  return name
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

const entries = [];
const seenIds = new Set();
const seenNames = new Set();

for (const [code, country] of Object.entries(data.countries ?? {})) {
  for (const ch of country.channels ?? []) {
    if (!ch?.video_id || seenIds.has(ch.video_id) || seenNames.has(ch.name)) continue;
    seenIds.add(ch.video_id);
    seenNames.add(ch.name);

    entries.push({
      id: `yt.${slug(ch.name)}`,
      name: ch.name,
      group: CATEGORY[ch.name] ?? COUNTRY_DEFAULT[code] ?? 'TV',
      url: ch.watch_url || `https://www.youtube.com/watch?v=${ch.video_id}`,
    });
  }
}

const rank = (g) => {
  const i = GROUP_ORDER.indexOf(g);
  return i === -1 ? GROUP_ORDER.length : i;
};

entries.sort((a, b) => rank(a.group) - rank(b.group) || a.name.localeCompare(b.name));

const lines = ['#EXTM3U'];
for (const e of entries) {
  const name = e.name.replace(/"/g, "'");
  lines.push(
    `#EXTINF:-1 tvg-id="${e.id}" tvg-name="${name}" group-title="${e.group}" external-source="YT",${name}`
  );
  lines.push(e.url);
}

await writeFile(path.join(root, 'live-tv.m3u'), lines.join('\n') + '\n', 'utf8');

const byGroup = entries.reduce((acc, e) => ((acc[e.group] = (acc[e.group] ?? 0) + 1), acc), {});
console.log(`Wrote live-tv.m3u with ${entries.length} channels`, byGroup);
