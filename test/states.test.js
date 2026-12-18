// Offline checks that each state's camera-list parsing still matches what the
// upstream really sends. The fixtures in test/fixtures/<state>-cameras.json are
// trimmed real responses (scripts/refresh-state-fixtures.js re-captures them);
// the HTTP layer is stubbed, so nothing here touches the network.
const test = require('node:test');
const assert = require('node:assert');
const Fs = require('fs');
const Path = require('path');
const Module = require('module');

const ROOT = Path.join(__dirname, '..');
const FIXTURES = Path.join(__dirname, 'fixtures');

// TrafficBot requires the gitignored keys.js. Give it a stand-in when absent.
const keysPath = Path.join(ROOT, 'keys.js');
if (!Fs.existsSync(keysPath)) {
  const resolve = Module._resolveFilename;
  Module._resolveFilename = function (request, ...rest) {
    return request === './keys.js' ? keysPath : resolve.call(this, request, ...rest);
  };
  require.cache[keysPath] = {
    id: keysPath, filename: keysPath, loaded: true,
    exports: { accounts: {}, service: 'https://bsky.invalid', videoService: 'https://video.invalid' },
  };
}

const Axios = require('axios');

const fixture = name => JSON.parse(Fs.readFileSync(Path.join(FIXTURES, `${name}-cameras.json`), 'utf8'));

/** Run fn with Axios answering from `respond(url, config)` and console output captured. */
async function withHttp(respond, fn) {
  const real = { get: Axios.get, post: Axios.post, head: Axios.head };
  const realConsole = { log: console.log, error: console.error };
  const errors = [];
  const refuse = async (url) => { throw new Error(`unexpected HTTP request in test: ${url}`); };
  Axios.get = async (url, config) => ({ data: await respond(url, config || {}) });
  Axios.post = refuse;
  Axios.head = refuse;
  console.log = () => {};
  console.error = (...args) => errors.push(args.join(' '));
  try {
    return { result: await fn(), errors };
  } catch (error) {
    return { error, errors };
  } finally {
    Object.assign(Axios, real);
    Object.assign(console, realConsole);
  }
}

// Every state in this table is fed its real response and must parse it.
// `body` is what the camera endpoint answers; `setup` tweaks the bot first.
const SAME = name => () => fixture(name);

const STATES = {
  ohio: { min: 5, body: SAME('ohio'), kind: 'image' },
  minnesota: { min: 4, body: SAME('minnesota') },
  colorado: { min: 3, body: SAME('colorado') },
  indiana: { min: 3, body: SAME('indiana'), kind: 'image' },
  newyork: { min: 4, body: SAME('newyork'), setup: bot => { bot.wantAllCameras = true; } },
  michigan: { min: 5, body: SAME('michigan'), kind: 'image' },
  california: { min: 3, body: SAME('california') },
  delaware: { min: 3, body: SAME('delaware'), kind: 'video' },
  arkansas: { min: 3, body: SAME('arkansas'), kind: 'video' },
  northdakota: { min: 3, body: SAME('northdakota'), kind: 'image' },
  southcarolina: { min: 3, body: SAME('southcarolina'), kind: 'video' },
  tennessee: { min: 3, body: SAME('tennessee'), kind: 'video' },
  washington: { min: 3, body: SAME('washington'), kind: 'image' },
  oregon: { min: 3, body: SAME('oregon'), kind: 'image' },
  newmexico: { min: 3, body: SAME('newmexico'), kind: 'image' },
  maryland: { min: 3, body: SAME('maryland'), kind: 'video' },
  virginia: { min: 3, body: SAME('virginia'), kind: 'video' },
  westvirginia: { min: 3, body: SAME('westvirginia'), kind: 'video' },
  montana: { min: 3, body: SAME('montana'), kind: 'image' },
  wyoming: { min: 3, body: SAME('wyoming'), kind: 'image' },
  texas: {
    min: 3, kind: 'video',
    // Texas makes two requests: the camera table, then id -> POINT locations.
    route: (url, config) => {
      const body = fixture('texas');
      return JSON.parse(config.params.request).query.sqlselect ? body.locations : body.cameras;
    },
    // What an upstream that changed shape would send
    changed: () => ({ success: true, data: { unexpected: true } }),
    empty: () => ({ success: true, data: { data: {} } }),
  },
};

// States whose parser swallows an unrecognised response without logging it, so
// a changed upstream just looks like "no cameras today". Listed so that making
// one loud is a deliberate, visible change (move it out of this set).
const SILENT_ON_CHANGED_SHAPE = new Set([
  'arkansas', 'northdakota', 'southcarolina', 'washington', 'oregon', 'newmexico',
  'maryland', 'virginia', 'montana', 'wyoming', 'ohio', 'california',
]);

const BOUNDS = { latMin: 17, latMax: 72, lngMin: -180, lngMax: -64 };
const inUS = (lat, lng) => lat >= BOUNDS.latMin && lat <= BOUNDS.latMax
  && ((lng >= BOUNDS.lngMin && lng <= BOUNDS.lngMax) || lng >= 170); // Aleutians cross the antimeridian

// Hand-written cameras the bots add themselves (EarthCam pages, a cat cafe); not from the upstream
const isFixed = c => c.isEarthCam || c.id === 'kitty-brew';

