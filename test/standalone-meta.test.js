const test = require('node:test');
const assert = require('node:assert');
const Fs = require('fs');
const Os = require('os');
const Path = require('path');
const { execFileSync } = require('child_process');
const S = require('../meta/standalone.js');
const W = require('../meta/weatherNotable.js');
const Y = require('../meta/yearAgo.js');

const DAY = 86400000;
const NOW = Date.parse('2026-12-17T18:00:00Z');
const iso = t => new Date(t).toISOString();
let n = 0;
const rec = (over = {}) => ({
  uri: `at://did:plc:x/app.bsky.feed.post/r${++n}`, cid: `c${n}`, state: 'ohio', cameraId: 'cam1', name: 'I-71 at Main',
  postedAt: iso(NOW - 3600000), thumb: 'https://video.bsky.app/t.jpg', sunEvent: null, tags: [],
  weatherStart: { tempF: 40, description: 'Overcast' }, ...over,
});
const at = (daysAgo, over = {}) => rec({ postedAt: iso(NOW - daysAgo * DAY), ...over });
/** Camera history: one clip a day for `days` days ending `endAgo` days ago. */
const history = (days, endAgo, over = {}, wx = () => ({ tempF: 50, description: 'Overcast' })) =>
  Array.from({ length: days }, (_, i) => at(endAgo + days - 1 - i, { weatherStart: wx(i), ...over }));
const room = { now: NOW, room: 5 };

test('quoteOf quotes the clip post only when it has a cid', () => {
  assert.deepStrictEqual(S.quoteOf({ uri: 'at://did:plc:x/app.bsky.feed.post/abc', cid: 'bafy' }), { uri: 'at://did:plc:x/app.bsky.feed.post/abc', cid: 'bafy' });
  assert.strictEqual(S.quoteOf({ uri: 'at://did:plc:x/app.bsky.feed.post/abc' }), null);
});

// ---- standalone limits ----
test('allowance enforces the 90 minute gap across kinds, per-kind and total daily caps', () => {
  const opts = { now: NOW, maxPerDayKind: 2 };
  assert.strictEqual(S.allowance([], 'a', opts).room, 1);
  const recent = [{ kind: 'b', at: iso(NOW - 60 * 60000) }];
  assert.strictEqual(S.allowance(recent, 'a', opts).room, 0);
  assert.match(S.allowance(recent, 'a', opts).reason, /waiting 90/);
  const spaced = [{ kind: 'a', at: iso(NOW - 100 * 60000) }];
  assert.strictEqual(S.allowance(spaced, 'a', opts).room, 1);
  const two = [{ kind: 'a', at: iso(NOW - 5 * 3600000) }, { kind: 'a', at: iso(NOW - 3 * 3600000) }];
  assert.strictEqual(S.allowance(two, 'a', opts).room, 0);
  const total = [{ kind: 'x', at: iso(NOW - 8 * 3600000) }, { kind: 'y', at: iso(NOW - 6 * 3600000) }, { kind: 'z', at: iso(NOW - 4 * 3600000) }];
  assert.strictEqual(S.allowance(total, 'a', opts).room, 0);
  const old = [{ kind: 'a', at: iso(NOW - 2 * DAY) }, { kind: 'a', at: iso(NOW - 2 * DAY) }];
  assert.strictEqual(S.allowance(old, 'a', opts).room, 1);
  assert.strictEqual(S.allowance([], 'a', { ...opts, maxPerRun: 1 }).room, 1);
});

test('links', () => {
  const r = rec({ postedAt: '2026-12-16T10:00:00Z' });
  assert.strictEqual(S.clipUrl(r), `https://classictraffic.fyi/?clip=${S.rkeyOf(r.uri)}&day=2026-12-16`);
  assert.strictEqual(S.cameraPageUrl(rec({ cameraId: 'a b' })), 'https://classictraffic.fyi/#ohio/camera/a%20b');
});

test('state file round-trips and tolerates garbage', () => {
  const f = Path.join(Fs.mkdtempSync(Path.join(Os.tmpdir(), 'sa-')), 's.json');
  assert.deepStrictEqual(S.readState(f), []);
  S.writeState([{ kind: 'a' }], f);
  assert.deepStrictEqual(S.readState(f), [{ kind: 'a' }]);
  Fs.writeFileSync(f, '{oops');
  assert.deepStrictEqual(S.readState(f), []);
});

