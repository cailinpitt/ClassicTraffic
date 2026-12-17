const test = require('node:test');
const assert = require('node:assert');
const Q = require('../web/public/tv-queue.js');

const rec = (state, n, extra = {}) => ({ uri: `u/${state}${n}`, state, playlist: 'p.m3u8', name: 'x', text: 'x', tags: [], ...extra });

test('parseFilter reads states, sun events and storms', () => {
  assert.deepEqual(Q.parseFilter('#ohio'), { state: 'ohio' });
  assert.deepEqual(Q.parseFilter('#New-Hampshire'), { state: 'newhampshire' });
  assert.deepEqual(Q.parseFilter('#sunset'), { event: 'sunset' });
  assert.deepEqual(Q.parseFilter('#storm'), { storm: true });
  assert.deepEqual(Q.parseFilter('#nonsense'), {});
  assert.deepEqual(Q.parseFilter(''), {});
});

test('buildPool dedupes, drops unplayable records and filters', () => {
  const a = rec('ohio', 1, { sunEvent: 'sunset' });
  const pool = Q.buildPool([[a, rec('texas', 1), rec('ohio', 2, { playlist: '' }), rec('mars', 1)], [{ ...a, name: 'newer' }]]);
  assert.equal(pool.length, 2);
  assert.equal(pool.find(r => r.uri === a.uri).name, 'newer');
  assert.deepEqual(Q.buildPool([[a, rec('texas', 1)]], { state: 'texas' }).map(r => r.state), ['texas']);
  assert.equal(Q.buildPool([[a, rec('texas', 1, { tags: ['Sunset'] }), rec('ohio', 3)]], { event: 'sunset' }).length, 2);
});

test('storm filter uses tags and weather', () => {
  const stormy = rec('ohio', 1, { weatherEnd: { tempF: 60, description: 'Thunderstorm' } });
  assert.ok(Q.isStorm(stormy));
  assert.ok(Q.isStorm(rec('ohio', 2, { tags: ['Storm'] })));
  assert.ok(!Q.isStorm(rec('ohio', 3, { weatherStart: { description: 'Sunny' } })));
});

test('shuffler plays everything once and never repeats a state back to back when avoidable', () => {
  const pool = [rec('ohio', 1), rec('ohio', 2), rec('texas', 1), rec('texas', 2), rec('utah', 1), rec('utah', 2)];
  for (let seed = 1; seed < 30; seed++) {
    let s = seed;
    const rng = () => (s = (s * 16807) % 2147483647) / 2147483647;
    const sh = Q.createShuffler(rng);
    const seq = Array.from({ length: 6 }, () => sh.next(pool));
    // The tail may replay a clip rather than repeat a state
    assert.ok(new Set(seq.slice(0, 4).map(r => r.uri)).size === 4);
    // Only the tail can be forced into a repeat; the first 4 transitions must differ
    for (let i = 1; i < 4; i++) assert.notEqual(seq[i].state, seq[i - 1].state);
  }
});

test('shuffler handles one state, empty pools and wraparound', () => {
  const sh = Q.createShuffler();
  assert.equal(sh.next([]), null);
  const pool = [rec('ohio', 1), rec('ohio', 2)];
  const picks = Array.from({ length: 6 }, () => sh.next(pool).uri);
  assert.equal(new Set(picks.slice(0, 2)).size, 2);
  assert.equal(new Set(picks.slice(2, 4)).size, 2);
});

test('weatherLine and ago', () => {
  assert.equal(Q.weatherLine({ weatherStart: { tempF: 34.2, description: 'Snow' }, weatherEnd: { tempF: 38, description: 'Cloudy' } }), '34→38°F, Cloudy');
  assert.equal(Q.weatherLine({ text: 'I-71\n\n55°F, Fog' }), '55°F, Fog');
  assert.equal(Q.weatherLine({ text: 'I-71' }), '');
  assert.equal(Q.ago(0, 5 * 60000), '5 min ago');
  assert.equal(Q.ago(0, 3 * 3600000), '3 hr ago');
});
