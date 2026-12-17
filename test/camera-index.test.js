const test = require('node:test');
const assert = require('node:assert');
const Fs = require('fs');
const Os = require('os');
const Path = require('path');
const { buildRecord, saveRecord } = require('../records.js');
const { buildCameraIndex, exportCameraIndex } = require('../scripts/export-web-data.js');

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
  assert.equal(ohio.cameras[7].clips.length, 2);

  // Unchanged, then changed but too soon, then changed and old enough
  assert.equal(exportCameraIndex(out, records, NOW + 3600e3), 0);
  saveRecord(record('ohio', 9, 0), records);
  assert.equal(exportCameraIndex(out, records, NOW + 60e3), 0);
  Fs.utimesSync(Path.join(out, '.cameras-signature'), new Date(NOW - 7200e3), new Date(NOW - 7200e3));
  assert.equal(exportCameraIndex(out, records, NOW), 2);
  assert.ok(JSON.parse(Fs.readFileSync(Path.join(out, 'cameras', 'ohio.json'), 'utf8')).cameras[9]);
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
