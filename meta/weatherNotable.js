// Notable-weather detection for weather-notable.js. Pure logic, tested with synthetic records.
// Three detectors, each looking at one fresh clip against that same camera's own history:
//   first-snow   a snow clip and no earlier snow clip this season (season starts Aug 1)
//   record-cold  / record-hot   colder/hotter than every earlier clip from the camera
//   precip-return  rain or snow after 21+ days with none, while the camera kept posting

const { skyClass, isSkippable, DAY_MS } = require('./cameraHistory.js');
const { STATE_NAMES } = require('../postText.js');
const { clipUrl } = require('./standalone.js');

const MIN_SEASON_CLIPS = 5;      // clips earlier this season, so "first" means the camera was being watched
const MIN_HISTORY_CLIPS = 30;    // clips before a record means anything
const MIN_HISTORY_DAYS = 90;     // and they must span this long
const MIN_RECORD_MARGIN_F = 2;   // beat the old extreme by this much
const PRECIP_GAP_DAYS = 21;
const MIN_GAP_CLIPS = 8;         // clips inside the gap, proving the camera was watched
const EMOJI = { snow: '❄️', rain: '🌧️', hot: '🔥', cold: '🥶' };

const camKey = r => `${r.state}/${r.cameraId}`;
const tempOf = r => (Number.isFinite(r.weatherStart?.tempF) ? r.weatherStart.tempF : null);
const isPrecip = r => ['rain', 'snow'].includes(skyClass(r.weatherStart?.description));
const isSnow = r => skyClass(r.weatherStart?.description) === 'snow';
const ms = r => Date.parse(r.postedAt);

/** Start (epoch ms) of the Aug-1-to-Jul-31 season containing `t`. */
function seasonStart(t) {
  const d = new Date(t);
  const year = d.getUTCMonth() >= 7 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
  return Date.UTC(year, 7, 1);
}

/** Records grouped by camera, each group oldest first. */
function byCamera(records) {
  const map = new Map();
  for (const r of records) {
    if (!r.cameraId || isSkippable(r)) continue;
    const k = camKey(r);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(r);
  }
  for (const list of map.values()) list.sort((a, b) => ms(a) - ms(b));
  return map;
}

/** Notable events for one clip, given the camera's earlier clips (oldest first). */
function detect(post, earlier) {
  const t = ms(post);
  const before = earlier.filter(r => ms(r) < t && r.uri !== post.uri);
  const out = [];
  const w = post.weatherStart;
  if (!w) return out;

  if (isSnow(post)) {
    const start = seasonStart(t);
    const season = before.filter(r => ms(r) >= start);
    if (season.length >= MIN_SEASON_CLIPS && !season.some(isSnow)) {
      out.push({ kind: 'first-snow', score: 60, detail: { seasonClips: season.length } });
    }
  }

  const temp = tempOf(post);
  const temps = before.map(tempOf).filter(v => v !== null);
  const spanDays = before.length ? (t - ms(before[0])) / DAY_MS : 0;
  if (temp !== null && temps.length >= MIN_HISTORY_CLIPS && spanDays >= MIN_HISTORY_DAYS) {
    const min = Math.min(...temps), max = Math.max(...temps);
    const since = before[0].postedAt.slice(0, 10);
    if (temp <= min - MIN_RECORD_MARGIN_F) out.push({ kind: 'record-cold', score: 40 + (min - temp), detail: { previous: min, since } });
    else if (temp >= max + MIN_RECORD_MARGIN_F) out.push({ kind: 'record-hot', score: 40 + (temp - max), detail: { previous: max, since } });
  }

  if (isPrecip(post)) {
    const gapStart = t - PRECIP_GAP_DAYS * DAY_MS;
    const inGap = before.filter(r => ms(r) >= gapStart);
    const lastPrecip = [...before].reverse().find(isPrecip);
    // The camera must have been seen both inside the gap and before it (i.e. had earlier precipitation to be "after a gap")
    if (lastPrecip && ms(lastPrecip) < gapStart && inGap.length >= MIN_GAP_CLIPS && !inGap.some(isPrecip)) {
      out.push({ kind: 'precip-return', score: 25 + Math.min(20, (t - ms(lastPrecip)) / DAY_MS / 10), detail: { days: Math.round((t - ms(lastPrecip)) / DAY_MS) } });
    }
  }
  return out;
}

/**
 * The notable posts to make, best first, at most one per state and camera and none already used.
 * @param {object[]} recent - clips eligible to post about
 * @param {object[]} all - every record, for history
 * @param {object} o
 * @param {number} o.now
 * @param {Set<string>} o.used - clip uris already posted about
 * @param {Set<string>} o.recentCameras - "state/camera" posted about in the last 14 days
 * @param {number} o.room
 */
function chooseNotable(recent, all, { now, used = new Set(), recentCameras = new Set(), room = 1, minAgeMin = 30, maxAgeHours = 24 }) {
  const cams = byCamera(all);
  const found = [];
  for (const post of recent) {
    const age = (now - ms(post)) / 60000;
    if (age < minAgeMin || age > maxAgeHours * 60 || used.has(post.uri) || isSkippable(post) || !post.cameraId) continue;
    const key = camKey(post);
    if (recentCameras.has(key)) continue;
    const events = detect(post, cams.get(key) || []);
    if (events.length) found.push({ post, event: events.sort((a, b) => b.score - a.score)[0] });
  }
  found.sort((a, b) => b.event.score - a.event.score);
  const picks = [], seen = new Set();
  for (const f of found) {
    if (picks.length >= room) break;
    const key = camKey(f.post);
    if (seen.has(key)) continue;
    seen.add(key);
    picks.push(f);
  }
  return picks;
}

const prettyState = s => STATE_NAMES[s] || String(s).replace(/^\w/, c => c.toUpperCase());

/** Short post text with the clip's website link, well under 300 graphemes. */
function buildText(post, event) {
  return `${headline(post, event)}\n${clipUrl(post)}`;
}

function headline(post, event) {
  const w = post.weatherStart;
  const temp = tempOf(post) !== null ? `${Math.round(tempOf(post))}°F` : '';
  const where = `${post.name} (${prettyState(post.state)})`;
  const cond = [w.description, temp].filter(Boolean).join(', ');
  const d = event.detail;
  switch (event.kind) {
    case 'first-snow': return `${EMOJI.snow} First snow of the season on this camera: ${where}. ${cond}.`;
    case 'record-cold': return `${EMOJI.cold} Coldest clip yet from this camera: ${where} at ${temp}. The previous low since ${d.since} was ${Math.round(d.previous)}°F.`;
    case 'record-hot': return `${EMOJI.hot} Hottest clip yet from this camera: ${where} at ${temp}. The previous high since ${d.since} was ${Math.round(d.previous)}°F.`;
    case 'precip-return': return `${EMOJI[skyClass(w.description)] || ''} First ${skyClass(w.description) === 'snow' ? 'snow' : 'rain'} on this camera in ${d.days} days: ${where}. ${cond}.`.trim();
    default: return `${where}: ${cond}`;
  }
}

function buildCard(post) {
  return { uri: clipUrl(post), title: `${post.name} (${prettyState(post.state)})`, description: post.weatherStart?.description || 'Classic Traffic clip', thumb: post.thumb };
}

module.exports = { detect, chooseNotable, buildText, buildCard, byCamera, seasonStart, prettyState };
