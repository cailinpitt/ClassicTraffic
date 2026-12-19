// Pure logic for storm tracks: group storm posts into storms and write the post.
// Storm posts carry the warning's tag (scripts/storm-watch.js); one storm crosses
// several forecast offices, so posts are grouped by kind, time and distance instead.

const { STATE_NAMES } = require('../postText.js');

const HOUR_MS = 36e5;
const FAMILIES = {
  Blizzard: 'winter', IceStorm: 'winter', SnowSquall: 'winter', LakeEffectSnow: 'winter', WinterStorm: 'winter',
  Hurricane: 'tropical', TropicalStorm: 'tropical',
  FlashFlood: 'flood',
  DustStorm: 'dust',
};
const EMOJI = { winter: '❄️', tropical: '🌀', flood: '🌊', dust: '💨' };
const LINK_HOURS = 30;
const LINK_MILES = 800;
const QUIET_HOURS = 18;
const MAX_AGE_DAYS = 7;
const MIN_CLIPS = 3;
const MIN_STATES = 2;
const MAX_CLIPS = 12;

const stormTag = r => (r.tags || []).find(t => FAMILIES[t]);

function miles(a, b) {
  if (a.lat == null || b.lat == null) return 0;
  const rad = Math.PI / 180;
  const h = Math.sin((b.lat - a.lat) * rad / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((b.lng - a.lng) * rad / 2) ** 2;
  return 3959 * 2 * Math.asin(Math.sqrt(h));
}

/** Storms, each {family, key, clips: [records oldest first]}. */
function groupStorms(records) {
  const storm = records.filter(r => stormTag(r) && r.playlist && STATE_NAMES[r.state])
    .sort((a, b) => a.postedAt.localeCompare(b.postedAt));
  const groups = [];
  for (const r of storm) {
    const family = FAMILIES[stormTag(r)];
    const t = Date.parse(r.postedAt);
    const group = groups.find(g => g.family === family && g.clips.some(c =>
      t - Date.parse(c.postedAt) <= LINK_HOURS * HOUR_MS && miles(c, r) <= LINK_MILES));
    if (group) group.clips.push(r);
    else groups.push({ family, key: `${family}:${r.uri}`, clips: [r] });
  }
  return groups;
}

/** Storms that have ended, crossed states and haven't been posted, biggest first. */
function readyStorms(records, now, posted = new Set()) {
  return groupStorms(records).filter(g => {
    const last = Date.parse(g.clips[g.clips.length - 1].postedAt);
    return !posted.has(g.key)
      && g.clips.length >= MIN_CLIPS
      && new Set(g.clips.map(c => c.state)).size >= MIN_STATES
      && now - last >= QUIET_HOURS * HOUR_MS
      && now - last <= MAX_AGE_DAYS * 24 * HOUR_MS;
  }).sort((a, b) => b.clips.length - a.clips.length);
}

/** At most MAX_CLIPS, spread over the storm, in time order. */
function pickClips(clips, max = MAX_CLIPS) {
  if (clips.length <= max) return clips;
  return Array.from({ length: max }, (_, i) => clips[Math.round(i * (clips.length - 1) / (max - 1))]);
}

const graphemes = s => [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(s)].length;

function listStates(names) {
  return names.length <= 2 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** {text, alt, captions} for a storm's clips (in time order). zones: {state: {timezone, tzAbbrev}}. */
function buildStorm(storm, clips, zones) {
  const zoneOf = s => zones[s] || { timezone: 'America/New_York', tzAbbrev: 'ET' };
  const when = c => new Date(c.startTime || c.postedAt);
  const tags = clips.map(stormTag);
  const tag = tags.sort((a, b) => tags.filter(t => t === b).length - tags.filter(t => t === a).length)[0];
  const day = c => when(c).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: zoneOf(c.state).timezone });
  const first = day(clips[0]);
  const last = day(clips[clips.length - 1]);
  const states = [...new Set(clips.map(c => STATE_NAMES[c.state]))];
  const span = first === last ? first : first.split(' ')[0] === last.split(' ')[0] ? `${first}–${last.split(' ')[1]}` : `${first}–${last}`;
  const head = `${EMOJI[storm.family]} Following the #${tag}, ${span}: ${clips.length} clips from ${listStates(states)}, in order`;
  const stamp = c => {
    const z = zoneOf(c.state);
    return `${when(c).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone: z.timezone })} ${z.tzAbbrev}`.trim();
  };
  const line = (c, i) => `${i + 1}. ${STATE_NAMES[c.state]}, ${c.name} · ${stamp(c)}`;
  let text = [head, clips.map(line).join('\n')].join('\n\n');
  if (graphemes(text) > 300) text = head;
  const captions = clips.map(c => `${STATE_NAMES[c.state]}  ${stamp(c)}`);
  const alt = `Traffic camera clips of the ${tag.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()} in the order they were recorded: ${clips.map(c => `${c.name}, ${STATE_NAMES[c.state]}`).join('; ')}.`;
  return { text, alt, captions };
}

module.exports = { FAMILIES, groupStorms, readyStorms, pickClips, buildStorm, stormTag, miles, graphemes, MIN_CLIPS };