// ---- weather notable ----
test('first snow: needs a watched season with no earlier snow', () => {
  const hist = history(20, 2);
  const snow = rec({ weatherStart: { tempF: 28, description: 'Snow' } });
  const [p] = W.chooseNotable([snow], [...hist, snow], room);
  assert.strictEqual(p.event.kind, 'first-snow');
  // earlier snow this season: no
  const withSnow = [...hist, at(10, { weatherStart: { tempF: 30, description: 'Snow Showers' } }), snow];
  assert.deepStrictEqual(W.chooseNotable([snow], withSnow, room).filter(p => p.event.kind === 'first-snow'), []);
  // snow last winter does not count
  const lastWinter = [...hist, at(330, { weatherStart: { tempF: 20, description: 'Snow' } }), snow];
  assert.strictEqual(W.chooseNotable([snow], lastWinter, room)[0].event.kind, 'first-snow');
  // too few clips this season: a new camera
  assert.deepStrictEqual(W.chooseNotable([snow], [...history(2, 2), snow], room), []);
});

test('season boundary is Aug 1', () => {
  assert.strictEqual(new Date(W.seasonStart(Date.parse('2026-12-17'))).toISOString().slice(0, 10), '2026-08-01');
  assert.strictEqual(new Date(W.seasonStart(Date.parse('2027-03-01'))).toISOString().slice(0, 10), '2026-08-01');
  assert.strictEqual(new Date(W.seasonStart(Date.parse('2026-07-31'))).toISOString().slice(0, 10), '2025-08-01');
});

test('record cold and hot compare with the camera own history', () => {
  const hist = history(100, 2, {}, i => ({ tempF: 40 + (i % 20), description: 'Overcast' })); // 40..59
  const cold = rec({ weatherStart: { tempF: 30, description: 'Overcast' } });
  const hot = rec({ weatherStart: { tempF: 70, description: 'Clear' } });
  const meh = rec({ weatherStart: { tempF: 39, description: 'Overcast' } });
  assert.strictEqual(W.chooseNotable([cold], [...hist, cold], room)[0].event.kind, 'record-cold');
  assert.strictEqual(W.chooseNotable([hot], [...hist, hot], room)[0].event.kind, 'record-hot');
  assert.deepStrictEqual(W.chooseNotable([meh], [...hist, meh], room), []); // only 1F under the low
  // another camera's history is irrelevant
  const other = rec({ cameraId: 'cam2', weatherStart: { tempF: 30, description: 'Overcast' } });
  assert.deepStrictEqual(W.chooseNotable([other], [...hist, other], room), []);
  // short history: no record
  assert.deepStrictEqual(W.chooseNotable([cold], [...history(40, 2, {}, () => ({ tempF: 50, description: 'Overcast' })), cold], room), []);
});

test('precip after a long gap needs a watched gap and earlier precip', () => {
  const dryCamera = [...history(5, 60, {}, () => ({ tempF: 60, description: 'Rain' })), ...history(30, 2, {}, () => ({ tempF: 60, description: 'Clear' }))];
  const rain = rec({ weatherStart: { tempF: 55, description: 'Rain' } });
  const [p] = W.chooseNotable([rain], [...dryCamera, rain], room);
  assert.strictEqual(p.event.kind, 'precip-return');
  assert.ok(p.event.detail.days >= 50);
  assert.match(W.buildText(p.post, p.event), /First rain on this camera in \d+ days/);
  // rain inside the gap: no
  const wet = [...dryCamera, at(5, { weatherStart: { tempF: 50, description: 'Drizzle' } })];
  assert.deepStrictEqual(W.chooseNotable([rain], [...wet, rain], room), []);
  // camera unseen during the gap
  const sparse = [at(60, { weatherStart: { tempF: 60, description: 'Rain' } }), at(3), rain];
  assert.deepStrictEqual(W.chooseNotable([rain], sparse, room), []);
});

