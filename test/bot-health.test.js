const test = require('node:test');
const assert = require('node:assert');
const Fs = require('fs');
const Os = require('os');
const Path = require('path');
const { assessBot, typicalGapMs, staleAfterMs, zeroPostDays } = require('../botHealth.js');
const { buildRecord, saveRecord } = require('../records.js');
const { exportStatus } = require('../scripts/export-status.js');

const NOW = Date.parse('2026-12-14T18:00:00Z');
const MIN = 60000;
// n posts, `gapMin` apart, the newest `agoMin` minutes ago
const posts = (n, gapMin, agoMin) => Array.from({ length: n }, (_, i) => NOW - (agoMin + i * gapMin) * MIN);

test('a half-hourly bot is stale after 75 minutes (2.5 gaps)', () => {
  assert.equal(staleAfterMs(typicalGapMs(posts(10, 30, 5))), 75 * MIN);
  assert.equal(assessBot(posts(10, 30, 50), NOW).status, 'ok');
  assert.equal(assessBot(posts(10, 30, 80), NOW).status, 'late');
  assert.equal(assessBot(posts(10, 30, 160), NOW).status, 'down');
});

test('a slow image bot is judged by its own cadence', () => {
  const slow = posts(8, 240, 200); // a post every 4 hours, last one 3h20m ago
  assert.equal(typicalGapMs(slow), 240 * MIN);
  assert.equal(assessBot(slow, NOW).staleAfterMs, 600 * MIN);
  assert.equal(assessBot(slow, NOW).status, 'ok'); // flat 1h rule would call this stale
  assert.equal(assessBot(posts(8, 240, 700), NOW).status, 'late');
  assert.equal(assessBot(posts(8, 240, 1300), NOW).status, 'down');
});

test('a very frequent bot still gets the 1 hour floor', () => {
  assert.equal(staleAfterMs(10 * MIN), 60 * MIN);
});

test('the median ignores one long outage', () => {
  const t = [...posts(8, 30, 10), NOW - 3000 * MIN];
  assert.equal(typicalGapMs(t), 30 * MIN);
});

test('little or no history', () => {
  assert.equal(assessBot([], NOW).status, 'unknown');
  const few = assessBot([NOW - 90 * MIN, NOW - 200 * MIN], NOW);
  assert.equal(few.typicalGapMs, null);
  assert.equal(few.status, 'ok'); // 3h allowance while we learn
  assert.equal(assessBot([NOW - 4 * 60 * MIN], NOW).status, 'late');
});

test('accepts ISO strings in any order', () => {
  const iso = posts(6, 30, 5).map(ms => new Date(ms).toISOString()).reverse();
  assert.equal(assessBot(iso, NOW).lastPostMs, NOW - 5 * MIN);
});

test('exports status.json from post records', () => {
  const dir = Fs.mkdtempSync(Path.join(Os.tmpdir(), 'status-'));
  const rec = (state, camera, agoMin) => saveRecord(buildRecord({
    uri: `at://did:plc:abc/app.bsky.feed.post/${state}${agoMin}`, cid: 'c', state,
    camera: { id: camera }, name: 'x', text: 'x', blob: { ref: { $link: 'v' } }, now: new Date(NOW - agoMin * MIN),
  }), dir);
  for (let i = 0; i < 8; i++) rec('ohio', i % 2, 10 + i * 30);
  for (let i = 0; i < 8; i++) rec('utah', 1, 600 + i * 30);
  const { states, summary } = exportStatus(Path.join(dir, 'out'), dir, NOW, ['ohio', 'utah', 'texas']);
  const by = Object.fromEntries(states.map(s => [s.state, s]));
  assert.equal(by.ohio.status, 'ok');
  assert.equal(by.ohio.cameras, 2);
  assert.equal(by.ohio.clips24h, 8);
  assert.equal(by.ohio.typicalGapMin, 30);
  assert.equal(by.utah.status, 'down');
  assert.equal(by.texas.status, 'unknown');
  assert.deepEqual(summary, { total: 3, ok: 1, late: 0, down: 1, unknown: 1 });
  assert.ok(Fs.existsSync(Path.join(dir, 'out', 'status.json')));
  assert.ok(!JSON.stringify(states).includes('did:plc'));
});

test('zeroPostDays counts complete UTC days with no posts and ignores today', () => {
  const day = n => NOW - n * 864e5;
  assert.deepEqual(zeroPostDays([NOW - MIN, day(1), day(2), day(3)], NOW, 4), ['2026-12-10']);
  assert.equal(zeroPostDays([day(1), day(5), day(6)], NOW).length, 14 - 3);
  assert.equal(zeroPostDays(Array.from({ length: 14 }, (_, i) => day(i + 1)), NOW).length, 0);
});

test('status warns when a state had several zero-post days', () => {
  const dir = Fs.mkdtempSync(Path.join(Os.tmpdir(), 'status-'));
  const rec = (state, agoMin) => saveRecord(buildRecord({
    uri: `at://did:plc:abc/app.bsky.feed.post/${state}${agoMin}`, cid: 'c', state,
    camera: { id: 1 }, name: 'x', text: 'x', blob: { ref: { $link: 'v' } }, now: new Date(NOW - agoMin * MIN),
  }), dir);
  for (let d = 0; d <= 14; d++) rec('ohio', d * 1440 + 10);
  for (let d = 0; d <= 3; d++) rec('utah', d * 1440 + 10);
  const { states } = exportStatus(Path.join(dir, 'out'), dir, NOW, ['ohio', 'utah', 'texas'], Path.join(dir, 'none.json'));
  const by = Object.fromEntries(states.map(s => [s.state, s]));
  assert.equal(by.ohio.zeroPostDays, 0);
  assert.equal(by.ohio.warning, null);
  assert.ok(by.utah.zeroPostDays >= 10);
  assert.match(by.utah.warning, /days with no posts/);
  assert.equal(by.texas.warning, null); // never posted: already "unknown"
});
