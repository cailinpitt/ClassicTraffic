const test = require('node:test');
const assert = require('node:assert');
const { chooseThrowbacks, bestThrowback, contrast, buildText, cameraUrl, isSkippable } = require('../meta/cameraHistory.js');

const NOW = Date.parse('2026-12-15T18:00:00Z');
const minutesAgo = m => new Date(NOW - m * 60000).toISOString();
const daysAgo = d => new Date(NOW - d * 86400000).toISOString();
let n = 0;
const rec = (over = {}) => ({
  uri: `at://did:plc:x/app.bsky.feed.post/${++n}`, cid: `cid${n}`, state: 'ohio', cameraId: 'cam 1', name: 'I-71',
  postedAt: minutesAgo(60), sunEvent: null, tags: [], weatherStart: { tempF: 30, description: 'Overcast' }, ...over,
});
const opts = (over = {}) => ({ now: NOW, replied: new Set(), usedOld: new Set(), cameraLast: new Map(), room: 3, ...over });

test('picks the older post with the biggest contrast and ignores recent or other cameras', () => {
  const post = rec({ weatherStart: { tempF: 20, description: 'Snow' } });
  const mild = rec({ postedAt: daysAgo(90), weatherStart: { tempF: 35, description: 'Snow' } });
  const hot = rec({ postedAt: daysAgo(150), weatherStart: { tempF: 91, description: 'Clear' } });
  const tooRecent = rec({ postedAt: daysAgo(30), weatherStart: { tempF: 95, description: 'Clear' } });
  const other = rec({ postedAt: daysAgo(150), cameraId: 'other', weatherStart: { tempF: 99, description: 'Clear' } });
  const found = bestThrowback(post, [mild, hot, tooRecent, other, post]);
  assert.strictEqual(found.old, hot);
});

test('contrast needs 25F, a different sky class, or a sun event difference', () => {
  const base = rec({ weatherStart: { tempF: 50, description: 'Clear' } });
  assert.strictEqual(contrast(base, rec({ weatherStart: { tempF: 70, description: 'Mostly Clear' } })), 0);
  assert.ok(contrast(base, rec({ weatherStart: { tempF: 80, description: 'Clear' } })) >= 30);
  assert.ok(contrast(base, rec({ weatherStart: { tempF: 50, description: 'Snow' } })) > 0);
  assert.ok(contrast(base, rec({ sunEvent: 'sunset', weatherStart: { tempF: 50, description: 'Clear' } })) > 0);
  assert.strictEqual(contrast(base, rec({ weatherStart: null })), 0);
});

test('only posts 30-120 minutes old without a reply are considered', () => {
  const old = rec({ postedAt: daysAgo(120), weatherStart: { tempF: 90, description: 'Clear' } });
  const fresh = rec({ postedAt: minutesAgo(5) });
  const stale = rec({ postedAt: minutesAgo(300), cameraId: 'b' });
  const done = rec({ cameraId: 'c' });
  const ok = rec({ cameraId: 'd' });
  const earlier = [old, ...['b', 'c', 'd'].map(id => ({ ...old, uri: `at://old/${id}`, cameraId: id }))];
  const picks = chooseThrowbacks([fresh, stale, done, ok], earlier, opts({ replied: new Set([done.uri]) }));
  assert.deepStrictEqual(picks.map(p => p.post), [ok]);
});

test('limits: room, camera cooldown, old post used once, no FAA or storm posts', () => {
  const mk = id => rec({ cameraId: id });
  const olds = ['a', 'b', 'c', 'd'].map(id => rec({ cameraId: id, postedAt: daysAgo(100), weatherStart: { tempF: 90, description: 'Clear' } }));
  const posts = ['a', 'b', 'c', 'd'].map(mk);
  assert.strictEqual(chooseThrowbacks(posts, olds, opts({ room: 2 })).length, 2);
  assert.strictEqual(chooseThrowbacks(posts, olds, opts({ cameraLast: new Map([['ohio/a', NOW - 5 * 86400000]]) })).filter(p => p.post.cameraId === 'a').length, 0);
  assert.strictEqual(chooseThrowbacks(posts, olds, opts({ usedOld: new Set([olds[0].uri]) })).filter(p => p.post.cameraId === 'a').length, 0);
  const faa = rec({ cameraId: 'faa-x-1' }), storm = rec({ cameraId: 'z', tags: ['Blizzard'] });
  assert.ok(isSkippable(faa) && isSkippable(storm));
  assert.deepStrictEqual(chooseThrowbacks([faa, storm], olds, opts()), []);
});

test('one reply per camera and old post per run', () => {
  const old = rec({ postedAt: daysAgo(100), weatherStart: { tempF: 90, description: 'Clear' } });
  const a = rec(), b = rec();
  assert.strictEqual(chooseThrowbacks([a, b], [old], opts()).length, 1);
});

test('text and camera url', () => {
  const old = rec({ startTime: '2026-07-14T15:00:00Z', weatherStart: { tempF: 91.2, description: 'Clear' } });
  assert.strictEqual(buildText(old), 'Back on Jul 14 this camera looked like this ☀️ 91°F');
  assert.strictEqual(cameraUrl(rec()), 'https://classictraffic.fyi/#ohio/camera/cam%201');
});
