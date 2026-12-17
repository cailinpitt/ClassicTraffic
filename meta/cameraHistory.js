// Choosing "throwback" replies: when a state bot posts from a camera it has
// posted before in clearly different conditions, the meta account replies with
// the old post (see camera-history.js). Pure logic lives here so it can be tested.

const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_AGE_DAYS = 60;
const MIN_TEMP_DIFF_F = 25;
const SITE = 'https://classictraffic.fyi';

/** Broad sky class of a weather description, or null if unknown. */
function skyClass(description) {
  switch (description) {
    case 'Clear': case 'Mostly Clear': case 'Partly Cloudy': return 'clear';
    case 'Overcast': return 'cloudy';
    case 'Foggy': return 'fog';
    case 'Drizzle': case 'Rain': case 'Rain Showers': return 'rain';
    case 'Snow': case 'Snow Showers': return 'snow';
    case 'Thunderstorm': case 'Severe Thunderstorm': return 'storm';
    default: return null;
  }
}

/** Storm-watch and FAA posts are about something else, so they get no throwback. */
function isSkippable(record) {
  if (String(record.cameraId).startsWith('faa-')) return true;
  return (record.tags || []).some(t => /faa|storm|blizzard|hurricane|icestorm|squall|lakeeffect|tornado|flood/i.test(t));
}

/**
 * How different two posts' conditions are; 0 means not clearly different.
 * Bigger is more striking.
 */
function contrast(newer, older) {
  const a = newer.weatherStart, b = older.weatherStart;
  let score = 0;
  if (a && b && Number.isFinite(a.tempF) && Number.isFinite(b.tempF)) {
    const diff = Math.abs(a.tempF - b.tempF);
    if (diff >= MIN_TEMP_DIFF_F) score += diff;
  }
  const ca = skyClass(a?.description), cb = skyClass(b?.description);
  if (ca && cb && ca !== cb) score += (ca === 'snow' || cb === 'snow') ? 40 : 20;
  if (!!newer.sunEvent !== !!older.sunEvent) score += 15;
  return score;
}

/** The older post of the same camera with the biggest contrast, or null. */
function bestThrowback(post, earlier, { used = new Set() } = {}) {
  const cutoff = Date.parse(post.postedAt) - MIN_AGE_DAYS * DAY_MS;
  let best = null;
  for (const old of earlier) {
    if (old.uri === post.uri || old.state !== post.state || String(old.cameraId) !== String(post.cameraId)) continue;
    if (Date.parse(old.postedAt) > cutoff || used.has(old.uri) || !old.cid) continue;
    if (isSkippable(old)) continue;
    const score = contrast(post, old);
    if (score > 0 && (!best || score > best.score)) best = { old, score };
  }
  return best;
}

/**
 * The replies to make this run.
 * @param {object[]} recent - records from recent days (candidates)
 * @param {object[]} earlier - all records to look back through
 * @param {object} o
 * @param {number} o.now - epoch ms
 * @param {Set<string>} o.replied - new-post URIs already replied to
 * @param {Set<string>} o.usedOld - old-post URIs already used
 * @param {Map<string, number>} o.cameraLast - "state/cameraId" -> epoch ms of last throwback
 * @param {number} o.room - replies still allowed (run and day limits applied by caller)
 * @returns {{post: object, old: object, score: number}[]}
 */
function chooseThrowbacks(recent, earlier, { now, replied, usedOld, cameraLast, room, minAgeMin = 30, maxAgeMin = 120, cameraCooldownDays = 30 }) {
  const picks = [];
  const used = new Set(usedOld);
  const cameras = new Set();
  const candidates = recent
    .filter(r => {
      const age = (now - Date.parse(r.postedAt)) / 60000;
      return age >= minAgeMin && age <= maxAgeMin && r.cid && !replied.has(r.uri) && !isSkippable(r);
    })
    .map(post => ({ post, found: bestThrowback(post, earlier, { used }) }))
    .filter(c => c.found)
    .sort((a, b) => b.found.score - a.found.score);
  for (const { post } of candidates) {
    if (picks.length >= room) break;
    const key = `${post.state}/${post.cameraId}`;
    if (cameras.has(key) || now - (cameraLast.get(key) ?? -Infinity) < cameraCooldownDays * DAY_MS) continue;
    // An old post may have been taken by an earlier pick this run
    const found = bestThrowback(post, earlier, { used });
    if (!found) continue;
    cameras.add(key);
    used.add(found.old.uri);
    picks.push({ post, old: found.old, score: found.score });
  }
  return picks;
}

const EMOJI = { clear: '☀️', cloudy: '☁️', fog: '🌫️', rain: '🌧️', snow: '❄️', storm: '⛈️' };

/** "Back on Jul 14 this camera looked like this ☀️ 91°F" */
function buildText(old) {
  const date = new Date(old.startTime || old.postedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const w = old.weatherStart;
  const bits = [];
  const emoji = EMOJI[skyClass(w?.description)];
  if (emoji) bits.push(emoji);
  if (Number.isFinite(w?.tempF)) bits.push(`${Math.round(w.tempF)}°F`);
  if (old.sunEvent && !bits.length) bits.push(String(old.sunEvent));
  return `Back on ${date} this camera looked like this${bits.length ? ` ${bits.join(' ')}` : ''}`;
}

function cameraUrl(record) {
  return `${SITE}/#${record.state}/camera/${encodeURIComponent(record.cameraId)}`;
}

module.exports = { skyClass, isSkippable, contrast, bestThrowback, chooseThrowbacks, buildText, cameraUrl, DAY_MS };
