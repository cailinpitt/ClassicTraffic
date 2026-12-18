const test = require('node:test');
const assert = require('node:assert');
const { holidayWindow, nthWeekday } = require('../roadtrip/holidays.js');
const { coastToCoastHighways, pickAutoHighway, resolveMode, chooseHighway } = require('../roadtrip/modes.js');
const stitch = require('../roadtrip/stitch.js');
const { buildIntroText } = require('../roadtrip/intro.js');
const highways = require('../roadtrip/highways.json');

const key = (y, m, d) => holidayWindow(new Date(y, m - 1, d))?.key ?? null;

test('holiday anchors fall on the right weekdays', () => {
  assert.strictEqual(new Date(nthWeekday(2026, 11, 4, 4)).toISOString().slice(0, 10), '2026-11-26');
  assert.strictEqual(new Date(nthWeekday(2025, 11, 4, 4)).toISOString().slice(0, 10), '2025-11-27');
  assert.strictEqual(new Date(nthWeekday(2026, 5, 1, -1)).toISOString().slice(0, 10), '2026-05-25');
  assert.strictEqual(new Date(nthWeekday(2026, 9, 1, 1)).toISOString().slice(0, 10), '2026-09-07');
});

test('Thanksgiving window is Wednesday through Sunday', () => {
  assert.strictEqual(key(2026, 11, 24), null);
  for (const d of [25, 26, 27, 28, 29]) assert.strictEqual(key(2026, 11, d), 'thanksgiving');
  assert.strictEqual(key(2026, 11, 30), null);
  assert.strictEqual(key(2025, 11, 26), 'thanksgiving');
  assert.strictEqual(key(2025, 12, 1), null);
});

test('July 4 window covers the adjoining weekend', () => {
  // 2026: Saturday
  assert.deepStrictEqual([2, 3, 4, 5, 6].map(d => key(2026, 7, d)), [null, 'july4', 'july4', 'july4', null]);
  // 2025: Friday -> through Sunday the 6th
  assert.deepStrictEqual([2, 3, 4, 5, 6, 7].map(d => key(2025, 7, d)), [null, 'july4', 'july4', 'july4', 'july4', null]);
  // 2027: Sunday -> Saturday the 3rd to Monday the 5th
  assert.deepStrictEqual([2, 3, 4, 5, 6].map(d => key(2027, 7, d)), [null, 'july4', 'july4', 'july4', null]);
  // 2028: Tuesday -> Monday to Wednesday-ish, no weekend
  assert.strictEqual(key(2028, 7, 4), 'july4');
});

test('Memorial Day and Labor Day windows are Friday through Monday', () => {
  assert.deepStrictEqual([21, 22, 23, 24, 25, 26].map(d => key(2026, 5, d)), [null, 'memorial', 'memorial', 'memorial', 'memorial', null]);
  assert.deepStrictEqual([3, 4, 5, 6, 7, 8].map(d => key(2026, 9, d)), [null, 'labor', 'labor', 'labor', 'labor', null]);
});

test('Christmas and New Year windows, with a normal gap between', () => {
  assert.strictEqual(key(2026, 12, 21), null);
  assert.strictEqual(key(2026, 12, 22), 'christmas');
  assert.strictEqual(key(2026, 12, 27), 'christmas');
  assert.strictEqual(key(2026, 12, 28), null);
  assert.strictEqual(key(2026, 12, 29), 'newyears');
  assert.strictEqual(key(2027, 1, 2), 'newyears');
  assert.strictEqual(key(2027, 1, 3), null);
  assert.strictEqual(key(2026, 6, 15), null);
  assert.ok(holidayWindow(new Date(2026, 11, 25)).phrase.includes('Christmas'));
});

test('coast-to-coast highways are derived from real endpoints', () => {
  const found = coastToCoastHighways(highways);
  for (const h of ['I-10', 'I-40', 'I-80', 'I-90']) assert.ok(found.includes(h), h);
  for (const h of ['I-70', 'I-94', 'I-95', 'I-35', 'US-101']) assert.ok(!found.includes(h), h);
});

