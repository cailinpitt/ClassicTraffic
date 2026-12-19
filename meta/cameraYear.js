// Pure logic for "one camera, one year": find cameras with a midday clip in each of
// 12 months in a row, pick one clip per month, and choose the camera whose year
// looked most different from month to month.

const { STATE_NAMES } = require('../postText.js');
const { skyClass } = require('./cameraHistory.js');

const MONTHS = 12;
const MIDDAY = [10, 15];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function localParts(date, timezone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(date).map(x => [x.type, x.value]));
  return { year: +p.year, month: +p.month, day: +p.day, hour: +p.hour };
}

const monthKey = (y, m) => `${y}-${String(m).padStart(2, '0')}`;
const prevMonth = key => {
  const [y, m] = key.split('-').map(Number);
  return m === 1 ? monthKey(y - 1, 12) : monthKey(y, m - 1);
};
const labelOf = key => `${MONTH_NAMES[+key.slice(5) - 1]} ${key.slice(0, 4)}`;

/** The clip of each of the camera's last 12 consecutive months, or null. */
function monthlyClips(clips, timezone, nowKey, months = MONTHS) {
  const byMonth = new Map();
  for (const c of clips) {
    if (c.sunEvent || !c.playlist) continue;
    const at = localParts(new Date(c.startTime || c.postedAt), timezone);
    if (at.hour < MIDDAY[0] || at.hour > MIDDAY[1]) continue;
    const key = monthKey(at.year, at.month);
    const gap = Math.abs(at.day - 15) + Math.abs(at.hour - 12) / 24;
    const prev = byMonth.get(key);
    if (!prev || gap < prev.gap) byMonth.set(key, { key, clip: c, gap });
  }
  for (let end = nowKey, tries = 0; tries < 2; tries++, end = prevMonth(end)) {
    const run = [];
    for (let k = end; run.length < months && byMonth.has(k); k = prevMonth(k)) run.unshift(byMonth.get(k));
    if (run.length === months) return run;
  }
  return null;
}

/** How much the year varied: sky kinds, snow, and the temperature range. */
function variety(months) {
  const skies = new Set(months.map(m => skyClass(m.clip.weatherStart?.description)).filter(Boolean));
  const temps = months.map(m => m.clip.weatherStart?.tempF).filter(Number.isFinite);
  const range = temps.length ? Math.max(...temps) - Math.min(...temps) : 0;
  return skies.size * 10 + (skies.has('snow') ? 15 : 0) + range / 4;
}

/** The most varied camera not used yet: {state, cameraId, name, months, score}, or null. */
function chooseCamera(records, zones, { now = Date.now(), used = new Set(), months: count = MONTHS } = {}) {
  const cams = new Map();
  for (const r of records) {
    if (r.cameraId == null || !STATE_NAMES[r.state]) continue;
    const key = `${r.state}/${r.cameraId}`;
    if (used.has(key)) continue;
    if (!cams.has(key)) cams.set(key, []);
    cams.get(key).push(r);
  }
  let best = null;
  for (const [key, clips] of cams) {
    const [state] = key.split('/');
    const timezone = zones[state]?.timezone || 'America/New_York';
    const nowAt = localParts(new Date(now), timezone);
    const months = monthlyClips(clips, timezone, monthKey(nowAt.year, nowAt.month), count);
    if (!months) continue;
    const score = variety(months);
    if (!best || score > best.score) {
      const latest = clips.reduce((a, b) => (a.postedAt > b.postedAt ? a : b));
      best = { key, state, cameraId: latest.cameraId, name: latest.name, months, score };
    }
  }
  return best;
}

const graphemes = s => [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(s)].length;

/** {text, alt, captions} for a chosen camera. */
function buildYear(pick, cameraUrl) {
  const state = STATE_NAMES[pick.state];
  const first = labelOf(pick.months[0].key);
  const last = labelOf(pick.months[pick.months.length - 1].key);
  const temps = pick.months.map(m => m.clip.weatherStart?.tempF).filter(Number.isFinite);
  const snowy = pick.months.filter(m => skyClass(m.clip.weatherStart?.description) === 'snow').length;
  const facts = [
    snowy ? `Snow in ${snowy} of them` : null,
    temps.length > 1 ? `${Math.round(Math.min(...temps))}°F to ${Math.round(Math.max(...temps))}°F` : null,
  ].filter(Boolean).join(', ');
  const title = pick.months.length === MONTHS ? 'One camera, one year' : `One camera, ${pick.months.length} months`;
  const make = name => [
    `📅 ${title}: ${name} (${state})`,
    `A midday clip from every month, ${first} to ${last}.${facts ? ` ${facts}.` : ''}`,
    `Every clip from this camera: ${cameraUrl}`,
  ].join('\n\n');
  let name = String(pick.name || 'this camera');
  let text = make(name);
  while (graphemes(text) > 300 && name.length > 10) {
    name = `${name.slice(0, Math.max(10, name.length - 8)).trimEnd()}…`;
    text = make(name);
  }
  const weather = c => [c.weatherStart?.description, Number.isFinite(c.weatherStart?.tempF) ? `${Math.round(c.weatherStart.tempF)}°F` : null].filter(Boolean).join(' ');
  const captions = pick.months.map(m => `${labelOf(m.key)}  ${weather(m.clip)}`.trim());
  const alt = `The same traffic camera, ${pick.name} in ${state}, in a short midday clip from each month from ${first} to ${last}: ${pick.months.map(m => `${labelOf(m.key)}, ${weather(m.clip) || 'no weather'}`).join('; ')}.`;
  return { text, alt, captions };
}

module.exports = { monthlyClips, variety, chooseCamera, buildYear, labelOf, graphemes, MONTHS };
