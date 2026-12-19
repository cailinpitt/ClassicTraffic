const test = require('node:test');
const assert = require('node:assert');
const T = require('../meta/stormTrack.js');
const Y = require('../meta/cameraYear.js');
const { stateZones } = require('../meta/sunsetRelay.js');

const H = 36e5;
const NOW = Date.parse('2026-12-21T12:00:00Z');
let n = 0;
const clip = (state, hoursAgo, lat, lng, extra = {}) => ({
  uri: `at://did:plc:x/app.bsky.feed.post/${state}${n++}`, state, name: `Cam ${n}`, lat, lng,
  postedAt: new Date(NOW - hoursAgo * H).toISOString(), startTime: new Date(NOW - hoursAgo * H - 6e5).toISOString(),
  playlist: 'https://video.bsky.app/x/playlist.m3u8', tags: ['WinterStorm'], ...extra,
});

test('a storm moving across neighbouring states is one track; a far one is separate', () => {
  const records = [
    clip('washington', 60, 47.4, -121.4),
    clip('washington', 40, 47.4, -121.4),
    clip('idaho', 38, 46.2, -115.6),
    clip('montana', 30, 46.9, -114.0),
    clip('maine', 35, 44.0, -70.0),
    clip('ohio', 35, 40.0, -83.0, { tags: [] }),
    clip('california', 35, 36.7, -119.8, { tags: ['Fog'] }),
  ];
  const storms = T.groupStorms(records);
  assert.deepStrictEqual(storms.map(s => s.clips.map(c => c.state)), [['washington', 'washington', 'idaho', 'montana'], ['maine']]);
  const ready = T.readyStorms(records, NOW);
  assert.strictEqual(ready.length, 1);
  assert.strictEqual(T.readyStorms(records, NOW, new Set([ready[0].key])).length, 0);
  assert.strictEqual(T.readyStorms(records, NOW - 20 * H).length, 0, 'still going');
});

test('storm post text names the storm, days and states', () => {
  const clips = [clip('washington', 60, 47.4, -121.4), clip('idaho', 38, 46.2, -115.6, { tags: ['Blizzard'] }), clip('montana', 30, 46.9, -114.0)];
  const { text, captions, alt } = T.buildStorm({ family: 'winter' }, clips, stateZones());
  assert.match(text, /^❄️ Following the #WinterStorm, Dec 18–19: 3 clips from Washington, Idaho and Montana, in order/);
  assert.match(text, /\n1\. Washington, Cam \d+ · \w{3} \d+:\d\d (AM|PM) PT/);
  assert.ok(T.graphemes(text) <= 300);
  assert.match(captions[1], /^Idaho {2}/);
  assert.match(alt, /winter storm/);
  assert.strictEqual(T.pickClips(Array.from({ length: 30 }, (_, i) => i)).length, 12);
});

test('one camera, one year needs 12 months in a row and picks the most varied camera', () => {
  const zones = stateZones();
  const month = (state, id, y, m, desc, tempF) => ({
    uri: `at://x/${state}${id}${y}${m}`, state, cameraId: id, name: `Camera ${id}`, playlist: 'p',
    postedAt: new Date(Date.UTC(y, m - 1, 15, 18)).toISOString(), startTime: new Date(Date.UTC(y, m - 1, 15, 18)).toISOString(),
    sunEvent: null, weatherStart: { description: desc, tempF },
  });
  const now = Date.parse('2026-12-20T12:00:00Z');
  const year = (state, id, sky) => Array.from({ length: 12 }, (_, i) => month(state, id, 2026, i + 1, sky(i), 20 + i * 6));
  const records = [
    ...year('ohio', 'a', () => 'Clear'),
    ...year('ohio', 'b', i => (i < 2 ? 'Snow' : i < 6 ? 'Rain' : 'Clear')),
    ...year('iowa', 'c', () => 'Snow').filter((_, i) => i !== 5),
  ];
  const pick = Y.chooseCamera(records, zones, { now });
  assert.strictEqual(pick.key, 'ohio/b');
  assert.strictEqual(pick.months.length, 12);
  assert.strictEqual(Y.chooseCamera(records, zones, { now, used: new Set(['ohio/b', 'ohio/a']) }), null);
  const { text, captions } = Y.buildYear(pick, 'https://classictraffic.fyi/#ohio/camera/b');
  assert.match(text, /One camera, one year: Camera b \(Ohio\)/);
  assert.match(text, /Jan 2026 to Dec 2026\. Snow in 2 of them, 20°F to 86°F\./);
  assert.strictEqual(captions[0], 'Jan 2026  Snow 20°F');
});
