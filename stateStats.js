// Per-state aggregates for web/public/state.html, published as states/<state>.json.
// Same split as the stats page: finished days are folded once into a cached base
// (stats are kept per state), and each run only reads today's records on top.
const { addRecords, mergePartials, emptyPartial, HEATMAP_DAYS } = require('./buildStats.js');

const TOP_CAMERAS = 10;
const LATEST_CLIPS = 12;
const SKY_ORDER = ['Clear', 'Cloudy', 'Fog', 'Rain', 'Snow', 'Storm'];

const dayBefore = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) - n * 864e5).toISOString().slice(0, 10);

/** Records that can be counted: a state (not the road trip) and a camera id. */
const usable = r => r && r.postedAt && r.state && r.state !== 'roadtrip' && r.cameraId !== undefined && r.cameraId !== null;

function emptyState() {
  return { partial: emptyPartial(), latest: [] };
}

/** The few fields the page's clip grid needs */
const clipOf = r => ({ uri: r.uri, url: r.url, thumb: r.thumb, name: r.name, cameraId: String(r.cameraId), postedAt: r.postedAt });

const newestFirst = (a, b) => b.postedAt.localeCompare(a.postedAt);

/** Folds records into `states` ({state: {partial, latest}}); mutates and returns it. */
function addStateRecords(records, states = {}) {
  const byState = {};
  for (const r of records) if (usable(r)) (byState[r.state] ||= []).push(r);
  for (const [state, list] of Object.entries(byState)) {
    const entry = (states[state] ||= emptyState());
    addRecords(list, entry.partial);
    entry.latest = [...entry.latest, ...list.filter(r => r.uri).map(clipOf)].sort(newestFirst).slice(0, LATEST_CLIPS);
  }
  return states;
}

/** states + today's states, without touching either */
function mergeStates(base, today) {
  const out = JSON.parse(JSON.stringify(base));
  for (const [state, entry] of Object.entries(today)) {
    const into = out[state] ||= emptyState();
    mergePartials(into.partial, entry.partial);
    into.latest = [...into.latest, ...entry.latest].sort(newestFirst).slice(0, LATEST_CLIPS);
  }
  return out;
}

/** The compact states/<state>.json for one state's entry. */
function finalizeState(state, { partial, latest }, now = Date.now()) {
  const today = new Date(now).toISOString().slice(0, 10);
  const days = Array.from({ length: HEATMAP_DAYS }, (_, i) => dayBefore(today, HEATMAP_DAYS - 1 - i));
  const activeDays = Object.keys(partial.byDay).sort();
  return {
    generatedAt: new Date(now).toISOString(),
    state,
    totals: { clips: partial.clips, cameras: Object.keys(partial.cameras).length, days: activeDays.length, firstDay: activeDays[0] || null },
    daily: { days, counts: days.map(day => partial.byDay[day]?.[state] || 0) },
    byHour: partial.byHour,
    weather: SKY_ORDER.map(sky => [sky, partial.weather[sky] || 0]),
    topCameras: Object.values(partial.cameras)
      .sort((a, b) => b.n - a.n || a.name.localeCompare(b.name))
      .slice(0, TOP_CAMERAS)
      .map(({ id, name, n }) => ({ id, name, n })),
    special: partial.special,
    latest,
  };
}

module.exports = { addStateRecords, mergeStates, finalizeState, usable, LATEST_CLIPS };
