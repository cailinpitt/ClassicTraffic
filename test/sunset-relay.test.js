const test = require('node:test');
const assert = require('node:assert');
const R = require('../meta/sunsetRelay.js');

const NOW = Date.parse('2026-12-19T08:10:00Z');
const rec = (state, startTime, lat, lng, extra = {}) => ({
  uri: `at://did:plc:x/app.bsky.feed.post/${state}`, state, sunEvent: 'sunset', startTime,
  postedAt: new Date(Date.parse(startTime) + 30 * 60000).toISOString(), lat, lng,
  playlist: `https://video.bsky.app/watch/x/${state}/playlist.m3u8`,
  weatherStart: { tempF: 30, description: 'Clear' }, ...extra,
});

test('orders states by when the sun set, even across the UTC day', () => {
  const picks = R.chooseRelay([
    rec('hawaii', '2026-12-19T03:58:00Z', 21.3, -157.8),
    rec('maine', '2026-12-18T20:23:00Z', 43.7, -70.3),
    rec('ohio', '2026-12-18T21:39:00Z', 40.0, -83.0),
  ], NOW);
  assert.deepStrictEqual(picks.map(p => p.record.state), ['maine', 'ohio', 'hawaii']);
  const hawaii = picks[2].sunset;
  assert.ok(Math.abs(hawaii - Date.parse('2026-12-19T04:00:00Z')) < 30 * 60000, hawaii.toISOString());
});

test('one clip per state, sunsets only, last 24 hours only', () => {
  const picks = R.chooseRelay([
    rec('maine', '2026-12-18T20:23:00Z', 43.7, -70.3),
    rec('maine', '2026-12-18T20:40:00Z', 43.7, -70.3),
    rec('ohio', '2026-12-18T21:39:00Z', 40.0, -83.0, { sunEvent: null }),
    rec('iowa', '2026-12-17T22:38:00Z', 41.6, -93.6),
    rec('roadtrip', '2026-12-18T21:39:00Z', 40.0, -83.0),
  ], NOW);
  assert.deepStrictEqual(picks.map(p => p.record.state), ['maine']);
  assert.strictEqual(picks[0].record.startTime, '2026-12-18T20:23:00Z');
});

test('post text names the day, first and last sunsets and the skies', () => {
  const picks = R.chooseRelay([
    rec('maine', '2026-12-18T20:23:00Z', 43.7, -70.3),
    rec('ohio', '2026-12-18T21:39:00Z', 40.0, -83.0, { weatherStart: { tempF: 30, description: 'Overcast' } }),
    rec('hawaii', '2026-12-19T03:58:00Z', 21.3, -157.8, { weatherEnd: { tempF: 75, description: 'Drizzle' } }),
  ], NOW);
  const zones = R.stateZones();
  assert.strictEqual(zones.hawaii.timezone, 'Pacific/Honolulu');
  const { text, alt, captions, day } = R.buildRelay(picks, zones);
  assert.strictEqual(day, 'Fri, Dec 18');
  assert.match(text, /^🌇 Fri, Dec 18: sunset in 3 states, east to west/);
  assert.match(text, /First: Maine at 4:0\d PM ET/);
  assert.match(text, /Last: Hawaii at 5:5\d PM HST/);
  assert.match(text, /☀️ clear in 1 · 🌧️ rain in 1 · ☁️ cloudy in 1/);
  assert.ok(R.graphemes(text) < 300);
  assert.match(alt, /Maine, Ohio, Hawaii\.$/);
  assert.match(captions[0], /^Maine {2}4:0\d PM ET$/);
});
