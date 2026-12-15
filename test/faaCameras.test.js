const test = require('node:test');
const assert = require('node:assert');
const { faaShare, lastDay, creditFor, cameraName } = require('../faaCameras.js');
const { buildPost } = require('../postText.js');

test('a state with few FAA cameras sees them rarely, one with many often', () => {
  assert.ok(faaShare(4) > 0.1 && faaShare(4) < 0.25);
  assert.ok(faaShare(15) > 0.3);
  assert.strictEqual(faaShare(900), 0.5);
});

test('credit names the FAA and whoever hosts the camera', () => {
  assert.strictEqual(creditFor({ attribution: null }), 'FAA WeatherCams');
  assert.strictEqual(
    creditFor({ attribution: 'Montana Division of Aeronautics <a href="https://x.test" target="_blank">(MDT)</a>' }),
    'FAA WeatherCams · Montana Division of Aeronautics (MDT)');
});

test('camera names say where they look', () => {
  assert.strictEqual(cameraName({ siteName: 'Glendive Airport' }, { cameraDirection: 'NorthWest' }), 'Glendive Airport, looking northwest');
  assert.strictEqual(cameraName({ siteName: 'Glendive Airport' }, { cameraDirection: 'Up' }), 'Glendive Airport');
});

test('camera names drop stray spaces', () => {
  assert.strictEqual(cameraName({ siteName: 'St Ignatius Airport ' }, { cameraDirection: 'South' }), 'St Ignatius Airport, looking south');
});

test('posts carry the camera credit', () => {
  const { text } = buildPost({
    accountName: 'newyork',
    camera: { name: 'Westchester County Airport, looking north', latitude: 41.07, longitude: -73.71, credit: 'FAA WeatherCams' },
    timeLabel: '7:17 AM - 9:16 AM ET',
  });
  assert.match(text, /📷 FAA WeatherCams/);
});

// Sunrise 12:00 UTC and sunset 21:00 UTC every day; the feed lists the next of each
const iso = ms => new Date(ms).toISOString();
const [DAWN, DUSK] = [Date.parse('2026-12-15T12:00:00Z'), Date.parse('2026-12-15T21:00:00Z')];
const DAY = 24 * 60 * 60 * 1000;

test('last whole day, by day: yesterday', () => {
  const now = Date.parse('2026-12-15T15:00:00Z');
  const [start, end] = lastDay({ sunrise: iso(DAWN + DAY), sunset: iso(DUSK) }, now);
  assert.deepStrictEqual([iso(start), iso(end)], ['2026-12-14T12:00:00.000Z', '2026-12-14T21:00:00.000Z']);
});

test('last whole day, after dark: the day that just ended', () => {
  const now = Date.parse('2026-12-15T23:00:00Z');
  const [start, end] = lastDay({ sunrise: iso(DAWN + DAY), sunset: iso(DUSK + DAY) }, now);
  assert.deepStrictEqual([iso(start), iso(end)], ['2026-12-15T12:00:00.000Z', '2026-12-15T21:00:00.000Z']);
});

test('last whole day, before dawn: yesterday', () => {
  const now = Date.parse('2026-12-15T05:00:00Z');
  const [start, end] = lastDay({ sunrise: iso(DAWN), sunset: iso(DUSK) }, now);
  assert.deepStrictEqual([iso(start), iso(end)], ['2026-12-14T12:00:00.000Z', '2026-12-14T21:00:00.000Z']);
});
