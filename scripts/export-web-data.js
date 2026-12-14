// Writes the files the website reads, from the post records:
//   latest.json            recent posts, with at least a few from every state
//   days/YYYY-MM-DD.json   everything posted that day (today and yesterday)
//
//   node scripts/export-web-data.js <output-dir> [records-dir]
const Fs = require('fs');
const Path = require('path');
const { readDay, RECORDS_DIR } = require('../records.js');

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

module.exports = { exportWebData, latestPosts };
