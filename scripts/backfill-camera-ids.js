// Gives old post records (made before cameraId was recorded) a cameraId, by
// matching their name and position against each state's camera list. See cameraMatch.js.
//
//   node scripts/backfill-camera-ids.js catalog <out.json>
//       Fetches every state's camera list (needs network and keys.js, so run it on
//       the bot server) and writes {state: [{id, name, lat, lng}]}.
//   node scripts/backfill-camera-ids.js apply <catalog.json> [--posts-dir D] [--write --backup-dir B]
//       Dry run unless --write: prints how many records match, per state. With
//       --write, changed day files are copied to B and rewritten in place, except
//       today's (UTC), which the bots are still appending to.
const Fs = require('fs');
const Path = require('path');
const { buildIndex, fillCameraIds } = require('../cameraMatch.js');
const { RECORDS_DIR } = require('../records.js');

const STATES_DIR = Path.join(__dirname, '..', 'states');
const STATE_TIMEOUT_MS = 90 * 1000;

const isDayFile = f => /^\d{4}-\d\d-\d\d\.jsonl$/.test(f);
const hasId = r => r.cameraId !== null && r.cameraId !== undefined;

function parseLine(line) {
  try { return JSON.parse(line); } catch { return null; }
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Runs fn with console.log silenced (the bots are chatty). */
async function quietly(fn) {
  const log = console.log;
  console.log = () => {};
  try { return await fn(); } finally { console.log = log; }
}

async function buildCatalog(states, timeoutMs = STATE_TIMEOUT_MS) {
  const catalog = {};
  for (const state of states) {
    try {
      const cameras = await quietly(() => withTimeout((async () => {
        const Bot = require(Path.join(STATES_DIR, `${state}.js`));
        // The 511 states fetch one random page unless given a limit; ask for everything
        const list = await new Bot().fetchCameras({ limit: 20000 });
        // FAA cameras are posted by the state bots too, and have ids of their own
        let faa = [];
        try { faa = await require('../faaCameras.js').faaCameras(state, 0); } catch { /* optional */ }
        return [...list, ...faa];
      })(), timeoutMs, state));
      catalog[state] = cameras.filter(c => c && c.id !== undefined && c.id !== null && c.name).map(c => ({
        id: String(c.id), name: c.name, lat: c.latitude || null, lng: c.longitude || null,
      }));
      console.log(`${state}: ${catalog[state].length} cameras`);
    } catch (err) {
      console.log(`${state}: FAILED (${err.message})`);
    }
  }
  return catalog;
}

/**
 * Fills cameraId across every day file in postsDir.
 * @returns {{perState: object, total: number, matched: number, written: string[], skipped: string[]}}
 */
function applyBackfill({ catalog, postsDir = RECORDS_DIR, write = false, backupDir = null, today = new Date().toISOString().slice(0, 10) }) {
  if (write && !backupDir) throw new Error('--write needs --backup-dir');
  const files = Fs.existsSync(postsDir) ? Fs.readdirSync(postsDir).filter(isDayFile).sort() : [];
  const read = file => Fs.readFileSync(Path.join(postsDir, file), 'utf8').split('\n');

  // Cameras seen on records that already have ids (they may be gone from the lists)
  const known = new Map();
  for (const file of files) {
    for (const line of read(file)) {
      const r = line ? parseLine(line) : null;
      if (r && hasId(r)) known.set(`${r.state}|${r.cameraId}|${r.name}`, { state: r.state, name: r.name, cameraId: r.cameraId, lat: r.lat, lng: r.lng });
    }
  }
  const index = buildIndex(catalog, [...known.values()]);

  const perState = {};
  const result = { perState, total: 0, matched: 0, written: [], skipped: [] };
  if (write) Fs.mkdirSync(backupDir, { recursive: true });

  for (const file of files) {
    const day = file.slice(0, 10);
    let changed = false;
    const lines = read(file).map(line => {
      const r = line ? parseLine(line) : null;
      if (!r) return line;
      const stats = (perState[r.state] ||= { with: 0, without: 0 });
      if (hasId(r)) { stats.with++; return line; }
      const { matched } = fillCameraIds([r], index);
      result.total++;
      if (matched) { stats.with++; result.matched++; changed = true; return JSON.stringify(r); }
      stats.without++;
      return line;
    });
    if (!changed) continue;
    if (day >= today) { result.skipped.push(file); continue; }
    if (!write) continue;
    const target = Path.join(postsDir, file);
    Fs.copyFileSync(target, Path.join(backupDir, file));
    const temp = `${target}.tmp-${process.pid}`;
    Fs.writeFileSync(temp, lines.join('\n'));
    Fs.renameSync(temp, target);
    result.written.push(file);
  }
  return result;
}

function printReport(result, write) {
  const pct = (a, b) => (b ? ((100 * a) / b).toFixed(1) : '0.0');
  console.log(`${write ? 'Wrote' : 'Dry run:'} matched ${result.matched} of ${result.total} records without a cameraId (${pct(result.matched, result.total)}%)`);
  console.log('state'.padEnd(16) + 'with id'.padStart(10) + 'without'.padStart(10) + '  with %');
  for (const [state, s] of Object.entries(result.perState).sort()) {
    console.log(state.padEnd(16) + String(s.with).padStart(10) + String(s.without).padStart(10) + `  ${pct(s.with, s.with + s.without)}%`);
  }
  if (result.skipped.length) console.log(`Not rewritten (today's file, still being appended to): ${result.skipped.join(', ')}`);
  if (write) console.log(`Rewrote ${result.written.length} day files`);
  else console.log('Dry run only: add --write --backup-dir <dir> to rewrite the day files');
}

async function main(argv) {
  const [command, ...rest] = argv;
  const flag = name => { const i = rest.indexOf(name); return i === -1 ? null : rest[i + 1]; };
  const positional = rest.filter((a, i) => !a.startsWith('--') && !['--posts-dir', '--backup-dir', '--only'].includes(rest[i - 1]));
  if (command === 'catalog' && positional[0]) {
    const all = Fs.readdirSync(STATES_DIR).filter(f => f.endsWith('.js')).map(f => f.slice(0, -3)).sort();
    // --only a,b re-fetches just those states into an existing catalog file
    const only = flag('--only') ? flag('--only').split(',') : null;
    const states = only || all;
    const fetched = await buildCatalog(states);
    const existing = only && Fs.existsSync(positional[0]) ? JSON.parse(Fs.readFileSync(positional[0], 'utf8')) : {};
    const catalog = { ...existing, ...fetched };
    Fs.writeFileSync(positional[0], JSON.stringify(catalog));
    console.log(`Wrote ${positional[0]}: ${Object.keys(catalog).length} of ${states.length} states`);
  } else if (command === 'apply' && positional[0]) {
    const write = rest.includes('--write');
    const result = applyBackfill({
      catalog: JSON.parse(Fs.readFileSync(positional[0], 'utf8')),
      postsDir: flag('--posts-dir') || RECORDS_DIR,
      write,
      backupDir: flag('--backup-dir'),
    });
    printReport(result, write);
  } else {
    console.error('Usage: backfill-camera-ids.js catalog <out.json> | apply <catalog.json> [--posts-dir D] [--write --backup-dir B]');
    return 1;
  }
  return 0;
}

if (require.main === module) {
  // Bots may leave timers running, so exit explicitly
  main(process.argv.slice(2)).then(code => process.exit(code), err => { console.error(err.message); process.exit(1); });
}

module.exports = { applyBackfill, buildCatalog };
