const test = require('node:test');
const assert = require('node:assert');
const Fs = require('fs');
const Os = require('os');
const Path = require('path');
const { buildRecord, saveRecord } = require('../records.js');
const { buildCameraIndex, exportCameraIndex, splitState, buildSearchIndex, fileId, MAX_CLIPS } = require('../scripts/export-web-data.js');

const NOW = Date.parse('2026-12-14T18:00:00Z');

const record = (state, cameraId, hoursAgo, extra = {}) => buildRecord({
  uri: `at://did:plc:abc/app.bsky.feed.post/${state}${cameraId}h${hoursAgo}`,
  cid: 'c',
  state,
  camera: { id: cameraId, latitude: 40, longitude: -83 },
  name: `Cam ${cameraId}`,
  text: 'text that is not kept',
  blob: { ref: { $link: 'bafvideo' } },
  now: new Date(NOW - hoursAgo * 36e5),
  ...extra,
});

test('groups clips by state and camera, newest first', () => {
  const rain = { tempF: 50, description: 'Light rain' };
  const index = buildCameraIndex([
    record('ohio', 7, 30),
    record('ohio', 7, 2, { weatherStart: rain, sunEvent: 'sunset', name: 'Renamed' }),
    record('ohio', 8, 5),
    record('texas', 7, 1),
  ]);
  assert.deepEqual(Object.keys(index).sort(), ['ohio', 'texas']);
  assert.deepEqual(Object.keys(index.ohio).sort(), ['7', '8']);
  const camera = index.ohio[7];
  assert.equal(camera.name, 'Renamed');
  assert.equal(camera.lat, 40);
  assert.deepEqual(camera.clips.map(c => c.uri.split('/').pop()), ['ohio7h2', 'ohio7h30']);
  assert.deepEqual(camera.clips[0].weatherStart, rain);
  assert.equal(camera.clips[0].sunEvent, 'sunset');
  assert.equal(camera.clips[1].weatherEnd, null);
  assert.ok(camera.clips[0].playlist.endsWith('/playlist.m3u8'));
  assert.equal('text' in camera.clips[0], false);
});

test('fills in a position from an older clip', () => {
  const noPosition = { camera: { id: 7 } };
  const index = buildCameraIndex([record('ohio', 7, 1, noPosition), record('ohio', 7, 5)]);
  assert.equal(index.ohio[7].lat, 40);
});

test('writes one file per state and only rebuilds when records change', t => {
  const dir = Fs.mkdtempSync(Path.join(Os.tmpdir(), 'cameras-'));
  t.after(() => Fs.rmSync(dir, { recursive: true, force: true }));
  const records = Path.join(dir, 'records');
  const out = Path.join(dir, 'out');

  assert.equal(exportCameraIndex(out, records, NOW), 0);
  assert.equal(Fs.existsSync(out), false);

  saveRecord(record('ohio', 7, 1), records);
  saveRecord(record('ohio', 7, 40), records); // the day before
  saveRecord(record('texas', 3, 2), records);
  assert.equal(exportCameraIndex(out, records, NOW), 2);
  const ohio = JSON.parse(Fs.readFileSync(Path.join(out, 'cameras', 'ohio.json'), 'utf8'));
  assert.equal(ohio.cameras[7].n, 2);
  assert.equal('clips' in ohio.cameras[7], false);
  const camera = JSON.parse(Fs.readFileSync(Path.join(out, 'cameras', 'ohio', '7.json'), 'utf8'));
  assert.equal(camera.clips.length, 2);
  assert.equal(camera.name, 'Cam 7');
  assert.ok(Fs.existsSync(Path.join(out, 'cameras', 'texas', '3.json')));

  // Unchanged, then changed but too soon, then changed and old enough
  assert.equal(exportCameraIndex(out, records, NOW + 3600e3), 0);
  saveRecord(record('ohio', 9, 0), records);
  assert.equal(exportCameraIndex(out, records, NOW + 60e3), 0);
  Fs.utimesSync(Path.join(out, '.cameras-signature'), new Date(NOW - 7200e3), new Date(NOW - 7200e3));
  assert.equal(exportCameraIndex(out, records, NOW), 2);
  assert.ok(JSON.parse(Fs.readFileSync(Path.join(out, 'cameras', 'ohio.json'), 'utf8')).cameras[9]);
  assert.ok(Fs.existsSync(Path.join(out, 'cameras', 'ohio', '9.json')));
});

