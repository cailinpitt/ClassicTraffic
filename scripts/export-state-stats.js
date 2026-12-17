// Writes states/<state>.json (see stateStats.js) for the per-state pages.
//   node scripts/export-state-stats.js <output-dir> [records-dir]
const Fs = require('fs');
const Path = require('path');
const { readDay, RECORDS_DIR } = require('../records.js');
const { addStateRecords, mergeStates, finalizeState } = require('../stateStats.js');

const dayOf = (now, back = 0) => new Date(now - back * 864e5).toISOString().slice(0, 10);

/** Returns the number of state files written. Finished days are cached in states-base.json (not published). */
function exportStateStats(outDir, recordsDir = RECORDS_DIR, now = Date.now()) {
  if (!Fs.existsSync(recordsDir)) return 0;
  const yesterday = dayOf(now, 1);
  const basePath = Path.join(outDir, 'states-base.json');
  let base = { through: null, states: {} };
  try { base = JSON.parse(Fs.readFileSync(basePath, 'utf8')); } catch { /* first run */ }

  const pending = Fs.readdirSync(recordsDir).filter(f => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).map(f => f.slice(0, 10))
    .filter(day => day <= yesterday && (!base.through || day > base.through)).sort();
  if (pending.length) {
    for (const day of pending) addStateRecords(readDay(day, recordsDir), base.states);
    base.through = yesterday;
    Fs.mkdirSync(outDir, { recursive: true });
    Fs.writeFileSync(basePath, JSON.stringify(base));
  }

  const total = mergeStates(base.states, addStateRecords(readDay(dayOf(now), recordsDir)));
  const dir = Path.join(outDir, 'states');
  Fs.mkdirSync(dir, { recursive: true });
  let written = 0;
  for (const [state, entry] of Object.entries(total)) {
    const summary = finalizeState(state, entry, now);
    const file = Path.join(dir, `${state}.json`);
    // Leave unchanged files alone so the upload has nothing to do for quiet states
    try {
      const { generatedAt, ...old } = JSON.parse(Fs.readFileSync(file, 'utf8'));
      const { generatedAt: _, ...next } = summary;
      if (JSON.stringify(old) === JSON.stringify(next)) continue;
    } catch { /* new file */ }
    Fs.writeFileSync(file, JSON.stringify(summary));
    written++;
  }
  return written;
}

if (require.main === module) {
  const [outDir, recordsDir] = process.argv.slice(2);
  if (!outDir) {
    console.error('Usage: node scripts/export-state-stats.js <output-dir> [records-dir]');
    process.exit(1);
  }
  console.log(`Wrote ${exportStateStats(outDir, recordsDir)} state stats files`);
}

module.exports = { exportStateStats };
