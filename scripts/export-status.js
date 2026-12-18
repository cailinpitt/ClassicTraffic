// Writes status.json for status.html: one entry per state bot, from the post records
// (no logs, so nothing private leaves the server). Cheap enough to run every 5 minutes.
//
//   node scripts/export-status.js <output-dir> [records-dir] [states-dir]
const Fs = require('fs');
const Path = require('path');
const { readDay, RECORDS_DIR } = require('../records.js');
const { assessBot, zeroPostDays, ZERO_DAY_WARN } = require('../botHealth.js');
const { activeDead, DEAD_FILE } = require('../deadCameras.js');

// One more than the zero-day window: today is still in progress
const LOOKBACK_DAYS = 15;
const STATES_DIR = Path.join(__dirname, '..', 'states');

const dayBefore = (now, days) => new Date(now - days * 864e5).toISOString().slice(0, 10);

function stateKeys(statesDir = STATES_DIR) {
  return Fs.readdirSync(statesDir).filter(f => f.endsWith('.js')).map(f => f.slice(0, -3)).sort();
}

function buildStatus(recordsDir = RECORDS_DIR, now = Date.now(), states = stateKeys(), deadFile = DEAD_FILE) {
  const times = {};
  const cameras = {};
  const cutoff24h = new Date(now - 864e5).toISOString();
  const clips24h = {};
  for (let i = 0; i < LOOKBACK_DAYS; i++) {
    for (const r of readDay(dayBefore(now, i), recordsDir)) {
      if (!r.state || !r.postedAt) continue;
      (times[r.state] ||= []).push(r.postedAt);
      if (r.cameraId != null) (cameras[r.state] ||= new Set()).add(String(r.cameraId));
      if (r.postedAt >= cutoff24h) clips24h[r.state] = (clips24h[r.state] || 0) + 1;
    }
  }

  const entries = states.map(state => {
    const health = assessBot(times[state] || [], now);
    const zeroDays = health.status === 'unknown' ? [] : zeroPostDays(times[state] || [], now);
    return {
      state,
      status: health.status,
      lastPostAt: health.lastPostMs ? new Date(health.lastPostMs).toISOString() : null,
      clips24h: clips24h[state] || 0,
      typicalGapMin: health.typicalGapMs == null ? null : Math.round(health.typicalGapMs / 60000),
      staleAfterMin: Math.round(health.staleAfterMs / 60000),
      cameras: cameras[state]?.size || null,
      zeroPostDays: zeroDays.length,
      warning: zeroDays.length >= ZERO_DAY_WARN ? `${zeroDays.length} days with no posts in the last 14 (${zeroDays.slice(-3).join(', ')}${zeroDays.length > 3 ? ', ...' : ''})` : null,
    };
  });
  const count = status => entries.filter(e => e.status === status).length;
  return {
    generatedAt: new Date(now).toISOString(),
    summary: { total: entries.length, ok: count('ok'), late: count('late'), down: count('down'), unknown: count('unknown') },
    states: entries,
    deadCameras: activeDead(deadFile, now),
  };
}

function exportStatus(outDir, recordsDir = RECORDS_DIR, now = Date.now(), states, deadFile = DEAD_FILE) {
  const status = buildStatus(recordsDir, now, states, deadFile);
  Fs.mkdirSync(outDir, { recursive: true });
  const tmp = Path.join(outDir, 'status.json.tmp');
  Fs.writeFileSync(tmp, JSON.stringify(status));
  Fs.renameSync(tmp, Path.join(outDir, 'status.json'));
  return status;
}

if (require.main === module) {
  const [outDir, recordsDir, statesDir] = process.argv.slice(2);
  if (!outDir) {
    console.error('Usage: node scripts/export-status.js <output-dir> [records-dir] [states-dir]');
    process.exit(1);
  }
  const { summary } = exportStatus(outDir, recordsDir || RECORDS_DIR, Date.now(), stateKeys(statesDir || STATES_DIR));
  console.log(`Status: ${summary.ok}/${summary.total} reporting, ${summary.late} late, ${summary.down} down`);
}

module.exports = { buildStatus, exportStatus, stateKeys };