test('chooseNotable filters: age, used, cooldown, FAA/storm, one per camera, ranked, room', () => {
  const hist = history(20, 3);
  const snowy = d => ({ weatherStart: { tempF: 20, description: 'Snow' }, ...d });
  const a = rec(snowy());
  const tooNew = rec(snowy({ cameraId: 'cam2', postedAt: iso(NOW - 5 * 60000) }));
  const faa = rec(snowy({ cameraId: 'faa-1' }));
  const storm = rec(snowy({ cameraId: 'cam3', tags: ['blizzard'] }));
  const hist2 = ['cam2', 'cam3', 'faa-1'].flatMap(c => history(20, 3, { cameraId: c }));
  const all = [...hist, ...hist2, a, tooNew, faa, storm];
  const picks = W.chooseNotable([a, tooNew, faa, storm], all, room);
  assert.deepStrictEqual(picks.map(p => p.post), [a]);
  assert.deepStrictEqual(W.chooseNotable([a], all, { ...room, used: new Set([a.uri]) }), []);
  assert.deepStrictEqual(W.chooseNotable([a], all, { ...room, recentCameras: new Set(['ohio/cam1']) }), []);
  assert.deepStrictEqual(W.chooseNotable([a], all, { ...room, room: 0 }), []);
  const stale = rec(snowy({ postedAt: iso(NOW - 3 * DAY) }));
  assert.deepStrictEqual(W.chooseNotable([stale], [...hist, stale], room), []);
  // ranking: a record-cold in a snowy clip vs plain first snow -> higher score first, one per run
  const c2 = rec(snowy({ cameraId: 'cam2', weatherStart: { tempF: -5, description: 'Snow' } }));
  const hist3 = history(100, 3, { cameraId: 'cam2' }, () => ({ tempF: 40, description: 'Overcast' }));
  const ranked = W.chooseNotable([a, c2], [...hist, ...hist3, a, c2], room);
  assert.strictEqual(ranked[0].post, c2); // record-cold (40+45) beats first-snow (60)
  assert.strictEqual(W.chooseNotable([a, c2], [...hist, ...hist3, a, c2], { ...room, room: 1 }).length, 1);
});

test('weather text is short, standalone-friendly and mentions no handle', () => {
  const hist = history(20, 2);
  const snow = rec({ state: 'northdakota', weatherStart: { tempF: 28, description: 'Snow' } });
  const hist2 = history(20, 2, { state: 'northdakota' });
  const [p] = W.chooseNotable([snow], [...hist2, snow], room);
  const text = W.buildText(p.post, p.event);
  assert.match(text, /First snow of the season/);
  assert.match(text, /North Dakota/);
  assert.ok(S.graphemes(text) < 300);
  assert.ok(!text.includes('@'));
  assert.ok(text.endsWith(`\n${S.clipUrl(snow)}`));
  const card = W.buildCard(snow);
  assert.strictEqual(card.uri, S.clipUrl(snow));
  assert.strictEqual(card.thumb, snow.thumb);
  assert.ok(hist.length);
});

// ---- year ago ----
test('coverage reports not enough history with the earliest date', () => {
  const recs = [at(322), at(10)];
  const c = Y.coverage(recs, NOW);
  assert.strictEqual(c.enough, false);
  assert.strictEqual(c.earliest, iso(NOW - 322 * DAY).slice(0, 10));
  assert.strictEqual(c.firstPossible, iso(NOW - 322 * DAY + 362 * DAY).slice(0, 10));
  assert.strictEqual(c.days, 322);
  assert.strictEqual(Y.coverage([at(365)], NOW).enough, true);
  assert.strictEqual(Y.coverage([at(362)], NOW).enough, true);
  assert.strictEqual(Y.coverage([at(361)], NOW).enough, false);
  assert.deepStrictEqual(Y.coverage([], NOW), { enough: false, earliest: null, firstPossible: null, days: 0 });
});

test('findYearAgo picks the closest clip within +-3 days, same camera only', () => {
  const post = rec();
  const near = at(365 + 1, { weatherStart: { tempF: 85, description: 'Clear' } });
  const nearer = at(365, { weatherStart: { tempF: 80, description: 'Clear' } });
  const far = at(365 + 5);
  const otherCam = at(365, { cameraId: 'cam2' });
  const faa = at(365, { tags: ['faa'] });
  assert.strictEqual(Y.findYearAgo(post, [near, nearer, far, otherCam, faa, post]), nearer);
  assert.strictEqual(Y.findYearAgo(post, [far, otherCam]), null);
  assert.strictEqual(Y.findYearAgo(post, [at(365 - 3.5), at(365 + 3.5)]), null);
  assert.ok(Y.findYearAgo(post, [at(365 + 2.9)]));
});

