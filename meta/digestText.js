// Text for the weekly digest post, built from highlights.js's summary.
// Pure, so it can be tested without credentials. Bluesky's limit is 300 graphemes.

const LIMIT = 300;
const STATS_URL = 'https://classictraffic.fyi/stats.html';

const SPECIAL_NAMES = {
  newhampshire: 'New Hampshire', newjersey: 'New Jersey', newmexico: 'New Mexico', newyork: 'New York',
  northcarolina: 'North Carolina', northdakota: 'North Dakota', rhodeisland: 'Rhode Island', southcarolina: 'South Carolina',
  southdakota: 'South Dakota', westvirginia: 'West Virginia',
};
const stateName = key => SPECIAL_NAMES[key] || key.charAt(0).toUpperCase() + key.slice(1);
const graphemes = text => [...new Intl.Segmenter('en').segment(text)].length;
const hourLabel = h => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
const fmt = n => n.toLocaleString('en-US');

function clip(text, max) {
  const chars = [...new Intl.Segmenter('en').segment(text)].map(s => s.segment);
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('').trimEnd()}…`;
}

/** Candidate lines in priority order; the builder drops the lowest priority lines until it fits. */
function lines(h) {
  const out = [];
  out.push({ key: 'total', priority: 1, text: `📹 ${fmt(h.clips)} clips from ${h.states} states` });
  if (h.coldest) out.push({ key: 'coldest', priority: 2, text: `🥶 Coldest: ${Math.round(h.coldest.tempF)}°F, ${clip(h.coldest.name || stateName(h.coldest.state), 40)}, ${stateName(h.coldest.state)}` });
  if (h.snowiestState) out.push({ key: 'snow', priority: 3, text: `❄️ Snowiest: ${stateName(h.snowiestState.state)} (${Math.round(h.snowiestState.share * 100)}% of clips)` });
  if (h.busiestHour) out.push({ key: 'hour', priority: 4, text: `🕔 Busiest hour: ${hourLabel(h.busiestHour.hour)} local` });
  if (h.mostLiked) out.push({ key: 'liked', priority: 5, text: `❤️ Most-liked: ${clip(h.mostLiked.name || stateName(h.mostLiked.state), 40)}, ${stateName(h.mostLiked.state)} (${fmt(h.mostLiked.likes)})` });
  return out;
}

/**
 * "This week on the road" + up to 5 lines + the stats link, within 300 graphemes.
 * Display order: total, coldest, snowiest, hour, most-liked.
 */
function buildDigestText(h) {
  const all = lines(h);
  const header = 'This week on the road 🛣️';
  const compose = kept => [header, ...kept.map(l => l.text), STATS_URL].join('\n');
  let kept = all.slice(0, 5);
  while (kept.length > 1 && graphemes(compose(kept)) > LIMIT) {
    const drop = kept.reduce((a, b) => (b.priority > a.priority ? b : a));
    kept = kept.filter(l => l !== drop);
  }
  return compose(kept);
}

/** ISO week key like "2026-W50" for a YYYY-MM-DD day. */
function isoWeek(day) {
  const d = new Date(`${day}T00:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7; // Monday = 0
  d.setUTCDate(d.getUTCDate() - dow + 3); // the week's Thursday decides the year
  const firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((d - firstThursday) / 864e5 - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

/** The 7 finished UTC days before `today`, oldest first. */
function weekDays(today) {
  return Array.from({ length: 7 }, (_, i) => new Date(Date.parse(`${today}T00:00:00Z`) - (7 - i) * 864e5).toISOString().slice(0, 10));
}

module.exports = { buildDigestText, isoWeek, weekDays, graphemes, stateName, STATS_URL, LIMIT };
