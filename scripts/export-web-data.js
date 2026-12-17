// Writes the files the website reads, from the post records:
//   latest.json            recent posts, with at least a few from every state
//   days/YYYY-MM-DD.json   everything posted that day (today and yesterday)
//   cameras/<state>.json   every clip ever posted, grouped by camera (the camera pages)
//
//   node scripts/export-web-data.js <output-dir> [records-dir]
const Fs = require('fs');
const Path = require('path');
const { readDay, RECORDS_DIR } = require('../records.js');

// The camera index covers every day on record, so it's rebuilt at most this often
const CAMERA_INDEX_MIN_AGE_MS = 30 * 60 * 1000;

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
 * {state: {cameraId: {name, lat, lng, clips: [...newest first]}}} from every record.
 * Clips hold just what a camera page needs; a record's text isn't kept.
 */
function buildCameraIndex(records) {
  const states = {};
  for (const r of [...records].sort((a, b) => b.postedAt.localeCompare(a.postedAt))) {
    if (!r.state || r.cameraId === undefined || r.cameraId === null) continue;
    const cameras = (states[r.state] ||= {});
    // Newest first, so the first record seen has the camera's latest name and position
    const camera = (cameras[r.cameraId] ||= { name: r.name, lat: r.lat ?? null, lng: r.lng ?? null, clips: [] });
    if (camera.lat === null && r.lat != null) [camera.lat, camera.lng] = [r.lat, r.lng];
    camera.clips.push({
      uri: r.uri,
      url: r.url,
      postedAt: r.postedAt,
      thumb: r.thumb,
      playlist: r.playlist,
      weatherStart: r.weatherStart || null,
      weatherEnd: r.weatherEnd || null,
      sunEvent: r.sunEvent || null,
      name: r.name,
    });
  }
  return states;
}

function recordDays(recordsDir) {
  if (!Fs.existsSync(recordsDir)) return [];
  return Fs.readdirSync(recordsDir).filter(f => /^\d{4}-\d\d-\d\d\.jsonl$/.test(f)).map(f => f.slice(0, 10)).sort();
}

/**
 * Writes cameras/<state>.json. Skipped while the records are unchanged since the
 * last run, and at most every half hour otherwise, because it reads every day.
 * Returns the number of state files written.
 */
function exportCameraIndex(outDir, recordsDir = RECORDS_DIR, now = Date.now()) {
  const days = recordDays(recordsDir);
  if (!days.length) return 0;
  const signature = days.map(day => `${day}:${Fs.statSync(Path.join(recordsDir, `${day}.jsonl`)).size}`).join(',');
  const marker = Path.join(outDir, '.cameras-signature');
  if (Fs.existsSync(marker)) {
    const fresh = now - Fs.statSync(marker).mtimeMs < CAMERA_INDEX_MIN_AGE_MS;
    if (fresh || Fs.readFileSync(marker, 'utf8') === signature) return 0;
  }

  const states = buildCameraIndex(days.flatMap(day => readDay(day, recordsDir)));
  Fs.mkdirSync(Path.join(outDir, 'cameras'), { recursive: true });
  const generatedAt = new Date(now).toISOString();
  for (const [state, cameras] of Object.entries(states)) {
    Fs.writeFileSync(Path.join(outDir, 'cameras', `${state}.json`), JSON.stringify({ generatedAt, cameras }));
  }
  Fs.writeFileSync(marker, signature);
  return Object.keys(states).length;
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
  const states = exportCameraIndex(outDir, recordsDir);
  if (states) console.log(`Indexed cameras in ${states} states`);
}

module.exports = { exportWebData, exportCameraIndex, buildCameraIndex, latestPosts };