test('--all-days writes a day file for every day on record', () => {
  const { exportWebData } = require('../scripts/export-web-data.js');
  const dir = Fs.mkdtempSync(Path.join(Os.tmpdir(), 'alldays-'));
  const posts = Path.join(dir, 'posts');
  const out = Path.join(dir, 'out');
  saveRecord(record('ohio', 1, 1), posts);
  saveRecord(record('ohio', 1, 24 * 20), posts);
  exportWebData(out, posts, NOW);
  assert.deepStrictEqual(Fs.readdirSync(Path.join(out, 'days')), ['2026-12-14.json']);
  exportWebData(out, posts, NOW, { allDays: true });
  assert.deepStrictEqual(Fs.readdirSync(Path.join(out, 'days')).sort(), ['2026-11-24.json', '2026-12-14.json']);
});

test('splits a state into an index and capped camera files', () => {
  const records = Array.from({ length: MAX_CLIPS + 5 }, (_, i) => record('ohio', 7, i + 1));
  const split = splitState(buildCameraIndex(records).ohio, 'T');
  assert.deepEqual(split.index.cameras[7], { name: 'Cam 7', lat: 40, lng: -83, n: MAX_CLIPS + 5, last: new Date(NOW - 36e5).toISOString() });
  assert.equal(split.cameras[7].clips.length, MAX_CLIPS);
  assert.equal(split.cameras[7].n, MAX_CLIPS + 5);
  assert.ok(split.cameras[7].clips[0].postedAt > split.cameras[7].clips[1].postedAt);
});

test('file names are safe and distinct', () => {
  assert.equal(fileId('123'), '123');
  assert.equal(fileId('a/b c'), 'a~2fb~20c');
  assert.notEqual(fileId('a/b'), fileId('a_b'));
});

test('search index lists each named camera once', () => {
  const index = buildCameraIndex([record('texas', 3, 1), record('ohio', 7, 1), record('ohio', 7, 2), record('ohio', 8, 1, { name: '' })]);
  const search = buildSearchIndex(index, 'T');
  assert.deepEqual(search.s, ['ohio', 'texas']);
  assert.deepEqual(search.c, [[0, '7', 'Cam 7'], [1, '3', 'Cam 3']]);
});

test('unchanged camera files are not rewritten', t => {
  const dir = Fs.mkdtempSync(Path.join(Os.tmpdir(), 'cameras-'));
  t.after(() => Fs.rmSync(dir, { recursive: true, force: true }));
  const records = Path.join(dir, 'records');
  const out = Path.join(dir, 'out');
  saveRecord(record('ohio', 7, 1), records);
  saveRecord(record('ohio', 8, 1), records);
  exportCameraIndex(out, records, NOW);
  const file7 = Path.join(out, 'cameras', 'ohio', '7.json');
  const before = Fs.readFileSync(file7, 'utf8');
  Fs.utimesSync(file7, new Date(NOW - 9e6), new Date(NOW - 9e6));
  saveRecord(record('ohio', 8, 0), records);
  Fs.utimesSync(Path.join(out, '.cameras-signature'), new Date(NOW - 7200e3), new Date(NOW - 7200e3));
  exportCameraIndex(out, records, NOW + 1000);
  assert.equal(Fs.readFileSync(file7, 'utf8'), before);
  assert.equal(Fs.statSync(file7).mtimeMs, NOW - 9e6);
  assert.equal(JSON.parse(Fs.readFileSync(Path.join(out, 'cameras', 'ohio', '8.json'), 'utf8')).n, 2);
});