test('mode resolution', () => {
  assert.strictEqual(resolveMode({}), 'thread');
  assert.strictEqual(resolveMode({ mode: 'stitched' }), 'stitched');
  assert.strictEqual(resolveMode({ mode: 'coast' }), 'coast');
  assert.strictEqual(resolveMode({ auto: true }, null), 'thread');
  assert.strictEqual(resolveMode({ auto: true }, { key: 'july4' }), 'stitched');
  assert.strictEqual(resolveMode({ auto: true, mode: 'thread' }, { key: 'july4' }), 'thread');
  assert.throws(() => resolveMode({ mode: 'bogus' }));
});

test('highway choice', () => {
  const state = { lastRunAt: {}, lastAttemptAt: {} };
  const coast = chooseHighway({ argv: {}, mode: 'coast', highways, state });
  assert.ok(coastToCoastHighways(highways).includes(coast) && coast.startsWith('I-'));
  assert.strictEqual(chooseHighway({ argv: { highway: 'I-75' }, mode: 'coast', highways, state }), 'I-75');

  // Auto picks the longest highway, skipping ones attempted this week
  const longest = Object.keys(highways).filter(h => highways[h].states.length >= 5).sort((a, b) => highways[b].miles - highways[a].miles);
  const now = Date.now();
  assert.strictEqual(pickAutoHighway(highways, state, now), longest[0]);
  const recent = { lastAttemptAt: { [longest[0]]: new Date(now - 3600e3).toISOString() } };
  assert.strictEqual(pickAutoHighway(highways, recent, now), longest[1]);
  // Non-holiday --auto behaves like normal stalest selection
  assert.strictEqual(chooseHighway({ argv: { auto: true }, mode: 'thread', highways, state, holiday: null }),
    chooseHighway({ argv: {}, mode: 'thread', highways, state }));
});

test('segment planning keeps the video under three minutes', () => {
  assert.strictEqual(stitch.planSegmentSeconds(5), 8);
  assert.strictEqual(stitch.planSegmentSeconds(14), 8);
  assert.strictEqual(stitch.planSegmentSeconds(30), 5);
  assert.strictEqual(stitch.planSegmentSeconds(100), 3);
  for (const n of [2, 8, 14, 15, 20, 40]) assert.ok(n * stitch.planSegmentSeconds(n) <= stitch.MAX_TOTAL_SECONDS);
});

test('segment filter speeds up long clips, never slows short ones, captions only with a font', () => {
  const fast = stitch.buildSegmentFilter({ sourceSeconds: 60, segmentSeconds: 8 });
  assert.strictEqual(fast.outSeconds, 8);
  assert.match(fast.filter, /setpts=0\.13333\*\(PTS-STARTPTS\)/);
  assert.match(fast.filter, /scale=1280:720.*pad=1280:720/);
  assert.ok(!fast.filter.includes('drawtext'));

  const short = stitch.buildSegmentFilter({ sourceSeconds: 4, segmentSeconds: 8 });
  assert.strictEqual(short.outSeconds, 4);
  assert.match(short.filter, /setpts=1\.00000\*/);

  const noFont = stitch.buildSegmentFilter({ sourceSeconds: 60, segmentSeconds: 8, caption: 'Ohio' });
  assert.ok(!noFont.filter.includes('drawtext'));
  const withFont = stitch.buildSegmentFilter({ sourceSeconds: 60, segmentSeconds: 8, caption: "Hawai'i: 50%", fontFile: '/f/a.ttf' });
  assert.match(withFont.filter, /drawtext=fontfile='\/f\/a\.ttf'/);
  assert.ok(withFont.filter.includes("Hawai\u2019i\\: 50\\%"));
});

test('ffmpeg concat command construction', () => {
  const args = stitch.buildSegmentArgs({ input: 'in.mp4', output: 'o.mp4', sourceSeconds: 30, segmentSeconds: 8 });
  assert.ok(args.includes('-an'));
  assert.strictEqual(args[args.indexOf('-t') + 1], '8.000');
  assert.strictEqual(args[args.indexOf('-r') + 1], '30');
  assert.strictEqual(args[args.length - 1], 'o.mp4');
  assert.strictEqual(stitch.buildConcatList(['/a/seg-0.mp4', "/b/it's.mp4"]), "file '/a/seg-0.mp4'\nfile '/b/it'\\''s.mp4'\n");
  const concat = stitch.buildConcatArgs('list.txt', 'out.mp4');
  assert.deepStrictEqual(concat.slice(concat.indexOf('-f'), concat.indexOf('-f') + 2), ['-f', 'concat']);
  assert.ok(concat.includes('copy'));
  assert.strictEqual(concat[concat.length - 1], 'out.mp4');
});

