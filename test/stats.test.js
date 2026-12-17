const test = require('node:test');
const assert = require('node:assert');
const Fs = require('fs');
const Os = require('os');
const Path = require('path');
const { buildStats, addRecords, mergePartials, emptyPartial, finalize, localHour } = require('../buildStats.js');
const { exportStats } = require('../scripts/export-web-data.js');

const NOW = Date.parse('2026-12-14T18:00:00Z');
const rec = (state, id, postedAt, extra = {}) => ({
  state, cameraId: String(id), name: `Cam ${id}`, text: 'x', postedAt, startTime: postedAt,
  sunEvent: null, tags: [], weatherStart: null, ...extra,
});

const RECORDS = [
  rec('ohio', 1, '2026-12-14T15:00:00Z', { weatherStart: { tempF: 30, description: 'Overcast' } }), // 10 AM ET
  rec('ohio', 1, '2026-12-14T15:30:00Z', { weatherStart: { tempF: 30, description: 'Clear' } }),
  rec('texas', 2, '2026-12-13T02:00:00Z', { sunEvent: 'sunset' }),                                    // 8 PM CT the day before
  rec('montana', 3, '2026-12-13T12:00:00Z', { tags: ['WinterStorm'], text: 'snow #WinterStorm' }),
  rec('utah', 4, '2026-12-12T12:00:00Z', { text: 'View\n📷 FAA WeatherCams' }),
  rec('ohio', 5, '2026-12-12T09:00:00Z', { sunEvent: 'sunrise', weatherStart: { description: 'Thunderstorm' } }),
  { state: 'ohio' }, // malformed rows are ignored
];

test('totals, states, cameras and days', () => {
  const stats = buildStats(RECORDS, NOW);
  assert.deepEqual(stats.totals, { clips: 6, states: 4, cameras: 5, days: 3, firstDay: '2026-12-12' });
  assert.deepEqual(stats.byState[0], ['ohio', 3]);
  assert.equal(stats.topCameras[0].n, 2);
  assert.equal(stats.topCameras[0].name, 'Cam 1');
});

test('hours are local to the state', () => {
  assert.equal(localHour('2026-12-14T15:00:00Z', 'ohio'), 10);
  assert.equal(localHour('2026-12-14T15:00:00Z', 'california'), 7);
  const stats = buildStats(RECORDS, NOW);
  assert.equal(stats.byHour.length, 24);
  assert.equal(stats.byHour[10], 2);
  assert.equal(stats.byHour[20], 1);
  assert.equal(stats.byHour.reduce((a, b) => a + b), 6);
});

test('weather mix groups descriptions into sky conditions', () => {
  const weather = Object.fromEntries(buildStats(RECORDS, NOW).weather);
  assert.deepEqual(weather, { Clear: 1, Cloudy: 1, Fog: 0, Rain: 0, Snow: 0, Storm: 1 });
});

test('special posts', () => {
  assert.deepEqual(buildStats(RECORDS, NOW).special, { sunrise: 1, sunset: 1, storm: 1, faa: 1, roadtrip: 0 });
});

test('heatmap covers 90 days ending today, one row per state', () => {
  const { heatmap } = buildStats(RECORDS, NOW);
  assert.equal(heatmap.days.length, 90);
  assert.equal(heatmap.days.at(-1), '2026-12-14');
  const row = heatmap.counts[heatmap.states.indexOf('ohio')];
  assert.equal(row.at(-1), 2);
  assert.equal(row.at(-3), 1);
  assert.equal(row.length, 90);
});

test('merging partials equals aggregating everything at once', () => {
  const merged = mergePartials(addRecords(RECORDS.slice(0, 3)), addRecords(RECORDS.slice(3)));
  assert.deepEqual(finalize(merged, NOW), buildStats(RECORDS, NOW));
});

test('empty input yields zeros, not errors', () => {
  const stats = buildStats([], NOW);
  assert.equal(stats.totals.clips, 0);
  assert.equal(stats.totals.firstDay, null);
  assert.deepEqual(stats.byState, []);
});

test('exportStats folds finished days once and matches a full build', t => {
  const dir = Fs.mkdtempSync(Path.join(Os.tmpdir(), 'stats-'));
  t.after(() => Fs.rmSync(dir, { recursive: true, force: true }));
  const records = Path.join(dir, 'records');
  Fs.mkdirSync(records);
  for (const r of RECORDS.filter(r => r.postedAt)) {
    Fs.appendFileSync(Path.join(records, `${r.postedAt.slice(0, 10)}.jsonl`), `${JSON.stringify(r)}\n`);
  }
  const out = Path.join(dir, 'out');
  Fs.mkdirSync(out);
  exportStats(out, records, NOW);
  const first = JSON.parse(Fs.readFileSync(Path.join(out, 'stats.json'), 'utf8'));
  assert.equal(first.totals.clips, 6);
  // Past days now come from the cache: deleting their files changes nothing
  for (const f of Fs.readdirSync(records)) if (!f.startsWith('2026-12-14')) Fs.rmSync(Path.join(records, f));
  exportStats(out, records, NOW);
  assert.deepEqual(JSON.parse(Fs.readFileSync(Path.join(out, 'stats.json'), 'utf8')), first);
  assert.deepEqual(first, buildStats(RECORDS, NOW));
});

test('records without a cameraId count as clips but not as cameras', () => {
  const partial = addRecords([
    rec('ohio', 1, '2026-12-14T15:00:00Z'),
    rec('ohio', null, '2026-12-14T15:10:00Z', { cameraId: null }),
    rec('ohio', null, '2026-12-14T15:20:00Z', { cameraId: undefined }),
  ]);
  assert.strictEqual(partial.clips, 3);
  assert.strictEqual(partial.byState.ohio, 3);
  assert.deepStrictEqual(Object.keys(partial.cameras), ['ohio|1']);
});
