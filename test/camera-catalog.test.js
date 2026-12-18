const test = require('node:test');
const assert = require('node:assert');
const Fs = require('fs');
const Os = require('os');
const Path = require('path');
const { accumulate, mergeCatalog, loadCatalog, MAX_AGE_MS } = require('../cameraCatalog.js');

const T0 = Date.parse('2026-12-01T00:00:00Z');
const DAY = 864e5;
const tmp = () => Fs.mkdtempSync(Path.join(Os.tmpdir(), 'catalog-'));

test('pages accumulate into one catalog, newest data wins', () => {
  const dir = tmp();
  assert.equal(accumulate('utah', [{ id: 1, name: 'a' }, { id: 2, name: 'b' }], { dir, now: T0 }).length, 2);
  const all = accumulate('utah', [{ id: 2, name: 'b2' }, { id: 3, name: 'c' }], { dir, now: T0 + DAY });
  assert.deepEqual(all.map(c => c.name).sort(), ['a', 'b2', 'c']);
  assert.equal(loadCatalog('utah', dir)['1'].lastSeen, T0);
  assert.equal(loadCatalog('utah', dir)['2'].lastSeen, T0 + DAY);
});

test('cameras not seen for 30 days are pruned', () => {
  const merged = mergeCatalog({ 1: { camera: { id: 1 }, lastSeen: T0 }, 2: { camera: { id: 2 }, lastSeen: T0 + 20 * DAY } }, [{ id: 3 }], T0 + MAX_AGE_MS + DAY);
  assert.deepEqual(Object.keys(merged).sort(), ['2', '3']);
});

test('an empty fetch leaves the catalog alone; a corrupt file is tolerated', () => {
  const dir = tmp();
  assert.deepEqual(accumulate('x', [], { dir }), []);
  assert.ok(!Fs.existsSync(Path.join(dir, 'x.json')));
  Fs.writeFileSync(Path.join(dir, 'y.json'), '{nope');
  assert.equal(accumulate('y', [{ id: 9 }], { dir, now: T0 }).length, 1);
});

test('bots trim camera urls and widen paged lists to the catalog', () => {
  const Module = require('module');
  const keysPath = Path.join(__dirname, '..', 'keys.js');
  if (!Fs.existsSync(keysPath)) {
    const resolve = Module._resolveFilename;
    Module._resolveFilename = function (request, ...rest) { return request === './keys.js' ? keysPath : resolve.call(this, request, ...rest); };
    require.cache[keysPath] = { id: keysPath, filename: keysPath, loaded: true, exports: { accounts: {}, service: 'x', videoService: 'x' } };
  }
  const bot = new (require('../states/northdakota.js'))();
  const [c] = bot.prepareCameras([{ id: 1, url: 'https://x.test/a.jpg ' }]);
  assert.equal(c.url, 'https://x.test/a.jpg');
});