test('stitched post text lists states in order and fits 300 characters', () => {
  const text = stitch.buildStitchedText({ highway: 'I-95', names: ['Florida', 'Georgia', 'Maine'] });
  assert.match(text, /I-95 end to end/);
  assert.ok(text.indexOf('Florida') < text.indexOf('Georgia') && text.indexOf('Georgia') < text.indexOf('Maine'));
  assert.match(stitch.buildStitchedText({ highway: 'I-10', names: ['A', 'B'], coast: true }), /coast to coast/);
  const many = Array.from({ length: 40 }, (_, i) => `Northwestern Stateville ${i}`);
  assert.ok(stitch.buildStitchedText({ highway: 'I-95', names: many }).length <= 300);
});

test('intro text: coast and holiday variants, default unchanged', () => {
  const config = { miles: 2460, endpoints: { start: 'Santa Monica, CA', end: 'Jacksonville, FL' } };
  const plain = buildIntroText({ highway: 'I-10', config, entries: [] });
  assert.match(plain, /^I-10 from Santa Monica, CA to Jacksonville, FL/);
  const coast = buildIntroText({ highway: 'I-10', config, entries: [], coast: true });
  assert.match(coast, /^Coast to coast on I-10: Santa Monica, CA to Jacksonville, FL/);
  const holiday = buildIntroText({ highway: 'I-10', config, entries: [], holiday: { phrase: '🦃 Thanksgiving travel' } });
  assert.match(holiday, /^🦃 Thanksgiving travel on I-10\n\nI-10 from/);
  assert.ok([...new Intl.Segmenter('en').segment(holiday)].length <= 300);
});

test('road trip records use the roadtrip pseudo-state and do not skew per-camera stats', () => {
  const { buildRoadTripRecord } = require('../records.js');
  const { addRecords, finalize } = require('../buildStats.js');
  const { highlights } = require('../highlights.js');
  const { buildCameraIndex } = require('../scripts/export-web-data.js');
  const base = {
    uri: 'at://did:plc:rt/app.bsky.feed.post/abc', cid: 'c', highway: 'I-75', mode: 'stitched',
    holiday: { key: 'thanksgiving', name: 'Thanksgiving' }, text: 'I-75', states: ['ohio', 'kentucky'],
    cameras: [{ state: 'ohio', cameraId: '5', name: 'I-75 at 1' }], threadUris: ['at://x/y/z'],
    now: new Date('2026-12-14T18:00:00Z'),
  };
  const video = buildRoadTripRecord({ ...base, kind: 'stitched', blob: { ref: { $link: 'bafvid' } } });
  const intro = buildRoadTripRecord({ ...base, kind: 'thread', mode: 'thread', holiday: null, blob: { ref: { $link: 'bafimg' } } });
  assert.equal(video.state, 'roadtrip');
  assert.equal(video.cameraId, null);
  assert.deepStrictEqual(video.tags, ['roadtrip', 'stitched', 'I-75', 'holiday', 'thanksgiving']);
  assert.match(video.playlist, /\/bafvid\/playlist\.m3u8$/);
  assert.equal(intro.playlist, null);
  assert.match(intro.thumb, /bafimg@jpeg$/);
  assert.equal(video.url, 'https://bsky.app/profile/did:plc:rt/post/abc');

  const partial = addRecords([video, intro]);
  assert.equal(partial.special.roadtrip, 2);
  assert.deepStrictEqual(partial.cameras, {});
  const stats = finalize(partial, Date.parse('2026-12-15T00:00:00Z'));
  assert.equal(stats.totals.states, 0);
  assert.doesNotThrow(() => highlights([video, intro]));
  assert.deepStrictEqual(buildCameraIndex([video, intro]), {});
});
