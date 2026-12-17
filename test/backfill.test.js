const test = require('node:test');
const assert = require('node:assert');
const Fs = require('fs');
const Os = require('os');
const Path = require('path');
const { applyBackfill, buildCatalog } = require('../scripts/backfill-camera-ids.js');
const { exportWebData } = require('../scripts/export-web-data.js');
const { readDay } = require('../records.js');

const catalog = { ohio: [{ id: 'a1', name: 'I-71 at Broad St', lat: 39.96, lng: -83.0 }] };
const row = (day, extra = {}) => ({
  uri: `at://x/${Math.random()}`, state: 'ohio', cameraId: null, name: 'I-71 at Broad St', lat: 39.96, lng: -83.0,
  postedAt: `${day}T12:00:00.000Z`, ...extra,
});

function setup() {
  const dir = Fs.mkdtempSync(Path.join(Os.tmpdir(), 'backfill-'));
  const posts = Path.join(dir, 'posts');
  Fs.mkdirSync(posts);
  const write = (day, lines) => Fs.writeFileSync(Path.join(posts, `${day}.jsonl`), lines.map(l => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n');
  write('2026-12-10', [row('2026-12-10'), row('2026-12-10', { name: 'Unknown cam' }), 'not json {', row('2026-12-10', { cameraId: 'z', name: 'Z' })]);
  write('2026-12-15', [row('2026-12-15')]);
  write('2026-12-16', [row('2026-12-16')]);
  return { dir, posts, backup: Path.join(dir, 'backup') };
}

test('dry run reports matches and changes nothing', () => {
  const { posts } = setup();
  const before = Fs.readFileSync(Path.join(posts, '2026-12-10.jsonl'), 'utf8');
  const r = applyBackfill({ catalog, postsDir: posts, today: '2026-12-16' });
  assert.strictEqual(r.total, 4);
  assert.strictEqual(r.matched, 3);
  assert.deepStrictEqual(r.perState.ohio, { with: 4, without: 1 });
  assert.strictEqual(Fs.readFileSync(Path.join(posts, '2026-12-10.jsonl'), 'utf8'), before);
});

test('--write needs a backup dir', () => {
  const { posts } = setup();
  assert.throws(() => applyBackfill({ catalog, postsDir: posts, write: true }), /backup-dir/);
});

test('write backs up, rewrites past days, keeps odd lines, and leaves today alone', () => {
  const { posts, backup } = setup();
  const original = Fs.readFileSync(Path.join(posts, '2026-12-10.jsonl'), 'utf8');
  const todayFile = Fs.readFileSync(Path.join(posts, '2026-12-16.jsonl'), 'utf8');
  const r = applyBackfill({ catalog, postsDir: posts, write: true, backupDir: backup, today: '2026-12-16' });
  assert.deepStrictEqual(r.written, ['2026-12-10.jsonl', '2026-12-15.jsonl']);
  assert.deepStrictEqual(r.skipped, ['2026-12-16.jsonl']);
  assert.strictEqual(Fs.readFileSync(Path.join(backup, '2026-12-10.jsonl'), 'utf8'), original);
  assert.ok(!Fs.existsSync(Path.join(backup, '2026-12-16.jsonl')));
  assert.strictEqual(Fs.readFileSync(Path.join(posts, '2026-12-16.jsonl'), 'utf8'), todayFile);
  assert.ok(Fs.readFileSync(Path.join(posts, '2026-12-10.jsonl'), 'utf8').includes('not json {'));
  assert.deepStrictEqual(readDay('2026-12-10', posts).map(x => x.cameraId), ['a1', null, 'z']);
  assert.deepStrictEqual(Fs.readdirSync(posts).filter(f => f.includes('tmp')), []);
});

test('after the backfill, --all-days republishes every day with the ids', () => {
  const { dir, posts, backup } = setup();
  applyBackfill({ catalog, postsDir: posts, write: true, backupDir: backup, today: '2026-12-16' });
  const out = Path.join(dir, 'out');
  exportWebData(out, posts, Date.parse('2026-12-16T18:00:00Z'), { allDays: true });
  assert.deepStrictEqual(Fs.readdirSync(Path.join(out, 'days')).sort(), ['2026-12-10.json', '2026-12-15.json', '2026-12-16.json']);
  const day = JSON.parse(Fs.readFileSync(Path.join(out, 'days', '2026-12-10.json'), 'utf8'));
  assert.strictEqual(day.posts[0].cameraId, 'a1');
});

test('catalog survives a state that fails or hangs', async () => {
  const log = console.log;
  const lines = [];
  console.log = (...a) => lines.push(a.join(' '));
  let result;
  try { result = await buildCatalog(['nonexistent-state'], 50); } finally { console.log = log; }
  assert.deepStrictEqual(result, {});
  assert.ok(lines.some(l => /nonexistent-state: FAILED/.test(l)));
});
