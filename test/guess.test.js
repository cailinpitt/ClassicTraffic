const test = require('node:test');
const assert = require('node:assert');
const G = require('../web/public/guess-logic.js');

const noonUtc = '2026-12-19T18:00:00Z';
const rec = (state, i, lat, lng, extra = {}) => ({
  uri: `at://did:plc:x/app.bsky.feed.post/${state}${i}`, state, lat, lng, cameraId: String(i),
  playlist: 'p', startTime: noonUtc, endTime: noonUtc, postedAt: noonUtc, ...extra,
});

const pool = [
  ...['ohio', 'iowa', 'texas', 'utah', 'maine', 'georgia', 'kansas'].flatMap((s, k) => [rec(s, k * 2, 40, -90 + k), rec(s, k * 2 + 1, 40, -90 + k)]),
  rec('roadtrip', 99, 40, -90),
  rec('iowa', 102, 40, -90, { name: 'I-80 through Iowa 🛣️' }),
  rec('ohio', 100, 40, -83, { cameraId: 'faa-1-2' }),
  rec('ohio', 101, 40, -83, { startTime: '2026-12-19T04:00:00Z', endTime: '2026-12-19T04:00:00Z' }),
];

test('the same five clips for everyone on a day, five different states, daylight only', () => {
  const a = G.choosePuzzle(pool, '2026-12-20');
  const b = G.choosePuzzle([...pool].reverse(), '2026-12-20');
  assert.strictEqual(a.length, 5);
  assert.deepStrictEqual(a.map(r => r.uri), b.map(r => r.uri));
  assert.strictEqual(new Set(a.map(r => r.state)).size, 5);
  assert.ok(a.every(r => r.state !== 'roadtrip' && !r.cameraId.startsWith('faa-') && r.cameraId !== '101' && r.cameraId !== '102'));
  assert.notDeepStrictEqual(G.choosePuzzle(pool, '2026-12-21').map(r => r.uri), a.map(r => r.uri));
});

test('scoring: right state is at least 800 and green; far away is red', () => {
  const clip = { lat: 39.96, lng: -82.99, state: 'ohio' };
  assert.deepStrictEqual(G.score({ lat: 39.96, lng: -82.99, state: 'ohio' }, clip), { miles: 0, points: 1000, mark: '🟩' });
  assert.strictEqual(G.score({ lat: 41.5, lng: -81.7, state: 'ohio' }, clip).points >= 800, true);
  const near = G.score({ lat: 39.77, lng: -86.16, state: 'indiana' }, clip);
  assert.strictEqual(near.mark, '🟨');
  const far = G.score({ lat: 34.05, lng: -118.24, state: 'california' }, clip);
  assert.strictEqual(far.mark, '🟥');
  assert.ok(far.points < 50);
});

test('share text', () => {
  assert.strictEqual(G.puzzleNumber('2026-12-19'), 1);
  const text = G.shareText('2026-12-22', [1000, 812, 300, 40, 0].map((points, i) => ({ points, mark: ['🟩', '🟩', '🟧', '🟥', '🟥'][i] })));
  assert.strictEqual(text, 'Classic Traffic daily guess #4: 2,152/5,000\n🟩🟩🟧🟥🟥\nhttps://classictraffic.fyi/guess.html');
});
