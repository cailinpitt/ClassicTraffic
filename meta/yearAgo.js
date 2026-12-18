// "Same camera, one year ago" for year-ago.js. Pure logic, tested with synthetic records.
// A clip from the last 7 days is paired with the same camera's clip from within +-3
// days of the same date a year earlier, when the two look clearly different.

const { skyClass, isSkippable, contrast, DAY_MS } = require('./cameraHistory.js');
const { STATE_NAMES } = require('../postText.js');
const { clipUrl, cameraPageUrl, graphemes } = require('./standalone.js');

const YEAR_DAYS = 365;
const WINDOW_DAYS = 3;
const LIMIT = 300;
const EMOJI = { clear: '☀️', cloudy: '☁️', fog: '🌫️', rain: '🌧️', snow: '❄️', storm: '⛈️' };
const ms = r => Date.parse(r.postedAt);
const prettyState = s => STATE_NAMES[s] || String(s).replace(/^\w/, c => c.toUpperCase());

/**
 * Whether the records reach back far enough. Matches for a clip made at time t come
 * from [t - 368d, t - 362d], so the oldest record must be at least 362 days before `now`.
 * @returns {{enough: boolean, earliest: string|null, firstPossible: string|null, days: number}}
 */
function coverage(records, now) {
  let min = Infinity;
  for (const r of records) { const t = ms(r); if (t < min) min = t; }
  if (!Number.isFinite(min)) return { enough: false, earliest: null, firstPossible: null, days: 0 };
  const days = Math.floor((now - min) / DAY_MS);
  return {
    enough: now - min >= (YEAR_DAYS - WINDOW_DAYS) * DAY_MS,
    earliest: new Date(min).toISOString().slice(0, 10),
    firstPossible: new Date(min + (YEAR_DAYS - WINDOW_DAYS) * DAY_MS).toISOString().slice(0, 10),
    days,
  };
}

/** The same camera's clip closest to one year before `post`, within +-3 days, or null. */
function findYearAgo(post, all) {
  const target = ms(post) - YEAR_DAYS * DAY_MS;
  let best = null;
  for (const old of all) {
    if (old.uri === post.uri || old.state !== post.state || String(old.cameraId) !== String(post.cameraId)) continue;
    if (isSkippable(old) || !old.weatherStart) continue;
    const off = Math.abs(ms(old) - target);
    if (off > WINDOW_DAYS * DAY_MS) continue;
    if (!best || off < best.off) best = { old, off };
  }
  return best && best.old;
}

/**
 * The pairs to post, best first.
 * @param {object[]} recent - this week's clips
 * @param {object[]} all - every record
 * @param {object} o
 * @param {Set<string>} o.used - old and new uris already posted
 * @param {Set<string>} o.recentCameras - "state/camera" posted in the cooldown
 * @param {number} o.minContrast - 0 allows any pair
 */
function chooseYearAgo(recent, all, { now, used = new Set(), recentCameras = new Set(), room = 1, minAgeMin = 30, minContrast = 1 }) {
  const found = [];
  for (const post of recent) {
    const age = (now - ms(post)) / 60000;
    if (age < minAgeMin || !post.cameraId || !post.weatherStart || isSkippable(post) || used.has(post.uri)) continue;
    if (recentCameras.has(`${post.state}/${post.cameraId}`)) continue;
    const old = findYearAgo(post, all);
    if (!old || used.has(old.uri)) continue;
    const score = contrast(post, old);
    if (score >= minContrast) found.push({ post, old, score });
  }
  found.sort((a, b) => b.score - a.score);
  const picks = [], seen = new Set();
  for (const f of found) {
    if (picks.length >= room) break;
    const key = `${f.post.state}/${f.post.cameraId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    picks.push(f);
  }
  return picks;
}

function line(r) {
  const date = new Date(r.startTime || r.postedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  const w = r.weatherStart;
  const bits = [EMOJI[skyClass(w?.description)], w?.description, Number.isFinite(w?.tempF) ? `${Math.round(w.tempF)}°F` : null].filter(Boolean);
  return `${date}: ${bits.join(' ')}`;
}

/** Post text under 300 graphemes. The new clip rides as a link card; the old clip and camera page are linked. */
function buildText(post, old) {
  const make = name => [`📅 Same camera, a year apart: ${name} (${prettyState(post.state)})`, line(old), line(post), `Then: ${clipUrl(old)}`, `Camera: ${cameraPageUrl(post)}`].join('\n');
  let name = String(post.name || 'this camera');
  let text = make(name);
  while (graphemes(text) > LIMIT && name.length > 10) {
    name = `${name.slice(0, Math.max(10, name.length - 8)).trimEnd()}…`;
    text = make(name);
  }
  return text;
}

function buildCard(post) {
  return { uri: clipUrl(post), title: `${post.name} (${prettyState(post.state)})`, description: post.weatherStart?.description || 'Classic Traffic clip', thumb: post.thumb };
}

module.exports = { coverage, findYearAgo, chooseYearAgo, buildText, buildCard, YEAR_DAYS, WINDOW_DAYS };
