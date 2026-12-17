// Aggregates post records into the numbers on the website's stats page.
// Work is split so the 5-minute export stays cheap: finished days are folded into
// a cumulative "partial" once (cached by the export script), and each run only
// reads today's records and merges them in.
//
// A partial is plain JSON:
//   { clips, byState: {state: n}, byHour: [24], weather: {sky: n},
//     cameras: {"state|id": {n, name, state, id}}, byDay: {day: {state: n}},
//     special: {sunrise, sunset, storm, faa, roadtrip} }

const HEATMAP_DAYS = 90;
const TOP_CAMERAS = 15;

// Hours are local to the state the camera is in
const TIMEZONES = {
  alabama: 'America/Chicago', alaska: 'America/Anchorage', arizona: 'America/Phoenix', arkansas: 'America/Chicago',
  california: 'America/Los_Angeles', colorado: 'America/Denver', connecticut: 'America/New_York', delaware: 'America/New_York',
  florida: 'America/New_York', georgia: 'America/New_York', hawaii: 'Pacific/Honolulu', idaho: 'America/Denver',
  illinois: 'America/Chicago', indiana: 'America/Indiana/Indianapolis', iowa: 'America/Chicago', kansas: 'America/Chicago',
  kentucky: 'America/New_York', louisiana: 'America/Chicago', maine: 'America/New_York', maryland: 'America/New_York',
  massachusetts: 'America/New_York', michigan: 'America/Detroit', minnesota: 'America/Chicago', mississippi: 'America/Chicago',
  missouri: 'America/Chicago', montana: 'America/Denver', nebraska: 'America/Chicago', nevada: 'America/Los_Angeles',
  newhampshire: 'America/New_York', newjersey: 'America/New_York', newmexico: 'America/Denver', newyork: 'America/New_York',
  northcarolina: 'America/New_York', northdakota: 'America/Chicago', ohio: 'America/New_York', oklahoma: 'America/Chicago',
  oregon: 'America/Los_Angeles', pennsylvania: 'America/New_York', rhodeisland: 'America/New_York', southcarolina: 'America/New_York',
  southdakota: 'America/Chicago', tennessee: 'America/Chicago', texas: 'America/Chicago', utah: 'America/Denver',
  vermont: 'America/New_York', virginia: 'America/New_York', washington: 'America/Los_Angeles', westvirginia: 'America/New_York',
  wisconsin: 'America/Chicago', wyoming: 'America/Denver',
};
const DEFAULT_TZ = 'America/New_York';

const SKY_ORDER = ['Clear', 'Cloudy', 'Fog', 'Rain', 'Snow', 'Storm'];
const SKY_BY_DESCRIPTION = {
  'clear': 'Clear', 'mostly clear': 'Clear',
  'partly cloudy': 'Cloudy', 'overcast': 'Cloudy',
  'foggy': 'Fog',
  'drizzle': 'Rain', 'rain': 'Rain', 'rain showers': 'Rain',
  'snow': 'Snow', 'snow showers': 'Snow',
  'thunderstorm': 'Storm', 'severe thunderstorm': 'Storm',
};
// The tags storm-watch adds to its posts
const STORM_TAGS = new Set(['blizzard', 'hurricane', 'icestorm', 'snowsquall', 'duststorm', 'lakeeffectsnow', 'winterstorm',
  'tropicalstorm', 'flashflood', 'fog', 'tornado', 'severethunderstorm']);

