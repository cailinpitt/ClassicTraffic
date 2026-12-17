// Extremes and superlatives from post records, for the weekly digest and the
// year-in-review. Nothing here depends on cameraId (most old records have none):
// clips are identified by state + camera name + the post link.
//
// Records are folded into a small, mergeable accumulator so a year can be built
// one finished day at a time (see scripts/export-wrapped.js):
//   acc = addRecords(records, acc)        mergeAccs(a, b)        summarize(acc, { likes })
// highlights(records, { likes }) does all three for a plain list of records.
//
// A "clip" in the output: { state, name, tempF, postedAt, url, uri, description }
// Hours are local to the camera's state (buildStats.localHour).

const { localHour, SKY_BY_DESCRIPTION } = require('./buildStats.js');

// A state needs this many clips with weather before it can be "snowiest" etc.,
// so one lucky clip in a quiet state doesn't win with 100%.
const MIN_STATE_CLIPS = 20;
// Anything outside this isn't a real air temperature reading
const MIN_TEMP_F = -80;
const MAX_TEMP_F = 140;

const NOT_STATES = new Set(['roadtrip']);

const emptyAcc = () => ({
  clips: 0, byState: {}, byHour: Array(24).fill(0), byDay: {}, byMonth: {},
  skyByState: {}, weatherByState: {},
  coldest: null, warmest: null, swing: null,
  sunrise: 0, sunset: 0,
});

const bump = (map, key, by = 1) => { map[key] = (map[key] || 0) + by; };
const validTemp = t => typeof t === 'number' && Number.isFinite(t) && t >= MIN_TEMP_F && t <= MAX_TEMP_F;

function clipOf(record, extra = {}) {
  return {
    state: record.state, name: record.name || '', postedAt: record.postedAt,
    url: record.url || null, uri: record.uri || null, ...extra,
  };
}

const keepIf = (current, candidate, better) => (!current || better(candidate, current) ? candidate : current);

/** Folds records into `acc` (mutates and returns it). Records without a state or time are ignored. */
function addRecords(records, acc = emptyAcc()) {
  for (const r of records) {
    if (!r?.postedAt || !r.state) continue;
    const { state } = r;
    acc.clips++;
    bump(acc.byState, state);
    bump(acc.byDay, r.postedAt.slice(0, 10));
    bump(acc.byMonth, r.postedAt.slice(0, 7));
    const hour = localHour(r.startTime || r.postedAt, state);
    if (hour !== null) acc.byHour[hour]++;

    if (r.sunEvent === 'sunrise') acc.sunrise++;
    if (r.sunEvent === 'sunset') acc.sunset++;

    const sky = SKY_BY_DESCRIPTION[String(r.weatherStart?.description || '').toLowerCase()];
    if (sky) {
      bump(acc.weatherByState, state);
      bump(acc.skyByState[state] ||= {}, sky);
    }

    // Storm-watch and sun posts are real clips too; temperature extremes use the start reading
    const start = r.weatherStart?.tempF;
    if (validTemp(start)) {
      const clip = clipOf(r, { tempF: start, description: r.weatherStart.description || '' });
      acc.coldest = keepIf(acc.coldest, clip, (a, b) => a.tempF < b.tempF);
      acc.warmest = keepIf(acc.warmest, clip, (a, b) => a.tempF > b.tempF);
    }
    const end = r.weatherEnd?.tempF;
    if (validTemp(start) && validTemp(end)) {
      const delta = end - start;
      const clip = clipOf(r, { fromF: start, toF: end, deltaF: delta });
      acc.swing = keepIf(acc.swing, clip, (a, b) => Math.abs(a.deltaF) > Math.abs(b.deltaF));
    }
  }
  return acc;
}

function mergeAccs(a, b) {
  a.clips += b.clips;
  for (const k of ['byState', 'byDay', 'byMonth', 'weatherByState']) for (const [key, n] of Object.entries(b[k])) bump(a[k], key, n);
  b.byHour.forEach((n, i) => { a.byHour[i] += n; });
  for (const [state, skies] of Object.entries(b.skyByState)) for (const [sky, n] of Object.entries(skies)) bump(a.skyByState[state] ||= {}, sky, n);
  if (b.coldest) a.coldest = keepIf(a.coldest, b.coldest, (x, y) => x.tempF < y.tempF);
  if (b.warmest) a.warmest = keepIf(a.warmest, b.warmest, (x, y) => x.tempF > y.tempF);
  if (b.swing) a.swing = keepIf(a.swing, b.swing, (x, y) => Math.abs(x.deltaF) > Math.abs(y.deltaF));
  a.sunrise += b.sunrise;
  a.sunset += b.sunset;
  return a;
}

/** The state with the highest share of weather-tagged clips in `sky`; null if no state qualifies. */
function skiest(acc, sky, minClips) {
  let best = null;
  for (const [state, skies] of Object.entries(acc.skyByState)) {
    if (NOT_STATES.has(state)) continue;
    const total = acc.weatherByState[state] || 0;
    const n = skies[sky] || 0;
    if (!n || total < minClips) continue;
    const share = n / total;
    if (!best || share > best.share || (share === best.share && n > best.n)) best = { state, share, n, of: total };
  }
  return best;
}

const sortedEntries = map => Object.entries(map).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

/**
 * The extremes. Options: likes {postUri: count} (optional, from Bluesky) and records
 * (needed only to resolve mostLiked), minStateClips (default 20).
 */
function summarize(acc, { likes = null, records = null, minStateClips = MIN_STATE_CLIPS } = {}) {
  const states = sortedEntries(acc.byState).filter(([s]) => !NOT_STATES.has(s));
  const hasHours = acc.byHour.some(n => n > 0);
  const busiest = hasHours ? acc.byHour.indexOf(Math.max(...acc.byHour)) : null;
  const quietest = hasHours ? acc.byHour.indexOf(Math.min(...acc.byHour)) : null;
  const busiestDay = sortedEntries(acc.byDay)[0] || null;
  return {
    clips: acc.clips,
    states: states.length,
    days: Object.keys(acc.byDay).length,
    coldest: acc.coldest,
    warmest: acc.warmest,
    snowiestState: skiest(acc, 'Snow', minStateClips),
    rainiestState: skiest(acc, 'Rain', minStateClips),
    foggiestState: skiest(acc, 'Fog', minStateClips),
    busiestHour: busiest === null ? null : { hour: busiest, n: acc.byHour[busiest] },
    quietestHour: quietest === null ? null : { hour: quietest, n: acc.byHour[quietest] },
    topState: states[0] ? { state: states[0][0], n: states[0][1] } : null,
    byState: states,
    byMonth: Object.keys(acc.byMonth).sort().map(month => [month, acc.byMonth[month]]),
    busiestDay: busiestDay ? { day: busiestDay[0], n: busiestDay[1] } : null,
    sunrises: acc.sunrise,
    sunsets: acc.sunset,
    biggestSwing: acc.swing,
    mostLiked: mostLiked(records, likes),
  };
}

/** The record with the most likes, as a clip with `likes`; null without like counts. */
function mostLiked(records, likes) {
  if (!likes || !records) return null;
  let best = null;
  for (const r of records) {
    const n = likes[r.uri];
    if (!n || !r.state) continue;
    if (!best || n > best.likes) best = clipOf(r, { likes: n });
  }
  return best;
}

/** One-shot summary of a list of records (any date range the caller has filtered to). */
function highlights(records, options = {}) {
  return summarize(addRecords(records), { ...options, records });
}

module.exports = { highlights, addRecords, mergeAccs, summarize, emptyAcc, mostLiked, MIN_STATE_CLIPS };
