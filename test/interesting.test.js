const test = require('node:test');
const assert = require('node:assert');
const { sample, buildPrompt, parseVerdict, chooseReposts } = require('../meta/interesting.js');

const NOW = Date.parse('2026-12-15T18:00:00Z');
const minutesAgo = m => new Date(NOW - m * 60000).toISOString();
const post = (over = {}) => ({
  uri: `at://x/post/${Math.random()}`, state: 'ohio', cameraId: '1', name: 'I-71 at Broad', text: 'I-71 at Broad\n📍 Near Columbus, OH',
  playlist: 'https://video.test/p.m3u8', postedAt: minutesAgo(120), tags: [], weatherStart: { tempF: 50, description: 'Overcast' }, weatherEnd: null, ...over,
});
const options = { now: NOW, exclude: new Set(), recentCameras: new Set(), random: () => 0.5 };

test('the sample leaves out too-new, too-old, reposted and recently used cameras', () => {
  const ok = post({ cameraId: 'ok', state: 'a' });
  const records = [
    ok,
    post({ postedAt: minutesAgo(2), state: 'b', cameraId: 'new' }),
    post({ postedAt: minutesAgo(60 * 20), state: 'c', cameraId: 'old' }),
    post({ state: 'd', cameraId: 'done' }),
    post({ state: 'e', cameraId: 'used' }),
  ];
  const result = sample(records, { ...options, exclude: new Set([records[3].uri]), recentCameras: new Set(['e/used']) });
  assert.deepStrictEqual(result, [ok]);
});

test('the sample takes at most two posts per state and no more than asked', () => {
  const records = [...Array.from({ length: 5 }, () => post({ state: 'a' })), ...Array.from({ length: 20 }, (_, i) => post({ state: `s${i}` }))];
  const result = sample(records, { ...options, count: 10, random: Math.random });
  assert.strictEqual(result.length, 10);
  assert.ok(result.filter(r => r.state === 'a').length <= 2);
});

test('the prompt names the place', () => {
  assert.match(buildPrompt(post()), /I-71 at Broad, 📍 Near Columbus, OH/);
});

test('model replies are read, including wrapped ones, and bad ones are refused', () => {
  assert.deepStrictEqual(parseVerdict('{"score": 8, "why": "Heavy snow"}'), { score: 8, why: 'Heavy snow' });
  assert.deepStrictEqual(parseVerdict('```json\n{"score": "6.5", "why": "ok"}\n```'), { score: 6.5, why: 'ok' });
  assert.strictEqual(parseVerdict('{"score": 12}'), null);
  assert.strictEqual(parseVerdict('no idea'), null);
  assert.strictEqual(parseVerdict('{"why": "x"}'), null);
});

test('only clips above the bar are reposted, best first, one per state', () => {
  const rated = [
    { record: post({ state: 'a' }), score: 7 },
    { record: post({ state: 'a' }), score: 9 },
    { record: post({ state: 'b' }), score: 8 },
    { record: post({ state: 'c' }), score: 5 },
  ];
  const chosen = chooseReposts(rated, { minScore: 7, max: 5, usedStates: new Set() });
  assert.deepStrictEqual(chosen.map(c => [c.record.state, c.score]), [['a', 9], ['b', 8]]);
  assert.strictEqual(chooseReposts(rated, { minScore: 7, max: 1, usedStates: new Set() }).length, 1);
  assert.deepStrictEqual(chooseReposts(rated, { minScore: 7, max: 5, usedStates: new Set(['a']) }).map(c => c.record.state), ['b']);
});

test('calibration finds the cutoff that agrees with the most labels', () => {
  const { bestCutoff } = require('../meta/calibrate.js');
  const rows = [
    { label: 'yes', score: 8 }, { label: 'yes', score: 6 }, { label: 'yes', score: 5.5 },
    { label: 'no', score: 4 }, { label: 'no', score: 3 }, { label: 'no', score: 2 },
  ];
  assert.deepStrictEqual(bestCutoff(rows), { cutoff: 4.5, right: 6 });
});
