const test = require('node:test');
const assert = require('node:assert');
const Fs = require('fs');
const Os = require('os');
const Path = require('path');
const { addStateRecords, mergeStates, finalizeState } = require('../stateStats.js');
const { exportStateStats } = require('../scripts/export-state-stats.js');

const NOW = Date.parse('2026-12-14T18:00:00Z');
const rec = (state, id, postedAt, extra = {}) => ({
  uri: `at://x/${state}/${id}/${postedAt}`, url: `https://bsky.app/${postedAt}`, thumb: 't.jpg', playlist: 'p.m3u8',
  state, cameraId: String(id), name: `Cam ${id}`, text: 'x', postedAt, startTime: postedAt, sunEvent: null, tags: [], weatherStart: null, ...extra,
});
const RECORDS = [
  rec('ohio', 1, '2026-12-14T15:00:00Z', { weatherStart: { description: 'Clear' } }), // 10 AM ET
  rec('ohio', 1, '2026-12-13T15:30:00Z', { sunEvent: 'sunset' }),
  rec('ohio', 2, '2026-12-13T16:00:00Z'),
  rec('texas', 3, '2026-12-13T02:00:00Z'),
  rec('ohio', 9, '2026-12-13T02:00:00Z', { cameraId: null }),   // no camera id: skipped
  { state: 'ohio' },                           // malformed: skipped
];

test('aggregates one state at a time', () => {
  const states = addStateRecords(RECORDS);
  assert.deepEqual(Object.keys(states).sort(), ['ohio', 'texas']);
  const ohio = finalizeState('ohio', states.ohio, NOW);
  assert.deepEqual(ohio.totals, { clips: 3, cameras: 2, days: 2, firstDay: '2026-12-13' });
  assert.equal(ohio.daily.days.length, 90);
  assert.deepEqual(ohio.daily.counts.slice(-2), [2, 1]);
  assert.equal(ohio.byHour[10], 2);
  assert.equal(ohio.weather[0][1], 1);
  assert.equal(ohio.special.sunset, 1);
  assert.deepEqual(ohio.topCameras[0], { id: '1', name: 'Cam 1', n: 2 });
  assert.equal(ohio.latest[0].postedAt, '2026-12-14T15:00:00Z');
  assert.equal(finalizeState('texas', states.texas, NOW).totals.clips, 1);
});

test('base plus today equals everything at once, latest capped at 12', () => {
  const many = Array.from({ length: 20 }, (_, i) => rec('ohio', 1, `2026-12-${String(1 + i).padStart(2, '0')}T12:00:00Z`));
  const whole = addStateRecords(many);
  const merged = mergeStates(addStateRecords(many.slice(0, 15)), addStateRecords(many.slice(15)));
  assert.deepEqual(finalizeState('ohio', merged.ohio, NOW), finalizeState('ohio', whole.ohio, NOW));
  assert.equal(merged.ohio.latest.length, 12);
});

test('exporter writes states/<state>.json, caches the base and skips unchanged files', () => {
  const dir = Fs.mkdtempSync(Path.join(Os.tmpdir(), 'state-stats-'));
  const posts = Path.join(dir, 'posts');
  Fs.mkdirSync(posts);
  const byDay = {};
  for (const r of RECORDS) if (r.postedAt) (byDay[r.postedAt.slice(0, 10)] ||= []).push(r);
  for (const [day, list] of Object.entries(byDay)) Fs.writeFileSync(Path.join(posts, `${day}.jsonl`), list.map(r => JSON.stringify(r)).join('\n') + '\n');
  const out = Path.join(dir, 'out');
  assert.equal(exportStateStats(out, posts, NOW), 2);
  const ohio = JSON.parse(Fs.readFileSync(Path.join(out, 'states', 'ohio.json'), 'utf8'));
  assert.equal(ohio.totals.clips, 3);
  assert.equal(JSON.parse(Fs.readFileSync(Path.join(out, 'states-base.json'), 'utf8')).through, '2026-12-13');
  assert.equal(exportStateStats(out, posts, NOW + 60000), 0);
});