const formatters = new Map();
function localHour(iso, state) {
  const zone = TIMEZONES[state] || DEFAULT_TZ;
  if (!formatters.has(zone)) formatters.set(zone, new Intl.DateTimeFormat('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: zone }));
  const hour = Number(formatters.get(zone).format(new Date(iso)));
  return Number.isInteger(hour) ? hour % 24 : null;
}

const emptyPartial = () => ({
  clips: 0, byState: {}, byHour: Array(24).fill(0), weather: {}, cameras: {}, byDay: {},
  special: { sunrise: 0, sunset: 0, storm: 0, faa: 0, roadtrip: 0 },
});

const bump = (map, key, by = 1) => { map[key] = (map[key] || 0) + by; };

function isStorm(record) {
  const hashtags = (record.text || '').match(/#[A-Za-z0-9]+/g) || [];
  return [...(record.tags || []), ...hashtags].some(tag => STORM_TAGS.has(String(tag).replace(/^#/, '').toLowerCase()));
}

/** Folds records (any days) into a partial; mutates and returns `into`. */
function addRecords(records, into = emptyPartial()) {
  for (const record of records) {
    if (!record?.postedAt || !record.state) continue;
    const { state } = record;
    into.clips++;
    bump(into.byState, state);
    bump(into.byDay[record.postedAt.slice(0, 10)] ||= {}, state);

    const hour = localHour(record.startTime || record.postedAt, state);
    if (hour !== null) into.byHour[hour]++;

    const sky = SKY_BY_DESCRIPTION[String(record.weatherStart?.description || '').toLowerCase()];
    if (sky) bump(into.weather, sky);

    // Old records have no cameraId (see scripts/backfill-camera-ids.js): they are clips, not a camera
    if (record.cameraId !== null && record.cameraId !== undefined) {
      const key = `${state}|${record.cameraId}`;
      const camera = into.cameras[key] ||= { n: 0, state, id: String(record.cameraId), name: record.name || '' };
      camera.n++;
      if (record.name) camera.name = record.name;
    }

    if (record.sunEvent === 'sunrise') into.special.sunrise++;
    if (record.sunEvent === 'sunset') into.special.sunset++;
    if (isStorm(record)) into.special.storm++;
    if (/\bFAA\b/.test(record.text || '')) into.special.faa++;
    if (state === 'roadtrip' || /^roadtrip$/i.test((record.tags || []).join(' ')) || /\bRoadTrip\b/.test(record.text || '')) into.special.roadtrip++;
  }
  return into;
}

/** Adds partial `b` into `a` (a is mutated and returned). */
function mergePartials(a, b) {
  a.clips += b.clips;
  for (const [k, n] of Object.entries(b.byState)) bump(a.byState, k, n);
  b.byHour.forEach((n, i) => { a.byHour[i] += n; });
  for (const [k, n] of Object.entries(b.weather)) bump(a.weather, k, n);
  for (const [k, c] of Object.entries(b.cameras)) {
    if (a.cameras[k]) { a.cameras[k].n += c.n; a.cameras[k].name = c.name || a.cameras[k].name; } else a.cameras[k] = { ...c };
  }
  for (const [day, counts] of Object.entries(b.byDay)) for (const [s, n] of Object.entries(counts)) bump(a.byDay[day] ||= {}, s, n);
  for (const k of Object.keys(a.special)) a.special[k] += b.special[k] || 0;
  return a;
}

const dayBefore = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) - n * 864e5).toISOString().slice(0, 10);

/** The compact stats.json from a partial covering everything up to `today` (YYYY-MM-DD). */
function finalize(partial, now = Date.now()) {
  const today = new Date(now).toISOString().slice(0, 10);
  const days = Array.from({ length: HEATMAP_DAYS }, (_, i) => dayBefore(today, HEATMAP_DAYS - 1 - i));
  const byState = Object.entries(partial.byState).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const heatStates = byState.map(([state]) => state);
  return {
    generatedAt: new Date(now).toISOString(),
    totals: {
      clips: partial.clips,
      states: heatStates.filter(s => s !== 'roadtrip').length,
      cameras: Object.keys(partial.cameras).length,
      days: Object.keys(partial.byDay).length,
      firstDay: Object.keys(partial.byDay).sort()[0] || null,
    },
    byState,
    byHour: partial.byHour,
    weather: SKY_ORDER.map(sky => [sky, partial.weather[sky] || 0]),
    topCameras: Object.values(partial.cameras)
      .sort((a, b) => b.n - a.n || a.name.localeCompare(b.name))
      .slice(0, TOP_CAMERAS)
      .map(({ state, id, name, n }) => ({ state, id, name, n })),
    heatmap: {
      days,
      states: heatStates,
      counts: heatStates.map(state => days.map(day => partial.byDay[day]?.[state] || 0)),
    },
    special: partial.special,
  };
}

/** One-shot: stats for a list of records, ending at `now`. */
function buildStats(records, now = Date.now()) {
  return finalize(addRecords(records), now);
}

module.exports = { buildStats, addRecords, mergePartials, finalize, emptyPartial, localHour, HEATMAP_DAYS, SKY_BY_DESCRIPTION };
