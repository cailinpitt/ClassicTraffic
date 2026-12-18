// Writes map.json for web/public/map.html: per-camera clip counts (24h, 7d, all
// time) and each camera's latest clip, in short keys. Finished days are folded
// into map-base.json (kept beside the output, not published); a run re-reads only
// yesterday and today on top of it, so it is cheap enough for every push.
//
//   node scripts/export-map.js <output-dir> [records-dir]
//
// map.json: { v, t, s: [state keys], d: [dids],
//   a: [[state, id, name, lat, lng, n24, n7, all, lastMinute, sky, did, video, rkey], ...]  cameras seen in the last 7 days
//   h: [lat*100, lng*100, all, ...] }                                                          every other located camera, flat
const Fs = require('fs');
const Path = require('path');
const { readDay, RECORDS_DIR } = require('../records.js');
const { SKY_BY_DESCRIPTION } = require('../buildStats.js');

const SKY_ORDER = ['Clear', 'Cloudy', 'Fog', 'Rain', 'Snow', 'Storm'];
const KEEP_DAYS = 9;
const DAY = 864e5;
const dayOf = ms => new Date(ms).toISOString().slice(0, 10);

let fallback;
function fallbackLocations() {
  if (fallback === undefined) {
    try { fallback = JSON.parse(Fs.readFileSync(Path.join(__dirname, '..', 'web', 'public', 'camera-locations.json'), 'utf8')); } catch { fallback = {}; }
  }
  return fallback;
}

function parseClip(record) {
  const t = /video\.bsky\.app\/watch\/([^/]+)\/([^/]+)\/thumbnail/.exec(record.thumb || '');
  const rkey = String(record.url || '').split('/').pop();
  if (!t || !rkey) return null;
  let did = t[1];
  try { did = decodeURIComponent(did); } catch { /* keep raw */ }
  return { did, video: t[2], rkey };
}

/** Folds records into `cams` (key -> {s, id, name, lat, lng, all, days, last}); `days` holds counts per UTC day. */
function addRecords(records, cams = {}, locs = fallbackLocations()) {
  for (const r of records) {
    if (!r || !r.state || !r.postedAt) continue;
    const ts = Date.parse(r.postedAt);
    if (!Number.isFinite(ts)) continue;
    const id = r.cameraId === null || r.cameraId === undefined ? '' : String(r.cameraId);
    if (!id && !r.name) continue;
    const key = `${r.state}|${id || `~${r.name}`}`;
    const c = cams[key] ||= { s: r.state, id, name: r.name || '', lat: null, lng: null, all: 0, days: {}, last: null };
    c.all++;
    const day = r.postedAt.slice(0, 10);
    c.days[day] = (c.days[day] || 0) + 1;
    if (r.name) c.name = r.name;
    let { lat, lng } = r;
    if (!(Number.isFinite(lat) && Number.isFinite(lng))) [lat, lng] = locs[r.state]?.[r.name] || [null, null];
    if (Number.isFinite(lat) && Number.isFinite(lng)) { c.lat = lat; c.lng = lng; }
    if (!c.last || ts >= c.last.ts) {
      const clip = parseClip(r);
      const sky = SKY_ORDER.indexOf(SKY_BY_DESCRIPTION[String(r.weatherStart?.description || '').toLowerCase()]);
      c.last = { ts, sky, ...(clip || {}) };
    }
  }
  return cams;
}

/** Merges `from` into `into` (both cam maps). */
function mergeCams(into, from) {
  for (const [key, c] of Object.entries(from)) {
    const t = into[key];
    if (!t) { into[key] = JSON.parse(JSON.stringify(c)); continue; }
    t.all += c.all;
    for (const [d, n] of Object.entries(c.days)) t.days[d] = (t.days[d] || 0) + n;
    if (c.name) t.name = c.name;
    if (c.lat !== null) { t.lat = c.lat; t.lng = c.lng; }
    if (!t.last || (c.last && c.last.ts >= t.last.ts)) t.last = c.last;
  }
  return into;
}

