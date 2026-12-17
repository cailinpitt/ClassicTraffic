const test = require('node:test');
const assert = require('node:assert');
const Fs = require('fs');
const Os = require('os');
const Path = require('path');
const { execFileSync } = require('child_process');
const { buildDigestText, isoWeek, weekDays, graphemes, LIMIT } = require('../meta/digestText.js');

const summary = (over = {}) => ({
  clips: 12345, states: 48,
  coldest: { state: 'northdakota', name: 'I-94 at Bismarck', tempF: -12.4 },
  snowiestState: { state: 'vermont', share: 0.384 },
  busiestHour: { hour: 17, n: 900 },
  mostLiked: { state: 'newyork', name: 'Times Square', likes: 123 },
  ...over,
});

test('digest has the header, lines and stats link', () => {
  const text = buildDigestText(summary());
  assert.match(text, /^This week on the road/);
  assert.match(text, /12,345 clips from 48 states/);
  assert.match(text, /Coldest: -12°F, I-94 at Bismarck, North Dakota/);
  assert.match(text, /Snowiest: Vermont \(38% of clips\)/);
  assert.match(text, /Busiest hour: 5 PM/);
  assert.match(text, /Most-liked: Times Square, New York \(123\)/);
  assert.ok(text.endsWith('https://classictraffic.fyi/stats.html'));
  assert.ok(graphemes(text) <= LIMIT);
});

test('missing pieces are omitted, and long names never blow the limit', () => {
  const text = buildDigestText(summary({ snowiestState: null, mostLiked: null }));
  assert.doesNotMatch(text, /Snowiest|Most-liked/);
  const long = buildDigestText(summary({
    coldest: { state: 'westvirginia', name: 'X'.repeat(500), tempF: 1 },
    mostLiked: { state: 'newhampshire', name: '🚗'.repeat(300), likes: 1 },
  }));
  assert.ok(graphemes(long) <= LIMIT, `${graphemes(long)} graphemes`);
  assert.match(long, /classictraffic\.fyi\/stats\.html$/);
});

test('ISO weeks and the 7-day window', () => {
  assert.strictEqual(isoWeek('2026-12-12'), '2026-W50');
  assert.strictEqual(isoWeek('2027-01-01'), '2026-W53');
  assert.strictEqual(isoWeek('2021-01-03'), '2020-W53');
  const days = weekDays('2026-12-13');
  assert.strictEqual(days.length, 7);
  assert.strictEqual(days[0], '2026-12-06');
  assert.strictEqual(days[6], '2026-12-12');
});

test('--dry-run prints the digest from a records dir, no credentials', () => {
  const dir = Fs.mkdtempSync(Path.join(Os.tmpdir(), 'digest-'));
  const lines = Array.from({ length: 1100 }, (_, i) => JSON.stringify({
    uri: `at://x/p/${i}`, url: `https://bsky.app/${i}`, state: i % 2 ? 'ohio' : 'vermont', name: 'Cam',
    postedAt: '2026-12-08T15:00:00Z', startTime: '2026-12-08T15:00:00Z',
    weatherStart: { tempF: 20, description: 'Snow' }, weatherEnd: { tempF: 21 },
  }));
  Fs.writeFileSync(Path.join(dir, '2026-12-08.jsonl'), `${lines.join('\n')}\n`);
  const out = execFileSync('node', [Path.join(__dirname, '..', 'meta', 'weekly-digest.js'), '--dry-run', '--posts-dir', dir, '--date', '2026-12-13'], { encoding: 'utf8' });
  assert.match(out, /This week on the road/);
  assert.match(out, /1,100 clips from 2 states/);
  assert.match(out, /Not posting/);
});
