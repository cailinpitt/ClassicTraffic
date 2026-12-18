const test = require('node:test');
const assert = require('node:assert');
const Fs = require('fs');
const Os = require('os');
const Path = require('path');
const dead = require('../deadCameras.js');

const T0 = Date.parse('2026-12-01T00:00:00Z');
const H = 3600e3;
const file = () => Path.join(Fs.mkdtempSync(Path.join(Os.tmpdir(), 'dead-')), 'dead.json');
const cam = { id: 'c1', name: 'I-80 at Main' };
const fail = (f, at, reason = 'frozen') => dead.recordFailure('utah', cam, reason, { file: f, now: at });

test('a few failures within one day do not park a camera', () => {
  const f = file();
  for (let i = 0; i < 6; i++) fail(f, T0 + i * H);
  assert.equal(dead.activeDead(f, T0 + 7 * H).length, 0);
  assert.equal(dead.filterDead('utah', [cam], f, T0 + 7 * H).length, 1);
});

test('repeated failures across days and hours park it, then the window lapses', () => {
  const f = file();
  fail(f, T0 + 1 * H); fail(f, T0 + 9 * H);
  fail(f, T0 + 26 * H);
  assert.equal(fail(f, T0 + 50 * H), true);
  const now = T0 + 51 * H;
  const [d] = dead.activeDead(f, now);
  assert.equal(d.id, 'c1');
  assert.equal(d.reason, 'frozen');
  assert.equal(d.firstSeen, new Date(T0 + 1 * H).toISOString());
  const other = { id: 'c2' };
  assert.deepEqual(dead.filterDead('utah', [cam, other], f, now), [other]);
  assert.equal(dead.filterDead('ohio', [cam], f, now).length, 1); // other state's camera
  assert.equal(dead.filterDead('utah', [cam], f, now).length, 1); // never empties the pool
  const later = T0 + 50 * H + dead.RETRY_MS + H;
  assert.equal(dead.activeDead(f, later).length, 0);
  assert.equal(dead.filterDead('utah', [cam, other], f, later).length, 2);
  // fails again on retry: parked right away for another window
  fail(f, later);
  assert.equal(dead.activeDead(f, later + H).length, 1);
});

test('a success clears strikes and releases a parked camera', () => {
  const f = file();
  fail(f, T0 + 1 * H); fail(f, T0 + 9 * H); fail(f, T0 + 26 * H);
  dead.recordSuccess('utah', cam, { file: f });
  assert.equal(fail(f, T0 + 50 * H), false); // starts over
  fail(f, T0 + 60 * H); fail(f, T0 + 80 * H); fail(f, T0 + 99 * H);
  assert.equal(dead.activeDead(f, T0 + 100 * H).length, 1);
  dead.recordSuccess('utah', cam, { file: f });
  assert.equal(dead.activeDead(f, T0 + 100 * H).length, 0);
});

test('missing or corrupt file is an empty list', () => {
  const f = file();
  assert.deepEqual(dead.activeDead(f), []);
  Fs.writeFileSync(f, 'garbage');
  assert.deepEqual(dead.activeDead(f), []);
  assert.equal(dead.filterDead('utah', [cam], f).length, 1);
});