/** The compact map.json object. `recent` is the cam map for the days not in `base`, whose per-day counts are not trusted for the 24h window. */
function buildMap(base, recent, recentRecords, now) {
  const cams = mergeCams(JSON.parse(JSON.stringify(base)), recent);
  const since24 = now - DAY, since7 = now - 7 * DAY;
  // Exact windows from the individual recent records; whole days from the base
  const cut7 = dayOf(since7);
  const states = [], dids = [], a = [], h = [];
  const index = (list, v) => { let i = list.indexOf(v); if (i < 0) i = list.push(v) - 1; return i; };
  const exact = {};
  for (const r of recentRecords) {
    const ts = Date.parse(r?.postedAt);
    if (!Number.isFinite(ts) || !r.state) continue;
    const id = r.cameraId === null || r.cameraId === undefined ? '' : String(r.cameraId);
    const key = `${r.state}|${id || `~${r.name}`}`;
    const e = exact[key] ||= { n24: 0, n7: 0 };
    if (ts >= since24) e.n24++;
    if (ts >= since7) e.n7++;
  }
  for (const [key, c] of Object.entries(cams)) {
    if (c.lat === null || c.lng === null) continue;
    let n7 = exact[key]?.n7 || 0;
    for (const [d, n] of Object.entries(base[key]?.days || {})) if (d > cut7) n7 += n;
    const n24 = exact[key]?.n24 || 0;
    if (n7 > 0 && c.last) {
      const L = c.last;
      a.push([index(states, c.s), c.id, c.name, +c.lat.toFixed(4), +c.lng.toFixed(4), n24, n7, c.all,
        Math.floor(L.ts / 60000), L.sky, L.did ? index(dids, L.did) : -1, L.video || '', L.rkey || '']);
    } else {
      h.push(Math.round(c.lat * 100), Math.round(c.lng * 100), c.all);
    }
  }
  a.sort((x, y) => y[8] - x[8]);
  return { v: 1, t: new Date(now).toISOString(), s: states, d: dids, a, h };
}

/** Returns true if map.json was written (it is left alone when nothing but the time changed). */
function exportMap(outDir, recordsDir = RECORDS_DIR, now = Date.now()) {
  try {
    if (!Fs.existsSync(recordsDir)) return false;
    const yesterday = dayOf(now - DAY);
    const through = dayOf(now - 2 * DAY); // finished days folded into the base; yesterday and today are re-read
    const basePath = Path.join(outDir, 'map-base.json');
    let base = { through: null, cams: {} };
    try { base = JSON.parse(Fs.readFileSync(basePath, 'utf8')); } catch { /* first run */ }
    const pending = Fs.readdirSync(recordsDir).filter(f => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).map(f => f.slice(0, 10))
      .filter(day => day <= through && (!base.through || day > base.through)).sort();
    if (pending.length) {
      for (const day of pending) addRecords(readDay(day, recordsDir), base.cams);
      base.through = through;
      const oldest = dayOf(Date.parse(`${through}T12:00:00Z`) - KEEP_DAYS * DAY);
      for (const c of Object.values(base.cams)) for (const d of Object.keys(c.days)) if (d < oldest) delete c.days[d];
      Fs.mkdirSync(outDir, { recursive: true });
      Fs.writeFileSync(basePath, JSON.stringify(base));
    }
    const recentRecords = [...readDay(yesterday, recordsDir), ...readDay(dayOf(now), recordsDir)];
    const recent = addRecords(recentRecords);
    const out = buildMap(base.cams, recent, recentRecords, now);
    const file = Path.join(outDir, 'map.json');
    try {
      const { t, ...old } = JSON.parse(Fs.readFileSync(file, 'utf8'));
      const { t: _, ...next } = out;
      if (JSON.stringify(old) === JSON.stringify(next)) return false;
    } catch { /* new file */ }
    Fs.mkdirSync(outDir, { recursive: true });
    Fs.writeFileSync(file, JSON.stringify(out));
    return true;
  } catch (err) {
    console.error(`Could not build map.json: ${err.message}`);
    return false;
  }
}

if (require.main === module) {
  const [outDir, recordsDir] = process.argv.slice(2);
  if (!outDir) {
    console.error('Usage: node scripts/export-map.js <output-dir> [records-dir]');
    process.exit(1);
  }
  console.log(exportMap(outDir, recordsDir) ? 'Wrote map.json' : 'map.json unchanged');
}

module.exports = { exportMap, addRecords, mergeCams, buildMap, parseClip };