function assertValidCameras(state, cameras, min) {
  assert.ok(Array.isArray(cameras), `${state}: fetchCameras returned ${typeof cameras}`);
  assert.ok(cameras.length >= min, `${state}: expected at least ${min} cameras, got ${cameras.length}`);
  const ids = new Set();
  for (const cam of cameras) {
    const label = `${state} camera ${JSON.stringify(cam.id)}`;
    assert.ok(cam.id !== undefined && cam.id !== null && cam.id !== '', `${label}: missing id`);
    assert.ok(!ids.has(String(cam.id)), `${label}: duplicate id`);
    ids.add(String(cam.id));
    assert.strictEqual(typeof cam.name, 'string', `${label}: name is ${typeof cam.name}`);
    assert.ok(cam.name.trim().length > 0, `${label}: empty name`);
    if (!isFixed(cam)) assert.match(String(cam.url), /^https?:\/\/\S+$/, `${label}: bad url ${JSON.stringify(cam.url)}`);
    assert.strictEqual(typeof cam.latitude, 'number', `${label}: latitude not a number`);
    assert.strictEqual(typeof cam.longitude, 'number', `${label}: longitude not a number`);
    assert.ok(Number.isFinite(cam.latitude) && Number.isFinite(cam.longitude), `${label}: non-finite coordinates`);
    assert.ok((cam.latitude === 0 && cam.longitude === 0) || inUS(cam.latitude, cam.longitude),
      `${label}: coordinates ${cam.latitude},${cam.longitude} outside the US`);
    if (cam.hasVideo !== undefined) assert.strictEqual(typeof cam.hasVideo, 'boolean', `${label}: hasVideo is ${typeof cam.hasVideo}`);
  }
}

function loadBot(state) {
  const Bot = require(`../states/${state}.js`);
  return new Bot();
}

for (const [state, spec] of Object.entries(STATES)) {
  const respond = (url, config) => (spec.route ? spec.route(url, config) : spec.body());

  test(`${state}: parses its real response into valid cameras`, async () => {
    const bot = loadBot(state);
    if (spec.setup) spec.setup(bot);
    const { result, error } = await withHttp(respond, () => bot.fetchCameras());
    assert.ifError(error);
    assertValidCameras(state, result, spec.min);
    if (spec.kind === 'video') assert.ok(result.every(c => c.hasVideo !== false), `${state}: video state produced still-image cameras`);
  });

  test(`${state}: an empty response is not turned into cameras`, async () => {
    const bot = loadBot(state);
    if (spec.setup) spec.setup(bot);
    const body = spec.empty ? spec.empty() : (Array.isArray(spec.body()) ? [] : typeof spec.body() === 'string' ? '' : {});
    const { result, error } = await withHttp(() => body, () => bot.fetchCameras());
    if (error) return; // throwing is a clear failure
    const real = (result || []).filter(c => !isFixed(c));
    assert.deepStrictEqual(real, [], `${state}: invented cameras from an empty response`);
  });

  test(`${state}: a changed response shape is reported, not silently accepted`, async () => {
    const bot = loadBot(state);
    if (spec.setup) spec.setup(bot);
    const body = spec.changed ? spec.changed() : { unexpected: 'shape', items: [{ id: 1 }] };
    const { result, error, errors } = await withHttp(() => body, () => bot.fetchCameras());
    if (error) return; // rejected: clear
    const real = (result || []).filter(c => !isFixed(c));
    assert.deepStrictEqual(real, [], `${state}: produced cameras from an unrecognised response`);
    if (SILENT_ON_CHANGED_SHAPE.has(state)) return;
    assert.ok(errors.length > 0, `${state}: returned no cameras for an unrecognised response without logging an error`);
  });
}

test('every state parser has a fixture file under 30KB', () => {
  for (const state of Object.keys(STATES)) {
    const file = Path.join(FIXTURES, `${state}-cameras.json`);
    assert.ok(Fs.existsSync(file), `missing ${file}`);
    assert.ok(Fs.statSync(file).size < 30 * 1024, `${state} fixture over 30KB`);
  }
});

// ---- wiring: every state is runnable, scheduled and posts as its own account ----

const stateFiles = Fs.readdirSync(Path.join(ROOT, 'states')).filter(f => f.endsWith('.js')).map(f => f.slice(0, -3));
const pkg = JSON.parse(Fs.readFileSync(Path.join(ROOT, 'package.json'), 'utf8'));
const crontab = Fs.readFileSync(Path.join(ROOT, 'cron', 'crontab.txt'), 'utf8');

test('states/ is not empty', () => assert.ok(stateFiles.length >= 40));

for (const state of stateFiles) {
  test(`${state}: wired into package.json, cron and its account name`, () => {
    assert.strictEqual(pkg.scripts[state], `node states/${state}.js`, `package.json script "${state}"`);
    const scheduled = crontab.split('\n').some(line => !line.trim().startsWith('#')
      && new RegExp(`run-bot\\.sh\\s+${state}(\\s|$)`).test(line));
    assert.ok(scheduled, `${state} has no run-bot.sh line in cron/crontab.txt`);

    const source = Fs.readFileSync(Path.join(ROOT, 'states', `${state}.js`), 'utf8');
    const account = /accountName:\s*'([^']+)'/.exec(source);
    assert.ok(account, `${state}.js has no accountName`);
    assert.strictEqual(account[1], state, `accountName in ${state}.js should match the filename (keys.js accounts entry)`);
    assert.match(source, /if \(require\.main === module\)/, `${state}.js must guard bot.start() with require.main`);
  });
}

test('package.json and the crontab list no states that do not exist', () => {
  const scripts = Object.entries(pkg.scripts).filter(([, cmd]) => /^node states\//.test(cmd)).map(([name]) => name);
  for (const name of scripts) assert.ok(stateFiles.includes(name), `package.json script "${name}" has no states/${name}.js`);
  for (const [, name] of crontab.matchAll(/^[^#\n]*run-bot\.sh\s+(\w+)/gm)) {
    assert.ok(stateFiles.includes(name), `crontab runs "${name}" but states/${name}.js does not exist`);
  }
});
