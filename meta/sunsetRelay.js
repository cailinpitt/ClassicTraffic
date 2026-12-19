// Pure logic for the daily sunset relay: pick each state's sunset clip from the
// records, put them in the order the sun set, and write the post.

const Fs = require('fs');
const Path = require('path');
const { STATE_NAMES } = require('../postText.js');
const { sunTime } = require('../scripts/sun-times.js');

const MIN_STATES = 20;
const HOUR_MS = 36e5;

/** {state: {timezone, tzAbbrev}}, read from the state bots' configs (requiring them would need keys.js). */
function stateZones(dir = Path.join(__dirname, '..', 'states')) {
  const zones = {};
  for (const file of Fs.readdirSync(dir).filter(f => f.endsWith('.js'))) {
    const src = Fs.readFileSync(Path.join(dir, file), 'utf8');
    const timezone = /timezone:\s*'([^']+)'/.exec(src)?.[1];
    const tzAbbrev = /tzAbbrev:\s*'([^']+)'/.exec(src)?.[1];
    if (timezone) zones[file.slice(0, -3)] = { timezone, tzAbbrev: tzAbbrev || '' };
  }
  return zones;
}

/** The sunset nearest the clip's start, or the start itself without coordinates. */
function sunsetOf(record) {
  const start = new Date(record.startTime || record.postedAt);
  if (record.lat == null || record.lng == null) return start;
  let best = start;
  let bestGap = Infinity;
  for (const offset of [-1, 0, 1]) {
    const t = sunTime(new Date(start.getTime() + offset * 24 * HOUR_MS), record.lat, record.lng, false);
    if (t && Math.abs(t - start) < bestGap) [best, bestGap] = [t, Math.abs(t - start)];
  }
  return best;
}

/** One sunset clip per state posted in (now - 24h, now], ordered by when the sun set. */
function chooseRelay(records, now) {
  const byState = new Map();
  for (const r of records) {
    if (r.sunEvent !== 'sunset' || !STATE_NAMES[r.state] || !r.playlist) continue;
    const posted = Date.parse(r.postedAt);
    if (!(posted > now - 24 * HOUR_MS && posted <= now)) continue;
    const prev = byState.get(r.state);
    if (!prev || r.postedAt < prev.postedAt) byState.set(r.state, r);
  }
  return [...byState.values()]
    .map(record => ({ record, sunset: sunsetOf(record) }))
    .sort((a, b) => a.sunset - b.sunset);
}

const SKY = [
  ['☀️', 'clear', /clear/i],
  ['🌧️', 'rain', /rain|drizzle|shower|thunder/i],
  ['❄️', 'snow', /snow/i],
  ['🌫️', 'fog', /fog/i],
  ['☁️', 'cloudy', /cloud|overcast/i],
];

function skyLine(picks) {
  const counts = new Map();
  for (const { record } of picks) {
    const d = record.weatherEnd?.description || record.weatherStart?.description;
    const sky = d && SKY.find(([, , re]) => re.test(d));
    if (sky) counts.set(sky, (counts.get(sky) || 0) + 1);
  }
  return SKY.filter(s => counts.has(s)).map(s => `${s[0]} ${s[1]} in ${counts.get(s)}`).join(' · ');
}

function localTime(date, zone) {
  const t = date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: zone.timezone });
  return zone.tzAbbrev ? `${t} ${zone.tzAbbrev}` : t;
}

const graphemes = s => [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(s)].length;

/** {text, alt, captions, day} for an ordered relay. */
function buildRelay(picks, zones) {
  const name = s => STATE_NAMES[s];
  const zoneOf = s => zones[s] || { timezone: 'America/New_York', tzAbbrev: 'ET' };
  const first = picks[0];
  const last = picks[picks.length - 1];
  const day = first.sunset.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: zoneOf(first.record.state).timezone });
  const sky = skyLine(picks);
  const text = [
    `🌇 ${day}: sunset in ${picks.length} states, east to west`,
    [`First: ${name(first.record.state)} at ${localTime(first.sunset, zoneOf(first.record.state))}`,
      `Last: ${name(last.record.state)} at ${localTime(last.sunset, zoneOf(last.record.state))}`].join('\n'),
    sky,
  ].filter(Boolean).join('\n\n');
  const captions = picks.map(({ record, sunset }) => `${name(record.state)}  ${localTime(sunset, zoneOf(record.state))}`);
  const alt = `Sunset traffic camera clips, a few seconds each, in the order the sun set on ${day}: ${picks.map(p => name(p.record.state)).join(', ')}.`;
  return { text, alt, captions, day };
}

module.exports = { stateZones, sunsetOf, chooseRelay, buildRelay, skyLine, graphemes, MIN_STATES };
