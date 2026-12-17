// Writes wrapped-<year>.json for web/public/wrapped.html: the year in review.
// Finished days are folded once into wrapped-base.json (kept beside the output,
// not published); a run only reads today's records on top of that. The result is
// rebuilt at most every REBUILD_MS, since it changes slowly.
//
//   node scripts/export-wrapped.js <output-dir> [records-dir] [year]
const Fs = require('fs');
const Path = require('path');
const { readDay, RECORDS_DIR } = require('../records.js');
const { addRecords, mergeAccs, summarize, emptyAcc } = require('../highlights.js');

const YEAR = 2026;
const REBUILD_MS = 6 * 60 * 60 * 1000;

const isoDay = ms => new Date(ms).toISOString().slice(0, 10);

/** Returns true if wrapped-<year>.json was (re)written. */
function exportWrapped(outDir, recordsDir = RECORDS_DIR, now = Date.now(), year = YEAR) {
  const outPath = Path.join(outDir, `wrapped-${year}.json`);
  try {
    if (Fs.existsSync(outPath) && now - Fs.statSync(outPath).mtimeMs < REBUILD_MS) return false;
    if (!Fs.existsSync(recordsDir)) return false;
    const today = isoDay(now);
    const yesterday = isoDay(now - 864e5);
    const basePath = Path.join(outDir, `wrapped-base-${year}.json`);
    let base = { through: null, acc: emptyAcc() };
    try { base = JSON.parse(Fs.readFileSync(basePath, 'utf8')); } catch { /* first run */ }

    const inYear = day => day.startsWith(`${year}-`);
    const pending = Fs.readdirSync(recordsDir).filter(f => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).map(f => f.slice(0, 10))
      .filter(day => inYear(day) && day <= yesterday && (!base.through || day > base.through)).sort();
    if (pending.length) {
      for (const day of pending) addRecords(readDay(day, recordsDir), base.acc);
      base.through = yesterday;
      Fs.mkdirSync(outDir, { recursive: true });
      Fs.writeFileSync(basePath, JSON.stringify(base));
    }
    const total = JSON.parse(JSON.stringify(base.acc));
    if (inYear(today)) mergeAccs(total, addRecords(readDay(today, recordsDir)));
    if (!total.clips) return false; // never publish an empty year
    Fs.mkdirSync(outDir, { recursive: true });
    Fs.writeFileSync(outPath, JSON.stringify({ year, generatedAt: new Date(now).toISOString(), ...summarize(total) }));
    return true;
  } catch (err) {
    console.error(`Could not build wrapped-${year}.json: ${err.message}`);
    return false;
  }
}

if (require.main === module) {
  const [outDir, recordsDir, year] = process.argv.slice(2);
  if (!outDir) {
    console.error('Usage: node scripts/export-wrapped.js <output-dir> [records-dir] [year]');
    process.exit(1);
  }
  const wrote = exportWrapped(outDir, recordsDir || RECORDS_DIR, Date.now(), year ? Number(year) : YEAR);
  console.log(wrote ? 'Wrote wrapped json' : 'Wrapped json unchanged');
}

module.exports = { exportWrapped };
