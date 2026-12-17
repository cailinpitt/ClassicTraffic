// Writes the files the website reads, from the post records:
//   latest.json            recent posts, with at least a few from every state
//   days/YYYY-MM-DD.json   everything posted that day (today and yesterday)
//   stats.json             totals and charts for stats.html (see buildStats.js)
//
//   node scripts/export-web-data.js <output-dir> [records-dir]
const Fs = require('fs');
const Path = require('path');
const { readDay, RECORDS_DIR } = require('../records.js');
const { addRecords, mergePartials, finalize, emptyPartial } = require('../buildStats.js');

const RECENT_HOURS = 6;
const MIN_PER_STATE = 8;
const LOOKBACK_DAYS = 7;

const dayBefore = (now, days) => new Date(now - days * 864e5).toISOString().slice(0, 10);

/** Newest first: everything recent, topped up so quiet states still appear */
function latestPosts(records, now) {
  const cutoff = new Date(now - RECENT_HOURS * 36e5).toISOString();
  const counts = {};
  return [...records]
    .sort((a, b) => b.postedAt.localeCompare(a.postedAt))
    .filter(record => {
      counts[record.state] = (counts[record.state] || 0) + 1;
      return record.postedAt >= cutoff || counts[record.state] <= MIN_PER_STATE;
    });
}

/**
 * stats.json: finished days are folded once into stats-base.json (kept beside the
 * output, not published); each run only reads today's records on top of that.
 */
function exportStats(outDir, recordsDir, now) {
  const today = dayBefore(now, 0);
  const yesterday = dayBefore(now, 1);
  const basePath = Path.join(outDir, 'stats-base.json');
  let base = { through: null, partial: emptyPartial() };
  try { base = JSON.parse(Fs.readFileSync(basePath, 'utf8')); } catch { /* first run */ }

  const pending = Fs.existsSync(recordsDir)
    ? Fs.readdirSync(recordsDir).filter(f => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).map(f => f.slice(0, 10))
      .filter(day => day <= yesterday && (!base.through || day > base.through)).sort()
    : [];
  if (pending.length) {
    for (const day of pending) addRecords(readDay(day, recordsDir), base.partial);
    base.through = yesterday;
    Fs.writeFileSync(basePath, JSON.stringify(base));
  }
  const total = mergePartials(JSON.parse(JSON.stringify(base.partial)), addRecords(readDay(today, recordsDir)));
  Fs.writeFileSync(Path.join(outDir, 'stats.json'), JSON.stringify(finalize(total, now)));
}

function exportWebData(outDir, recordsDir = RECORDS_DIR, now = Date.now()) {
  const days = Array.from({ length: LOOKBACK_DAYS }, (_, i) => dayBefore(now, i));
  const byDay = days.map(day => [day, readDay(day, recordsDir)]);
  const posts = latestPosts(byDay.flatMap(([, records]) => records), now);
  // Never replace the published files with empty ones
  if (posts.length === 0) return 0;

  Fs.mkdirSync(Path.join(outDir, 'days'), { recursive: true });
  for (const [day, records] of byDay.slice(0, 2)) {
    if (records.length) Fs.writeFileSync(Path.join(outDir, 'days', `${day}.json`), JSON.stringify({ posts: records }));
  }
  Fs.writeFileSync(Path.join(outDir, 'latest.json'), JSON.stringify({ generatedAt: new Date(now).toISOString(), posts }));
  try {
    exportStats(outDir, recordsDir, now);
  } catch (err) {
    console.error(`Could not build stats.json: ${err.message}`);
  }
  return posts.length;
}

if (require.main === module) {
  const [outDir, recordsDir] = process.argv.slice(2);
  if (!outDir) {
    console.error('Usage: node scripts/export-web-data.js <output-dir> [records-dir]');
    process.exit(1);
  }
  const count = exportWebData(outDir, recordsDir);
  console.log(count ? `Exported ${count} posts` : 'No post records yet');
}

module.exports = { exportWebData, exportStats, latestPosts };
