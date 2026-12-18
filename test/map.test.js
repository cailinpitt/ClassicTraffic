const test = require('node:test');
const assert = require('node:assert');
const Fs = require('fs');
const Os = require('os');
const Path = require('path');
const { exportMap, addRecords, buildMap, parseClip } = require('../scripts/export-map.js');

const NOW = Date.parse('2026-12-14T18:00:00Z');
const rec = (state, id, postedAt, extra = {}) => ({
  uri: `at://did:plc:x/app.bsky.feed.post/${id}`, url: `https://bsky.app/profile/did:plc:x/post/k${id}${postedAt.slice(8, 13)}`,
  thumb: `https://video.bsky.app/watch/did%3Aplc%3Ax/vid${id}/thumbnail.jpg`,
  state, cameraId: String(id), name: `Cam ${id}`, lat: 40 + id / 10, lng: -83.12345, postedAt, weatherStart: null, ...extra,
});
const RECORDS = [
  rec('ohio', 1, '2026-12-14T15:00:00Z', { weatherStart: { description: 'Rain' } }),  // 24h
  rec('ohio', 1, '2026-12-13T20:00:00Z'),                                              // within 24h (22h ago)
  rec('ohio', 1, '2026-12-13T10:00:00Z'),                                              // 7d only
  rec('ohio', 2, '2026-12-01T10:00:00Z'),                                              // older: heat only
  rec('texas', 3, '2026-12-14T02:00:00Z', { lat: null, lng: null, name: 'Fallback St' }), // no coords, none in fallback
  rec('ohio', 4, '2026-12-12T02:00:00Z', { cameraId: null }),                          // id-less but located
  { state: 'ohio' },
];

test('parses the clip pieces out of a record', () => {
  assert.deepEqual(parseClip(RECORDS[0]), { did: 'did:plc:x', video: 'vid1', rkey: RECORDS[0].url.split('/').pop() });
  assert.equal(parseClip({ thumb: 'nope', url: 'u' }), null);
});

test('windows, sky, and the active/heat split', () => {
  const out = buildMap({}, addRecords(RECORDS, {}, {}), RECORDS, NOW);
  assert.deepEqual(out.s, ['ohio']);
  const cam1 = out.a.find(c => c[1] === '1');
  assert.deepEqual(cam1.slice(0, 9), [0, '1', 'Cam 1', 40.1, -83.1235, 2, 3, 3, Math.floor(Date.parse('2026-12-14T15:00:00Z') / 60000)]);
  assert.equal(cam1[9], 3); // Rain
  assert.equal(out.a.length, 2); // cameras 1 and 4 (id-less) seen this week
  assert.deepEqual(out.h, [Math.round(40.2 * 100), -8312, 1]); // camera 2 only
  assert.equal(out.a[0][1], '1'); // newest first
});

test('base plus recent days equals everything at once', () => {
  const dir = Fs.mkdtempSync(Path.join(Os.tmpdir(), 'map-'));
  const records = Path.join(dir, 'posts');
  Fs.mkdirSync(records);
  const byDay = {};
  for (const r of RECORDS.filter(r => r.postedAt)) (byDay[r.postedAt.slice(0, 10)] ||= []).push(r);
  for (const [day, rs] of Object.entries(byDay)) Fs.writeFileSync(Path.join(records, `${day}.jsonl`), rs.map(r => JSON.stringify(r)).join('\n') + '\n');
  const out = Path.join(dir, 'out');
  assert.equal(exportMap(out, records, NOW), true);
  const first = JSON.parse(Fs.readFileSync(Path.join(out, 'map.json'), 'utf8'));
  const whole = buildMap({}, addRecords(RECORDS, {}, {}), RECORDS, NOW);
  assert.deepEqual({ ...first, t: 0 }, { ...whole, t: 0 });
  assert.ok(Fs.existsSync(Path.join(out, 'map-base.json')));
  assert.equal(exportMap(out, records, NOW + 60000), false); // nothing changed
  assert.equal(exportMap(out, Path.join(dir, 'missing'), NOW), false);
  Fs.rmSync(dir, { recursive: true });
});

test('map.js projects cities and the topology into the canvas', () => {
  const { project, statesOf, W, H } = require('../web/public/map.js');
  const topology = JSON.parse(Fs.readFileSync(Path.join(__dirname, '..', 'web', 'public', 'states-10m.json'), 'utf8'));
  const inside = ([x, y]) => x >= -5 && x <= W + 5 && y >= -5 && y <= H + 5;
  const columbus = project(-83, 39.96), la = project(-118.24, 34.05), nyc = project(-74, 40.71);
  assert.ok(la[0] < columbus[0] && columbus[0] < nyc[0]);
  assert.ok(inside(columbus) && inside(la) && inside(nyc));
  for (const p of [project(-149.9, 61.2), project(-157.86, 21.3)]) assert.ok(inside(p) && p[1] > columbus[1], 'insets sit below the lower 48 center');
  const states = statesOf(topology);
  assert.equal(states.length, 50);
  const stray = states.filter(s => s.rings.some(r => r.some(([lon, lat]) => !inside(project(lon, lat))))).map(s => s.name);
  assert.deepEqual(stray, []);
});
