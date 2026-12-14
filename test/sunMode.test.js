const test = require('node:test');
const assert = require('node:assert');
const { matchPicks, unusedMatches } = require('../sunMode.js');

const cam = (id, name, latitude = 40, longitude = -100) => ({ id, name, latitude, longitude });
const pick = (name, rawNames = [name], extra = {}) => ({ name, rawNames, ...extra });

test('matchPicks matches by raw name, ignoring case and entities', () => {
  const cameras = [cam(1, 'I-80 &amp; US-30'), cam(2, 'Other')];
  const [match] = matchPicks('nebraska', cameras, [pick('I-80 and US-30', ['i-80 & us-30'])]);
  assert.strictEqual(match.camera.id, 1);
  assert.strictEqual(match.pick, 'I-80 and US-30');
});

test('matchPicks matches by cleaned name', () => {
  const cameras = [cam(1, 'CCTV07-I40-219E_US29')];
  const [match] = matchPicks('northcarolina', cameras, [pick('I-40 at US29 (MM 219)', ['something old'])]);
  assert.strictEqual(match.camera.id, 1);
});

test('matchPicks tolerates reworded names', () => {
  const cameras = [cam(1, 'US-50 @ MM 16.5'), cam(2, 'US-50 @ MM 20')];
  const [match] = matchPicks('nevada', cameras, [pick('US-50 at 16.5', ['US-50 @ 16.5'])]);
  assert.strictEqual(match.camera.id, 1);
});

test('matchPicks skips loose matches that are ambiguous', () => {
  const cameras = [cam(1, 'Main St at 5th Ave'), cam(2, 'Main St @ 5th Ave')];
  assert.deepStrictEqual(matchPicks('ohio', cameras, [pick('Main 5th', ['main 5th'])]), []);
});

test('matchPicks falls back to coordinates', () => {
  const cameras = [cam(1, 'Renamed Camera', 41.0001, -96.0001), cam(2, 'Far Camera', 42, -97)];
  const [match] = matchPicks('nebraska', cameras, [pick('Old Name', ['Old Name'], { lat: 41, lng: -96 })]);
  assert.strictEqual(match.camera.id, 1);
});

test('matchPicks drops picks with no camera', () => {
  const matches = matchPicks('ohio', [cam(1, 'A')], [pick('A'), pick('Gone')]);
  assert.deepStrictEqual(matches.map(m => m.pick), ['A']);
});

const matches = ['A', 'B', 'C'].map((name, i) => ({ camera: cam(i, name), pick: name }));

test('unusedMatches returns picks not in history', () => {
  const { unused, history } = unusedMatches(matches, ['A']);
  assert.deepStrictEqual(unused.map(m => m.pick), ['B', 'C']);
  assert.deepStrictEqual(history, ['A']);
});

test('unusedMatches starts over without repeating the last pick', () => {
  const { unused, history } = unusedMatches(matches, ['B', 'A', 'C']);
  assert.deepStrictEqual(unused.map(m => m.pick), ['A', 'C']);
  assert.deepStrictEqual(history, ['B']);
});

test('unusedMatches repeats a lone pick', () => {
  const { unused } = unusedMatches(matches.slice(0, 1), ['A']);
  assert.deepStrictEqual(unused.map(m => m.pick), ['A']);
});
