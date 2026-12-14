const test = require('node:test');
const assert = require('node:assert');
const Fs = require('fs');
const Os = require('os');
const Path = require('path');
const { buildRecord, saveRecord, readDay } = require('../records.js');
const { exportWebData } = require('../scripts/export-web-data.js');

const NOW = Date.parse('2026-12-14T18:00:00Z');

const record = (state, hoursAgo, extra = {}) => buildRecord({
  uri: `at://did:plc:abc/app.bsky.feed.post/${state}${hoursAgo}`,
  cid: 'c',
  state,
  camera: { id: 1, latitude: 40, longitude: -83 },
  name: 'I-71',
  text: 'I-71',
  blob: { ref: { $link: 'bafvideo' } },
  now: new Date(NOW - hoursAgo * 36e5),
  ...extra,
});

test('builds links to the post and its video', () => {
  const made = record('ohio', 1);
  assert.equal(made.url, 'https://bsky.app/profile/did:plc:abc/post/ohio1');
  assert.equal(made.playlist, 'https://video.bsky.app/watch/did%3Aplc%3Aabc/bafvideo/playlist.m3u8');
  // The job status gives the video's id as an object that prints as the id
  assert.match(record('ohio', 1, { blob: { ref: { toString: () => 'bafother' } } }).thumb, /\/bafother\/thumbnail\.jpg$/);
  assert.equal(record('texas', 1, { camera: { id: 2, latitude: 0, longitude: 0 } }).lat, null);
});

test('exports recent posts and keeps quiet states', t => {
  const dir = Fs.mkdtempSync(Path.join(Os.tmpdir(), 'records-'));
  t.after(() => Fs.rmSync(dir, { recursive: true, force: true }));
  const records = Path.join(dir, 'records');
  const out = Path.join(dir, 'out');

  assert.equal(exportWebData(out, records, NOW), 0);
  assert.equal(Fs.existsSync(out), false);

  for (let i = 1; i <= 20; i++) saveRecord(record('ohio', i), records);
  saveRecord(record('montana', 50), records);
  Fs.appendFileSync(Path.join(records, '2026-12-14.jsonl'), '{"cut off');

  assert.equal(exportWebData(out, records, NOW), 9);
  const { posts } = JSON.parse(Fs.readFileSync(Path.join(out, 'latest.json'), 'utf8'));
  assert.equal(posts.filter(p => p.state === 'ohio').length, 8);
  assert.equal(posts.at(-1).state, 'montana');
  assert.ok(posts[0].postedAt > posts[1].postedAt);
  assert.equal(readDay('2026-12-14', records).length, 18);
  assert.ok(Fs.existsSync(Path.join(out, 'days', '2026-12-13.json')));
});