test('chooseYearAgo requires contrast, honors used/cooldown/room and ranks by contrast', () => {
  const cold = rec({ weatherStart: { tempF: 20, description: 'Snow' } });
  const oldHot = at(365, { weatherStart: { tempF: 85, description: 'Clear' } });
  const [p] = Y.chooseYearAgo([cold], [cold, oldHot], room);
  assert.strictEqual(p.old, oldHot);
  const same = at(365, { weatherStart: { tempF: 22, description: 'Snow' } });
  assert.deepStrictEqual(Y.chooseYearAgo([cold], [cold, same], room), []);
  assert.strictEqual(Y.chooseYearAgo([cold], [cold, same], { ...room, minContrast: 0 }).length, 1);
  assert.deepStrictEqual(Y.chooseYearAgo([cold], [cold, oldHot], { ...room, used: new Set([oldHot.uri]) }), []);
  assert.deepStrictEqual(Y.chooseYearAgo([cold], [cold, oldHot], { ...room, used: new Set([cold.uri]) }), []);
  assert.deepStrictEqual(Y.chooseYearAgo([cold], [cold, oldHot], { ...room, recentCameras: new Set(['ohio/cam1']) }), []);
  const c2 = rec({ cameraId: 'cam2', weatherStart: { tempF: 20, description: 'Snow' } });
  const old2 = at(365, { cameraId: 'cam2', weatherStart: { tempF: 95, description: 'Clear' } });
  const two = Y.chooseYearAgo([cold, c2], [cold, c2, oldHot, old2], { ...room, room: 2 });
  assert.deepStrictEqual(two.map(x => x.post), [c2, cold]);
  assert.strictEqual(Y.chooseYearAgo([cold, c2], [cold, c2, oldHot, old2], { ...room, room: 1 }).length, 1);
});

test('year-ago text compares both days, links both clips and the camera page, under 300', () => {
  const post = rec({ name: 'I-71 at Main', weatherStart: { tempF: 22, description: 'Snow' } });
  const old = at(365, { weatherStart: { tempF: 85, description: 'Clear' } });
  const text = Y.buildText(post, old);
  assert.match(text, /85°F/);
  assert.match(text, /22°F/);
  assert.ok(text.includes(S.clipUrl(old)));
  assert.ok(text.includes(S.cameraPageUrl(post)));
  assert.ok(S.graphemes(text) <= 300);
  assert.strictEqual(Y.buildCard(post).uri, S.clipUrl(post));
  const long = Y.buildText({ ...post, name: 'X'.repeat(200) }, old);
  assert.ok(S.graphemes(long) <= 300);
});

// ---- CLIs: dry runs post nothing and need no keys ----
function writeRecords(dir, recs) {
  Fs.mkdirSync(dir, { recursive: true });
  const byDay = {};
  for (const r of recs) (byDay[r.postedAt.slice(0, 10)] ||= []).push(r);
  for (const [d, rs] of Object.entries(byDay)) Fs.writeFileSync(Path.join(dir, `${d}.jsonl`), `${rs.map(r => JSON.stringify(r)).join('\n')}\n`);
}
const run = (script, args) => execFileSync('node', [Path.join(__dirname, '..', 'meta', script), ...args], { encoding: 'utf8' });

test('CLI dry runs: weather-notable, year-ago degrade and succeed, and write no state', () => {
  const tmp = Fs.mkdtempSync(Path.join(Os.tmpdir(), 'sa-cli-'));
  const posts = Path.join(tmp, 'posts'), stateFile = Path.join(tmp, 'state.json');
  const snow = rec({ weatherStart: { tempF: 28, description: 'Snow' } });
  writeRecords(posts, [...history(20, 2), snow]);
  const args = ['--dry-run', '--posts-dir', posts, '--state-file', stateFile, '--now', iso(NOW)];
  const out = run('weather-notable.js', args);
  assert.match(out, /first-snow/);
  assert.match(out, /\[dry run\] not posted/);
  assert.ok(!Fs.existsSync(stateFile));
  const ya = run('year-ago.js', args);
  assert.match(ya, /Not enough history: records start 2026-\d\d-\d\d/);
  assert.match(ya, /possible from/);

  const posts2 = Path.join(tmp, 'posts2');
  const cold = rec({ weatherStart: { tempF: 20, description: 'Snow' } });
  writeRecords(posts2, [at(365, { weatherStart: { tempF: 85, description: 'Clear' } }), cold]);
  const ya2 = run('year-ago.js', ['--dry-run', '--posts-dir', posts2, '--state-file', stateFile, '--now', iso(NOW)]);
  assert.match(ya2, /Same camera, a year apart/);
  assert.match(ya2, /\[dry run\] not posted/);
  assert.ok(!Fs.existsSync(stateFile));

  // a recent standalone post blocks both
  S.writeState([{ kind: 'year-ago', key: 'x', at: iso(NOW - 30 * 60000) }], stateFile);
  assert.match(run('year-ago.js', ['--dry-run', '--posts-dir', posts2, '--state-file', stateFile, '--now', iso(NOW)]), /Not posting: last standalone post was 30 minutes ago/);
  assert.match(run('weather-notable.js', args), /Not posting/);
});
