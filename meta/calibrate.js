// Tune the bar for "interesting" against posts a person has labelled.
//
//   node meta/calibrate.js labels.json [--model gemma4:e2b]
//
// labels.json: [{"url": "https://bsky.app/profile/.../post/<rkey>", "label": "yes" | "no"}, ...]
// Rates each post with the vision model, lists the scores, and says which
// cutoff agrees with the labels best.

const Fs = require('fs');
const Path = require('path');
const os = require('os');
const keys = require('../keys.js');
const { readDay } = require('../records.js');
const { grabFrames, rate, unloadModel, fetchPostRecord } = require('./vision.js');

const argv = require('minimist')(process.argv.slice(2));
const MODEL = argv.model || 'gemma4:e2b';
const DAY_MS = 24 * 60 * 60 * 1000;

/** The cutoff that gets the most labels right, and how many that is. */
function bestCutoff(rows) {
  let best = { cutoff: 1, right: -1 };
  for (let cutoff = 1; cutoff <= 10; cutoff += 0.5) {
    const right = rows.filter(r => (r.score >= cutoff) === (r.label === 'yes')).length;
    if (right > best.right) best = { cutoff, right };
  }
  return best;
}

async function main() {
  const labels = JSON.parse(Fs.readFileSync(argv._[0], 'utf8'));
  const now = Date.now();
  const records = Array.from({ length: 30 }, (_, n) => new Date(now - n * DAY_MS).toISOString().slice(0, 10)).flatMap(d => readDay(d));
  const dir = Fs.mkdtempSync(Path.join(os.tmpdir(), 'calibrate-'));
  const rows = [];
  try {
    for (const { url, label } of labels) {
      let record = records.find(r => r.uri.endsWith(`/${String(url).split('/').pop()}`));
      try {
        record = record || await fetchPostRecord(url);
      } catch (err) {
        console.log(`Skipping ${url}: ${err.message}`);
        continue;
      }
      const verdict = await rate(record, await grabFrames(record, dir), MODEL).catch(err => {
        console.log(`Could not rate ${url}: ${err.message}`);
      });
      if (!verdict) continue;
      rows.push({ label, score: verdict.score, name: record.name, why: verdict.why });
      console.log(`${label.padEnd(3)} ${String(verdict.score).padStart(4)}  ${record.name}: ${verdict.why}\n         ${url}`);
    }
  } finally {
    Fs.rmSync(dir, { recursive: true, force: true });
    await unloadModel(MODEL);
  }
  if (rows.length === 0) return;
  const best = bestCutoff(rows);
  console.log(`\nBest cutoff: ${best.cutoff}+ agrees with ${best.right} of ${rows.length} labels`);
  const avg = which => { const s = rows.filter(r => r.label === which).map(r => r.score); return s.length ? (s.reduce((a, b) => a + b) / s.length).toFixed(1) : '-'; };
  console.log(`Average score: interesting ${avg('yes')}, dull ${avg('no')}`);
}

if (require.main === module) main().catch(err => { console.error(err); process.exit(1); });
module.exports = { bestCutoff };
