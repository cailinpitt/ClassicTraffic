const test = require('node:test');
const assert = require('node:assert');
const { highlights, addRecords, mergeAccs, summarize, emptyAcc } = require('../highlights.js');

let n = 0;
const rec = (over = {}) => ({
  uri: `at://did:plc:x/app.bsky.feed.post/${++n}`, url: `https://bsky.app/p/${n}`, state: 'ohio', cameraId: null, name: 'Main St',
  postedAt: '2026-03-02T15:00:00.000Z', startTime: '2026-03-02T15:00:00.000Z', sunEvent: null,
  weatherStart: { tempF: 50, description: 'Clear' }, weatherEnd: { tempF: 50, description: 'Clear' }, ...over,
});

test('temperature extremes and swing work without camera ids', () => {
  const h = highlights([
    rec({ state: 'alaska', name: 'Glenn Hwy', weatherStart: { tempF: -22, description: 'Clear' }, weatherEnd: { tempF: -20 } }),
    rec({ state: 'arizona', name: 'I-10 Phoenix', weatherStart: { tempF: 112, description: 'Clear' }, weatherEnd: { tempF: 101 } }),
    rec({ weatherStart: { tempF: 30, description: 'Snow' }, weatherEnd: { tempF: 60 } }),
    rec({ weatherStart: { tempF: 999, description: 'Clear' } }),
  ]);
  assert.strictEqual(h.coldest.tempF, -22);
  assert.strictEqual(h.coldest.state, 'alaska');
  assert.strictEqual(h.coldest.name, 'Glenn Hwy');
  assert.strictEqual(h.warmest.tempF, 112);
  assert.strictEqual(h.biggestSwing.deltaF, 30);
  assert.ok(h.warmest.url.startsWith('https://'));
});

test('snowiest state is a share of clips and ignores tiny samples', () => {
  const recs = [];
  for (let i = 0; i < 20; i++) recs.push(rec({ state: 'vermont', weatherStart: { tempF: 20, description: i < 10 ? 'Snow' : 'Clear' } }));
  for (let i = 0; i < 20; i++) recs.push(rec({ state: 'maine', weatherStart: { tempF: 20, description: i < 5 ? 'Snow showers' : 'Overcast' } }));
  recs.push(rec({ state: 'utah', weatherStart: { tempF: 20, description: 'Snow' } })); // 100% of 1 clip
  const h = highlights(recs);
  assert.strictEqual(h.snowiestState.state, 'vermont');
  assert.strictEqual(h.snowiestState.share, 0.5);
  assert.strictEqual(h.rainiestState, null);
});

test('busiest and quietest hours are local to the state', () => {
  const recs = [];
  // 15:00Z is 10 AM in Ohio-adjacent Central time (March, CST... DST starts Mar 8 2026 so UTC-6) -> 9
  for (let i = 0; i < 3; i++) recs.push(rec({ state: 'illinois', startTime: '2026-03-02T15:00:00Z' }));
  recs.push(rec({ state: 'illinois', startTime: '2026-03-02T20:00:00Z' }));
  const h = highlights(recs);
  assert.deepStrictEqual(h.busiestHour, { hour: 9, n: 3 });
  assert.strictEqual(h.byState[0][0], 'illinois');
});

test('counts sunrises, sunsets, days, months and the top state', () => {
  const h = highlights([
    rec({ sunEvent: 'sunrise' }), rec({ sunEvent: 'sunset' }), rec({ sunEvent: 'sunset', postedAt: '2026-04-01T10:00:00Z' }),
    rec({ state: 'roadtrip' }),
  ]);
  assert.strictEqual(h.sunrises, 1);
  assert.strictEqual(h.sunsets, 2);
  assert.strictEqual(h.days, 2);
  assert.deepStrictEqual(h.byMonth, [['2026-03', 3], ['2026-04', 1]]);
  assert.strictEqual(h.states, 1); // roadtrip isn't a state
  assert.strictEqual(h.topState.state, 'ohio');
});

test('most liked uses supplied like counts only', () => {
  const a = rec(); const b = rec({ state: 'texas', name: 'Houston' });
  assert.strictEqual(highlights([a, b]).mostLiked, null);
  const h = highlights([a, b], { likes: { [a.uri]: 3, [b.uri]: 40 } });
  assert.strictEqual(h.mostLiked.likes, 40);
  assert.strictEqual(h.mostLiked.state, 'texas');
});

test('folding days incrementally equals one pass', () => {
  const day1 = [rec({ weatherStart: { tempF: 5, description: 'Snow' } }), rec({ sunEvent: 'sunrise' })];
  const day2 = [rec({ state: 'texas', postedAt: '2026-03-03T01:00:00Z', weatherStart: { tempF: 99, description: 'Clear' } })];
  const merged = mergeAccs(JSON.parse(JSON.stringify(addRecords(day1))), addRecords(day2));
  assert.deepStrictEqual(summarize(merged), highlights([...day1, ...day2]));
});

test('empty input is safe', () => {
  const h = highlights([]);
  assert.strictEqual(h.clips, 0);
  assert.strictEqual(h.coldest, null);
  assert.strictEqual(h.busiestHour, null);
  assert.deepStrictEqual(summarize(emptyAcc()).byState, []);
});
